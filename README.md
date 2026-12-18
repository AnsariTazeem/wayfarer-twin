# Wayfarer Twin

**A 3D digital twin dashboard for a simulated differential-drive rover.**

A rover can be following the right mission and still be slipping, losing sensor readings, or
slowing down under load. Wayfarer Twin puts the rover’s motion, sensor readings and mission events
on the same simulation timeline so you can see what happened and what changed.

- **Watch the mission.** Start one of six seeded scenarios, change the simulation rate and inspect
  the arena in **Overview**, **Top-down** or **Chase**. Double-click to zoom, then drag to pan.
  Double-click again or use **Fit** to reset. The open grid is visual; the rover stays within
  the simulated arena limits.
- **Compare three paths.** See the rover’s estimated position, an ideal-condition reference and
  the track estimated from wheel rotation alone.
- **Investigate a change.** Pair the position and heading errors with motion, charge, temperature
  and replay events from the same run.
- **Replay and archive.** Replay the latest recording from the arena or choose an older one in
  **Run Archive**. Review its events and summary or download a self-contained JSON export.

No physical hardware, robot connection or real-world benchmark is required.
Follow the [three-minute demo walkthrough](docs/demo.md) to see the investigation flow on your own computer.

![Paused Wheel Slip replay with the 3D rover, instrument rail and aligned telemetry charts](docs/media/wayfarer-replay-light.png)

## Try a scenario

| Scenario | What changes | What to look for |
| --- | --- | --- |
| Nominal Patrol | Baseline route with no injected fault | Closely aligned tracks and a completed dock return |
| Wet Floor - Wheel Slip | A low-traction patch | Wheel odometry diverges; the observed and reference tracks separate |
| Blocked Route - Obstacle Stop | A temporary crate crosses the route | Guarded stop, then resumption once the route is clear |
| Sensor Degradation | LiDAR drops and growing gyro bias | Missing scans and increasing heading error |
| Low Battery & Thermal Stress | Low starting charge and less effective cooling | Temperature warning, return-to-dock and motor derating |
| Aggressive Courier | Higher speed and sharper turns | A faster trip with more tracking error than nominal |

The [scenario guide](docs/scenarios.md) explains what the numbers mean, lists each default seed
and separates test expectations from measurements.

## Run locally

Install Python 3.12 with `venv` support and Node.js 24. From the repository root, start the backend:

**macOS/Linux**

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r backend/requirements.txt
cd backend
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000 --no-access-log
```

If you already use `uv`, run `uv venv --python 3.12 .venv` and
`uv pip install -r backend/requirements.txt` from the repository root instead of the Python setup
above. Then activate `.venv` and start the backend the same way.

**Windows PowerShell** (uses the Python launcher and does not require script activation):

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
Set-Location backend
..\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000 --no-access-log
```

Open a second terminal from the repository root:

```sh
cd frontend
npm ci
npm run dev -- --host 127.0.0.1 --strictPort
```

Open <http://127.0.0.1:5173/>. Pick a scenario above **Rover Arena**, then choose **Start run**.
Point at a picker to reveal choices and click the choice you want. With touch, tap the picker;
with a keyboard, focus it and press Enter or an arrow key. Check
<http://127.0.0.1:8000/api/health> if the simulator stays disconnected. Vite proxies `/api` and
`/ws` to the backend. Structured events go to stdout; see
[health, logs and metrics](docs/operations.md#health-logs-and-metrics).

For a single-server local preview, run `npm run build` from `frontend/`, then start the backend
and open <http://127.0.0.1:8000/>. The build must exist when the backend starts. If a port is
already in use, leave that instance alone and use the [separate demo server](docs/demo.md#prepare-a-separate-local-arena).

## Run with Docker

With Docker and Compose available, run from the repository root with no uncommitted tracked edits:

```sh
python deploy/build_image.py --check
python deploy/build_image.py
docker compose up -d --wait
```

Open <http://127.0.0.1:8000/>. Compose starts one local service and keeps the archive in a
named volume. If that port is in use, set `WAYFARER_PORT` in the shell before starting
Compose. See the [container guide](deploy/README.md) for the isolated smoke test, private
HTTPS staging configuration and optional monitoring.

## Replay a saved mission

1. With the simulator idle, the arena's **Replay** opens the newest saved recording. If a run
   is active, **Replay** restarts that scenario from the beginning with the same seed and current
   live speed; the previous attempt remains in the archive as aborted.
   To choose any older recording, open **Run Archive**, search by scenario, run ID or seed,
   or filter by status. Select a row and choose **Open replay**.
2. Pause to inspect a moment, step through frames or drag the **Replay timeline** slider.
   **Playback speed** changes the replay rate, not the live simulation.
3. Hover over a chart or move through samples with its arrow keys to inspect the same sample
   across charts without moving the replay. Click a sample or press **Enter** to seek.
4. Choose a timeline marker or an item in **Event list** to pause at its timestamp.
   **Locate** highlights the rover's last recorded pose at or before the event, not the position
   of an obstacle or the physical source of a fault.
5. Select **Export JSON** in Run Archive to keep a copy. **Delete run** removes a recording only
   after confirmation.

Keyboard shortcuts when the workspace has focus: **Space** plays or pauses, **Left/Right** seeks,
and **Home/End** jumps to the beginning or end. Focused controls keep their normal keys.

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
Extended browser coverage is tracked in [the browser QA issue](https://github.com/AnsariTazeem/wayfarer-twin/issues/21).

## Hosting and license

The application can serve a built SPA and the API from one process. It has no built-in
authentication; bind it to loopback for local use and do not expose the control or archive
endpoints to the public internet without access controls. See the [operations guide](docs/operations.md).

The project is [MIT licensed](LICENSE). Browser assets produced by the build include applicable
third-party notices under `licenses/`.
