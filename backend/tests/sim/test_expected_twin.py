"""Tests for the shared waypoint controller and the ideal-condition twin."""

from __future__ import annotations

import math

import numpy as np
import pytest
from app.sim.catalogue import resolve_world
from app.sim.controller import ControllerConfig, WaypointCommand, waypoint_command
from app.sim.physics import (
    DT,
    MOTOR_TAU_NOMINAL_S,
    PhysicsConfig,
    PhysicsModel,
    PoseState,
    SlipZone,
    lag_alpha,
)

TARGET = (6.0, 2.2)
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


def test_controller_pivot_vs_drive() -> None:
    config = ControllerConfig()

    straight = waypoint_command((0.0, 0.0, 0.0), (2.0, 0.0), config)
    assert isinstance(straight, WaypointCommand)
    assert straight.v == pytest.approx(0.55)
    assert straight.omega == 0.0
    assert straight.holding is False

    pivot = waypoint_command((0.0, 0.0, math.pi / 2.0), (2.0, 0.0), config)
    assert pivot.v == 0.0
    assert pivot.omega == pytest.approx(-1.7)

    shallow = waypoint_command((0.0, 0.0, 0.3), (2.0, 0.0), config)
    assert shallow.v == pytest.approx(0.55 * math.cos(0.3))
    assert shallow.omega == pytest.approx(-1.6 * 0.3)

    clamped = waypoint_command((0.0, 0.0, -1.5), (2.0, 0.0), config)
    assert clamped.v == 0.0
    assert clamped.omega == pytest.approx(1.7)


def test_controller_final_approach_and_mission_flags() -> None:
    config = ControllerConfig()

    close_final = waypoint_command((0.0, 0.0, 0.0), (0.5, 0.0), config, is_final=True)
    assert close_final.v == pytest.approx(0.25)
    far_final = waypoint_command((0.0, 0.0, 0.0), (1.0, 0.0), config, is_final=True)
    assert far_final.v == pytest.approx(0.55)

    returning = waypoint_command((0.0, 0.0, 0.0), (2.0, 0.0), config, returning=True)
    assert returning.v == pytest.approx(0.55 * 0.85)
    derated = waypoint_command((0.0, 0.0, 0.0), (2.0, 0.0), config, derate=0.72)
    assert derated.v == pytest.approx(0.55 * 0.72)
    assert derated.omega == 0.0
    blocked = waypoint_command((0.0, 0.0, 0.0), (2.0, 0.0), config, blocked=True)
    assert blocked.v == 0.0
    assert blocked.omega == 0.0


def test_expected_twin_shares_mission_flags() -> None:
    config = ControllerConfig()
    pose = (0.0, 0.0, 0.0)
    waypoint = (2.0, 0.0)
    for flags in (
        {},
        {"returning": True},
        {"blocked": True},
        {"derate": 0.72},
        {"returning": True, "derate": 0.72},
    ):
        actual = waypoint_command(pose, waypoint, config, **flags)
        twin = waypoint_command(pose, waypoint, config, hold=True, **flags)
        assert twin.v == actual.v
        assert twin.omega == actual.omega
        assert actual.holding is False
        assert twin.holding is False
        assert abs(twin.omega) <= config.max_omega_rad_s


def test_expected_twin_holds_at_intermediate_waypoint() -> None:
    config = ControllerConfig()
    waypoint = (1.0, 0.0)

    inside = waypoint_command((1.0 - 0.079, 0.0, 0.0), waypoint, config, hold=True)
    assert inside.holding is True
    assert inside.v == 0.0
    assert inside.omega == 0.0

    outside = waypoint_command((1.0 - 0.081, 0.0, 0.0), waypoint, config, hold=True)
    assert outside.holding is False
    assert outside.v > 0.5

    actual = waypoint_command((1.0 - 0.05, 0.0, 0.0), waypoint, config)
    assert actual.holding is False
    assert actual.v > 0.5


def test_expected_twin_uses_final_dock_tolerance() -> None:
    config = ControllerConfig()
    dock = (1.0, 0.0)

    holding = waypoint_command((1.0 - 0.064, 0.0, 0.0), dock, config, is_final=True, hold=True)
    assert holding.holding is True
    assert holding.v == 0.0
    assert holding.omega == 0.0

    approaching = waypoint_command((1.0 - 0.07, 0.0, 0.0), dock, config, is_final=True, hold=True)
    assert approaching.holding is False
    assert approaching.v == pytest.approx(0.25)


