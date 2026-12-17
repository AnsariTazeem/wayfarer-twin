# Wayfarer Twin

**A 3D digital twin dashboard for an autonomous differential-drive rover.**

Wayfarer Twin mirrors a simulated rover in a browser-based 3D twin, streams its telemetry live,
plots the sensor and motion data, and replays recorded runs. It shows the difference between the
rover's observed pose, an ideal-condition reference twin and wheel odometry.

> **Status:** under active development.

## What it does

- **Live 3D twin** — arena, rover, LiDAR scan, motion trails, obstacles and a ghost of the expected
  path, rendered with Three.js.
- **Live telemetry** — pose, velocity, wheel speeds, IMU, LiDAR, battery and thermal metrics over
  WebSocket.
- **Mission Control panels** — subsystem health, telemetry charts and a LiDAR polar view.
- **Replay** — scrub, step and seek through recorded runs with synchronized 3D, charts and events.
- **Expected vs observed** — an ideal-condition reference twin compared against the localized robot,
  exposing drift and slip.
- **Scenario library** — deterministic seeded runs covering nominal patrol, wheel slip, blocked
  route, sensor fault, battery/thermal stress and aggressive courier driving.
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

### Prerequisites

- Python 3.12
- Node.js 20 or newer (developed with Node 24)

### Backend

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate
pip install -r backend/requirements-dev.txt
cd backend
uvicorn app.main:app --reload --port 8000 --no-access-log
```

Health check: <http://127.0.0.1:8000/api/health>. The application writes structured events to
stdout. The launch above disables raw server access logs. The local Prometheus scrape endpoint is
`/metrics`; set `METRICS_ENABLED=false` if it is not in use. Do not route scrapes to a public ingress.

### Frontend

```bash
cd frontend
npm ci
npm run dev
```

The dev server proxies `/api` and `/ws` to the backend at `127.0.0.1:8000`.

For a single-server preview, build the frontend with `npm run build`, then start the backend
and open <http://127.0.0.1:8000/>. FastAPI serves `frontend/dist` by default; set `STATIC_DIR`
to an absolute path to serve a build from elsewhere.

### Tests and checks

```bash
cd backend && pytest
cd frontend && npm run lint && npm run format:check && npm run typecheck && npm run test && npm run build
```

## Architecture

See [docs/architecture.md](docs/architecture.md) for the system context, components, data flow and
deployment topology, and [docs/telemetry-schema.md](docs/telemetry-schema.md) for the telemetry
contract, generated types and fixture layout.

## License

[MIT](LICENSE)
