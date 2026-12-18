"""Unit tests for the deterministic LiDAR, IMU, encoder and power models."""

from __future__ import annotations

import json
import math
from dataclasses import replace

import numpy as np
import pytest
from app.schemas import BatteryData, ImuData, LidarData, WheelsData
from app.schemas.telemetry import LIDAR_RANGE_MAX_M, LIDAR_RANGE_MIN_M, LIDAR_RAYS
from app.sim.arena import Arena, CircleShape, OrientedBox
from app.sim.catalogue import resolve_world
from app.sim.physics import (
    DT,
    PhysicsConfig,
    PhysicsModel,
    round_half,
    wrap_pi,
)
from app.sim.sensors import (
    GUARD_SECTOR_DEG,
    IMU_ACCEL_NOISE_SIGMA,
    IMU_GYRO_NOISE_SIGMA,
    LIDAR_SPIKE_MIN_M,
    THERMAL_CAPACITY_J_PER_C,
    ImuModel,
    LidarModel,
    PowerModel,
    SensorConfig,
    wheel_reading,
)


class _FixedRandom:
    """Minimal RNG stub yielding a fixed sequence for drop decisions."""

    def __init__(self, values: list[float]) -> None:
        self._values = iter(values)

    def random(self, size: int | None = None) -> float:
        assert size is None
        return next(self._values)


def test_lidar_known_distance_ray_order_and_rounding() -> None:
    arena = Arena()
    lidar = LidarModel(arena, SensorConfig(lidar_noise_sigma_m=0.0))
    scan = lidar.scan((0.0, 0.0, 0.0), np.random.default_rng(1))
    assert isinstance(scan, LidarData)
    assert scan.valid is True
    assert len(scan.rangesM) == LIDAR_RAYS
    assert scan.drops == 0
    assert scan.frontRangeM == LIDAR_RANGE_MAX_M
    assert scan.minRangeM == min(scan.rangesM)
    assert scan.frontRangeM == scan.rangesM[120]
    assert scan.rangesM == [LIDAR_RANGE_MAX_M] * LIDAR_RAYS
    for value in scan.rangesM:
        assert type(value) is float
        assert LIDAR_RANGE_MIN_M <= value <= LIDAR_RANGE_MAX_M
        assert round(value, 3) == value
    json.dumps(scan.model_dump())

    # A real box near the west edge is measured from the forward sensor mount.
    arena = Arena(boxes=[OrientedBox(-6.5, 0.0, 0.5, 0.5)])
    lidar = LidarModel(arena, SensorConfig(lidar_noise_sigma_m=0.0))
    west = lidar.scan((-5.0, 0.0, math.pi), np.random.default_rng(2))
    assert west.frontRangeM == pytest.approx(1.15, abs=1e-9)
    assert west.rangesM[120] == pytest.approx(1.15, abs=1e-9)

    # Without a forward mount offset, the same surface is 0.10 m farther.
    centred = LidarModel(arena, SensorConfig(lidar_noise_sigma_m=0.0, lidar_mount_forward_m=0.0))
    raw = centred.scan((-5.0, 0.0, math.pi), np.random.default_rng(2))
    assert raw.frontRangeM == pytest.approx(1.25, abs=1e-9)


@pytest.mark.parametrize("heading", [0.0, math.pi / 2, math.pi, -math.pi / 2])
def test_empty_floor_has_exact_finite_no_returns_even_near_limits_with_noise(
    heading: float,
) -> None:
    lidar = LidarModel(Arena(), SensorConfig(lidar_noise_sigma_m=0.055))
    scan = lidar.scan((-6.2, -4.0, heading), np.random.default_rng(42))
    assert scan.rangesM == [LIDAR_RANGE_MAX_M] * LIDAR_RAYS
    assert lidar.front_clearance_m == LIDAR_RANGE_MAX_M


def test_lidar_accepts_temporary_obstacle_boxes() -> None:
    lidar = LidarModel(Arena(), SensorConfig(lidar_noise_sigma_m=0.0))
    box = OrientedBox(
        center_x=2.0,
        center_y=0.0,
        width_m=0.4,
        depth_m=0.4,
        rotation_rad=0.0,
    )

    clear = lidar.scan((0.0, 0.0, 0.0), np.random.default_rng(6))
    blocked = lidar.scan((0.0, 0.0, 0.0), np.random.default_rng(6), extra_boxes=(box,))

    assert clear.frontRangeM == LIDAR_RANGE_MAX_M
    assert blocked.frontRangeM is not None
    assert blocked.minRangeM is not None
    assert blocked.frontRangeM < clear.frontRangeM
    assert blocked.minRangeM < clear.minRangeM


