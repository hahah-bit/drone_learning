from __future__ import annotations

import asyncio
import json
import threading
from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.deps import AuthContext, get_current_user, get_db, get_settings_dep, require_csrf
from app.models import User
from app.sag_models import SagChunk, SagSource
from app.schemas import DocumentType, StatusOkResponse
from app.services.audit import record_audit
from app.services.sag_answer import Answer, Provider, Question, LOCAL_MODEL, answer_question
from app.services.sag_web import WebPreview, WebRequest, read_page
from app.services.sag2 import (
    MAX_FILE_BYTES,
    MAX_TEXT_CHARS,
    add_document_source,
    add_text_source,
    available_source_filter,
    file_to_text,
    upsert_web_source,
)

router = APIRouter(prefix="/api/v1/admin/sag2", tags=["admin-sag2"])


class ProviderInfo(BaseModel):
    id: Provider
    model: str
    configured: bool


class AssistantSettings(BaseModel):
    providers: list[ProviderInfo]
    web_search: bool = True


class SourceInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    kind: Literal["file", "text", "document", "web"]
    title: str
    url: str | None
    document_id: str | None
    document_type: DocumentType | None
    enabled: bool
    available: bool = True
    chunk_count: int
    updated_at: datetime


class SourceList(BaseModel):
    items: list[SourceInfo]


class SourceChunk(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    ordinal: int
    section: str | None
    body: str


class SourceChunks(BaseModel):
    items: list[SourceChunk]
    total: int


class TextImport(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)
    url: str | None = Field(default=None, max_length=2048)


class DocumentImport(BaseModel):
    document_id: str = Field(min_length=1, max_length=36)


class SourceUpdate(BaseModel):
    enabled: bool


@router.get("/settings")
def get_assistant_settings(
    _user: User = Depends(get_current_user),
    settings: Settings = Depends(get_settings_dep),
) -> AssistantSettings:
    return AssistantSettings(providers=[
        ProviderInfo(id="local", model=LOCAL_MODEL, configured=True),
        ProviderInfo(id="deepseek", model=settings.deepseek_model, configured=bool(settings.deepseek_api_key)),
        ProviderInfo(id="openai", model=settings.openai_model, configured=bool(settings.openai_api_key)),
    ])


@router.get("/sources")
def list_sources(
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
) -> SourceList:
    rows = db.execute(
        select(SagSource, available_source_filter(db)).order_by(SagSource.updated_at.desc(), SagSource.id)
    )
    return SourceList(items=[
        SourceInfo.model_validate(source).model_copy(update={"available": available})
        for source, available in rows
    ])


@router.get("/sources/{source_id}/chunks")
def inspect_chunks(
    source_id: str,
    page: int = Query(1, ge=1, le=100_000),
    page_size: int = Query(8, ge=1, le=50),
    q: str = Query("", max_length=200),
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
) -> SourceChunks:
    # Admins can review disabled sources before enabling them. Unpublished versions stay hidden.
    visible = select(SagSource.id).where(SagSource.id == source_id, available_source_filter(db))
    if not db.scalar(visible):
        raise ApiError(404, "SOURCE_NOT_FOUND", "资料已移除或暂不可用")
    rows = select(SagChunk).where(SagChunk.source_id.in_(visible))
    if term := q.strip():
        rows = rows.where(or_(
            SagChunk.section.icontains(term, autoescape=True), SagChunk.body.icontains(term, autoescape=True),
        ))
    total = db.scalar(rows.with_only_columns(func.count(SagChunk.ordinal))) or 0
    items = db.scalars(rows.order_by(SagChunk.ordinal).offset((page - 1) * page_size).limit(page_size))
    return SourceChunks(items=[SourceChunk.model_validate(row) for row in items], total=total)


@router.post("/web/preview")
def preview_website(
    payload: WebRequest,
    db: Session = Depends(get_db),
    _auth: AuthContext = Depends(require_csrf),
    settings: Settings = Depends(get_settings_dep),
) -> WebPreview:
    db.rollback()
    return read_page(payload.url, settings.sag_web_hosts, preview=True).preview


@router.post("/web/import")
def import_website(
    payload: WebRequest,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_csrf),
    settings: Settings = Depends(get_settings_dep),
) -> SourceInfo:
    actor_id = auth.user.id
    db.rollback()
    page = read_page(payload.url, settings.sag_web_hosts)
    source = upsert_web_source(
        db, title=page.preview.title, url=page.preview.url, content=page.content, actor_id=actor_id,
    )
    db.commit()
    return SourceInfo.model_validate(source)


