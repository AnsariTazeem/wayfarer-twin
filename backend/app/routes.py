"""REST API routes (contract v1.0, prefix /api)."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response

from app.database import Database, DeleteRunResult
from app.errors import ApiError
from app.guest_workspaces import GuestWorkspace
from app.schemas import (
    ErrorCode,
    ExportBundle,
    FramesResponse,
    HealthResponse,
    RestartRunRequest,
    RunDetail,
    RunListItem,
    ScenarioInfo,
    SimStartResponse,
    SimStatus,
    SimStopResponse,
    SpeedRequest,
    SpeedResponse,
    StartRunRequest,
    WorldSnapshot,
)
from app.sim.catalogue import base_world, list_scenarios
from app.sim.engine import RunEngine

router = APIRouter(prefix="/api")


def _guest_workspace(request: Request) -> GuestWorkspace | None:
    guest: GuestWorkspace | None = getattr(request.state, "guest_workspace", None)
    if guest is None and request.app.state.settings.hosted_guest_enabled:
        raise ApiError(401, ErrorCode.ACCESS_DENIED, "A temporary workspace is required")
    return guest


def _engine(request: Request) -> RunEngine:
    guest = _guest_workspace(request)
    engine: RunEngine = guest.engine if guest else request.app.state.engine
    return engine


def _database(request: Request) -> Database:
    guest = _guest_workspace(request)
    database: Database = guest.db if guest else request.app.state.db
    return database


@router.get("/health", response_model=HealthResponse)
async def health(request: Request) -> HealthResponse:
    status = _engine(request).status()
    return HealthResponse(status="ok", engineRunning=status.running, runId=status.runId)


@router.get("/world", response_model=WorldSnapshot)
async def world() -> WorldSnapshot:
    return base_world()


@router.get("/scenarios", response_model=list[ScenarioInfo])
async def scenarios() -> list[ScenarioInfo]:
    return list_scenarios()


@router.post("/sim/start", response_model=SimStartResponse)
async def sim_start(payload: StartRunRequest, request: Request) -> SimStartResponse:
    run = await _engine(request).start_run(payload.scenarioId, payload.seed, payload.speed)
    return SimStartResponse(run=run)


@router.post("/sim/restart", response_model=SimStartResponse)
async def sim_restart(payload: RestartRunRequest, request: Request) -> SimStartResponse:
    return SimStartResponse(run=await _engine(request).restart_run(payload.runId))


@router.post("/sim/stop", response_model=SimStopResponse)
async def sim_stop(request: Request) -> SimStopResponse:
    run_id = await _engine(request).stop_run()
    return SimStopResponse(ok=True, runId=run_id)


@router.post("/sim/speed", response_model=SpeedResponse)
async def sim_speed(payload: SpeedRequest, request: Request) -> SpeedResponse:
    speed = await _engine(request).set_speed(payload.speed)
    return SpeedResponse(speed=speed)


@router.get("/sim/status", response_model=SimStatus)
async def sim_status(request: Request) -> SimStatus:
    return _engine(request).status()


@router.get("/runs", response_model=list[RunListItem])
async def runs(request: Request) -> list[RunListItem]:
    return await _database(request).list_runs()


@router.get("/runs/{run_id}", response_model=RunDetail)
async def run_detail(run_id: str, request: Request) -> RunDetail:
    detail = await _database(request).get_run_detail(run_id)
    if detail is None:
        raise ApiError(404, ErrorCode.RUN_NOT_FOUND, f"Run '{run_id}' not found")
    return detail


@router.get("/runs/{run_id}/frames", response_model=FramesResponse)
async def run_frames(run_id: str, request: Request) -> Response:
    body = await _database(request).get_frames_wire(run_id)
    if body is None:
        raise ApiError(404, ErrorCode.RUN_NOT_FOUND, f"Run '{run_id}' not found")
    return Response(content=body, media_type="application/json")


@router.get("/runs/{run_id}/export", response_model=ExportBundle)
async def export_run(run_id: str, request: Request, response: Response) -> ExportBundle:
    bundle = await _database(request).export_run(run_id)
    if bundle is None:
        raise ApiError(404, ErrorCode.RUN_NOT_FOUND, f"Run '{run_id}' not found")
    response.headers["Content-Disposition"] = (
        f'attachment; filename="wayfarer-run-{bundle.run.id}.json"'
    )
    return bundle


@router.delete("/runs/{run_id}", status_code=204, response_class=Response)
async def delete_run(run_id: str, request: Request) -> Response:
    # Also protect a run whose SQL commit landed during an interrupted final
    # write, before the engine has had a chance to confirm and broadcast it.
    if _engine(request).status().runId == run_id:
        raise ApiError(409, ErrorCode.RUN_ACTIVE, "Stop the active run before deleting it")
    result = await _database(request).delete_run(run_id)
    if result is DeleteRunResult.ACTIVE:
        raise ApiError(409, ErrorCode.RUN_ACTIVE, "Stop the active run before deleting it")
    if result is DeleteRunResult.MISSING:
        raise ApiError(404, ErrorCode.RUN_NOT_FOUND, f"Run '{run_id}' not found")
    return Response(status_code=204)
