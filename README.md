# Wayfarer Twin

**A 3D digital twin dashboard for an autonomous differential-drive rover.**

Wayfarer Twin mirrors a simulated rover in a browser-based 3D twin, streams its telemetry live, plots the sensor and motion data, and replays recorded runs. It shows the difference between what the robot was commanded to do and what it actually observed.

> **Status:** under active development.

## What it does

- **Live 3D twin** — arena, rover, LiDAR scan, motion trails, obstacles and a ghost of the expected path, rendered with Three.js.
- **Live telemetry** — pose, velocity, wheel speeds, IMU, LiDAR, battery and thermal metrics over WebSocket.
- **Mission Control panels** — subsystem health, telemetry charts and a LiDAR polar view.
- **Replay** — scrub, step and seek through recorded runs with synchronized 3D, charts and events.
- **Expected vs observed** — a reference model fed only with the commanded velocity compared against the localized robot, exposing drift and slip.
- **Scenario library** — deterministic seeded runs covering nominal patrol, wheel slip, blocked route, sensor fault, battery/thermal stress and aggressive courier driving.
- **Run archive** — completed runs stored in SQLite, with export and delete.

## Stack

| Layer | Technology |
| --- | --- |
| Frontend | React, TypeScript, Vite, Three.js |
| Charts | Custom Canvas renderer |
| Backend | Python 3.12, FastAPI, WebSockets |
| Storage | SQLite (WAL) |
| Simulation | Deterministic differential-drive rover model with wheel slip, motor lag, LiDAR, IMU, encoders, battery and thermal models |

## Getting started

Setup, architecture, telemetry schema and scenario guides will be added as the implementation lands.

## License

To be added.
