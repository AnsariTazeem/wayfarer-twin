"""Metrics can be checked without running the service or a collector."""

from __future__ import annotations

from app.metrics import Metrics
from app.schemas import EventSeverity, SummaryStatus
from prometheus_client.parser import text_string_to_metric_families


def sample(metrics: Metrics, name: str, **labels: str) -> float:
    matches = [
        item.value
        for family in text_string_to_metric_families(metrics.render().decode("utf-8"))
        for item in family.samples
        if item.name == name and item.labels == labels
    ]
    assert len(matches) == 1, (name, labels, matches)
    return matches[0]


def test_run_activity_is_counted_and_registry_is_isolated() -> None:
    metrics = Metrics()
    other = Metrics()
    metrics.set_ws_clients(2)
    metrics.set_run_active(True)
    metrics.frame_emitted()
    metrics.frame_emitted()
    metrics.event_emitted(EventSeverity.WARNING)
    metrics.run_finalized(SummaryStatus.COMPLETED)

    assert sample(metrics, "wayfarer_ws_clients") == 2
    assert sample(metrics, "wayfarer_runs_active") == 1
    assert sample(metrics, "wayfarer_frames_emitted_total") == 2
    assert sample(metrics, "wayfarer_events_emitted_total", severity="warning") == 1
    assert sample(metrics, "wayfarer_runs_total", status="completed") == 1
    assert sample(metrics, "wayfarer_runs_total", status="aborted") == 0
    assert sample(other, "wayfarer_frames_emitted_total") == 0
    assert sample(other, "wayfarer_ws_clients") == 0
    assert b"process_" not in metrics.render()
    metrics.set_run_active(False)
    assert sample(metrics, "wayfarer_runs_active") == 0


def test_flush_counts_only_committed_rows_and_ignores_invalid_observations() -> None:
    metrics = Metrics()
    metrics.observe_engine_lag(0.05)
    metrics.observe_engine_lag(float("nan"))
    metrics.observe_engine_lag(-0.01)
    metrics.record_db_flush(0.02, committed_rows=4)
    metrics.record_db_flush(0.1)
    metrics.record_db_flush(float("inf"), committed_rows=-2)

    assert sample(metrics, "wayfarer_engine_loop_lag_seconds_count") == 1
    assert sample(metrics, "wayfarer_engine_loop_lag_seconds_sum") == 0.05
    assert sample(metrics, "wayfarer_db_flush_seconds_count") == 2
    assert sample(metrics, "wayfarer_db_flush_rows_total") == 4


def test_http_labels_are_bounded_and_scrapes_are_not_counted() -> None:
    metrics = Metrics()
    metrics.record_http(method="GET", route_template="/metrics", status=200, seconds=0.04)
    metrics.record_http(method="GET", route_template="/api/runs/{run_id}", status=200, seconds=0.02)
    metrics.record_http(
        method="input-method",
        route_template="/api/runs/identity-token?query=token",
        status=940,
        seconds=0.04,
    )
    metrics.record_http(method="input-method-2", route_template=None, status=941, seconds=0.01)

    assert (
        sample(
            metrics,
            "wayfarer_http_requests_total",
            method="GET",
            route="/api/runs/{run_id}",
            status="200",
        )
        == 1
    )
    assert (
        sample(
            metrics,
            "wayfarer_http_requests_total",
            method="OTHER",
            route="unmatched",
            status="other",
        )
        == 2
    )
    assert (
        sample(
            metrics,
            "wayfarer_http_request_duration_seconds_count",
            method="OTHER",
            route="unmatched",
        )
        == 2
    )
    output = metrics.render()
    assert b"/metrics" not in output
    assert b"identity-token" not in output
    assert b"input-method" not in output
