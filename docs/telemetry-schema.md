# Telemetry contract v1.0

Every payload that crosses the backend/frontend boundary — REST responses, WebSocket messages,
persisted runs and export bundles — is defined once as a Pydantic model in `backend/app/schemas/`.
JSON Schema and TypeScript types are generated from those models, so the wire format cannot drift
between the two sides of the app.

| Artefact | Path | Generated? |
| --- | --- | --- |
| Pydantic models (source of truth) | `backend/app/schemas/*.py` | no |
| Telemetry frame JSON Schema | `backend/app/schema/telemetry-schema-v1.0.json` | yes |
| Combined contract JSON Schema | `backend/app/schema/contracts-v1.0.json` | yes |
| TypeScript contract types | `frontend/src/types/generated.ts` | yes |
| WebSocket envelope union | `frontend/src/types/ws.ts` | no |

Regenerate both generated artefacts after any model change:

```bash
cd backend && python scripts/export_schema.py
cd ../frontend && npm run gen:types
```

CI re-runs both commands and fails if the committed files differ. Do not edit generated files by
hand.

## Telemetry frame

A frame is emitted at 20 Hz of simulated time (every `0.05 s`). `seq` starts at `0` and increases
by one per frame; `t` is simulated seconds and must equal `seq * 0.05`.

| Field | Type | Units | Notes |
| --- | --- | --- | --- |
| `schemaVersion` | `"1.0"` | — | Literal version string |
| `runId` | string | — | `<scenarioId>-<6 lowercase hex>`, e.g. `blocked-route-4b1e2a` |
| `robotId` | `"RIL-ROVER-01"` | — | Fixed rover identifier |
| `seq` | integer | — | `>= 0`, strictly +1 per frame |
| `t` | number | s | Simulated time, `seq * 0.05` |
| `wallTime` | string | — | ISO-8601 UTC with milliseconds, e.g. `2026-12-16T10:32:11.250Z` |
| `status` | enum | — | `moving`, `turning`, `blocked`, `returning`, `docking`, `docked`, `aborted` |
| `targetWaypoint` | integer | — | `0`–`8` |
| `pose` | `Pose` | m, rad | Observed (localized) pose |
| `expectedPose` | `Pose` | m, rad | Ideal-condition reference twin |
| `odomPose` | `Pose` | m, rad | Wheel-odometry pose |
| `velocity` | `Twist` | m/s, rad/s | Measured body velocity |
| `commanded` | `Twist` | m/s, rad/s | Commanded body velocity |
| `error` | `ErrorMetrics` | m, rad | Observed vs expected error metrics |
| `sensors` | `Sensors` | — | Battery, IMU, wheels and LiDAR |
| `activeObstacles` | string[] | — | Unique obstacle ids currently affecting the route |

The true ground-truth pose is kept server-side and is never transmitted. Clients receive the
observed pose, the ideal-condition expected pose and the odometry pose.

### Poses, velocity and error

```json
{ "x": -5.2, "y": -3.1, "theta": 0.0 }
{ "v": 0.21, "omega": 0.02 }
{ "positionM": 0.0004, "headingRad": 0.001, "odomDriftM": 0.0024 }
```

`Pose.x` and `Pose.y` are in `[-20, 20]` metres. `theta` is wrapped to `[-π, π]` (the models accept
`[-3.1416, 3.1416]` to tolerate float rounding). `Twist.v` is in `[-1.5, 1.5]` m/s and
`Twist.omega` is in `[-4, 4]` rad/s. Error metrics are non-negative; `headingRad` is also bounded
by the same angle limit.

### Status values

| Status | Meaning |
| --- | --- |
| `moving` | Following the route between waypoints |
| `turning` | Rotating in place or on a wide corner |
| `blocked` | Guarded stop while an obstacle blocks the path |
| `returning` | Returning to the dock (low battery or end of route) |
| `docking` | Final approach into the dock |
| `docked` | Parked at the dock |
| `aborted` | Run stopped by the operator or a server event |

## Sensors

### Battery

| Field | Units | Bounds |
| --- | --- | --- |
| `socPct` | % | `0`–`100` |
| `voltageV` | V | `0`–`30` |
| `currentA` | A | `0`–`60` |
| `powerW` | W | `>= 0` |
| `temperatureC` | °C | `-40`–`200` |

### IMU

| Field | Units | Bounds |
| --- | --- | --- |
| `yawRate` | rad/s | `-10`–`10` |
| `ax` | m/s² | `-30`–`30` |
| `ay` | m/s² | `-30`–`30` |
| `bias` | rad/s | `0`–`5` |

