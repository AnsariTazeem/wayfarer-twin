"""Unit tests for the deterministic differential-drive physics model."""

from __future__ import annotations

import math

import numpy as np
import pytest
from app.schemas import ErrorMetrics, Pose
from app.sim.catalogue import resolve_world
from app.sim.physics import (
    DT,
    MOTOR_TAU_NOMINAL_S,
    OBS_THETA_SIGMA_RAD,
    OBS_X_SIGMA_M,
    POSITION_LIMIT_M,
    TELEMETRY_EVERY,
    TRACK_WIDTH_M,
    TRACTION_MIN,
    WHEEL_RADIUS_M,
    WHEEL_RATE_LIMIT_RAD_S,
    PhysicsConfig,
    PhysicsModel,
    PoseState,
    SlipZone,
    compute_error_metrics,
    emitted_poses,
    integrate_pose,
    lag_alpha,
    round_half,
    rounded_pose,
    smoothstep,
    wheel_targets,
    wrap_pi,
)

START_IN_SPILL = (0.4, 2.2, 0.0)


def _wheel_slip_zone() -> SlipZone:
    patch = resolve_world("wheel-slip").features.slipPatch
    assert patch is not None
    return SlipZone(
        id=patch.id,
        x_min=patch.xMin,
        x_max=patch.xMax,
        y_min=patch.yMin,
        y_max=patch.yMax,
        traction=patch.traction,
        yaw_disturbance=patch.yawDisturbance,
    )


def _valid_pose(pose: PoseState) -> None:
    assert math.isfinite(pose.x)
    assert math.isfinite(pose.y)
    assert math.isfinite(pose.theta)
    assert abs(pose.x) <= POSITION_LIMIT_M + 1e-12
    assert abs(pose.y) <= POSITION_LIMIT_M + 1e-12
    assert abs(pose.theta) <= math.pi + 1e-12
    assert type(pose.x) is float
    assert type(pose.y) is float
    assert type(pose.theta) is float


def test_wheel_targets_from_twist() -> None:
    left, right = wheel_targets(0.55, 0.0)
    assert left == pytest.approx(0.55 / WHEEL_RADIUS_M)
    assert right == pytest.approx(0.55 / WHEEL_RADIUS_M)
    assert left == pytest.approx(6.4706, abs=1e-4)

    left, right = wheel_targets(0.0, 1.0)
    assert left == pytest.approx(-1.0 * TRACK_WIDTH_M / 2.0 / WHEEL_RADIUS_M)
    assert right == pytest.approx(1.0 * TRACK_WIDTH_M / 2.0 / WHEEL_RADIUS_M)
    assert left == pytest.approx(-2.1176, abs=1e-4)
    assert right == pytest.approx(2.1176, abs=1e-4)

    left, right = wheel_targets(10.0, 10.0)
    assert left == WHEEL_RATE_LIMIT_RAD_S
    assert right == WHEEL_RATE_LIMIT_RAD_S
    left, right = wheel_targets(-10.0, 10.0)
    assert left == -WHEEL_RATE_LIMIT_RAD_S
    assert right == -WHEEL_RATE_LIMIT_RAD_S


def test_motor_lag_exponential() -> None:
    alpha = lag_alpha(MOTOR_TAU_NOMINAL_S)
    assert alpha == pytest.approx(1.0 - math.exp(-DT / MOTOR_TAU_NOMINAL_S))
    assert alpha == pytest.approx(0.10516, abs=1e-5)
    assert lag_alpha(0.0) == 1.0
    assert lag_alpha(-0.01) == 1.0

    model = PhysicsModel(PhysicsConfig(), start_pose=(0.0, 0.0, 0.0))
    rng = np.random.default_rng(1)
    target = 0.85 / WHEEL_RADIUS_M  # 10.0 rad/s
    previous = 0.0
    for _ in range(9):  # 9 * 0.01 s = one 0.09 s time constant
        model.step(0.85, 0.0, rng)
        speed = model.state.wheel_left_rad_s
        assert speed > previous
        assert speed <= target
        previous = speed
    assert previous / target == pytest.approx(1.0 - math.exp(-1.0), rel=0.01)
    assert previous / target == pytest.approx(0.632, abs=0.006)
    assert model.state.wheel_right_rad_s == pytest.approx(previous)

    for _ in range(300):
        model.step(0.85, 0.0, rng)
        assert model.state.wheel_left_rad_s <= target + 1e-12
        assert model.state.wheel_left_rad_s >= previous
        previous = model.state.wheel_left_rad_s
    assert previous == pytest.approx(target, rel=1e-6)

    with pytest.raises(ValueError):
        PhysicsConfig(motor_tau_s=0.0)
    with pytest.raises(ValueError):
        PhysicsConfig(motor_tau_s=-0.05)


