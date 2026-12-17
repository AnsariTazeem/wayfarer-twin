"""Telemetry frame contract (schema version 1.0)."""

from __future__ import annotations

import math
from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import ConfigDict, Field, field_validator, model_validator

from app.schemas.base import ROBOT_ID, SCHEMA_VERSION, ContractModel, RunId, UtcTimestamp

LIDAR_RAYS = 240
LIDAR_RANGE_MIN_M = 0.02
LIDAR_RANGE_MAX_M = 6.5
FRAME_PERIOD_S = 0.05
T_CLOCK_TOLERANCE_S = 1e-6
ANGLE_LIMIT_RAD = 3.1416


class FrameStatus(StrEnum):
    MOVING = "moving"
    TURNING = "turning"
    BLOCKED = "blocked"
    RETURNING = "returning"
    DOCKING = "docking"
    DOCKED = "docked"
    ABORTED = "aborted"


class Pose(ContractModel):
    x: float = Field(ge=-20, le=20)
    y: float = Field(ge=-20, le=20)
    theta: float = Field(ge=-ANGLE_LIMIT_RAD, le=ANGLE_LIMIT_RAD)


class Twist(ContractModel):
    v: float = Field(ge=-1.5, le=1.5)
    omega: float = Field(ge=-4, le=4)


class ErrorMetrics(ContractModel):
    positionM: float = Field(ge=0)
    headingRad: float = Field(ge=0, le=ANGLE_LIMIT_RAD)
    odomDriftM: float = Field(ge=0)


class BatteryData(ContractModel):
    socPct: float = Field(ge=0, le=100)
    voltageV: float = Field(ge=0, le=30)
    currentA: float = Field(ge=0, le=60)
    powerW: float = Field(ge=0)
    temperatureC: float = Field(ge=-40, le=200)


class ImuData(ContractModel):
    yawRate: float = Field(ge=-10, le=10)
    ax: float = Field(ge=-30, le=30)
    ay: float = Field(ge=-30, le=30)
    bias: float = Field(ge=0, le=5)


class WheelsData(ContractModel):
    leftRadS: float = Field(ge=-60, le=60)
    rightRadS: float = Field(ge=-60, le=60)
    tractionL: float = Field(ge=0, le=1)
    tractionR: float = Field(ge=0, le=1)


_LIDAR_CONDITIONALS = {
    "allOf": [
        {
            "if": {"properties": {"valid": {"const": True}}, "required": ["valid"]},
            "then": {
                "properties": {
                    "rangesM": {"minItems": LIDAR_RAYS, "maxItems": LIDAR_RAYS},
                    "minRangeM": {"type": "number"},
                    "frontRangeM": {"type": "number"},
                }
            },
        },
        {
            "if": {"properties": {"valid": {"const": False}}, "required": ["valid"]},
            "then": {
                "properties": {
                    "rangesM": {"maxItems": 0},
                    "minRangeM": {"type": "null"},
                    "frontRangeM": {"type": "null"},
                    "drops": {"minimum": 1},
                }
            },
        },
    ]
}

LidarRange = Annotated[float, Field(ge=LIDAR_RANGE_MIN_M, le=LIDAR_RANGE_MAX_M)]


class LidarData(ContractModel):
    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        validate_default=True,
        json_schema_extra=_LIDAR_CONDITIONALS,
    )

    valid: bool
    rangesM: list[LidarRange] = Field(max_length=LIDAR_RAYS)
    minRangeM: float | None = Field(ge=LIDAR_RANGE_MIN_M, le=LIDAR_RANGE_MAX_M)
    frontRangeM: float | None = Field(ge=LIDAR_RANGE_MIN_M, le=LIDAR_RANGE_MAX_M)
    drops: int = Field(ge=0)

    @model_validator(mode="after")
    def _check_scan_consistency(self) -> Self:
        if self.valid:
            if len(self.rangesM) != LIDAR_RAYS:
                raise ValueError(f"a valid scan must contain exactly {LIDAR_RAYS} ranges")
            if self.minRangeM is None or self.frontRangeM is None:
                raise ValueError("a valid scan must report minRangeM and frontRangeM")
        else:
            if self.rangesM:
                raise ValueError("an invalid scan must have an empty rangesM list")
            if self.minRangeM is not None or self.frontRangeM is not None:
                raise ValueError("an invalid scan must report null minRangeM and frontRangeM")
            if self.drops < 1:
                raise ValueError("an invalid scan must have drops >= 1")
        return self


class Sensors(ContractModel):
    battery: BatteryData
    imu: ImuData
    wheels: WheelsData
    lidar: LidarData


class TelemetryFrame(ContractModel):
    schemaVersion: Literal["1.0"]
    runId: RunId
    robotId: Literal["RIL-ROVER-01"]
    seq: int = Field(ge=0)
    t: float = Field(ge=0)
    wallTime: UtcTimestamp
    status: FrameStatus
    targetWaypoint: int = Field(ge=0, le=8)
    pose: Pose
    expectedPose: Pose
    odomPose: Pose
    velocity: Twist
    commanded: Twist
    error: ErrorMetrics
    sensors: Sensors
    activeObstacles: list[str] = Field(json_schema_extra={"uniqueItems": True})

    @field_validator("activeObstacles")
    @classmethod
    def _check_unique_obstacles(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("activeObstacles must not contain duplicates")
        return value

    @model_validator(mode="after")
    def _check_clock(self) -> Self:
        expected_t = self.seq * FRAME_PERIOD_S
        if not math.isclose(self.t, expected_t, abs_tol=T_CLOCK_TOLERANCE_S):
            raise ValueError(f"t must equal seq * {FRAME_PERIOD_S} (expected {expected_t})")
        return self


__all__ = [
    "BatteryData",
    "ErrorMetrics",
    "FrameStatus",
    "ImuData",
    "LidarData",
    "Pose",
    "Sensors",
    "TelemetryFrame",
    "Twist",
    "WheelsData",
    "ROBOT_ID",
    "SCHEMA_VERSION",
]
