"""Bounded Prometheus metrics for one application instance."""

from __future__ import annotations

import math
from http import HTTPStatus

from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram, generate_latest

from app.schemas import EventSeverity, SummaryStatus

_HTTP_METHODS = frozenset({"GET", "POST", "DELETE", "OPTIONS", "HEAD", "PUT", "PATCH"})
_HTTP_STATUSES = frozenset(int(status) for status in HTTPStatus)
_ROUTE_TEMPLATES = frozenset(
    {
        "/",
        "/assets/{path:path}",
        "/{path:path}",
        "/api/health",
        "/api/world",
        "/api/scenarios",
        "/api/sim/start",
        "/api/sim/stop",
        "/api/sim/speed",
        "/api/sim/status",
        "/api/runs",
        "/api/runs/{run_id}",
        "/api/runs/{run_id}/frames",
        "/api/runs/{run_id}/export",
        "/docs",
        "/redoc",
        "/openapi.json",
    }
)
_LATENCY_BUCKETS = (0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.5, 1, 2.5, 5, 10)


def _is_duration(value: float) -> bool:
    return math.isfinite(value) and value >= 0


class Metrics:
    """Collect activity without attaching identifying values to metric labels."""

    def __init__(self) -> None:
        self._registry = CollectorRegistry()
        registry = self._registry
        self._ws_clients = Gauge(
            "wayfarer_ws_clients", "Connected WebSocket clients.", registry=registry
        )
        self._frames = Counter(
            "wayfarer_frames_emitted_total", "Telemetry frames emitted.", registry=registry
        )
        self._events = Counter(
            "wayfarer_events_emitted_total",
            "Simulation events emitted by severity.",
            labelnames=("severity",),
            registry=registry,
        )
        self._runs = Counter(
            "wayfarer_runs_total",
            "Runs durably finalized by status.",
            labelnames=("status",),
            registry=registry,
        )
        self._active = Gauge(
            "wayfarer_runs_active", "Whether a simulation run is active.", registry=registry
        )
        self._lag = Histogram(
            "wayfarer_engine_loop_lag_seconds",
            "Simulation clock debt before catch-up or re-anchoring.",
            buckets=_LATENCY_BUCKETS,
            registry=registry,
        )
        self._flush_time = Histogram(
            "wayfarer_db_flush_seconds",
            "SQLite frame flush duration.",
            buckets=_LATENCY_BUCKETS,
            registry=registry,
        )
        self._flush_rows = Counter(
            "wayfarer_db_flush_rows_total", "Telemetry rows committed.", registry=registry
        )
        self._http_requests = Counter(
            "wayfarer_http_requests_total",
            "HTTP responses by method, route template and status.",
            labelnames=("method", "route", "status"),
            registry=registry,
        )
        self._http_duration = Histogram(
            "wayfarer_http_request_duration_seconds",
            "HTTP response duration by method and route template.",
            labelnames=("method", "route"),
            buckets=_LATENCY_BUCKETS,
            registry=registry,
        )
        for severity in EventSeverity:
            self._events.labels(severity=severity.value)
        for status in SummaryStatus:
            self._runs.labels(status=status.value)

    def set_ws_clients(self, connected: int) -> None:
        self._ws_clients.set(max(connected, 0))

    def set_run_active(self, active: bool) -> None:
        self._active.set(int(active))

    def frame_emitted(self) -> None:
        self._frames.inc()

    def event_emitted(self, severity: EventSeverity) -> None:
        if isinstance(severity, EventSeverity):
            self._events.labels(severity=severity.value).inc()

    def run_finalized(self, status: SummaryStatus) -> None:
        if isinstance(status, SummaryStatus):
            self._runs.labels(status=status.value).inc()

    def observe_engine_lag(self, seconds: float) -> None:
        if _is_duration(seconds):
            self._lag.observe(seconds)

    def record_db_flush(self, seconds: float, *, committed_rows: int = 0) -> None:
        """Report an attempt; pass rows only after the transaction commits."""
        if _is_duration(seconds):
            self._flush_time.observe(seconds)
        if committed_rows > 0:
            self._flush_rows.inc(committed_rows)

    def record_http(
        self, *, method: str, route_template: str | None, status: int, seconds: float
    ) -> None:
        """Use the matched route template, never a raw path, and omit self-scrapes."""
        if route_template == "/metrics":
            return
        method_label = method if method in _HTTP_METHODS else "OTHER"
        route = route_template if route_template in _ROUTE_TEMPLATES else "unmatched"
        status_label = str(status) if status in _HTTP_STATUSES else "other"
        self._http_requests.labels(method=method_label, route=route, status=status_label).inc()
        if _is_duration(seconds):
            self._http_duration.labels(method=method_label, route=route).observe(seconds)

    def render(self) -> bytes:
        return generate_latest(self._registry)
