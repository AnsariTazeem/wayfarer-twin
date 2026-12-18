# Wayfarer Twin

Wayfarer Twin is a 3D rover simulator for exploring what happens when the wheels slip,
a route is blocked, or a sensor fails. Run missions, inspect live readings, and replay
the moments that changed the outcome. No physical rover is required.

![Paused Wheel Slip replay in dark mode, showing the rover's paths, instruments and telemetry charts](docs/media/wayfarer-replay-dark.png)

## What you can do

- **Run six repeatable scenarios.** Start with a nominal patrol, then explore wheel slip,
  blocked routes, sensor degradation, battery and thermal stress, or faster driving.
- **Inspect a mission in 3D.** Compare the rover's estimated path with an ideal path and
  the path inferred from its wheels. Read motion, power and LiDAR alongside the scene.
- **Find the moment that mattered.** Pause a saved run, step through frames or select a
  timeline event. Compare charts at the same time and export the recording as JSON.

## Quick start

From the root of a clean checkout, with Python 3.12 and Docker with Compose installed:

```sh
python deploy/build_image.py --check
python deploy/build_image.py
docker compose up -d --wait
```

Open <http://127.0.0.1:8000/>. By default, the app stays local and keeps recordings in a Docker
volume. On Windows, use `py -3.12` in place of `python` if needed. See the
[container guide](deploy/README.md) or [run from source](docs/local-setup.md#run-locally).

## First run

1. Choose **Nominal Patrol** above **Rover Arena** and select **Start run**.
2. After it finishes, try **Wet Floor — Wheel Slip**. Watch the wheel-derived path diverge
   from the rover's estimated path, then check **Tracking Error**.
3. When idle, choose **Replay** for the newest recording, or select an older run in
   **Run Archive** for **Open replay** or **Export JSON**. During a live run, **Replay** restarts
   the scenario and saves the previous attempt.

Follow the [three-minute walkthrough](docs/demo.md) or explore the [scenario guide](docs/scenarios.md).

## Architecture and development

Python runs the simulation, FastAPI streams telemetry over WebSocket and serves the API,
and SQLite stores recordings. React and Three.js render the arena and its instruments.

[Architecture](docs/architecture.md) · [API reference](docs/api.md) · [Telemetry schema](docs/telemetry-schema.md) · [Tests](docs/local-setup.md#verify-changes)

## License

[MIT](LICENSE).
