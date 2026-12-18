# Local setup

Use this guide to run and test Wayfarer Twin from source. For a built image, see the
[container guide](../deploy/README.md).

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
[health, logs and metrics](operations.md#health-logs-and-metrics).

For a single-server local preview, run `npm run build` from `frontend/`, then start the backend
and open <http://127.0.0.1:8000/>. The build must exist when the backend starts. If a port is
already in use, leave that instance alone and use the [separate demo server](demo.md#prepare-a-separate-local-arena).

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

The [schema regeneration steps](telemetry-schema.md#telemetry-contract-v10) also run in CI.
Use the [browser QA guide](../e2e/README.md) for the end-to-end arena and archive checks.