def test_lidar_ray_order_sees_left_ray_only() -> None:
    angle = -3.0 * math.pi / 4.0
    circle = CircleShape(
        center_x=2.0 * math.cos(angle),
        center_y=2.0 * math.sin(angle),
        radius_m=0.15,
    )
    lidar = LidarModel(
        Arena(circles=[circle]),
        SensorConfig(lidar_noise_sigma_m=0.0, lidar_mount_forward_m=0.0),
    )
    scan = lidar.scan((0.0, 0.0, 0.0), np.random.default_rng(3))
    assert scan.rangesM[0] == pytest.approx(1.85, abs=1e-6)
    assert scan.rangesM[120] == LIDAR_RANGE_MAX_M
    assert scan.frontRangeM == LIDAR_RANGE_MAX_M
    assert scan.minRangeM == pytest.approx(1.85, abs=1e-6)


def test_drop_sets_invalid_and_increments_counter() -> None:
    arena = Arena()
    dropping = LidarModel(arena, SensorConfig(lidar_drop_rate=1.0, lidar_noise_sigma_m=0.0))
    rng = np.random.default_rng(5)
    first = dropping.scan((0.0, 0.0, 0.0), rng)
    assert first.valid is False
    assert first.rangesM == []
    assert first.minRangeM is None
    assert first.frontRangeM is None
    assert first.drops == 1
    assert dropping.drops == 1
    assert dropping.front_clearance_m == LIDAR_RANGE_MAX_M
    second = dropping.scan((0.0, 0.0, 0.0), rng)
    assert second.drops == 2
    assert second.valid is False
    assert dropping.last_scan is second
    LidarData.model_validate(first.model_dump())

    # A dropped scan keeps the previous valid clearance for the guard.
    seeded = LidarModel(
        Arena(boxes=[OrientedBox(-6.5, 0.0, 0.5, 0.5)]),
        SensorConfig(lidar_drop_rate=0.5, lidar_noise_sigma_m=0.0, lidar_mount_forward_m=0.0),
    )
    stub = _FixedRandom([0.9, 0.1])
    valid = seeded.scan((-5.0, 0.0, math.pi), stub)  # type: ignore[arg-type]
    assert valid.valid is True
    assert valid.drops == 0
    clearances = seeded.front_clearance_m
    assert clearances == pytest.approx(1.25, abs=1e-9)
    dropped = seeded.scan((-5.0, 0.0, math.pi), stub)  # type: ignore[arg-type]
    assert dropped.valid is False
    assert dropped.drops == 1
    assert seeded.front_clearance_m == clearances

    always_valid = LidarModel(arena, SensorConfig(lidar_drop_rate=0.0, lidar_noise_sigma_m=0.0))
    scan = always_valid.scan((0.0, 0.0, 0.0), np.random.default_rng(6))
    assert scan.valid is True
    assert len(scan.rangesM) == LIDAR_RAYS
    assert scan.drops == 0


def test_lidar_spike_stays_in_range() -> None:
    arena = Arena()
    spiking = LidarModel(
        arena,
        SensorConfig(lidar_spike_probability=1.0, lidar_noise_sigma_m=0.0),
    )
    scan = spiking.scan((0.0, 0.0, 0.0), np.random.default_rng(7))
    assert scan.valid is True
    assert len(scan.rangesM) == LIDAR_RAYS
    assert all(LIDAR_SPIKE_MIN_M - 1e-9 <= value <= LIDAR_RANGE_MAX_M for value in scan.rangesM)
    assert len(set(scan.rangesM)) > 50
    assert scan.minRangeM == min(scan.rangesM)
    assert scan.frontRangeM == scan.rangesM[120]
    assert scan.minRangeM >= LIDAR_SPIKE_MIN_M - 1e-9

    quiet = LidarModel(arena, SensorConfig(lidar_spike_probability=0.0, lidar_noise_sigma_m=0.0))
    clean = quiet.scan((-5.0, 0.0, math.pi), np.random.default_rng(7))
    assert clean.frontRangeM == LIDAR_RANGE_MAX_M