def test_straight_line_pose_integration() -> None:
    model = PhysicsModel(PhysicsConfig(), start_pose=(0.0, 0.0, 0.0))
    rng = np.random.default_rng(2)
    for _ in range(500):  # let the motor lag settle before measuring
        model.step(0.5, 0.0, rng)
    model.state.true_pose = PoseState(0.0, 0.0, 0.0)
    for _ in range(100):  # one second at 0.5 m/s
        model.step(0.5, 0.0, rng)

    pose = model.state.true_pose
    assert pose.x == pytest.approx(0.5, abs=1e-6)
    assert pose.y == pytest.approx(0.0, abs=1e-12)
    assert pose.theta == pytest.approx(0.0, abs=1e-12)
    assert model.state.accel_true == pytest.approx(0.0, abs=1e-9)


def test_arc_integration_matches_closed_form() -> None:
    pose = PoseState(0.0, 0.0, 0.0)
    integrate_pose(pose, 0.5, 1.0)
    assert pose.x == pytest.approx(0.5 * math.cos(0.005) * DT, abs=1e-12)
    assert pose.y == pytest.approx(0.5 * math.sin(0.005) * DT, abs=1e-12)
    assert pose.theta == pytest.approx(0.01, abs=1e-12)

    v, omega, radius = 0.5, 1.0, 0.5
    circle = PoseState(0.0, 0.0, 0.0)
    steps = 628
    for _ in range(steps):
        integrate_pose(circle, v, omega)
    t = steps * DT
    expected_x = radius * math.sin(omega * t)
    expected_y = radius * (1.0 - math.cos(omega * t))
    assert circle.x == pytest.approx(expected_x, abs=1e-3)
    assert circle.y == pytest.approx(expected_y, abs=1e-3)
    assert circle.theta == pytest.approx(wrap_pi(omega * t), abs=1e-12)

    centre_distance = math.hypot(circle.x, circle.y - radius)
    assert centre_distance == pytest.approx(radius, abs=1e-3)


def test_slip_zone_matches_wheel_slip_world() -> None:
    patch = resolve_world("wheel-slip").features.slipPatch
    assert patch is not None
    assert (patch.xMin, patch.xMax, patch.yMin, patch.yMax) == (0.0, 2.5, 1.45, 2.95)
    assert patch.traction == 0.55
    assert patch.yawDisturbance == 0.9
    zone = _wheel_slip_zone()
    assert (zone.x_min, zone.x_max, zone.y_min, zone.y_max) == (0.0, 2.5, 1.45, 2.95)
    assert zone.traction == 0.55
    assert zone.yaw_disturbance == 0.9

    model = PhysicsModel(
        PhysicsConfig(slip_zone=zone, traction_right_factor=1.0),
        start_pose=START_IN_SPILL,
    )
    rng = np.random.default_rng(3)
    left_samples: list[float] = []
    right_samples: list[float] = []
    for _ in range(100):
        model.step(0.5, 0.0, rng)
        assert model.state.in_slip_zone is True
        left_samples.append(model.state.traction_left)
        right_samples.append(model.state.traction_right)
    mean_left = float(np.mean(left_samples))
    mean_right = float(np.mean(right_samples))
    assert mean_left == pytest.approx(0.55, abs=0.025)
    assert mean_right == pytest.approx(0.55, abs=0.025)
    assert min(left_samples + right_samples) >= TRACTION_MIN
    assert max(left_samples + right_samples) <= 1.0
    assert len(set(left_samples)) > 1  # per-wheel traction noise is active


