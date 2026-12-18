# Wayfarer Twin

Wayfarer Twin is a browser-based 3D simulator for **Wayfarer Mk II**, a rover that steers by
changing the speed of its two drive wheels. It follows waypoints around an arena and aims to
return to its dock. The simulator shows how that mission changes when traction, obstacles,
sensors, battery charge, or driving speed change. No physical rover is required.

[Open the live simulator](https://wayfarer-twin.vercel.app/)

![Dark-mode Wheel Slip replay with the rover's paths, instrument panel, and synchronized telemetry charts](docs/media/wayfarer-replay-dark.png)

_Wet Floor — Wheel Slip, paused 29.60 seconds into the recorded mission._

## Six missions

| Scenario                          | What changes                                                                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Nominal Patrol**                | Normal grip and healthy sensors provide a baseline for waypoint tracking.                          |
| **Wet Floor — Wheel Slip**        | A low-grip patch makes the wheels spin without moving the rover as far as their rotation suggests. |
| **Blocked Route — Obstacle Stop** | A crate briefly blocks the path. The rover stops and resumes once the route clears.                |
| **Sensor Degradation**            | LiDAR intermittently drops scans, the gyro drifts, and wheel readings become noisier.              |
| **Low Battery & Thermal Stress**  | Low charge prompts a return to the dock, and heat can reduce motor output.                         |
| **Aggressive Courier**            | Higher speed and faster turns make it harder for the rover to stay on track.                       |

Each scenario uses a seed, a number that makes its variations repeatable. Changing the
simulation speed changes how fast time passes on screen, not how the rover behaves in simulation
time.

## What the dashboard shows

- **Observed:** the rover's estimated position. It isn't ground truth.
- **Ideal reference:** a second simulated rover running the same mission under ideal conditions.
  Its difference from the observed path is tracking error.
- **Wheel odometry:** position estimated from wheel rotation alone. It can drift away from the
  observed path when the wheels slip.

The instrument panel shows heading, waypoint bearing, drive commands, battery readings and
distances from LiDAR laser scans. The charts put tracking error, speed, charge and temperature
on the same timeline. A missing LiDAR scan is marked unavailable, not interpreted as a clear
path.

## Live runs and replay

**Scenario** and **Next run speed** set up a mission; **Start run** begins it. When the
simulator is idle, **Replay** opens the newest recording. During an active mission, that button
restarts the scenario with the same seed and current speed and archives the interrupted attempt.

**Run Archive** keeps completed and interrupted runs. Saved replay can pause, step through
frames or jump to a recorded event, with the scene and charts showing the same moment. JSON
export includes the run, its readings, and its events.

## How it works

Python runs the simulation in fixed steps. FastAPI handles commands and streams live updates
over WebSocket. SQLite stores the recording so replay uses saved frames rather than rerunning
the physics. React renders the dashboard, and Three.js draws the arena.

![Hosted architecture: Vercel serves the dashboard, AWS EC2 runs the simulator, and each visitor has a temporary SQLite archive](docs/media/wayfarer-hosted-architecture.svg)

Hosted workspaces are separate and temporary. Export JSON before leaving to keep a recording.

## Local use

A clean checkout with Python 3.12 and Docker Compose runs on `http://127.0.0.1:8000/`.
Recordings stay in a Docker volume.

```sh
python deploy/build_image.py --check
python deploy/build_image.py
docker compose up -d --wait
```

MIT license.
