"""Export bundle contract."""

from __future__ import annotations

from typing import Literal

from app.schemas.base import ContractModel, UtcTimestamp
from app.schemas.runs import RunDetail
from app.schemas.telemetry import TelemetryFrame


class ExportBundle(ContractModel):
    formatVersion: Literal["1.0"]
    exportedAt: UtcTimestamp
    run: RunDetail
    frames: list[TelemetryFrame]
