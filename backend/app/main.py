"""FastAPI application factory, error handlers and the live WebSocket route."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager, suppress
from pathlib import PurePosixPath
from time import perf_counter

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from prometheus_client import CONTENT_TYPE_LATEST
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import MAX_SPEED, MIN_SPEED, Settings
from app.database import Database
from app.errors import ApiError
from app.hub import ConnectionManager
from app.logging_setup import EventLogger, LogEvent
from app.metrics import Metrics
from app.routes import router as api_router
from app.schemas import ErrorCode, ErrorDetail, ErrorEnvelope
from app.schemas.api import MAX_SEED
from app.sim.engine import RunEngine


def _error_response(
    status_code: int, code: ErrorCode, message: str, headers: Mapping[str, str] | None = None
) -> JSONResponse:
    envelope = ErrorEnvelope(error=ErrorDetail(code=code, message=message))
    return JSONResponse(
        status_code=status_code, content=envelope.model_dump(mode="json"), headers=headers
    )


class _ObservedHttp:
    """Count completed HTTP responses using matched route templates, not URLs."""

    def __init__(self, app: ASGIApp, metrics: Metrics | None, event_log: EventLogger) -> None:
        self._app = app
        self._metrics = metrics
        self._event_log = event_log

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        started = perf_counter()
        status: int | None = None

        async def observed_send(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self._app(scope, receive, observed_send)
        except Exception as exc:
            self._event_log.emit(
                __name__, LogEvent.UNHANDLED_EXCEPTION, level=logging.ERROR, error=exc
            )
            if status is not None:
                raise RuntimeError("Response interrupted") from None
            response = _error_response(
                500, ErrorCode.INTERNAL_ERROR, "An unexpected server error occurred"
            )
            await response(scope, receive, observed_send)
        finally:
            if self._metrics is not None and status is not None:
                self._metrics.record_http(
                    method=scope["method"],
                    route_template=getattr(scope.get("route"), "path", None),
                    status=status,
                    seconds=perf_counter() - started,
                )


async def _serve_frontend(request: Request, static: StaticFiles) -> Response | None:
    if request.method not in {"GET", "HEAD"}:
        return None
    path = request.scope["path"]
    root = request.scope.get("root_path", "")
    if root and (path == root or path.startswith(f"{root}/")):
        path = path[len(root) :]
    first = path.lstrip("/").partition("/")[0]
    if first in {"api", "ws", "metrics"}:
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
    metrics = Metrics() if resolved.metrics_enabled else None
    event_log = EventLogger()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        database = Database(resolved.database_path, metrics=metrics, event_log=event_log)
        try:
            await database.connect()
        except Exception as exc:
            event_log.emit(__name__, LogEvent.UNHANDLED_EXCEPTION, level=logging.ERROR, error=exc)
            raise RuntimeError("The run archive could not start") from None
        hub = ConnectionManager(metrics=metrics, event_log=event_log)
        engine = RunEngine(database, hub, resolved, metrics=metrics, event_log=event_log)
        application.state.db = database
        application.state.hub = hub
        application.state.engine = engine
        application.state.settings = resolved
        await engine.start()
        event_log.emit(__name__, LogEvent.APP_START)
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
    application.add_middleware(_ObservedHttp, metrics=metrics, event_log=event_log)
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

    @application.get("/metrics", include_in_schema=False)
    async def metrics_endpoint() -> Response:
        if metrics is None:
            return _error_response(404, ErrorCode.INVALID_REQUEST, "Metrics are disabled")
        return Response(content=metrics.render(), media_type=CONTENT_TYPE_LATEST)

    @application.websocket("/ws/live")
    async def live_socket(websocket: WebSocket) -> None:
        engine: RunEngine = websocket.app.state.engine
        hub: ConnectionManager = websocket.app.state.hub
        try:
            await hub.connect(websocket, engine.hello_message)
            while True:
                # Client-to-server messages are ignored by contract.
                await websocket.receive_text()
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            event_log.emit(__name__, LogEvent.UNHANDLED_EXCEPTION, level=logging.ERROR, error=exc)
            with suppress(RuntimeError, WebSocketDisconnect):
                await websocket.close(code=1011)
        finally:
            await hub.disconnect(websocket)

    return application


app = create_app()