def test_lidar_fault_rates_and_schema() -> None:
    arena = Arena.from_world(resolve_world("sensor-fault"))
    config = SensorConfig(
        lidar_drop_rate=0.24,
        lidar_noise_sigma_m=0.055,
        lidar_spike_probability=0.035,
    )
    lidar = LidarModel(arena, config)
    rng = np.random.default_rng(4)
    scans = [lidar.scan((0.0, 0.0, 0.0), rng) for _ in range(600)]
    invalid = [scan for scan in scans if not scan.valid]
    valid = [scan for scan in scans if scan.valid]
    assert 0.18 <= len(invalid) / len(scans) <= 0.30
    assert len(valid) > 350
    assert [scan.drops for scan in invalid] == list(range(1, len(invalid) + 1))

    seen_drops = 0
    for scan in scans:
        LidarData.model_validate(scan.model_dump())
        if not scan.valid:
            seen_drops += 1
            assert scan.rangesM == []
            assert scan.minRangeM is None
            assert scan.frontRangeM is None
            assert scan.drops == seen_drops
        else:
            assert scan.drops == seen_drops
            assert len(scan.rangesM) == LIDAR_RAYS
            assert all(LIDAR_RANGE_MIN_M <= value <= LIDAR_RANGE_MAX_M for value in scan.rangesM)
            assert scan.minRangeM == min(scan.rangesM)
            assert scan.frontRangeM == scan.rangesM[120]
            assert all(round(value, 3) == value for value in scan.rangesM)


def test_lidar_front_clearance_sector() -> None:
    config = SensorConfig(
        lidar_noise_sigma_m=0.0,
        lidar_mount_forward_m=0.0,
        front_sector_deg=GUARD_SECTOR_DEG,
    )
    lidar = LidarModel(Arena(), config)
    assert lidar.sector_slice == slice(95, 146)

    inside_angle = math.radians(20.0)
    inside = CircleShape(
        center_x=1.5 * math.cos(inside_angle),
        center_y=1.5 * math.sin(inside_angle),
        radius_m=0.15,
    )
    near = LidarModel(Arena(circles=[inside]), config)
    scan = near.scan((0.0, 0.0, 0.0), np.random.default_rng(8))
    assert scan.frontRangeM == LIDAR_RANGE_MAX_M
    assert 1.15 < near.front_clearance_m < 1.45

    outside_angle = math.radians(40.0)
    outside = CircleShape(
        center_x=1.2 * math.cos(outside_angle),
        center_y=1.2 * math.sin(outside_angle),
        radius_m=0.15,
    )
    far = LidarModel(Arena(circles=[outside]), config)
    far.scan((0.0, 0.0, 0.0), np.random.default_rng(8))
    assert far.front_clearance_m == LIDAR_RANGE_MAX_M


def test_imu_bias_ramp() -> None:
    config = SensorConfig(imu_bias_max_rad_s=0.055, imu_bias_ramp_end_s=55.0)
    imu = ImuModel(config)
    assert imu.bias_at(0.0) == 0.0
    assert imu.bias_at(27.5) == pytest.approx(0.0275, abs=1e-12)
    assert imu.bias_at(55.0) == pytest.approx(0.055, abs=1e-12)
    assert imu.bias_at(100.0) == pytest.approx(0.055, abs=1e-12)
    assert imu.bias_at(29.99) < config.imu_bias_warn_rad_s < imu.bias_at(30.05)

    delayed = ImuModel(
        SensorConfig(
            imu_bias_max_rad_s=0.055,
            imu_bias_ramp_start_s=10.0,
            imu_bias_ramp_end_s=20.0,
        )
    )
    assert delayed.bias_at(5.0) == 0.0
    assert delayed.bias_at(10.0) == 0.0
    assert delayed.bias_at(15.0) == pytest.approx(0.0275, abs=1e-12)
    assert delayed.bias_at(25.0) == pytest.approx(0.055, abs=1e-12)

    assert ImuModel(SensorConfig()).bias_at(50.0) == 0.0
    assert (
        ImuModel(
            SensorConfig(
                imu_bias_max_rad_s=0.055, imu_bias_ramp_start_s=10.0, imu_bias_ramp_end_s=5.0
            )
        ).bias_at(7.0)
        == 0.0
    )


