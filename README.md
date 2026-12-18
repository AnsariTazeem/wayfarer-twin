# Wayfarer Twin

**A 3D digital twin dashboard for a simulated differential-drive rover.**

A rover can be following the right mission and still be slipping, losing sensor readings, or
slowing down under load. Wayfarer Twin puts the rover’s motion, sensor readings and mission events
on the same simulation timeline so you can see what happened and what changed.

- **Watch the mission.** Start one of six seeded scenarios, change the simulation rate and inspect
  the arena in overview, overhead or follow views. Double-click the scene or use **Zoom in** for
  a closer look. Drag to pan; double-click again or choose **Reset view** to return to the original framing.
  The checkerboard fades into the distance; the simulated arena limits are unchanged.
- **Compare three paths.** See the rover’s estimated position, an ideal-condition reference and
  the track estimated from wheel rotation alone.
- **Investigate a change.** Pair the position and heading errors with motion, charge, temperature
  and the event feed from the same run.
- **Replay and archive.** Play, scrub or step through a recorded mission, review its summary and
  events, and download a self-contained JSON export.

No physical hardware, robot connection or real-world benchmark is required.

## Try a scenario

| Scenario | What changes | What to look for |
| --- | --- | --- |
| Nominal Patrol | Baseline route with no injected fault | Closely aligned tracks and a completed dock return |
| Wheel Slip | A low-traction patch | Wheel odometry diverges; the observed and reference tracks separate |
| Blocked Route | A temporary crate crosses the route | Guarded stop, then resumption once the route is clear |
| Sensor Fault | LiDAR drops and growing gyro bias | Missing scans and increasing heading error |
| Battery & Thermal | Low starting charge and less effective cooling | Temperature warning, return-to-dock and motor derating |
| Aggressive Courier | Higher speed and sharper turns | A faster trip with more tracking error than nominal |

The [scenario guide](docs/scenarios.md) explains what the numbers mean, lists each default seed
and separates test expectations from measurements.

## Run locally

Install Python 3.12 and Node.js 24. From the repository root:

```sh
python -m venv .venv
# Activate: source .venv/bin/activate (macOS/Linux)
# Activate: .\.venv\Scripts\Activate.ps1 (PowerShell)
python -m pip install -r backend/requirements.txt
cd backend
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000 --no-access-log
```

Open a second terminal from the repository root:

```sh
cd frontend
npm ci
npm run dev
```

Open <http://localhost:5173/>, select a scenario in Mission Control and choose **Start run**.
Check the backend at <http://127.0.0.1:8000/api/health> if the dashboard stays disconnected.
Vite proxies `/api` and `/ws` so the browser can use a single address in development.
The backend writes structured events to stdout. Its local Prometheus endpoint is `/metrics`;
see [health, logs and metrics](docs/operations.md#health-logs-and-metrics).

For a single-server local preview, run `npm run build` from `frontend/`, then start the backend
and open <http://127.0.0.1:8000/>. The build must exist when the backend starts.

## Replay a saved mission

1. Open **Run Archive**. Select a completed or aborted run, or narrow the list by scenario,
   run ID, seed or status.
2. **Open replay** starts playback. Pause to inspect a moment, step through frames or drag
   the **Replay timeline** slider. Playback speed is separate from the live simulation rate.
3. Hover over a chart or move through samples with its arrow keys to inspect the same sample
   across charts without moving the replay. Click a time or press **Enter** to seek.
4. Select a timeline marker or a named event in the event feed to pause at its timestamp.
   Overlapping markers open an event list. **Locate** highlights the rover's last recorded pose
   at or before the event, not the position of an obstacle or the physical source of a fault.
5. Select **Export JSON** in the archive to keep a copy. **Delete run** only removes
   a recording after a second confirmation.

Keyboard shortcuts in replay: **Space** plays or pauses, **Left/Right** seeks, and **Home/End**
jumps to the beginning or end. Text fields and focused controls keep their own keyboard behavior.

## How it works

The Python simulation advances on fixed ticks. FastAPI serves the control and archive APIs and
streams live frames over WebSocket. SQLite records runs and their events. React and Three.js
display the active or saved run; the viewport and timelines share the selected run and its
simulation time.

| Contract | What it carries |
| --- | --- |
| Telemetry frame | Simulation time, three poses, tracking errors, commanded and measured motion, LiDAR, IMU, wheel and battery readings |
| Mission event | Timestamp, severity and details for a milestone, fault or state change |
| Run export | Run metadata, scenario and arena snapshots, events, summary and ordered frames |

Read the [architecture](docs/architecture.md), [telemetry schema](docs/telemetry-schema.md),
[API reference](docs/api.md), or [operations guide](docs/operations.md).

## Verify changes

Run the backend checks from `backend/` with the Python environment active:

```sh
python -m pip install -r requirements-dev.txt
python -m ruff check .
python -m ruff format --check .
python -m pytest
```

From `frontend/` after `npm ci`:

```sh
npm run lint
npm run format:check
npm run typecheck
npm run test
npm run build
```

The [schema regeneration steps](docs/telemetry-schema.md#telemetry-contract-v10) also run in CI.

## Hosting and license

The application can serve a built SPA and the API from one process. It has no built-in
authentication; bind it to loopback for local use and do not expose the control or archive
endpoints to the public internet without access controls. See the [operations guide](docs/operations.md).

The project is [MIT licensed](LICENSE). Browser assets produced by the build include applicable
third-party notices under `licenses/`.
