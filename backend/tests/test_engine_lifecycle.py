"""Response ordering when start/stop commands race on one active simulation."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

from app.config import Settings
from app.main import create_app
from fastapi.testclient import TestClient


def test_concurrent_starts_and_stops_finalize_each_run_once(tmp_path: Path) -> None:
    app = create_app(Settings(database_path=tmp_path / "concurrent.db"))
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=2) as pool:
        start_gate = Barrier(2)

        def start(scenario_id: str) -> str:
            start_gate.wait(timeout=5)
            response = client.post("/api/sim/start", json={"scenarioId": scenario_id})
            response.raise_for_status()
            return response.json()["run"]["id"]

        run_ids = set(pool.map(start, ("nominal-patrol", "wheel-slip")))
        assert len(run_ids) == 2
        active_id = client.get("/api/sim/status").json()["runId"]
        assert active_id in run_ids
        old_id = next(iter(run_ids - {active_id}))
        archived = client.get(f"/api/runs/{old_id}").json()
        assert archived["status"] == "aborted"
        assert [event["type"] for event in archived["events"]] == ["RUN_STARTED", "RUN_ABORTED"]

        stop_gate = Barrier(2)

        def stop(_: int) -> str | None:
            stop_gate.wait(timeout=5)
            response = client.post("/api/sim/stop")
            response.raise_for_status()
            return response.json()["runId"]

        assert set(pool.map(stop, range(2))) == {active_id, None}
        final_archive = client.get("/api/runs").json()
        assert {item["id"] for item in final_archive} == run_ids
        assert all(item["status"] == "aborted" for item in final_archive)
        for run_id in run_ids:
            detail = client.get(f"/api/runs/{run_id}").json()
            terminal = [event for event in detail["events"] if event["type"] == "RUN_ABORTED"]
            assert len(terminal) == 1
            assert terminal[0]["data"] == {"reason": "user_stop"}
