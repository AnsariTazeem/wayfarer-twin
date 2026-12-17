"""SQLite persistence for runs and telemetry frames (schema version 1).

One writer connection owned by the engine-side service plus short-lived reader
connections. WAL mode lets API reads proceed while the engine writes batches.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from typing import Any

import aiosqlite
from pydantic import BaseModel

from app.schemas import (
    Event,
    RunDetail,
    RunListItem,
    RunMeta,
    RunSummary,
    TelemetryFrame,
)
from app.schemas.base import format_utc_ms

logger = logging.getLogger(__name__)

SCHEMA_VERSION = 1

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


class Database:
    """Durable store for archived runs and their telemetry frames."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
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
            await conn.commit()
            await self._migrate(conn)
        except Exception:
            self._writer = None
            await conn.close()
            raise

    async def _migrate(self, conn: aiosqlite.Connection) -> None:
        rows = await conn.execute_fetchall("PRAGMA user_version")
        version = int(rows[0][0]) if rows else 0
        if version == 0:
            try:
                await conn.executescript(f"BEGIN;\n{DDL_V1}\nCOMMIT;")
            except Exception:
                with contextlib.suppress(Exception):
                    await conn.execute("ROLLBACK")
                raise
            logger.info("Initialised database schema version %s", SCHEMA_VERSION)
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
        meta_blob = {
            "schemaVersion": meta.schemaVersion,
            "speed": meta.speed,
            "scenario": meta.scenario,
            "lidarSpec": meta.lidarSpec,
        }
        async with self._write_lock:
            conn = self._require_writer()
            try:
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
                await conn.commit()
            except Exception:
                await conn.rollback()
                raise

    async def flush_batch(
        self,
        run_id: str,
        frames: Sequence[TelemetryFrame],
        events: Sequence[Event],
    ) -> int:
        """Persist buffered frames and the full event list in one transaction."""
        rows = [(run_id, frame.seq, frame.t, canonical_json(frame)) for frame in frames]
        async with self._write_lock:
            conn = self._require_writer()
            try:
                await conn.execute("BEGIN IMMEDIATE")
                if rows:
                    await conn.executemany(
                        "INSERT INTO frames (run_id, seq, t, payload) VALUES (?, ?, ?, ?)",
                        rows,
                    )
                await conn.execute(
                    "UPDATE runs SET events_json = ? WHERE id = ?",
                    (canonical_json(events), run_id),
                )
                await conn.commit()
            except Exception:
                await conn.rollback()
                raise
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
        rows = [(meta.id, frame.seq, frame.t, canonical_json(frame)) for frame in frames_tail]
        async with self._write_lock:
            conn = self._require_writer()
            try:
                await conn.execute("BEGIN IMMEDIATE")
                if rows:
                    await conn.executemany(
                        "INSERT INTO frames (run_id, seq, t, payload) VALUES (?, ?, ?, ?)",
                        rows,
                    )
                await conn.execute(
                    """
                    UPDATE runs
                       SET ended_at = ?, duration_s = ?, status = ?, summary_json = ?,
                           events_json = ?
                     WHERE id = ?
                    """,
                    (
                        format_utc_ms(meta.endedAt),
                        meta.durationS,
                        meta.status.value,
                        canonical_json(summary),
                        canonical_json(events),
                        meta.id,
                    ),
                )
                await conn.commit()
            except Exception:
                await conn.rollback()
                raise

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
        row = rows[0]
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
            exists = await conn.execute_fetchall("SELECT 1 FROM runs WHERE id = ?", (run_id,))
            if not exists:
                return None
            rows = await conn.execute_fetchall(
                "SELECT payload FROM frames WHERE run_id = ? ORDER BY seq ASC", (run_id,)
            )
        return [TelemetryFrame.model_validate_json(row["payload"]) for row in rows]
