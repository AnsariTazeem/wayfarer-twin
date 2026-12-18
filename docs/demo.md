# Demo walkthrough

**Target: three minutes.** For each scenario, answer one question: what changed, when did it
change, and which reading explains it? Prepare the recordings first; the walkthrough should not
depend on waiting for a mission to finish.

## Prepare a separate local arena

Build the frontend and install the backend requirements using the [local quickstart](local-setup.md#run-locally).
Run the following commands from the repository root instead of reusing your usual server or database.

**macOS/Linux**

```sh
DEMO_DIR="$(mktemp -d)"
export DATABASE_PATH="$DEMO_DIR/wayfarer.db"
.venv/bin/python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8194 --no-access-log
```

**Windows PowerShell**

```powershell
$demoDir = Join-Path ([IO.Path]::GetTempPath()) ("wayfarer-demo-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $demoDir | Out-Null
$env:DATABASE_PATH = Join-Path $demoDir "wayfarer.db"
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8194 --no-access-log
```

In a second terminal from the repository root, run
`.venv/bin/python backend/scripts/record_demo.py` on macOS/Linux or
`.\.venv\Scripts\python.exe backend/scripts/record_demo.py` on Windows.
The script writes only to an idle, empty server on loopback port 8194. It prepares all six
[default-seed recordings](scenarios.md) at 4x wall-clock speed, saves Nominal Patrol last, and
prints each run ID after it appears in the archive. If port 8194 is in use, choose a free port
for both commands with `--port`.

Open <http://127.0.0.1:8194/> in a WebGL-capable desktop browser. Before recording, close any
unrelated windows. Set the **page viewport** to 1440 × 900 for screenshots.

## Walkthrough

| Time | What to show | What to say |
| --- | --- | --- |
| 0:00-0:20 | Rover Arena: camera, paths, compass and time | "Wayfarer Twin puts the rover's motion, instruments and events on the same simulation timeline." |
| 0:20-0:45 | In **Rover Arena**, pick **Nominal Patrol**, set **Next run speed** to 1x and start. Compare the two lines in **Velocity**. | "The observed and reference paths stay close without an injected fault. The velocity chart shows the difference between commanded and measured motion." |
| 0:45-1:12 | Open **Run Archive → Wet Floor - Wheel Slip → Open replay**. Pick the slip event from **Event list**; show the reference ghost, diverging paths and **Tracking Error**. | "The wheels are turning, but the rover isn't moving as far as wheel odometry would suggest. Notice the separate reference and observed paths." |
| 1:12-1:38 | In **Blocked Route - Obstacle Stop**, compare the detection and path-clear events. | "The rover stops when the route is blocked. Its velocity falls, then it resumes when clearance returns." |
| 1:38-2:02 | In **Sensor Degradation**, seek to a LiDAR drop and the gyro-bias warning. | "A dropped scan is missing, not zero. Gyro bias is a separate fault; inspect it next to heading error." |
| 2:02-2:28 | In **Low Battery & Thermal Stress**, seek to the return-to-dock event and inspect **Power & Thermal**. | "Low charge triggers the return. Higher temperature also causes motor derating. The events let us distinguish the two." |
| 2:28-3:00 | Pause, scrub, then use a marker or **Locate**. Return to **Run Archive** and choose **Export JSON**. | "The 3D view and charts share the replay time. Locate highlights the rover position from the recording. The export carries the world, events and ordered frames." |

If a live Nominal Patrol is still running while you inspect older recordings, it continues in the
background. **Back to arena** returns to the live view.

## Verify before recording

- **Latest vs older:** with the simulator idle, choose the arena's **Replay** and check the
  displayed run ID against the first row in Run Archive. Open a different recording explicitly
  through **Run Archive → Open replay**. Returning to the arena and choosing **Replay** must use
  the latest saved ID, not the last historical run you viewed.
- **Restart a live attempt:** start Nominal Patrol at 1x and wait for the Arena time to advance.
  While it is still running, choose **Replay**. It starts the same seeded scenario from the
  beginning at the current live speed. The replacement has a new run ID. The prior attempt is
  kept in **Run Archive** as aborted, with a restart event. Stop or finish the replacement
  before verifying idle **Replay** again.
- **Restart the service:** wait for the active mission to finish or stop it, then stop the local
  demo process with Ctrl+C. From the same terminal and with the same demo `DATABASE_PATH`,
  start the same command again. Reload the page and verify the recorded IDs and an exported
  frame sequence are still present. The backend starts idle; archived data is not a running
  simulation to resume.

For a replay screenshot, pause on a meaningful frame and include the arena, path legend and
charts. See the [1440 × 900 Wheel Slip capture](media/wayfarer-replay-light.png). For an archive screenshot, open a saved run and include its events and export action.
Capture only locally generated simulation data. The [API reference](api.md#export-bundle) describes
the export contents.
