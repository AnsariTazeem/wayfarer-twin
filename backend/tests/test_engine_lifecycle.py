"""Response ordering when start/stop commands race on one active simulation."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import aiosqlite
import pytest
from app.config import Settings
from app.database import Database
from app.errors import ApiError
from app.hub import ConnectionManager
from app.main import create_app
from app.schemas import EventType, RunStatus, TelemetryFrame
from app.sim.engine import RunEngine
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


async def test_terminal_messages_wait_for_durable_run_and_retry_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(database_path=tmp_path / "retry-finish.db")
    database = Database(settings.database_path)
    await database.connect()
    hub = ConnectionManager()
    messages = []
    finished = asyncio.Event()
    allow_commit = asyncio.Event()
    retry_started = asyncio.Event()
    attempts = []
    original_finish = database.finish_run

    def record(message) -> None:
        messages.append(message)
        if message["type"] == "run_finished":
            finished.set()

    async def finish_with_transient_failure(meta, summary, events, frames) -> None:
        attempts.append((meta, summary, tuple(events), tuple(frames)))
        if len(attempts) == 1:
            raise aiosqlite.OperationalError("database is busy")
        retry_started.set()
        await allow_commit.wait()
        await original_finish(meta, summary, events, frames)

    monkeypatch.setattr(hub, "broadcast", record)
    monkeypatch.setattr(database, "finish_run", finish_with_transient_failure)
    engine = RunEngine(database, hub, settings)
    await engine.start()
    try:
        run = await engine.start_run("nominal-patrol", speed=4.0)
        with pytest.raises(ApiError) as failed_stop:
            await engine.stop_run()
        assert failed_stop.value.status_code == 503
        await asyncio.wait_for(retry_started.wait(), timeout=5.0)

        assert not finished.is_set()
        assert all(msg.get("event", {}).get("type") != "RUN_ABORTED" for msg in messages)
        assert all(event["type"] != "RUN_ABORTED" for event in engine.hello_message()["events"])
        assert await database.list_runs() == []

        allow_commit.set()
        await asyncio.wait_for(finished.wait(), timeout=5.0)
        assert len(attempts) == 2
        assert attempts[0] == attempts[1]
        assert messages[-2]["type"] == "event"
        assert messages[-2]["event"]["type"] == "RUN_ABORTED"
        assert messages[-1]["run"]["id"] == run.id
        assert await engine.stop_run() is None

        archived = await database.get_run_detail(run.id)
        assert archived is not None and archived.status is RunStatus.ABORTED
        assert [event.type for event in archived.events].count(EventType.RUN_ABORTED) == 1
        assert archived.summary is not None
        assert archived.summary.model_dump(mode="json") == messages[-1]["summary"]
        emitted_frames = [
            TelemetryFrame.model_validate(message["frame"])
            for message in messages
            if message["type"] == "frame"
        ]
        assert await database.get_frames(run.id) == emitted_frames
        assert [message["type"] for message in messages].count("run_finished") == 1
    finally:
        allow_commit.set()
        await engine.shutdown()
        await database.close()


async def test_transient_batch_failure_retains_and_retries_frames(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(database_path=tmp_path / "retry-batch.db")
    db = Database(settings.database_path)
    await db.connect()
    attempts: list[list[int]] = []
    recovered = asyncio.Event()
    original_flush = db.flush_batch

    async def flush_with_transient_failure(run_id, frames, events) -> int:
        attempts.append([frame.seq for frame in frames])
        if len(attempts) == 1:
            raise aiosqlite.OperationalError("database is busy")
        result = await original_flush(run_id, frames, events)
        recovered.set()
        return result

    monkeypatch.setattr(db, "flush_batch", flush_with_transient_failure)
    engine = RunEngine(db, ConnectionManager(), settings)
    await engine.start()
    try:
        run = await engine.start_run("nominal-patrol", speed=4.0)
        await asyncio.wait_for(recovered.wait(), timeout=5.0)
        assert attempts[0]
        assert attempts[1][: len(attempts[0])] == attempts[0]
        assert await engine.stop_run() == run.id
        frames = await db.get_frames(run.id)
        assert frames
        assert [frame.seq for frame in frames] == list(range(len(frames)))
        assert len(frames) >= len(attempts[1])
    finally:
        await engine.shutdown()
        await db.close()
