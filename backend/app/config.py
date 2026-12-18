"""Runtime configuration for the Wayfarer Twin service."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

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
    hosted_guest_enabled: bool = False
    hosted_frontend_origin: str | None = None

    def __post_init__(self) -> None:
        if not MIN_SPEED <= self.sim_speed_default <= MAX_SPEED:
            raise ValueError(f"sim_speed_default must be between {MIN_SPEED} and {MAX_SPEED}")

        configured = self.hosted_frontend_origin is not None
        if not self.hosted_guest_enabled:
            if configured:
                raise ValueError("Set HOSTED_GUEST_ENABLED=true to use hosted guest settings")
            return
        origin = self.hosted_frontend_origin or ""
        try:
            parts = urlsplit(origin)
            port = parts.port
            hostname = parts.hostname or ""
            canonical = "https://" + hostname + (f":{port}" if port and port != 443 else "")
            label = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
            valid = len(hostname) <= 253 and all(
                label.fullmatch(part) is not None for part in hostname.split(".")
            )
        except ValueError:
            canonical, valid = "", False
        if not valid or origin != canonical:
            raise ValueError("HOSTED_FRONTEND_ORIGIN must be one exact HTTPS origin")

    @classmethod
    def from_env(cls) -> Settings:
        env = os.environ
        static_dir = env.get("STATIC_DIR", str(DEFAULT_STATIC_DIR)).strip()
        origins = env.get("ALLOWED_ORIGINS", ",".join(DEFAULT_ALLOWED_ORIGINS))
        raw_metrics = env.get("METRICS_ENABLED", "true").strip().lower()
        if raw_metrics not in {"true", "false", "1", "0"}:
            raise ValueError("METRICS_ENABLED must be true or false")
        raw_hosted = env.get("HOSTED_GUEST_ENABLED", "false").strip().lower()
        if raw_hosted not in {"true", "false", "1", "0"}:
            raise ValueError("HOSTED_GUEST_ENABLED must be true or false")
        return cls(
            hosted_guest_enabled=raw_hosted in {"true", "1"},
            hosted_frontend_origin=env.get("HOSTED_FRONTEND_ORIGIN"),
            metrics_enabled=raw_metrics in {"true", "1"},
            static_dir=Path(static_dir) if static_dir else None,
            allowed_origins=tuple(
                origin.strip() for origin in origins.split(",") if origin.strip()
            ),
            database_path=Path(env.get("DATABASE_PATH", "./data/wayfarer.db")),
            sim_speed_default=float(env.get("SIM_SPEED_DEFAULT", "1.0")),
        )
