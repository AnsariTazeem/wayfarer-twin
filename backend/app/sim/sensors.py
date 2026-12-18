"""Deterministic sensor and power models for the "Wayfarer Mk II" rover.

The models consume the true physical state produced by :mod:`app.sim.physics`
and the single seeded ``numpy.random.Generator`` owned by the run engine.
Fixed update order on a 20 Hz telemetry tick (after motion and the expected
twin have been integrated, before odometry):

1. Battery current noise (drawn via the physics telemetry pre-draw hook).
2. Observed-pose noise and encoder noise (inside ``PhysicsModel.step``).
3. IMU noise: accelerometer ax, ay, then gyro yaw rate.
4. On 10 Hz scan ticks: LiDAR drop uniform, then 240 range normals (if noise
   sigma > 0), then spike uniforms and spike replacement values (if spike
   probability > 0).

Battery/thermal integration and odometry consume no RNG. All values are
rounded for emission on the frame builder via :func:`round_half`.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
from numpy.random import Generator

from app.schemas import BatteryData, ImuData, LidarData, WheelsData
from app.schemas.telemetry import LIDAR_RANGE_MAX_M, LIDAR_RANGE_MIN_M, LIDAR_RAYS
from app.sim.arena import FRONT_RAY_INDEX, Arena, OrientedBox
from app.sim.physics import DT, PoseState, RobotState, round_half

LIDAR_EVERY = 10
LIDAR_SPIKE_MIN_M = 0.30
GUARD_SECTOR_DEG = 28.0
LIDAR_RAY_STEP_DEG = 270.0 / (LIDAR_RAYS - 1)

IMU_ACCEL_NOISE_SIGMA = 0.05
IMU_GYRO_NOISE_SIGMA = 0.008

BATTERY_CAPACITY_AH = 1.5
BATTERY_CURRENT_NOISE_SIGMA = 0.03
IDLE_CURRENT_A = 0.5
CURRENT_V_GAIN = 2.4
CURRENT_OMEGA_GAIN = 0.7
CURRENT_ACCEL_GAIN = 1.5
OCV_BASE_V = 13.2
OCV_SOC_GAIN_V = 0.036
VOLTAGE_MIN_V = 9.0
VOLTAGE_MAX_V = 16.8

HEAT_COEFF = 0.06
THERMAL_CAPACITY_J_PER_C = 1.35


@dataclass(frozen=True, slots=True)
class SensorConfig:
    """Sensor and power parameters resolved for one run (nominal defaults)."""

    lidar_drop_rate: float = 0.0
    lidar_noise_sigma_m: float = 0.006
    lidar_spike_probability: float = 0.0
    lidar_mount_forward_m: float = 0.10
    front_sector_deg: float = GUARD_SECTOR_DEG
    imu_bias_max_rad_s: float = 0.0
    imu_bias_ramp_start_s: float = 0.0
    imu_bias_ramp_end_s: float = 0.0
    imu_bias_warn_rad_s: float = 0.03
    encoder_noise_std_rad_s: float = 0.012
    initial_battery_pct: float = 78.0
    battery_internal_resistance_ohm: float = 0.12
    battery_extra_load_a: float = 0.0
    low_battery_pct: float = 14.0
    ambient_temp_c: float = 24.0
    cooling_k: float = 0.12
    temp_warn_c: float = 52.0
    derate_temp_c: float = 60.0
    derate_factor: float = 0.72

    def __post_init__(self) -> None:
        for name in ("lidar_drop_rate", "lidar_spike_probability"):
            value = getattr(self, name)
            if not 0.0 <= value <= 1.0:
                raise ValueError(f"{name} must be between 0 and 1")
        if self.lidar_noise_sigma_m < 0.0:
            raise ValueError("lidar_noise_sigma_m must be non-negative")
        if self.cooling_k <= 0.0:
            raise ValueError("cooling_k must be positive")
        if not 0.0 <= self.initial_battery_pct <= 100.0:
            raise ValueError("initial_battery_pct must be between 0 and 100")
        if self.battery_internal_resistance_ohm < 0.0:
            raise ValueError("battery_internal_resistance_ohm must be non-negative")
        if self.battery_extra_load_a < 0.0:
            raise ValueError("battery_extra_load_a must be non-negative")
        if self.derate_factor <= 0.0:
            raise ValueError("derate_factor must be positive")
        if self.encoder_noise_std_rad_s < 0.0:
            raise ValueError("encoder_noise_std_rad_s must be non-negative")
        if self.front_sector_deg <= 0.0:
            raise ValueError("front_sector_deg must be positive")


class LidarModel:
    """240-ray planar LiDAR with fault injection and scan caching."""

    def __init__(self, arena: Arena, config: SensorConfig) -> None:
        self.arena = arena
        self.config = config
        half_sector = int(round(config.front_sector_deg / LIDAR_RAY_STEP_DEG))
        half_sector = max(0, min(FRONT_RAY_INDEX, half_sector))
        self.sector_slice = slice(FRONT_RAY_INDEX - half_sector, FRONT_RAY_INDEX + half_sector + 1)
        self.drops = 0
        self.front_clearance_m = LIDAR_RANGE_MAX_M
        self.last_scan: LidarData | None = None

    def scan(
        self,
        pose: PoseState | tuple[float, float, float],
        rng: Generator,
        *,
        extra_boxes: Sequence[OrientedBox] = (),
    ) -> LidarData:
        """Run one scan, updating and returning the cached LiDAR reading."""
        if isinstance(pose, PoseState):
            x, y, theta = pose.x, pose.y, pose.theta
        else:
            x, y, theta = pose
        if float(rng.random()) < self.config.lidar_drop_rate:
            self.drops += 1
            dropped = LidarData(
                valid=False,
                rangesM=[],
                minRangeM=None,
                frontRangeM=None,
                drops=self.drops,
            )
            self.last_scan = dropped
            return dropped

        forward = self.config.lidar_mount_forward_m
        origin_x = x + forward * math.cos(theta)
        origin_y = y + forward * math.sin(theta)
        # The arena footprint limits motion; it is not a visible reflecting surface.
        ranges = self.arena.raycast(
            origin_x, origin_y, theta, extra_boxes=extra_boxes, include_perimeter=False
        )

        if self.config.lidar_noise_sigma_m > 0.0:
            # Draw for every beam to preserve seeded streams, but only jitter real echoes.
            noise = rng.normal(0.0, self.config.lidar_noise_sigma_m, LIDAR_RAYS)
            ranges = np.where(ranges < LIDAR_RANGE_MAX_M, ranges + noise, ranges)
        if self.config.lidar_spike_probability > 0.0:
            uniforms = rng.random(LIDAR_RAYS)
            hits = uniforms < self.config.lidar_spike_probability
            if hits.any():
                spikes = rng.uniform(LIDAR_SPIKE_MIN_M, LIDAR_RANGE_MAX_M, LIDAR_RAYS)
                ranges = np.where(hits, spikes, ranges)

        ranges = np.round(np.clip(ranges, LIDAR_RANGE_MIN_M, LIDAR_RANGE_MAX_M), 3)
        ranges_list = [float(value) for value in ranges]
        self.front_clearance_m = float(ranges[self.sector_slice].min())
        scan = LidarData(
            valid=True,
            rangesM=ranges_list,
            minRangeM=min(ranges_list),
            frontRangeM=ranges_list[FRONT_RAY_INDEX],
            drops=self.drops,
        )
        self.last_scan = scan
        return scan


class ImuModel:
    """Gyro and accelerometer model with a linear bias ramp."""

    def __init__(self, config: SensorConfig) -> None:
        self.config = config

    def bias_at(self, t: float) -> float:
        """Gyro bias (rad/s) at simulation time ``t``."""
        cfg = self.config
        if cfg.imu_bias_max_rad_s <= 0.0 or cfg.imu_bias_ramp_end_s <= cfg.imu_bias_ramp_start_s:
            return 0.0
        fraction = (t - cfg.imu_bias_ramp_start_s) / (
            cfg.imu_bias_ramp_end_s - cfg.imu_bias_ramp_start_s
        )
        fraction = max(0.0, min(1.0, fraction))
        return cfg.imu_bias_max_rad_s * fraction

    def sample(
        self,
        t: float,
        v_true: float,
        omega_true: float,
        accel_true: float,
        rng: Generator,
    ) -> ImuData:
        """Draw one telemetry-tick IMU sample (ax noise, ay noise, gyro noise)."""
        ax_noise = float(rng.normal(0.0, IMU_ACCEL_NOISE_SIGMA))
        ay_noise = float(rng.normal(0.0, IMU_ACCEL_NOISE_SIGMA))
        gyro_noise = float(rng.normal(0.0, IMU_GYRO_NOISE_SIGMA))
        bias = self.bias_at(t)
        return ImuData(
            yawRate=round_half(omega_true + bias + gyro_noise, 4),
            ax=round_half(accel_true + ax_noise, 4),
            ay=round_half(v_true * omega_true + ay_noise, 4),
            bias=round_half(bias, 4),
        )


class PowerModel:
    """4S Li-ion pack coulomb counting, voltage sag and thermal ODE."""

    def __init__(self, config: SensorConfig) -> None:
        self.config = config
        self.soc_pct = float(config.initial_battery_pct)
        self.temperature_c = float(config.ambient_temp_c)
        self.current_a = 0.0
        self.voltage_v = _open_circuit_voltage(self.soc_pct)
        self.power_w = 0.0
        self.temp_warn_latched = False
        self.derate_latched = False
        self.low_battery_latched = False

    @property
    def derate(self) -> float:
        """Effective command derate factor (latched once the derate temp is reached)."""
        return self.config.derate_factor if self.derate_latched else 1.0

    def sample_current(
        self,
        rng: Generator,
        v_true: float,
        omega_true: float,
        accel_true: float,
    ) -> float:
        """Draw the battery current noise and compute the held current."""
        cfg = self.config
        noise = float(rng.normal(0.0, BATTERY_CURRENT_NOISE_SIGMA))
        current = (
            IDLE_CURRENT_A
            + CURRENT_V_GAIN * abs(v_true)
            + CURRENT_OMEGA_GAIN * abs(omega_true)
            + CURRENT_ACCEL_GAIN * abs(accel_true)
            + cfg.battery_extra_load_a
            + noise
        )
        self.current_a = max(0.0, current)
        return self.current_a

    def integrate(self, dt: float = DT, current_a: float | None = None) -> None:
        """Advance SOC, voltage, power and temperature one tick."""
        if current_a is not None:
            self.current_a = max(0.0, current_a)
        cfg = self.config
        current = self.current_a
        self.soc_pct = max(
            0.0,
            self.soc_pct - current * dt / (BATTERY_CAPACITY_AH * 3600.0) * 100.0,
        )
        open_circuit = _open_circuit_voltage(self.soc_pct)
        self.voltage_v = max(
            VOLTAGE_MIN_V,
            min(VOLTAGE_MAX_V, open_circuit - current * cfg.battery_internal_resistance_ohm),
        )
        self.power_w = self.voltage_v * current
        heat = HEAT_COEFF * current * current
        equilibrium = cfg.ambient_temp_c + heat / cfg.cooling_k
        self.temperature_c += (equilibrium - self.temperature_c) * (
            1.0 - math.exp(-dt * cfg.cooling_k / THERMAL_CAPACITY_J_PER_C)
        )
        if self.temperature_c >= cfg.temp_warn_c:
            self.temp_warn_latched = True
        if self.temperature_c >= cfg.derate_temp_c:
            self.derate_latched = True
        if self.soc_pct <= cfg.low_battery_pct:
            self.low_battery_latched = True

    def step(
        self,
        rng: Generator,
        v_true: float,
        omega_true: float,
        accel_true: float,
        dt: float = DT,
    ) -> None:
        """Convenience per-tick update with a fresh current sample."""
        self.sample_current(rng, v_true, omega_true, accel_true)
        self.integrate(dt)

    def battery_data(self) -> BatteryData:
        """Return the rounded battery telemetry payload."""
        return BatteryData(
            socPct=round_half(self.soc_pct, 2),
            voltageV=round_half(self.voltage_v, 2),
            currentA=round_half(self.current_a, 2),
            powerW=round_half(self.power_w, 2),
            temperatureC=round_half(self.temperature_c, 2),
        )


def wheel_reading(state: RobotState) -> WheelsData:
    """Build the rounded encoder and traction telemetry payload."""
    left = max(-60.0, min(60.0, state.encoder_left_rad_s))
    right = max(-60.0, min(60.0, state.encoder_right_rad_s))
    return WheelsData(
        leftRadS=round_half(left, 3),
        rightRadS=round_half(right, 3),
        tractionL=round_half(max(0.0, min(1.0, state.traction_left)), 3),
        tractionR=round_half(max(0.0, min(1.0, state.traction_right)), 3),
    )


def _open_circuit_voltage(soc_pct: float) -> float:
    return OCV_BASE_V + OCV_SOC_GAIN_V * soc_pct


__all__ = [
    "BATTERY_CAPACITY_AH",
    "BATTERY_CURRENT_NOISE_SIGMA",
    "CURRENT_ACCEL_GAIN",
    "CURRENT_OMEGA_GAIN",
    "CURRENT_V_GAIN",
    "GUARD_SECTOR_DEG",
    "HEAT_COEFF",
    "IDLE_CURRENT_A",
    "IMU_ACCEL_NOISE_SIGMA",
    "IMU_GYRO_NOISE_SIGMA",
    "LIDAR_EVERY",
    "LIDAR_SPIKE_MIN_M",
    "OCV_BASE_V",
    "OCV_SOC_GAIN_V",
    "THERMAL_CAPACITY_J_PER_C",
    "VOLTAGE_MAX_V",
    "VOLTAGE_MIN_V",
    "ImuModel",
    "LidarModel",
    "PowerModel",
    "SensorConfig",
    "wheel_reading",
]
