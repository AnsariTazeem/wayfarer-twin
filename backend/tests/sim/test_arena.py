"""Unit and performance tests for the vectorised arena raycast."""

from __future__ import annotations

import math
import time

import numpy as np
import pytest
from app.schemas.telemetry import LIDAR_RANGE_MAX_M, LIDAR_RANGE_MIN_M, LIDAR_RAYS
from app.sim.arena import (
    FOV_RAD,
    FRONT_RAY_INDEX,
    RAY_OFFSETS_RAD,
    Arena,
    CircleShape,
    OrientedBox,
)
from app.sim.catalogue import resolve_world


def _box_entry(ox: float, oy: float, heading: float, angle: float, box: OrientedBox) -> float:
    dx, dy = math.cos(angle), math.sin(angle)
    cos_r = math.cos(box.rotation_rad)
    sin_r = math.sin(box.rotation_rad)
    rx = ox - box.center_x
    ry = oy - box.center_y
    lx = rx * cos_r + ry * sin_r
    ly = -rx * sin_r + ry * cos_r
    ldx = dx * cos_r + dy * sin_r
    ldy = -dx * sin_r + dy * cos_r
    half_w = box.width_m / 2.0
    half_d = box.depth_m / 2.0
    tx1, tx2 = (-half_w - lx) / ldx, (half_w - lx) / ldx
    ty1, ty2 = (-half_d - ly) / ldy, (half_d - ly) / ldy
    t_enter = max(min(tx1, tx2), min(ty1, ty2))
    t_exit = min(max(tx1, tx2), max(ty1, ty2))
    assert t_enter <= t_exit and t_exit > 0.0
    return t_enter


FRONT_OFFSET = float(RAY_OFFSETS_RAD[FRONT_RAY_INDEX])


def _front_heading(world_angle: float) -> float:
    """Heading whose index-120 ray points along ``world_angle``."""
    return world_angle - FRONT_OFFSET


def test_raycast_front_ray_hits_wall_or_clamps_to_max_range() -> None:
    arena = Arena()
    ranges = arena.raycast(0.0, 0.0, 0.0)
    assert ranges.shape == (LIDAR_RAYS,)
    assert ranges[FRONT_RAY_INDEX] == LIDAR_RANGE_MAX_M

    # From x = -5 halfway west: the west wall is 1.85 m away.
    west = arena.raycast(-5.0, 0.0, _front_heading(math.pi))
    assert west[FRONT_RAY_INDEX] == pytest.approx(1.85, abs=1e-9)
    # Facing east from x = -5 hits the east wall at 11.85 m -> clamped to 6.5.
    east = arena.raycast(-5.0, 0.0, 0.0)
    assert east[FRONT_RAY_INDEX] == LIDAR_RANGE_MAX_M

    # A ray parallel to the wall still hits the perpendicular wall correctly.
    north = arena.raycast(0.0, 0.0, _front_heading(math.pi / 2.0))
    assert north[FRONT_RAY_INDEX] == pytest.approx(4.35, abs=1e-9)


def test_raycast_circle_known_distance_and_max_range() -> None:
    arena = Arena(circles=[CircleShape(center_x=2.0, center_y=0.0, radius_m=0.4)])
    ranges = arena.raycast(0.0, 0.0, _front_heading(0.0))
    assert ranges[FRONT_RAY_INDEX] == pytest.approx(1.6, abs=1e-9)
    # Facing away from the circle: it is outside the 270 degree FOV, and the
    # open floor clamps at the maximum range.
    behind = arena.raycast(0.0, 0.0, _front_heading(math.pi))
    assert float(behind[FRONT_RAY_INDEX]) == LIDAR_RANGE_MAX_M
    assert float(np.max(behind)) == LIDAR_RANGE_MAX_M
    assert float(np.min(ranges)) >= LIDAR_RANGE_MIN_M
    assert float(np.max(ranges)) <= LIDAR_RANGE_MAX_M


def test_raycast_oriented_box_rotation_matches_analytic() -> None:
    aligned = OrientedBox(center_x=2.0, center_y=0.0, width_m=0.8, depth_m=0.4, rotation_rad=0.0)
    arena = Arena(boxes=[aligned])
    ranges = arena.raycast(0.0, 0.0, _front_heading(0.0))
    assert ranges[FRONT_RAY_INDEX] == pytest.approx(1.6, abs=1e-9)

    rotated = OrientedBox(
        center_x=2.0,
        center_y=0.0,
        width_m=0.8,
        depth_m=0.4,
        rotation_rad=math.pi / 2.0,
    )
    rotated_ranges = Arena(boxes=[rotated]).raycast(0.0, 0.0, _front_heading(0.0))
    # Rotating 90 degrees puts the 0.4 m depth along the x axis.
    assert rotated_ranges[FRONT_RAY_INDEX] == pytest.approx(1.8, abs=1e-9)

    oblique = OrientedBox(
        center_x=2.0,
        center_y=0.0,
        width_m=1.0,
        depth_m=0.4,
        rotation_rad=math.radians(30.0),
    )
    oblique_arena = Arena(boxes=[oblique])
    heading = _front_heading(0.0)
    angle = heading + FRONT_OFFSET
    hit = oblique_arena.raycast(0.0, 0.0, heading)[FRONT_RAY_INDEX]
    expected = _box_entry(0.0, 0.0, heading, angle, oblique)
    assert hit == pytest.approx(min(expected, LIDAR_RANGE_MAX_M), abs=1e-9)


