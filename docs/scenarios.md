# Scenario guide

Start with **Nominal Patrol**, then compare it with **Wheel Slip** or **Blocked Route**. Use each
scenario’s default seed if you want to compare with the [regression expectations](../backend/tests/sim/test_scenario_runs.py).
Simulation seconds are not wall-clock seconds; changing the run rate does not change the seeded
simulation.

## Read an investigation

- **Observed** is the rover’s localized-estimate path in the simulation. It is not ground truth.
- **Ideal reference** is an ideal-condition twin under the same mission. The gap between the
  observed and reference paths is tracking error.
- **Wheel odometry** integrates wheel rotation. During a slip, rotation can imply more travel
  than the rover actually makes. The gap between odometry and observed is a separate drift metric.
- **Events** explain when something changed. In **Run Archive**, select the mission and choose
  **Open replay**. Choose a timeline marker or an item in **Event list** to compare paths,
  readings and charts at the same point in simulation time.

A missing LiDAR scan is an unavailable observation, not a zero-distance obstacle. The drop counter
counts scans; because telemetry is twice as frequent as LiDAR, one dropped scan may appear in
multiple frames. See [telemetry schema](telemetry-schema.md#lidar).

## Default-seed reference

The numbers below are **automated regression bounds in the simulator**, not live performance
claims or guarantees for other seeds. The run archive gives the results for the run you selected.

| Scenario and default seed | Conditions and events | Reference indicators |
| --- | --- | --- |
| **Nominal Patrol** (`nominal-patrol`, 1) | Dry floor and a baseline route. `RUN_STARTED`, `WAYPOINT_REACHED` and `RUN_COMPLETED`; no warnings. | Duration 52–60 s; position error peaks at no more than 0.10 m; no dropped scans. |
| **Wet Floor - Wheel Slip** (`wheel-slip`, 2) | Low traction in a patch. Look for `WHEEL_SLIP` and `TRACTION_RESTORED`. | Position error peaks at 0.50 m or more; odometry drift at 1.00 m or more. |
| **Blocked Route - Obstacle Stop** (`blocked-route`, 3) | A temporary crate blocks a route segment. Look for `OBSTACLE_APPEARED` → `OBSTACLE_DETECTED` → `PATH_CLEAR`. | Crate appears at 8.5 s; guard remains engaged for at least 10 s between detection and clear. |
| **Sensor Degradation** (`sensor-fault`, 4) | Intermittent LiDAR, a drifting gyro and noisy encoders. Look for `LIDAR_DROPPED` and `IMU_BIAS_HIGH`. | 124 drops for this seed, not 124 warning events; peak IMU bias at least 0.05 rad/s. |
| **Low Battery & Thermal Stress** (`battery-thermal`, 5) | Starts with less charge and weak cooling under load. Look for `TEMP_WARN`, `LOW_BATTERY`, `RETURNING_TO_DOCK` and `MOTOR_DERATE`. | Minimum charge reaches 14% or less; peak temperature reaches at least 60 °C. |
| **Aggressive Courier** (`aggressive-courier`, 7) | Higher requested speed and faster turning show the effect of lag and yaw disturbance. This seed ends without warning events. | Duration 30–38 s; at least 0.90 m/s commanded speed; peak position error 0.10–0.30 m. |

All six default runs are expected to reach the final dock. Stopping a live run intentionally
produces an aborted run, not a completed one. Its history is still available for inspection.
