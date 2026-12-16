"""Editable project milestones and their public snapshots."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.core.db import utcnow
from app.core.errors import ApiError
from app.deps import AuthContext, get_current_user, get_db, require_csrf
from app.models import Flow, FlowAssetReference, User
from app.schemas import StatusOkResponse
from app.services.audit import record_audit
from app.services.content import extract_asset_ids, load_assets_map

router = APIRouter(prefix="/api/v1", tags=["flows"])
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]


class StrictInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Parameter(StrictInput):
    name: str = Field(max_length=100)
    value: str = Field(max_length=500)
    unit: str = Field("", max_length=50)


class Reference(StrictInput):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    url: str = Field(min_length=1, max_length=2048)

    @field_validator("url")
    @classmethod
    def validate_url(cls, url: str) -> str:
        if not re.search(r"[\s\\\x00-\x1f]", url):
            if url.startswith("/") and not url.startswith("//"):
                return url
            parts = urlsplit(url)
            if parts.scheme in {"http", "https"} and parts.hostname and parts.username is None:
                return url
        raise ValueError("请输入完整的网页地址或站内路径。")


class Section(StrictInput):
    title: Title
    depth: Literal[1, 2, 3] = 1
    body: str = Field("", max_length=50_000)
    image: str = Field("", pattern=rf"^(schematic|pcb-photo|rc-plot|{_UUID})?$")
    caption: str = Field("", max_length=1000)
    model: str = Field("", pattern=rf"^(pcb|{_UUID})?$")
    parameters: list[Parameter] = Field(default_factory=list, max_length=100)
    formula: str = Field("", max_length=4000)
    code: str = Field("", max_length=50_000)
    language: str = Field("", max_length=40)
    checklist: list[Annotated[str, Field(max_length=500)]] = Field(default_factory=list, max_length=100)


class FlowContent(StrictInput):
    title: Title
    summary: str = Field("", max_length=1000)
    sort_order: int = Field(0, ge=-2_147_483_648, le=2_147_483_647)
    cover: str = Field("", pattern=rf"^(pcb|frame|assembly|vision|{_UUID})?$")
    sections: list[Section] = Field(default_factory=list, max_length=100)
    references: list[Reference] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def validate_order(self) -> Self:
        previous = 0
        for section in self.sections:
            if section.depth > previous + 1:
                raise ValueError("第一节从一级开始，后续每次最多深入一级。")
            previous = section.depth
        return self


class FlowVersion(StrictInput):
    expected_version: int = Field(ge=1)


class FlowUpdate(FlowContent, FlowVersion):
    pass


class PublicFlow(FlowContent):
    id: str
    updated_at: datetime


class AdminFlow(PublicFlow):
    version: int
    published: bool
    has_unpublished_changes: bool


class PublicFlowList(BaseModel):
    items: list[PublicFlow]


class AdminFlowList(BaseModel):
    items: list[AdminFlow]


def _draft(payload: FlowContent) -> dict:
    if len(payload.model_dump_json().encode()) > 2 * 1024 * 1024:
        raise ApiError(413, "FLOW_TOO_LARGE", "单个步骤的文字与配置总量不能超过 2 MiB。")
    return payload.model_dump(exclude={"expected_version"})


def _sync_files(db: Session, flow: Flow, *, published: bool) -> None:
    db.execute(delete(FlowAssetReference).where(
        FlowAssetReference.flow_id == flow.id, FlowAssetReference.published == published,
    ))
    content = flow.snapshot if published else flow.draft
    if not content:
        return
    images = {content["cover"]}
    models = set()
    for section in content["sections"]:
        images.add(section["image"])
        images.update(extract_asset_ids(section["body"], None))
        models.add(section["model"])
    # Built-in artwork has a short symbolic name. Other fields were validated as asset UUIDs.
    ids = {value for value in images | models if re.fullmatch(_UUID, value)}
    if len(ids) > 300:
        raise ApiError(422, "TOO_MANY_ASSETS", "一个流程步骤最多引用 300 个媒体文件。")
    files = load_assets_map(db, ids)
    for asset_id in sorted(ids):
        asset = files.get(asset_id)
        if not asset or asset.status != "ready":
            raise ApiError(422, "INVALID_ASSET_REFERENCE", "引用的文件不存在或尚未完成上传。")
        if asset_id in images and not asset.mime_type.startswith("image/"):
            raise ApiError(422, "INVALID_FLOW_IMAGE", "请为封面和插图选择图片文件。")
        if asset_id in models and asset.mime_type != "model/gltf-binary":
            raise ApiError(422, "INVALID_FLOW_MODEL", "模型栏只接受 GLB 文件。")
        db.add(FlowAssetReference(flow_id=flow.id, asset_id=asset_id, published=published))


def _admin(flow: Flow) -> AdminFlow:
    return AdminFlow(
        **flow.draft, id=flow.id, updated_at=flow.updated_at, version=flow.version,
        published=flow.snapshot is not None, has_unpublished_changes=flow.draft != flow.snapshot,
    )


def _new_flow(db: Session, payload: FlowContent, flow_id: str | None = None) -> Flow:
    flow = Flow(id=flow_id, draft=_draft(payload))
    db.add(flow)
    db.flush()
    _sync_files(db, flow, published=False)
    return flow


def _publish(db: Session, flow: Flow) -> None:
    flow.snapshot = flow.draft
    flow.published_at = flow.updated_at
    _sync_files(db, flow, published=True)


def create_published_flow(db: Session, payload: FlowContent, *, flow_id: str | None = None) -> Flow:
    """Seed one complete milestone inside the caller's transaction."""
    flow = _new_flow(db, payload, flow_id)
    _publish(db, flow)
    db.flush()
    return flow


