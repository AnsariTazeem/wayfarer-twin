"""REST API tests against the real app with a temporary database."""

from __future__ import annotations

import re
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from app.config import Settings
from app.main import create_app
from app.schemas import RUN_ID_PATTERN, TelemetryFrame
from app.sim.catalogue import base_world, list_scenarios
from fastapi.testclient import TestClient


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    application = create_app(Settings(database_path=tmp_path / "api.db"))
    with TestClient(application) as test_client:
        yield test_client


def wait_for(predicate, timeout: float = 3.0) -> None:
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > deadline:
            raise AssertionError("condition was not met before the timeout")
        time.sleep(0.01)


def test_scenarios_and_world_match_catalogue(client: TestClient) -> None:
    scenarios = client.get("/api/scenarios")
    world = client.get("/api/world")

    assert scenarios.status_code == 200
    assert scenarios.json() == [scenario.model_dump(mode="json") for scenario in list_scenarios()]
    assert [scenario["id"] for scenario in scenarios.json()] == [
        "nominal-patrol",
        "wheel-slip",
        "blocked-route",
        "sensor-fault",
        "battery-thermal",
        "aggressive-courier",
    ]
    assert world.status_code == 200
    assert world.json() == base_world().model_dump(mode="json")


@pytest.mark.parametrize(
    ("payload", "expected_code", "expected_message"),
    [
        ({"scenarioId": "unknown"}, 400, "Unknown scenario 'unknown'"),
        ({"scenarioId": "nominal-patrol", "speed": 5}, 422, "speed must be between 0.5 and 4.0"),
        ({"scenarioId": "nominal-patrol", "speed": 0.1}, 422, None),
        ({"scenarioId": "nominal-patrol", "seed": -1}, 422, None),
        ({"scenarioId": "nominal-patrol", "unexpected": True}, 422, None),
        ({"seed": 1}, 422, "scenarioId is required"),
        ({}, 422, "scenarioId is required"),
    ],
)
def test_start_validation_errors_use_shared_envelope(
    client: TestClient,
    payload: dict[str, object],
    expected_code: int,
    expected_message: str | None,
) -> None:
    response = client.post("/api/sim/start", json=payload)

    assert response.status_code == expected_code
    body = response.json()
    assert set(body) == {"error"}
    assert set(body["error"]) == {"code", "message"}
    if expected_code == 400:
        assert body["error"]["code"] == "scenario_not_found"
    else:
        assert body["error"]["code"] == "invalid_request"
    assert isinstance(body["error"]["message"], str)
    assert body["error"]["message"]
    if expected_message is not None:
        assert body["error"]["message"] == expected_message


def test_malformed_or_missing_body_returns_invalid_request(client: TestClient) -> None:
    malformed = client.post(
        "/api/sim/start",
        content=b"{not-json",
        headers={"Content-Type": "application/json"},
    )
    missing = client.post("/api/sim/start")

    for response in (malformed, missing):
        assert response.status_code == 422
        error = response.json()["error"]
        assert error["code"] == "invalid_request"
        assert error["message"]


def test_start_status_stop_persists_aborted_run(client: TestClient) -> None:
    started = client.post(
        "/api/sim/start",
        json={"scenarioId": "nominal-patrol", "seed": 3, "speed": 4.0},
    )
    assert started.status_code == 200
    run = started.json()["run"]
    run_id = run["id"]
    assert re.match(RUN_ID_PATTERN, run_id)
    assert run["scenarioId"] == "nominal-patrol"
    assert run["scenarioName"] == "Nominal Patrol"
    assert run["seed"] == 3
    assert run["status"] == "running"
    assert run["speed"] == 4.0
    assert run["endedAt"] is None
    assert run["durationS"] is None
    assert run["world"]["features"] == base_world().model_dump(mode="json")["features"]

    assert client.get("/api/health").json() == {
        "status": "ok",
        "engineRunning": True,
        "runId": run_id,
    }
    status = client.get("/api/sim/status")
    assert status.status_code == 200
    assert status.json()["running"] is True
    assert status.json()["runId"] == run_id
    assert status.json()["scenarioId"] == "nominal-patrol"
    assert status.json()["speed"] == 4.0

    # While the run is active it is hidden from the archive list but readable.
    assert client.get("/api/runs").json() == []
    active_detail = client.get(f"/api/runs/{run_id}")
    assert active_detail.status_code == 200
    assert active_detail.json()["status"] == "running"

    # Wait for at least two live frames to be flushed before stopping.
    def has_frames() -> bool:
        response = client.get(f"/api/runs/{run_id}/frames")
        return response.status_code == 200 and len(response.json()["frames"]) >= 2

    wait_for(has_frames)

    stopped = client.post("/api/sim/stop")
    assert stopped.status_code == 200
    assert stopped.json() == {"ok": True, "runId": run_id}
    assert client.post("/api/sim/stop").json() == {"ok": True, "runId": None}

    assert client.get("/api/health").json() == {
        "status": "ok",
        "engineRunning": False,
        "runId": None,
    }
    assert client.get("/api/sim/status").json() == {
        "running": False,
        "runId": None,
        "scenarioId": None,
        "simTimeS": None,
        "speed": 4.0,
    }

    runs = client.get("/api/runs")
    assert runs.status_code == 200
    listed = runs.json()
    assert [item["id"] for item in listed] == [run_id]
    assert listed[0]["status"] == "aborted"
    assert listed[0]["durationS"] is not None
    assert listed[0]["summary"]["status"] == "aborted"

    detail = client.get(f"/api/runs/{run_id}")
    assert detail.status_code == 200
    detail_body = detail.json()
    assert detail_body["status"] == "aborted"
    assert detail_body["endedAt"] is not None
    assert [event["type"] for event in detail_body["events"]] == [
        "RUN_STARTED",
        "RUN_ABORTED",
    ]
    assert detail_body["events"][0]["severity"] == "info"
    assert detail_body["events"][0]["data"] == {"scenarioId": "nominal-patrol", "seed": 3}
    assert detail_body["events"][1]["severity"] == "critical"
    assert detail_body["events"][1]["data"] == {"reason": "user_stop"}
    assert detail_body["summary"]["status"] == "aborted"
    assert detail_body["summary"]["eventCounts"] == {"info": 1, "warning": 0, "critical": 1}

    frames_response = client.get(f"/api/runs/{run_id}/frames")
    assert frames_response.status_code == 200
    frames_body = frames_response.json()
    assert frames_body["runId"] == run_id
    frames = frames_body["frames"]
    assert len(frames) >= 2
    assert [frame["seq"] for frame in frames] == list(range(len(frames)))
    for frame in frames:
        TelemetryFrame.model_validate(frame)
        assert frame["t"] == pytest.approx(frame["seq"] * 0.05)
        assert frame["runId"] == run_id


