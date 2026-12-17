"""Default-seed acceptance checks for all six complete scenario runs."""

from __future__ import annotations

from collections import Counter

import pytest
from app.schemas import Event, EventType, FrameStatus, RunStatus, SummaryStatus
from app.sim.simulation import run_headless


def expected_event_message(event: Event, scenario_name: str, seed: int) -> str:
    data = event.data
    match event.type:
        case EventType.RUN_STARTED:
            return f"Run started — {scenario_name} (seed {seed})"
        case EventType.WAYPOINT_REACHED:
            return f"Waypoint {data['waypoint']} reached"
        case EventType.WHEEL_SLIP:
            return f"Low traction detected — wheel slip on {data['zoneId']}"
        case EventType.TRACTION_RESTORED:
            return f"Traction restored — leaving {data['zoneId']}"
        case EventType.OBSTACLE_APPEARED:
            return f"Obstacle {data['obstacleId']} appeared on the route"
        case EventType.OBSTACLE_DETECTED:
            return f"Front clearance {data['frontRangeM']} m — guarded stop engaged"
        case EventType.PATH_CLEAR:
            return f"Path clear after {data['blockedForS']} s — resuming patrol"
        case EventType.LIDAR_DROPPED:
            return f"LiDAR scan dropped ({data['drops']} total)"
        case EventType.IMU_BIAS_HIGH:
            return f"Gyro bias {data['biasRadS']} rad/s exceeds warning threshold"
        case EventType.TEMP_WARN:
            return f"Motor temperature {data['temperatureC']} °C — above warning threshold"
        case EventType.MOTOR_DERATE:
            return (
                f"Thermal derate engaged at {data['temperatureC']} °C (output × {data['factor']})"
            )
        case EventType.LOW_BATTERY:
            return f"Battery {data['socPct']}% — low battery"
        case EventType.RETURNING_TO_DOCK:
            return "Returning to dock along remaining waypoints"
        case EventType.RUN_COMPLETED:
            return (
                f"Mission complete in {data['durationS']} s — "
                f"{data['waypointsReached']} waypoints reached"
            )
        case EventType.RUN_ABORTED:
            return f"Run aborted ({data['reason']})"