def test_imu_accel_centripetal_and_draw_order() -> None:
    imu = ImuModel(SensorConfig())
    t, v, omega, accel = 12.5, 0.8, 0.5, 1.2
    seed = 17
    sample = imu.sample(t, v, omega, accel, np.random.default_rng(seed))
    assert isinstance(sample, ImuData)
    rng = np.random.default_rng(seed)
    ax_noise = float(rng.normal(0.0, IMU_ACCEL_NOISE_SIGMA))
    ay_noise = float(rng.normal(0.0, IMU_ACCEL_NOISE_SIGMA))
    gyro_noise = float(rng.normal(0.0, IMU_GYRO_NOISE_SIGMA))
    assert sample.ax == round_half(accel + ax_noise, 4)
    assert sample.ay == round_half(v * omega + ay_noise, 4)
    assert sample.yawRate == round_half(omega + gyro_noise, 4)
    assert sample.bias == 0.0
    assert sample.ay == pytest.approx(v * omega, abs=0.25)  # centripetal term
    ImuData.model_validate(sample.model_dump())

    same = imu.sample(t, v, omega, accel, np.random.default_rng(seed))
    other = imu.sample(t, v, omega, accel, np.random.default_rng(seed + 1))
    assert same == sample
    assert other != sample


def test_imu_bias_added_to_yaw_rate() -> None:
    config = SensorConfig(imu_bias_max_rad_s=0.055, imu_bias_ramp_end_s=55.0)
    imu = ImuModel(config)
    sample = imu.sample(55.0, 0.0, 0.5, 0.0, np.random.default_rng(3))
    rng = np.random.default_rng(3)
    rng.normal(0.0, IMU_ACCEL_NOISE_SIGMA)
    rng.normal(0.0, IMU_ACCEL_NOISE_SIGMA)
    gyro_noise = float(rng.normal(0.0, IMU_GYRO_NOISE_SIGMA))
    assert sample.bias == pytest.approx(0.055, abs=1e-12)
    assert sample.yawRate == round_half(0.5 + 0.055 + gyro_noise, 4)


def test_encoder_noise_std_and_wheel_reading() -> None:
    def residuals(sigma: float, seed: int) -> list[float]:
        model = PhysicsModel(PhysicsConfig(encoder_noise_std_rad_s=sigma))
        rng = np.random.default_rng(seed)
        values: list[float] = []
        for tick in range(2000):
            model.step(0.0, 0.0, rng)
            if tick % 5 == 0:
                values.append(model.state.encoder_left_rad_s - model.state.wheel_left_rad_s)
        return values

    nominal = residuals(0.012, 9)
    faulty = residuals(0.03, 9)
    assert len(nominal) == 400
    assert np.std(nominal, ddof=1) == pytest.approx(0.012, rel=0.2)
    assert np.std(faulty, ddof=1) == pytest.approx(0.03, rel=0.2)
    assert np.std(faulty, ddof=1) > 1.8 * np.std(nominal, ddof=1)

    model = PhysicsModel(PhysicsConfig(encoder_noise_std_rad_s=0.03), start_pose=(0.0, 0.0, 0.0))
    rng = np.random.default_rng(12)
    model.step(0.5, 0.1, rng)
    model.step(0.5, 0.1, rng)
    wheels = wheel_reading(model.state)
    assert isinstance(wheels, WheelsData)
    assert wheels.leftRadS == round_half(model.state.encoder_left_rad_s, 3)
    assert wheels.rightRadS == round_half(model.state.encoder_right_rad_s, 3)
    assert wheels.tractionL == 1.0
    assert wheels.tractionR == 1.0
    WheelsData.model_validate(wheels.model_dump())

    state = replace(
        model.state,
        encoder_left_rad_s=75.12345,
        encoder_right_rad_s=-75.6789,
        traction_left=0.5555,
        traction_right=0.92123,
    )
    clamped = wheel_reading(state)
    assert clamped.leftRadS == 60.0
    assert clamped.rightRadS == -60.0
    assert clamped.tractionL == 0.556
    assert clamped.tractionR == 0.921


