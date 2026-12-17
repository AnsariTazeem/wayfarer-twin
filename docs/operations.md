# Operations guide

Use a single application process for the simulator. It owns one live mission, an in-memory
WebSocket hub and the SQLite writer. The application contains no authentication: keep it on
loopback for local use, or require access controls before exposing it across a network. CORS
is not authentication.

## Runtime configuration

Set these variables in the environment before starting the backend. Relative database paths are
resolved from the server’s working directory.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_PATH` | `./data/wayfarer.db` | SQLite database. Use a writable, persistent directory with space for WAL files. |
| `SIM_SPEED_DEFAULT` | `1.0` | Initial live speed multiplier; valid range is 0.5 to 4.0. |
| `STATIC_DIR` | Repository’s `frontend/dist` | Built dashboard path. An empty value disables SPA serving. Build assets before starting the server. |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated HTTP CORS origins. Not required for a same-origin built dashboard. |

## Health and logs

`GET /api/health` returns `status: "ok"`, `engineRunning` and an active `runId` when one
exists. `engineRunning: false` is normal while idle. Use `GET /api/sim/status` to see whether
the simulation clock is advancing during a run. An online transport indicator alone cannot
guarantee fresh frames.

For a local process, use the Uvicorn console and application logs to check startup failure and
database write errors. If a run cannot be saved, the engine retries; inspect database path,
directory permissions and free disk space before repeatedly issuing new commands.

## Backup, export and restart

- **Export one run:** choose **Export JSON** in Run Archive, or use
  `GET /api/runs/{id}/export`. This is a versioned snapshot for inspection, not a database
  restore file. Keep it somewhere access-controlled when appropriate.
- **Back up history:** use the SQLite online backup API or the SQLite CLI’s `.backup` command
  to make a consistent database copy. Do not copy just the main database file while the WAL
  database is open. Use a new destination file and check that the copy opens and contains your
  expected runs.
- **Restore:** stop the application, retain the old database as a separate backup, and point
  `DATABASE_PATH` at the restored copy. Start one application process and check `/api/health`
  and the archive. Do not overwrite the live database in place.
- **Recover from interruption:** an abrupt process stop can discard the uncommitted batch. On
  startup, an unfinished run is recorded as aborted with reason `server_restart`. The archive
  retains its committed frames. A restarted server does not resume simulation from the old run.

See the [API reference](api.md#export-bundle) for attachment and snapshot details.
