"""Hosted guest isolation and bounded lifecycle in a disposable local app."""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from app import guest_workspaces as workspaces
from app.config import Settings
from app.main import create_app
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

ORIGIN = "https://wayfarer-guest-example.vercel.app"
ORIGIN_HEADER = {"Origin": ORIGIN}


@pytest.fixture
def hosted(tmp_path: Path):
    # If hosted startup touched the configured durable path, SQLite would reject this file.
    durable = tmp_path / "never-open-durable.db"
    initial = b"sentinel for an unrelated durable archive"
    durable.write_bytes(initial)
    app = create_app(
        Settings(
            database_path=durable,
            hosted_guest_enabled=True,
            hosted_frontend_origin=ORIGIN,
        )
    )
    with TestClient(app, base_url="https://testserver", follow_redirects=False) as client:
        yield client
    assert durable.read_bytes() == initial


def guest(client: TestClient) -> dict[str, str]:
    response = client.post("/api/access/session", headers=ORIGIN_HEADER)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    session = response.json()
    assert set(session) == {"token", "expiresAt"}
    return {**ORIGIN_HEADER, "Authorization": "Bearer " + session["token"]}


def ticket(client: TestClient, headers: dict[str, str]) -> list[str]:
    response = client.post("/api/access/ws-ticket", headers=headers)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    return ["wayfarer.v1", "wayfarer-ticket." + response.json()["ticket"]]


def ws_denied(client: TestClient, protocols=None, headers=None, *, secure=True) -> None:
    with (
        pytest.raises(WebSocketDisconnect) as blocked,
        client.websocket_connect(
            ("wss" if secure else "ws") + "://testserver/ws/live",
            subprotocols=protocols,
            headers=dict(headers or ORIGIN_HEADER),
        ),
    ):
        pytest.fail("Unauthorized socket connected")
    assert blocked.value.code == 1008


def start(client: TestClient, headers: dict[str, str], scenario: str = "nominal-patrol") -> str:
    response = client.post("/api/sim/start", json={"scenarioId": scenario}, headers=headers)
    assert response.status_code == 200
    return response.json()["run"]["id"]


def auth_status(client: TestClient, headers: dict[str, str]) -> dict:
    return client.get("/api/sim/status", headers=headers).raise_for_status().json()


def wait_for(predicate, timeout: float = 6.0) -> None:
    until = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() >= until:
            raise AssertionError("guest workspace did not clean up promptly")
        time.sleep(0.025)


@pytest.mark.parametrize(
    "config",
    [
        {"hosted_guest_enabled": True},
        {"hosted_frontend_origin": ORIGIN},
        *[
            {"hosted_guest_enabled": True, "hosted_frontend_origin": value}
            for value in (
                "*",
                "http://example.test",
                "https://example.test/",
                "https://user@example.test",
                "null",
            )
        ],
    ],
)
def test_hosted_config_requires_opt_in_and_exact_https_origin(config: dict) -> None:
    with pytest.raises(ValueError):
        Settings(**config)


def test_local_dashboard_and_websocket_remain_ungated(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(database_path=tmp_path / "local.db"))) as client:
        assert client.get("/api/scenarios").status_code == 200
        assert client.post("/api/access/session").status_code == 404
        assert client.get("/api/health").json()["engineRunning"] is False
        with client.websocket_connect("/ws/live") as ws:
            assert ws.accepted_subprotocol is None
            assert ws.receive_json()["type"] == "hello"