def test_sample_current_formula_and_noise() -> None:
    config = SensorConfig(battery_extra_load_a=0.4)
    base = PowerModel(config)
    faster = PowerModel(config)
    negative = PowerModel(config)
    seed = 101
    assert base.sample_current(np.random.default_rng(seed), 0.0, 0.0, 0.0) == pytest.approx(
        0.5 + 0.4 + float(np.random.default_rng(seed).normal(0.0, 0.03)), abs=1e-12
    )
    current_fast = faster.sample_current(np.random.default_rng(seed), 0.5, 1.0, 0.2)
    expected_delta = 2.4 * 0.5 + 0.7 * 1.0 + 1.5 * 0.2
    current_base = PowerModel(config).sample_current(np.random.default_rng(seed), 0.0, 0.0, 0.0)
    assert current_fast - current_base == pytest.approx(expected_delta, abs=1e-12)
    current_negative = negative.sample_current(np.random.default_rng(seed), -0.5, -1.0, -0.2)
    assert current_negative == pytest.approx(current_fast, abs=1e-12)

    idle = PowerModel(SensorConfig())
    rng = np.random.default_rng(7)
    samples = [idle.sample_current(rng, 0.0, 0.0, 0.0) for _ in range(4000)]
    assert float(np.mean(samples)) == pytest.approx(0.5, abs=0.002)
    assert float(np.std(samples, ddof=1)) == pytest.approx(0.03, rel=0.06)


def test_battery_soc_monotonic_and_voltage_sag() -> None:
    power = PowerModel(SensorConfig(initial_battery_pct=78.0, battery_internal_resistance_ohm=0.12))
    previous = power.soc_pct
    assert power.voltage_v == pytest.approx(13.2 + 0.036 * 78.0, abs=1e-12)
    for _ in range(1000):  # 10 s at constant 3 A
        power.integrate(current_a=3.0)
        assert power.soc_pct <= previous
        previous = power.soc_pct
    expected_soc = 78.0 - 3.0 * 10.0 / (1.5 * 3600.0) * 100.0
    assert power.soc_pct == pytest.approx(expected_soc, abs=1e-9)
    open_circuit = 13.2 + 0.036 * power.soc_pct
    assert power.voltage_v == pytest.approx(open_circuit - 3.0 * 0.12, abs=1e-9)
    assert power.power_w == pytest.approx(power.voltage_v * 3.0, abs=1e-9)
    assert power.current_a == 3.0

    ideal = PowerModel(SensorConfig(battery_internal_resistance_ohm=0.0, initial_battery_pct=50.0))
    sagging = PowerModel(
        SensorConfig(battery_internal_resistance_ohm=0.12, initial_battery_pct=50.0)
    )
    ideal.integrate(current_a=5.0)
    sagging.integrate(current_a=5.0)
    assert ideal.voltage_v - sagging.voltage_v == pytest.approx(0.6, abs=1e-9)

    empty = PowerModel(SensorConfig(initial_battery_pct=0.0, battery_internal_resistance_ohm=2.0))
    empty.integrate(current_a=10.0)
    assert empty.soc_pct == 0.0
    assert empty.voltage_v == 9.0
    full = PowerModel(SensorConfig(initial_battery_pct=100.0))
    full.integrate(current_a=0.0)
    assert full.voltage_v == pytest.approx(16.8, abs=1e-12)
    assert full.soc_pct == 100.0

    data = sagging.battery_data()
    assert isinstance(data, BatteryData)
    assert data.socPct == round_half(sagging.soc_pct, 2)
    assert data.voltageV == round_half(sagging.voltage_v, 2)
    assert data.currentA == round_half(sagging.current_a, 2)
    assert data.powerW == round_half(sagging.power_w, 2)
    assert data.temperatureC == round_half(sagging.temperature_c, 2)
    BatteryData.model_validate(data.model_dump())


def test_thermal_analytic_curve_and_derate_latch() -> None:
    config = SensorConfig(
        cooling_k=0.045,
        ambient_temp_c=24.0,
        temp_warn_c=52.0,
        derate_temp_c=60.0,
        derate_factor=0.72,
    )
    current = 6.9
    heat = 0.06 * current * current
    tau_s = THERMAL_CAPACITY_J_PER_C / config.cooling_k

    def analytic(t: float) -> float:
        return config.ambient_temp_c + heat / config.cooling_k * (1.0 - math.exp(-t / tau_s))

    power = PowerModel(config)
    assert power.temperature_c == config.ambient_temp_c
    checkpoints = {1000, 2000, 3000}
    warn_tick = derate_tick = None
    for tick in range(1, 3001):
        power.integrate(current_a=current)
        if tick in checkpoints:
            assert power.temperature_c == pytest.approx(analytic(tick * DT), abs=1e-9)
        if warn_tick is None and power.temp_warn_latched:
            warn_tick = tick
        if derate_tick is None and power.derate_latched:
            derate_tick = tick
    assert warn_tick is not None and derate_tick is not None
    assert warn_tick * DT == pytest.approx(17.45, abs=0.1)
    assert derate_tick * DT == pytest.approx(25.12, abs=0.1)
    assert power.temp_warn_latched is True
    assert power.derate_latched is True
    assert power.derate == pytest.approx(0.72)
    assert power.derate_latched is True
    assert power.temperature_c > config.derate_temp_c

    # Below 60 C the warning may latch while derate stays at 1.0.
    below = PowerModel(config)
    for _ in range(2000):
        below.integrate(current_a=current)
    assert below.temperature_c == pytest.approx(analytic(20.0), abs=1e-9)
    assert below.temp_warn_latched is True
    assert below.derate_latched is False
    assert below.derate == 1.0

    # Derate is latched even after the pack cools back below the threshold.
    for _ in range(3000):
        power.integrate(current_a=0.0)
    assert power.temperature_c < config.temp_warn_c
    assert power.derate_latched is True
    assert power.derate == pytest.approx(0.72)