def test_traction_asymmetry_yaws_rover() -> None:
    # Same slip rectangle/traction as the wheel-slip world, with disturbance off
    # so the 8 % right-wheel traction loss is the only source of yaw.
    zone = SlipZone("north-spill", 0.0, 2.5, 1.45, 2.95, 0.55, 0.0)
    asymmetric = PhysicsModel(
        PhysicsConfig(slip_zone=zone, traction_right_factor=0.92, yaw_disturbance=0.0),
        start_pose=(1.25, 2.2, 0.0),
    )
    rng = np.random.default_rng(123)
    for _ in range(150):
        asymmetric.step(0.6, 0.0, rng)
    assert asymmetric.state.true_pose.theta < -0.05

    symmetric = PhysicsModel(
        PhysicsConfig(slip_zone=zone, traction_right_factor=1.0, yaw_disturbance=0.0),
        start_pose=(1.25, 2.2, 0.0),
    )
    symmetric_left: list[float] = []
    symmetric_right: list[float] = []
    for _ in range(150):
        symmetric.step(0.6, 0.0, rng)
        symmetric_left.append(symmetric.state.traction_left)
        symmetric_right.append(symmetric.state.traction_right)
    assert float(np.mean(symmetric_left)) == pytest.approx(
        float(np.mean(symmetric_right)), abs=0.03
    )
    assert abs(symmetric.state.true_pose.theta) < 0.05

    outside = PhysicsModel(
        PhysicsConfig(slip_zone=zone, traction_right_factor=0.92, yaw_disturbance=0.0),
        start_pose=(4.0, 0.0, 0.0),
    )
    for _ in range(150):
        outside.step(0.6, 0.0, rng)
    assert outside.state.in_slip_zone is False
    assert outside.state.traction_left == 1.0
    assert outside.state.traction_right == 1.0
    assert outside.state.true_pose.theta == 0.0
    assert outside.state.true_pose.y == 0.0


def test_partial_wheel_membership_only_slips_inside_contact() -> None:
    zone = _wheel_slip_zone()
    # Left contact y = 1.55 + 0.18 = 1.73 (inside); right contact y = 1.37 (outside).
    model = PhysicsModel(
        PhysicsConfig(slip_zone=zone, traction_right_factor=0.92, yaw_disturbance=0.0),
        start_pose=(1.25, 1.55, 0.0),
    )
    model.step(0.5, 0.0, np.random.default_rng(4))
    assert model.state.in_slip_zone is True
    assert TRACTION_MIN <= model.state.traction_left < 1.0
    assert model.state.traction_right == 1.0
    assert model.state.omega_true > 0.0


def test_slip_reduces_displacement_and_grows_divergence() -> None:
    nominal = PhysicsModel(PhysicsConfig(), start_pose=START_IN_SPILL)
    slipped = PhysicsModel(
        PhysicsConfig(
            slip_zone=SlipZone("north-spill", 0.0, 2.5, 1.45, 2.95, 0.55, 0.0),
            traction_right_factor=1.0,
        ),
        start_pose=START_IN_SPILL,
    )
    nominal_rng = np.random.default_rng(5)
    slipped_rng = np.random.default_rng(6)
    errors: dict[int, ErrorMetrics] = {}
    for tick in range(1, 201):
        nominal.step(0.5, 0.0, nominal_rng)
        slipped.step(0.5, 0.0, slipped_rng)
        if tick in (100, 200):
            emitted = emitted_poses(slipped.state)
            errors[tick] = compute_error_metrics(*emitted)

    nominal_disp = nominal.state.true_pose.x - START_IN_SPILL[0]
    slipped_disp = slipped.state.true_pose.x - START_IN_SPILL[0]
    assert nominal_disp == pytest.approx(0.955, abs=0.01)
    assert 0.45 * nominal_disp < slipped_disp < 0.65 * nominal_disp
    assert slipped_disp < 0.7 * nominal_disp

    assert errors[200].positionM > errors[100].positionM + 0.15
    assert errors[200].positionM > 0.25
    assert errors[200].odomDriftM > 0.25

    _, expected, odom = emitted_poses(slipped.state)
    expected_disp = expected.x - START_IN_SPILL[0]
    odom_disp = math.hypot(odom.x - START_IN_SPILL[0], odom.y - START_IN_SPILL[1])
    observed_disp = math.hypot(
        slipped.state.observed_pose.x - START_IN_SPILL[0],
        slipped.state.observed_pose.y - START_IN_SPILL[1],
    )
    assert expected_disp == pytest.approx(nominal_disp, abs=0.02)
    assert observed_disp == pytest.approx(slipped_disp, abs=0.03)
    assert odom_disp > observed_disp + 0.2


