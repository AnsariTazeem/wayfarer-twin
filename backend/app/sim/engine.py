"""Run lifecycle engine: one supervisor task pacing the live simulation.

The walking skeleton emits placeholder deterministic frames at 20 Hz sim time,
broadcasts them through the WebSocket hub, and buffers them for SQLite. The
engine never awaits client I/O; persistence flushes run in short transactions.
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
from app.schemas import (
    EVENT_CATALOGUE,
    ROBOT_ID,
    SCHEMA_VERSION,
    Event,
    EventType,
    HelloMessage,
    RunMeta,
    RunStatus,
    SimStatus,
    SummaryStatus,
    TelemetryFrame,
)
from app.schemas.api import MAX_SEED
from app.schemas.telemetry import FRAME_PERIOD_S
from app.sim.catalogue import DEFAULT_SEEDS, get_scenario, resolve_world
from app.sim.skeleton import build_skeleton_frame
from app.sim.summary import summarize

logger = logging.getLogger(__name__)

FLUSH_INTERVAL_WALL_S = 0.5
FLUSH_FRAME_BATCH = 80
MAX_LOOP_SLEEP_S = 0.02
MIN_LOOP_SLEEP_S = 0.001


@dataclass
class ActiveRun:
    meta: RunMeta
    speed: float
    anchor_wall: float
    last_flush_wall: float
    total_seq: int
    next_seq: int = 0
    frames: list[TelemetryFrame] = field(default_factory=list)
    pending_frames: list[TelemetryFrame] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)
    last_frame: TelemetryFrame | None = None


class RunEngine:
    """Owns the single active run and its supervisor task."""

    def __init__(self, db: Database, hub: ConnectionManager, settings: Settings) -> None:
        self._db = db
        self._hub = hub
        self._settings = settings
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
                await self._finish_active(
                    self._active,
                    status=SummaryStatus.ABORTED,
                    reason="server_restart",
                )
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
                await self._finish_active(
                    self._active,
                    status=SummaryStatus.ABORTED,
                    reason="user_stop",
                )
            run_seed = DEFAULT_SEEDS[scenario_id] if seed is None else seed
            run_speed = self._speed if speed is None else speed
            world = resolve_world(scenario_id)
            run_id = f"{scenario_id}-{secrets.token_hex(3)}"
            started_at = datetime.now(UTC)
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
            total_seq = int(round(self._settings.skeleton_duration_s / FRAME_PERIOD_S))
            run = ActiveRun(
                meta=meta,
                speed=run_speed,
                anchor_wall=now,
                last_flush_wall=now,
                total_seq=total_seq,
            )
            self._active = run
            self._speed = run_speed
            self._hub.broadcast({"type": "run_started", "run": meta.model_dump(mode="json")})
            self._record_event(
                run,
                EventType.RUN_STARTED,
                t=0.0,
                message=f"Run started — {scenario.name} (seed {run_seed})",
                data={"scenarioId": scenario.id, "seed": run_seed},
            )
            self._wake.set()
            return meta

    async def stop_run(self, reason: str = "user_stop") -> str | None:
        async with self._lock:
            run = self._active
            if run is None:
                return None
            await self._finish_active(run, status=SummaryStatus.ABORTED, reason=reason)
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
                events=list(run.events),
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
                    while self._active is run and run.next_seq <= min(due_seq, run.total_seq):
                        frame = build_skeleton_frame(run.meta.id, run.meta.seed, run.next_seq)
                        run.next_seq += 1
                        run.frames.append(frame)
                        run.pending_frames.append(frame)
                        run.last_frame = frame
                        self._hub.broadcast(
                            {
                                "type": "frame",
                                "runId": run.meta.id,
                                "frame": frame.model_dump(mode="json"),
                            }
                        )
                        if run.next_seq > run.total_seq:
                            await self._finish_active(run, status=SummaryStatus.COMPLETED)
                            break
                        now = loop.time()
                        if (
                            len(run.pending_frames) >= FLUSH_FRAME_BATCH
                            or now - run.last_flush_wall >= FLUSH_INTERVAL_WALL_S
                        ):
                            await self._flush(run, now)
                    if self._active is run:
                        next_due = run.anchor_wall + run.next_seq * FRAME_PERIOD_S / run.speed
                        remaining = next_due - loop.time()
                        wait_timeout = max(MIN_LOOP_SLEEP_S, min(remaining, MAX_LOOP_SLEEP_S))
                        self._wake.clear()

            if not has_run:
                await self._wake.wait()
            elif wait_timeout is not None:
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._wake.wait(), timeout=wait_timeout)

    # -- internals ---------------------------------------------------------

    def _record_event(
        self,
        run: ActiveRun,
        event_type: EventType,
        *,
        t: float,
        message: str,
        data: dict[str, str | int | float | bool],
    ) -> Event:
        severity = EVENT_CATALOGUE[event_type][0]
        event = Event(
            eventSeq=len(run.events),
            runId=run.meta.id,
            type=event_type,
            severity=severity,
            t=round(t, 2),
            message=message,
            data=data,
        )
        run.events.append(event)
        self._hub.broadcast(
            {
                "type": "event",
                "runId": run.meta.id,
                "event": event.model_dump(mode="json"),
            }
        )
        return event

    async def _flush(self, run: ActiveRun, now: float) -> None:
        if not run.pending_frames:
            run.last_flush_wall = now
            return
        batch = run.pending_frames
        try:
            await self._db.flush_batch(run.meta.id, batch, run.events)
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
        reason: str | None = None,
    ) -> None:
        if self._active is not run:
            return
        end_t = round(run.frames[-1].t, 2) if run.frames else 0.0
        if status is SummaryStatus.COMPLETED:
            waypoints = sum(1 for event in run.events if event.type is EventType.WAYPOINT_REACHED)
            self._record_event(
                run,
                EventType.RUN_COMPLETED,
                t=end_t,
                message=f"Mission complete in {end_t} s — {waypoints} waypoints reached",
                data={"durationS": end_t, "waypointsReached": waypoints},
            )
        else:
            if reason is None:
                reason = "user_stop"
            self._record_event(
                run,
                EventType.RUN_ABORTED,
                t=end_t,
                message=f"Run aborted ({reason})",
                data={"reason": reason},
            )

        ended_at = datetime.now(UTC)
        run_status = RunStatus.COMPLETED if status is SummaryStatus.COMPLETED else RunStatus.ABORTED
        meta_final = run.meta.model_copy(
            update={"endedAt": ended_at, "durationS": end_t, "status": run_status}
        )
        summary = summarize(run.frames, run.events, status)
        try:
            await self._db.finish_run(meta_final, summary, run.events, run.pending_frames)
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
