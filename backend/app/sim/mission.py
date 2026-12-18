"""Pure mission state and event emission for scenario runs.

The state owns the shared waypoint target, guarded-stop latch, return mode and
all run-event latches. It has no I/O or wall-clock pacing so live and headless
runs can drive it with the same deterministic inputs.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

from app.schemas import (
    ABORT_REASONS,
    EVENT_CATALOGUE,
    Event,
    EventType,
    FrameStatus,
    SummaryStatus,
    Waypoint,
)
from app.sim.controller import (
    FINAL_LEG_DISTANCE_M,
    ControllerConfig,
    WaypointCommand,
    waypoint_command,
)
from app.sim.physics import PoseState, SlipZone, round_half, wrap_pi
from app.sim.scenarios import DynamicObstacleConfig, ScenarioParams

type JsonValue = str | int | float | bool

_EVENT_PRIORITY = {
    EventType.RUN_ABORTED: 0,
    EventType.RUN_COMPLETED: 1,
    EventType.WHEEL_SLIP: 2,
    EventType.OBSTACLE_DETECTED: 2,
    EventType.LIDAR_DROPPED: 2,
    EventType.IMU_BIAS_HIGH: 2,
    EventType.TEMP_WARN: 2,
    EventType.MOTOR_DERATE: 2,
}
_TIME_EPSILON_S = 1e-9


@dataclass(frozen=True, slots=True)
class EventDraft:
    """Unsequenced event produced by one mission-state update."""

    type: EventType
    t: float
    message: str
    data: dict[str, JsonValue]


@dataclass(frozen=True, slots=True)
class WaypointUpdate:
    """Commands and waypoint event produced by one controller update."""

    active: WaypointCommand
    expected: WaypointCommand
    waypoint_drafts: tuple[EventDraft, ...]
    completed: bool


@dataclass(slots=True)
class MissionState:
    """Mutable mission progress for one run."""

    run_id: str
    scenario_name: str
    seed: int
    params: ScenarioParams
    waypoints: Sequence[Waypoint]
    target_waypoint: int = 1
    returning: bool = False
    blocked: bool = False
    blocked_since_s: float = 0.0
    clear_since_s: float | None = None
    status: FrameStatus = FrameStatus.MOVING
    active_command: WaypointCommand = field(default_factory=lambda: WaypointCommand(0.0, 0.0))
    expected_command: WaypointCommand = field(default_factory=lambda: WaypointCommand(0.0, 0.0))
    events: list[Event] = field(default_factory=list)
    finished: bool = False
    summary_status: SummaryStatus | None = None
    abort_reason: str | None = None
    controller: ControllerConfig = field(init=False, repr=False)
    _obstacle_appeared: bool = field(default=False, repr=False)
    _slip_active: bool = field(default=False, repr=False)
    _imu_bias_event: bool = field(default=False, repr=False)
    _temp_warn_event: bool = field(default=False, repr=False)
    _derate_event: bool = field(default=False, repr=False)
    _low_battery_event: bool = field(default=False, repr=False)
    _last_drop_event_s: float = field(default=-math.inf, repr=False)
    _last_drop_count: int = field(default=0, repr=False)

    def __post_init__(self) -> None:
        if len(self.waypoints) < 9:
            raise ValueError("mission state needs the nine route waypoints")
        if self.seed < 0:
            raise ValueError("seed must be non-negative")
        self.controller = self.params.controller_config()
        self.emit(
            [
                EventDraft(
                    type=EventType.RUN_STARTED,
                    t=0.0,
                    message=f"Run started — {self.scenario_name} (seed {self.seed})",
                    data={"scenarioId": self.params.id, "seed": self.seed},
                )
            ]
        )

    @property
    def waypoints_reached(self) -> int:
        return min(
            7,
            sum(event.type is EventType.WAYPOINT_REACHED for event in self.events),
        )

    @property
    def derate(self) -> float:
        """Command scale latched by the thermal derate event."""
        return self.params.derate_factor if self._derate_event else 1.0

    def emit(self, drafts: Iterable[EventDraft]) -> tuple[Event, ...]:
        """Append drafts in contract priority order and assign event sequences."""
        materialized = list(drafts)
        ordered = sorted(
            enumerate(materialized),
            key=lambda item: (_EVENT_PRIORITY.get(item[1].type, 3), item[0]),
        )
        emitted: list[Event] = []
        for _, draft in ordered:
            event = self._next_event(draft)
            self.events.append(event)
            emitted.append(event)
        return tuple(emitted)

    def _next_event(self, draft: EventDraft) -> Event:
        severity, _, _ = EVENT_CATALOGUE[draft.type]
        return Event(
            eventSeq=len(self.events),
            runId=self.run_id,
            type=draft.type,
            severity=severity,
            t=round_half(draft.t, 2),
            message=draft.message,
            data=draft.data,
        )

    def update_waypoints(
        self,
        t: float,
        observed_pose: PoseState,
        expected_pose: PoseState,
        *,
        speed_mps: float,
        derate: float = 1.0,
    ) -> WaypointUpdate:
        """Advance the shared target from the observed pose and command both rovers."""
        drafts: list[EventDraft] = []

        if self.target_waypoint < 8:
            waypoint = self.waypoints[self.target_waypoint]
            distance = math.hypot(
                waypoint.x - observed_pose.x,
                waypoint.y - observed_pose.y,
            )
            if distance < self.controller.waypoint_tolerance_m:
                reached = self.target_waypoint
                self.target_waypoint += 1
                drafts.append(
                    EventDraft(
                        type=EventType.WAYPOINT_REACHED,
                        t=t,
                        message=f"Waypoint {reached} reached",
                        data={"waypoint": reached},
                    )
                )

        waypoint = self.waypoints[self.target_waypoint]
        distance = math.hypot(
            waypoint.x - observed_pose.x,
            waypoint.y - observed_pose.y,
        )
        completed = (
            self.target_waypoint == 8
            and distance < self.controller.final_dock_tolerance_m
            and abs(speed_mps) < 0.05
        )
        flags = {
            "is_final": self.target_waypoint == 8,
            "returning": self.returning,
            "blocked": self.blocked,
            "derate": derate,
        }
        target = (waypoint.x, waypoint.y)
        self.active_command = waypoint_command(observed_pose, target, self.controller, **flags)
        self.expected_command = waypoint_command(
            expected_pose, target, self.controller, hold=True, **flags
        )
        return WaypointUpdate(
            active=self.active_command,
            expected=self.expected_command,
            waypoint_drafts=tuple(drafts),
            completed=completed,
        )

    def observe_obstacle(
        self,
        t: float,
        obstacle: DynamicObstacleConfig | None,
        front_clearance_m: float,
    ) -> tuple[EventDraft, ...]:
        """Track obstacle appearance and the guarded stop/resume thresholds."""
        if obstacle is None:
            return ()
        drafts: list[EventDraft] = []

        if not self._obstacle_appeared and t >= obstacle.appear_at_s - _TIME_EPSILON_S:
            self._obstacle_appeared = True
            drafts.append(
                EventDraft(
                    type=EventType.OBSTACLE_APPEARED,
                    t=t,
                    message=f"Obstacle {obstacle.id} appeared on the route",
                    data={"obstacleId": obstacle.id},
                )
            )

        active = obstacle.appear_at_s <= t < obstacle.remove_at_s
        if active and not self.blocked and front_clearance_m < obstacle.guard_stop_m:
            self.blocked = True
            self.blocked_since_s = t
            self.clear_since_s = None
            clearance = round_half(front_clearance_m, 2)
            drafts.append(
                EventDraft(
                    type=EventType.OBSTACLE_DETECTED,
                    t=t,
                    message=f"Front clearance {clearance} m — guarded stop engaged",
                    data={"frontRangeM": clearance, "obstacleId": obstacle.id},
                )
            )
        elif self.blocked:
            if front_clearance_m > obstacle.guard_clear_m:
                if self.clear_since_s is None:
                    self.clear_since_s = t
                if t - self.clear_since_s >= obstacle.guard_clear_hold_s - _TIME_EPSILON_S:
                    blocked_for = round_half(t - self.blocked_since_s, 2)
                    self.blocked = False
                    self.clear_since_s = None
                    drafts.append(
                        EventDraft(
                            type=EventType.PATH_CLEAR,
                            t=t,
                            message=f"Path clear after {blocked_for} s — resuming patrol",
                            data={"blockedForS": blocked_for},
                        )
                    )
            else:
                self.clear_since_s = None

        return tuple(drafts)

    def observe_slip(
        self,
        t: float,
        zone: SlipZone | None,
        in_zone: bool,
        traction: float,
    ) -> tuple[EventDraft, ...]:
        """Emit slip entry and traction-restored events on state edges."""
        if zone is None:
            return ()
        if in_zone and not self._slip_active:
            self._slip_active = True
            value = round_half(min(traction, 1.0), 2)
            return (
                EventDraft(
                    type=EventType.WHEEL_SLIP,
                    t=t,
                    message=f"Low traction detected — wheel slip on {zone.id}",
                    data={"traction": value, "zoneId": zone.id},
                ),
            )
        if not in_zone and self._slip_active:
            self._slip_active = False
            return (
                EventDraft(
                    type=EventType.TRACTION_RESTORED,
                    t=t,
                    message=f"Traction restored — leaving {zone.id}",
                    data={"zoneId": zone.id},
                ),
            )
        self._slip_active = in_zone
        return ()

    def observe_scan_drop(self, t: float, drops: int) -> tuple[EventDraft, ...]:
        """Rate-limit dropped-scan warnings to once per second of sim time."""
        if drops <= self._last_drop_count:
            return ()
        self._last_drop_count = drops
        if t - self._last_drop_event_s < 1.0 - _TIME_EPSILON_S:
            return ()
        self._last_drop_event_s = t
        return (
            EventDraft(
                type=EventType.LIDAR_DROPPED,
                t=t,
                message=f"LiDAR scan dropped ({drops} total)",
                data={"drops": drops},
            ),
        )

    def observe_imu_bias(self, t: float, bias_rad_s: float) -> tuple[EventDraft, ...]:
        """Latch the first gyro bias warning."""
        if self._imu_bias_event or bias_rad_s <= self.params.imu_bias_warn_rad_s:
            return ()
        self._imu_bias_event = True
        bias = round_half(bias_rad_s, 4)
        return (
            EventDraft(
                type=EventType.IMU_BIAS_HIGH,
                t=t,
                message=f"Gyro bias {bias} rad/s exceeds warning threshold",
                data={"biasRadS": bias},
            ),
        )

    def observe_power(
        self,
        t: float,
        temperature_c: float,
        soc_pct: float,
    ) -> tuple[EventDraft, ...]:
        """Latch thermal and low-battery events; low battery enters return mode."""
        drafts: list[EventDraft] = []

        if not self._temp_warn_event and temperature_c >= self.params.temp_warn_c:
            self._temp_warn_event = True
            temperature = round_half(temperature_c, 1)
            drafts.append(
                EventDraft(
                    type=EventType.TEMP_WARN,
                    t=t,
                    message=f"Motor temperature {temperature} °C — above warning threshold",
                    data={"temperatureC": temperature},
                )
            )

        if not self._derate_event and temperature_c >= self.params.derate_temp_c:
            self._derate_event = True
            temperature = round_half(temperature_c, 1)
            drafts.append(
                EventDraft(
                    type=EventType.MOTOR_DERATE,
                    t=t,
                    message=(
                        f"Thermal derate engaged at {temperature} °C "
                        f"(output × {self.params.derate_factor})"
                    ),
                    data={"temperatureC": temperature, "factor": self.params.derate_factor},
                )
            )

        if not self._low_battery_event and soc_pct <= self.params.low_battery_pct:
            self._low_battery_event = True
            self.returning = True
            soc = round_half(soc_pct, 2)
            drafts.append(
                EventDraft(
                    type=EventType.LOW_BATTERY,
                    t=t,
                    message=f"Battery {soc}% — low battery",
                    data={"socPct": soc},
                )
            )
            drafts.append(
                EventDraft(
                    type=EventType.RETURNING_TO_DOCK,
                    t=t,
                    message="Returning to dock along remaining waypoints",
                    data={},
                )
            )

        return tuple(drafts)

    def update_status(self, observed_pose: PoseState) -> FrameStatus:
        """Derive the frame status from the current mission flags and pose."""
        if self.blocked:
            self.status = FrameStatus.BLOCKED
            return self.status

        waypoint = self.waypoints[self.target_waypoint]
        distance = math.hypot(
            waypoint.x - observed_pose.x,
            waypoint.y - observed_pose.y,
        )
        if self.target_waypoint == 8 and distance <= FINAL_LEG_DISTANCE_M:
            self.status = FrameStatus.DOCKING
            return self.status
        if self.returning:
            self.status = FrameStatus.RETURNING
            return self.status

        desired = math.atan2(waypoint.y - observed_pose.y, waypoint.x - observed_pose.x)
        heading_error = wrap_pi(desired - observed_pose.theta)
        if abs(heading_error) > self.controller.pivot_threshold_rad:
            self.status = FrameStatus.TURNING
        else:
            self.status = FrameStatus.MOVING
        return self.status

    def complete(self, t: float) -> tuple[EventDraft, ...]:
        """Finish successfully and prepare the terminal completion event."""
        if self.finished:
            return ()
        self.finished = True
        self.summary_status = SummaryStatus.COMPLETED
        self.status = FrameStatus.DOCKED
        duration = round_half(t, 2)
        reached = self.waypoints_reached
        return (
            EventDraft(
                type=EventType.RUN_COMPLETED,
                t=t,
                message=f"Mission complete in {duration} s — {reached} waypoints reached",
                data={"durationS": duration, "waypointsReached": reached},
            ),
        )

    def abort(self, t: float, reason: str) -> tuple[EventDraft, ...]:
        """Finish early with a contract-supported abort reason."""
        if self.finished:
            return ()
        draft = self._abort_draft(t, reason)
        self.finished = True
        self.summary_status = SummaryStatus.ABORTED
        self.abort_reason = reason
        return (draft,)

    @staticmethod
    def _abort_draft(t: float, reason: str) -> EventDraft:
        if reason not in ABORT_REASONS:
            raise ValueError(f"unsupported abort reason {reason!r}")
        message = (
            "Run restarted by operator" if reason == "user_restart" else f"Run aborted ({reason})"
        )
        return EventDraft(type=EventType.RUN_ABORTED, t=t, message=message, data={"reason": reason})

    def preview_abort(self, t: float, reason: str) -> Event:
        """Prepare a terminal event without mutating the running mission."""
        if self.finished:
            raise RuntimeError("Cannot preview an abort for a finished mission")
        return self._next_event(self._abort_draft(t, reason))

    def check_max_duration(self, t: float) -> tuple[EventDraft, ...]:
        """Abort when the safety duration cap is reached."""
        if self.finished or t < self.params.max_duration_s - _TIME_EPSILON_S:
            return ()
        return self.abort(t, "max_duration")


__all__ = [
    "EventDraft",
    "MissionState",
    "WaypointUpdate",
]
