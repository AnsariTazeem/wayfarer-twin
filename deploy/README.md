# Run Wayfarer Twin in a container

The image builds the browser app and serves it with FastAPI. It uses one process and keeps the SQLite archive in a named volume.

## Build from a committed snapshot

From the repository root, run:

~~~sh
python deploy/build_image.py --check
python deploy/build_image.py
docker compose up -d --wait
~~~

Commit or set aside tracked changes before building. The build helper validates an archive of committed product files and sends only that archive to Docker. Do not run a build against the working directory. The helper tags the image `wayfarer-twin:local` by default; use `WAYFARER_IMAGE` if you want both the helper and Compose to use a different tag. Compose uses the local image without pulling or rebuilding it.

Open http://127.0.0.1:8000. Set `WAYFARER_PORT` for another host port. The published app port is loopback-only. Browser origins are same-origin by default; set `ALLOWED_ORIGINS` only if another trusted site needs browser access. CORS is not authentication or network access control.

The app runs as UID/GID 10001. Compose's named volume works with the image by default; a bind mount must be writable by that user. Keep the volume across restarts to retain saved runs. When running outside Compose, allow at least 30 seconds to stop the container, so active runs can finish abort processing and persist before exit.

## Verify a local container

Use a dedicated Compose project and port for the live exercise so it cannot interrupt an in-progress run. The smoke script uses Python 3.12 and the backend dependencies. Run the commands from the repository root after building the image:

~~~sh
export WAYFARER_PORT=8020
docker compose -p wayfarer-smoke up -d --wait
python deploy/smoke.py --port 8020
python deploy/smoke.py --port 8020 --exercise-live
~~~

In PowerShell, set `$env:WAYFARER_PORT = '8020'` before the Compose command. The passive check only reads health, the dashboard, the scenario catalogue and the WebSocket hello. The explicit live exercise creates a completed run and an aborted run. Use the printed completed run ID to verify archive and export after a restart:

~~~sh
docker compose -p wayfarer-smoke restart app
docker compose -p wayfarer-smoke up -d --wait
python deploy/smoke.py --port 8020 --verify-archive RUN_ID
~~~

Use the same port setting for each Compose command and wait for the service to be healthy before reading the archive.

## Hosted staging is separate

This stack is loopback-only. It does not provide a hosted URL or verify HTTPS/WSS on a hosting provider. Before sharing a hosted deployment, require authentication for the dashboard, run API and WebSocket; give the single application instance its own persistent database. Do not expose the unauthenticated simulator, archive or metrics publicly. Verify the actual HTTPS/WSS endpoint and archive retention after a restart before calling staging ready.

## Optional local monitoring

~~~sh
docker compose -f docker-compose.yml -f docker-compose.observability.yml \
  --profile observability up -d --wait
~~~

Open the Wayfarer Twin Runtime dashboard at `http://127.0.0.1:8300/d/wayfarer-runtime`. It shows engine lag, SQLite flush latency, connected WebSocket clients, frame rate, and run outcomes. Prometheus polls `app:8000/metrics` over the container network and does not publish a host port. Grafana's viewer-only access is for this loopback installation; do not route it through public ingress or share its port. Set `METRICS_ENABLED=false` to disable the app endpoint; Prometheus will then report that target down. The app starts normally without either monitor.

The container smoke workflow uses an isolated runner and a disposable archive. It checks the final image size, local HTTP and WebSocket traffic, restart persistence and export, and the provisioned metrics dashboard. No image is published.
