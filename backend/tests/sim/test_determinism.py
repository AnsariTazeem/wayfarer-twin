"""Seeded scenario replay must produce stable canonical hashes."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Any

import pytest
from app.schemas.api import MAX_SEED
from app.sim.scenarios import resolve_params
from app.sim.simulation import run_headless

SCENARIO_IDS = (
    "nominal-patrol",
    "wheel-slip",
    "blocked-route",
    "sensor-fault",
    "battery-thermal",
    "aggressive-courier",
)


@dataclass(frozen=True, slots=True)
class HashPair:
    first: str
    second: str


def canonical_hash(scenario_id: str, seed: int) -> str:
    result = run_headless(scenario_id, seed=seed)
    frames: list[dict[str, Any]] = []
    for frame in result.frames:
        payload = frame.model_dump(mode="json")
        payload["runId"] = "normalized-run"
        payload["wallTime"] = "normalized-time"
        frames.append(payload)

    events = [event.model_dump(mode="json") for event in result.events]
    for event in events:
        event["runId"] = "normalized-run"

    canonical = json.dumps(
        {"frames": frames, "events": events},
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


@pytest.fixture(scope="module")
def default_seed_hashes() -> dict[str, HashPair]:
    pairs: dict[str, HashPair] = {}
    for scenario_id in SCENARIO_IDS:
        seed = resolve_params(scenario_id).default_seed
        pairs[scenario_id] = HashPair(
            canonical_hash(scenario_id, seed),
            canonical_hash(scenario_id, seed),
        )
    return pairs


@pytest.mark.parametrize("scenario_id", SCENARIO_IDS)
def test_same_scenario_and_seed_have_identical_hashes(
    scenario_id: str, default_seed_hashes: dict[str, HashPair]
) -> None:
    pair = default_seed_hashes[scenario_id]
    assert pair.first == pair.second
    assert len(pair.first) == 64
    assert all(character in "0123456789abcdef" for character in pair.first)


def test_different_seed_changes_noise_sensitive_run_hash(
    default_seed_hashes: dict[str, HashPair],
) -> None:
    assert default_seed_hashes["sensor-fault"].first != canonical_hash("sensor-fault", 6)


def test_headless_inputs_follow_api_bounds() -> None:
    with pytest.raises(KeyError, match="missing-scenario"):
        run_headless("missing-scenario")
    with pytest.raises(ValueError, match=f"0 and {MAX_SEED}"):
        run_headless("nominal-patrol", seed=MAX_SEED + 1)
    with pytest.raises(ValueError, match="0.5 and 4.0"):
        run_headless("nominal-patrol", speed=4.1)
