"""Arena geometry and vectorised 2D LiDAR raycasting.

The arena is a rectangular play area bounded by walls, with static oriented
boxes and cylinders from the world snapshot. Dynamic boxes can be passed per
scan so scenarios can activate obstacles over time. All rays in one scan are
cast together with NumPy; the result is the unobstructed distance along each
ray, clipped to the LiDAR range limits.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from app.schemas import BoxObstacle, CylinderObstacle, WorldSnapshot
from app.schemas.telemetry import LIDAR_RANGE_MAX_M, LIDAR_RANGE_MIN_M, LIDAR_RAYS

FOV_RAD = 1.5 * math.pi
RAY_OFFSETS_RAD = -0.75 * math.pi + np.arange(LIDAR_RAYS, dtype=np.float64) * (
    FOV_RAD / (LIDAR_RAYS - 1)
)
FRONT_RAY_INDEX = LIDAR_RAYS // 2
_EPS = 1e-12


@dataclass(frozen=True, slots=True)
class OrientedBox:
    """Axis-aligned box rotated by ``rotation_rad`` around its centre."""

    center_x: float
    center_y: float
    width_m: float
    depth_m: float
    rotation_rad: float = 0.0

    def cos_sin(self) -> tuple[float, float]:
        return math.cos(self.rotation_rad), math.sin(self.rotation_rad)


@dataclass(frozen=True, slots=True)
class CircleShape:
    """Circular obstacle in the arena plane."""

    center_x: float
    center_y: float
    radius_m: float


class Arena:
    """Static arena geometry with a vectorised raycast query."""

    def __init__(
        self,
        *,
        half_width_m: float = 6.85,
        half_depth_m: float = 4.35,
        boxes: Sequence[OrientedBox] = (),
        circles: Sequence[CircleShape] = (),
    ) -> None:
        if half_width_m <= 0.0 or half_depth_m <= 0.0:
            raise ValueError("arena half extents must be positive")
        self.half_width_m = half_width_m
        self.half_depth_m = half_depth_m
        self.boxes = tuple(boxes)
        self.circles = tuple(circles)
        # Precompute box frame trig values once; boxes are static per arena.
        self._box_frames = tuple(
            (
                box.center_x,
                box.center_y,
                box.width_m / 2.0,
                box.depth_m / 2.0,
                math.cos(box.rotation_rad),
                math.sin(box.rotation_rad),
            )
            for box in self.boxes
        )
        self._circle_arrays = (
            (
                np.array([circle.center_x for circle in self.circles], dtype=np.float64),
                np.array([circle.center_y for circle in self.circles], dtype=np.float64),
                np.array([circle.radius_m for circle in self.circles], dtype=np.float64),
            )
            if self.circles
            else None
        )

    @classmethod
    def from_world(cls, world: WorldSnapshot) -> Arena:
        """Build the static arena described by a world snapshot."""
        boxes: list[OrientedBox] = []
        circles: list[CircleShape] = []
        for obstacle in world.obstacles:
            if isinstance(obstacle, BoxObstacle):
                boxes.append(
                    OrientedBox(
                        center_x=obstacle.x,
                        center_y=obstacle.y,
                        width_m=obstacle.widthM,
                        depth_m=obstacle.depthM,
                        rotation_rad=math.radians(obstacle.rotationDeg),
                    )
                )
            elif isinstance(obstacle, CylinderObstacle):
                circles.append(
                    CircleShape(
                        center_x=obstacle.x,
                        center_y=obstacle.y,
                        radius_m=obstacle.radiusM,
                    )
                )
        return cls(
            half_width_m=world.arena.innerWidthM / 2.0,
            half_depth_m=world.arena.innerDepthM / 2.0,
            boxes=boxes,
            circles=circles,
        )

    def raycast(
        self,
        origin_x: float,
        origin_y: float,
        heading_rad: float,
        extra_boxes: Sequence[OrientedBox] = (),
        *,
        include_perimeter: bool = True,
    ) -> np.ndarray:
        """Cast bounded rays against obstacles and, optionally, the arena limits."""
        angles = heading_rad + RAY_OFFSETS_RAD
        dx = np.cos(angles)
        dy = np.sin(angles)

        if include_perimeter:
            # Walls: the origin is inside the inner rectangle, so the exit through
            # the boundary is the smallest positive slab distance.
            tx = np.where(
                np.abs(dx) > _EPS,
                ((np.where(dx > 0.0, self.half_width_m, -self.half_width_m)) - origin_x)
                / np.where(np.abs(dx) > _EPS, dx, _EPS),
                np.inf,
            )
            ty = np.where(
                np.abs(dy) > _EPS,
                ((np.where(dy > 0.0, self.half_depth_m, -self.half_depth_m)) - origin_y)
                / np.where(np.abs(dy) > _EPS, dy, _EPS),
                np.inf,
            )
            best = np.minimum(tx, ty)
        else:
            best = np.full_like(dx, LIDAR_RANGE_MAX_M)

        for cx, cy, half_w, half_d, cos_r, sin_r in self._box_frames:
            best = _clip_box(best, dx, dy, origin_x, origin_y, cx, cy, half_w, half_d, cos_r, sin_r)
        for box in extra_boxes:
            if not isinstance(box, OrientedBox):
                raise TypeError("extra_boxes must contain OrientedBox instances")
            cos_r, sin_r = box.cos_sin()
            best = _clip_box(
                best,
                dx,
                dy,
                origin_x,
                origin_y,
                box.center_x,
                box.center_y,
                box.width_m / 2.0,
                box.depth_m / 2.0,
                cos_r,
                sin_r,
            )
        if self._circle_arrays is not None:
            cxs, cys, radii = self._circle_arrays
            fx = origin_x - cxs[:, None]
            fy = origin_y - cys[:, None]
            b = 2.0 * (fx * dx[None, :] + fy * dy[None, :])
            cc = fx * fx + fy * fy - (radii * radii)[:, None]
            disc = b * b - 4.0 * cc
            ok = disc >= 0.0
            root = np.sqrt(np.where(ok, disc, 0.0))
            entry = (-b - root) / 2.0
            hits = np.where(ok & (entry > 1e-9), entry, np.inf)
            circle_best = hits.min(axis=0)
            best = np.minimum(best, circle_best)

        return np.clip(best, LIDAR_RANGE_MIN_M, LIDAR_RANGE_MAX_M)


def _clip_box(
    best: np.ndarray,
    dx: np.ndarray,
    dy: np.ndarray,
    origin_x: float,
    origin_y: float,
    center_x: float,
    center_y: float,
    half_w: float,
    half_d: float,
    cos_r: float,
    sin_r: float,
) -> np.ndarray:
    """Clip rays against one oriented box using a slab test."""
    rel_x = origin_x - center_x
    rel_y = origin_y - center_y
    local_x = rel_x * cos_r + rel_y * sin_r
    local_y = -rel_x * sin_r + rel_y * cos_r
    local_dx = dx * cos_r + dy * sin_r
    local_dy = -dx * sin_r + dy * cos_r
    safe_dx = np.where(np.abs(local_dx) > _EPS, local_dx, _EPS)
    safe_dy = np.where(np.abs(local_dy) > _EPS, local_dy, _EPS)
    t1_x = (-half_w - local_x) / safe_dx
    t2_x = (half_w - local_x) / safe_dx
    t1_y = (-half_d - local_y) / safe_dy
    t2_y = (half_d - local_y) / safe_dy
    t_min = np.maximum(np.minimum(t1_x, t2_x), np.minimum(t1_y, t2_y))
    t_max = np.minimum(np.maximum(t1_x, t2_x), np.maximum(t1_y, t2_y))
    hit = (t_max >= np.maximum(t_min, 0.0)) & (t_min > 1e-9)
    return np.where(hit & (t_min < best), t_min, best)


__all__ = [
    "FOV_RAD",
    "FRONT_RAY_INDEX",
    "RAY_OFFSETS_RAD",
    "Arena",
    "CircleShape",
    "OrientedBox",
]
