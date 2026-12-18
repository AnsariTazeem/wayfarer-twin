"""REST request, response and error envelope contracts."""

from __future__ import annotations

from enum import StrEnum
from typing import Literal

from pydantic import Field

from app.schemas.base import ContractModel, RunId, UtcTimestamp
from app.schemas.runs import RunMeta
from app.schemas.telemetry import TelemetryFrame

MAX_SEED = 2**31 - 1
MIN_SPEED = 0.5
MAX_SPEED = 4.0


class ErrorCode(StrEnum):
    SCENARIO_NOT_FOUND = "scenario_not_found"
    ACCESS_DENIED = "access_denied"
    ORIGIN_DENIED = "origin_denied"
    RATE_LIMITED = "rate_limited"
    CAPACITY_REACHED = "capacity_reached"
    GUEST_RUN_LIMIT = "guest_run_limit"
    INVALID_REQUEST = "invalid_request"
    RUN_NOT_FOUND = "run_not_found"
    RUN_ACTIVE = "run_active"
    NO_ACTIVE_RUN = "no_active_run"
    INTERNAL_ERROR = "internal_error"


class ErrorDetail(ContractModel):
    code: ErrorCode
    message: str = Field(min_length=1)


class ErrorEnvelope(ContractModel):
    error: ErrorDetail


class AccessSessionResponse(ContractModel):
    token: str = Field(repr=False)
    expiresAt: UtcTimestamp


class AccessTicketResponse(ContractModel):
    ticket: str = Field(repr=False)


class StartRunRequest(ContractModel):
    scenarioId: str = Field(min_length=1)
    seed: int | None = Field(default=None, ge=0, le=MAX_SEED)
    speed: float | None = Field(default=None, ge=MIN_SPEED, le=MAX_SPEED)


class RestartRunRequest(ContractModel):
    runId: RunId


class SpeedRequest(ContractModel):
    speed: float = Field(ge=MIN_SPEED, le=MAX_SPEED)


class HealthResponse(ContractModel):
    status: Literal["ok"]
    engineRunning: bool
    runId: str | None


class SimStartResponse(ContractModel):
    run: RunMeta


class SimStopResponse(ContractModel):
    ok: Literal[True]
    runId: str | None


class SpeedResponse(ContractModel):
    speed: float = Field(ge=MIN_SPEED, le=MAX_SPEED)


class SimStatus(ContractModel):
    running: bool
    runId: str | None
    scenarioId: str | None
    simTimeS: float | None = Field(ge=0)
    speed: float = Field(ge=MIN_SPEED, le=MAX_SPEED)


class FramesResponse(ContractModel):
    runId: RunId
    frames: list[TelemetryFrame]


class OkResponse(ContractModel):
    ok: Literal[True]
