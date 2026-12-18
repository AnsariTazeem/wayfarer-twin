"""Bounded local sandboxes. One guest is never routed to another guest's engine."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
import tempfile
from collections import deque
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import monotonic

from app.config import Settings
from app.database import Database
from app.hub import ConnectionManager
from app.logging_setup import EventLogger, LogEvent
from app.schemas import AccessSessionResponse, AccessTicketResponse, ErrorCode
from app.sim.engine import RunEngine

SESSION_SECONDS = 30 * 60
IDLE_SECONDS = 10 * 60
DETACHED_SECONDS = 60
UNCLAIMED_SECONDS = 15
COHORT_CREATE_LIMIT = 6
MAX_COHORTS = 16
TICKET_SECONDS = 20
REAP_INTERVAL_SECONDS = 1
MAX_WORKSPACES = 4
MAX_ACTIVE_SIMULATORS = 2
MAX_ATTEMPTS_PER_WORKSPACE = 6
MAX_SOCKETS_PER_WORKSPACE = 2
MAX_PENDING_TICKETS_PER_WORKSPACE = 2
MAX_REQUESTS_PER_WORKSPACE = 120
MAX_IN_FLIGHT_PER_WORKSPACE = 4
MAX_GUEST_DB_BYTES = 48 * 1024 * 1024
CREATE_LIMIT = 8
RATE_WINDOW_SECONDS = 60


class GuestFailure(Exception):
    def __init__(
        self, status: int, code: ErrorCode, message: str, retry_after: int | None = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.retry_after = retry_after


def denied() -> GuestFailure:
    return GuestFailure(401, ErrorCode.ACCESS_DENIED, "This temporary session has ended")


def _digest(value: str) -> bytes:
    return hashlib.sha256(value.encode("ascii")).digest()


def _rate_window(attempts: deque[float], now: float, limit: int) -> None:
    while attempts and now - attempts[0] >= RATE_WINDOW_SECONDS:
        attempts.popleft()
    if len(attempts) >= limit:
        raise GuestFailure(
            429, ErrorCode.RATE_LIMITED, "Too many demo requests", RATE_WINDOW_SECONDS
        )
    attempts.append(now)


@dataclass(eq=False)
class GuestWorkspace:
    directory: tempfile.TemporaryDirectory[str] = field(repr=False)
    db: Database = field(repr=False)
    engine: RunEngine = field(repr=False)
    hub: ConnectionManager = field(repr=False)
    expires_at: float
    last_used: float
    cohort: bytes = field(repr=False)
    tokens: deque[float] = field(default_factory=deque, repr=False)
    revoked: asyncio.Event = field(default_factory=asyncio.Event, repr=False)
    command_lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)
    borrowed: int = 0
    sockets: int = 0
    attempts: int = 0

    def remaining(self) -> float:
        return max(0.0, self.expires_at - monotonic())

    def idle(self, now: float) -> bool:
        # Output-only WebSocket traffic is not browser activity.
        window = (
            IDLE_SECONDS
            if self.sockets
            else DETACHED_SECONDS
            if self.attempts
            else UNCLAIMED_SECONDS
        )
        return now - self.last_used >= window

    async def dispose(self) -> None:
        try:
            await self.engine.shutdown()
            await self.hub.close_all()
        finally:
            try:
                await self.db.close()
            finally:
                await asyncio.to_thread(self.directory.cleanup)


@dataclass(frozen=True)
class SocketTicket:
    guest: GuestWorkspace = field(repr=False)
    expires_at: float


class GuestRegistry:
    def __init__(self, settings: Settings, event_log: EventLogger) -> None:
        self._settings = settings
        self._event_log = event_log
        self._guests: dict[bytes, GuestWorkspace] = {}
        self._tickets: dict[bytes, SocketTicket] = {}
        self._retired: set[GuestWorkspace] = set()
        self._starting: set[GuestWorkspace] = set()
        self._pending = 0
        self._created: deque[float] = deque()
        self._cohort_secret = secrets.token_bytes(32)
        self._cohorts: dict[bytes, deque[float]] = {}
        self._disposing: set[GuestWorkspace] = set()
        self._janitor: asyncio.Task[None] | None = None

    def start(self) -> None:
        self._janitor = asyncio.create_task(self._cleanup_loop(), name="guest-workspace-janitor")

    async def _cleanup_loop(self) -> None:
        while True:
            await asyncio.sleep(REAP_INTERVAL_SECONDS)
            self._expire(monotonic())
            for guest in tuple(self._retired):
                if not guest.borrowed and not guest.sockets:
                    # Shield owned SQLite cleanup from a server shutdown cancellation.
                    cleanup = asyncio.create_task(self._dispose(guest))
                    try:
                        await asyncio.shield(cleanup)
                    except asyncio.CancelledError:
                        await cleanup
                        raise

    async def _dispose(self, guest: GuestWorkspace) -> None:
        if guest in self._disposing:
            return
        self._disposing.add(guest)
        try:
            await guest.dispose()
        except Exception as exc:
            # Keep a failed cleanup in the capacity count so new guests cannot pile up disk.
            self._event_log.emit(
                __name__, LogEvent.UNHANDLED_EXCEPTION, level=logging.ERROR, error=exc
            )
        else:
            self._retired.discard(guest)
        finally:
            self._disposing.discard(guest)

    async def close(self) -> None:
        if self._janitor is not None:
            self._janitor.cancel()
            with suppress(asyncio.CancelledError):
                await self._janitor
        for key in list(self._guests):
            self._retire(key)
        # ASGI lifespan shutdown occurs after request/WS handlers have drained.
        await asyncio.gather(*(self._dispose(guest) for guest in tuple(self._retired)))

    def _retire(self, key: bytes) -> None:
        guest = self._guests.pop(key, None)
        if guest is not None:
            guest.revoked.set()
            self._retired.add(guest)

    def _expire(self, now: float) -> None:
        for key, guest in tuple(self._guests.items()):
            if guest.expires_at <= now or guest.idle(now):
                self._retire(key)
        for key, ticket in tuple(self._tickets.items()):
            if ticket.expires_at <= now or ticket.guest.revoked.is_set():
                self._tickets.pop(key)

    def _capacity_reached(self) -> bool:
        return len(self._guests) + len(self._retired) + self._pending >= MAX_WORKSPACES

    def _record_create(self, cohort: bytes, now: float) -> None:
        _rate_window(self._created, now, CREATE_LIMIT)
        for key, attempts in tuple(self._cohorts.items()):
            if not attempts or now - attempts[-1] >= RATE_WINDOW_SECONDS:
                self._cohorts.pop(key)
        if cohort not in self._cohorts and len(self._cohorts) >= MAX_COHORTS:
            raise GuestFailure(429, ErrorCode.RATE_LIMITED, "Too many new demo connections", 30)
        _rate_window(self._cohorts.setdefault(cohort, deque()), now, COHORT_CREATE_LIMIT)

    async def create(self, peer: str) -> AccessSessionResponse:
        now = monotonic()
        self._expire(now)
        # A coarse rate cohort uses the ASGI peer only (trusted proxy config owns its value).
        # Do not retain IP addresses or use raw forwarded/browser-provided headers here.
        cohort = hashlib.blake2b(
            peer.encode("utf-8"), key=self._cohort_secret, digest_size=16
        ).digest()
        self._record_create(cohort, now)
        if self._capacity_reached():
            abandoned = next(
                (
                    (key, space)
                    for key, space in self._guests.items()
                    if space.cohort == cohort
                    and not space.attempts
                    and not space.sockets
                    and not space.borrowed
                    and now - space.last_used >= 1
                ),
                None,
            )
            if abandoned is not None:
                key, space = abandoned
                self._retire(key)
                await self._dispose(space)
        if self._capacity_reached():
            raise GuestFailure(
                429,
                ErrorCode.CAPACITY_REACHED,
                "All temporary workspaces are occupied; try again later",
                15,
            )
        self._pending += 1
        directory: tempfile.TemporaryDirectory[str] | None = None
        db: Database | None = None
        try:
            directory = tempfile.TemporaryDirectory(prefix="wayfarer-guest-")
            db = Database(
                Path(directory.name) / "guest.db",
                event_log=self._event_log,
                max_size_bytes=MAX_GUEST_DB_BYTES,
            )
            await db.connect()
            hub = ConnectionManager(max_queue_size=100, event_log=self._event_log)
            engine = RunEngine(db, hub, self._settings, event_log=self._event_log)
            await engine.start()
        except (Exception, asyncio.CancelledError) as exc:
            if db is not None:
                await db.close()
            if directory is not None:
                await asyncio.to_thread(directory.cleanup)
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise GuestFailure(
                503, ErrorCode.INTERNAL_ERROR, "A temporary workspace could not start"
            ) from exc
        finally:
            self._pending -= 1

        now = monotonic()
        token = secrets.token_urlsafe(32)
        self._guests[_digest(token)] = GuestWorkspace(
            directory, db, engine, hub, now + SESSION_SECONDS, now, cohort
        )
        return AccessSessionResponse(
            token=token, expiresAt=datetime.now(UTC) + timedelta(seconds=SESSION_SECONDS)
        )

    def borrow(self, token: str) -> GuestWorkspace:
        now = monotonic()
        self._expire(now)
        guest = self._guests.get(_digest(token))
        if guest is None:
            raise denied()
        if guest.borrowed >= MAX_IN_FLIGHT_PER_WORKSPACE:
            raise GuestFailure(429, ErrorCode.RATE_LIMITED, "Too many simultaneous requests", 2)
        _rate_window(guest.tokens, now, MAX_REQUESTS_PER_WORKSPACE)
        guest.last_used = now
        guest.borrowed += 1
        return guest

    def release(self, guest: GuestWorkspace) -> None:
        guest.borrowed -= 1

    def reserve_start(self, guest: GuestWorkspace) -> None:
        if guest.revoked.is_set():
            raise denied()
        if guest.attempts >= MAX_ATTEMPTS_PER_WORKSPACE:
            raise GuestFailure(
                429,
                ErrorCode.GUEST_RUN_LIMIT,
                "This workspace has reached its run limit. You can still replay and export.",
            )
        spaces = {*self._guests.values(), *self._retired}
        active = self._starting | {space for space in spaces if space.engine.status().running}
        if guest not in active and len(active) >= MAX_ACTIVE_SIMULATORS:
            raise GuestFailure(
                429,
                ErrorCode.CAPACITY_REACHED,
                "All live simulators are busy; try again shortly",
                5,
            )
        self._starting.add(guest)

    def release_start(self, guest: GuestWorkspace, *, started: bool) -> None:
        self._starting.discard(guest)
        if started:
            guest.attempts += 1

    def ticket(self, guest: GuestWorkspace) -> AccessTicketResponse:
        now = monotonic()
        self._expire(now)
        if guest.revoked.is_set():
            raise denied()
        if (
            guest.sockets >= MAX_SOCKETS_PER_WORKSPACE
            or sum(ticket.guest is guest for ticket in self._tickets.values())
            >= MAX_PENDING_TICKETS_PER_WORKSPACE
        ):
            raise GuestFailure(429, ErrorCode.RATE_LIMITED, "Too many live connections", 5)
        value = secrets.token_urlsafe(32)
        self._tickets[_digest(value)] = SocketTicket(
            guest, min(now + TICKET_SECONDS, guest.expires_at)
        )
        return AccessTicketResponse(ticket=value)

    def take_ticket(self, value: str) -> GuestWorkspace | None:
        now = monotonic()
        self._expire(now)
        ticket = self._tickets.pop(_digest(value), None)
        if ticket is None or ticket.guest.sockets >= MAX_SOCKETS_PER_WORKSPACE:
            return None
        ticket.guest.sockets += 1
        ticket.guest.last_used = now
        return ticket.guest

    def release_socket(self, guest: GuestWorkspace) -> None:
        guest.sockets -= 1
        if not guest.revoked.is_set():
            guest.last_used = monotonic()

    def logout(self, token: str) -> None:
        self._retire(_digest(token))
        self._expire(monotonic())