@router.post("/sources/text")
def import_text(
    payload: TextImport,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_csrf),
) -> SourceInfo:
    source = add_text_source(
        db, title=payload.title, content=payload.content, url=payload.url, actor_id=auth.user.id,
    )
    db.commit()
    return SourceInfo.model_validate(source)


@router.post("/sources/file")
def import_file(
    file: UploadFile = File(...),
    title: str | None = Form(default=None, max_length=200),
    url: str | None = Form(default=None, max_length=2048),
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_csrf),
) -> SourceInfo:
    filename = file.filename or ""
    data = file.file.read(MAX_FILE_BYTES + 1)
    content = file_to_text(filename, data)
    source = add_text_source(
        db, kind="file", title=(title or "").strip() or Path(filename).stem,
        content=content, url=url, actor_id=auth.user.id,
    )
    db.commit()
    return SourceInfo.model_validate(source)


@router.post("/sources/document")
def import_document(
    payload: DocumentImport,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_csrf),
) -> SourceInfo:
    source = add_document_source(db, payload.document_id, auth.user.id)
    db.commit()
    return SourceInfo.model_validate(source)


def _get_source(db: Session, source_id: str) -> SagSource:
    source = db.get(SagSource, source_id, with_for_update=True)
    if source is None:
        raise ApiError(404, "SOURCE_NOT_FOUND", "资料已移除或不存在")
    return source


@router.patch("/sources/{source_id}")
def update_source(
    source_id: str,
    payload: SourceUpdate,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_csrf),
) -> SourceInfo:
    source = _get_source(db, source_id)
    source.enabled = payload.enabled
    available = db.scalar(select(available_source_filter(db)).where(SagSource.id == source_id))
    record_audit(
        db, actor_id=auth.user.id, action="sag2.configure", object_type="sag_source",
        object_id=source.id, changes={"enabled": source.enabled},
    )
    db.commit()
    return SourceInfo.model_validate(source).model_copy(update={"available": available})


@router.delete("/sources/{source_id}")
def delete_source(
    source_id: str,
    db: Session = Depends(get_db),
    auth: AuthContext = Depends(require_csrf),
) -> StatusOkResponse:
    source = _get_source(db, source_id)
    db.delete(source)
    record_audit(db, actor_id=auth.user.id, action="sag2.remove", object_type="sag_source", object_id=source.id)
    db.commit()
    return StatusOkResponse()


@router.post("/chat")
def chat(
    payload: Question,
    db: Session = Depends(get_db),
    _auth: AuthContext = Depends(require_csrf),
    settings: Settings = Depends(get_settings_dep),
) -> Answer:
    return answer_question(db, payload, settings)


@router.post("/chat/stream", response_class=StreamingResponse)
def chat_stream(
    payload: Question,
    request: Request,
    db: Session = Depends(get_db),
    _auth: AuthContext = Depends(require_csrf),
    settings: Settings = Depends(get_settings_dep),
) -> StreamingResponse:
    """Progress events are operational metadata only. Release connections during long model calls."""
    factory = request.app.state.session_factory
    db.rollback()

    async def events():
        queue = asyncio.Queue()
        loop = asyncio.get_running_loop()
        stopped = threading.Event()

        def emit(kind, value):
            if not stopped.is_set() and not loop.is_closed():
                loop.call_soon_threadsafe(queue.put_nowait, {"type": kind, "data": value})

        def progress(label: str) -> None:
            if stopped.is_set():
                raise InterruptedError
            emit("step", label)

        def run():
            try:
                with factory() as session:
                    result = answer_question(session, payload, settings, progress)
                emit("answer", result.model_dump())
            except InterruptedError:
                return
            except ApiError as exc:
                emit("error", exc.message)
            except Exception:
                emit("error", "生成回答时发生错误，请稍后重试。")

        worker = asyncio.create_task(asyncio.to_thread(run))
        try:
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=4)
                except TimeoutError:
                    yield b"\n"
                    continue
                yield (json.dumps(event, ensure_ascii=False) + "\n").encode()
                if event["type"] in ("answer", "error"):
                    break
        finally:
            stopped.set()
            worker.cancel()

    return StreamingResponse(events(), media_type="application/x-ndjson", headers={"X-Accel-Buffering": "no"})
