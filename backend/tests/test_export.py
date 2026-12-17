"""Run archive and export API tests."""

from pathlib import Path

from app.config import Settings
from app.main import create_app
from app.schemas import ExportBundle
from fastapi.testclient import TestClient


def test_archive_download_matches_detail_and_frames(tmp_path: Path) -> None:
    app = create_app(Settings(database_path=tmp_path / "archive.db"))
    missing_id = "nominal-patrol-ffffff"
    with TestClient(app) as client:
        for method, suffix in (("GET", "/export"), ("DELETE", "")):
            missing = client.request(method, f"/api/runs/{missing_id}{suffix}")
            assert missing.status_code == 404
            assert missing.json()["error"]["code"] == "run_not_found"

        response = client.post("/api/sim/start", json={"scenarioId": "nominal-patrol"})
        response.raise_for_status()
        run_id = response.json()["run"]["id"]
        url = f"/api/runs/{run_id}"
        active = client.delete(url)
        assert active.status_code == 409
        assert active.json()["error"]["code"] == "run_active"

        client.post("/api/sim/stop").raise_for_status()
        export = client.get(f"{url}/export")
        export.raise_for_status()
        assert export.headers["content-type"] == "application/json"
        assert export.headers["content-disposition"] == (
            f'attachment; filename="wayfarer-run-{run_id}.json"'
        )
        bundle = ExportBundle.model_validate_json(export.content)
        assert bundle.formatVersion == "1.0"
        assert bundle.run.model_dump(mode="json") == client.get(url).json()
        assert [frame.model_dump(mode="json") for frame in bundle.frames] == client.get(
            f"{url}/frames"
        ).json()["frames"]

        deleted = client.delete(url)
        assert deleted.status_code == 204
        assert deleted.content == b""
        assert client.get("/api/runs").json() == []
        assert client.get(f"{url}/frames").status_code == 404
        assert client.get(f"{url}/export").status_code == 404
