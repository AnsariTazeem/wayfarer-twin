"""Scenario metadata contract."""

from __future__ import annotations

from enum import StrEnum

from pydantic import Field

from app.schemas.base import SCENARIO_ID_PATTERN, ContractModel


class ScenarioDifficulty(StrEnum):
    NOMINAL = "Nominal"
    MODERATE = "Moderate"
    CHALLENGING = "Challenging"
    SEVERE = "Severe"


class ScenarioInfo(ContractModel):
    id: str = Field(pattern=SCENARIO_ID_PATTERN)
    name: str = Field(min_length=1)
    subtitle: str
    difficulty: ScenarioDifficulty
    tags: list[str]
    description: str = Field(min_length=1)
    observe: list[str]
    estimatedDurationS: float = Field(gt=0)