def test_yaw_disturbance_suppressed_when_stationary() -> None:
    zone = _wheel_slip_zone()
    model = PhysicsModel(
        PhysicsConfig(slip_zone=zone, traction_right_factor=1.0),
        start_pose=START_IN_SPILL,
    )
    rng = np.random.default_rng(7)
    for _ in range(100):
        model.step(0.0, 0.0, rng)
    assert model.state.yaw_dist != 0.0
    assert abs(model.state.yaw_dist) < 1.0
    assert model.state.v_true == 0.0
    assert model.state.omega_true == 0.0
    assert model.state.true_pose.theta == 0.0
    assert model.state.true_pose.x == START_IN_SPILL[0]
    assert model.state.true_pose.y == START_IN_SPILL[1]
    assert smoothstep(0.05, 0.25, 0.0) == 0.0
    assert smoothstep(0.05, 0.25, 0.25) == 1.0


def _heading_spread(physics_config: PhysicsConfig, seeds: range) -> float:
    headings: list[float] = []
    for seed in seeds:
        model = PhysicsModel(physics_config, start_pose=START_IN_SPILL)
        rng = np.random.default_rng(seed)
        for _ in range(120):
            model.step(0.5, 0.0, rng)
        headings.append(model.state.true_pose.theta)
    return float(np.var(headings))


def test_yaw_disturbance_grows_heading_spread() -> None:
    seeds = range(24)
    zone_calm = SlipZone("north-spill", 0.0, 2.5, 1.45, 2.95, 0.55, 0.0)
    zone_disturbed = SlipZone("north-spill", 0.0, 2.5, 1.45, 2.95, 0.55, 0.9)
    calm = PhysicsConfig(slip_zone=zone_calm, traction_right_factor=1.0)
    disturbed = PhysicsConfig(slip_zone=zone_disturbed, traction_right_factor=1.0)
    assert _heading_spread(disturbed, seeds) > 2.0 * _heading_spread(calm, seeds)

    outside_calm = PhysicsConfig(yaw_disturbance=0.0, traction_right_factor=1.0)
    outside_disturbed = PhysicsConfig(yaw_disturbance=0.55, traction_right_factor=1.0)
    assert _heading_spread(outside_disturbed, seeds) > 2.0 * _heading_spread(outside_calm, seeds)


def _seeded_trace(seed: int, ticks: int = 120) -> list[tuple[float, ...]]:
    model = PhysicsModel(
        PhysicsConfig(slip_zone=_wheel_slip_zone(), traction_right_factor=1.0),
        start_pose=START_IN_SPILL,
    )
    rng = np.random.default_rng(seed)
    trace: list[tuple[float, ...]] = []
    for _ in range(ticks):
        model.step(0.5, 0.1, rng)
        state = model.state
        trace.append(
            (
                state.observed_pose.x,
                state.observed_pose.y,
                state.observed_pose.theta,
                state.odom_pose.x,
                state.odom_pose.y,
                state.odom_pose.theta,
            )
        )
    return trace