def test_ray_angles_order_and_symmetry() -> None:
    expected_offsets = -3.0 * math.pi / 4.0 + np.arange(LIDAR_RAYS) * (
        1.5 * math.pi / (LIDAR_RAYS - 1)
    )
    assert np.allclose(RAY_OFFSETS_RAD, expected_offsets, atol=1e-15)
    assert float(RAY_OFFSETS_RAD[0]) == pytest.approx(-3.0 * math.pi / 4.0, abs=1e-12)
    assert float(RAY_OFFSETS_RAD[FRONT_RAY_INDEX]) == pytest.approx(
        -3.0 * math.pi / 4.0 + FRONT_RAY_INDEX * (1.5 * math.pi / (LIDAR_RAYS - 1)),
        abs=1e-12,
    )
    # Inclusive endpoints over 239 intervals put the centre pair +/-0.565 deg
    # around straight ahead; rays 119 and 120 straddle the heading.
    assert float(RAY_OFFSETS_RAD[119]) == pytest.approx(-0.009858554, abs=1e-6)
    assert float(RAY_OFFSETS_RAD[120]) == pytest.approx(0.009858554, abs=1e-6)
    assert float(RAY_OFFSETS_RAD[119] + RAY_OFFSETS_RAD[120]) == pytest.approx(0.0, abs=1e-12)
    assert float(RAY_OFFSETS_RAD[239]) == pytest.approx(3.0 * math.pi / 4.0, abs=1e-12)
    assert float(FOV_RAD) == pytest.approx(1.5 * math.pi)
    assert np.all(np.diff(RAY_OFFSETS_RAD) > 0.0)

    heading = 0.42
    angles = heading + RAY_OFFSETS_RAD
    assert angles[0] == pytest.approx(heading - 3.0 * math.pi / 4.0, abs=1e-12)
    assert angles[119] < heading < angles[120]
    assert float(angles[120] - heading) == pytest.approx(FRONT_OFFSET, abs=1e-12)
    assert angles[239] == pytest.approx(heading + 3.0 * math.pi / 4.0, abs=1e-12)

    # Put a small circle on specific rays: the matching ray sees it first.
    for index in (0, 35, 120, 200, 239):
        phi = heading + float(RAY_OFFSETS_RAD[index])
        circle = CircleShape(
            center_x=2.5 * math.cos(phi),
            center_y=2.5 * math.sin(phi),
            radius_m=0.12,
        )
        ranges = Arena(circles=[circle]).raycast(0.0, 0.0, heading)
        assert ranges[index] == pytest.approx(2.38, abs=1e-9)


def test_from_world_loads_catalogue_geometry() -> None:
    world = resolve_world("nominal-patrol")
    arena = Arena.from_world(world)
    assert len(arena.boxes) == 4
    assert len(arena.circles) == 3
    assert arena.half_width_m == pytest.approx(6.85)
    assert arena.half_depth_m == pytest.approx(4.35)

    # support-pillar circle (0.6, -0.5, r=0.4) approached from the west.
    ranges = arena.raycast(-0.5, -0.5, _front_heading(0.0))
    assert ranges[FRONT_RAY_INDEX] == pytest.approx(1.1 - 0.4, abs=1e-9)

    # The rotated crate-stack is hit on a heading toward its centre.
    target = (2.0, 0.4)
    origin = (-1.0, 0.4)
    angle = math.atan2(target[1] - origin[1], target[0] - origin[0])
    heading = _front_heading(angle)
    box = arena.boxes[0]
    expected = _box_entry(origin[0], origin[1], heading, angle, box)
    assert arena.raycast(origin[0], origin[1], heading)[FRONT_RAY_INDEX] == pytest.approx(
        expected, abs=1e-9
    )

    # Blocked-route's fallen crate lives in features and is passed explicitly.
    blocked_world = resolve_world("blocked-route")
    blocked = Arena.from_world(blocked_world)
    assert len(blocked.boxes) == 4
    extra = OrientedBox(
        center_x=0.75,
        center_y=-2.98,
        width_m=0.55,
        depth_m=0.55,
        rotation_rad=math.radians(25.0),
    )
    heading = _front_heading(0.0)
    without = blocked.raycast(-1.0, -2.98, heading)[FRONT_RAY_INDEX]
    with_crate = blocked.raycast(-1.0, -2.98, heading, extra_boxes=[extra])[FRONT_RAY_INDEX]
    assert with_crate < without
    expected_crate = _box_entry(-1.0, -2.98, heading, 0.0, extra)
    assert with_crate == pytest.approx(expected_crate, abs=1e-9)
    assert 1.3 < with_crate < 1.6


def test_dynamic_box_type_is_validated() -> None:
    arena = Arena()
    with pytest.raises(TypeError):
        arena.raycast(0.0, 0.0, 0.0, extra_boxes=[CircleShape(1.0, 0.0, 0.1)])  # type: ignore[list-item]


def test_invalid_arena_dimensions_rejected() -> None:
    with pytest.raises(ValueError):
        Arena(half_width_m=0.0)
    with pytest.raises(ValueError):
        Arena(half_depth_m=-1.0)


def test_raycast_under_1_5ms() -> None:
    arena = Arena.from_world(resolve_world("aggressive-courier"))
    origins = [(i * 0.11 - 1.0, i * 0.07 - 0.5, i * 0.13) for i in range(200)]
    # Warm up NumPy and caches before timing.
    for ox, oy, heading in origins[:20]:
        arena.raycast(ox, oy, heading)
    start = time.perf_counter()
    for ox, oy, heading in origins:
        arena.raycast(ox, oy, heading)
    elapsed_ms = (time.perf_counter() - start) * 1000.0
    mean_ms = elapsed_ms / len(origins)
    assert mean_ms <= 1.5, f"mean raycast took {mean_ms:.3f} ms"
