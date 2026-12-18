"""Verify an isolated loopback Wayfarer Twin instance without restarting it."""

from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPSConnection
from pathlib import Path
from ssl import SSLContext, create_default_context
from time import monotonic
from typing import Any
from urllib.parse import quote

from websockets.exceptions import WebSocketException
from websockets.sync.client import ClientConnection, connect

SCENARIOS = {
    "nominal-patrol",
    "wheel-slip",
    "blocked-route",
    "sensor-fault",
    "battery-thermal",
    "aggressive-courier",
}


@dataclass(frozen=True)
class Target:
    host: str
    port: int
    tls: SSLContext | None

    def http(self) -> HTTPConnection:
        if self.tls is not None:
            return HTTPSConnection(self.host, self.port, timeout=5, context=self.tls)
        return HTTPConnection(self.host, self.port, timeout=5)

    def socket(self) -> ClientConnection:
        url = f"{'wss' if self.tls else 'ws'}://{self.host}:{self.port}/ws/live"
        if self.tls:
            return connect(url, ssl=self.tls, proxy=None, open_timeout=5)
        return connect(url, proxy=None, open_timeout=5)


def require(check: bool, message: str) -> None:
    if not check:
        raise RuntimeError(message)


def request(
    target: Target, path: str, payload: dict[str, Any] | None = None
) -> tuple[bytes, dict[str, str]]:
    client = target.http()
    try:
        if payload is None:
            client.request("GET", path)
        else:
            client.request(
                "POST", path, body=json.dumps(payload), headers={"Content-Type": "application/json"}
            )
        response = client.getresponse()
        require(response.status == 200, f"{path} returned HTTP {response.status}")
        return response.read(), {key.lower(): value for key, value in response.getheaders()}
    finally:
        client.close()


def expect_event(
    stream: ClientConnection,
    kind: str,
    run_id: str,
    *,
    deadline: float,
) -> dict[str, Any]:
    while (remaining := deadline - monotonic()) > 0:
        message = json.loads(stream.recv(timeout=remaining))
        if message.get("type") == kind and (message.get("run") or {}).get("id") == run_id:
            return message
        if message.get("type") == "frame" and message.get("runId") == run_id and kind == "frame":
            return message
    raise TimeoutError(f"No {kind} for {run_id}")


def verify_read_only(target: Target) -> None:
    metadata, _ = request(target, "/api/health")
    health = json.loads(metadata)
    require(health["status"] == "ok", "Unhealthy service")

    index, headers = request(target, "/")
    require(
        headers.get("content-type", "").startswith("text/html") and bool(index), "SPA not served"
    )
    body, _ = request(target, "/api/scenarios")
    require({item["id"] for item in json.loads(body)} == SCENARIOS, "Scenario catalogue differs")

    with target.socket() as stream:
        require(json.loads(stream.recv(timeout=5))["type"] == "hello", "Missing WebSocket hello")
    transport = "HTTPS/WSS" if target.tls else "HTTP/WS"
    print(f"Local {transport} health, SPA, scenario catalogue, and WebSocket hello passed.")


def verify_archive(target: Target, run_id: str, *, export: bool) -> None:
    encoded = quote(run_id, safe="")
    metadata, _ = request(target, f"/api/runs/{encoded}")
    detail = json.loads(metadata)
    require(detail["id"] == run_id and detail["status"] == "completed", "Completed run unavailable")
    runs, _ = request(target, "/api/runs")
    require(
        any(item["id"] == run_id for item in json.loads(runs)), "Completed run absent from archive"
    )
    if export:
        body, headers = request(target, f"/api/runs/{encoded}/export")
        bundle = json.loads(body)
        require(
            "attachment" in headers.get("content-disposition", ""), "Export was not an attachment"
        )
        require(bundle["formatVersion"] == "1.0", "Unknown export version")
        require(
            bundle["run"]["id"] == run_id and bool(bundle["frames"]), "Export misses run frames"
        )
    print(f"Completed run available: {run_id}")


def run_nominal(target: Target, *, abort: bool) -> str:
    metadata, _ = request(target, "/api/health")
    require(not json.loads(metadata)["engineRunning"], "Refusing to interrupt an active run")
    with target.socket() as stream:
        hello = json.loads(stream.recv(timeout=5))
        require(hello["type"] == "hello" and hello["activeRun"] is None, "Engine is not idle")
        started, _ = request(target, "/api/sim/start", {"scenarioId": "nominal-patrol", "speed": 4})
        run_id = json.loads(started)["run"]["id"]
        deadline = monotonic() + 45
        expect_event(stream, "run_started", run_id, deadline=deadline)
        frame = expect_event(stream, "frame", run_id, deadline=deadline)
        require(frame["frame"]["seq"] == 0, "Initial frame sequence is not zero")

        if abort:
            stopped, _ = request(target, "/api/sim/stop", {})
            require(json.loads(stopped)["runId"] == run_id, "Unexpected run stopped")

        finished = expect_event(stream, "run_finished", run_id, deadline=deadline)
        status = "aborted" if abort else "completed"
        require(finished["run"]["status"] == status, f"Expected {status} run")
        persisted, _ = request(target, f"/api/runs/{quote(run_id, safe='')}")
        require(json.loads(persisted)["status"] == status, "Terminal run was not persisted")
        print(f"Live run {status} with stored terminal state: {run_id}")
        return run_id


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default=8000, type=int, help="Loopback port (default: 8000)")
    parser.add_argument(
        "--tls-ca", type=Path, help="Trust this private CA and use HTTPS/WSS at localhost"
    )
    operation = parser.add_mutually_exclusive_group()
    operation.add_argument(
        "--exercise-live", action="store_true", help="Create two runs in a dedicated test instance"
    )
    operation.add_argument(
        "--verify-archive", metavar="RUN_ID", help="Check saved run and export after restart"
    )
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    try:
        tls = create_default_context(cafile=str(args.tls_ca)) if args.tls_ca else None
        target = Target("localhost" if tls else "127.0.0.1", args.port, tls)
        verify_read_only(target)
        if args.exercise_live:
            completed = run_nominal(target, abort=False)
            verify_archive(target, completed, export=False)
            run_nominal(target, abort=True)
            print(f"After restart, recheck the completed run with --verify-archive {completed}")
        elif args.verify_archive:
            verify_archive(target, args.verify_archive, export=True)
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, WebSocketException) as exc:
        raise SystemExit(f"Smoke check failed: {exc}") from exc


if __name__ == "__main__":
    main()
