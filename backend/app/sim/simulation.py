"""Pure deterministic simulation session shared by live and headless runs.

One session owns the single seeded generator, 100 Hz physics, 20 Hz telemetry,
10 Hz LiDAR scans, and the mission state. It performs no I/O or wall-clock
pacing; callers advance it explicitly and choose how to transport the results.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import numpy as np
from numpy.random import Generator

from app.schemas import (
    ROBOT_ID,
    SCHEMA_VERSION,
    Event,
    ImuData,
    Pose,
    RunMeta,
    RunStatus,
    RunSummary,
    Sensors,
    SummaryStatus,
    TelemetryFrame,
    Twist,
)
from app.schemas.api import MAX_SEED, MAX_SPEED, MIN_SPEED
from app.sim.arena import Arena, OrientedBox
from app.sim.catalogue import get_scenario, resolve_world
from app.sim.mission import EventDraft, MissionState
from app.sim.physics import (
    DT,
    TELEMETRY_EVERY,
    PhysicsModel,
    compute_error_metrics,
    emitted_poses,
    round_half,
)
from app.sim.scenarios import DynamicObstacleConfig, resolve_params
from app.sim.sensors import LIDAR_EVERY, ImuModel, LidarModel, PowerModel, wheel_reading
from app.sim.summary import summarize


@dataclass(frozen=True, slots=True)
class SimulationTick:
    """Result of one 10 ms physics step."""

    frame: TelemetryFrame | None
    events: tuple[Event, ...]
    finished: bool
    status: SummaryStatus | None = None
    abort_reason: str | None = None


@dataclass(frozen=True, slots=True)
class SimulationResult:
    """Complete deterministic result from :func:`run_headless`."""

    meta: RunMeta
    frames: tuple[TelemetryFrame, ...]
    events: tuple[Event, ...]
    summary: RunSummary


class SimulationSession:
    """Mutable state for one scenario execution; contains no I/O or pacing."""

    def __init__(
        self,
        scenario_id: str,
        seed: int,
        run_id: str,
        started_at: datetime | None = None,
    ) -> None:
        scenario = get_scenario(scenario_id)
        if scenario is None:
            raise KeyError(scenario_id)
        if seed < 0:
            raise ValueError("seed must be non-negative")

        self.scenario = scenario
        self.params = resolve_params(scenario_id)
        self.world = resolve_world(scenario_id)
        self.run_id = run_id
        self.started_at = started_at or datetime.now(UTC)
        self.rng: Generator = np.random.default_rng(seed)
        self.arena = Arena.from_world(self.world)
        self.physics = PhysicsModel(
            self.params.physics_config(),
            (self.world.dock.x, self.world.dock.y, self.world.dock.theta),
        )
        self.lidar = LidarModel(self.arena, self.params.sensor_config())
        self.imu = ImuModel(self.params.sensor_config())
        self.power = PowerModel(self.params.sensor_config())
        self.mission = MissionState(
            run_id=run_id,
            scenario_name=scenario.name,
            seed=seed,
            params=self.params,
            waypoints=self.world.waypoints,
        )
        self.tick_index = 0
        self.frames: list[TelemetryFrame] = []
        self.last_imu: ImuData | None = None

        # Prime the cached scan at the run boundary. Tick zero is still a scan
        # tick, so its post-motion reading replaces this bootstrap value.
        self.lidar.scan(self.physics.state.true_pose, self.rng)

    @property
    def events(self) -> list[Event]:
        return self.mission.events

    @property
    def finished(self) -> bool:
        return self.mission.finished

    @property
    def summary_status(self) -> SummaryStatus | None:
        return self.mission.summary_status

    @property
    def abort_reason(self) -> str | None:
        return self.mission.abort_reason

    @property
    def waypoints_reached(self) -> int:
        return self.mission.waypoints_reached

    def step(self, wall_time: datetime | None = None) -> SimulationTick:
        """Advance one 10 ms physics tick and emit telemetry at 20 Hz."""
        if self.finished:
            return SimulationTick(None, (), True, self.summary_status, self.abort_reason)

        tick = self.tick_index
        t = tick * DT
        telemetry_tick = tick % TELEMETRY_EVERY == 0
        scan_tick = tick % LIDAR_EVERY == 0
        obstacle = self.params.dynamic_obstacle
        state = self.physics.state

        drafts: list[EventDraft] = []
        completed_now = False
        if telemetry_tick:
            update = self.mission.update_waypoints(
                t,
                state.observed_pose,
                state.expected_pose,
                speed_mps=state.v_true,
                derate=self.power.derate,
            )
            drafts.extend(update.waypoint_drafts)
            completed_now = update.completed

        def sample_current(rng: Generator) -> None:
            self.power.sample_current(rng, state.v_true, state.omega_true, state.accel_true)

        self.physics.step(
            self.mission.active_command.v,
            self.mission.active_command.omega,
            self.rng,
            expected_v_cmd=self.mission.expected_command.v,
            expected_omega_cmd=self.mission.expected_command.omega,
            telemetry_pre_draw=sample_current,
        )
        self.power.integrate(DT)

        zone = self.params.slip_zone
        drafts.extend(
            self.mission.observe_slip(
                t,
                zone,
                state.in_slip_zone,
                min(state.traction_left, state.traction_right),
            )
        )

        if telemetry_tick:
            self.last_imu = self.imu.sample(
                t, state.v_true, state.omega_true, state.accel_true, self.rng
            )

        if scan_tick:
            active_boxes = self._active_boxes(t, obstacle)
            self.lidar.scan(state.true_pose, self.rng, extra_boxes=active_boxes)
            drafts.extend(self.mission.observe_scan_drop(t, self.lidar.drops))
            drafts.extend(self.mission.observe_obstacle(t, obstacle, self.lidar.front_clearance_m))

        if telemetry_tick:
            drafts.extend(self.mission.observe_imu_bias(t, self.imu.bias_at(t)))
            drafts.extend(
                self.mission.observe_power(t, self.power.temperature_c, self.power.soc_pct)
            )

        if completed_now:
            drafts.extend(self.mission.complete(t))
        else:
            drafts.extend(self.mission.check_max_duration(t))

        if telemetry_tick and not self.finished:
            self.mission.update_status(state.observed_pose)

        frame = None
        if telemetry_tick:
            frame = self._build_frame(t, wall_time or datetime.now(UTC))
            self.frames.append(frame)

        emitted = self.mission.emit(drafts)
        self.tick_index += 1
        return SimulationTick(frame, emitted, self.finished, self.summary_status, self.abort_reason)

    def advance_to_frame(self, wall_time: datetime | None = None) -> SimulationTick:
        """Advance through physics ticks until a frame or terminal state is ready."""
        pending_events: list[Event] = []
        while not self.finished:
            tick = self.step(wall_time=wall_time)
            pending_events.extend(tick.events)
            if tick.frame is not None or tick.finished:
                return SimulationTick(
                    tick.frame,
                    tuple(pending_events),
                    tick.finished,
                    tick.status,
                    tick.abort_reason,
                )
        return SimulationTick(
            None, tuple(pending_events), True, self.summary_status, self.abort_reason
        )

    def abort(self, reason: str = "user_stop") -> tuple[Event, ...]:
        """End a live session without emitting another telemetry frame."""
        if self.finished:
            return ()
        t = tick_time(max(self.tick_index - 1, 0))
        return self.mission.emit(self.mission.abort(t, reason))

    def preview_restart(self) -> Event:
        """Prepare the old attempt for durable replacement before changing live state."""
        return self.mission.preview_abort(tick_time(max(self.tick_index - 1, 0)), "user_restart")

    def _active_boxes(
        self,
        t: float,
        obstacle: DynamicObstacleConfig | None,
    ) -> tuple[OrientedBox, ...]:
        if obstacle is None or not obstacle.appear_at_s <= t < obstacle.remove_at_s:
            return ()
        return (
            OrientedBox(
                center_x=obstacle.x,
                center_y=obstacle.y,
                width_m=obstacle.width_m,
                depth_m=obstacle.depth_m,
                rotation_rad=math.radians(obstacle.rotation_deg),
            ),
        )

    def _active_obstacle_ids(self, t: float) -> list[str]:
        obstacle = self.params.dynamic_obstacle
        if obstacle is not None and obstacle.appear_at_s <= t < obstacle.remove_at_s:
            return [obstacle.id]
        return []

    def _build_frame(self, t: float, wall_time: datetime) -> TelemetryFrame:
        state = self.physics.state
        observed, expected, odom = emitted_poses(state)
        metrics = compute_error_metrics(observed, expected, odom)
        if self.lidar.last_scan is None:
            raise RuntimeError("LiDAR scan must be initialized before the first telemetry frame")
        if self.last_imu is None:
            raise RuntimeError("IMU sample must be initialized before the first telemetry frame")
        return TelemetryFrame(
            schemaVersion=SCHEMA_VERSION,
            runId=self.run_id,
            robotId=ROBOT_ID,
            seq=self.tick_index // TELEMETRY_EVERY,
            t=round_half(t, 2),
            wallTime=wall_time,
            status=self.mission.status,
            targetWaypoint=self.mission.target_waypoint,
            pose=Pose(x=observed.x, y=observed.y, theta=observed.theta),
            expectedPose=Pose(x=expected.x, y=expected.y, theta=expected.theta),
            odomPose=Pose(x=odom.x, y=odom.y, theta=odom.theta),
            velocity=Twist(v=round_half(state.v_true, 4), omega=round_half(state.omega_true, 4)),
            commanded=Twist(
                v=round_half(self.mission.active_command.v, 4),
                omega=round_half(self.mission.active_command.omega, 4),
            ),
            error=metrics,
            sensors=Sensors(
                battery=self.power.battery_data(),
                imu=self.last_imu,
                wheels=wheel_reading(state),
                lidar=self.lidar.last_scan,
            ),
            activeObstacles=self._active_obstacle_ids(t),
        )


def tick_time(tick_index: int) -> float:
    """Convert a 100 Hz tick index to simulation seconds."""
    return tick_index * DT


def run_headless(
    scenario_id: str,
    seed: int | None = None,
    speed: float = 1.0,
) -> SimulationResult:
    """Run a complete scenario without I/O or wall-clock pacing."""
    scenario = get_scenario(scenario_id)
    if scenario is None:
        raise KeyError(scenario_id)
    params = resolve_params(scenario_id)
    run_seed = params.default_seed if seed is None else seed
    if not 0 <= run_seed <= MAX_SEED:
        raise ValueError(f"seed must be between 0 and {MAX_SEED}")
    if not MIN_SPEED <= speed <= MAX_SPEED:
        raise ValueError(f"speed must be between {MIN_SPEED} and {MAX_SPEED}")

    started_at = datetime(2000, 1, 1, tzinfo=UTC)
    run_id = f"{scenario_id}-{run_seed & 0xFFFFFF:06x}"
    session = SimulationSession(scenario_id, run_seed, run_id, started_at)
    while not session.finished:
        session.step(wall_time=started_at + timedelta(seconds=tick_time(session.tick_index)))

    status = session.summary_status or SummaryStatus.ABORTED
    summary = summarize(session.frames, session.events, status)
    ended_at = started_at + timedelta(seconds=summary.durationS)
    meta = RunMeta(
        schemaVersion=SCHEMA_VERSION,
        id=run_id,
        scenarioId=scenario.id,
        scenarioName=scenario.name,
        robotId=ROBOT_ID,
        seed=run_seed,
        startedAt=started_at,
        endedAt=ended_at,
        durationS=summary.durationS,
        status=RunStatus.COMPLETED if status is SummaryStatus.COMPLETED else RunStatus.ABORTED,
        speed=speed,
        scenario=scenario,
        lidarSpec=session.world.lidarSpec,
        world=session.world,
    )
    return SimulationResult(meta, tuple(session.frames), tuple(session.events), summary)


__all__ = [
    "SimulationResult",
    "SimulationSession",
    "SimulationTick",
    "run_headless",
    "tick_time",
]