def test_starting_another_scenario_aborts_the_active_run(client: TestClient) -> None:
    first = client.post("/api/sim/start", json={"scenarioId": "nominal-patrol", "speed": 4.0})
    assert first.status_code == 200
    first_id = first.json()["run"]["id"]

    def first_has_frame() -> bool:
        response = client.get(f"/api/runs/{first_id}/frames")
        return response.status_code == 200 and len(response.json()["frames"]) >= 1

    wait_for(first_has_frame)

    second = client.post("/api/sim/start", json={"scenarioId": "wheel-slip", "speed": 4.0})
    assert second.status_code == 200
    second_run = second.json()["run"]
    second_id = second_run["id"]
    assert second_id != first_id
    assert second_run["scenarioId"] == "wheel-slip"
    assert second_run["world"]["features"]["slipPatch"]["id"] == "north-spill"

    listed = client.get("/api/runs").json()
    assert [item["id"] for item in listed] == [first_id]
    first_detail = client.get(f"/api/runs/{first_id}").json()
    assert first_detail["status"] == "aborted"
    assert first_detail["events"][-1]["type"] == "RUN_ABORTED"
    assert first_detail["events"][-1]["data"] == {"reason": "user_stop"}
    assert client.get("/api/health").json()["runId"] == second_id

    assert client.post("/api/sim/stop").json() == {"ok": True, "runId": second_id}

    listed = client.get("/api/runs").json()
    assert [item["id"] for item in listed] == [second_id, first_id]

    third = client.post("/api/sim/start", json={"scenarioId": "blocked-route"})
    assert third.status_code == 200
    third_id = third.json()["run"]["id"]
    assert third.json()["run"]["world"]["features"]["dynamicObstacles"][0]["id"] == "fallen-crate"
    assert client.post("/api/sim/stop").json()["runId"] == third_id


def test_unknown_run_returns_error_envelope(client: TestClient) -> None:
    missing = "nominal-patrol-ffffff"
    for path in (f"/api/runs/{missing}", f"/api/runs/{missing}/frames"):
        response = client.get(path)
        assert response.status_code == 404
        assert response.json() == {
            "error": {"code": "run_not_found", "message": f"Run '{missing}' not found"}
        }


def test_archive_list_is_newest_first(client: TestClient) -> None:
    run_ids: list[str] = []
    for scenario_id in ("nominal-patrol", "blocked-route"):
        started = client.post("/api/sim/start", json={"scenarioId": scenario_id})
        run_ids.append(started.json()["run"]["id"])
        time.sleep(0.02)
        client.post("/api/sim/stop")

    listed = client.get("/api/runs").json()
    assert [item["id"] for item in listed] == list(reversed(run_ids))


def test_live_speed_status_reconnect_and_carry_forward(client: TestClient) -> None:
    endpoint = "/api/sim/speed"
    idle = client.post(endpoint, json={"speed": 2.0})
    assert idle.status_code == 409
    assert idle.json()["error"]["code"] == "no_active_run"

    started = client.post("/api/sim/start", json={"scenarioId": "wheel-slip", "speed": 1.0})
    run_id = started.json()["run"]["id"]
    assert client.post(endpoint, json={"speed": 4.0}).json() == {"speed": 4.0}
    status = client.get("/api/sim/status").json()
    assert status["runId"] == run_id
    assert status["speed"] == 4.0

    for speed in (0.49, 4.01, "not-a-speed", None):
        invalid = client.post(endpoint, json={"speed": speed})
        assert invalid.status_code == 422
        assert invalid.json()["error"]["code"] == "invalid_request"
    assert client.get("/api/sim/status").json()["speed"] == 4.0

    with client.websocket_connect("/ws/live") as websocket:
        hello = websocket.receive_json()
        assert hello["type"] == "hello"
        assert hello["activeRun"]["id"] == run_id
        assert hello["activeRun"]["speed"] == 1.0  # Initial speed is stable run metadata.
        assert hello["simSpeed"] == hello["simStatus"]["speed"] == 4.0

    assert client.post(endpoint, json={"speed": 0.5}).json() == {"speed": 0.5}
    assert client.post("/api/sim/stop").json()["runId"] == run_id
    assert client.get("/api/sim/status").json()["speed"] == 0.5
    assert client.get(f"/api/runs/{run_id}").json()["speed"] == 1.0
    next_run = client.post("/api/sim/start", json={"scenarioId": "nominal-patrol"})
    assert next_run.json()["run"]["speed"] == 0.5