def test_observed_and_odom_noise_seeded_reproducible() -> None:
    trace_a = _seeded_trace(42)
    trace_b = _seeded_trace(42)
    trace_c = _seeded_trace(43)
    assert trace_a == trace_b
    assert trace_a != trace_c

    # Observed pose is refreshed every 5 ticks and held in between.
    for tick in range(1, TELEMETRY_EVERY):
        assert trace_a[tick][:3] == trace_a[0][:3]
    assert trace_a[TELEMETRY_EVERY][:3] != trace_a[0][:3]

    last = trace_a[-1]
    drift = math.hypot(last[3] - last[0], last[4] - last[1])
    assert drift > 0.15


def test_observed_pose_noise_statistics() -> None:
    model = PhysicsModel(PhysicsConfig(), start_pose=(0.0, 0.0, 0.0))
    rng = np.random.default_rng(99)
    dx: list[float] = []
    dy: list[float] = []
    dtheta: list[float] = []
    for _ in range(2000):
        model.step(0.0, 0.0, rng)
        observed = model.state.observed_pose
        dx.append(observed.x)
        dy.append(observed.y)
        dtheta.append(observed.theta)
    assert len(dx) == 2000  # held values sampled every tick
    samples_x = dx[::TELEMETRY_EVERY]
    samples_y = dy[::TELEMETRY_EVERY]
    samples_t = dtheta[::TELEMETRY_EVERY]
    assert len(samples_x) == 400
    assert abs(float(np.mean(samples_x))) < 0.0016
    assert abs(float(np.mean(samples_y))) < 0.0016
    assert abs(float(np.mean(samples_t))) < 0.0008
    assert float(np.std(samples_x, ddof=1)) == pytest.approx(OBS_X_SIGMA_M, rel=0.19)
    assert float(np.std(samples_y, ddof=1)) == pytest.approx(OBS_X_SIGMA_M, rel=0.19)
    assert float(np.std(samples_t, ddof=1)) == pytest.approx(OBS_THETA_SIGMA_RAD, rel=0.19)
    assert abs(model.state.odom_pose.x) < 0.01
    assert abs(model.state.odom_pose.y) < 0.01


def test_error_metrics_formula() -> None:
    observed = PoseState(1.23456, -2.34567, 3.14159)
    expected = PoseState(1.25456, -2.32567, -3.10073)
    odom = PoseState(1.30456, -2.34567, 0.5)

    obs_rounded = rounded_pose(observed)
    exp_rounded = rounded_pose(expected)
    odom_rounded = rounded_pose(odom)
    assert obs_rounded == PoseState(1.2346, -2.3457, 3.1416)
    assert exp_rounded == PoseState(1.2546, -2.3257, -3.1007)
    assert odom_rounded == PoseState(1.3046, -2.3457, 0.5)

    metrics = compute_error_metrics(obs_rounded, exp_rounded, odom_rounded)
    assert metrics.positionM == pytest.approx(0.0283, abs=1e-12)
    assert metrics.headingRad == pytest.approx(0.0409, abs=1e-12)
    assert metrics.odomDriftM == pytest.approx(0.07, abs=1e-12)
    assert isinstance(metrics, ErrorMetrics)

    # Heading difference across the +/- pi seam wraps to a tiny error and rounds to 0.
    wrapped_metrics = compute_error_metrics(
        PoseState(1.0, 1.0, 3.1416), PoseState(1.0, 1.0, -3.1416), PoseState(1.0, 1.0, 0.0)
    )
    assert wrapped_metrics.positionM == 0.0
    assert wrapped_metrics.headingRad == 0.0
    assert wrapped_metrics.odomDriftM == 0.0
    before = (observed.x, observed.y, observed.theta)
    rounded_pose(observed)
    assert (observed.x, observed.y, observed.theta) == before


