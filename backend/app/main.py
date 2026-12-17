"""FastAPI application factory, error handlers and the live WebSocket route."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.config import MAX_SPEED, MIN_SPEED, Settings
from app.database import Database
from app.errors import ApiError
from app.hub import ConnectionManager
from app.routes import router as api_router
from app.schemas import ErrorCode, ErrorDetail, ErrorEnvelope
from app.schemas.api import MAX_SEED
from app.sim.engine import RunEngine

logger = logging.getLogger(__name__)


def _error_response(status_code: int, code: ErrorCode, message: str) -> JSONResponse:
    envelope = ErrorEnvelope(error=ErrorDetail(code=code, message=message))
    return JSONResponse(status_code=status_code, content=envelope.model_dump(mode="json"))


def _validation_message(exc: RequestValidationError) -> str:
    errors = exc.errors()
    if not errors:
        return "Request validation failed"
    first = errors[0]
    location = [str(part) for part in first.get("loc", ()) if part not in ("body", "query", "path")]
    field = ".".join(location)
    if field == "speed":
        return f"speed must be between {MIN_SPEED} and {MAX_SPEED}"
    if field == "seed":
        return f"seed must be an integer between 0 and {MAX_SEED}"
    if field == "scenarioId":
        return "scenarioId is required"
    detail = str(first.get("msg", "Invalid request"))
    return f"{field}: {detail}" if field else detail


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the service. Tests pass explicit settings; production reads env."""
    resolved = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        database = Database(resolved.database_path)
        await database.connect()
        hub = ConnectionManager()
        engine = RunEngine(database, hub, resolved)
        application.state.db = database
        application.state.hub = hub
        application.state.engine = engine
        application.state.settings = resolved
        await engine.start()
        try:
            yield
        finally:
            await engine.shutdown()
            await hub.close_all()
            await database.close()

    application = FastAPI(
        title="Wayfarer Twin",
        version="0.1.0",
        description="Digital twin dashboard for a simulated differential-drive rover.",
        lifespan=lifespan,
    )
    application.include_router(api_router)

    @application.exception_handler(ApiError)
    async def _handle_api_error(_request: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content=exc.envelope())

    @application.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return _error_response(422, ErrorCode.INVALID_REQUEST, _validation_message(exc))

    @application.exception_handler(Exception)
    async def _handle_unexpected_error(_request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled API error", exc_info=exc)
        return _error_response(500, ErrorCode.INTERNAL_ERROR, "An unexpected server error occurred")

    @application.websocket("/ws/live")
    async def live_socket(websocket: WebSocket) -> None:
        engine: RunEngine = websocket.app.state.engine
        hub: ConnectionManager = websocket.app.state.hub
        await hub.connect(websocket, engine.hello_message)
        try:
            while True:
                # Client-to-server messages are ignored by contract.
                await websocket.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            await hub.disconnect(websocket)

    return application


app = create_app()