def test_expected_twin_waits_for_shared_target_switch() -> None:
    model = PhysicsModel(PhysicsConfig(), start_pose=(0.2, 0.0, 0.0))
    model.state.expected_pose = PoseState(0.75, 0.0, 0.0)
    config = ControllerConfig()
    waypoints = [(0.8, 0.0), (1.5, 0.0)]
    target_index = 0
    rng = np.random.default_rng(21)
    v_cmd = omega_cmd = v_cmd_e = omega_cmd_e = 0.0
    held_ticks = 0
    switched_tick: int | None = None

    for tick in range(160):
        if tick % 5 == 0:
            target = waypoints[target_index]
            if target_index == 0:
                distance = math.hypot(
                    target[0] - model.state.observed_pose.x,
                    target[1] - model.state.observed_pose.y,
                )
                if distance < config.waypoint_tolerance_m:
                    target_index = 1
                    target = waypoints[target_index]
                    switched_tick = tick
            actual = waypoint_command(model.state.observed_pose, target, config)
            twin = waypoint_command(model.state.expected_pose, target, config, hold=True)
            if target_index == 0:
                assert twin.holding is True
                assert twin.v == 0.0
                assert twin.omega == 0.0
                held_ticks += 1
            v_cmd, omega_cmd = actual.v, actual.omega
            v_cmd_e, omega_cmd_e = twin.v, twin.omega

        model.step(v_cmd, omega_cmd, rng, expected_v_cmd=v_cmd_e, expected_omega_cmd=omega_cmd_e)
        if switched_tick is None:
            assert model.state.expected_pose.x == 0.75
            assert model.state.expected_pose.y == 0.0
            assert model.state.expected_pose.theta == 0.0

    assert switched_tick is not None
    assert switched_tick < 160
    assert held_ticks >= 3
    assert model.state.expected_pose.x > 0.85
    assert model.state.expected_left_rad_s > 0.0


def test_expected_twin_stops_within_final_dock_tolerance() -> None:
    model = PhysicsModel(PhysicsConfig(), start_pose=(0.0, 0.0, 0.0))
    model.state.expected_pose = PoseState(0.4, 0.0, 0.0)
    config = ControllerConfig()
    dock = (0.6, 0.0)
    rng = np.random.default_rng(31)
    v_cmd_e = omega_cmd_e = 0.0
    last_twin = WaypointCommand(v=0.0, omega=0.0)
    holding_seen = False

    for tick in range(300):
        if tick % 5 == 0:
            last_twin = waypoint_command(
                model.state.expected_pose, dock, config, is_final=True, hold=True
            )
            v_cmd_e, omega_cmd_e = last_twin.v, last_twin.omega
            holding_seen = holding_seen or last_twin.holding
        model.step(0.0, 0.0, rng, expected_v_cmd=v_cmd_e, expected_omega_cmd=omega_cmd_e)

    assert holding_seen is True
    assert last_twin.holding is True
    assert last_twin.v == 0.0
    distance = math.hypot(
        dock[0] - model.state.expected_pose.x, dock[1] - model.state.expected_pose.y
    )
    assert distance < config.final_dock_tolerance_m
    assert abs(model.state.expected_left_rad_s) < 1e-3
    assert abs(model.state.expected_right_rad_s) < 1e-3


def test_expected_twin_ignores_slip_zone() -> None:
    model = PhysicsModel(
        PhysicsConfig(slip_zone=_wheel_slip_zone(), traction_right_factor=1.0),
        start_pose=START_IN_SPILL,
    )
    reference = PhysicsModel(PhysicsConfig(), start_pose=START_IN_SPILL)
    config = ControllerConfig()
    rng = np.random.default_rng(11)
    reference_rng = np.random.default_rng(111)
    v_cmd = omega_cmd = v_cmd_e = omega_cmd_e = 0.0
    left_samples: list[float] = []
    right_samples: list[float] = []
    in_zone: list[bool] = []

    for tick in range(120):
        if tick % 5 == 0:
            actual = waypoint_command(model.state.observed_pose, TARGET, config)
            twin = waypoint_command(model.state.expected_pose, TARGET, config, hold=True)
            assert twin.holding is False
            v_cmd, omega_cmd = actual.v, actual.omega
            v_cmd_e, omega_cmd_e = twin.v, twin.omega

        model.step(v_cmd, omega_cmd, rng, expected_v_cmd=v_cmd_e, expected_omega_cmd=omega_cmd_e)
        reference.step(v_cmd_e, omega_cmd_e, reference_rng)

        assert model.state.expected_pose.x == pytest.approx(reference.state.true_pose.x, abs=1e-12)
        assert model.state.expected_pose.y == pytest.approx(reference.state.true_pose.y, abs=1e-12)
        assert model.state.expected_pose.theta == pytest.approx(
            reference.state.true_pose.theta, abs=1e-12
        )
        left_samples.append(model.state.traction_left)
        right_samples.append(model.state.traction_right)
        in_zone.append(model.state.in_slip_zone)

    expected_disp = model.state.expected_pose.x - START_IN_SPILL[0]
    actual_disp = model.state.true_pose.x - START_IN_SPILL[0]
    alpha = lag_alpha(MOTOR_TAU_NOMINAL_S)
    lag_loss = DT * (1.0 - alpha) / alpha * (1.0 - (1.0 - alpha) ** 120)
    ideal_disp = 0.55 * (1.2 - lag_loss)
    assert expected_disp == pytest.approx(ideal_disp, abs=1e-9)
    assert all(in_zone)
    assert model.state.expected_pose.y == 2.2
    assert model.state.expected_pose.theta == 0.0
    assert 0.45 * expected_disp < actual_disp < 0.65 * expected_disp
    assert abs(model.state.true_pose.theta) > 0.001
    assert model.state.traction_left < 1.0
    assert float(np.mean(left_samples)) == pytest.approx(0.55, abs=0.03)
    assert float(np.mean(right_samples)) == pytest.approx(0.55, abs=0.03)
