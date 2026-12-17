from pathlib import Path

from app.config import Settings
from app.main import create_app
from fastapi.testclient import TestClient


def test_health_reports_idle_engine(tmp_path: Path) -> None:
    application = create_app(Settings(database_path=tmp_path / "health.db"))

    with TestClient(application) as client:
        response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "engineRunning": False, "runId": None}
