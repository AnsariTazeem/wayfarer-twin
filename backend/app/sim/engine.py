"""Run lifecycle engine: pace the deterministic simulation and persist telemetry.

The supervisor advances a shared simulation session at 100 Hz sim time,
broadcasts 20 Hz frames and events through the WebSocket hub, and buffers frames for
SQLite. The engine never awaits client I/O; persistence flushes use short
transactions.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from app.config import MAX_SPEED, MIN_SPEED, Settings
from app.database import Database
from app.errors import ApiError
from app.hub import ConnectionManager
from app.logging_setup import EventLogger, LogEvent
from app.metrics import Metrics
from app.schemas import (
    ROBOT_ID,
    SCHEMA_VERSION,
    ErrorCode,
    Event,
    EventType,
    HelloMessage,
    RunMeta,
    RunStatus,
    RunSummary,
    ScenarioInfo,
    SimStatus,
    SummaryStatus,
    TelemetryFrame,
)
from app.schemas.api import MAX_SEED
from app.sim.catalogue import DEFAULT_SEEDS, get_scenario
from app.sim.pacing import SimulationClock
from app.sim.simulation import SimulationSession, SimulationTick
from app.sim.summary import summarize

FLUSH_INTERVAL_WALL_S = 0.5
FLUSH_FRAME_BATCH = 80
MAX_LOOP_SLEEP_S = 0.02
MIN_LOOP_SLEEP_S = 0.001
PERSIST_RETRY_INITIAL_S = 0.5
PERSIST_RETRY_MAX_S = 8.0
TERMINAL_EVENTS = frozenset({EventType.RUN_COMPLETED, EventType.RUN_ABORTED})


@dataclass
class PendingFinish:
    meta: RunMeta
    summary: RunSummary
    events: tuple[Event, ...]
    frames: tuple[TelemetryFrame, ...]
    retry_at: float = 0.0
    retry_delay: float = PERSIST_RETRY_INITIAL_S


@dataclass
class ActiveRun:
    meta: RunMeta
    clock: SimulationClock
    last_flush_wall: float
    session: SimulationSession
    pending_frames: list[TelemetryFrame] = field(default_factory=list)
    flush_retry_at: float = 0.0
    flush_retry_delay: float = PERSIST_RETRY_INITIAL_S
    pending_finish: PendingFinish | None = None

    @property
    def last_frame(self) -> TelemetryFrame | None:
        return self.session.frames[-1] if self.session.frames else None


class RunEngine:
    """Owns the single active run and its supervisor task."""

    def __init__(
        self,
        db: Database,
        hub: ConnectionManager,
        settings: Settings,
        *,
        metrics: Metrics | None = None,
        event_log: EventLogger | None = None,
    ) -> None:
        self._metrics = metrics
        self._event_log = event_log or EventLogger()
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
        if self._task is not None and not self._task.done():
            return
        self._stopping = False
        if self._metrics is not None:
            self._metrics.set_run_active(False)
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
            except Exception as exc:
                self._event_log.emit(
                    __name__, LogEvent.UNHANDLED_EXCEPTION, level=logging.ERROR, error=exc
                )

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
            if self._active is not None and not await self._abort_active(self._active, "user_stop"):
                raise self._pending_save_error()
            run_seed = DEFAULT_SEEDS[scenario_id] if seed is None else seed
            run_speed = self._speed if speed is None else speed
            meta, session = self._prepare_run(scenario, run_seed, run_speed)
            await self._db.create_run(meta)
            self._activate_run(meta, session)
            return meta

    async def restart_run(self, run_id: str) -> RunMeta:
        async with self._lock:
            prior = self._active
            if prior is None or prior.meta.id != run_id or prior.session.finished:
                raise ApiError(409, ErrorCode.NO_ACTIVE_RUN, "That run is no longer active")
            meta, session = self._prepare_run(
                prior.meta.scenario, prior.meta.seed, prior.clock.speed
            )
            # Prepare tick zero before committing so a failed preparation leaves the old run live.
            initial_event_count = len(session.events)
            initial_tick = session.step()
            events = (*prior.session.events, prior.session.preview_restart())
            summary = summarize(prior.session.frames, events, SummaryStatus.ABORTED)
            finished = self._finish_snapshot(prior, summary, events, ended_at=meta.startedAt)
            try:
                await self._db.replace_run(
                    finished.meta, finished.summary, finished.events, finished.frames, meta
                )
            except Exception as exc:
                self._event_log.emit(
                    __name__,
                    LogEvent.DB_FLUSH_ERROR,
                    level=logging.ERROR,
                    run_id=prior.meta.id,
                    scenario_id=prior.meta.scenarioId,
                    error=exc,
                )
                raise ApiError(
                    503, ErrorCode.INTERNAL_ERROR, "The run could not be restarted; try again"
                ) from exc

            self._publish_finish(finished)
            next_run = self._activate_run(meta, session, events_before_tick=initial_event_count)
            self._emit_tick(next_run, initial_tick)
            return meta

    async def stop_run(self, reason: str = "user_stop") -> str | None:
        async with self._lock:
            run = self._active
            if run is None:
                return None
            if not await self._abort_active(run, reason):
                raise self._pending_save_error()
            return run.meta.id

    async def set_speed(self, speed: float) -> float:
        async with self._lock:
            run = self._active
            if run is None or run.session.finished:
                raise ApiError(409, ErrorCode.NO_ACTIVE_RUN, "No run is active")
            now = asyncio.get_running_loop().time()
            self._reanchor_if_behind(run, now)
            run.clock.change_speed(now, speed)
            self._speed = speed
            self._wake.set()
            return speed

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
            speed=run.clock.speed,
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
                events=[event for event in run.session.events if event.type not in TERMINAL_EVENTS],
                simSpeed=run.clock.speed,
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
                if self._stopping:
                    return
                run = self._active
                if run is None:
                    self._wake.clear()
                else:
                    has_run = True
                    now = loop.time()
                    if run.pending_finish is None:
                        await self._advance_run(run, now)
                    elif now >= run.pending_finish.retry_at:
                        await self._persist_finish(run)

                    if self._active is run:
                        now = loop.time()
                        if run.pending_finish is not None:
                            wait_timeout = max(MIN_LOOP_SLEEP_S, run.pending_finish.retry_at - now)
                        else:
                            remaining = run.clock.time_until_tick(now, run.session.tick_index)
                            wait_timeout = max(MIN_LOOP_SLEEP_S, min(remaining, MAX_LOOP_SLEEP_S))
                        self._wake.clear()

            if not has_run:
                await self._wake.wait()
            elif wait_timeout is not None:
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._wake.wait(), timeout=wait_timeout)

    # -- internals ---------------------------------------------------------

    @staticmethod
    def _prepare_run(
        scenario: ScenarioInfo, run_seed: int, run_speed: float
    ) -> tuple[RunMeta, SimulationSession]:
        run_id = f"{scenario.id}-{secrets.token_hex(3)}"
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
        return meta, session

    def _activate_run(
        self, meta: RunMeta, session: SimulationSession, *, events_before_tick: int | None = None
    ) -> ActiveRun:
        loop = asyncio.get_running_loop()
        now = loop.time()
        run = ActiveRun(
            meta=meta,
            clock=SimulationClock(anchor_wall=now, speed=meta.speed),
            last_flush_wall=now,
            session=session,
        )
        self._active = run
        self._speed = meta.speed
        if self._metrics is not None:
            self._metrics.set_run_active(True)
        self._event_log.emit(
            __name__, LogEvent.RUN_STARTED, run_id=meta.id, scenario_id=meta.scenarioId
        )
        self._hub.broadcast({"type": "run_started", "run": meta.model_dump(mode="json")})
        for event in session.events[:events_before_tick]:
            self._broadcast_event(event)
        self._wake.set()
        return run

    @staticmethod
    def _pending_save_error() -> ApiError:
        return ApiError(503, ErrorCode.INTERNAL_ERROR, "The previous run has not been saved yet")

    async def _advance_run(self, run: ActiveRun, now: float) -> None:
        loop = asyncio.get_running_loop()
        if self._metrics is not None:
            deadline = run.clock.time_until_tick(now, run.session.tick_index)
            self._metrics.observe_engine_lag(max(0.0, -deadline))
        self._reanchor_if_behind(run, now)
        for _ in range(run.clock.due_count(now, run.session.tick_index)):
            try:
                tick = run.session.step()
            except Exception as exc:
                self._event_log.emit(
                    __name__,
                    LogEvent.SIMULATION_ERROR,
                    level=logging.ERROR,
                    run_id=run.meta.id,
                    scenario_id=run.meta.scenarioId,
                    error=exc,
                )
                await self._abort_active(run, "internal_error")
                return

            self._emit_tick(run, tick)
            if tick.finished:
                await self._finish_active(run, status=tick.status or SummaryStatus.ABORTED)
                return

        now = loop.time()
        if (
            run.pending_frames
            and now >= run.flush_retry_at
            and (
                len(run.pending_frames) >= FLUSH_FRAME_BATCH
                or now - run.last_flush_wall >= FLUSH_INTERVAL_WALL_S
            )
        ):
            await self._flush(run)

    def _reanchor_if_behind(self, run: ActiveRun, now: float) -> None:
        lag = run.clock.reanchor_if_behind(now, run.session.tick_index)
        if lag:
            self._event_log.emit(
                __name__,
                LogEvent.ENGINE_REANCHORED,
                level=logging.WARNING,
                run_id=run.meta.id,
                scenario_id=run.meta.scenarioId,
                lag_ticks=lag,
            )

    def _emit_tick(self, run: ActiveRun, tick: SimulationTick) -> None:
        # Each 10 ms step can emit events, but only every fifth emits a frame.
        # When a step has both, send its frame first and its events in eventSeq order.
        frame = tick.frame
        if frame is not None:
            run.pending_frames.append(frame)
            if self._metrics is not None:
                self._metrics.frame_emitted()
            self._hub.broadcast(
                {"type": "frame", "runId": run.meta.id, "frame": frame.model_dump(mode="json")}
            )
        for event in tick.events:
            if event.type not in TERMINAL_EVENTS:
                self._broadcast_event(event)

    def _broadcast_event(self, event: Event) -> None:
        if self._metrics is not None:
            self._metrics.event_emitted(event.severity)
        self._hub.broadcast(
            {
                "type": "event",
                "runId": event.runId,
                "event": event.model_dump(mode="json"),
            }
        )

    async def _abort_active(self, run: ActiveRun, reason: str) -> bool:
        if run.pending_finish is None:
            run.session.abort(reason)
            return await self._finish_active(run, status=SummaryStatus.ABORTED)
        return await self._persist_finish(run)

    async def _flush(self, run: ActiveRun) -> None:
        loop = asyncio.get_running_loop()
        try:
            await self._db.flush_batch(run.meta.id, run.pending_frames, run.session.events)
        except Exception as exc:
            self._event_log.emit(
                __name__,
                LogEvent.DB_FLUSH_ERROR,
                level=logging.ERROR,
                run_id=run.meta.id,
                scenario_id=run.meta.scenarioId,
                error=exc,
            )
            run.flush_retry_at = loop.time() + run.flush_retry_delay
            run.flush_retry_delay = min(run.flush_retry_delay * 2, PERSIST_RETRY_MAX_S)
            return
        run.pending_frames.clear()
        run.last_flush_wall = loop.time()
        run.flush_retry_at = 0.0
        run.flush_retry_delay = PERSIST_RETRY_INITIAL_S

    async def _finish_active(self, run: ActiveRun, *, status: SummaryStatus) -> bool:
        if self._active is not run:
            return False
        events = tuple(run.session.events)
        summary = summarize(run.session.frames, events, status)
        run.pending_finish = self._finish_snapshot(run, summary, events, ended_at=datetime.now(UTC))
        self._wake.set()
        return await self._persist_finish(run)

    @staticmethod
    def _finish_snapshot(
        run: ActiveRun, summary: RunSummary, events: tuple[Event, ...], *, ended_at: datetime
    ) -> PendingFinish:
        status = (
            RunStatus.COMPLETED if summary.status is SummaryStatus.COMPLETED else RunStatus.ABORTED
        )
        meta = run.meta.model_copy(
            update={"endedAt": ended_at, "durationS": summary.durationS, "status": status}
        )
        return PendingFinish(meta, summary, events, tuple(run.pending_frames))

    async def _persist_finish(self, run: ActiveRun) -> bool:
        pending = run.pending_finish
        assert pending is not None
        try:
            await self._db.finish_run(pending.meta, pending.summary, pending.events, pending.frames)
        except Exception as exc:
            self._event_log.emit(
                __name__,
                LogEvent.DB_FLUSH_ERROR,
                level=logging.ERROR,
                run_id=run.meta.id,
                scenario_id=run.meta.scenarioId,
                error=exc,
            )
            pending.retry_at = asyncio.get_running_loop().time() + pending.retry_delay
            pending.retry_delay = min(pending.retry_delay * 2, PERSIST_RETRY_MAX_S)
            return False

        self._publish_finish(pending)
        return True

    def _publish_finish(self, pending: PendingFinish) -> None:
        # Terminal events and run_finished become visible together, after the
        # archive can return the same summary and all frames.
        for event in pending.events:
            if event.type in TERMINAL_EVENTS:
                self._broadcast_event(event)
        self._hub.broadcast(
            {
                "type": "run_finished",
                "run": pending.meta.model_dump(mode="json"),
                "summary": pending.summary.model_dump(mode="json"),
            }
        )
        self._active = None
        if self._metrics is not None:
            self._metrics.set_run_active(False)
            self._metrics.run_finalized(pending.summary.status)
        self._event_log.emit(
            __name__,
            LogEvent.RUN_FINISHED,
            run_id=pending.meta.id,
            scenario_id=pending.meta.scenarioId,
        )
        self._wake.set()
