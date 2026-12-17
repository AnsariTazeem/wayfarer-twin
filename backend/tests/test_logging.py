"""Application logs contain structured events, not raw inputs or trace text."""

from __future__ import annotations

import json
import logging
import sys
from datetime import datetime

import pytest
from app import logging_setup
from app.logging_setup import JsonEventFormatter, LogEvent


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
