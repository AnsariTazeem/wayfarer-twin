from fastapi import FastAPI

app = FastAPI(
    title="Wayfarer Twin",
    version="0.1.0",
    description="Digital twin dashboard for a simulated differential-drive rover.",
)


@app.get("/api/health")
async def health() -> dict[str, object]:
    """Liveness probe. The engine is idle until a scenario is started."""
    return {"status": "ok", "engineRunning": False, "runId": None}
