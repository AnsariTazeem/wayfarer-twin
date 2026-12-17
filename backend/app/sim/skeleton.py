"""Placeholder deterministic motion for the walking skeleton.

This module is intentionally thin: it produces schema-valid 20 Hz frames along
a slow circular patrol so the telemetry, WebSocket, persistence and 3D paths
can be exercised end to end. The physics, sensor and scenario cards replace it
with the real rover simulation.
"""

from __future__ import annotations

import math
from datetime import UTC, datetime

from app.schemas import (
    BatteryData,
    ErrorMetrics,
    FrameStatus,
    ImuData,
    LidarData,
    Pose,
    Sensors,
    TelemetryFrame,
    Twist,
    WheelsData,
)
from app.schemas.base import ROBOT_ID, SCHEMA_VERSION
from app.schemas.telemetry import (
    FRAME_PERIOD_S,
    LIDAR_RANGE_MAX_M,
    LIDAR_RAYS,
)

WHEEL_RADIUS_M = 0.085
TRACK_WIDTH_M = 0.36
PATROL_SPEED_MPS = 0.45
DOCK_X = -5.2
DOCK_Y = -3.1
_CENTRE_X = -2.2
_CENTRE_Y = -0.1
_RADIUS_M = math.hypot(DOCK_X - _CENTRE_X, DOCK_Y - _CENTRE_Y)
_START_ANGLE = math.atan2(DOCK_Y - _CENTRE_Y, DOCK_X - _CENTRE_X)
_YAW_RATE = PATROL_SPEED_MPS / _RADIUS_M

_SUPPLY_VOLTAGE_V = 25.2
_DRIVE_CURRENT_A = 1.8


def wrap_pi(angle: float) -> float:
    """Wrap an angle to (-pi, pi]."""
    wrapped = (angle + math.pi) % (2.0 * math.pi) - math.pi
    if wrapped == -math.pi:
        return math.pi
    return wrapped


def build_skeleton_frame(
    run_id: str,
    seed: int,
    seq: int,
    *,
    wall_time: datetime | None = None,
) -> TelemetryFrame:
    """Build one deterministic frame for the placeholder patrol."""
    t = round(seq * FRAME_PERIOD_S, 4)
    angle = _START_ANGLE + _YAW_RATE * t
    nominal_x = _CENTRE_X + _RADIUS_M * math.cos(angle)
    nominal_y = _CENTRE_Y + _RADIUS_M * math.sin(angle)
    nominal_theta = wrap_pi(angle + math.pi / 2.0)
    # Unit vector pointing inward from the circle, i.e. left of travel for
    # counter-clockwise motion; used for small deterministic offsets.
    inward_x = -math.cos(angle)
    inward_y = -math.sin(angle)

    expected = Pose(x=round(nominal_x, 4), y=round(nominal_y, 4), theta=round(nominal_theta, 4))

    wobble = 0.035 * math.sin(0.8 * t + 0.7 * seed)
    observed = Pose(
        x=round(nominal_x + inward_x * wobble, 4),
        y=round(nominal_y + inward_y * wobble, 4),
        theta=round(wrap_pi(nominal_theta + 0.015 * math.sin(0.6 * t + seed)), 4),
    )

    drift = 0.05 * math.sin(0.4 * t + 0.3 + 0.5 * seed)
    odom = Pose(
        x=round(nominal_x + inward_x * drift, 4),
        y=round(nominal_y + inward_y * drift, 4),
        theta=round(wrap_pi(nominal_theta + 0.02 * math.sin(0.3 * t + 0.2)), 4),
    )

    position_error = round(math.hypot(observed.x - expected.x, observed.y - expected.y), 4)
    heading_error = round(abs(wrap_pi(observed.theta - expected.theta)), 4)
    odom_drift = round(math.hypot(odom.x - observed.x, odom.y - observed.y), 4)

    wheel_omega = PATROL_SPEED_MPS / WHEEL_RADIUS_M
    differential = _YAW_RATE * TRACK_WIDTH_M / (2.0 * WHEEL_RADIUS_M)
    left_rad_s = round(wheel_omega - differential, 2)
    right_rad_s = round(wheel_omega + differential, 2)

    timestamp = wall_time or datetime.now(UTC)
    omega = round(_YAW_RATE, 4)
    voltage = _SUPPLY_VOLTAGE_V
    current = _DRIVE_CURRENT_A

    return TelemetryFrame(
        schemaVersion=SCHEMA_VERSION,
        runId=run_id,
        robotId=ROBOT_ID,
        seq=seq,
        t=t,
        wallTime=timestamp,
        status=FrameStatus.MOVING,
        targetWaypoint=1,
        pose=observed,
        expectedPose=expected,
        odomPose=odom,
        velocity=Twist(v=PATROL_SPEED_MPS, omega=omega),
        commanded=Twist(v=PATROL_SPEED_MPS, omega=omega),
        error=ErrorMetrics(
            positionM=position_error,
            headingRad=heading_error,
            odomDriftM=odom_drift,
        ),
        sensors=Sensors(
            battery=BatteryData(
                socPct=round(max(0.0, 100.0 - 0.02 * t), 2),
                voltageV=voltage,
                currentA=current,
                powerW=round(voltage * current, 2),
                temperatureC=round(31.5 + 0.05 * t, 2),
            ),
            imu=ImuData(
                yawRate=round(_YAW_RATE + 0.002 * math.sin(0.5 * t + seed), 4),
                ax=0.0,
                ay=round(PATROL_SPEED_MPS * _YAW_RATE, 4),
                bias=0.0,
            ),
            wheels=WheelsData(
                leftRadS=left_rad_s,
                rightRadS=right_rad_s,
                tractionL=1.0,
                tractionR=1.0,
            ),
            lidar=LidarData(
                valid=True,
                rangesM=[LIDAR_RANGE_MAX_M] * LIDAR_RAYS,
                minRangeM=LIDAR_RANGE_MAX_M,
                frontRangeM=LIDAR_RANGE_MAX_M,
                drops=0,
            ),
        ),
        activeObstacles=[],
    )


__all__ = ["build_skeleton_frame", "wrap_pi"]