@pytest.mark.parametrize(
    "scenario_id",
    [
        "nominal-patrol",
        "wheel-slip",
        "blocked-route",
        "sensor-fault",
        "battery-thermal",
        "aggressive-courier",
    ],
)
def test_default_seed_scenario_targets(scenario_id: str) -> None:
    result = run_headless(scenario_id)
    summary = result.summary
    event_types = [event.type for event in result.events]
    non_waypoint_types = [
        event_type for event_type in event_types if event_type is not EventType.WAYPOINT_REACHED
    ]

    assert result.meta.status is RunStatus.COMPLETED
    assert summary.status is SummaryStatus.COMPLETED
    assert result.frames[-1].status is FrameStatus.DOCKED
    assert result.frames[-1].targetWaypoint == 8
    assert summary.waypointsReached == 7
    assert 30.0 <= summary.durationS <= 73.0
    assert [frame.seq for frame in result.frames] == list(range(len(result.frames)))
    assert all(frame.t == pytest.approx(frame.seq * 0.05) for frame in result.frames)
    assert [event.eventSeq for event in result.events] == list(range(len(result.events)))
    assert all(
        event.message == expected_event_message(event, result.meta.scenarioName, result.meta.seed)
        for event in result.events
    )
    assert non_waypoint_types[0] is EventType.RUN_STARTED
    assert non_waypoint_types[-1] is EventType.RUN_COMPLETED

    if scenario_id == "nominal-patrol":
        assert 52.0 <= summary.durationS <= 60.0
        assert summary.maxPositionErrorM <= 0.10
        assert summary.maxHeadingErrorDeg <= 5.0
        assert summary.maxOdomDriftM <= 0.12
        assert summary.lidarDrops == 0
        assert summary.maxTempC <= 30.0
        assert 74.0 <= summary.finalBatteryPct <= 77.0
        assert summary.eventCounts.warning == 0
        assert summary.eventCounts.critical == 0
        assert non_waypoint_types == [EventType.RUN_STARTED, EventType.RUN_COMPLETED]

    elif scenario_id == "wheel-slip":
        assert 55.0 <= summary.durationS <= 64.0
        assert summary.maxPositionErrorM >= 0.50
        assert summary.maxPositionErrorM >= 5.0 * 0.0529
        assert summary.maxOdomDriftM >= 1.0
        assert result.frames[-1].error.positionM <= 0.15
        assert summary.maxHeadingErrorDeg <= 20.0
        slip = next(event for event in result.events if event.type is EventType.WHEEL_SLIP)
        restored = next(
            event for event in result.events if event.type is EventType.TRACTION_RESTORED
        )
        assert 25.0 <= slip.t <= 35.0
        assert 35.0 <= restored.t <= 45.0

    elif scenario_id == "blocked-route":
        assert 64.0 <= summary.durationS <= 72.0
        blocked_frames = [frame for frame in result.frames if frame.status is FrameStatus.BLOCKED]
        assert 240 <= len(blocked_frames) <= 265
        assert all(
            abs(frame.velocity.v) < 0.02
            for frame in blocked_frames
            if frame.t >= blocked_frames[0].t + 0.5
        )
        appeared = next(
            event for event in result.events if event.type is EventType.OBSTACLE_APPEARED
        )
        detected = next(
            event for event in result.events if event.type is EventType.OBSTACLE_DETECTED
        )
        cleared = next(event for event in result.events if event.type is EventType.PATH_CLEAR)
        assert appeared.t == 8.5
        assert 8.5 <= detected.t <= 10.0
        assert cleared.t >= 21.6
        assert cleared.t - detected.t >= 10.0
        assert any(
            "fallen-crate" in frame.activeObstacles
            for frame in result.frames
            if appeared.t <= frame.t < 21.0
        )
        assert all(
            "fallen-crate" not in frame.activeObstacles
            for frame in result.frames
            if frame.t < appeared.t or frame.t >= 21.0
        )
        assert summary.maxPositionErrorM <= 0.10
        assert summary.maxHeadingErrorDeg <= 6.0

    elif scenario_id == "sensor-fault":
        assert 52.0 <= summary.durationS <= 60.0
        assert summary.lidarDrops >= 10
        assert summary.lidarDrops == 124
        assert sum(not frame.sensors.lidar.valid for frame in result.frames) >= 50
        assert summary.maxImuBiasRadS >= 0.05
        assert summary.maxPositionErrorM <= 0.12
        assert summary.maxHeadingErrorDeg <= 25.0
        dropped = [event for event in result.events if event.type is EventType.LIDAR_DROPPED]
        assert dropped
        assert all(
            right.t - left.t >= 1.0 - 1e-9
            for left, right in zip(dropped, dropped[1:], strict=False)
        )
        assert sum(event.type is EventType.IMU_BIAS_HIGH for event in result.events) == 1

    elif scenario_id == "battery-thermal":
        assert 65.0 <= summary.durationS <= 73.0
        assert summary.maxTempC >= 60.0
        assert summary.minBatteryPct <= 14.0
        assert sum(frame.status is FrameStatus.RETURNING for frame in result.frames) >= 300
        low_battery_index = next(
            index
            for index, event in enumerate(result.events)
            if event.type is EventType.LOW_BATTERY
        )
        assert result.events[low_battery_index + 1].type is EventType.RETURNING_TO_DOCK
        assert result.events[low_battery_index].t == result.events[low_battery_index + 1].t
        assert (
            20.0
            <= next(event.t for event in result.events if event.type is EventType.TEMP_WARN)
            <= 25.0
        )
        assert 29.0 <= result.events[low_battery_index].t <= 32.0
        assert (
            33.0
            <= next(event.t for event in result.events if event.type is EventType.MOTOR_DERATE)
            <= 36.0
        )
        assert summary.maxPositionErrorM <= 0.12

    elif scenario_id == "aggressive-courier":
        assert 30.0 <= summary.durationS <= 38.0
        assert max(abs(frame.commanded.v) for frame in result.frames) >= 0.90
        assert summary.maxTempC >= 30.0
        assert 0.10 <= summary.maxPositionErrorM <= 0.30
        assert summary.maxPositionErrorM >= 2.0 * 0.0529
        assert summary.maxHeadingErrorDeg <= 8.0
        assert summary.eventCounts.warning == 0
        assert non_waypoint_types == [EventType.RUN_STARTED, EventType.RUN_COMPLETED]


def test_event_sequences_have_contract_severity_counts() -> None:
    result = run_headless("battery-thermal")
    counts = Counter(event.severity.value for event in result.events)

    assert result.summary.eventCounts.info == counts["info"]
    assert result.summary.eventCounts.warning == counts["warning"]
    assert result.summary.eventCounts.critical == counts["critical"]
    assert all(event.runId == result.meta.id for event in result.events)
