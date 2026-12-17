"""Scenario catalogue and world snapshot tests."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from app.schemas import ScenarioInfo, WorldSnapshot
from app.sim.catalogue import (
    DEFAULT_SEEDS,
    SCENARIOS,
    base_world,
    get_scenario,
    list_scenarios,
    resolve_world,
)

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


def load_fixture(relative_path: str) -> object:
    return json.loads((FIXTURES / relative_path).read_text(encoding="utf-8"))


def test_catalogue_order_ids_and_names() -> None:
    expected = [
        ("nominal-patrol", "Nominal Patrol"),
        ("wheel-slip", "Wet Floor — Wheel Slip"),
        ("blocked-route", "Blocked Route — Obstacle Stop"),
        ("sensor-fault", "Sensor Degradation"),
        ("battery-thermal", "Low Battery & Thermal Stress"),
        ("aggressive-courier", "Aggressive Courier"),
    ]
    assert [(scenario.id, scenario.name) for scenario in SCENARIOS] == expected
    assert [scenario.id for scenario in list_scenarios()] == [item[0] for item in expected]


def test_catalogue_matches_contract_fixture() -> None:
    fixture = load_fixture("scenarios.json")
    assert isinstance(fixture, list)
    assert [scenario.model_dump(mode="json") for scenario in SCENARIOS] == fixture


def test_default_seeds_and_lookup() -> None:
    assert DEFAULT_SEEDS == {
        "nominal-patrol": 1,
        "wheel-slip": 2,
        "blocked-route": 3,
        "sensor-fault": 4,
        "battery-thermal": 5,
        "aggressive-courier": 7,
    }
    assert get_scenario("wheel-slip") is SCENARIOS[1]
    assert get_scenario("unknown") is None


def test_base_world_matches_contract_fixture() -> None:
    world = base_world()
    assert world.model_dump(mode="json") == load_fixture("world/base.json")
    assert world.features.slipPatch is None
    assert world.features.dynamicObstacles == []


@pytest.mark.parametrize("scenario_id", ["wheel-slip", "blocked-route"])
def test_feature_worlds_match_contract_fixtures(scenario_id: str) -> None:
    world = resolve_world(scenario_id)
    fixture = load_fixture(f"world/{scenario_id}.json")
    assert isinstance(fixture, dict)
    assert world.model_dump(mode="json") == fixture
    WorldSnapshot.model_validate(fixture)


@pytest.mark.parametrize(
    "scenario_id",
    ["nominal-patrol", "sensor-fault", "battery-thermal", "aggressive-courier"],
)
def test_other_scenarios_use_the_base_world(scenario_id: str) -> None:
    world = resolve_world(scenario_id)
    assert world.features.slipPatch is None
    assert world.features.dynamicObstacles == []


def test_resolved_worlds_do_not_share_mutable_state() -> None:
    first = resolve_world("wheel-slip")
    first.waypoints[0].x = 99.0
    assert resolve_world("wheel-slip").waypoints[0].x == -5.2
    with pytest.raises(KeyError):
        resolve_world("unknown")


def test_scenarios_validate_as_contract_models() -> None:
    for scenario in SCENARIOS:
        assert ScenarioInfo.model_validate(scenario.model_dump(mode="json")) == scenario
