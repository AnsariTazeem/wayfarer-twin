"""Run lifecycle engine: pace the deterministic simulation and persist telemetry.

The supervisor advances a shared simulation session at 20 Hz sim time,
broadcasts frames and events through the WebSocket hub, and buffers frames for
SQLite. The engine never awaits client I/O; persistence flushes use short
transactions.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import secrets
from bisect import bisect_left
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from app.config import MAX_SPEED, MIN_SPEED, Settings
from app.database import Database
from app.errors import ApiError
from app.hub import ConnectionManager
from app.schemas import (
    ROBOT_ID,
    SCHEMA_VERSION,
    Event,
    HelloMessage,
    RunMeta,
    RunStatus,
    SimStatus,
    SummaryStatus,
    TelemetryFrame,
)
from app.schemas.api import MAX_SEED
from app.schemas.telemetry import FRAME_PERIOD_S
from app.sim.catalogue import DEFAULT_SEEDS, get_scenario
from app.sim.simulation import SimulationSession, SimulationTick
from app.sim.summary import summarize

logger = logging.getLogger(__name__)

FLUSH_INTERVAL_WALL_S = 0.5
FLUSH_FRAME_BATCH = 80
MAX_CATCH_UP_FRAMES = 5
MAX_LOOP_SLEEP_S = 0.02
MIN_LOOP_SLEEP_S = 0.001


@dataclass
class ActiveRun:
    meta: RunMeta
    speed: float
    anchor_wall: float
    last_flush_wall: float
    session: SimulationSession
    pending_frames: list[TelemetryFrame] = field(default_factory=list)

    @property
    def last_frame(self) -> TelemetryFrame | None:
        return self.session.frames[-1] if self.session.frames else None


class RunEngine:
    """Owns the single active run and its supervisor task."""

    def __init__(self, db: Database, hub: ConnectionManager, settings: Settings) -> None:
        self._db = db
        self._hub = hub
        self._lock = asyncio.Lock()
        self._wake = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._active: ActiveRun | None = None
        self._speed = settings.sim_speed_default
        self._stopping = False

    # -- lifecycle ---------------------------------------------------------

    async def start(self) -> None:
        self._stopping = False
        self._task = asyncio.create_task(self._run_loop(), name="wayfarer-engine-loop")

    async def shutdown(self) -> None:
        self._stopping = True
        self._wake.set()
        async with self._lock:
            if self._active is not None:
                await self._abort_active(self._active, "server_restart")
        self._wake.set()
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception:
                logger.exception("Engine loop stopped with an unexpected error")

    # -- commands ----------------------------------------------------------

    async def start_run(
        self,
        scenario_id: str,
        seed: int | None = None,
        speed: float | None = None,
    ) -> RunMeta:
        scenario = get_scenario(scenario_id)
        if scenario is None:
            raise ApiError(400, "scenario_not_found", f"Unknown scenario '{scenario_id}'")
        if seed is not None and not 0 <= seed <= MAX_SEED:
            raise ApiError(422, "invalid_request", f"seed must be between 0 and {MAX_SEED}")
        if speed is not None and not MIN_SPEED <= speed <= MAX_SPEED:
            raise ApiError(
                422,
                "invalid_request",
                f"speed must be between {MIN_SPEED} and {MAX_SPEED}",
            )

        async with self._lock:
            if self._active is not None:
                await self._abort_active(self._active, "user_stop")
            run_seed = DEFAULT_SEEDS[scenario_id] if seed is None else seed
            run_speed = self._speed if speed is None else speed
            run_id = f"{scenario_id}-{secrets.token_hex(3)}"
            started_at = datetime.now(UTC)
            session = SimulationSession(scenario.id, run_seed, run_id, started_at)
            world = session.world
            meta = RunMeta(
                schemaVersion=SCHEMA_VERSION,
                id=run_id,
                scenarioId=scenario.id,
                scenarioName=scenario.name,
                robotId=ROBOT_ID,
                seed=run_seed,
                startedAt=started_at,
                endedAt=None,
                durationS=None,
                status=RunStatus.RUNNING,
                speed=run_speed,
                scenario=scenario,
                lidarSpec=world.lidarSpec,
                world=world,
            )
            await self._db.create_run(meta)

            loop = asyncio.get_running_loop()
            now = loop.time()
            run = ActiveRun(
                meta=meta,
                speed=run_speed,
                anchor_wall=now,
                last_flush_wall=now,
                session=session,
            )
            self._active = run
            self._speed = run_speed
            self._hub.broadcast({"type": "run_started", "run": meta.model_dump(mode="json")})
            for event in run.session.events:
                self._broadcast_event(event)
            self._wake.set()
            return meta

    async def stop_run(self, reason: str = "user_stop") -> str | None:
        async with self._lock:
            run = self._active
            if run is None:
                return None
            await self._abort_active(run, reason)
            return run.meta.id

    # -- queries -----------------------------------------------------------

    def status(self) -> SimStatus:
        run = self._active
        if run is None:
            return SimStatus(
                running=False,
                runId=None,
                scenarioId=None,
                simTimeS=None,
                speed=self._speed,
            )
        sim_time = round(run.last_frame.t, 2) if run.last_frame is not None else 0.0
        return SimStatus(
            running=True,
            runId=run.meta.id,
            scenarioId=run.meta.scenarioId,
            simTimeS=sim_time,
            speed=run.meta.speed,
        )

    def hello_message(self) -> dict[str, Any]:
        run = self._active
        if run is None:
            message = HelloMessage(
                type="hello",
                activeRun=None,
                snapshotFrame=None,
                events=[],
                simSpeed=self._speed,
                simStatus=self.status(),
            )
        else:
            message = HelloMessage(
                type="hello",
                activeRun=run.meta,
                snapshotFrame=run.last_frame,
                events=list(run.session.events),
                simSpeed=run.meta.speed,
                simStatus=self.status(),
            )
        return message.model_dump(mode="json")

    # -- supervisor loop ---------------------------------------------------

    async def _run_loop(self) -> None:
        loop = asyncio.get_running_loop()
        while not self._stopping:
            wait_timeout: float | None = None
            has_run = False
            async with self._lock:
                run = self._active
                if run is None:
                    self._wake.clear()
                else:
                    has_run = True
                    due_seq = int((loop.time() - run.anchor_wall) * run.speed / FRAME_PERIOD_S)
                    # A suspended or lagging process catches up without monopolizing
                    # command handling, client writers, or the lifecycle lock.
                    due_seq = min(due_seq, len(run.session.frames) + MAX_CATCH_UP_FRAMES - 1)
                    while len(run.session.frames) <= due_seq:
                        try:
                            tick = run.session.advance_to_frame()
                        except Exception:
                            logger.exception("Simulation failed for run %s", run.meta.id)
                            await self._abort_active(run, "internal_error")
                            break

                        self._emit_tick(run, tick)

                        if tick.finished:
                            await self._finish_active(
                                run,
                                status=tick.status or SummaryStatus.ABORTED,
                            )
                            break

                        now = loop.time()
                        if tick.frame is not None and (
                            len(run.pending_frames) >= FLUSH_FRAME_BATCH
                            or now - run.last_flush_wall >= FLUSH_INTERVAL_WALL_S
                        ):
                            await self._flush(run, now)
                    if self._active is run:
                        next_due = (
                            run.anchor_wall + len(run.session.frames) * FRAME_PERIOD_S / run.speed
                        )
                        remaining = next_due - loop.time()
                        wait_timeout = max(MIN_LOOP_SLEEP_S, min(remaining, MAX_LOOP_SLEEP_S))
                        self._wake.clear()

            if not has_run:
                await self._wake.wait()
            elif wait_timeout is not None:
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._wake.wait(), timeout=wait_timeout)

    # -- internals ---------------------------------------------------------

    def _emit_tick(self, run: ActiveRun, tick: SimulationTick) -> None:
        """Interleave physics events and the telemetry frame in simulation-time order."""
        frame = tick.frame
        if frame is None:
            for event in tick.events:
                self._broadcast_event(event)
            return

        # An event may occur on a 100 Hz physics step between two 20 Hz frames.
        split = bisect_left(tick.events, frame.t, key=lambda event: event.t)
        for event in tick.events[:split]:
            self._broadcast_event(event)
        run.pending_frames.append(frame)
        self._hub.broadcast(
            {"type": "frame", "runId": run.meta.id, "frame": frame.model_dump(mode="json")}
        )
        for event in tick.events[split:]:
            self._broadcast_event(event)

    def _broadcast_event(self, event: Event) -> None:
        self._hub.broadcast(
            {
                "type": "event",
                "runId": event.runId,
                "event": event.model_dump(mode="json"),
            }
        )

    async def _abort_active(self, run: ActiveRun, reason: str) -> None:
        for event in run.session.abort(reason):
            self._broadcast_event(event)
        await self._finish_active(run, status=SummaryStatus.ABORTED)

    async def _flush(self, run: ActiveRun, now: float) -> None:
        if not run.pending_frames:
            run.last_flush_wall = now
            return
        batch = run.pending_frames
        try:
            await self._db.flush_batch(run.meta.id, batch, run.session.events)
        except Exception:
            logger.exception("Frame batch flush failed for run %s", run.meta.id)
            return
        run.pending_frames = []
        run.last_flush_wall = now

    async def _finish_active(
        self,
        run: ActiveRun,
        *,
        status: SummaryStatus,
    ) -> None:
        if self._active is not run:
            return
        end_t = round(run.session.frames[-1].t, 2) if run.session.frames else 0.0
        ended_at = datetime.now(UTC)
        run_status = RunStatus.COMPLETED if status is SummaryStatus.COMPLETED else RunStatus.ABORTED
        meta_final = run.meta.model_copy(
            update={"endedAt": ended_at, "durationS": end_t, "status": run_status}
        )
        summary = summarize(run.session.frames, run.session.events, status)
        try:
            await self._db.finish_run(meta_final, summary, run.session.events, run.pending_frames)
        except Exception:
            logger.exception("Failed to persist finished run %s", run.meta.id)
        else:
            run.pending_frames = []

        run.meta = meta_final
        self._hub.broadcast(
            {
                "type": "run_finished",
                "run": meta_final.model_dump(mode="json"),
                "summary": summary.model_dump(mode="json"),
            }
        )
        self._active = None
        self._wake.set()
