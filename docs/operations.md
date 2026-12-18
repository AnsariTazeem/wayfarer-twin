# Operations guide

This guide covers the durable local installation. One application process owns the live mission,
WebSocket hub and SQLite writer. Local mode does not check a user or workspace credential, so keep
its controls and archive on loopback. CORS is not authorization.

## Runtime configuration

Set these variables in the environment before starting the backend. Relative database paths are
resolved from the server’s working directory.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_PATH` | `./data/wayfarer.db` | SQLite database. Use a writable, persistent directory with space for WAL files. |
| `SIM_SPEED_DEFAULT` | `1.0` | Initial live speed multiplier; valid range is 0.5 to 4.0. |
| `STATIC_DIR` | Repository’s `frontend/dist` | Built dashboard path. An empty value disables SPA serving. Build assets before starting the server. |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated HTTP CORS origins. Not required for a same-origin built dashboard. |
| `METRICS_ENABLED` | `true` | Set to `false` to disable collection and return `404` from `/metrics`. |

## Health, logs and metrics

`GET /api/health` returns `status: "ok"`, `engineRunning` and an active `runId` when one
exists. `engineRunning: false` is normal while idle. Use `GET /api/sim/status` to see whether
the simulation clock is advancing during a run. An online transport indicator alone cannot
guarantee fresh frames.

The application writes one JSON object per event to stdout. Use the `event` field to find startup,
run, WebSocket and database activity. Run events can include a `runId` and `scenarioId`. Application
logs do not include request bodies or environment values. The [local launch command](local-setup.md#run-locally)
disables Uvicorn’s raw access logs. If a run cannot be saved, the engine retries; inspect the
database path, directory permissions and free disk space before repeatedly issuing new commands.

The backend exposes local Prometheus-format metrics for live clients, emitted frames and events,
runs, loop lag, database flushes and HTTP traffic. HTTP metrics use route templates, not individual
run IDs. Keep `/metrics` on loopback or a trusted network; do not route it to a public ingress.

```sh
curl --fail --silent --show-error http://127.0.0.1:8000/metrics
```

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
- **Restart a live attempt:** the arena's **Replay** action restarts the same seeded scenario
  at its current speed and saves the old attempt as aborted. This is different from restarting
  the application process.
- **Recover from interruption:** an abrupt process stop can discard the uncommitted batch. On
  startup, an unfinished run is recorded as aborted with reason `server_restart`. The archive
  retains its committed frames. A restarted server does not resume simulation from the old run.

See the [API reference](api.md#export-bundle) for attachment and snapshot details.
The [container guide](../deploy/README.md) covers local persistent volumes and monitoring.
The [hosted deployment guide](../deploy/hosted-vercel-aws.md) covers the separate public mode.
Visitors do not sign in; a server-issued temporary session token scopes each visitor's controls,
telemetry and recordings to their own workspace. Public recordings are not backed up or restored.
Use **Export JSON** before the workspace ends to keep a copy.
