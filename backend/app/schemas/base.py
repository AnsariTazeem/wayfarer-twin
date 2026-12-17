"""Shared building blocks for the wire contract models."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, PlainSerializer

SCHEMA_VERSION = "1.0"
ROBOT_ID = "RIL-ROVER-01"
RUN_ID_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*-[0-9a-f]{6}$"
SCENARIO_ID_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"


def format_utc_ms(value: datetime) -> str:
    """Format an aware datetime as ISO-8601 UTC with millisecond precision."""
    utc = value.astimezone(UTC)
    return utc.strftime("%Y-%m-%dT%H:%M:%S.") + f"{utc.microsecond // 1000:03d}Z"


UtcTimestamp = Annotated[AwareDatetime, PlainSerializer(format_utc_ms, return_type=str)]
RunId = Annotated[str, Field(pattern=RUN_ID_PATTERN)]


class ContractModel(BaseModel):
    """Base model for every payload that crosses the wire.

    Unknown keys are rejected, non-finite numbers are rejected, and nullable
    fields are always required keys so both ends see the same object shape.
    """

    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        validate_default=True,
    )
