"""Mission state and scenario event tests."""

from __future__ import annotations

import math
from dataclasses import replace

import pytest
from app.schemas import EventType, FrameStatus, SummaryStatus
from app.sim.catalogue import get_scenario, resolve_world
from app.sim.mission import EventDraft, MissionState
from app.sim.physics import PoseState
from app.sim.scenarios import resolve_params

RUN_ID = "nominal-patrol-000001"


def _mission(scenario_id: str = "nominal-patrol") -> MissionState:
    scenario = get_scenario(scenario_id)
    assert scenario is not None
    return MissionState(
        run_id=f"{scenario_id}-000001",
        scenario_name=scenario.name,
        seed=resolve_params(scenario_id).default_seed,
        params=resolve_params(scenario_id),
        waypoints=resolve_world(scenario_id).waypoints,
    )


def test_run_start_event_uses_catalogue_severity() -> None:
    mission = _mission()

    assert len(mission.events) == 1
    event = mission.events[0]
    assert event.eventSeq == 0
    assert event.type is EventType.RUN_STARTED
    assert event.message == "Run started — Nominal Patrol (seed 1)"
    assert event.data == {"scenarioId": "nominal-patrol", "seed": 1}
    assert event.severity.value == "info"


def test_waypoint_advance_uses_observed_pose_and_expected_twin_holds() -> None:
    mission = _mission()
    waypoint = mission.waypoints[1]
    observed_far = PoseState(-5.2, -3.1, 0.0)
    observed_near = PoseState(waypoint.x - 0.10, waypoint.y, 0.0)
    expected_at_waypoint = PoseState(waypoint.x - 0.05, waypoint.y, 0.0)

    before_switch = mission.update_waypoints(0.5, observed_far, expected_at_waypoint, speed_mps=0.0)
    assert before_switch.expected.holding is True
    assert before_switch.expected.v == 0.0
    assert before_switch.expected.omega == 0.0
    assert mission.target_waypoint == 1

    update = mission.update_waypoints(1.0, observed_near, expected_at_waypoint, speed_mps=0.3)
    assert mission.target_waypoint == 2
    assert update.waypoint_drafts == (
        EventDraft(EventType.WAYPOINT_REACHED, 1.0, "Waypoint 1 reached", {"waypoint": 1}),
    )
    assert update.active.v > 0.0
    assert update.expected.holding is False

    emitted = mission.emit(update.waypoint_drafts)
    assert emitted[0].eventSeq == 1
    assert emitted[0].data == {"waypoint": 1}
    assert mission.waypoints_reached == 1


def test_final_dock_condition_completes_with_docked_status() -> None:
    mission = _mission()
    mission.target_waypoint = 8
    dock = mission.waypoints[8]
    at_dock = PoseState(dock.x, dock.y, 0.0)

    update = mission.update_waypoints(55.4, at_dock, at_dock, speed_mps=0.01)
    assert update.completed is True

    drafts = mission.complete(55.4)
    emitted = mission.emit(drafts)
    assert mission.finished is True
    assert mission.summary_status is SummaryStatus.COMPLETED
    assert mission.status is FrameStatus.DOCKED
    assert emitted[0].type is EventType.RUN_COMPLETED
    assert emitted[0].message == "Mission complete in 55.4 s — 0 waypoints reached"
    assert emitted[0].data == {"durationS": 55.4, "waypointsReached": 0}


def test_guard_stop_and_automatic_resume_require_continuous_clearance() -> None:
    mission = _mission("blocked-route")
    obstacle = mission.params.dynamic_obstacle
    assert obstacle is not None

    appeared = mission.observe_obstacle(8.5, obstacle, 6.5)
    assert [draft.type for draft in appeared] == [EventType.OBSTACLE_APPEARED]
    assert appeared[0].message == "Obstacle fallen-crate appeared on the route"

    detected = mission.observe_obstacle(9.0, obstacle, 0.55)
    assert [draft.type for draft in detected] == [EventType.OBSTACLE_DETECTED]
    assert mission.blocked is True
    assert mission.blocked_since_s == 9.0
    assert detected[0].data == {"frontRangeM": 0.55, "obstacleId": "fallen-crate"}
    assert detected[0].message == "Front clearance 0.55 m — guarded stop engaged"

    mission.observe_obstacle(19.9, obstacle, 0.85)
    assert mission.clear_since_s == pytest.approx(19.9)
    mission.observe_obstacle(20.2, obstacle, 0.50)
    assert mission.clear_since_s is None
    assert mission.blocked is True

    mission.observe_obstacle(20.8, obstacle, 0.85)
    still_blocked = mission.observe_obstacle(21.3, obstacle, 0.85)
    assert still_blocked == ()
    assert mission.blocked is True

    cleared = mission.observe_obstacle(21.4, obstacle, 0.85)
    assert [draft.type for draft in cleared] == [EventType.PATH_CLEAR]
    assert mission.blocked is False
    assert cleared[0].data == {"blockedForS": 12.4}
    assert cleared[0].message == "Path clear after 12.4 s — resuming patrol"


def test_low_battery_switches_to_returning_with_ordered_events() -> None:
    mission = _mission("battery-thermal")

    drafts = mission.observe_power(30.20, 55.0, 13.9)
    emitted = mission.emit(drafts)

    assert mission.returning is True
    assert [event.type for event in emitted] == [
        EventType.TEMP_WARN,
        EventType.LOW_BATTERY,
        EventType.RETURNING_TO_DOCK,
    ]
    assert emitted[1].data == {"socPct": 13.9}
    assert emitted[1].message == "Battery 13.9% — low battery"
    assert emitted[2].data == {}
    assert emitted[2].message == "Returning to dock along remaining waypoints"