def test_low_battery_latch_and_soc_clamp() -> None:
    power = PowerModel(SensorConfig(initial_battery_pct=14.5, low_battery_pct=14.0))
    assert power.low_battery_latched is False
    for _ in range(2000):
        power.integrate(current_a=2.0)
    expected = 14.5 - 2.0 * 20.0 / (1.5 * 3600.0) * 100.0
    assert power.soc_pct == pytest.approx(expected, abs=1e-9)
    assert power.low_battery_latched is True
    assert power.soc_pct <= 14.0

    empty = PowerModel(SensorConfig(initial_battery_pct=0.5))
    for _ in range(1000):
        empty.integrate(current_a=20.0)
    assert empty.soc_pct == 0.0
    assert empty.voltage_v >= 9.0


def test_sensor_config_validation() -> None:
    with pytest.raises(ValueError):
        SensorConfig(lidar_drop_rate=-0.1)
    with pytest.raises(ValueError):
        SensorConfig(lidar_drop_rate=1.1)
    with pytest.raises(ValueError):
        SensorConfig(lidar_spike_probability=1.5)
    with pytest.raises(ValueError):
        SensorConfig(lidar_noise_sigma_m=-0.001)
    with pytest.raises(ValueError):
        SensorConfig(cooling_k=0.0)
    with pytest.raises(ValueError):
        SensorConfig(initial_battery_pct=101.0)
    with pytest.raises(ValueError):
        SensorConfig(battery_internal_resistance_ohm=-1.0)
    with pytest.raises(ValueError):
        SensorConfig(battery_extra_load_a=-0.5)
    with pytest.raises(ValueError):
        SensorConfig(derate_factor=0.0)
    with pytest.raises(ValueError):
        SensorConfig(encoder_noise_std_rad_s=-0.01)
    with pytest.raises(ValueError):
        SensorConfig(front_sector_deg=0.0)


def _sensor_trace(
    seed: int,
) -> tuple[list[dict[str, object]], list[dict[str, object]], dict[str, object]]:
    arena = Arena(circles=[CircleShape(center_x=0.8, center_y=-0.3, radius_m=0.33)])
    lidar = LidarModel(
        arena,
        SensorConfig(
            lidar_drop_rate=0.24,
            lidar_noise_sigma_m=0.055,
            lidar_spike_probability=0.035,
            imu_bias_max_rad_s=0.055,
            battery_extra_load_a=4.2,
        ),
    )
    imu = ImuModel(SensorConfig(imu_bias_max_rad_s=0.055, imu_bias_ramp_end_s=55.0))
    power = PowerModel(SensorConfig(battery_extra_load_a=4.2))
    rng = np.random.default_rng(seed)
    scans: list[dict[str, object]] = []
    imu_samples: list[dict[str, object]] = []
    battery: dict[str, object] = {}
    for tick in range(300):
        t = tick * DT
        if tick % 5 == 0:
            reading = imu.sample(t, 0.4, 0.2, 0.5, rng)
            imu_samples.append(reading.model_dump())
            power.sample_current(rng, 0.4, 0.2, 0.5)
        power.integrate()
        if tick % 10 == 0:
            scans.append(lidar.scan((0.0, 0.0, 0.0), rng).model_dump())
        if tick % 5 == 0:
            battery = power.battery_data().model_dump()
    return scans, imu_samples, battery


