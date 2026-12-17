# Architecture

Wayfarer Twin is a browser-based digital twin of a simulated differential-drive rover. A Python
simulation produces deterministic telemetry, a FastAPI service streams and records it, and a React +
Three.js client renders the live twin, compares expected and observed motion, and replays recorded
runs.

## Goals

- Mirror a simulated rover in a 3D arena at 20 Hz with smooth interpolation.
- Stream pose, LiDAR, IMU, encoder, battery and thermal telemetry over WebSocket.
- Compare the observed pose with an ideal-condition reference twin and with wheel odometry.
- Record every run to SQLite, replay it with a single synchronized playhead, and export it as JSON.
- Run locally with one command and deploy as a single container with a persistent volume.

## Non-goals

- No authentication, multi-robot fleets, robot control-back or node editing.
- No external log import, custom scenario editor or cloud-managed database.
- No physics-engine dependency: the rover model is a small deterministic in-process simulation.

## System context

```mermaid
flowchart LR
  subgraph Browser
    UI[Mission Control UI]
    Twin[Three.js twin]
    Charts[Canvas charts]
    Replay[Replay engine]
  end
  subgraph Server[FastAPI service]
    API[REST API]
    WS[WebSocket hub]
    Engine[Simulation engine]
    DB[(SQLite WAL)]
  end
  UI --> API
  UI <--> WS
  Twin <--> UI
  Charts <--> UI
  Replay <--> API
  API --> Engine
  Engine --> WS
  Engine --> DB
  API --> DB
```

## Components

### Simulation engine

The engine runs one scenario at a time on a fixed 100 Hz physics tick and emits a telemetry frame
every 5 ticks (20 Hz). It owns the robot state, the waypoint controller, scenario parameters, fault
injection and event emission. Runs are deterministic for a given scenario and seed.

The rover is a differential-drive platform with motor lag, traction zones, yaw disturbance and sensor
noise. The controller follows an eight-waypoint route from the dock, with guarded stops for obstacles
and a low-battery return behaviour.

### Telemetry contracts

The telemetry schema is versioned (`1.0`) and shared by both sides. Pydantic models are the source of
truth; JSON Schema is exported for validation, and TypeScript types are generated from the same
models so backend and frontend cannot drift.

A frame carries:

- `seq`, `t` (simulation seconds) and `wallTime` (archive metadata only)
- `status` and `targetWaypoint`
- `pose` (observed), `expectedPose` (ideal-condition reference twin) and `odomPose` (dead reckoning)
- actual and commanded body twist
- residual metrics (position error, heading error, odometry drift)
- battery, LiDAR, IMU and wheel sensor readings
- active dynamic obstacle ids

Ground-truth pose is internal to the simulator and is never sent to the client.

### REST API

The API exposes health, scenario metadata, world snapshot, simulation control, run history, run
frames and export. Commands are request/response; telemetry is push-only over WebSocket. Errors use a
single envelope: `{ "error": { "code": "…", "message": "…" } }`.

### WebSocket hub

`/ws/live` carries server-to-client JSON messages: `hello`, `run_started`, `frame`, `event` and
`run_finished`. Each client has a bounded queue, so a slow or stalled client is pruned instead of
blocking the engine. A reconnect receives a `hello` snapshot so the UI can restore state without a
full page reload.

### Persistence

SQLite runs in WAL mode with a single writer. Frames are buffered and written in batches. A run
row is created when the run starts; its final batch, events and summary commit together before
the service broadcasts `run_finished`. A failed write keeps the unsaved batch in memory for a
retry. On startup, the service marks any unfinished run as aborted using its last saved frame.
The archive lists completed and aborted runs only.

### Frontend

The React application owns the shell, mission-control cards, charts, scenario library and archive.
A vanilla Three.js view class renders the arena, rover, ghost rover, trails and LiDAR points; frames
are applied imperatively so React does not re-render the 3D scene per frame. HUD state updates are
throttled to 10 Hz while the scene interpolates to display refresh rate.

Replay uses one playhead. The 3D scene, HUD, charts, LiDAR view and event list all derive from the
same frame index, which keeps panels synchronized during play, pause, step and seek.

## Data flow

### Live run

1. The client posts a scenario start command.
2. The engine creates a run and begins ticking.
3. Every frame is broadcast to connected clients and buffered for SQLite.
4. Events are emitted on scenario milestones and broadcast with the frame stream.
5. On completion or abort, the summary is computed, the buffer is flushed, and `run_finished` is sent.

### Replay

1. The client fetches run metadata and frames from the archive.
2. Frames are held client-side and indexed by sequence.
3. The playhead selects a frame; the 3D scene, HUD, charts and event list read from that frame.
4. Seeking and speed changes only move the playhead.

### Archive and export

Completed and aborted runs can be opened for replay or downloaded from `GET /api/runs/{id}/export`.
The JSON attachment contains run metadata, world snapshot, events, summary and frames from one
database snapshot. `DELETE /api/runs/{id}` removes an archived run and its frames (`204`); it
rejects a running run (`409`). Both endpoints return `404` for an unknown run.

## Runtime and deployment

- **Local development:** FastAPI on `127.0.0.1:8000`, Vite dev server with `/api` and `/ws` proxied to
  the backend.
- **Container:** multi-stage build (Node frontend build, Python runtime), non-root user, static
  assets served by FastAPI, SQLite on a mounted `/data` volume, health check on `/api/health`.
- **Public deployment:** a single always-on VM runs the app container behind Caddy, which provides
  automatic HTTPS and forwards WebSocket upgrades. The image is built in CI and published to the
  GitHub Container Registry.
- **Observability:** structured JSON logs to stdout, a Prometheus `/metrics` endpoint, and an optional
  local Compose profile with Prometheus and a provisioned Grafana dashboard.

## Quality attributes

- **Determinism:** fixed seeds and fixed tick order; golden tests compare run hashes.
- **Performance:** LiDAR raycast under 1.5 ms per scan, 20 Hz telemetry, 3D target 60 fps (minimum 50),
  chart redraws under 2 ms.
- **Resilience:** bounded WebSocket queues, reconnect snapshots, WAL recovery of orphaned runs,
  explicit empty/error/offline states in the UI.
- **Accessibility:** keyboard playback controls, visible focus, status conveyed by label and icon as
  well as colour, reduced-motion support.
- **Portability:** no cloud-specific code; SQLite and the container contract keep hosting swappable.

## Repository layout

```
backend/    FastAPI app, simulation, persistence, models, tests
frontend/   React + TypeScript + Three.js client, tests
docs/       architecture, telemetry schema, scenarios, API, operations
deploy/     container and reverse-proxy deployment assets
observability/  Prometheus and Grafana provisioning
```

## Out of scope for v1.0

Authentication, multi-robot coordination, robot command-back, external log import, a scenario editor,
mobile layout, light theme and internationalization are deliberately excluded. See the project
roadmap for the future scaling path.