def test_thermal_derate_event_latches_once() -> None:
    mission = _mission("battery-thermal")
    assert mission.derate == 1.0

    first = mission.observe_power(34.30, 61.0, 50.0)
    assert [draft.type for draft in first] == [
        EventType.TEMP_WARN,
        EventType.MOTOR_DERATE,
    ]
    assert mission.derate == 0.72
    assert first[1].data == {"temperatureC": 61.0, "factor": 0.72}
    assert first[1].message == "Thermal derate engaged at 61.0 °C (output × 0.72)"

    second = mission.observe_power(34.40, 61.5, 49.0)
    assert second == ()


def test_status_precedence_covers_blocked_docking_returning_turning_and_moving() -> None:
    mission = _mission()
    waypoints = mission.waypoints

    mission.blocked = True
    assert mission.update_status(PoseState(-5.2, -3.1, 0.0)) is FrameStatus.BLOCKED

    mission.blocked = False
    mission.target_waypoint = 8
    mission.returning = True
    dock = waypoints[8]
    assert mission.update_status(PoseState(dock.x + 0.5, dock.y, math.pi)) is FrameStatus.DOCKING
    assert mission.update_status(PoseState(dock.x + 0.9, dock.y, math.pi)) is FrameStatus.RETURNING

    mission.returning = False
    mission.target_waypoint = 1
    waypoint = waypoints[1]
    assert (
        mission.update_status(PoseState(waypoint.x - 4.0, waypoint.y, math.pi / 2))
        is FrameStatus.TURNING
    )
    assert mission.update_status(PoseState(waypoint.x - 4.0, waypoint.y, 0.0)) is FrameStatus.MOVING


def test_same_tick_events_use_contract_priority_and_sequential_sequences() -> None:
    mission = _mission()

    emitted = mission.emit(
        [
            EventDraft(EventType.PATH_CLEAR, 1.0, "path clear", {"blockedForS": 0.6}),
            EventDraft(EventType.LIDAR_DROPPED, 1.0, "scan dropped", {"drops": 1}),
            EventDraft(
                EventType.RUN_COMPLETED, 1.0, "completed", {"durationS": 1.0, "waypointsReached": 0}
            ),
            EventDraft(EventType.RUN_ABORTED, 1.0, "aborted", {"reason": "user_stop"}),
        ]
    )

    assert [event.type for event in emitted] == [
        EventType.RUN_ABORTED,
        EventType.RUN_COMPLETED,
        EventType.LIDAR_DROPPED,
        EventType.PATH_CLEAR,
    ]
    assert [event.eventSeq for event in emitted] == [1, 2, 3, 4]
    assert [event.t for event in emitted] == [1.0] * 4


def test_maximum_duration_emits_abort_and_stops_the_mission() -> None:
    mission = _mission()
    mission.params = replace(mission.params, max_duration_s=0.1)

    drafts = mission.check_max_duration(0.1)
    assert drafts != ()
    emitted = mission.emit(drafts)

    assert mission.finished is True
    assert mission.summary_status is SummaryStatus.ABORTED
    assert mission.abort_reason == "max_duration"
    assert emitted[0].type is EventType.RUN_ABORTED
    assert emitted[0].message == "Run aborted (max_duration)"
    assert emitted[0].data == {"reason": "max_duration"}

    completed = _mission()
    completed.complete(0.1)
    assert completed.check_max_duration(0.1) == ()


def test_wheel_slip_events_fire_once_per_zone_entry() -> None:
    mission = _mission("wheel-slip")
    zone = mission.params.slip_zone
    assert zone is not None

    entered = mission.observe_slip(30.54, zone, True, 0.55)
    assert [draft.type for draft in entered] == [EventType.WHEEL_SLIP]
    assert entered[0].data == {"traction": 0.55, "zoneId": "north-spill"}
    assert entered[0].message == "Low traction detected — wheel slip on north-spill"
    mission.emit(entered)

    assert mission.observe_slip(31.0, zone, True, 0.52) == ()
    restored = mission.observe_slip(38.99, zone, False, 1.0)
    assert [draft.type for draft in restored] == [EventType.TRACTION_RESTORED]
    assert restored[0].data == {"zoneId": "north-spill"}
    assert restored[0].message == "Traction restored — leaving north-spill"


def test_lidar_drop_events_are_rate_limited() -> None:
    mission = _mission("sensor-fault")

    first = mission.observe_scan_drop(1.0, 1)
    assert [draft.type for draft in first] == [EventType.LIDAR_DROPPED]
    assert first[0].data == {"drops": 1}
    assert first[0].message == "LiDAR scan dropped (1 total)"

    assert mission.observe_scan_drop(1.5, 2) == ()
    second = mission.observe_scan_drop(2.0, 3)
    assert [draft.type for draft in second] == [EventType.LIDAR_DROPPED]
    assert second[0].data == {"drops": 3}
    assert mission.observe_scan_drop(2.1, 3) == ()


def test_imu_bias_warning_latches_once() -> None:
    mission = _mission("sensor-fault")

    first = mission.observe_imu_bias(30.05, 0.031)
    assert [draft.type for draft in first] == [EventType.IMU_BIAS_HIGH]
    assert first[0].data == {"biasRadS": 0.031}
    assert first[0].message == "Gyro bias 0.031 rad/s exceeds warning threshold"
    assert mission.observe_imu_bias(31.0, 0.04) == ()
