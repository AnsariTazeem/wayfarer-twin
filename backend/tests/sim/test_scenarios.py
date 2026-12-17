"""Resolved scenario parameter tests."""

from __future__ import annotations

import pytest
from app.sim.scenarios import resolve_params


@pytest.mark.parametrize(
    ("scenario_id", "seed"),
    [
        ("nominal-patrol", 1),
        ("wheel-slip", 2),
        ("blocked-route", 3),
        ("sensor-fault", 4),
        ("battery-thermal", 5),
        ("aggressive-courier", 7),
    ],
)
def test_scenario_seed_defaults(scenario_id: str, seed: int) -> None:
    params = resolve_params(scenario_id)
    assert params.id == scenario_id
    assert params.default_seed == seed


def test_nominal_uses_base_defaults() -> None:
    params = resolve_params("nominal-patrol")

    assert params.cruise_speed_mps == 0.55
    assert params.max_speed_mps == 0.62
    assert params.motor_tau_s == 0.09
    assert params.slip_zone is None
    assert params.dynamic_obstacle is None
    assert params.lidar_noise_sigma_m == 0.006


def test_wheel_slip_override_is_symmetric() -> None:
    params = resolve_params("wheel-slip")

    assert params.traction_right_factor == 1.0
    assert params.slip_zone is not None
    assert params.slip_zone.id == "north-spill"
    assert params.slip_zone.traction == 0.55
    assert params.slip_zone.yaw_disturbance == 0.9


def test_blocked_route_resolves_timed_guard_obstacle() -> None:
    obstacle = resolve_params("blocked-route").dynamic_obstacle

    assert obstacle is not None
    assert obstacle.id == "fallen-crate"
    assert obstacle.appear_at_s == 8.5
    assert obstacle.remove_at_s == 21.0
    assert obstacle.guard_stop_m == 0.62
    assert obstacle.guard_clear_m == 0.80
    assert obstacle.guard_clear_hold_s == 0.6


def test_sensor_fault_resolves_all_sensor_degradation_values() -> None:
    params = resolve_params("sensor-fault")

    assert params.lidar_drop_rate == 0.24
    assert params.lidar_noise_sigma_m == 0.055
    assert params.lidar_spike_probability == 0.035
    assert params.imu_bias_max_rad_s == 0.055
    assert params.imu_bias_ramp_end_s == 55.0
    assert params.encoder_noise_std_rad_s == 0.03


def test_battery_thermal_resolves_power_values() -> None:
    params = resolve_params("battery-thermal")

    assert params.initial_battery_pct == 17.5
    assert params.battery_internal_resistance_ohm == 0.30
    assert params.battery_extra_load_a == 4.2
    assert params.cooling_k == 0.045


def test_aggressive_courier_resolves_controller_and_physics_values() -> None:
    params = resolve_params("aggressive-courier")

    assert params.cruise_speed_mps == 0.95
    assert params.max_speed_mps == 1.05
    assert params.max_omega_rad_s == 2.4
    assert params.turn_gain == 2.15
    assert params.pivot_threshold_rad == 0.38
    assert params.waypoint_tolerance_m == 0.22
    assert params.motor_tau_s == 0.115
    assert params.yaw_disturbance == 0.55


def test_unknown_scenario_is_rejected() -> None:
    with pytest.raises(KeyError, match="missing-scenario"):
        resolve_params("missing-scenario")