### Wheels

| Field | Units | Bounds |
| --- | --- | --- |
| `leftRadS`, `rightRadS` | rad/s | `-60`–`60` |
| `tractionL`, `tractionR` | ratio | `0`–`1` |

### LiDAR

The scan is a 240-ray, 270° fan (`-135°` to `+135°`, 10 Hz) with ranges in `[0.02, 6.5]` metres.

| Field | Type | Notes |
| --- | --- | --- |
| `valid` | boolean | `false` when the scan was dropped |
| `rangesM` | number[] | Exactly 240 values when `valid`, empty when invalid |
| `minRangeM` | number or null | Minimum range when valid, `null` when invalid |
| `frontRangeM` | number or null | Forward-ray range when valid, `null` when invalid |
| `drops` | integer | Cumulative dropped scans for the run; at least `1` on an invalid scan |

A valid scan must report exactly 240 ranges plus numeric `minRangeM` and `frontRangeM`. An invalid
scan must have an empty `rangesM`, both minima `null`, and `drops >= 1`.

## Events

Events carry a fixed `data` object per type. The catalogue is closed: each type has one severity
and one set of required (plus optional) keys.

| Type | Severity | Required `data` keys | Optional keys |
| --- | --- | --- | --- |
| `RUN_STARTED` | info | `scenarioId`, `seed` | — |
| `WAYPOINT_REACHED` | info | `waypoint` | — |
| `WHEEL_SLIP` | warning | `traction`, `zoneId` | — |
| `TRACTION_RESTORED` | info | `zoneId` | — |
| `OBSTACLE_APPEARED` | info | `obstacleId` | — |
| `OBSTACLE_DETECTED` | warning | `frontRangeM` | `obstacleId` |
| `PATH_CLEAR` | info | `blockedForS` | — |
| `LIDAR_DROPPED` | warning | `drops` | — |
| `IMU_BIAS_HIGH` | warning | `biasRadS` | — |
| `TEMP_WARN` | warning | `temperatureC` | — |
| `MOTOR_DERATE` | warning | `temperatureC`, `factor` | — |
| `LOW_BATTERY` | critical | `socPct` | — |
| `RETURNING_TO_DOCK` | info | — | — |
| `RUN_COMPLETED` | info | `durationS`, `waypointsReached` | — |
| `RUN_ABORTED` | critical | `reason` | — |

`RUN_ABORTED.reason` is one of `user_stop`, `max_duration`, `server_restart`, `internal_error`.
`eventSeq` starts at `0` and increases by one per event within a run; `t` is the simulated time of
the event.

```json
{
  "eventSeq": 5,
  "runId": "blocked-route-4b1e2a",
  "type": "OBSTACLE_DETECTED",
  "severity": "warning",
  "t": 8.9,
  "message": "Front clearance 0.58 m: guarded stop engaged",
  "data": { "frontRangeM": 0.58, "obstacleId": "fallen-crate" }
}
```

## Runs

| Model | Purpose |
| --- | --- |
| `RunMeta` | Run identity and settings: `id`, `scenarioId`, `scenarioName`, `robotId`, `seed`, `startedAt`, `endedAt`, `durationS`, `status`, `speed`, scenario info, LiDAR spec and world snapshot |
| `RunSummary` | Final aggregates: distance, expected distance, position/heading/odometry errors, battery, temperature, current, LiDAR drops, IMU bias, waypoints reached and event counts |
| `RunDetail` | `RunMeta` plus ordered `events` and optional `summary` |
| `RunListItem` | Archive row: identity, timing, status and optional summary |
| `ScenarioInfo` | `id`, `name`, `subtitle`, `difficulty`, `tags`, `description`, `observe`, `estimatedDurationS` |

Run status is `running`, `completed` or `aborted`. A finished run reports `endedAt` and
`durationS`; while running both are `null`. A run summary reports `completed` or `aborted`.

The six scenario ids are `nominal-patrol`, `wheel-slip`, `blocked-route`, `sensor-fault`,
`battery-thermal` and `aggressive-courier`.

## World snapshot

`WorldSnapshot` describes the static arena and route, and is embedded in `RunMeta`:

| Field | Contents |
| --- | --- |
| `arena` | Outer/inner width and depth, wall thickness and height |
| `robot` | Chassis dimensions, wheel radius/track/width, max speed and LiDAR mount |
| `dock` | Dock pose and radius |
| `waypoints` | Nine waypoints (`0`–`8`) with name, position and kind (`dock` / `waypoint`) |
| `routeOrder` | Permutation of waypoint indices visited during a run |
| `obstacles` | Static box or cylinder obstacles, discriminated by `kind` |
| `features` | Optional slip patch and dynamic box obstacles |
| `lidarSpec` | Rays, field of view, angle start/end, max range and update rate |

Waypoints must cover indices `0`–`8` exactly once, `routeOrder` must be a permutation of those
indices, and obstacle ids must be unique across static and dynamic obstacles.

## REST API

Base path `/api`; JSON in and out; timestamps are ISO-8601 UTC. Errors use one envelope:

```json
{ "error": { "code": "scenario_not_found", "message": "Unknown scenario 'foo'" } }
```

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Liveness plus `engineRunning` and active `runId` |
| `GET /api/world` | Idle base world snapshot |
| `GET /api/scenarios` | Scenario catalogue in display order |
| `POST /api/sim/start` | Start a run with `scenarioId`, optional `seed` and `speed` |
| `POST /api/sim/stop` | Stop the active run |
| `POST /api/sim/speed` | Change simulated speed (`0.5`–`4.0`) |
| `GET /api/sim/status` | Running state, scenario, simulated time and speed |
| `GET /api/runs` | Finished runs, newest first |
| `GET /api/runs/{id}` | Run detail with events and summary |
| `GET /api/runs/{id}/frames` | Persisted frames ordered by `seq` |
| `GET /api/runs/{id}/export` | Download an export bundle |
| `DELETE /api/runs/{id}` | Delete a finished run and its frames |

Error codes: `scenario_not_found`, `invalid_request`, `run_not_found`, `run_active`,
`no_active_run`, `internal_error`.

## WebSocket protocol

`GET /ws/live` upgrades to a server-to-client JSON stream. Every message has a `type`:

| Type | Payload |
| --- | --- |
| `hello` | `activeRun`, `snapshotFrame`, `events`, `simSpeed`, `simStatus` |
| `run_started` | `run` (`RunMeta`) |
| `frame` | `runId`, `frame` (`TelemetryFrame`) |
| `event` | `runId`, `event` (`Event`) |
| `run_finished` | final `run` and `summary` |

`hello` is sent immediately on connect and restores the current state. Per run the order is
`run_started` → frames and events in simulated-time order → `run_finished`. Frames for a run are
never sent after its `run_finished`. The frontend validates `schemaVersion === "1.0"` and ignores
unknown message types.

## Export bundle

```json
{
  "formatVersion": "1.0",
  "exportedAt": "2026-12-16T11:00:00.000Z",
  "run": { "id": "blocked-route-4b1e2a", "events": [], "summary": {} },
  "frames": []
}
```

`run` is a full `RunDetail` and `frames` is ordered by `seq`. Export bundles are self-contained:
they carry the scenario metadata, world snapshot, events, summary and every recorded frame, so a
downloaded run can be inspected without the server.

## Validation and fixtures

Fixtures live in `backend/tests/fixtures/`:

- `frames/valid/*.json` — every frame status, both LiDAR branches, a slip-zone frame and a
  blocked frame
- `frames/invalid/*.json` — bad schema version, missing field, bad enum, wrong LiDAR cardinality,
  invalid-scan inconsistencies, out-of-bounds values, bad run id, duplicate obstacles and a broken
  frame clock
- `events/all-event-types.json` — one event of every catalogue type
- `world/*.json` — base world, slip-patch world and dynamic-obstacle world
- `scenarios.json` — the six scenario catalogue entries
- `export-bundle-v1.0.json` — a complete run with three frames

The contract tests validate every fixture twice: once through the Pydantic models and once through
the generated JSON Schema with `jsonschema`. They also assert that each event type rejects the
wrong severity, missing required keys and unexpected keys. The frame clock rule (`t == seq * 0.05`)
is a cross-field constraint enforced by Pydantic; JSON Schema 2020-12 cannot express it directly.

```bash
cd backend && python scripts/export_schema.py && pytest -q tests/test_contracts.py
cd frontend && npm run gen:types && npx tsc --noEmit
```

## Versioning

`schemaVersion` and `formatVersion` are both `"1.0"`. Additive optional fields can stay within
1.0; breaking changes bump the version and update the models, generated schema, TypeScript types,
fixtures, tests and this document together.
