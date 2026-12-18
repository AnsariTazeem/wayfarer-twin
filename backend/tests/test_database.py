"""SQLite persistence tests."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from statistics import median
from time import perf_counter

import aiosqlite
import pytest
from app.database import Database, DeleteRunResult
from app.schemas import EventType, FramesResponse, RunStatus, SummaryStatus
from pydantic import ValidationError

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
        writer = db._require_writer()
        for pragma, expected in (("synchronous", 1), ("busy_timeout", 5000), ("foreign_keys", 1)):
            settings = await writer.execute_fetchall(f"PRAGMA {pragma}")
            assert settings[0][0] == expected
        names = {(row[0], row[1]) for row in objects}
        assert ("table", "runs") in names
        assert ("table", "frames") in names
        assert ("index", "idx_runs_started") in names
    finally:
        await db.close()


async def test_opt_in_size_limit_caps_writer_pages_and_rolls_back_full_write(
    tmp_path: Path,
) -> None:
    path = tmp_path / "limited.db"
    limit = 128 * 1024 + 31
    db = Database(path, max_size_bytes=limit)
    await db.connect()
    try:
        writer = db._require_writer()
        page_size = (await writer.execute_fetchall("PRAGMA page_size"))[0][0]
        max_pages = (await writer.execute_fetchall("PRAGMA max_page_count"))[0][0]
        assert max_pages == limit // page_size

        async with db._write_transaction() as conn:
            await conn.execute("CREATE TABLE size_probe (payload BLOB)")
            await conn.execute("INSERT INTO size_probe VALUES (zeroblob(128))")
        with pytest.raises(aiosqlite.OperationalError) as full:
            async with db._write_transaction() as conn:
                await conn.execute("INSERT INTO size_probe VALUES (zeroblob(?))", (limit * 2,))
        assert full.value.sqlite_errorcode == sqlite3.SQLITE_FULL
        async with db._reader() as reader:
            rows = await reader.execute_fetchall("SELECT length(payload) FROM size_probe")
            assert [row[0] for row in rows] == [128]
        async with db._write_transaction() as conn:
            await conn.execute("INSERT INTO size_probe VALUES (zeroblob(64))")
    finally:
        await db.close()
    assert path.stat().st_size <= limit


async def test_size_limit_is_opt_in_and_refuses_an_already_oversized_file(tmp_path: Path) -> None:
    path = tmp_path / "uncapped.db"
    db = Database(path)
    await db.connect()
    try:
        async with db._write_transaction() as conn:
            await conn.execute("CREATE TABLE size_probe (payload BLOB)")
            await conn.execute("INSERT INTO size_probe VALUES (zeroblob(262144))")
    finally:
        await db.close()
    assert path.stat().st_size > 128 * 1024

    bounded = Database(path, max_size_bytes=128 * 1024)
    with pytest.raises(RuntimeError, match="exceeds its configured size limit"):
        await bounded.connect()
    await bounded.close()
    assert path.stat().st_size > 128 * 1024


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


async def test_wire_frames_reopen_validate_legacy_or_changed_rows_and_cascade_delete(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = Database(tmp_path / "wire.db")
    meta = make_run_meta()
    frames = [make_frame(meta.id, seq) for seq in range(3)]
    finish = meta.model_copy(
        update={
            "endedAt": meta.startedAt + timedelta(seconds=1),
            "durationS": 0.1,
            "status": RunStatus.ABORTED,
        }
    )
    expected = FramesResponse(runId=meta.id, frames=frames).model_dump_json().encode()

    await db.connect()
    try:
        await db.create_run(meta)
        assert (
            await db.get_frames_wire(meta.id)
            == FramesResponse(runId=meta.id, frames=[]).model_dump_json().encode()
        )
        await db.flush_batch(meta.id, frames[:2], [])
        await db.finish_run(finish, make_summary(duration_s=0.1), [], frames[2:])
        assert await db.get_frames_wire(meta.id) == expected
    finally:
        await db.close()

    reopened = Database(db.path)
    await reopened.connect()
    try:
        with monkeypatch.context() as patch:

            def unexpected(*_args):
                raise AssertionError("sealed wire payload must not rehydrate frame models")

            patch.setattr("app.database._validated_frame_bytes", unexpected)
            assert await reopened.get_frames_wire(meta.id) == expected

        # A legacy/unsealed row still takes the normal validated path.
        conn = reopened._require_writer()
        await conn.execute("DELETE FROM frame_wire_seals WHERE run_id = ? AND seq = 0", (meta.id,))
        await conn.commit()
        assert await reopened.get_frames_wire(meta.id) == expected

        # Changing stored payload invalidates proof; never serve a prior payload.
        new_payload = frames[1].model_copy(update={"targetWaypoint": 8}).model_dump_json()
        await conn.execute(
            "UPDATE frames SET payload = ? WHERE run_id = ? AND seq = 1",
            (new_payload, meta.id),
        )
        await conn.commit()
        changed = FramesResponse.model_validate_json(await reopened.get_frames_wire(meta.id))
        assert changed.frames[1].targetWaypoint == 8
        assert changed.frames[1].seq == 1

        await conn.execute(
            "UPDATE frames SET payload = '{}' WHERE run_id = ? AND seq = 2", (meta.id,)
        )
        await conn.commit()
        with pytest.raises(ValidationError):
            await reopened.get_frames_wire(meta.id)
        assert await reopened.delete_run(meta.id) is DeleteRunResult.DELETED
        assert await reopened.get_frames_wire(meta.id) is None
        assert await conn.execute_fetchall("SELECT * FROM frame_wire_seals") == []
    finally:
        await reopened.close()


async def test_wire_rejects_mismatched_frame_identity(database: Database) -> None:
    meta = make_run_meta()
    await database.create_run(meta)
    wrong = make_frame("nominal-patrol-ffddee", 0)
    # A nonconforming internal row retains the existing validation failure on read;
    # accepting it into the derived table would bypass the identity guard.
    await database.flush_batch(meta.id, [wrong], [])
    assert await database._require_writer().execute_fetchall("SELECT * FROM frame_wire_seals") == []
    with pytest.raises(ValueError, match="does not match"):
        await database.get_frames_wire(meta.id)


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


async def test_future_schema_is_rejected_without_replacing_database(tmp_path: Path) -> None:
    path = tmp_path / "future.db"
    async with aiosqlite.connect(path) as conn:
        await conn.execute("PRAGMA user_version = 2")
    database = Database(path)
    with pytest.raises(RuntimeError, match="Unsupported database schema version 2"):
        await database.connect()
    async with aiosqlite.connect(path) as conn:
        version = await conn.execute_fetchall("PRAGMA user_version")
        assert version[0][0] == 2


async def test_orphan_recovery_preserves_frames_and_runs_once(tmp_path: Path) -> None:
    path = tmp_path / "orphans.db"
    db = Database(path)
    full = make_run_meta()
    empty = make_run_meta(run_id="nominal-patrol-abc124")
    frames = [make_frame(full.id, seq) for seq in range(3)]
    started = make_event(full.id, 0, EventType.RUN_STARTED)
    await db.connect()
    try:
        await db.create_run(full)
        await db.create_run(empty)
        await db.flush_batch(full.id, frames, [started])
    finally:
        await db.close(checkpoint=False)

    for _ in range(2):
        reopened = Database(path)
        await reopened.connect()
        try:
            assert {item.id for item in await reopened.list_runs()} == {full.id, empty.id}
            for meta, expected_frames, prior_events in ((full, frames, [started]), (empty, [], [])):
                detail = await reopened.get_run_detail(meta.id)
                assert detail is not None
                assert detail.status is RunStatus.ABORTED
                assert detail.endedAt is not None
                assert detail.durationS == (expected_frames[-1].t if expected_frames else 0.0)
                assert detail.summary is not None
                assert detail.summary.status is SummaryStatus.ABORTED
                assert detail.summary.eventCounts.critical == 1
                assert detail.events[:-1] == prior_events
                terminal = detail.events[-1]
                assert terminal.type is EventType.RUN_ABORTED
                assert terminal.eventSeq == len(prior_events)
                assert terminal.t == detail.durationS
                assert terminal.data == {"reason": "server_restart"}
                assert await reopened.get_frames(meta.id) == expected_frames
        finally:
            await reopened.close()


async def test_batch_failure_rolls_back_then_allows_exact_retry(database: Database) -> None:
    meta = make_run_meta()
    await database.create_run(meta)
    frame = make_frame(meta.id, 0)
    event = make_event(meta.id, 0, EventType.RUN_STARTED)
    conn = database._require_writer()
    await conn.execute(
        "CREATE TEMP TRIGGER reject_events BEFORE UPDATE OF events_json ON runs "
        "BEGIN SELECT RAISE(ABORT, 'write interrupted'); END"
    )
    with pytest.raises(aiosqlite.IntegrityError, match="write interrupted"):
        await database.flush_batch(meta.id, [frame], [event])
    assert await database.get_frames(meta.id) == []
    await conn.execute("DROP TRIGGER reject_events")

    assert await database.flush_batch(meta.id, [frame], [event]) == 1
    await conn.execute(
        "UPDATE frames SET payload = ? WHERE run_id = ? AND seq = 0",
        (json.dumps(frame.model_dump(mode="json"), indent=2), meta.id),
    )
    await conn.commit()
    assert await database.flush_batch(meta.id, [frame], [event]) == 1
    altered = frame.model_copy(update={"targetWaypoint": 2})
    with pytest.raises(aiosqlite.IntegrityError, match="Conflicting frame"):
        await database.flush_batch(meta.id, [altered, make_frame(meta.id, 1)], [])
    assert await database.get_frames(meta.id) == [frame]
    detail = await database.get_run_detail(meta.id)
    assert detail is not None and detail.events == [event]


async def test_cancelled_batch_rolls_back_before_next_writer(
    database: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    meta = make_run_meta()
    await database.create_run(meta)
    frame = make_frame(meta.id, 0)
    row_written = asyncio.Event()
    release_writer = asyncio.Event()
    original_insert = database._insert_frames

    async def wait_after_insert(conn, rows) -> None:
        await original_insert(conn, rows)
        row_written.set()
        await release_writer.wait()

    monkeypatch.setattr(database, "_insert_frames", wait_after_insert)
    flush = asyncio.create_task(database.flush_batch(meta.id, [frame], []))
    try:
        await asyncio.wait_for(row_written.wait(), timeout=5.0)
    finally:
        flush.cancel()
        with pytest.raises(asyncio.CancelledError):
            await flush

    assert await database.get_frames(meta.id) == []
    release_writer.set()
    assert await database.flush_batch(meta.id, [frame], []) == 1
    assert await database.get_frames(meta.id) == [frame]


async def test_export_uses_one_snapshot_even_if_deleted_concurrently(
    database: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    meta = make_run_meta()
    frame = make_frame(meta.id, 0)
    await database.create_run(meta)
    assert await database.delete_run(meta.id) is DeleteRunResult.ACTIVE
    final = meta.model_copy(
        update={"endedAt": meta.startedAt, "durationS": 0.0, "status": RunStatus.COMPLETED}
    )
    await database.finish_run(final, make_summary(duration_s=0.0), [], [frame])
    original_read_frames = database._read_frames

    async def read_after_delete(conn, run_id):
        assert await database.delete_run(run_id) is DeleteRunResult.DELETED
        return await original_read_frames(conn, run_id)

    monkeypatch.setattr(database, "_read_frames", read_after_delete)
    bundle = await database.export_run(meta.id)
    assert bundle is not None and bundle.run.id == meta.id and bundle.frames == [frame]
    assert await database.export_run(meta.id) is None
    async with aiosqlite.connect(database.path) as conn:
        counts = await conn.execute_fetchall("SELECT COUNT(*) FROM frames")
        assert counts[0][0] == 0


async def test_eighty_frame_batch_fits_ci_budget(database: Database) -> None:
    times = []
    for ordinal in range(5):
        meta = make_run_meta(run_id=f"nominal-patrol-{ordinal:06x}")
        await database.create_run(meta)
        frames = [make_frame(meta.id, seq) for seq in range(80)]
        start = perf_counter()
        assert await database.flush_batch(meta.id, frames, []) == 80
        times.append(perf_counter() - start)
    assert median(times) < 0.1, f"80-frame flush median: {median(times) * 1000:.1f} ms"
