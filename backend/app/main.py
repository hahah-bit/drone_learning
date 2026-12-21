from __future__ import annotations

import uuid
from typing import Any

from fastapi import Depends, FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.config import Settings, get_settings
from app.core.db import SessionLocal, engine as default_engine, make_session_factory
from app.core.errors import ApiError, error_payload
from app.deps import get_db
from app.routers import (
    admin_boards, admin_content, admin_media, admin_misc, admin_resources, admin_sag2, assemblies, assembly_chat, auth, flows,
    hardware, pcb_chat, public,
)


def _get_request_id(request: Request) -> str:
    rid = getattr(request.state, "request_id", None)
    if rid:
        return str(rid)
    rid = str(uuid.uuid4())
    request.state.request_id = rid
    return rid


def create_app(
    *,
    settings: Settings | None = None,
    database_url: str | None = None,
) -> FastAPI:
    effective_settings = settings or get_settings()
    app = FastAPI(
        title="Drone Learning API",
        version="0.1.0",
        docs_url="/api/docs" if not effective_settings.is_production else None,
        redoc_url=None,
        openapi_url="/api/openapi.json" if not effective_settings.is_production else None,
    )

    app.state.settings = effective_settings
    if database_url is not None:
        eng, factory = make_session_factory(database_url)
        app.state.engine = eng
        app.state.session_factory = factory
    else:
        app.state.engine = default_engine
        app.state.session_factory = SessionLocal

    @app.middleware("http")
    async def request_context_middleware(request: Request, call_next: Any) -> Any:
        request_id = request.headers.get("x-request-id") or str(uuid.uuid4())
        request.state.request_id = request_id
        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        if request.url.path.startswith("/api/v1/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        request_id = _get_request_id(request)
        headers = {"X-Request-ID": request_id}
        if request.url.path.startswith("/api/v1/"):
            headers["Cache-Control"] = "no-store"
        return JSONResponse(
            status_code=exc.status_code,
            content=error_payload(exc.code, exc.message, request_id, exc.details),
            headers=headers,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        request_id = _get_request_id(request)
        headers = {"X-Request-ID": request_id}
        if request.url.path.startswith("/api/v1/"):
            headers["Cache-Control"] = "no-store"
        return JSONResponse(
            status_code=422,
            content=error_payload(
                "VALIDATION_ERROR",
                "Request validation failed",
                request_id,
                {"errors": jsonable_encoder(exc.errors())},
            ),
            headers=headers,
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        request_id = _get_request_id(request)
        headers = {"X-Request-ID": request_id}
        if request.url.path.startswith("/api/v1/"):
            headers["Cache-Control"] = "no-store"
        code_map = {
            401: "UNAUTHORIZED",
            403: "FORBIDDEN",
            404: "NOT_FOUND",
            405: "METHOD_NOT_ALLOWED",
            409: "CONFLICT",
            413: "PAYLOAD_TOO_LARGE",
            415: "UNSUPPORTED_MEDIA_TYPE",
            422: "VALIDATION_ERROR",
            429: "TOO_MANY_REQUESTS",
        }
        code = code_map.get(exc.status_code, f"HTTP_{exc.status_code}")
        message = str(exc.detail) if exc.detail else "Request failed"
        return JSONResponse(
            status_code=exc.status_code,
            content=error_payload(code, message, request_id),
            headers=headers,
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, _exc: Exception) -> JSONResponse:
        request_id = _get_request_id(request)
        headers = {"X-Request-ID": request_id}
        if request.url.path.startswith("/api/v1/"):
            headers["Cache-Control"] = "no-store"
        return JSONResponse(
            status_code=500,
            content=error_payload("INTERNAL_ERROR", "Internal server error", request_id),
            headers=headers,
        )

    @app.get("/health/live", tags=["health"])
    def health_live() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/health/ready", tags=["health"])
    def health_ready(db: Session = Depends(get_db)) -> dict[str, str]:
        try:
            db.execute(text("SELECT 1"))
        except Exception as exc:
            raise ApiError(503, "DATABASE_UNAVAILABLE", "Database readiness check failed") from exc
        return {"status": "ok", "database": "ok"}

    app.include_router(auth.router)
    app.include_router(public.router)
    app.include_router(admin_content.router)
    app.include_router(admin_boards.router)
    app.include_router(admin_misc.router)
    app.include_router(admin_media.router)
    app.include_router(admin_resources.router)
    app.include_router(admin_sag2.router)
    app.include_router(flows.router)
    app.include_router(hardware.router)
    app.include_router(assemblies.router)
    app.include_router(assembly_chat.router)
    app.include_router(pcb_chat.router)

    return app


app = create_app()
