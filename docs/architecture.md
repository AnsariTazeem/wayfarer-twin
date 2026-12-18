# Architecture

Wayfarer Twin is a simulation-only digital twin. A single process runs the rover model, serves
commands, publishes telemetry and stores run history. The browser reads that history and renders
the same arena and sensor data as the live view.

## Components and data flow

```mermaid
flowchart LR
  Browser["React UI, Three.js viewport, Canvas charts"] -->|Commands and archive reads| API["FastAPI REST"]
  API -->|Start, stop, rate| Engine["Run engine and fixed-step rover model"]
  Engine -->|Frames and events| Socket["Bounded WebSocket queues"]
  Socket -->|Live stream| Browser
  Engine -->|Batches and final summary| Store[("SQLite WAL")]
  Store -->|Saved run and export| API
```

1. The API resolves a scenario and seed, stores the running record and announces the new run.
2. One simulation session updates the controller, rover, sensors and mission state. The engine
   paces the fixed simulation clock against wall time without changing the physics step.
3. The engine publishes frames and mission events and batches frames into SQLite. Slow socket
   clients do not block simulation; reconnecting clients get a fresh snapshot.
4. On completion or abort, the final batch, events and summary are saved before `run_finished`
   is published. A temporary write failure leaves data queued for retry.
5. Local SQLite history survives browser sessions and service restarts when the database is kept.
   On local startup, the service marks orphaned running rows aborted and retains the committed
   frames. Hosted SQLite archives belong to temporary workspaces and are not restored after expiry
   or a backend restart.

## Three clocks, three paths

| Clock | Rate | Purpose |
| --- | --- | --- |
| Physics | 100 Hz (10 ms) | Fixed integration and mission updates; unchanged when live speed changes |
| Telemetry | 20 Hz (50 ms) | Pose, motion, errors and sensor readings exposed to the browser |
| LiDAR | 10 Hz (100 ms) | New scan; adjacent telemetry frames can carry the same scan |

All rates are in **simulation time**, not guarantees of network or browser throughput. Wall time is
archive metadata and does not drive the charts or determine the simulation result.

The observed pose is a localized estimate. The reference is an ideal-condition twin using the same
mission, not a pre-drawn route or hidden ground truth. Odometry estimates motion from the wheel
readings alone. Position and heading errors compare the observed and reference poses; odometry
drift compares wheel odometry with the observed pose. Ground truth stays inside the simulator.

## API, browser and persistence

- **Transport:** `/api` handles commands and reads. `/ws/live` sends `hello`, `run_started`,
  `frame`, `event` and `run_finished`. See the [API reference](api.md) for payloads and errors.
- **Frontend state:** live arrivals update a bounded frame history. The Three.js renderer consumes
  raw frames without rebuilding the scene in React; the inspector updates at up to 10 Hz. One
  displayed source keeps the viewport, charts and event markers on the same run. A saved run owns
  its saved world and frames instead of inheriting live data.
- **Replay model:** the archive returns a run’s saved world, ordered frames and events. The browser
  resolves one playhead for the viewport, charts, sensor widgets and event markers. It interpolates
  the three poses between saved frames but reads discrete sensor and obstacle data from the
  nearest saved frame at or before that time. Play, pause, frame step and seeks use the same
  playhead. Replay’s rate affects only the client; new live arrivals do not alter the selected
  recording. When the simulator is idle, the arena shortcut reads the newest saved recording;
  an unavailable latest recording is reported rather than silently substituting an older one.
  While live, that shortcut restarts the active scenario with its seed and live rate. The new
  attempt has a new ID, and the previous one remains in the archive as aborted. Run Archive
  can open any selected recording without restarting the simulator.
- **Storage:** SQLite uses WAL and one writer. The archive lists completed and aborted runs.
  Export reads metadata and frames from one database snapshot. Recorded replay can serve exact
  canonical frame bytes from that snapshot when per-frame validation proofs match. Unsealed
  historical frames, live frames, and changed bytes use normal schema validation instead.
  The proofs are derived data, not an additional archive or a guarantee of client-side latency.
  See [operations](operations.md) for backup and restart behavior.

## Performance targets

The 20 Hz telemetry rate is part of the protocol. Separate development targets are a LiDAR raycast
under 1.5 ms per scan, at least 50 FPS in the 3D viewport (60 target), and chart redraws under 2 ms.
These are targets, not measured deployment results. Browser FPS depends on the device, browser,
viewport and renderer.

A local Windows check with Python 3.12 and a new SQLite database prepared all six demo
recordings in 88.4 seconds of wall time, totaling 341.2 simulated seconds at 4x. The
[demo recorder](../backend/scripts/record_demo.py) measures elapsed preparation, including
REST requests and archive polling. All six IDs and the Wheel Slip frame sequence were
still present after a graceful service restart. This is one local workload, not a
throughput, GPU or hosting benchmark.

A separate native Chrome check at 1440 × 900 used Intel Direct3D 11 (ANGLE) on Windows.
Three-second foreground samples of `requestAnimationFrame` cadence measured 60.3 FPS while
Nominal Patrol ran at 4x and 50.8 FPS during Wheel Slip playback at 1x. These are single
browser-cadence samples, not GPU profiling or measurements of individual chart or LiDAR costs.

## Scope

Local mode has one simulator and archive and can serve the dashboard, API and WebSocket from the
same origin. The [hosted deployment](../deploy/hosted-vercel-aws.md) serves the dashboard separately
and uses a server-issued session token to give each visitor an isolated, temporary workspace,
with its own simulator, WebSocket stream and archive. Neither mode requires a user account.
Wayfarer Twin does not control hardware, import external logs, provide multi-robot coordination or
include a scenario authoring tool.
