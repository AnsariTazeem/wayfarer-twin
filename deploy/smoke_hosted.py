"""Smoke-check a public Vercel/AWS guest deployment; never restart it."""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass, field
from http.client import HTTPException, HTTPSConnection
from ipaddress import IPv4Address
from ssl import SSLContext, create_default_context
from time import monotonic
from typing import Any
from urllib.parse import quote, urlsplit

from nginx.render_guest import VERCEL_ORIGIN
from smoke import SCENARIOS, expect_event, require
from websockets.exceptions import WebSocketException
from websockets.sync.client import ClientConnection, connect

LIVE_PROTOCOL = "wayfarer.v1"
ERRORS = (
    OSError,
    HTTPException,
    RuntimeError,
    ValueError,
    KeyError,
    TypeError,
    WebSocketException,
)


@dataclass(frozen=True)
class HostedTarget:
    frontend_origin: str
    backend_ip: str
    tls: SSLContext = field(default_factory=create_default_context)

    def request(
        self,
        path: str,
        method: str = "GET",
        *,
        token: str | None = None,
        payload: dict[str, Any] | None = None,
        expected: int = 200,
    ) -> tuple[Any, str]:
        headers = {"Origin": self.frontend_origin, "Accept": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if payload is not None:
            headers["Content-Type"] = "application/json"
        client = HTTPSConnection(self.backend_ip, timeout=15, context=self.tls)
        try:
            body = None if payload is None else json.dumps(payload)
            client.request(method, path, headers=headers, body=body)
            response = client.getresponse()
            require(
                response.status == expected, f"{method} {path}: HTTP {response.status}"
            )
            if path != "/api/health":
                require(
                    response.getheader("Access-Control-Allow-Origin")
                    == self.frontend_origin,
                    f"{path}: wrong frontend origin response",
                )
                require(
                    response.getheader("Cache-Control") == "no-store",
                    f"{path}: not no-store",
                )
            disposition = response.getheader("Content-Disposition", "")
            # A bounded fixture may return a large archive, but should not need more than 64 MiB.
            limit = 64 * 1024 * 1024
            raw = response.read(limit + 1)
            require(len(raw) <= limit, f"{path}: response exceeds smoke limit")
            return (json.loads(raw) if raw else None), disposition
        finally:
            client.close()

    def verify_endpoints(self) -> None:
        client = HTTPSConnection(
            urlsplit(self.frontend_origin).hostname, timeout=10, context=self.tls
        )
        try:
            client.request("GET", "/")
            response = client.getresponse()
            require(response.status == 200, f"Frontend: HTTP {response.status}")
            require(
                response.getheader("Content-Type", "").startswith("text/html")
                and response.read(1),
                "Frontend HTML not served",
            )
        finally:
            client.close()
        health, _ = self.request("/api/health")
        require(health == {"status": "ok"}, "Public health is not minimal/healthy")
        print(
            "Vercel HTML and AWS backend health: HTTPS 200 with trusted TLS.",
            flush=True,
        )

    def socket(self, token: str) -> ClientConnection:
        ticket, _ = self.request("/api/access/ws-ticket", "POST", token=token)
        return connect(
            f"wss://{self.backend_ip}/ws/live",
            ssl=self.tls,
            proxy=None,
            origin=self.frontend_origin,
            subprotocols=[LIVE_PROTOCOL, "wayfarer-ticket." + ticket["ticket"]],
            open_timeout=8,
        )


def validate_target(frontend_origin: str, backend_origin: str) -> HostedTarget:
    if VERCEL_ORIGIN.fullmatch(frontend_origin) is None:
        raise ValueError("use one exact https://project.vercel.app frontend origin")
    try:
        ip = IPv4Address(backend_origin.removeprefix("https://"))
    except ValueError:
        raise ValueError("use an exact HTTPS backend public IPv4 origin") from None
    if backend_origin != f"https://{ip}" or not ip.is_global or ip.is_multicast:
        raise ValueError("use an exact HTTPS backend public IPv4 origin")
    return HostedTarget(frontend_origin, str(ip))


def run_sample(
    target: HostedTarget, stream: ClientConnection, token: str, *, abort: bool
) -> str:
    started, _ = target.request(
        "/api/sim/start",
        "POST",
        token=token,
        payload={"scenarioId": "nominal-patrol", "seed": 12345, "speed": 4},
    )
    run_id = started["run"]["id"]
    deadline = monotonic() + 55
    expect_event(stream, "run_started", run_id, deadline=deadline)
    first = expect_event(stream, "frame", run_id, deadline=deadline)
    require(first["frame"]["seq"] == 0, "First frame is not sequence zero")
    if abort:
        stopped, _ = target.request("/api/sim/stop", "POST", token=token)
        require(
            stopped.get("runId") == run_id and stopped.get("ok"),
            "Stop did not confirm own run",
        )
    finished = expect_event(stream, "run_finished", run_id, deadline=deadline)
    status = "aborted" if abort else "completed"
    require(
        finished["run"]["status"] == status, f"WSS did not report the run as {status}"
    )
    print(f"WSS run_started, frame 0 and run_finished ({status}).", flush=True)
    return run_id


def exercise_guest(target: HostedTarget) -> None:
    session, _ = target.request("/api/access/session", "POST")
    token = session["token"]
    try:
        scenarios, _ = target.request("/api/scenarios", token=token)
        require(
            {item["id"] for item in scenarios} == SCENARIOS,
            "Scenario catalogue differs",
        )
        archive, _ = target.request("/api/runs", token=token)
        require(archive == [], "Fresh guest archive is not empty")
        with target.socket(token) as stream:
            require(stream.subprotocol == LIVE_PROTOCOL, "Unexpected WSS protocol")
            hello = json.loads(stream.recv(timeout=5))
            require(
                hello["type"] == "hello" and hello["activeRun"] is None,
                "Missing idle WSS hello",
            )
            print(
                "Approved Vercel origin, six scenarios, fresh archive and idle WSS hello.",
                flush=True,
            )
            completed = run_sample(target, stream, token, abort=False)
            aborted = run_sample(target, stream, token, abort=True)
            archive, _ = target.request("/api/runs", token=token)
            states = {run["id"]: run["status"] for run in archive}
            require(
                states == {completed: "completed", aborted: "aborted"},
                "Archive differs",
            )
            path = f"/api/runs/{quote(completed, safe='')}"
            detail, _ = target.request(path, token=token)
            replay, _ = target.request(f"{path}/frames", token=token)
            require(
                detail["status"] == "completed"
                and replay["runId"] == completed
                and len(replay["frames"]) > 1,
                "Completed run detail/replay is unavailable",
            )
            export, disposition = target.request(f"{path}/export", token=token)
            require(
                disposition.startswith("attachment;")
                and export["formatVersion"] == "1.0",
                "Export is not a v1.0 JSON attachment",
            )
            require(
                export["run"] == detail
                and isinstance(export["run"]["events"], list)
                and export["frames"] == replay["frames"],
                "Export does not match the saved detail, events and replay frames",
            )
            print(
                f"Guest archive, replay and JSON export passed ({len(replay['frames'])} frames).",
                flush=True,
            )
    finally:
        active_error = sys.exception()
        try:
            target.request("/api/access/logout", "POST", token=token, expected=204)
        except ERRORS:
            if active_error is None:
                raise RuntimeError(
                    "Synthetic guest logout was not confirmed; workspace expires"
                ) from None
            print(
                "Synthetic guest logout not confirmed; workspace expires automatically.",
                file=sys.stderr,
            )
        else:
            print(
                "Synthetic guest closed. No restart or persistent archive change.",
                flush=True,
            )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--frontend-origin", required=True, help="Exact deployed Vercel HTTPS origin"
    )
    parser.add_argument(
        "--backend-origin",
        required=True,
        help="Exact deployed HTTPS public IPv4 origin",
    )
    parser.add_argument(
        "--exercise-live",
        action="store_true",
        help="Explicitly create one disposable guest with a completed and an aborted attempt",
    )
    args = parser.parse_args()

    try:
        target = validate_target(args.frontend_origin, args.backend_origin)
    except ValueError as error:
        parser.error(str(error))
    try:
        target.verify_endpoints()
        if args.exercise_live:
            exercise_guest(target)
    except ERRORS as error:
        raise SystemExit(f"Hosted smoke failed: {error}") from None


if __name__ == "__main__":
    main()
