"""HTTPS transport for independent, account-free hosted guest sessions."""

from __future__ import annotations

import asyncio
import re

import aiosqlite
from fastapi import Request, WebSocket
from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import ClientDisconnect
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.guest_workspaces import GuestFailure, GuestRegistry, GuestWorkspace, denied
from app.schemas import ErrorCode, ErrorDetail, ErrorEnvelope

LIVE_PROTOCOL = "wayfarer.v1"
TICKET_PREFIX = "wayfarer-ticket."
_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
_NO_STORE = {"Cache-Control": "no-store"}
_RUN_START_PATHS = {"/api/sim/start", "/api/sim/restart"}


def _origin_allowed(headers: Headers, expected: str) -> bool:
    return headers.getlist("origin") == [expected]


def _bearer(headers: Headers) -> str:
    values = headers.getlist("authorization")
    if len(values) != 1:
        raise denied()
    scheme, _, token = values[0].partition(" ")
    if scheme.lower() != "bearer" or not _TOKEN.fullmatch(token):
        raise denied()
    return token


def accept_guest_socket(
    websocket: WebSocket, registry: GuestRegistry, origin: str
) -> GuestWorkspace | None:
    if websocket.scope["scheme"] != "wss" or not _origin_allowed(websocket.headers, origin):
        return None
    protocols: list[str] = websocket.scope.get("subprotocols", [])
    if len(protocols) != 2 or protocols[0] != LIVE_PROTOCOL:
        return None
    supplied = protocols[1]
    if not supplied.startswith(TICKET_PREFIX):
        return None
    raw = supplied[len(TICKET_PREFIX) :]
    return registry.take_ticket(raw) if _TOKEN.fullmatch(raw) else None


def _response_for_error(error: GuestFailure) -> JSONResponse:
    body = ErrorEnvelope(error=ErrorDetail(code=error.code, message=str(error)))
    headers = dict(_NO_STORE)
    if error.retry_after is not None:
        headers["Retry-After"] = str(error.retry_after)
    return JSONResponse(
        status_code=error.status, content=body.model_dump(mode="json"), headers=headers
    )


async def _require_empty(request: Request) -> None:
    try:
        async with asyncio.timeout(3):
            async for chunk in request.stream():
                if chunk:
                    raise GuestFailure(
                        400, ErrorCode.INVALID_REQUEST, "No sign-in data is accepted"
                    )
    except (TimeoutError, ClientDisconnect) as exc:
        raise GuestFailure(
            408, ErrorCode.INVALID_REQUEST, "Session request was interrupted"
        ) from exc


class HostedGuestMiddleware:
    """Bind an authorized workspace before route parsing or simulator side effects."""

    def __init__(self, app: ASGIApp, registry: GuestRegistry, origin: str) -> None:
        self._app = app
        self._registry = registry
        self._origin = origin

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return
        path = scope["path"]
        prefix = scope.get("root_path", "")
        if prefix and path.startswith(prefix + "/"):
            path = path[len(prefix) :]
        if path != "/api" and not path.startswith("/api/"):
            await self._app(scope, receive, send)
            return
        method = scope["method"]
        if path == "/api/health" and method in {"GET", "HEAD"}:
            response = JSONResponse({"status": "ok"}, headers=_NO_STORE)
            if method == "HEAD":
                response.body = b""
            await response(scope, receive, send)
            return

        headers = Headers(scope=scope)
        guest = None
        response_started = False
        is_run_start = method == "POST" and path in _RUN_START_PATHS
        created_run = False

        async def send_without_caching(message: Message) -> None:
            nonlocal created_run, response_started
            if message["type"] == "http.response.start":
                response_started = True
                created_run = 200 <= message["status"] < 300
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        try:
            if scope["scheme"] != "https" or not _origin_allowed(headers, self._origin):
                raise GuestFailure(
                    403, ErrorCode.ORIGIN_DENIED, "This HTTPS origin is not permitted"
                )
            if method == "POST" and path == "/api/access/session":
                await _require_empty(Request(scope, receive))
                peer = scope.get("client")
                session = await self._registry.create(peer[0] if peer else "unavailable")
                response = JSONResponse(session.model_dump(mode="json"), headers=_NO_STORE)
                await response(scope, receive, send)
                return

            token = _bearer(headers)
            guest = self._registry.borrow(token)
            if method == "POST" and path == "/api/access/ws-ticket":
                ticket = self._registry.ticket(guest)
                response = JSONResponse(ticket.model_dump(mode="json"), headers=_NO_STORE)
                await response(scope, receive, send)
                return
            if method == "POST" and path == "/api/access/logout":
                self._registry.logout(token)
                await Response(status_code=204, headers=_NO_STORE)(scope, receive, send)
                return

            scope.setdefault("state", {})["guest_workspace"] = guest
            if not is_run_start:
                await self._app(scope, receive, send_without_caching)
                return
            async with guest.command_lock:
                self._registry.reserve_start(guest)
                prior_id = guest.engine.status().runId
                try:
                    await self._app(scope, receive, send_without_caching)
                finally:
                    active_id = guest.engine.status().runId
                    self._registry.release_start(
                        guest,
                        started=created_run or (active_id is not None and active_id != prior_id),
                    )
        except aiosqlite.OperationalError:
            if response_started:
                raise
            error = GuestFailure(
                503, ErrorCode.INTERNAL_ERROR, "Temporary workspace storage is unavailable"
            )
            await _response_for_error(error)(scope, receive, send)
        except GuestFailure as error:
            if response_started:
                raise
            await _response_for_error(error)(scope, receive, send)
        finally:
            if guest is not None:
                self._registry.release(guest)
