"""Clock math and live wall-to-simulation pacing."""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from app.config import Settings
from app.main import create_app
from app.sim.pacing import SimulationClock
from fastapi.testclient import TestClient


def test_speed_changes_preserve_fractional_progress() -> None:
    clock = SimulationClock(anchor_wall=100.0, speed=1.0)
    assert clock.due_count(100.0, next_tick=0) == 1
    assert clock.position(100.0075) == pytest.approx(0.75)
    clock.change_speed(100.0075, 4.0)
    assert clock.position(100.0075) == pytest.approx(0.75)
    assert clock.time_until_tick(100.0075, 1) == pytest.approx(0.000625)
    assert clock.position(100.008) == pytest.approx(0.95)
    clock.change_speed(100.008, 0.5)
    assert clock.due_count(100.008, next_tick=1) == 0
    assert clock.due_count(100.009, next_tick=1) == 1


def test_work_budget_and_lag_reanchor_keep_next_tick() -> None:
    clock = SimulationClock(anchor_wall=0.0, speed=1.0)

    # When exactly 250 ticks behind, catch up in batches of at most 25.
    assert clock.reanchor_if_behind(3.5, next_tick=100) == 0
    assert clock.due_count(3.5, next_tick=100) == 25
    assert clock.due_count(3.5, next_tick=125) == 25
    assert clock.due_count(3.5, next_tick=350) == 1
    assert clock.due_count(3.5, next_tick=351) == 0

    # One tick more re-anchors the clock without running or skipping ahead.
    assert clock.reanchor_if_behind(3.51, next_tick=100) == 251
    assert clock.due_tick(3.51) == 100
    assert clock.due_count(3.51, next_tick=100) == 1
    assert clock.due_count(3.51, next_tick=101) == 0
    assert clock.due_count(3.52, next_tick=101) == 1


@pytest.mark.parametrize(("speed", "tolerance"), [(0.5, 0.2), (1.0, 0.3), (4.0, 0.6)])
def test_live_speed_keeps_wall_clock_pace(tmp_path: Path, speed: float, tolerance: float) -> None:
    app = create_app(Settings(database_path=tmp_path / "pacing.db"))
    with TestClient(app) as client:
        response = client.post(
            "/api/sim/start", json={"scenarioId": "nominal-patrol", "speed": speed}
        )
        response.raise_for_status()
        run_id = response.json()["run"]["id"]
        sampled_at = time.monotonic()
        initial = client.get("/api/sim/status").json()["simTimeS"]
        time.sleep(3.0)
        latest = client.get("/api/sim/status").json()["simTimeS"]
        elapsed = time.monotonic() - sampled_at
        assert latest - initial == pytest.approx(elapsed * speed, abs=tolerance)

        client.post("/api/sim/stop").raise_for_status()
        frames = client.get(f"/api/runs/{run_id}/frames").json()["frames"]
        assert frames
        assert [f["seq"] for f in frames] == list(range(len(frames)))
        assert [f["t"] for f in frames] == pytest.approx([i * 0.05 for i in range(len(frames))])
