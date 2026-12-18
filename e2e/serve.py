"""Serve the built app on an owned loopback socket for browser QA."""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path
from socket import SO_REUSEADDR, SOL_SOCKET, socket
from threading import Thread

import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402


class QAServer(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets=sockets)
        if self.started:
            assert sockets
            print(f"WAYFARER_QA_READY {sockets[0].getsockname()[1]} {os.getpid()}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", type=Path, required=True)
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    scratch = args.scratch.resolve(strict=True)
    if not scratch.is_dir() or not scratch.name.startswith("wayfarer-e2e-"):
        parser.error("Only the dedicated scratch directory from verify.cjs is supported.")
    static = ROOT / "frontend" / "dist"
    if not (static / "index.html").is_file():
        parser.error("Build frontend/dist from the revision under test first.")
    app = create_app(
        Settings(
            database_path=scratch / "qa.sqlite",
            static_dir=static,
            sim_speed_default=4.0,
            allowed_origins=(),
        )
    )
    server = QAServer(uvicorn.Config(app, access_log=False, timeout_graceful_shutdown=5))

    def shutdown_from_parent() -> None:
        sys.stdin.readline()
        server.should_exit = True

    Thread(target=shutdown_from_parent, daemon=True).start()
    with socket() as listener:
        if sys.platform != "win32":
            listener.setsockopt(SOL_SOCKET, SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", args.port))
        asyncio.run(server.serve(sockets=[listener]))


if __name__ == "__main__":
    main()
