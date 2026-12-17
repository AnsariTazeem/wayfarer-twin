"""Metrics can be checked without running the service or a collector."""

from __future__ import annotations

from pathlib import Path

import aiosqlite
import pytest
from app.config import Settings
from app.database import Database
from app.main import create_app
from app.metrics import Metrics
from app.schemas import EventSeverity, SummaryStatus
from fastapi.testclient import TestClient
from prometheus_client.parser import text_string_to_metric_families

from tests.helpers import make_frame, make_run_meta


def sample(source: Metrics | bytes, name: str, **labels: str) -> float:
    payload = source.render() if isinstance(source, Metrics) else source
    matches = [
        item.value
        for family in text_string_to_metric_families(payload.decode("utf-8"))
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


def test_metrics_reports_live_and_durable_activity(tmp_path: Path) -> None:
    application = create_app(Settings(database_path=tmp_path / "metrics.db"))
    with TestClient(application) as client:
        baseline = client.get("/metrics")
        assert baseline.status_code == 200
        assert baseline.headers["content-type"].startswith("text/plain")
        assert b'route="/metrics"' not in baseline.content
        assert sample(baseline.content, "wayfarer_ws_clients") == 0

        with client.websocket_connect("/ws/live") as websocket:
            assert websocket.receive_json()["type"] == "hello"
            started = client.post("/api/sim/start", json={"scenarioId": "nominal-patrol"})
            started.raise_for_status()
            run_id = started.json()["run"]["id"]
            assert websocket.receive_json()["type"] == "run_started"
            assert websocket.receive_json()["type"] == "event"
            assert websocket.receive_json()["frame"]["seq"] == 0
            live = client.get("/metrics").content
            assert sample(live, "wayfarer_ws_clients") == 1
            assert sample(live, "wayfarer_runs_active") == 1
            assert sample(live, "wayfarer_frames_emitted_total") >= 1
            assert sample(live, "wayfarer_engine_loop_lag_seconds_count") >= 1
            assert client.post("/api/sim/stop").json()["runId"] == run_id

        frames = client.get(f"/api/runs/{run_id}/frames").json()["frames"]
        assert frames
        latest = client.get("/metrics").content
        assert sample(latest, "wayfarer_ws_clients") == 0
        assert sample(latest, "wayfarer_runs_active") == 0
        assert sample(latest, "wayfarer_runs_total", status="aborted") == 1
        assert sample(latest, "wayfarer_events_emitted_total", severity="critical") == 1
        assert sample(latest, "wayfarer_db_flush_rows_total") == len(frames)
        assert sample(latest, "wayfarer_frames_emitted_total") == len(frames)
        assert sample(latest, "wayfarer_db_flush_seconds_count") >= 1
        assert (
            sample(
                latest,
                "wayfarer_http_requests_total",
                method="GET",
                route="/api/runs/{run_id}/frames",
                status="200",
            )
            == 1
        )
        assert run_id.encode() not in latest
        assert b'route="/metrics"' not in latest


def test_disabled_metrics_is_json_not_spa_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    site = tmp_path / "site"
    site.mkdir()
    (site / "index.html").write_text("<title>Dashboard</title>", encoding="utf-8")
    monkeypatch.setenv("METRICS_ENABLED", "false")
    monkeypatch.setenv("STATIC_DIR", str(site))
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "disabled.db"))
    with TestClient(create_app()) as client:
        assert client.get("/").text == "<title>Dashboard</title>"
        hidden = client.get("/metrics")
        assert hidden.status_code == 404
        assert hidden.json()["error"]["code"] == "invalid_request"
        assert client.get("/api/health").status_code == 200


async def test_storage_metric_excludes_replayed_and_rolled_back_inserts(tmp_path: Path) -> None:
    metrics = Metrics()
    database = Database(tmp_path / "rows.db", metrics=metrics)
    await database.connect()
    try:
        meta = make_run_meta()
        await database.create_run(meta)
        [first, second] = [make_frame(meta.id, i) for i in range(2)]
        await database.flush_batch(meta.id, [first], [])
        await database.flush_batch(meta.id, [first], [])
        conflict = first.model_copy(update={"pose": first.pose.model_copy(update={"x": 1.0})})
        with pytest.raises(aiosqlite.IntegrityError):
            await database.flush_batch(meta.id, [second, conflict], [])
        assert await database.get_frames(meta.id) == [first]
        assert sample(metrics, "wayfarer_db_flush_rows_total") == 1
        assert sample(metrics, "wayfarer_db_flush_seconds_count") == 3
    finally:
        await database.close()
