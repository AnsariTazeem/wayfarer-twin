"""Prepare deterministic footage on a new, loopback-only demo instance."""

from __future__ import annotations

import argparse
import json
from http.client import HTTPConnection
from time import monotonic, sleep
from typing import Any

# Save Nominal Patrol last, so the canvas shortcut and an older archive run differ.
SCENARIOS = (
    "wheel-slip",
    "blocked-route",
    "sensor-fault",
    "battery-thermal",
    "aggressive-courier",
    "nominal-patrol",
)


def request(port: int, path: str, payload: dict[str, object] | None = None) -> Any:
    connection = HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        if payload is None:
            connection.request("GET", path)
        else:
            connection.request(
                "POST",
                path,
                body=json.dumps(payload),
                headers={"Content-Type": "application/json"},
            )
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError(f"{path} returned HTTP {response.status}")
        return json.loads(response.read())
    finally:
        connection.close()


def record(port: int) -> None:
    if request(port, "/api/sim/status")["running"] or request(port, "/api/runs"):
        raise RuntimeError("Use an idle demo instance with a new, empty database.")
    available = {scenario["id"] for scenario in request(port, "/api/scenarios")}
    if not set(SCENARIOS).issubset(available):
        raise RuntimeError("The local server does not have the complete scenario catalogue.")

    for scenario in SCENARIOS:
        if request(port, "/api/sim/status")["running"]:
            raise RuntimeError("Another run started. Stop recording and check the demo server.")
        run = request(port, "/api/sim/start", {"scenarioId": scenario, "speed": 4})["run"]
        run_id = run["id"]
        deadline = monotonic() + 150
        while monotonic() < deadline:
            rows = request(port, "/api/runs")
            saved = next((row for row in rows if row["id"] == run_id), None)
            if saved is not None:
                if saved["status"] != "completed":
                    raise RuntimeError(f"{scenario} did not complete: {saved['status']}")
                print(
                    f"{scenario}: {run_id} ({saved['durationS']:.2f} simulated seconds)", flush=True
                )
                break
            sleep(0.5)
        else:
            raise RuntimeError(f"Timed out waiting for the archive to save {run_id}.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8194, help="Port of the isolated demo server")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    try:
        record(args.port)
    except (OSError, RuntimeError, TypeError, ValueError, KeyError) as error:
        parser.exit(1, f"Could not prepare the demo: {error}\n")


if __name__ == "__main__":
    main()
