"""Runtime configuration for the Wayfarer Twin service."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

MIN_SPEED = 0.5
MAX_SPEED = 4.0


@dataclass(frozen=True)
class Settings:
    """Service settings, overridable from the environment."""

    database_path: Path = Path("./data/wayfarer.db")
    sim_speed_default: float = 1.0
    skeleton_duration_s: float = 5.0

    def __post_init__(self) -> None:
        if not MIN_SPEED <= self.sim_speed_default <= MAX_SPEED:
            raise ValueError(f"sim_speed_default must be between {MIN_SPEED} and {MAX_SPEED}")
        if self.skeleton_duration_s <= 0:
            raise ValueError("skeleton_duration_s must be positive")

    @classmethod
    def from_env(cls) -> Settings:
        env = os.environ
        return cls(
            database_path=Path(env.get("DATABASE_PATH", "./data/wayfarer.db")),
            sim_speed_default=float(env.get("SIM_SPEED_DEFAULT", "1.0")),
        )
