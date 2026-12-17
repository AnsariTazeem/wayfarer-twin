"""Monotonic clock mapping for the real-time simulation supervisor."""

from __future__ import annotations

from dataclasses import dataclass
from math import floor

from app.sim.physics import DT

MAX_CATCH_UP_TICKS = 25
REANCHOR_AFTER_TICKS = 250
_TICK_EPSILON = 1e-9


@dataclass
class SimulationClock:
    """Map wall time to fractional simulation ticks without advancing the model."""

    anchor_wall: float
    speed: float
    anchor_tick: float = 0.0

    def position(self, now: float) -> float:
        return self.anchor_tick + (now - self.anchor_wall) * self.speed / DT

    def change_speed(self, now: float, speed: float) -> None:
        # Keep any fractional tick already elapsed, even if no step was due.
        self.anchor_tick = self.position(now)
        self.anchor_wall = now
        self.speed = speed

    def due_tick(self, now: float) -> int:
        return floor(self.position(now) + _TICK_EPSILON)

    def reanchor_if_behind(self, now: float, next_tick: int) -> int:
        """Drop excessive wall debt, never skipping a simulation tick."""
        lag = self.due_tick(now) - next_tick
        if lag > REANCHOR_AFTER_TICKS:
            self.anchor_tick = next_tick
            self.anchor_wall = now
            return lag
        return 0

    def due_count(self, now: float, next_tick: int) -> int:
        """Return the number of whole steps to process this turn, including tick zero."""
        return max(0, min(MAX_CATCH_UP_TICKS, self.due_tick(now) - next_tick + 1))

    def time_until_tick(self, now: float, tick: int) -> float:
        return (tick - self.position(now)) * DT / self.speed
