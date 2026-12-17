"""Pure deterministic simulation session shared by live and headless runs."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import numpy as np
from numpy.random import Generator

from app.schemas import (
    EVENT_CATALOGUE,
    ROBOT_ID,
    SCHEMA_VERSION,
    Event,
    EventType,
    FrameStatus,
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
from app.sim.controller import WaypointCommand, waypoint_command
from app.sim.physics import (
    DT,
    PhysicsModel,
    compute_error_metrics,
    emitted_poses,
    round_half,
)
from app.sim.scenarios import DynamicObstacleConfig, ScenarioParams, resolve_params
from app.sim.sensors import LIDAR_EVERY, ImuModel, LidarModel, PowerModel, wheel_reading
from app.sim.summary import summarize

type JsonValue = str | int | float | bool
_STEP_PRIORITY = {
    EventType.RUN_ABORTED: 0,
    EventType.RUN_COMPLETED: 1,
    EventType.WHEEL_SLIP: 2,
    EventType.OBSTACLE_DETECTED: 2,
    EventType.LIDAR_DROPPED: 2,
    EventType.IMU_BIAS_HIGH: 2,
    EventType.TEMP_WARN: 2,
    EventType.MOTOR_DERATE: 2,
}


@dataclass(frozen=True, slots=True)
class EventDraft:
    type: EventType
    t: float
    message: str
    data: dict[str, JsonValue]


@dataclass(frozen=True, slots=True)
class SimulationTick:
    frame: TelemetryFrame | None
    events: tuple[Event, ...]
    finished: bool
    status: SummaryStatus | None = None
    abort_reason: str | None = None


@dataclass(frozen=True, slots=True)
class SimulationResult:
    meta: RunMeta
    frames: tuple[TelemetryFrame, ...]
    events: tuple[Event, ...]
    summary: RunSummary


class SimulationSession:
    """Mutable state for one scenario execution; contains no I/O or wall pacing."""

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
        self.params: ScenarioParams = resolve_params(scenario_id)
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
        self.controller = self.params.controller_config()
        # Prime the sensor cache at the run boundary. Tick zero is still a scan
        # tick, so its post-motion scan replaces this bootstrap reading.
        self.lidar.scan(self.physics.state.true_pose, self.rng)

        self.tick_index = 0
        self.target_waypoint = 1
        self.returning = False
        self.blocked = False
        self.blocked_since_s = 0.0
        self.clear_since_s: float | None = None
        self.active_command = WaypointCommand(0.0, 0.0)
        self.expected_command = WaypointCommand(0.0, 0.0)
        self.status = FrameStatus.MOVING
        self.last_imu: ImuData | None = None
        self._slip_was_active = False
        self._obstacle_appeared = False
        self._imu_bias_event = False
        self._temp_warn_event = False
        self._derate_event = False
        self._low_battery_event = False
        self._last_drop_event_s = -math.inf
        self._last_drop_count = 0
        self._finished = False
        self._summary_status: SummaryStatus | None = None
        self._abort_reason: str | None = None
        self.events: list[Event] = []
        self.frames: list[TelemetryFrame] = []
        self._append_events(
            [
                EventDraft(
                    type=EventType.RUN_STARTED,
                    t=0.0,
                    message=f"Run started — {scenario.name} (seed {seed})",
                    data={"scenarioId": scenario.id, "seed": seed},
                )
            ]
        )

    @property
    def finished(self) -> bool:
        return self._finished

    @property
    def summary_status(self) -> SummaryStatus | None:
        return self._summary_status

    @property
    def abort_reason(self) -> str | None:
        return self._abort_reason

    def step(self, wall_time: datetime | None = None) -> SimulationTick:
        """Advance one 10 ms physics tick and emit telemetry at 20 Hz."""
        if self._finished:
            return SimulationTick(None, (), True, self._summary_status, self._abort_reason)

        tick = self.tick_index
        t = tick * DT
        telemetry_tick = tick % 5 == 0
        scan_tick = tick % LIDAR_EVERY == 0
        drafts: list[EventDraft] = []
        completed_now = False

        obstacle = self.params.dynamic_obstacle
        if obstacle is not None and not self._obstacle_appeared and t >= obstacle.appear_at_s:
            self._obstacle_appeared = True
            drafts.append(
                EventDraft(
                    EventType.OBSTACLE_APPEARED,
                    t,
                    f"Obstacle {obstacle.id} appeared on the route",
                    {"obstacleId": obstacle.id},
                )
            )

        if telemetry_tick:
            state = self.physics.state
            waypoint = self.world.waypoints[self.target_waypoint]
            distance = math.hypot(
                waypoint.x - state.observed_pose.x, waypoint.y - state.observed_pose.y
            )
            if self.target_waypoint < 8 and distance < self.controller.waypoint_tolerance_m:
                reached = self.target_waypoint
                drafts.append(
                    EventDraft(
                        EventType.WAYPOINT_REACHED,
                        t,
                        f"Waypoint {reached} reached",
                        {"waypoint": reached},
                    )
                )
                self.target_waypoint += 1
                waypoint = self.world.waypoints[self.target_waypoint]
                distance = math.hypot(
                    waypoint.x - state.observed_pose.x,
                    waypoint.y - state.observed_pose.y,
                )

            if (
                self.target_waypoint == 8
                and distance < self.controller.final_dock_tolerance_m
                and abs(state.v_true) < 0.05
            ):
                completed_now = True

            target = (waypoint.x, waypoint.y)
            self.active_command = waypoint_command(
                state.observed_pose,
                target,
                self.controller,
                is_final=self.target_waypoint == 8,
                returning=self.returning,
                blocked=self.blocked,
                derate=self.power.derate,
            )
            self.expected_command = waypoint_command(
                state.expected_pose,
                target,
                self.controller,
                is_final=self.target_waypoint == 8,
                returning=self.returning,
                blocked=self.blocked,
                derate=self.power.derate,
                hold=True,
            )

        state = self.physics.state

        def sample_current(rng: Generator) -> None:
            self.power.sample_current(
                rng,
                state.v_true,
                state.omega_true,
                state.accel_true,
            )

        self.physics.step(
            self.active_command.v,
            self.active_command.omega,
            self.rng,
            expected_v_cmd=self.expected_command.v,
            expected_omega_cmd=self.expected_command.omega,
            telemetry_pre_draw=sample_current,
        )
        self.power.integrate(DT)

        slip_zone = self.params.slip_zone
        slip_active = state.in_slip_zone
        if slip_active and not self._slip_was_active and slip_zone is not None:
            drafts.append(
                EventDraft(
                    EventType.WHEEL_SLIP,
                    t,
                    f"Low traction detected — wheel slip on {slip_zone.id}",
                    {
                        "traction": round_half(min(state.traction_left, state.traction_right), 2),
                        "zoneId": slip_zone.id,
                    },
                )
            )
        elif not slip_active and self._slip_was_active and slip_zone is not None:
            drafts.append(
                EventDraft(
                    EventType.TRACTION_RESTORED,
                    t,
                    f"Traction restored — leaving {slip_zone.id}",
                    {"zoneId": slip_zone.id},
                )
            )
        self._slip_was_active = slip_active

        if telemetry_tick:
            self.last_imu = self.imu.sample(
                t,
                state.v_true,
                state.omega_true,
                state.accel_true,
                self.rng,
            )

        if scan_tick:
            active_boxes = self._active_boxes(t, obstacle)
            scan = self.lidar.scan(state.true_pose, self.rng, extra_boxes=active_boxes)
            if not scan.valid and self.lidar.drops > self._last_drop_count:
                self._last_drop_count = self.lidar.drops
                if t - self._last_drop_event_s >= 1.0 - 1e-9:
                    self._last_drop_event_s = t
                    drafts.append(
                        EventDraft(
                            EventType.LIDAR_DROPPED,
                            t,
                            f"LiDAR scan dropped ({self.lidar.drops} total)",
                            {"drops": self.lidar.drops},
                        )
                    )

            if obstacle is not None:
                obstacle_active = obstacle.appear_at_s <= t < obstacle.remove_at_s
                clearance = self.lidar.front_clearance_m
                if obstacle_active and not self.blocked and clearance < obstacle.guard_stop_m:
                    self.blocked = True
                    self.blocked_since_s = t
                    self.clear_since_s = None
                    rounded_clearance = round_half(clearance, 2)
                    drafts.append(
                        EventDraft(
                            EventType.OBSTACLE_DETECTED,
                            t,
                            f"Front clearance {rounded_clearance} m — guarded stop engaged",
                            {"frontRangeM": rounded_clearance, "obstacleId": obstacle.id},
                        )
                    )
                elif self.blocked:
                    if clearance > obstacle.guard_clear_m:
                        if self.clear_since_s is None:
                            self.clear_since_s = t
                        if t - self.clear_since_s >= obstacle.guard_clear_hold_s - 1e-9:
                            blocked_for = round_half(t - self.blocked_since_s, 2)
                            self.blocked = False
                            self.clear_since_s = None
                            drafts.append(
                                EventDraft(
                                    EventType.PATH_CLEAR,
                                    t,
                                    f"Path clear after {blocked_for} s — resuming patrol",
                                    {"blockedForS": blocked_for},
                                )
                            )
                    else:
                        self.clear_since_s = None

        if telemetry_tick:
            bias = self.imu.bias_at(t)
            if not self._imu_bias_event and bias > self.params.imu_bias_warn_rad_s:
                self._imu_bias_event = True
                rounded_bias = round_half(bias, 4)
                drafts.append(
                    EventDraft(
                        EventType.IMU_BIAS_HIGH,
                        t,
                        f"Gyro bias {rounded_bias} rad/s exceeds warning threshold",
                        {"biasRadS": rounded_bias},
                    )
                )
            if not self._temp_warn_event and self.power.temp_warn_latched:
                self._temp_warn_event = True
                temperature = round_half(self.power.temperature_c, 1)
                drafts.append(
                    EventDraft(
                        EventType.TEMP_WARN,
                        t,
                        f"Motor temperature {temperature} °C — above warning threshold",
                        {"temperatureC": temperature},
                    )
                )
            if not self._derate_event and self.power.derate_latched:
                self._derate_event = True
                temperature = round_half(self.power.temperature_c, 1)
                drafts.append(
                    EventDraft(
                        EventType.MOTOR_DERATE,
                        t,
                        (
                            f"Thermal derate engaged at {temperature} °C "
                            f"(output × {self.params.derate_factor})"
                        ),
                        {"temperatureC": temperature, "factor": self.params.derate_factor},
                    )
                )
            if not self._low_battery_event and self.power.low_battery_latched:
                self._low_battery_event = True
                self.returning = True
                soc = round_half(self.power.soc_pct, 2)
                drafts.append(
                    EventDraft(
                        EventType.LOW_BATTERY,
                        t,
                        f"Battery {soc}% — low battery",
                        {"socPct": soc},
                    )
                )
                drafts.append(
                    EventDraft(
                        EventType.RETURNING_TO_DOCK,
                        t,
                        "Returning to dock along remaining waypoints",
                        {},
                    )
                )

        aborted_now = not completed_now and t >= self.params.max_duration_s - 1e-9
        if completed_now:
            self.status = FrameStatus.DOCKED
            drafts.append(
                EventDraft(
                    EventType.RUN_COMPLETED,
                    t,
                    (
                        f"Mission complete in {round_half(t, 2)} s — "
                        f"{self.waypoints_reached} waypoints reached"
                    ),
                    {"durationS": round_half(t, 2), "waypointsReached": self.waypoints_reached},
                )
            )
        elif aborted_now:
            drafts.append(
                EventDraft(
                    EventType.RUN_ABORTED,
                    t,
                    "Run aborted (max_duration)",
                    {"reason": "max_duration"},
                )
            )
        elif telemetry_tick:
            self.status = self._derive_status()

        frame = None
        if telemetry_tick:
            frame = self._build_frame(t, wall_time or datetime.now(UTC))
            self.frames.append(frame)

        emitted_events = self._append_events(drafts)
        self.tick_index += 1

        if completed_now:
            self._finished = True
            self._summary_status = SummaryStatus.COMPLETED
        elif aborted_now:
            self._finished = True
            self._summary_status = SummaryStatus.ABORTED
            self._abort_reason = "max_duration"

        return SimulationTick(
            frame=frame,
            events=emitted_events,
            finished=self._finished,
            status=self._summary_status,
            abort_reason=self._abort_reason,
        )

    def advance_to_frame(self, wall_time: datetime | None = None) -> SimulationTick:
        """Advance through physics ticks until a frame or terminal state is ready."""
        pending_events: list[Event] = []
        while not self._finished:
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
            None, tuple(pending_events), True, self._summary_status, self._abort_reason
        )

    def abort(self, reason: str = "user_stop") -> tuple[Event, ...]:
        """End a live session without emitting another telemetry frame."""
        if self._finished:
            return ()
        if reason not in {"user_stop", "max_duration", "server_restart", "internal_error"}:
            raise ValueError(f"unsupported abort reason {reason!r}")
        t = self.frames[-1].t if self.frames else 0.0
        events = self._append_events(
            [EventDraft(EventType.RUN_ABORTED, t, f"Run aborted ({reason})", {"reason": reason})]
        )
        self._finished = True
        self._summary_status = SummaryStatus.ABORTED
        self._abort_reason = reason
        return events

    @property
    def waypoints_reached(self) -> int:
        return min(
            7,
            sum(event.type is EventType.WAYPOINT_REACHED for event in self.events),
        )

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

    def _derive_status(self) -> FrameStatus:
        if self.blocked:
            return FrameStatus.BLOCKED
        waypoint = self.world.waypoints[self.target_waypoint]
        state = self.physics.state
        distance = math.hypot(
            waypoint.x - state.observed_pose.x, waypoint.y - state.observed_pose.y
        )
        if self.returning and not (self.target_waypoint == 8 and distance <= 0.75):
            return FrameStatus.RETURNING
        if self.target_waypoint == 8 and distance <= 0.75:
            return FrameStatus.DOCKING
        desired = math.atan2(
            waypoint.y - state.observed_pose.y,
            waypoint.x - state.observed_pose.x,
        )
        heading_error = (desired - state.observed_pose.theta + math.pi) % (2.0 * math.pi) - math.pi
        if abs(heading_error) > self.controller.pivot_threshold_rad:
            return FrameStatus.TURNING
        return FrameStatus.MOVING

    def _build_frame(self, t: float, wall_time: datetime) -> TelemetryFrame:
        state = self.physics.state
        observed, expected, odom = emitted_poses(state)
        metrics = compute_error_metrics(observed, expected, odom)
        if self.lidar.last_scan is None:
            raise RuntimeError("LiDAR scan must be initialized before the first telemetry frame")
        if self.imu.bias_at(t) > self.params.imu_bias_warn_rad_s and not self._imu_bias_event:
            # This branch is defensive only; event evaluation precedes frame assembly.
            raise RuntimeError("IMU bias event evaluation was skipped")
        lidar = self.lidar.last_scan
        if self.last_imu is None:
            raise RuntimeError("IMU sample must be initialized before the first telemetry frame")
        active_obstacles = self._active_obstacle_ids(t)
        return TelemetryFrame(
            schemaVersion=SCHEMA_VERSION,
            runId=self.run_id,
            robotId=ROBOT_ID,
            seq=self.tick_index // 5,
            t=round_half(t, 2),
            wallTime=wall_time,
            status=self.status,
            targetWaypoint=self.target_waypoint,
            pose=Pose(x=observed.x, y=observed.y, theta=observed.theta),
            expectedPose=Pose(x=expected.x, y=expected.y, theta=expected.theta),
            odomPose=Pose(x=odom.x, y=odom.y, theta=odom.theta),
            velocity=Twist(v=round_half(state.v_true, 4), omega=round_half(state.omega_true, 4)),
            commanded=Twist(
                v=round_half(self.active_command.v, 4),
                omega=round_half(self.active_command.omega, 4),
            ),
            error=metrics,
            sensors=Sensors(
                battery=self.power.battery_data(),
                imu=self.last_imu,
                wheels=wheel_reading(state),
                lidar=lidar,
            ),
            activeObstacles=active_obstacles,
        )

    def _active_obstacle_ids(self, t: float) -> list[str]:
        obstacle = self.params.dynamic_obstacle
        if obstacle is not None and obstacle.appear_at_s <= t < obstacle.remove_at_s:
            return [obstacle.id]
        return []

    def _append_events(self, drafts: list[EventDraft]) -> tuple[Event, ...]:
        ordered = sorted(
            enumerate(drafts), key=lambda item: (_STEP_PRIORITY.get(item[1].type, 3), item[0])
        )
        emitted: list[Event] = []
        for _, draft in ordered:
            severity = EVENT_CATALOGUE[draft.type][0]
            event = Event(
                eventSeq=len(self.events),
                runId=self.run_id,
                type=draft.type,
                severity=severity,
                t=round_half(draft.t, 2),
                message=draft.message,
                data=draft.data,
            )
            self.events.append(event)
            emitted.append(event)
        return tuple(emitted)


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


def tick_time(tick_index: int) -> float:
    """Convert a 100 Hz tick index to simulation seconds."""
    return tick_index * DT


__all__ = [
    "SimulationResult",
    "SimulationSession",
    "SimulationTick",
    "run_headless",
]
