"""Server-to-client WebSocket message contracts for /ws/live."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

from app.schemas.api import SimStatus
from app.schemas.base import ContractModel, RunId
from app.schemas.events import Event
from app.schemas.runs import RunMeta, RunSummary
from app.schemas.telemetry import TelemetryFrame


class HelloMessage(ContractModel):
    type: Literal["hello"]
    activeRun: RunMeta | None
    snapshotFrame: TelemetryFrame | None
    events: list[Event]
    simSpeed: float = Field(ge=0.5, le=4.0)
    simStatus: SimStatus


class RunStartedMessage(ContractModel):
    type: Literal["run_started"]
    run: RunMeta


class FrameMessage(ContractModel):
    type: Literal["frame"]
    runId: RunId
    frame: TelemetryFrame


class EventMessage(ContractModel):
    type: Literal["event"]
    runId: RunId
    event: Event


class RunFinishedMessage(ContractModel):
    type: Literal["run_finished"]
    run: RunMeta
    summary: RunSummary


WsMessage = Annotated[
    HelloMessage | RunStartedMessage | FrameMessage | EventMessage | RunFinishedMessage,
    Field(discriminator="type"),
]