def test_sensor_streams_deterministic_with_same_seed() -> None:
    scans_a, imu_a, battery_a = _sensor_trace(123)
    scans_b, imu_b, battery_b = _sensor_trace(123)
    scans_c, imu_c, battery_c = _sensor_trace(124)
    assert scans_a == scans_b
    assert imu_a == imu_b
    assert battery_a == battery_b
    assert scans_a != scans_c or imu_a != imu_c or battery_a != battery_c


def test_telemetry_rng_draw_order_matches_blueprint() -> None:
    seed = 2026
    arena = Arena(circles=[CircleShape(2.0, 0.0, 0.4)])
    sensor_config = SensorConfig(lidar_noise_sigma_m=0.006)
    lidar = LidarModel(arena, sensor_config)
    imu = ImuModel(SensorConfig())
    power = PowerModel(SensorConfig())
    physics = PhysicsModel(PhysicsConfig(), start_pose=(0.0, 0.0, 0.0))
    rng = np.random.default_rng(seed)

    def pre_draw(generator: np.random.Generator) -> None:
        power.sample_current(
            generator,
            physics.state.v_true,
            physics.state.omega_true,
            physics.state.accel_true,
        )

    physics.step(0.55, 0.2, rng, telemetry_pre_draw=pre_draw)
    power.integrate()
    state = physics.state
    imu_data = imu.sample(0.0, state.v_true, state.omega_true, state.accel_true, rng)
    scan = lidar.scan(state.true_pose, rng)

    manual = np.random.default_rng(seed)
    manual.normal()  # AR(1) yaw disturbance draw (no slip zone draws)
    battery_noise = float(manual.normal(0.0, 0.03))
    obs_x = float(manual.normal())
    obs_y = float(manual.normal())
    obs_theta = float(manual.normal())
    enc_left = float(manual.normal())
    enc_right = float(manual.normal())
    imu_ax = float(manual.normal(0.0, 0.05))
    imu_ay = float(manual.normal(0.0, 0.05))
    imu_yaw = float(manual.normal(0.0, 0.008))
    drop_uniform = float(manual.random())
    assert drop_uniform >= sensor_config.lidar_drop_rate
    range_noise = manual.normal(0.0, sensor_config.lidar_noise_sigma_m, LIDAR_RAYS)

    expected_current = max(
        0.0,
        0.5
        + 2.4 * abs(state.v_true)
        + 0.7 * abs(state.omega_true)
        + 1.5 * abs(state.accel_true)
        + battery_noise,
    )
    assert power.current_a == pytest.approx(expected_current, abs=1e-12)
    assert state.observed_pose.x == pytest.approx(state.true_pose.x + 0.008 * obs_x, abs=1e-12)
    assert state.observed_pose.y == pytest.approx(state.true_pose.y + 0.008 * obs_y, abs=1e-12)
    assert state.observed_pose.theta == pytest.approx(
        wrap_pi(state.true_pose.theta + 0.004 * obs_theta), abs=1e-12
    )
    assert state.encoder_left_rad_s == pytest.approx(
        state.wheel_left_rad_s + 0.012 * enc_left, abs=1e-12
    )
    assert state.encoder_right_rad_s == pytest.approx(
        state.wheel_right_rad_s + 0.012 * enc_right, abs=1e-12
    )
    assert imu_data.ax == round_half(state.accel_true + imu_ax, 4)
    assert imu_data.ay == round_half(state.v_true * state.omega_true + imu_ay, 4)
    assert imu_data.yawRate == round_half(state.omega_true + imu_yaw, 4)
    assert imu_data.bias == 0.0

    forward = sensor_config.lidar_mount_forward_m
    origin_x = state.true_pose.x + forward * math.cos(state.true_pose.theta)
    origin_y = state.true_pose.y + forward * math.sin(state.true_pose.theta)
    base_ranges = arena.raycast(origin_x, origin_y, state.true_pose.theta, include_perimeter=False)
    has_echo = base_ranges < LIDAR_RANGE_MAX_M
    assert has_echo.any() and not has_echo.all()
    noisy = np.where(has_echo, base_ranges + range_noise, LIDAR_RANGE_MAX_M)
    expected_ranges = np.round(np.clip(noisy, LIDAR_RANGE_MIN_M, LIDAR_RANGE_MAX_M), 3)
    assert np.allclose(scan.rangesM, expected_ranges.tolist(), atol=1e-12)
    assert rng.random() == manual.random()
    assert scan.valid is True
