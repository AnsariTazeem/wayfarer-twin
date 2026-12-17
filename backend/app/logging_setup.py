"""Structured application events with fixed messages and bounded context."""

from __future__ import annotations

import json
import logging
import re
import sys
from datetime import UTC, datetime
from enum import StrEnum

from app.schemas.base import RUN_ID_PATTERN
from app.sim.catalogue import DEFAULT_SEEDS


class LogEvent(StrEnum):
    APP_START = "app_start"
    DB_READY = "db_ready"
    RUN_STARTED = "run_started"
    RUN_FINISHED = "run_finished"
    DB_FLUSH_ERROR = "db_flush_error"
    WS_CONNECT = "ws_connect"
    WS_DISCONNECT = "ws_disconnect"
    WS_PRUNED = "ws_pruned"
    RUN_ORPHAN_RECOVERED = "run_orphan_recovered"
    UNHANDLED_EXCEPTION = "unhandled_exception"
    ENGINE_REANCHORED = "engine_reanchored"
    SIMULATION_ERROR = "simulation_error"


_MESSAGES = {
    LogEvent.APP_START: "Application started",
    LogEvent.DB_READY: "Run archive is ready",
    LogEvent.RUN_STARTED: "Simulation run started",
    LogEvent.RUN_FINISHED: "Simulation run finalized",
    LogEvent.DB_FLUSH_ERROR: "Could not save telemetry",
    LogEvent.WS_CONNECT: "WebSocket client connected",
    LogEvent.WS_DISCONNECT: "WebSocket client disconnected",
    LogEvent.WS_PRUNED: "Slow WebSocket client disconnected",
    LogEvent.RUN_ORPHAN_RECOVERED: "Interrupted run recovered",
    LogEvent.UNHANDLED_EXCEPTION: "Unhandled application exception",
    LogEvent.ENGINE_REANCHORED: "Simulation clock re-anchored",
    LogEvent.SIMULATION_ERROR: "Simulation run failed",
}
_RUN_EVENTS = frozenset(
    {
        LogEvent.RUN_STARTED,
        LogEvent.RUN_FINISHED,
        LogEvent.DB_FLUSH_ERROR,
        LogEvent.RUN_ORPHAN_RECOVERED,
        LogEvent.ENGINE_REANCHORED,
        LogEvent.SIMULATION_ERROR,
    }
)
_EXCEPTION_EVENTS = frozenset(
    {LogEvent.UNHANDLED_EXCEPTION, LogEvent.DB_FLUSH_ERROR, LogEvent.SIMULATION_ERROR}
)
_SCENARIO_IDS = frozenset(DEFAULT_SEEDS)
_RUN_ID = re.compile(RUN_ID_PATTERN, re.ASCII)
_FRAME_FUNCTION = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}", re.ASCII)
_COMPONENTS = frozenset({"app.main", "app.routes", "app.database", "app.hub", "app.sim.engine"})
_LEVEL_NAMES = {
    logging.DEBUG: "DEBUG",
    logging.INFO: "INFO",
    logging.WARNING: "WARNING",
    logging.ERROR: "ERROR",
    logging.CRITICAL: "CRITICAL",
}
_EXCEPTION_NAMES = frozenset({"RuntimeError", "TypeError", "ValueError", "OSError", "TimeoutError"})


def _exception_context(record: logging.LogRecord) -> dict[str, object]:
    """Return a bounded stack without source, host paths, locals, or exception text."""
    if record.exc_info is None:
        return {}
    exc_type, _, traceback = record.exc_info
    name = exc_type.__name__ if exc_type else ""
    frames: list[dict[str, str | int]] = []
    while traceback is not None:
        frame = traceback.tb_frame
        module = frame.f_globals.get("__name__")
        function = frame.f_code.co_name
        if module in _COMPONENTS and _FRAME_FUNCTION.fullmatch(function):
            frames.append({"module": module, "function": function, "line": traceback.tb_lineno})
        traceback = traceback.tb_next
    return {"type": name if name in _EXCEPTION_NAMES else "Exception", "frames": frames[-16:]}


class JsonEventFormatter(logging.Formatter):
    """Format application events; never interpolate arbitrary log or exception text."""

    def format(self, record: logging.LogRecord) -> str:
        raw_event = getattr(record, "event", None)
        event = raw_event if isinstance(raw_event, str) and raw_event in _MESSAGES else None
        info: dict[str, object] = {
            "ts": datetime.fromtimestamp(record.created, UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": _LEVEL_NAMES.get(record.levelno, "INFO"),
            "logger": record.name if record.name in _COMPONENTS else "app",
            "event": event or "message",
            "message": _MESSAGES[event] if event is not None else "Application message",
        }
        if event in _RUN_EVENTS:
            scenario = getattr(record, "scenarioId", None)
            run_id = getattr(record, "runId", None)
            if isinstance(scenario, str) and scenario in _SCENARIO_IDS:
                info["scenarioId"] = scenario
            if (
                isinstance(run_id, str)
                and len(run_id) <= 64
                and _RUN_ID.fullmatch(run_id)
                and run_id.rsplit("-", 1)[0] in _SCENARIO_IDS
                and (scenario is None or run_id.rsplit("-", 1)[0] == scenario)
            ):
                info["runId"] = run_id
        if event == LogEvent.DB_READY:
            recovered = getattr(record, "recoveredOrphans", None)
            if type(recovered) is int and recovered >= 0:
                info["recoveredOrphans"] = recovered
        if event == LogEvent.ENGINE_REANCHORED:
            lag_ticks = getattr(record, "lagTicks", None)
            if type(lag_ticks) is int and lag_ticks >= 0:
                info["lagTicks"] = lag_ticks
        if event in _EXCEPTION_EVENTS and record.exc_info:
            info["stacktrace"] = _exception_context(record)
        return json.dumps(info, separators=(",", ":"), ensure_ascii=True)


class EventLogger:
    """One structured stdout sink for the application and its services."""

    def __init__(self) -> None:
        self._handler = logging.StreamHandler(sys.stdout)
        self._handler.setFormatter(JsonEventFormatter())

    def emit(
        self,
        source: str,
        event: LogEvent,
        *,
        level: int = logging.INFO,
        run_id: str | None = None,
        scenario_id: str | None = None,
        recovered_orphans: int | None = None,
        lag_ticks: int | None = None,
        error: BaseException | None = None,
    ) -> None:
        exc_info = (type(error), error, error.__traceback__) if error is not None else None
        record = logging.LogRecord(source, level, "", 0, "", (), exc_info)
        record.event = event
        record.runId = run_id
        record.scenarioId = scenario_id
        record.recoveredOrphans = recovered_orphans
        record.lagTicks = lag_ticks
        self._handler.handle(record)
