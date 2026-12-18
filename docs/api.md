# API reference

This reference uses the local server at `http://127.0.0.1:8000`. FastAPI exposes its REST
schema at `/openapi.json` and interactive documentation at `/docs`. For field definitions and
generated contracts, see the [telemetry schema](telemetry-schema.md).

## REST

| Method and path | Request | Successful response |
| --- | --- | --- |
| `GET /api/health` | None | `200`; status, `engineRunning` and current `runId` or `null` |
| `GET /api/world` | None | `200`; base world before scenario-specific features |
| `GET /api/scenarios` | None | `200`; ordered scenario catalogue |
| `GET /api/sim/status` | None | `200`; `running`, `runId`, `scenarioId`, `simTimeS` and `speed` |
| `POST /api/sim/start` | `scenarioId`, optional `seed` and `speed` | `200`; `{ "run": RunMeta }` |
| `POST /api/sim/restart` | `runId` of the active attempt | `200`; `{ "run": RunMeta }` for the new attempt |
| `POST /api/sim/stop` | None | `200`; `ok: true` and the stopped `runId`, or `null` if already idle |
| `POST /api/sim/speed` | `{ "speed": number }` | `200`; the accepted live speed |
| `GET /api/runs` | None | `200`; completed and aborted runs, newest first |
| `GET /api/runs/{id}` | None | `200`; run metadata, events and optional summary |
| `GET /api/runs/{id}/frames` | None | `200`; `runId` and saved `frames` in sequence order |
| `GET /api/runs/{id}/export` | None | `200`; JSON attachment from a consistent database snapshot |
| `DELETE /api/runs/{id}` | None | `204`; no body. Removes the archived run and its frames |

Restart replaces only the identified active run. The prior attempt is archived with
status `aborted` and reason `user_restart`. The replacement starts at simulation time
zero with a new ID, the same scenario and seed, and the speed active when the
restart was requested. A stale ID returns `409 no_active_run`; an archive write
failure returns `503` without changing the active run.

Omitting the seed uses that [scenario’s default](scenarios.md). Valid explicit seeds are integers
from 0 to 2,147,483,647. Live speed accepts 0.5 to 4.0, inclusive. Omitting speed when launching
a run preserves the server’s current rate. Changing speed only changes the wall-time pacing, not
the simulated trajectory. Starting a new mission while one is running aborts and saves the old run
before starting the new one. Use a separate local instance for API experiments on an empty archive.

```sh
curl http://127.0.0.1:8000/api/scenarios
curl -H 'Content-Type: application/json' \
  -d '{"scenarioId":"nominal-patrol","seed":1,"speed":1}' \
  http://127.0.0.1:8000/api/sim/start
curl http://127.0.0.1:8000/api/sim/status
```

Shell examples use POSIX quoting. The same requests can be run through the interactive docs.

### Errors

Application REST errors return `{"error":{"code":"…","message":"…"}}`. Use the code and HTTP
status in client logic, not the human-readable message.

| HTTP status | Code | Meaning |
| --- | --- | --- |
| 400 | `scenario_not_found` | The requested scenario is not in the catalogue |
| 404 | `run_not_found` | The requested run does not exist |
| 404, 405, 422 | `invalid_request` | Unknown route, wrong method or invalid input |
| 409 | `run_active` | An active run cannot be deleted |
| 409 | `no_active_run` | A live speed change requires an active run |
| 500, 503 | `internal_error` | Server error, or a run write has not finished yet |

An upstream server or CORS preflight can reject a request before it reaches the application’s JSON
error handler.

## WebSocket

Connect to `ws://127.0.0.1:8000/ws/live` locally (`wss:` behind an HTTPS gateway). This is a
server-to-client stream; send control commands through REST.

| Message type | Fields other than `type` |
| --- | --- |
| `hello` | `activeRun` and `snapshotFrame` may be `null`; `events`, `simSpeed` and `simStatus` describe the current state |
| `run_started` | `run` |
| `frame` | `runId` and `frame` |
| `event` | `runId` and `event` |
| `run_finished` | Final `run` and `summary` |

A new connection receives `hello` first. A run observed from its start sends `run_started`
before any of its frames. Terminal events and `run_finished` become visible after the final save;
no further frames are sent for that run. Reconnect with a fresh `hello` rather than assuming the
socket replays missed frames. Read the saved frames after the run to obtain its full history.

## Export bundle

The attachment is named `wayfarer-run-<id>.json`. It contains `formatVersion` (`"1.0"`),
`exportedAt`, the full `run` (including world, events and summary if available), and `frames`
ordered by `seq`. An export of an active run reflects only what was committed when the request read
the database. Export a completed or aborted run for its final saved history.

Example download, substituting an ID returned by `GET /api/runs`:

```sh
curl --fail -o wayfarer-run.json http://127.0.0.1:8000/api/runs/REPLACE_WITH_RUN_ID/export
```
