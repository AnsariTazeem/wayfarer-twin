"""Resolved parameters for the six deterministic rover scenarios."""

from __future__ import annotations

from dataclasses import dataclass, replace

from app.sim.controller import ControllerConfig
from app.sim.physics import PhysicsConfig, SlipZone
from app.sim.sensors import SensorConfig


@dataclass(frozen=True, slots=True)
class DynamicObstacleConfig:
    """Timed obstacle and guarded-stop thresholds for a scenario."""

    id: str
    x: float
    y: float
    width_m: float
    depth_m: float
    rotation_deg: float
    height_m: float
    appear_at_s: float
    remove_at_s: float
    guard_stop_m: float = 0.62
    guard_clear_m: float = 0.80
    guard_clear_hold_s: float = 0.6
    front_sector_deg: float = 28.0

    def __post_init__(self) -> None:
        if self.width_m <= 0.0 or self.depth_m <= 0.0 or self.height_m <= 0.0:
            raise ValueError("dynamic obstacle dimensions must be positive")
        if self.appear_at_s < 0.0 or self.remove_at_s <= self.appear_at_s:
            raise ValueError("dynamic obstacle removal must follow appearance")
        if self.guard_stop_m <= 0.0 or self.guard_clear_m <= self.guard_stop_m:
            raise ValueError("guard clear distance must exceed a positive stop distance")
        if self.guard_clear_hold_s < 0.0 or self.front_sector_deg <= 0.0:
            raise ValueError("guard hold and sector values are invalid")


@dataclass(frozen=True, slots=True)
class ScenarioParams:
    """All resolved simulation inputs for one scenario."""

    id: str
    default_seed: int = 1
    cruise_speed_mps: float = 0.55
    max_speed_mps: float = 0.62
    max_omega_rad_s: float = 1.7
    turn_gain: float = 1.6
    pivot_threshold_rad: float = 0.55
    waypoint_tolerance_m: float = 0.16
    final_dock_tolerance_m: float = 0.065
    final_approach_max_speed_mps: float = 0.25
    max_duration_s: float = 110.0
    initial_battery_pct: float = 78.0
    motor_tau_s: float = 0.09
    yaw_disturbance: float = 0.0
    traction_right_factor: float = 0.92
    slip_zone: SlipZone | None = None
    lidar_drop_rate: float = 0.0
    lidar_noise_sigma_m: float = 0.006
    lidar_spike_probability: float = 0.0
    imu_bias_max_rad_s: float = 0.0
    imu_bias_ramp_start_s: float = 0.0
    imu_bias_ramp_end_s: float = 0.0
    imu_bias_warn_rad_s: float = 0.03
    encoder_noise_std_rad_s: float = 0.012
    battery_internal_resistance_ohm: float = 0.12
    battery_extra_load_a: float = 0.0
    low_battery_pct: float = 14.0
    ambient_temp_c: float = 24.0
    cooling_k: float = 0.12
    temp_warn_c: float = 52.0
    derate_temp_c: float = 60.0
    derate_factor: float = 0.72
    dynamic_obstacle: DynamicObstacleConfig | None = None

    def __post_init__(self) -> None:
        if not self.id:
            raise ValueError("scenario id is required")
        if self.default_seed < 0:
            raise ValueError("default_seed must be non-negative")
        if self.max_duration_s <= 0.0:
            raise ValueError("max_duration_s must be positive")

    def controller_config(self) -> ControllerConfig:
        return ControllerConfig(
            cruise_speed_mps=self.cruise_speed_mps,
            max_speed_mps=self.max_speed_mps,
            max_omega_rad_s=self.max_omega_rad_s,
            turn_gain=self.turn_gain,
            pivot_threshold_rad=self.pivot_threshold_rad,
            waypoint_tolerance_m=self.waypoint_tolerance_m,
            final_dock_tolerance_m=self.final_dock_tolerance_m,
            final_approach_max_speed_mps=self.final_approach_max_speed_mps,
        )

    def physics_config(self) -> PhysicsConfig:
        return PhysicsConfig(
            motor_tau_s=self.motor_tau_s,
            yaw_disturbance=self.yaw_disturbance,
            traction_right_factor=self.traction_right_factor,
            slip_zone=self.slip_zone,
            encoder_noise_std_rad_s=self.encoder_noise_std_rad_s,
        )

    def sensor_config(self) -> SensorConfig:
        return SensorConfig(
            lidar_drop_rate=self.lidar_drop_rate,
            lidar_noise_sigma_m=self.lidar_noise_sigma_m,
            lidar_spike_probability=self.lidar_spike_probability,
            front_sector_deg=(
                self.dynamic_obstacle.front_sector_deg
                if self.dynamic_obstacle is not None
                else 28.0
            ),
            imu_bias_max_rad_s=self.imu_bias_max_rad_s,
            imu_bias_ramp_start_s=self.imu_bias_ramp_start_s,
            imu_bias_ramp_end_s=self.imu_bias_ramp_end_s,
            imu_bias_warn_rad_s=self.imu_bias_warn_rad_s,
            encoder_noise_std_rad_s=self.encoder_noise_std_rad_s,
            initial_battery_pct=self.initial_battery_pct,
            battery_internal_resistance_ohm=self.battery_internal_resistance_ohm,
            battery_extra_load_a=self.battery_extra_load_a,
            low_battery_pct=self.low_battery_pct,
            ambient_temp_c=self.ambient_temp_c,
            cooling_k=self.cooling_k,
            temp_warn_c=self.temp_warn_c,
            derate_temp_c=self.derate_temp_c,
            derate_factor=self.derate_factor,
        )