def test_round_half_and_wrap_pi() -> None:
    assert round_half(1.23444, 4) == pytest.approx(1.2344)
    assert round_half(1.23446, 4) == pytest.approx(1.2345)
    assert round_half(-1.23444, 4) == pytest.approx(-1.2344)
    assert round_half(-1.23446, 4) == pytest.approx(-1.2345)
    assert round_half(2.5, 0) == 3.0
    assert round_half(-2.5, 0) == -3.0
    assert round_half(-0.00001, 4) == 0.0
    assert math.copysign(1.0, round_half(-0.00001, 4)) == 1.0

    assert wrap_pi(math.pi) == math.pi
    assert wrap_pi(-math.pi) == math.pi
    assert wrap_pi(3.0 * math.pi) == math.pi
    assert wrap_pi(-3.0 * math.pi) == math.pi
    assert wrap_pi(0.25) == pytest.approx(0.25)
    assert wrap_pi(2.0 * math.pi + 0.25) == pytest.approx(0.25)
    assert wrap_pi(-2.0 * math.pi - 0.25) == pytest.approx(-0.25)
    assert wrap_pi(3.0 * math.pi - 0.1) == pytest.approx(math.pi - 0.1)
    assert -math.pi < wrap_pi(3.0 * math.pi - 0.1) <= math.pi


def test_no_nan_or_out_of_range() -> None:
    zone = _wheel_slip_zone()
    model = PhysicsModel(
        PhysicsConfig(
            motor_tau_s=MOTOR_TAU_NOMINAL_S,
            yaw_disturbance=0.55,
            traction_right_factor=0.92,
            slip_zone=zone,
        ),
        start_pose=START_IN_SPILL,
    )
    command_rng = np.random.default_rng(2026)
    rng = np.random.default_rng(77)
    for tick in range(2000):
        v_cmd = float(command_rng.uniform(-1.05, 1.05))
        omega_cmd = float(command_rng.uniform(-2.4, 2.4))
        model.step(
            v_cmd,
            omega_cmd,
            rng,
            expected_v_cmd=v_cmd * 0.9,
            expected_omega_cmd=omega_cmd * 0.9,
        )
        state = model.state
        for pose in (state.true_pose, state.expected_pose, state.observed_pose, state.odom_pose):
            _valid_pose(pose)
        for value in (
            state.wheel_left_rad_s,
            state.wheel_right_rad_s,
            state.expected_left_rad_s,
            state.expected_right_rad_s,
            state.encoder_left_rad_s,
            state.encoder_right_rad_s,
            state.traction_left,
            state.traction_right,
            state.yaw_dist,
            state.v_true,
            state.omega_true,
            state.accel_true,
        ):
            assert math.isfinite(value)
            assert type(value) is float
        assert abs(state.wheel_left_rad_s) <= WHEEL_RATE_LIMIT_RAD_S + 1e-9
        assert abs(state.wheel_right_rad_s) <= WHEEL_RATE_LIMIT_RAD_S + 1e-9
        assert 0.0 <= state.traction_left <= 1.0
        assert 0.0 <= state.traction_right <= 1.0
        assert state.traction_left >= TRACTION_MIN
        assert state.traction_right >= TRACTION_MIN

        if tick % 5 == 0:
            emitted = emitted_poses(state)
            for pose in emitted:
                Pose(x=pose.x, y=pose.y, theta=pose.theta)
                assert type(pose.x) is float
                assert type(pose.y) is float
                assert type(pose.theta) is float
            metrics = compute_error_metrics(*emitted)
            validated = ErrorMetrics.model_validate(metrics.model_dump())
            assert validated == metrics
            assert metrics.positionM >= 0.0
            assert metrics.headingRad >= 0.0
            assert metrics.headingRad <= 3.1416
            assert metrics.odomDriftM >= 0.0


def test_position_safety_cap() -> None:
    pose = PoseState(19.9, -19.9, 0.0)
    for _ in range(100):
        integrate_pose(pose, 1.5, 0.0)
    assert pose.x == POSITION_LIMIT_M
    assert pose.y == -19.9
    pose.theta = -math.pi / 2.0
    for _ in range(100):
        integrate_pose(pose, 1.5, 0.0)
    assert pose.y == -POSITION_LIMIT_M
    _valid_pose(pose)

    turning = PoseState(19.99, 19.99, 0.0)
    integrate_pose(turning, 1.5, 3.0)
    _valid_pose(turning)
