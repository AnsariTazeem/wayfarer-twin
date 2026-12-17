"""Waypoint controller shared by the actual rover and its reference twin.

The controller is pure and deterministic: it maps a pose, target waypoint and
mission flags to a commanded twist. The reference twin calls the same function
with ``hold=True`` so it waits at a waypoint when it arrives before the actual
rover advances the shared target index.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from app.sim.physics import PoseState, wrap_pi

FINAL_LEG_DISTANCE_M = 0.75
RETURNING_SPEED_FACTOR = 0.85
TWIN_HOLD_RADIUS_M = 0.08


@dataclass(frozen=True, slots=True)
class ControllerConfig:
    """Controller tuning values from the resolved scenario config."""

    cruise_speed_mps: float = 0.55
    max_speed_mps: float = 0.62
    max_omega_rad_s: float = 1.7
    turn_gain: float = 1.6
    pivot_threshold_rad: float = 0.55
    waypoint_tolerance_m: float = 0.16
    final_dock_tolerance_m: float = 0.065
    final_approach_max_speed_mps: float = 0.25
    twin_hold_radius_m: float = TWIN_HOLD_RADIUS_M

    def __post_init__(self) -> None:
        if self.cruise_speed_mps < 0.0 or self.max_speed_mps < 0.0:
            raise ValueError("speed limits must be non-negative")
        if self.max_omega_rad_s < 0.0 or self.turn_gain < 0.0:
            raise ValueError("angular limits must be non-negative")
        if self.pivot_threshold_rad < 0.0:
            raise ValueError("pivot_threshold_rad must be non-negative")
        if self.final_dock_tolerance_m <= 0.0 or self.twin_hold_radius_m <= 0.0:
            raise ValueError("hold tolerances must be positive")


@dataclass(frozen=True, slots=True)
class WaypointCommand:
    """Commanded body twist plus whether the reference twin is holding."""

    v: float
    omega: float
    holding: bool = False


def _clamp(value: float, limit: float) -> float:
    return max(-limit, min(limit, value))


def waypoint_command(
    pose: PoseState | tuple[float, float, float],
    waypoint: tuple[float, float],
    config: ControllerConfig,
    *,
    is_final: bool = False,
    returning: bool = False,
    blocked: bool = False,
    derate: float = 1.0,
    hold: bool = False,
) -> WaypointCommand:
    """Compute the waypoint-following command for ``pose`` and ``waypoint``."""
    x, y, theta = (pose.x, pose.y, pose.theta) if isinstance(pose, PoseState) else pose
    dx = waypoint[0] - x
    dy = waypoint[1] - y
    distance = math.hypot(dx, dy)

    if hold:
        hold_radius = config.final_dock_tolerance_m if is_final else config.twin_hold_radius_m
        if distance < hold_radius:
            return WaypointCommand(v=0.0, omega=0.0, holding=True)

    heading_error = wrap_pi(math.atan2(dy, dx) - theta)
    speed_cap = config.cruise_speed_mps * (RETURNING_SPEED_FACTOR if returning else 1.0)
    if is_final and distance <= FINAL_LEG_DISTANCE_M:
        speed_cap = min(speed_cap, config.final_approach_max_speed_mps)

    if abs(heading_error) > config.pivot_threshold_rad:
        v_cmd = 0.0
        omega_cmd = _clamp(config.turn_gain * heading_error, config.max_omega_rad_s)
    else:
        v_cmd = min(speed_cap, config.max_speed_mps) * max(0.25, math.cos(heading_error))
        omega_cmd = _clamp(config.turn_gain * heading_error, config.max_omega_rad_s)

    if blocked:
        v_cmd = 0.0
        omega_cmd = 0.0
    else:
        v_cmd *= derate
        omega_cmd *= derate

    return WaypointCommand(v=v_cmd, omega=omega_cmd, holding=False)


__all__ = [
    "FINAL_LEG_DISTANCE_M",
    "RETURNING_SPEED_FACTOR",
    "TWIN_HOLD_RADIUS_M",
    "ControllerConfig",
    "WaypointCommand",
    "waypoint_command",
]
