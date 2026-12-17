"""Run metadata, summary and detail contracts."""

from __future__ import annotations

from enum import StrEnum
from typing import Literal

from pydantic import Field

from app.schemas.base import SCENARIO_ID_PATTERN, ContractModel, RunId, UtcTimestamp
from app.schemas.events import Event
from app.schemas.scenarios import ScenarioInfo
from app.schemas.world import LidarSpec, WorldSnapshot


class RunStatus(StrEnum):
    RUNNING = "running"
    COMPLETED = "completed"
    ABORTED = "aborted"


class SummaryStatus(StrEnum):
    COMPLETED = "completed"
    ABORTED = "aborted"


class EventCounts(ContractModel):
    info: int = Field(ge=0)
    warning: int = Field(ge=0)
    critical: int = Field(ge=0)


class RunMeta(ContractModel):
    schemaVersion: Literal["1.0"]
    id: RunId
    scenarioId: str = Field(pattern=SCENARIO_ID_PATTERN)
    scenarioName: str = Field(min_length=1)
    robotId: Literal["RIL-ROVER-01"]
    seed: int = Field(ge=0)
    startedAt: UtcTimestamp
    endedAt: UtcTimestamp | None
    durationS: float | None = Field(ge=0)
    status: RunStatus
    speed: float = Field(ge=0.5, le=4.0)
    scenario: ScenarioInfo
    lidarSpec: LidarSpec
    world: WorldSnapshot


class RunSummary(ContractModel):
    durationS: float = Field(ge=0)
    status: SummaryStatus
    distanceM: float = Field(ge=0)
    expectedDistanceM: float = Field(ge=0)
    maxPositionErrorM: float = Field(ge=0)
    meanPositionErrorM: float = Field(ge=0)
    rmsePositionErrorM: float = Field(ge=0)
    maxHeadingErrorDeg: float = Field(ge=0)
    maxOdomDriftM: float = Field(ge=0)
    finalBatteryPct: float = Field(ge=0, le=100)
    minBatteryPct: float = Field(ge=0, le=100)
    maxTempC: float
    peakCurrentA: float = Field(ge=0)
    lidarDrops: int = Field(ge=0)
    maxImuBiasRadS: float = Field(ge=0)
    waypointsReached: int = Field(ge=0, le=7)
    eventCounts: EventCounts


class RunDetail(RunMeta):
    events: list[Event]
    summary: RunSummary | None


class RunListItem(ContractModel):
    id: RunId
    scenarioId: str = Field(pattern=SCENARIO_ID_PATTERN)
    scenarioName: str = Field(min_length=1)
    robotId: Literal["RIL-ROVER-01"]
    seed: int = Field(ge=0)
    startedAt: UtcTimestamp
    endedAt: UtcTimestamp | None
    durationS: float | None = Field(ge=0)
    status: RunStatus
    summary: RunSummary | None
