"""FastAPI application factory, error handlers and the live WebSocket route."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from pathlib import PurePosixPath

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import MAX_SPEED, MIN_SPEED, Settings
from app.database import Database
from app.errors import ApiError
from app.hub import ConnectionManager
from app.routes import router as api_router
from app.schemas import ErrorCode, ErrorDetail, ErrorEnvelope
from app.schemas.api import MAX_SEED
from app.sim.engine import RunEngine

logger = logging.getLogger(__name__)


def _error_response(
    status_code: int, code: ErrorCode, message: str, headers: Mapping[str, str] | None = None
) -> JSONResponse:
    envelope = ErrorEnvelope(error=ErrorDetail(code=code, message=message))
    return JSONResponse(
        status_code=status_code, content=envelope.model_dump(mode="json"), headers=headers
    )


async def _serve_frontend(request: Request, static: StaticFiles) -> Response | None:
    if request.method not in {"GET", "HEAD"}:
        return None
    path = request.scope["path"]
    root = request.scope.get("root_path", "")
    if root and (path == root or path.startswith(f"{root}/")):
        path = path[len(root) :]
    first = path.lstrip("/").partition("/")[0]
    if first in {"api", "ws"}:
        return None

    async def serve(file_path: str) -> Response | None:
        try:
            return await static.get_response(file_path, request.scope)
        except StarletteHTTPException as exc:
            # Missing or inaccessible static paths should not expose filesystem details.
            if exc.status_code not in (401, 404):
                raise
            return None

    response = await serve(static.get_path(request.scope))
    if response is not None or first == "assets" or PurePosixPath(path).suffix:
        return response
    # Browser navigation must be refreshable without turning missing files
    # or API/WebSocket routes into successful HTML responses.
    return await serve("index.html")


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
    application.add_middleware(
        CORSMiddleware,
        allow_origins=resolved.allowed_origins,
        allow_methods=("GET", "POST", "DELETE"),
        allow_headers=("Content-Type",),
    )
    static = None
    if resolved.static_dir is not None and (resolved.static_dir / "index.html").is_file():
        static = StaticFiles(directory=resolved.static_dir)

    @application.exception_handler(StarletteHTTPException)
    async def _handle_http_error(request: Request, exc: StarletteHTTPException) -> Response:
        if exc.status_code == 404 and static is not None:
            response = await _serve_frontend(request, static)
            if response is not None:
                return response
        code = ErrorCode.INTERNAL_ERROR if exc.status_code >= 500 else ErrorCode.INVALID_REQUEST
        return _error_response(exc.status_code, code, str(exc.detail), exc.headers)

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
