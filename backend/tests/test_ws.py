"""WebSocket sequencing across active-run replacement."""

from __future__ import annotations

from pathlib import Path

from app.config import Settings
from app.main import create_app
from fastapi.testclient import TestClient


def test_restart_finishes_and_archives_old_run_before_next_run(tmp_path: Path) -> None:
    app = create_app(Settings(database_path=tmp_path / "restart.db"))
    with TestClient(app) as client, client.websocket_connect("/ws/live") as websocket:
        assert websocket.receive_json()["type"] == "hello"
        old = client.post("/api/sim/start", json={"scenarioId": "nominal-patrol"}).json()["run"]
        assert websocket.receive_json()["run"]["id"] == old["id"]
        assert websocket.receive_json()["event"]["type"] == "RUN_STARTED"
        first_frame = websocket.receive_json()
        assert first_frame["runId"] == old["id"] and first_frame["frame"]["seq"] == 0

        new = client.post("/api/sim/start", json={"scenarioId": "wheel-slip"}).json()["run"]
        saw_abort = False
        while True:
            message = websocket.receive_json()
            if message["type"] == "frame":
                assert not saw_abort
                assert message["runId"] == old["id"]
            elif message["type"] == "event":
                assert not saw_abort
                assert message["runId"] == old["id"]
                assert message["event"]["type"] == "RUN_ABORTED"
                assert message["event"]["data"] == {"reason": "user_stop"}
                saw_abort = True
            else:
                assert saw_abort
                assert message["type"] == "run_finished"
                assert message["run"]["id"] == old["id"]
                assert message["run"]["status"] == "aborted"
                break

        old_archive = client.get(f"/api/runs/{old['id']}").json()
        assert old_archive["status"] == "aborted"
        assert websocket.receive_json()["run"]["id"] == new["id"]
        assert websocket.receive_json()["event"]["type"] == "RUN_STARTED"
        assert websocket.receive_json()["runId"] == new["id"]
