from app.main import app
from fastapi.testclient import TestClient

client = TestClient(app)


def test_health_reports_idle_engine() -> None:
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "engineRunning": False, "runId": None}
