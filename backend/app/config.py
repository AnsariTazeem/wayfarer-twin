"""Runtime configuration for the Wayfarer Twin service."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

MIN_SPEED = 0.5
MAX_SPEED = 4.0
DEFAULT_STATIC_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"
DEFAULT_ALLOWED_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")


@dataclass(frozen=True)
class Settings:
    """Service settings, overridable from the environment."""

    database_path: Path = Path("./data/wayfarer.db")
    sim_speed_default: float = 1.0
    static_dir: Path | None = DEFAULT_STATIC_DIR
    allowed_origins: tuple[str, ...] = DEFAULT_ALLOWED_ORIGINS
    metrics_enabled: bool = True

    def __post_init__(self) -> None:
        if not MIN_SPEED <= self.sim_speed_default <= MAX_SPEED:
            raise ValueError(f"sim_speed_default must be between {MIN_SPEED} and {MAX_SPEED}")

    @classmethod
    def from_env(cls) -> Settings:
        env = os.environ
        static_dir = env.get("STATIC_DIR", str(DEFAULT_STATIC_DIR)).strip()
        origins = env.get("ALLOWED_ORIGINS", ",".join(DEFAULT_ALLOWED_ORIGINS))
        raw_metrics = env.get("METRICS_ENABLED", "true").strip().lower()
        if raw_metrics not in {"true", "false", "1", "0"}:
            raise ValueError("METRICS_ENABLED must be true or false")
        return cls(
            metrics_enabled=raw_metrics in {"true", "1"},
            static_dir=Path(static_dir) if static_dir else None,
            allowed_origins=tuple(
                origin.strip() for origin in origins.split(",") if origin.strip()
            ),
            database_path=Path(env.get("DATABASE_PATH", "./data/wayfarer.db")),
            sim_speed_default=float(env.get("SIM_SPEED_DEFAULT", "1.0")),
        )