def _edit(db: Session, flow_id: str, expected: int) -> Flow:
    # Claim the version before changing either the snapshot or its media references.
    flow = db.scalar(update(Flow).where(
        Flow.id == flow_id, Flow.deleted_at.is_(None), Flow.version == expected,
    ).values(version=Flow.version + 1, updated_at=utcnow()).returning(Flow))
    if flow is None:
        current = db.scalar(select(Flow.version).where(Flow.id == flow_id, Flow.deleted_at.is_(None)))
        if current is None:
            raise ApiError(404, "NOT_FOUND", "流程步骤不存在或已删除。")
        raise ApiError(409, "VERSION_CONFLICT", "流程已被修改，请刷新后重试。", {"current_version": current})
    return flow


def _save(db: Session, flow: Flow, auth: AuthContext, action: str) -> AdminFlow:
    record_audit(db, actor_id=auth.user.id, action="flow." + action, object_type="flow",
                 object_id=flow.id, changes={"version": flow.version, "title": flow.draft["title"]})
    db.commit()
    return _admin(flow)


@router.get("/public/flows")
def public_flows(db: Session = Depends(get_db)) -> PublicFlowList:
    # Select only the published values, including the publication time and order.
    rows = db.execute(select(Flow.id, Flow.snapshot, Flow.published_at).where(
        Flow.deleted_at.is_(None), Flow.published_at.is_not(None),
    ).order_by(Flow.created_at, Flow.id))
    items = [PublicFlow(id=row.id, updated_at=row.published_at, **row.snapshot) for row in rows]
    return PublicFlowList(items=sorted(items, key=lambda item: item.sort_order))


@router.get("/admin/flows")
def admin_flows(db: Session = Depends(get_db), _user: User = Depends(get_current_user)) -> AdminFlowList:
    rows = db.scalars(select(Flow).where(Flow.deleted_at.is_(None)).order_by(Flow.created_at, Flow.id))
    return AdminFlowList(items=sorted(map(_admin, rows), key=lambda item: item.sort_order))


@router.get("/admin/flows/{flow_id}")
def get_flow(flow_id: str, db: Session = Depends(get_db), _user: User = Depends(get_current_user)) -> AdminFlow:
    flow = db.get(Flow, flow_id)
    if not flow or flow.deleted_at is not None:
        raise ApiError(404, "NOT_FOUND", "流程步骤不存在或已删除。")
    return _admin(flow)


@router.post("/admin/flows", status_code=201)
def create_flow(payload: FlowContent, db: Session = Depends(get_db),
                auth: AuthContext = Depends(require_csrf)) -> AdminFlow:
    return _save(db, _new_flow(db, payload), auth, "create")


@router.put("/admin/flows/{flow_id}")
def update_flow(flow_id: str, payload: FlowUpdate, db: Session = Depends(get_db),
                auth: AuthContext = Depends(require_csrf)) -> AdminFlow:
    flow = _edit(db, flow_id, payload.expected_version)
    flow.draft = _draft(payload)
    _sync_files(db, flow, published=False)
    return _save(db, flow, auth, "update")


@router.post("/admin/flows/{flow_id}/publish")
def publish_flow(flow_id: str, payload: FlowVersion, db: Session = Depends(get_db),
                 auth: AuthContext = Depends(require_csrf)) -> AdminFlow:
    flow = _edit(db, flow_id, payload.expected_version)
    _publish(db, flow)
    return _save(db, flow, auth, "publish")


@router.post("/admin/flows/{flow_id}/unpublish")
def unpublish_flow(flow_id: str, payload: FlowVersion, db: Session = Depends(get_db),
                   auth: AuthContext = Depends(require_csrf)) -> AdminFlow:
    flow = _edit(db, flow_id, payload.expected_version)
    flow.snapshot = flow.published_at = None
    _sync_files(db, flow, published=True)
    return _save(db, flow, auth, "unpublish")


@router.delete("/admin/flows/{flow_id}")
def delete_flow(flow_id: str, expected_version: int = Query(ge=1), db: Session = Depends(get_db),
                auth: AuthContext = Depends(require_csrf)) -> StatusOkResponse:
    flow = _edit(db, flow_id, expected_version)
    if flow.snapshot is not None:
        raise ApiError(409, "FLOW_PUBLISHED", "请先下架该步骤再删除。")
    flow.deleted_at = utcnow()
    db.execute(delete(FlowAssetReference).where(FlowAssetReference.flow_id == flow.id))
    _save(db, flow, auth, "delete")
    return StatusOkResponse()
