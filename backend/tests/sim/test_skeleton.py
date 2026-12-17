"""Placeholder skeleton motion tests."""

from __future__ import annotations

import math
from datetime import UTC, datetime

import pytest
from app.schemas import TelemetryFrame
from app.sim.skeleton import build_skeleton_frame, wrap_pi

RUN_ID = "nominal-patrol-abc123"


@pytest.mark.parametrize("seq", [0, 1, 20, 100])
def test_skeleton_frame_is_schema_valid_and_clocked_at_20hz(seq: int) -> None:
    frame = build_skeleton_frame(RUN_ID, 1, seq)

    validated = TelemetryFrame.model_validate(frame.model_dump(mode="json"))
    assert validated.model_dump(mode="json") == frame.model_dump(mode="json")
    assert frame.schemaVersion == "1.0"
    assert frame.runId == RUN_ID
    assert frame.robotId == "RIL-ROVER-01"
    assert frame.seq == seq
    assert frame.t == pytest.approx(seq * 0.05)
    assert frame.wallTime.tzinfo is not None
    assert frame.sensors.lidar.valid is True
    assert len(frame.sensors.lidar.rangesM) == 240
    assert frame.sensors.lidar.drops == 0
    assert frame.activeObstacles == []


def test_skeleton_motion_is_deterministic_and_moves_inside_the_arena() -> None:
    fixed_wall_time = datetime(2026, 12, 17, 10, 0, 0, tzinfo=UTC)
    first = [build_skeleton_frame(RUN_ID, 1, seq, wall_time=fixed_wall_time) for seq in range(101)]
    again = [build_skeleton_frame(RUN_ID, 1, seq, wall_time=fixed_wall_time) for seq in range(101)]
    other_seed = build_skeleton_frame(RUN_ID, 2, 40, wall_time=fixed_wall_time)

    assert [frame.model_dump(mode="json") for frame in first] == [
        frame.model_dump(mode="json") for frame in again
    ]
    assert other_seed.model_dump(mode="json") != first[40].model_dump(mode="json")
    assert first[-1].pose.x != first[0].pose.x or first[-1].pose.y != first[0].pose.y

    for frame in first:
        assert abs(frame.pose.x) < 6.85
        assert abs(frame.pose.y) < 4.35
        assert abs(frame.expectedPose.x) < 6.85
        assert abs(frame.expectedPose.y) < 4.35
        assert abs(frame.pose.theta) <= 3.1416
        assert frame.error.positionM >= 0
        assert frame.error.odomDriftM >= 0
        assert 30 <= frame.sensors.battery.temperatureC <= 40
        assert 99 <= frame.sensors.battery.socPct <= 100


@pytest.mark.parametrize(
    ("angle", "expected"),
    [
        (0.0, 0.0),
        (math.pi, math.pi),
        (-math.pi, math.pi),
        (math.pi / 2, math.pi / 2),
        (3 * math.pi / 2, -math.pi / 2),
        (5 * math.pi / 2, math.pi / 2),
        (-5 * math.pi / 2, -math.pi / 2),
    ],
)
def test_wrap_pi(angle: float, expected: float) -> None:
    assert wrap_pi(angle) == pytest.approx(expected)