NORTH_SPILL = SlipZone(
    id="north-spill",
    x_min=0.0,
    x_max=2.5,
    y_min=1.45,
    y_max=2.95,
    traction=0.55,
    yaw_disturbance=0.9,
)
FALLEN_CRATE = DynamicObstacleConfig(
    id="fallen-crate",
    x=0.75,
    y=-2.98,
    width_m=0.55,
    depth_m=0.55,
    rotation_deg=25.0,
    height_m=0.50,
    appear_at_s=8.5,
    remove_at_s=21.0,
)

_BASE = ScenarioParams(id="nominal-patrol")

SCENARIO_OVERRIDES: dict[str, dict[str, object]] = {
    "nominal-patrol": {},
    "wheel-slip": {
        "default_seed": 2,
        "traction_right_factor": 1.0,
        "slip_zone": NORTH_SPILL,
    },
    "blocked-route": {
        "default_seed": 3,
        "dynamic_obstacle": FALLEN_CRATE,
    },
    "sensor-fault": {
        "default_seed": 4,
        "lidar_drop_rate": 0.24,
        "lidar_noise_sigma_m": 0.055,
        "lidar_spike_probability": 0.035,
        "imu_bias_max_rad_s": 0.055,
        "imu_bias_ramp_end_s": 55.0,
        "encoder_noise_std_rad_s": 0.03,
    },
    "battery-thermal": {
        "default_seed": 5,
        "initial_battery_pct": 17.5,
        "battery_internal_resistance_ohm": 0.30,
        "battery_extra_load_a": 4.2,
        "cooling_k": 0.045,
    },
    "aggressive-courier": {
        "default_seed": 7,
        "cruise_speed_mps": 0.95,
        "max_speed_mps": 1.05,
        "max_omega_rad_s": 2.4,
        "turn_gain": 2.15,
        "pivot_threshold_rad": 0.38,
        "waypoint_tolerance_m": 0.22,
        "motor_tau_s": 0.115,
        "yaw_disturbance": 0.55,
    },
}


def resolve_params(scenario_id: str) -> ScenarioParams:
    """Return immutable base defaults overlaid with one scenario's values."""
    try:
        overrides = SCENARIO_OVERRIDES[scenario_id]
    except KeyError:
        raise KeyError(scenario_id) from None
    return replace(_BASE, id=scenario_id, **overrides)


__all__ = [
    "DynamicObstacleConfig",
    "FALLEN_CRATE",
    "NORTH_SPILL",
    "SCENARIO_OVERRIDES",
    "ScenarioParams",
    "resolve_params",
]
