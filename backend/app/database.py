"""SQLite persistence for runs and telemetry frames (schema version 1).

One writer connection owned by the engine-side service plus short-lived reader
connections. WAL mode lets API reads proceed while the engine writes batches.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
from collections.abc import AsyncIterator, Sequence
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import Path
from time import perf_counter
from typing import Any

import aiosqlite
from pydantic import BaseModel, TypeAdapter, ValidationError

from app.logging_setup import EventLogger, LogEvent
from app.metrics import Metrics
from app.schemas import (
    EVENT_CATALOGUE,
    Event,
    EventType,
    ExportBundle,
    RunDetail,
    RunListItem,
    RunMeta,
    RunStatus,
    RunSummary,
    SummaryStatus,
    TelemetryFrame,
)
from app.schemas.base import RunId, format_utc_ms
from app.sim.summary import summarize

SCHEMA_VERSION = 1
_FRAME_JSON = TypeAdapter(TelemetryFrame)
_RUN_ID = TypeAdapter(RunId)

# This is derived proof, not an alternative record. A changed wire schema
# bumps the domain, automatically falling back to full historical validation.
_FRAME_SEAL_DOMAIN = b"wayfarer-telemetry-wire-v1.0-1\x00"

DDL_FRAME_SEALS = """
CREATE TABLE IF NOT EXISTS frame_wire_seals (
  run_id              TEXT NOT NULL,
  seq                 INTEGER NOT NULL,
  digest              BLOB NOT NULL,
  PRIMARY KEY (run_id, seq),
  FOREIGN KEY (run_id, seq) REFERENCES frames(run_id, seq) ON DELETE CASCADE
) WITHOUT ROWID;
"""

DDL_V1 = """
CREATE TABLE runs (
  id               TEXT PRIMARY KEY,
  scenario_id      TEXT NOT NULL,
  scenario_name    TEXT NOT NULL,
  robot_id         TEXT NOT NULL,
  seed             INTEGER NOT NULL,
  started_at       TEXT NOT NULL,
  ended_at         TEXT,
  duration_s       REAL,
  status           TEXT NOT NULL CHECK (status IN ('running','completed','aborted')),
  summary_json     TEXT,
  events_json      TEXT,
  world_json       TEXT NOT NULL,
  meta_json        TEXT NOT NULL,
  lidar_spec_json  TEXT NOT NULL
);

