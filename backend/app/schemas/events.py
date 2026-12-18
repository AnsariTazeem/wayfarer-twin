"""Run event contract: 15 catalogue types with fixed data keys."""

from __future__ import annotations

from enum import StrEnum
from typing import Self

from pydantic import Field, model_validator

from app.schemas.base import ContractModel, RunId

ABORT_REASONS = frozenset(
    {"user_stop", "user_restart", "max_duration", "server_restart", "internal_error"}
)


class EventType(StrEnum):
    RUN_STARTED = "RUN_STARTED"
    WAYPOINT_REACHED = "WAYPOINT_REACHED"
    WHEEL_SLIP = "WHEEL_SLIP"
    TRACTION_RESTORED = "TRACTION_RESTORED"
    OBSTACLE_APPEARED = "OBSTACLE_APPEARED"
    OBSTACLE_DETECTED = "OBSTACLE_DETECTED"
    PATH_CLEAR = "PATH_CLEAR"
    LIDAR_DROPPED = "LIDAR_DROPPED"
    IMU_BIAS_HIGH = "IMU_BIAS_HIGH"
    TEMP_WARN = "TEMP_WARN"
    MOTOR_DERATE = "MOTOR_DERATE"
    LOW_BATTERY = "LOW_BATTERY"
    RETURNING_TO_DOCK = "RETURNING_TO_DOCK"
    RUN_COMPLETED = "RUN_COMPLETED"
    RUN_ABORTED = "RUN_ABORTED"


class EventSeverity(StrEnum):
    INFO = "info"
    WARNING = "warning"
    CRITICAL = "critical"


# type -> (severity, required data keys, optional data keys)
EVENT_CATALOGUE: dict[EventType, tuple[EventSeverity, frozenset[str], frozenset[str]]] = {
    EventType.RUN_STARTED: (
        EventSeverity.INFO,
        frozenset({"scenarioId", "seed"}),
        frozenset(),
    ),
    EventType.WAYPOINT_REACHED: (
        EventSeverity.INFO,
        frozenset({"waypoint"}),
        frozenset(),
    ),
    EventType.WHEEL_SLIP: (
        EventSeverity.WARNING,
        frozenset({"traction", "zoneId"}),
        frozenset(),
    ),
    EventType.TRACTION_RESTORED: (
        EventSeverity.INFO,
        frozenset({"zoneId"}),
        frozenset(),
    ),
    EventType.OBSTACLE_APPEARED: (
        EventSeverity.INFO,
        frozenset({"obstacleId"}),
        frozenset(),
    ),
    EventType.OBSTACLE_DETECTED: (
        EventSeverity.WARNING,
        frozenset({"frontRangeM"}),
        frozenset({"obstacleId"}),
    ),
    EventType.PATH_CLEAR: (
        EventSeverity.INFO,
        frozenset({"blockedForS"}),
        frozenset(),
    ),
    EventType.LIDAR_DROPPED: (
        EventSeverity.WARNING,
        frozenset({"drops"}),
        frozenset(),
    ),
    EventType.IMU_BIAS_HIGH: (
        EventSeverity.WARNING,
        frozenset({"biasRadS"}),
        frozenset(),
    ),
    EventType.TEMP_WARN: (
        EventSeverity.WARNING,
        frozenset({"temperatureC"}),
        frozenset(),
    ),
    EventType.MOTOR_DERATE: (
        EventSeverity.WARNING,
        frozenset({"temperatureC", "factor"}),
        frozenset(),
    ),
    EventType.LOW_BATTERY: (
        EventSeverity.CRITICAL,
        frozenset({"socPct"}),
        frozenset(),
    ),
    EventType.RETURNING_TO_DOCK: (
        EventSeverity.INFO,
        frozenset(),
        frozenset(),
    ),
    EventType.RUN_COMPLETED: (
        EventSeverity.INFO,
        frozenset({"durationS", "waypointsReached"}),
        frozenset(),
    ),
    EventType.RUN_ABORTED: (
        EventSeverity.CRITICAL,
        frozenset({"reason"}),
        frozenset(),
    ),
}

JsonPrimitive = str | int | float | bool


class Event(ContractModel):
    eventSeq: int = Field(ge=0)
    runId: RunId
    type: EventType
    severity: EventSeverity
    t: float = Field(ge=0)
    message: str = Field(min_length=1)
    data: dict[str, JsonPrimitive]

    @model_validator(mode="after")
    def _check_catalogue(self) -> Self:
        expected_severity, required_keys, optional_keys = EVENT_CATALOGUE[self.type]
        if self.severity is not expected_severity:
            raise ValueError(
                f"{self.type.value} events must use severity '{expected_severity.value}'"
            )
        keys = set(self.data)
        missing = required_keys - keys
        if missing:
            raise ValueError(f"{self.type.value} is missing data keys: {sorted(missing)}")
        extra = keys - required_keys - optional_keys
        if extra:
            raise ValueError(f"{self.type.value} has unexpected data keys: {sorted(extra)}")
        if self.type is EventType.RUN_ABORTED:
            reason = self.data["reason"]
            if reason not in ABORT_REASONS:
                raise ValueError(f"unknown abort reason '{reason}'")
        return self
