from collections.abc import Iterator
from pathlib import Path

import pytest
from app.config import DEFAULT_ALLOWED_ORIGINS, DEFAULT_STATIC_DIR, Settings
from app.main import create_app
from fastapi.testclient import TestClient

INDEX = "<!doctype html><title>Wayfarer Twin</title>"
ASSET = "console.log('Wayfarer Twin');"


@pytest.fixture
def site(tmp_path: Path) -> Iterator[TestClient]:
    static_dir = tmp_path / "dist"
    (static_dir / "assets").mkdir(parents=True)
    (static_dir / "index.html").write_text(INDEX, encoding="utf-8")
    (static_dir / "assets" / "index-app.js").write_text(ASSET, encoding="utf-8")
    (static_dir / "robots.txt").write_text("User-agent: *", encoding="utf-8")
    with TestClient(
        create_app(Settings(database_path=tmp_path / "test.db", static_dir=static_dir))
    ) as client:
        yield client


@pytest.mark.parametrize("path", ["/", "/archive/nominal-patrol-001", "/api-guide"])
def test_frontend_navigation_serves_index(site: TestClient, path: str) -> None:
    response = site.get(path)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert response.text == INDEX
    head = site.head(path)
    assert head.status_code == 200
    assert head.content == b""


def test_actual_frontend_files_are_served(site: TestClient) -> None:
    asset = site.get("/assets/index-app.js")
    assert asset.status_code == 200
    assert "javascript" in asset.headers["content-type"]
    assert asset.text == ASSET
    assert site.get("/robots.txt").text == "User-agent: *"


@pytest.mark.parametrize(
    "path", ["/api", "/api/unknown", "/ws", "/ws/unknown", "/assets/no-file", "/missing.css"]
)
def test_missing_routes_and_assets_keep_json_not_found(site: TestClient, path: str) -> None:
    response = site.get(path)
    assert response.status_code == 404
    assert response.json() == {"error": {"code": "invalid_request", "message": "Not Found"}}


def test_frontend_does_not_mask_api_or_websocket_behavior(site: TestClient) -> None:
    assert site.get("/api/health").json()["status"] == "ok"
    response = site.post("/api/health")
    assert response.status_code == 405
    assert response.headers["allow"] == "GET"
    assert response.json() == {
        "error": {"code": "invalid_request", "message": "Method Not Allowed"}
    }
    assert site.post("/archive/example").status_code == 404

    with site.websocket_connect("/ws/live") as stream:
        assert stream.receive_json()["type"] == "hello"


def test_api_works_with_no_frontend_build(tmp_path: Path) -> None:
    settings = Settings(database_path=tmp_path / "test.db", static_dir=tmp_path / "unbuilt")
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/").status_code == 404


def test_browser_origins_and_static_path_come_from_env(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("STATIC_DIR", str(tmp_path / "web"))
    monkeypatch.setenv("ALLOWED_ORIGINS", "https://twin.example , ,https://preview.example")
    settings = Settings.from_env()
    assert settings.static_dir == tmp_path / "web"
    assert settings.allowed_origins == ("https://twin.example", "https://preview.example")
    monkeypatch.setenv("STATIC_DIR", "")
    monkeypatch.setenv("ALLOWED_ORIGINS", "")
    assert Settings.from_env().static_dir is None
    assert Settings.from_env().allowed_origins == ()
    monkeypatch.delenv("STATIC_DIR", raising=False)
    monkeypatch.delenv("ALLOWED_ORIGINS", raising=False)
    assert Settings.from_env().static_dir == DEFAULT_STATIC_DIR
    assert Settings.from_env().allowed_origins == DEFAULT_ALLOWED_ORIGINS


def test_cors_allows_only_configured_browser_origins(tmp_path: Path) -> None:
    origin = "https://twin.example"
    settings = Settings(
        database_path=tmp_path / "test.db", static_dir=None, allowed_origins=(origin,)
    )
    requested = {
        "Origin": origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Content-Type",
    }
    with TestClient(create_app(settings)) as client:
        allowed = client.options("/api/sim/start", headers=requested)
        assert allowed.status_code == 200
        assert allowed.headers["access-control-allow-origin"] == origin
        assert "access-control-allow-credentials" not in allowed.headers
        denied = client.options(
            "/api/sim/start", headers={**requested, "Origin": "https://example.org"}
        )
        assert denied.status_code == 400
        assert "access-control-allow-origin" not in denied.headers
        same_host = client.get("/api/health", headers={"Origin": origin})
        assert same_host.headers["access-control-allow-origin"] == origin
