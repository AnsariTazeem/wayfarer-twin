"""Deterministic differential-drive physics for the "Wayfarer Mk II" rover.

Fixed-step (100 Hz) model for the 14 x 9 m arena: exact-discretisation motor
lag, per-wheel traction in a slip zone, AR(1) yaw-rate disturbance, separate
true/observed/expected/odometry poses and per-frame error metrics. The true
pose stays internal; only the observed/expected/odometry poses are emitted.

RNG draw order: callers pass one seeded ``numpy.random.default_rng`` instance.
The draws for each :meth:`PhysicsModel.step` call are fixed:

1. Traction fluctuation: one standard normal for the left wheel, then one for
   the right wheel, only for wheels whose contact point is inside the slip
   zone (zero draws outside the zone).
2. AR(1) yaw disturbance: one standard normal every tick, even when the
   scenario's yaw disturbance is zero, so the stream position is fixed.
3. On telemetry ticks (``tick_index % 5 == 0``): observed-pose noise x, y,
   theta, then encoder noise left, right.

Sensor models extend this sequence: on telemetry ticks the engine passes a
``telemetry_pre_draw`` hook that is invoked immediately before the
observed-pose draws; the battery current noise is drawn there. IMU noise
(ax, ay, yaw rate) and the 10 Hz LiDAR scan draws follow the step (after
odometry), matching the blueprint order.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass

from numpy.random import Generator

from app.schemas import ErrorMetrics

DT = 0.01
WHEEL_RADIUS_M = 0.085
TRACK_WIDTH_M = 0.36
WHEEL_RATE_LIMIT_RAD_S = 60.0

MOTOR_TAU_NOMINAL_S = 0.09
YAW_DIST_SCALE = 0.12
YAW_DIST_RHO = 0.85
TRACTION_FLUCT_SIGMA = 0.10
TRACTION_MIN = 0.20

OBS_X_SIGMA_M = 0.008
OBS_THETA_SIGMA_RAD = 0.004
TELEMETRY_EVERY = 5
ROUND_DP = 4
POSITION_LIMIT_M = 20.0


def wrap_pi(angle: float) -> float:
    """Wrap an angle into (-pi, pi] (maps -pi to +pi)."""
    wrapped = (angle + math.pi) % (2.0 * math.pi) - math.pi
    return math.pi if wrapped <= -math.pi else wrapped


def smoothstep(edge0: float, edge1: float, value: float) -> float:
    """Clamped smoothstep between two edges."""
    t = max(0.0, min(1.0, (value - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def round_half(value: float, digits: int = ROUND_DP) -> float:
    """Sign-symmetric half-up rounding (never uses banker's rounding)."""
    scale = 10.0**digits
    if value >= 0.0:
        rounded = math.floor(value * scale + 0.5) / scale
    else:
        rounded = -math.floor(-value * scale + 0.5) / scale
    return 0.0 if rounded == 0.0 else rounded


@dataclass(slots=True)
class PoseState:
    """Mutable pose used inside the simulation loop."""

    x: float = 0.0
    y: float = 0.0
    theta: float = 0.0

    def copy(self) -> PoseState:
        return PoseState(self.x, self.y, self.theta)


@dataclass(frozen=True, slots=True)
class SlipZone:
    """Low-traction rectangle with its own disturbance scale."""

    id: str
    x_min: float
    x_max: float
    y_min: float
    y_max: float
    traction: float
    yaw_disturbance: float

    def contains(self, x: float, y: float) -> bool:
        return self.x_min <= x <= self.x_max and self.y_min <= y <= self.y_max


@dataclass(frozen=True, slots=True)
class PhysicsConfig:
    """Physics-relevant inputs for one run (resolved scenario values)."""

    motor_tau_s: float = MOTOR_TAU_NOMINAL_S
    yaw_disturbance: float = 0.0
    traction_right_factor: float = 0.92
    slip_zone: SlipZone | None = None
    encoder_noise_std_rad_s: float = 0.012

    def __post_init__(self) -> None:
        if self.motor_tau_s <= 0.0:
            raise ValueError("motor_tau_s must be positive")


@dataclass(slots=True)
class RobotState:
    """All physical state for the observed rover and its reference twin."""

    true_pose: PoseState
    expected_pose: PoseState
    observed_pose: PoseState
    odom_pose: PoseState
    wheel_left_rad_s: float = 0.0
    wheel_right_rad_s: float = 0.0
    expected_left_rad_s: float = 0.0
    expected_right_rad_s: float = 0.0
    encoder_left_rad_s: float = 0.0
    encoder_right_rad_s: float = 0.0
    traction_left: float = 1.0
    traction_right: float = 1.0
    in_slip_zone: bool = False
    yaw_dist: float = 0.0
    v_true: float = 0.0
    omega_true: float = 0.0
    accel_true: float = 0.0
    v_true_prev: float = 0.0


def wheel_targets(v_cmd: float, omega_cmd: float) -> tuple[float, float]:
    """Differential-drive wheel angular targets, clamped to +/-60 rad/s."""
    differential = omega_cmd * TRACK_WIDTH_M / 2.0
    left = (v_cmd - differential) / WHEEL_RADIUS_M
    right = (v_cmd + differential) / WHEEL_RADIUS_M
    return (
        max(-WHEEL_RATE_LIMIT_RAD_S, min(WHEEL_RATE_LIMIT_RAD_S, left)),
        max(-WHEEL_RATE_LIMIT_RAD_S, min(WHEEL_RATE_LIMIT_RAD_S, right)),
    )


def lag_alpha(tau_s: float, dt: float = DT) -> float:
    """Exact first-order motor-lag blend; tau <= 0 means instant response."""
    if tau_s <= 0.0:
        return 1.0
    return 1.0 - math.exp(-dt / tau_s)


def _clamp_position(value: float) -> float:
    return max(-POSITION_LIMIT_M, min(POSITION_LIMIT_M, value))


def integrate_pose(pose: PoseState, v: float, omega: float, dt: float = DT) -> None:
    """Integrate one exact-arc step using the midpoint heading."""
    heading = pose.theta + 0.5 * omega * dt
    pose.x = _clamp_position(pose.x + v * math.cos(heading) * dt)
    pose.y = _clamp_position(pose.y + v * math.sin(heading) * dt)
    pose.theta = wrap_pi(pose.theta + omega * dt)


def rounded_pose(pose: PoseState, digits: int = ROUND_DP) -> PoseState:
    """Return a pose rounded for emission; never mutates internal state."""
    return PoseState(
        round_half(pose.x, digits),
        round_half(pose.y, digits),
        round_half(pose.theta, digits),
    )


def emitted_poses(state: RobotState) -> tuple[PoseState, PoseState, PoseState]:
    """Return the rounded (observed, expected, odometry) poses for a frame."""
    return (
        rounded_pose(state.observed_pose),
        rounded_pose(state.expected_pose),
        rounded_pose(state.odom_pose),
    )


def compute_error_metrics(
    observed: PoseState,
    expected: PoseState,
    odom: PoseState,
) -> ErrorMetrics:
    """Compute rounded frame error metrics from already-rounded emitted poses."""
    position_m = round_half(math.hypot(observed.x - expected.x, observed.y - expected.y), ROUND_DP)
    heading_rad = round_half(abs(wrap_pi(observed.theta - expected.theta)), ROUND_DP)
    odom_drift_m = round_half(math.hypot(odom.x - observed.x, odom.y - observed.y), ROUND_DP)
    return ErrorMetrics(
        positionM=position_m,
        headingRad=heading_rad,
        odomDriftM=odom_drift_m,
    )


class PhysicsModel:
    """Mutable physics state advanced one 100 Hz tick at a time."""

    def __init__(
        self,
        config: PhysicsConfig,
        start_pose: PoseState | tuple[float, float, float] = (0.0, 0.0, 0.0),
    ) -> None:
        self.config = config
        start = start_pose.copy() if isinstance(start_pose, PoseState) else PoseState(*start_pose)
        self.state = RobotState(
            true_pose=start.copy(),
            expected_pose=start.copy(),
            observed_pose=start.copy(),
            odom_pose=start.copy(),
        )
        self.tick = 0

    def step(
        self,
        v_cmd: float,
        omega_cmd: float,
        rng: Generator,
        *,
        expected_v_cmd: float | None = None,
        expected_omega_cmd: float | None = None,
        telemetry_pre_draw: Callable[[Generator], None] | None = None,
    ) -> None:
        """Advance physics one tick using the caller-held commands.

        When the reference-twin commands are omitted, the twin follows the
        actual commands under ideal conditions (full traction, no disturbance).
        ``telemetry_pre_draw``, when given, is called at the start of the
        telemetry-tick RNG block before the observed-pose draws.
        """
        cfg = self.config
        state = self.state
        tick = self.tick
        if expected_v_cmd is None:
            expected_v_cmd = v_cmd
        if expected_omega_cmd is None:
            expected_omega_cmd = omega_cmd

        # 1. Motor lag (actual and ideal-condition reference twin).
        alpha = lag_alpha(cfg.motor_tau_s)
        left_target, right_target = wheel_targets(v_cmd, omega_cmd)
        expected_left_target, expected_right_target = wheel_targets(
            expected_v_cmd, expected_omega_cmd
        )
        state.wheel_left_rad_s += (left_target - state.wheel_left_rad_s) * alpha
        state.wheel_right_rad_s += (right_target - state.wheel_right_rad_s) * alpha
        state.expected_left_rad_s += (expected_left_target - state.expected_left_rad_s) * alpha
        state.expected_right_rad_s += (expected_right_target - state.expected_right_rad_s) * alpha

        # 2. Traction sampling at the actual wheel contact points.
        traction_left = 1.0
        traction_right = 1.0
        left_in_zone = False
        right_in_zone = False
        zone = cfg.slip_zone
        if zone is not None:
            true_pose = state.true_pose
            half_track = TRACK_WIDTH_M / 2.0
            sin_theta = math.sin(true_pose.theta)
            cos_theta = math.cos(true_pose.theta)
            left_contact_x = true_pose.x - half_track * sin_theta
            left_contact_y = true_pose.y + half_track * cos_theta
            right_contact_x = true_pose.x + half_track * sin_theta
            right_contact_y = true_pose.y - half_track * cos_theta
            left_in_zone = zone.contains(left_contact_x, left_contact_y)
            right_in_zone = zone.contains(right_contact_x, right_contact_y)
            if left_in_zone:
                noise = 1.0 + TRACTION_FLUCT_SIGMA * float(rng.normal())
                traction_left = max(TRACTION_MIN, min(1.0, zone.traction * noise))
            if right_in_zone:
                noise = 1.0 + TRACTION_FLUCT_SIGMA * float(rng.normal())
                traction_right = max(
                    TRACTION_MIN,
                    min(1.0, zone.traction * noise * cfg.traction_right_factor),
                )
        state.traction_left = traction_left
        state.traction_right = traction_right
        state.in_slip_zone = left_in_zone or right_in_zone

        # 3. AR(1) yaw-rate disturbance (drawn every tick for a fixed stream).
        sigma_raw = (
            zone.yaw_disturbance if zone is not None and state.in_slip_zone else cfg.yaw_disturbance
        )
        state.yaw_dist = (
            YAW_DIST_RHO * state.yaw_dist
            + math.sqrt(1.0 - YAW_DIST_RHO**2) * float(rng.normal()) * YAW_DIST_SCALE * sigma_raw
        )
        effective_disturbance = state.yaw_dist * smoothstep(0.05, 0.25, abs(state.v_true))

        # 4. True motion and pose integration (slip scales wheel traction).
        v_left = state.wheel_left_rad_s * WHEEL_RADIUS_M * traction_left
        v_right = state.wheel_right_rad_s * WHEEL_RADIUS_M * traction_right
        v_true = 0.5 * (v_left + v_right)
        omega_true = (v_right - v_left) / TRACK_WIDTH_M + effective_disturbance
        integrate_pose(state.true_pose, v_true, omega_true)
        state.v_true = v_true
        state.omega_true = omega_true
        state.accel_true = (v_true - state.v_true_prev) / DT
        state.v_true_prev = v_true

        # 5. Reference twin: same motor lag, ideal traction, no disturbance.
        expected_v_left = state.expected_left_rad_s * WHEEL_RADIUS_M
        expected_v_right = state.expected_right_rad_s * WHEEL_RADIUS_M
        expected_v = 0.5 * (expected_v_left + expected_v_right)
        expected_omega = (expected_v_right - expected_v_left) / TRACK_WIDTH_M
        integrate_pose(state.expected_pose, expected_v, expected_omega)

        # 6. Held 20 Hz localization and encoder readings.
        if tick % TELEMETRY_EVERY == 0:
            if telemetry_pre_draw is not None:
                telemetry_pre_draw(rng)
            true_pose = state.true_pose
            state.observed_pose.x = _clamp_position(
                true_pose.x + OBS_X_SIGMA_M * float(rng.normal())
            )
            state.observed_pose.y = _clamp_position(
                true_pose.y + OBS_X_SIGMA_M * float(rng.normal())
            )
            state.observed_pose.theta = wrap_pi(
                true_pose.theta + OBS_THETA_SIGMA_RAD * float(rng.normal())
            )
            state.encoder_left_rad_s = state.wheel_left_rad_s + cfg.encoder_noise_std_rad_s * float(
                rng.normal()
            )
            state.encoder_right_rad_s = state.wheel_right_rad_s + cfg.encoder_noise_std_rad_s * (
                float(rng.normal())
            )

        # 7. Odometry dead reckoning from held encoder readings (as if ideal).
        v_odom = 0.5 * WHEEL_RADIUS_M * (state.encoder_left_rad_s + state.encoder_right_rad_s)
        omega_odom = (
            WHEEL_RADIUS_M * (state.encoder_right_rad_s - state.encoder_left_rad_s) / TRACK_WIDTH_M
        )
        integrate_pose(state.odom_pose, v_odom, omega_odom)

        self.tick = tick + 1


__all__ = [
    "DT",
    "MOTOR_TAU_NOMINAL_S",
    "OBS_THETA_SIGMA_RAD",
    "OBS_X_SIGMA_M",
    "POSITION_LIMIT_M",
    "ROUND_DP",
    "TELEMETRY_EVERY",
    "TRACTION_FLUCT_SIGMA",
    "TRACTION_MIN",
    "TRACK_WIDTH_M",
    "WHEEL_RADIUS_M",
    "WHEEL_RATE_LIMIT_RAD_S",
    "YAW_DIST_RHO",
    "YAW_DIST_SCALE",
    "PhysicsConfig",
    "PhysicsModel",
    "PoseState",
    "RobotState",
    "SlipZone",
    "compute_error_metrics",
    "emitted_poses",
    "integrate_pose",
    "lag_alpha",
    "round_half",
    "rounded_pose",
    "smoothstep",
    "wheel_targets",
    "wrap_pi",
]