def test_guest_routes_need_secure_exact_origin_and_no_anonymous_data(hosted: TestClient) -> None:
    for method, path in [
        ("GET", "/api/scenarios"),
        ("GET", "/api/runs"),
        ("GET", "/api/sim/status"),
        ("GET", "/api/runs/nominal-patrol-abc123/export"),
        ("GET", "/api/runs/nominal-patrol-abc123/frames"),
        ("POST", "/api/sim/start"),
        ("POST", "/api/sim/restart"),
        ("DELETE", "/api/runs/nominal-patrol-abc123"),
    ]:
        r = hosted.request(method, path, headers=ORIGIN_HEADER)
        assert r.status_code == 401 and r.json()["error"]["code"] == "access_denied"
        assert r.headers["cache-control"] == "no-store"
    assert hosted.get("http://testserver/api/health").json() == {"status": "ok"}
    assert (
        hosted.post("http://testserver/api/access/session", headers=ORIGIN_HEADER).status_code
        == 403
    )
    assert (
        hosted.post(
            "/api/access/session", json={"unexpected": "payload"}, headers=ORIGIN_HEADER
        ).status_code
        == 400
    )
    headers = guest(hosted)
    for wrong in ("https://bad.test", ORIGIN + ".bad.test", "null", ""):
        r = hosted.get("/api/runs", headers={**headers, "Origin": wrong})
        assert r.status_code == 403 and "access-control-allow-origin" not in r.headers
    assert (
        hosted.get("/api/runs", headers={"Authorization": headers["Authorization"]}).status_code
        == 403
    )
    r = hosted.get("/api/runs", headers=headers)
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert r.headers["cache-control"] == "no-store"
    assert r.json() == []
    for hidden in ("/metrics", "/openapi.json", "/docs", "/", "/index.html"):
        assert hosted.get(hidden).status_code == 404
    allowed = hosted.options(
        "/api/access/ws-ticket",
        headers={
            **ORIGIN_HEADER,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )
    assert allowed.status_code == 200
    assert allowed.headers["access-control-allow-origin"] == ORIGIN
    assert "access-control-allow-credentials" not in allowed.headers


def test_two_guests_own_distinct_engines_socket_streams_and_archives(hosted: TestClient) -> None:
    a, b = guest(hosted), guest(hosted)
    assert a["Authorization"] != b["Authorization"]
    proto_a, proto_b = ticket(hosted, a), ticket(hosted, b)
    with (
        hosted.websocket_connect(
            "wss://testserver/ws/live", headers=dict(ORIGIN_HEADER), subprotocols=proto_a
        ) as wa,
        hosted.websocket_connect(
            "wss://testserver/ws/live", headers=dict(ORIGIN_HEADER), subprotocols=proto_b
        ) as wb,
    ):
        assert wa.accepted_subprotocol == wb.accepted_subprotocol == "wayfarer.v1"
        assert wa.receive_json()["activeRun"] is None
        assert wb.receive_json()["activeRun"] is None
        run_a = start(hosted, a)
        assert wa.receive_json()["run"]["id"] == run_a
        assert not auth_status(hosted, b)["running"]
        run_b = start(hosted, b, "wheel-slip")
        assert wb.receive_json()["run"]["id"] == run_b
        assert run_a != run_b
        assert auth_status(hosted, a)["runId"] == run_a
        bad_restart = hosted.post("/api/sim/restart", headers=b, json={"runId": run_a})
        assert bad_restart.status_code == 409
        assert auth_status(hosted, b)["runId"] == run_b

        assert hosted.post("/api/sim/stop", headers=a).json()["runId"] == run_a
        assert auth_status(hosted, b)["runId"] == run_b
        assert hosted.get("/api/runs", headers=b).json() == []
        assert [entry["id"] for entry in hosted.get("/api/runs", headers=a).json()] == [run_a]
        for suffix in ("", "/frames", "/export"):
            assert hosted.get(f"/api/runs/{run_a}{suffix}", headers=b).status_code == 404
        assert hosted.delete(f"/api/runs/{run_a}", headers=b).status_code == 404
        owner_frames = hosted.get(f"/api/runs/{run_a}/frames", headers=a)
        assert owner_frames.status_code == 200
        assert owner_frames.headers["cache-control"] == "no-store"
        assert owner_frames.json()["runId"] == run_a
        assert all(frame["runId"] == run_a for frame in owner_frames.json()["frames"])
        assert hosted.get(f"/api/runs/{run_a}/export", headers=a).json()["run"]["id"] == run_a
        assert hosted.delete(f"/api/runs/{run_a}", headers=a).status_code == 204
        assert hosted.get(f"/api/runs/{run_a}", headers=a).status_code == 404


def test_resource_caps_and_cleanup_never_block_reads(
    hosted: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workspaces, "monotonic", lambda: 10.0)
    monkeypatch.setattr(workspaces, "MAX_WORKSPACES", 2)
    monkeypatch.setattr(workspaces, "MAX_ACTIVE_SIMULATORS", 1)
    monkeypatch.setattr(workspaces, "MAX_ATTEMPTS_PER_WORKSPACE", 1)
    a, b = guest(hosted), guest(hosted)
    capacity = hosted.post("/api/access/session", headers=ORIGIN_HEADER)
    assert capacity.status_code == 429 and capacity.json()["error"]["code"] == "capacity_reached"
    run = start(hosted, a)
    capped = hosted.post("/api/sim/start", headers=b, json={"scenarioId": "nominal-patrol"})
    assert capped.status_code == 429 and capped.json()["error"]["code"] == "capacity_reached"
    assert not auth_status(hosted, b)["running"]
    capped_restart = hosted.post("/api/sim/restart", headers=a, json={"runId": run})
    assert (
        capped_restart.status_code == 429
        and capped_restart.json()["error"]["code"] == "guest_run_limit"
    )
    assert hosted.post("/api/sim/stop", headers=a).status_code == 200
    assert hosted.get(f"/api/runs/{run}/export", headers=a).status_code == 200
    start(hosted, b)

    registry = hosted.app.state.guest_registry
    path_a = next(iter(registry._guests.values())).directory.name
    assert Path(path_a).is_dir()
    assert hosted.post("/api/access/logout", headers=a).status_code == 204
    assert hosted.get("/api/runs", headers=a).status_code == 401
    wait_for(lambda: not Path(path_a).exists())
    replacement = guest(hosted)
    assert hosted.get("/api/runs", headers=replacement).json() == []
    assert auth_status(hosted, b)["running"]


def test_ws_single_use_exact_origin_revocation_and_detached_expiry(
    hosted: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = [0.0]
    monkeypatch.setattr(workspaces, "monotonic", lambda: fake[0])
    monkeypatch.setattr(workspaces, "TICKET_SECONDS", 5)
    owner = guest(hosted)
    used, pending = ticket(hosted, owner), ticket(hosted, owner)
    ws_denied(hosted)
    ws_denied(hosted, used, {"Origin": "https://other.test"})
    ws_denied(hosted, used, secure=False)
    with hosted.websocket_connect(
        "wss://testserver/ws/live", headers=dict(ORIGIN_HEADER), subprotocols=used
    ) as ws:
        assert ws.accepted_subprotocol == "wayfarer.v1"
        assert ws.receive_json()["type"] == "hello"
        ws_denied(hosted, used)
        assert hosted.post("/api/access/logout", headers=owner).status_code == 204
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 1008
    ws_denied(hosted, pending)

    unused = guest(hosted)
    expired_ticket = ticket(hosted, unused)
    fake[0] = workspaces.TICKET_SECONDS + 0.1
    ws_denied(hosted, expired_ticket)
    fake[0] = max(workspaces.TICKET_SECONDS, workspaces.UNCLAIMED_SECONDS) + 0.1
    assert hosted.get("/api/runs", headers=unused).status_code == 401


def test_same_peer_can_reclaim_an_empty_abandoned_refresh_at_capacity(
    hosted: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = [0.0]
    monkeypatch.setattr(workspaces, "monotonic", lambda: fake[0])
    monkeypatch.setattr(workspaces, "MAX_WORKSPACES", 1)
    abandoned = guest(hosted)
    fake[0] = 2.0
    replacement = guest(hosted)
    assert hosted.get("/api/runs", headers=abandoned).status_code == 401
    assert hosted.get("/api/runs", headers=replacement).json() == []

    start(hosted, replacement)
    fake[0] = 4.0
    # Reclaiming a real simulation is prohibited, even when the source matches.
    rejected = hosted.post("/api/access/session", headers=ORIGIN_HEADER)
    assert rejected.status_code == 429
    assert auth_status(hosted, replacement)["running"]


def test_idle_socket_does_not_extend_workspace_expiry(
    hosted: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = [0.0]
    monkeypatch.setattr(workspaces, "monotonic", lambda: fake[0])
    owner = guest(hosted)
    proto = ticket(hosted, owner)
    with hosted.websocket_connect(
        "wss://testserver/ws/live", headers=dict(ORIGIN_HEADER), subprotocols=proto
    ) as ws:
        assert ws.receive_json()["type"] == "hello"
        fake[0] = workspaces.IDLE_SECONDS + 0.1
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 1008
    assert hosted.get("/api/runs", headers=owner).status_code == 401