CREATE TABLE frames (
  run_id   TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq      INTEGER NOT NULL,
  t        REAL NOT NULL,
  payload  TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE INDEX idx_runs_started ON runs(started_at DESC);

PRAGMA user_version = 1;
"""


def _jsonable(value: Any) -> Any:
    if isinstance(value, BaseModel):
        return value.model_dump(mode="json")
    if isinstance(value, (list, tuple)):
        return [_jsonable(item) for item in value]
    if isinstance(value, dict):
        return {key: _jsonable(item) for key, item in value.items()}
    return value


def canonical_json(value: Any) -> str:
    """Compact, deterministic JSON used for every stored payload."""
    return json.dumps(
        _jsonable(value),
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    )


def _frame_wire_digest(run_id: str, seq: int, timestamp: float, payload: bytes) -> bytes:
    prefix = f"{run_id} {seq} {timestamp!r}\n".encode("ascii")
    proof = hashlib.sha256(_FRAME_SEAL_DOMAIN + prefix)
    proof.update(payload)
    return proof.digest()


def _validated_frame_bytes(run_id: str, seq: int, timestamp: float, payload: bytes) -> bytes:
    frame = _FRAME_JSON.validate_json(payload)
    if frame.runId != run_id or frame.seq != seq or frame.t != timestamp:
        raise ValueError("Stored telemetry does not match the frame row")
    return _FRAME_JSON.dump_json(frame)


def _derive_frame_seals(
    rows: Sequence[tuple[str, int, float, str]],
) -> list[tuple[str, int, bytes, str, float]]:
    seals: list[tuple[str, int, bytes, str, float]] = []
    for run_id, seq, timestamp, payload in rows:
        raw = payload.encode("utf-8")
        try:
            if _validated_frame_bytes(run_id, seq, timestamp, raw) == raw:
                seals.append(
                    (
                        run_id,
                        seq,
                        _frame_wire_digest(run_id, seq, timestamp, raw),
                        payload,
                        timestamp,
                    )
                )
        except (ValidationError, ValueError):
            # No proof for a nonconforming row. The established read path will
            # still validate it (and surface malformed recordings as errors).
            continue
    return seals


def _frame_wire_response(run_id: str, rows: Sequence[aiosqlite.Row], *, terminal: bool) -> bytes:
    run_id = _RUN_ID.validate_python(run_id)
    chunks: list[bytes] = []
    for row in rows:
        seq, timestamp, payload, seal = row
        raw = payload.encode("utf-8")
        if (
            terminal
            and seal is not None
            and _frame_wire_digest(run_id, seq, timestamp, raw) == seal
        ):
            chunks.append(raw)
        else:
            chunks.append(_validated_frame_bytes(run_id, seq, timestamp, raw))
    return b'{"runId":' + _RUN_ID.dump_json(run_id) + b',"frames":[' + b",".join(chunks) + b"]}"


class DeleteRunResult(StrEnum):
    MISSING = "missing"
    ACTIVE = "active"
    DELETED = "deleted"


class Database:
    """Durable store for archived runs and their telemetry frames."""

    def __init__(
        self,
        path: str | Path,
        *,
        metrics: Metrics | None = None,
        event_log: EventLogger | None = None,
        max_size_bytes: int | None = None,
    ) -> None:
        if max_size_bytes is not None and (
            not isinstance(max_size_bytes, int)
            or isinstance(max_size_bytes, bool)
            or max_size_bytes <= 0
        ):
            raise ValueError("SQLite size limit must be a positive integer")
        self.path = Path(path)
        self._max_size_bytes = max_size_bytes
        self._metrics = metrics
        self._event_log = event_log or EventLogger()
        self._writer: aiosqlite.Connection | None = None
        self._write_lock = asyncio.Lock()

    async def connect(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = await aiosqlite.connect(self.path, timeout=5.0)
        conn.row_factory = aiosqlite.Row
        self._writer = conn
        try:
            journal = await conn.execute_fetchall("PRAGMA journal_mode = WAL")
            if not journal or str(journal[0][0]).lower() != "wal":
                raise RuntimeError(f"Could not enable SQLite WAL mode for {self.path}")
            await conn.execute_fetchall("PRAGMA synchronous = NORMAL")
            await conn.execute_fetchall("PRAGMA busy_timeout = 5000")
            await conn.execute_fetchall("PRAGMA foreign_keys = ON")
            if self._max_size_bytes is not None:
                await self._limit_database_pages(conn, self._max_size_bytes)
            await conn.commit()
            await self._migrate(conn)
            # An additive derived table works with existing v1 primary tables;
            # untouched legacy recordings simply have no validation proof.
            await conn.execute(DDL_FRAME_SEALS)
            recovered = await self._recover_orphans()
            self._event_log.emit(__name__, LogEvent.DB_READY, recovered_orphans=recovered)
        except BaseException:
            self._writer = None
            await conn.close()
            raise

    @staticmethod
    async def _limit_database_pages(conn: aiosqlite.Connection, limit_bytes: int) -> None:
        """Limit pages on the only writer. WAL and SHM sidecars are not covered."""
        page_size = int((await conn.execute_fetchall("PRAGMA page_size"))[0][0])
        max_pages = limit_bytes // page_size
        if max_pages < 1:
            raise ValueError("SQLite size limit must allow at least one database page")
        # PRAGMA syntax does not accept bind parameters; max_pages is a computed integer.
        effective = await conn.execute_fetchall(f"PRAGMA max_page_count = {max_pages}")
        if int(effective[0][0]) > max_pages:
            raise RuntimeError("Existing SQLite database exceeds its configured size limit")

    async def _migrate(self, conn: aiosqlite.Connection) -> None:
        rows = await conn.execute_fetchall("PRAGMA user_version")
        version = int(rows[0][0]) if rows else 0
        if version == 0:
            try:
                await conn.executescript(f"BEGIN;\n{DDL_V1}\nCOMMIT;")
            except BaseException:
                await conn.rollback()
                raise
        elif version == SCHEMA_VERSION:
            return
        else:
            raise RuntimeError(
                f"Unsupported database schema version {version}; this build understands version "
                f"{SCHEMA_VERSION}"
            )

    def _require_writer(self) -> aiosqlite.Connection:
        if self._writer is None:
            raise RuntimeError("Database is not connected")
        return self._writer

    @contextlib.asynccontextmanager
    async def _write_transaction(self) -> AsyncIterator[aiosqlite.Connection]:
        async with self._write_lock:
            conn = self._require_writer()
            try:
                await conn.execute("BEGIN IMMEDIATE")
                yield conn
                await conn.commit()
            except BaseException:
                # The worker may still run a statement after its await is cancelled.
                # Queuing rollback before releasing the writer lock isolates it.
                await conn.rollback()
                raise

    @contextlib.asynccontextmanager
    async def _reader(self) -> AsyncIterator[aiosqlite.Connection]:
        conn = await aiosqlite.connect(self.path, timeout=5.0)
        conn.row_factory = aiosqlite.Row
        try:
            await conn.execute_fetchall("PRAGMA busy_timeout = 5000")
            await conn.execute_fetchall("PRAGMA foreign_keys = ON")
            yield conn
        finally:
            await conn.close()

    async def close(self, checkpoint: bool = True) -> None:
        conn = self._writer
        if conn is None:
            return
        self._writer = None
        try:
            if checkpoint:
                with contextlib.suppress(Exception):
                    await conn.execute_fetchall("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            await conn.close()

    async def create_run(self, meta: RunMeta) -> None:
        """Insert the running row immediately so the run is addressable."""
        async with self._write_transaction() as conn:
            await self._insert_run(conn, meta)

    @staticmethod
    async def _insert_run(conn: aiosqlite.Connection, meta: RunMeta) -> None:
        meta_blob = {
            "schemaVersion": meta.schemaVersion,
            "speed": meta.speed,
            "scenario": meta.scenario,
            "lidarSpec": meta.lidarSpec,
        }
        await conn.execute(
            """
            INSERT INTO runs (
                id, scenario_id, scenario_name, robot_id, seed, started_at, status,
                events_json, world_json, meta_json, lidar_spec_json
            ) VALUES (?, ?, ?, ?, ?, ?, 'running', '[]', ?, ?, ?)
            """,
            (
                meta.id,
                meta.scenarioId,
                meta.scenarioName,
                meta.robotId,
                meta.seed,
                format_utc_ms(meta.startedAt),
                canonical_json(meta.world),
                canonical_json(meta_blob),
                canonical_json(meta.lidarSpec),
            ),
        )

    @staticmethod
    async def _insert_frames(
        conn: aiosqlite.Connection, rows: Sequence[tuple[str, int, float, str]]
    ) -> int:
        if not rows:
            return 0
        async with conn.executemany(
            """
            INSERT INTO frames (run_id, seq, t, payload) VALUES (?, ?, ?, ?)
            ON CONFLICT (run_id, seq) DO NOTHING
            """,
            rows,
        ) as cursor:
            inserted = cursor.rowcount
            if inserted == len(rows):
                return inserted
        # An interrupted commit may have landed. Accept an exact repeat, but
        # never replace a frame already on disk with a different payload.
        stored = await conn.execute_fetchall(
            "SELECT seq, t, payload FROM frames WHERE run_id = ? AND seq BETWEEN ? AND ?",
            (rows[0][0], min(row[1] for row in rows), max(row[1] for row in rows)),
        )
        by_seq = {row["seq"]: (row["t"], row["payload"]) for row in stored}
        for _, seq, t, payload in rows:
            existing = by_seq.get(seq)
            if existing == (t, payload):
                continue
            # A prior encoder may spell equivalent JSON values differently.
            if (
                existing is not None
                and existing[0] == t
                and json.loads(existing[1]) == json.loads(payload)
            ):
                continue
            raise aiosqlite.IntegrityError("Conflicting frame for an existing sequence")
        return inserted

    @contextlib.asynccontextmanager
    async def _frame_transaction(
        self, rows: Sequence[tuple[str, int, float, str]]
    ) -> AsyncIterator[aiosqlite.Connection]:
        started = perf_counter()
        committed_rows = 0
        try:
            # Validate in batches off the event loop, and attest only exactly
            # those bytes that the same durable transaction actually stored.
            seals = await asyncio.to_thread(_derive_frame_seals, rows) if rows else []
            async with self._write_transaction() as conn:
                inserted = await self._insert_frames(conn, rows)
                if seals:
                    await conn.executemany(
                        """
                        INSERT INTO frame_wire_seals(run_id, seq, digest)
                        SELECT f.run_id, f.seq, ?
                          FROM frames f
                         WHERE f.run_id = ? AND f.seq = ? AND f.payload = ? AND f.t = ?
                        ON CONFLICT(run_id, seq) DO NOTHING
                        """,
                        [
                            (digest, run_id, seq, payload, t)
                            for run_id, seq, digest, payload, t in seals
                        ],
                    )
                yield conn
            committed_rows = inserted
        finally:
            if self._metrics is not None:
                self._metrics.record_db_flush(
                    perf_counter() - started, committed_rows=committed_rows
                )

    async def flush_batch(
        self,
        run_id: str,
        frames: Sequence[TelemetryFrame],
        events: Sequence[Event],
    ) -> int:
        """Persist buffered frames and the full event list in one transaction."""
        rows = [(run_id, frame.seq, frame.t, frame.model_dump_json()) for frame in frames]
        events_json = canonical_json(events)
        async with self._frame_transaction(rows) as conn:
            await conn.execute(
                "UPDATE runs SET events_json = ? WHERE id = ?",
                (events_json, run_id),
            )
        return len(rows)

    async def finish_run(
        self,
        meta: RunMeta,
        summary: RunSummary,
        events: Sequence[Event],
        frames_tail: Sequence[TelemetryFrame],
    ) -> None:
        """Write the remaining frames and the final run status atomically."""
        if meta.endedAt is None or meta.durationS is None:
            raise ValueError("finished runs require endedAt and durationS")
        rows = [(meta.id, frame.seq, frame.t, frame.model_dump_json()) for frame in frames_tail]
        async with self._frame_transaction(rows) as conn:
            await self._set_run_result(
                conn, meta.id, meta.endedAt, meta.durationS, meta.status, summary, events
            )

    async def replace_run(
        self,
        prior: RunMeta,
        summary: RunSummary,
        events: Sequence[Event],
        frames_tail: Sequence[TelemetryFrame],
        replacement: RunMeta,
    ) -> None:
        """Archive the previous attempt and insert its replacement in one transaction."""
        if prior.endedAt is None or prior.durationS is None:
            raise ValueError("restarting requires a complete prior run result")
        rows = [(prior.id, frame.seq, frame.t, frame.model_dump_json()) for frame in frames_tail]
        async with self._frame_transaction(rows) as conn:
            await self._set_run_result(
                conn, prior.id, prior.endedAt, prior.durationS, prior.status, summary, events
            )
            await self._insert_run(conn, replacement)

    @staticmethod
    async def _set_run_result(
        conn: aiosqlite.Connection,
        run_id: str,
        ended_at: datetime,
        duration_s: float,
        status: RunStatus,
        summary: RunSummary,
        events: Sequence[Event],
    ) -> None:
        await conn.execute(
            """
            UPDATE runs
               SET ended_at = ?, duration_s = ?, status = ?, summary_json = ?, events_json = ?
             WHERE id = ?
            """,
            (
                format_utc_ms(ended_at),
                duration_s,
                status.value,
                canonical_json(summary),
                canonical_json(events),
                run_id,
            ),
        )

    async def _recover_orphans(self) -> int:
        """Archive unfinished runs using only telemetry already saved to disk."""
        async with self._write_transaction() as conn:
            rows = await conn.execute_fetchall(
                "SELECT id, scenario_id, events_json FROM runs WHERE status = ?",
                (RunStatus.RUNNING.value,),
            )
            ended_at = datetime.now(UTC)
            event_type = EventType.RUN_ABORTED
            for row in rows:
                run_id = row["id"]
                frames = await self._read_frames(conn, run_id)
                events = [
                    Event.model_validate(event) for event in json.loads(row["events_json"] or "[]")
                ]
                events.append(
                    Event(
                        eventSeq=max((event.eventSeq for event in events), default=-1) + 1,
                        runId=run_id,
                        type=event_type,
                        severity=EVENT_CATALOGUE[event_type][0],
                        t=frames[-1].t if frames else 0.0,
                        message="Run aborted: server restarted",
                        data={"reason": "server_restart"},
                    )
                )
                summary = summarize(frames, events, SummaryStatus.ABORTED)
                await self._set_run_result(
                    conn, run_id, ended_at, summary.durationS, RunStatus.ABORTED, summary, events
                )
        for row in rows:
            if self._metrics is not None:
                self._metrics.run_finalized(SummaryStatus.ABORTED)
            self._event_log.emit(
                __name__,
                LogEvent.RUN_ORPHAN_RECOVERED,
                run_id=row["id"],
                scenario_id=row["scenario_id"],
            )
        return len(rows)

    async def delete_run(self, run_id: str) -> DeleteRunResult:
        """Delete an archived run and its frames without racing finalization."""
        async with self._write_transaction() as conn:
            rows = await conn.execute_fetchall("SELECT status FROM runs WHERE id = ?", (run_id,))
            if not rows:
                return DeleteRunResult.MISSING
            if rows[0]["status"] == RunStatus.RUNNING.value:
                return DeleteRunResult.ACTIVE
            await conn.execute("DELETE FROM runs WHERE id = ?", (run_id,))
            return DeleteRunResult.DELETED

    async def list_runs(self) -> list[RunListItem]:
        """Return archived runs (newest first); the active running run is hidden."""
        async with self._reader() as conn:
            rows = await conn.execute_fetchall(
                """
                SELECT id, scenario_id, scenario_name, robot_id, seed, started_at, ended_at,
                       duration_s, status, summary_json
                  FROM runs
                 WHERE status != 'running'
                 ORDER BY started_at DESC, id DESC
                """
            )
        return [
            RunListItem.model_validate(
                {
                    "id": row["id"],
                    "scenarioId": row["scenario_id"],
                    "scenarioName": row["scenario_name"],
                    "robotId": row["robot_id"],
                    "seed": row["seed"],
                    "startedAt": row["started_at"],
                    "endedAt": row["ended_at"],
                    "durationS": row["duration_s"],
                    "status": row["status"],
                    "summary": (
                        json.loads(row["summary_json"]) if row["summary_json"] is not None else None
                    ),
                }
            )
            for row in rows
        ]

    async def get_run_detail(self, run_id: str) -> RunDetail | None:
        async with self._reader() as conn:
            rows = await conn.execute_fetchall("SELECT * FROM runs WHERE id = ?", (run_id,))
        if not rows:
            return None
        return self._run_detail_from_row(rows[0])

    @staticmethod
    def _run_detail_from_row(row: aiosqlite.Row) -> RunDetail:
        meta = json.loads(row["meta_json"])
        payload = {
            "schemaVersion": meta["schemaVersion"],
            "id": row["id"],
            "scenarioId": row["scenario_id"],
            "scenarioName": row["scenario_name"],
            "robotId": row["robot_id"],
            "seed": row["seed"],
            "startedAt": row["started_at"],
            "endedAt": row["ended_at"],
            "durationS": row["duration_s"],
            "status": row["status"],
            "speed": meta["speed"],
            "scenario": meta["scenario"],
            "lidarSpec": meta["lidarSpec"],
            "world": json.loads(row["world_json"]),
            "events": json.loads(row["events_json"] or "[]"),
            "summary": json.loads(row["summary_json"]) if row["summary_json"] is not None else None,
        }
        return RunDetail.model_validate(payload)

    async def get_frames(self, run_id: str) -> list[TelemetryFrame] | None:
        """Return every frame ordered by seq, or None when the run does not exist."""
        async with self._reader() as conn:
            await conn.execute("BEGIN")
            exists = await conn.execute_fetchall("SELECT 1 FROM runs WHERE id = ?", (run_id,))
            if not exists:
                return None
            return await self._read_frames(conn, run_id)

    async def get_frames_wire(self, run_id: str) -> bytes | None:
        """Encode one DB snapshot, trusting only exact validated canonical frame bytes."""
        async with self._reader() as conn:
            await conn.execute("BEGIN")
            runs = await conn.execute_fetchall("SELECT status FROM runs WHERE id = ?", (run_id,))
            if not runs:
                return None
            terminal = runs[0]["status"] != RunStatus.RUNNING.value
            frames = await conn.execute_fetchall(
                """
                SELECT f.seq, f.t, f.payload, seal.digest
                FROM frames f
                LEFT JOIN frame_wire_seals seal ON seal.run_id = f.run_id AND seal.seq = f.seq
                WHERE f.run_id = ? ORDER BY f.seq ASC
                """,
                (run_id,),
            )
        # Expensive legacy or live validation can coexist with socket pacing;
        # the reader transaction is already closed and does not retain WAL.
        return await asyncio.to_thread(_frame_wire_response, run_id, frames, terminal=terminal)

    @staticmethod
    async def _read_frames(conn: aiosqlite.Connection, run_id: str) -> list[TelemetryFrame]:
        rows = await conn.execute_fetchall(
            "SELECT payload FROM frames WHERE run_id = ? ORDER BY seq ASC", (run_id,)
        )
        return [TelemetryFrame.model_validate_json(row["payload"]) for row in rows]

    async def export_run(self, run_id: str) -> ExportBundle | None:
        """Read metadata and frames from the same SQLite snapshot."""
        async with self._reader() as conn:
            await conn.execute("BEGIN")
            rows = await conn.execute_fetchall("SELECT * FROM runs WHERE id = ?", (run_id,))
            if not rows:
                return None
            frames = await self._read_frames(conn, run_id)
            run = self._run_detail_from_row(rows[0])
        return ExportBundle(
            formatVersion="1.0", exportedAt=datetime.now(UTC), run=run, frames=frames
        )
