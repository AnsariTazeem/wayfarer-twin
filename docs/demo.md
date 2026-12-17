# Demo walkthrough

**Approximate duration: 3 minutes.** Show one question per scenario: *What changed, when did it
change, and what in the dashboard explains it?* Use a local instance and the [default seeds](scenarios.md).
Prepare separate saved runs so the walkthrough does not depend on waiting for every mission to end.

| Time | What to show | What to say |
| --- | --- | --- |
| 0:00–0:20 | Overview, arena, path legend and simulation clock | “Wayfarer Twin mirrors a simulated rover. Its paths, readings and events share a timeline, so we can inspect what the rover did and why.” |
| 0:20–0:45 | Start Nominal Patrol live; point out the actual and commanded velocity chart | “The paths nearly overlap and there are no fault warnings. This is the baseline we’ll compare with.” |
| 0:45–1:12 | Inspect Wheel Slip around the slip event; point to the reference ghost, trails and tracking error | “The wheels are turning, but the rover isn’t moving as far as the wheels suggest. The odometry and observed paths split, and the error rises.” |
| 1:12–1:38 | Inspect Blocked Route at detection and at `PATH_CLEAR` | “The simulated rover stops when the front is blocked. Its velocity falls, then it resumes once the route clears.” |
| 1:38–2:02 | Inspect Sensor Degradation at a drop and at the gyro warning | “A dropped scan is missing, not zero. The gyro bias is a different fault and shows up in the heading error.” |
| 2:02–2:28 | Inspect Low Battery & Thermal Stress at the return event; show charge and temperature | “Low charge triggers the return. Rising temperature also reduces motor output. The event and power chart show those changes separately.” |
| 2:28–3:00 | In Run Archive, choose **Open replay**, play briefly, pause and seek an event. Return to the archive and select **Export JSON**. | “The 3D view, readings and charts are at the same point in the saved run. The export includes the world, events and ordered frames, so we can examine it outside the dashboard.” |

Capture the arena and aligned charts at a 1440 × 900 viewport once the recordings are ready.
The [API reference](api.md#export-bundle) describes the saved-run bundle.
