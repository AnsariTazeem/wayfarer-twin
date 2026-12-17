"""SQLite persistence tests."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import aiosqlite
import pytest
from app.database import Database
from app.schemas import EventType, RunStatus, SummaryStatus

from tests.helpers import make_event, make_frame, make_run_meta, make_summary


@pytest.fixture
async def database(tmp_path: Path):
    db = Database(tmp_path / "wayfarer.db")
    await db.connect()
    try:
        yield db
    finally:
        await db.close()


async def test_fresh_database_uses_wal_and_schema_version_one(tmp_path: Path) -> None:
    db = Database(tmp_path / "nested" / "wayfarer.db")
    await db.connect()
    try:
        async with aiosqlite.connect(db.path) as conn:
            journal = await conn.execute_fetchall("PRAGMA journal_mode")
            version = await conn.execute_fetchall("PRAGMA user_version")
            objects = await conn.execute_fetchall(
                "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
            )
        assert str(journal[0][0]).lower() == "wal"
        assert version[0][0] == 1
        names = {(row[0], row[1]) for row in objects}
        assert ("table", "runs") in names
        assert ("table", "frames") in names
        assert ("index", "idx_runs_started") in names
    finally:
        await db.close()


async def test_create_flush_finish_roundtrip(database: Database) -> None:
    meta = make_run_meta()
    await database.create_run(meta)
    assert await database.list_runs() == []

    started = make_event(meta.id, 0, EventType.RUN_STARTED, message="Run started")
    frames = [make_frame(meta.id, seq) for seq in range(3)]
    assert await database.flush_batch(meta.id, frames, [started]) == 3

    running = await database.get_run_detail(meta.id)
    assert running is not None
    assert running.status is RunStatus.RUNNING
    assert running.endedAt is None
    assert running.durationS is None
    assert running.events == [started]
    assert running.summary is None
    assert await database.get_frames(meta.id) == frames

    tail = [make_frame(meta.id, seq) for seq in range(3, 5)]
    finished_at = datetime(2026, 12, 17, 10, 0, 1, 250000, tzinfo=UTC)
    final_meta = meta.model_copy(
        update={"endedAt": finished_at, "durationS": 0.2, "status": RunStatus.COMPLETED}
    )
    completed = make_event(
        meta.id,
        1,
        EventType.RUN_COMPLETED,
        t=0.2,
        message="Mission complete",
        data={"durationS": 0.2, "waypointsReached": 0},
    )
    summary = make_summary(duration_s=0.2)
    await database.finish_run(final_meta, summary, [started, completed], tail)

    runs = await database.list_runs()
    assert [item.id for item in runs] == [meta.id]
    assert runs[0].status is RunStatus.COMPLETED
    assert runs[0].durationS == 0.2
    assert runs[0].summary == summary

    detail = await database.get_run_detail(meta.id)
    assert detail is not None
    assert detail.status is RunStatus.COMPLETED
    assert detail.endedAt == finished_at
    assert detail.durationS == 0.2
    assert detail.events == [started, completed]
    assert detail.summary == summary
    assert detail.world == meta.world
    assert detail.scenario == meta.scenario

    saved_frames = await database.get_frames(meta.id)
    assert saved_frames == frames + tail

    assert await database.get_run_detail("nominal-patrol-ffffff") is None
    assert await database.get_frames("nominal-patrol-ffffff") is None


async def test_list_runs_excludes_running_and_orders_newest_first(database: Database) -> None:
    base = datetime(2026, 12, 17, 10, 0, 0, tzinfo=UTC)
    metas = [
        make_run_meta(
            run_id=f"nominal-patrol-00000{index}",
            started_at=base + timedelta(seconds=index),
        )
        for index in range(1, 4)
    ]
    for meta in metas:
        await database.create_run(meta)

    for meta in (metas[0], metas[2]):
        finished = meta.model_copy(
            update={
                "endedAt": meta.startedAt + timedelta(seconds=1),
                "durationS": 1.0,
                "status": RunStatus.COMPLETED,
            }
        )
        await database.finish_run(
            finished,
            make_summary(duration_s=1.0),
            [make_event(meta.id, 0, EventType.RUN_STARTED)],
            [make_frame(meta.id, 0)],
        )

    runs = await database.list_runs()
    assert [item.id for item in runs] == [metas[2].id, metas[0].id]

    middle = metas[1]
    finished_middle = middle.model_copy(
        update={
            "endedAt": middle.startedAt + timedelta(seconds=1),
            "durationS": 1.0,
            "status": RunStatus.ABORTED,
        }
    )
    await database.finish_run(
        finished_middle,
        make_summary(duration_s=1.0, status=SummaryStatus.ABORTED),
        [make_event(middle.id, 0, EventType.RUN_STARTED)],
        [],
    )
    runs = await database.list_runs()
    assert [item.id for item in runs] == [metas[2].id, metas[1].id, metas[0].id]
    assert runs[1].status is RunStatus.ABORTED
    assert runs[1].summary is not None
    assert runs[1].summary.status is SummaryStatus.ABORTED


async def test_finished_runs_survive_reconnect_and_wal_is_checkpointed(tmp_path: Path) -> None:
    path = tmp_path / "persist.db"
    db = Database(path)
    await db.connect()
    try:
        meta = make_run_meta()
        await db.create_run(meta)
        frame = make_frame(meta.id, 0)
        started = make_event(meta.id, 0, EventType.RUN_STARTED)
        finished = meta.model_copy(
            update={
                "endedAt": datetime(2026, 12, 17, 10, 0, 1, tzinfo=UTC),
                "durationS": 1.0,
                "status": RunStatus.COMPLETED,
            }
        )
        summary = make_summary(duration_s=1.0)
        await db.finish_run(finished, summary, [started], [frame])
    finally:
        await db.close()

    wal_path = path.with_name(path.name + "-wal")
    assert not wal_path.exists() or wal_path.stat().st_size == 0

    reopened = Database(path)
    await reopened.connect()
    try:
        runs = await reopened.list_runs()
        assert [item.id for item in runs] == [meta.id]
        assert await reopened.get_frames(meta.id) == [frame]
        detail = await reopened.get_run_detail(meta.id)
        assert detail is not None
        assert detail.summary == summary
        assert detail.events == [started]
    finally:
        await reopened.close()
