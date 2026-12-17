"""Application logs contain structured events, not raw inputs or trace text."""

from __future__ import annotations

import json
import logging
import sys
from datetime import datetime
from pathlib import Path

import pytest
from app import logging_setup
from app.config import Settings
from app.database import Database
from app.logging_setup import JsonEventFormatter, LogEvent
from app.main import create_app
from fastapi.testclient import TestClient

from tests.helpers import make_run_meta


def record(event: LogEvent | str | None, *, logger: str = "app.main") -> logging.LogRecord:
    log = logging.LogRecord(
        logger, logging.INFO, "machine-path", 1, "raw request: %s", ("request-data",), None
    )
    if event is not None:
        log.event = event
    return log


def test_logs_fixed_run_event_fields_with_valid_run_context() -> None:
    logger = record(LogEvent.RUN_STARTED, logger="app.sim.engine")
    logger.runId = "nominal-patrol-abcdef"
    logger.scenarioId = "nominal-patrol"
    logger.requestBody = "request-data"
    formatted = JsonEventFormatter().format(logger)
    info = json.loads(formatted)
    assert datetime.fromisoformat(info["ts"]).utcoffset().total_seconds() == 0
    assert info["logger"] == "app.sim.engine"
    assert info["level"] == "INFO"
    assert info["event"] == "run_started"
    assert info["message"] == "Simulation run started"
    assert info["runId"] == "nominal-patrol-abcdef"
    assert info["scenarioId"] == "nominal-patrol"
    assert "request-data" not in formatted
    assert "\n" not in formatted


def test_ignores_unrecognized_fields_and_context() -> None:
    logger = record("made-up-event", logger="untrusted-logger")
    logger.runId = "/broken/path"
    logger.scenarioId = "unsupported-scenario"
    info = json.loads(JsonEventFormatter().format(logger))
    assert info["logger"] == "app"
    assert info["event"] == "message"
    assert set(info) == {"ts", "level", "logger", "event", "message"}

    event = record(LogEvent.RUN_FINISHED, logger="app.sim.engine")
    event.runId = "different-run-abcdef"
    event.scenarioId = "nominal-patrol"
    assert "runId" not in json.loads(JsonEventFormatter().format(event))


def test_database_ready_includes_only_nonnegative_orphan_count() -> None:
    logger = record(LogEvent.DB_READY)
    logger.recoveredOrphans = 3
    assert json.loads(JsonEventFormatter().format(logger))["recoveredOrphans"] == 3
    logger.recoveredOrphans = True
    assert "recoveredOrphans" not in json.loads(JsonEventFormatter().format(logger))


def test_unhandled_trace_sanitizes_source_information(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    logger = record(LogEvent.UNHANDLED_EXCEPTION)
    monkeypatch.setattr(logging_setup, "_COMPONENTS", frozenset({__name__}))
    try:
        raise RuntimeError("unexpected connection string")
    except RuntimeError:
        logger.exc_info = sys.exc_info()
    encoded = JsonEventFormatter().format(logger)
    info = json.loads(encoded)
    assert info["stacktrace"]["type"] == "RuntimeError"
    frame = info["stacktrace"]["frames"][-1]
    assert frame["module"] == __name__
    assert frame["function"] == "test_unhandled_trace_sanitizes_source_information"
    assert frame["line"] > 0
    assert "unexpected connection string" not in encoded
    assert "machine-path" not in encoded
    assert "request-data" not in encoded


def test_runtime_lifecycle_logs_and_errors_do_not_echo_inputs(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    application = create_app(Settings(database_path=tmp_path / "event.db"))

    @application.get("/check/{value}")
    async def fail(value: str) -> None:
        raise RuntimeError(value)

    with TestClient(application) as client:
        with client.websocket_connect("/ws/live") as websocket:
            assert websocket.receive_json()["type"] == "hello"
            started = client.post("/api/sim/start", json={"scenarioId": "nominal-patrol"})
            run_id = started.json()["run"]["id"]
            assert client.post("/api/sim/stop").json()["runId"] == run_id
        response = client.get("/check/raw-user-input?raw-test-query")
        assert response.status_code == 500
        assert response.json()["error"]["code"] == "internal_error"

    stdout = capsys.readouterr().out
    events = {entry["event"]: entry for entry in map(json.loads, stdout.splitlines())}
    assert {"db_ready", "app_start", "ws_connect", "ws_disconnect"} <= events.keys()
    assert events["db_ready"]["recoveredOrphans"] == 0
    for what in ("run_started", "run_finished"):
        assert events[what]["runId"] == run_id
        assert events[what]["scenarioId"] == "nominal-patrol"
    assert events["unhandled_exception"]["stacktrace"]["type"] == "RuntimeError"
    assert "raw-user-input" not in stdout
    assert "raw-test-query" not in stdout
    assert str(tmp_path) not in stdout


async def test_recovery_logs_are_emitted_after_archiving(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "recovery.db"
    meta = make_run_meta()
    setup = Database(path)
    await setup.connect()
    await setup.create_run(meta)
    await setup.close()
    capsys.readouterr()

    with TestClient(create_app(Settings(database_path=path))) as client:
        assert client.get(f"/api/runs/{meta.id}").json()["status"] == "aborted"

    events = {
        entry["event"]: entry for entry in map(json.loads, capsys.readouterr().out.splitlines())
    }
    assert events["db_ready"]["recoveredOrphans"] == 1
    assert events["run_orphan_recovered"]["runId"] == meta.id
    assert events["run_orphan_recovered"]["scenarioId"] == meta.scenarioId
