"""Annotated hardware books. Public reads only use the most recent published snapshot."""

from __future__ import annotations

import re
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.db import utcnow
from app.core.errors import ApiError
from app.deps import AuthContext, get_current_user, get_db, require_csrf
from app.models import Course, Hardware, User
from app.schemas import StatusOkResponse
from app.services.audit import record_audit
from app.services.content import load_assets_map

router = APIRouter(prefix="/api/v1", tags=["hardware"])
_ADMIN = "/admin/books/{book_id}/hardware"
_ITEM = _ADMIN + "/{item_id}"
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class HardwareInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class HardwareLink(HardwareInput):
    label: Label
    url: str = Field(min_length=1, max_length=2048)

    @field_validator("url")
    @classmethod
    def validate_url(cls, url: str) -> str:
        if not re.search(r"[\s\\\x00-\x1f]", url):
            if url.startswith("/") and not url.startswith("//"):
                return url
            parts = urlsplit(url)
            if parts.scheme == "https" and parts.hostname and parts.username is None and parts.port != 0:
                return url
        raise ValueError("请输入 HTTPS 网页地址或以单个斜杠开头的站内路径。")


class HardwareSpec(HardwareInput):
    label: Label
    value: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class HardwarePart(HardwareInput):
    name: Name
    summary: str = Field("", max_length=500)
    detail: str = Field("", max_length=10_000)
    x: float = Field(ge=0, le=100)
    y: float = Field(ge=0, le=100)
    icon: Literal[
        "usb", "button", "led", "chip", "antenna", "pins", "power", "clock", "sensor", "other",
        "rotor", "motor", "frame", "battery", "shell", "camera",
    ] = "other"
    links: list[HardwareLink] = Field(default_factory=list, max_length=30)


Dimension = Annotated[float, Field(strict=True, allow_inf_nan=False, gt=0, le=10_000)]
Coordinate = Annotated[float, Field(strict=True, ge=0, le=100)]


class HardwareComponent(HardwareInput):
    """One package placed on the board. Coordinates refer to the centre in percent."""
    ref: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)]
    name: Name
    shape: Literal["chip", "passive", "connector", "sensor", "led", "capacitor"]
    x: Coordinate
    y: Coordinate
    width_mm: Dimension
    length_mm: Dimension
    height_mm: Dimension
    rotation: float = Field(0, strict=True, ge=-360, le=360)
    value: str = Field("", max_length=150)


class HardwareDesign(HardwareInput):
    kind: Literal["board", "motor", "camera", "component", "other"]
    role: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] = ""
    voltage_min: float | None = Field(None, strict=True, ge=0, le=10_000)
    voltage_max: Dimension | None = None
    current_a: float | None = Field(None, strict=True, gt=0, le=10_000, description="峰值需求电流（A）")
    weight_g: float | None = Field(None, strict=True, gt=0, le=1_000_000)
    width_mm: Dimension | None = None
    length_mm: Dimension | None = None
    height_mm: Dimension | None = None
    mount_mm: Dimension | None = Field(None, description="安装孔距（mm）")
    interfaces: list[Label] = Field(default_factory=list, max_length=24)
    components: list[HardwareComponent] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def validate_design(self) -> "HardwareDesign":
        if self.voltage_min is not None and self.voltage_max is not None and self.voltage_min > self.voltage_max:
            raise ValueError("最低电压不得超过最高电压。")
        if self.kind != "board" and self.components:
            raise ValueError("仅电路板可添加板载元器件。")
        if len({part.ref.casefold() for part in self.components}) != len(self.components):
            raise ValueError("同一块板上的元器件位号不可重复。")
        if len({name.casefold() for name in self.interfaces}) != len(self.interfaces):
            raise ValueError("接口名称不可重复。")
        return self


class HardwareData(HardwareInput):
    name: Name
    subtitle: str = Field("", max_length=200)
    description: str = Field("", max_length=20_000)
    visual: Literal["esp32", "pico", "uno", "quadcopter", "image", "glb"]
    asset_id: str | None = Field(None, pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    sort_order: int = Field(0, ge=-2_147_483_648, le=2_147_483_647)
    parts: list[HardwarePart] = Field(default_factory=list, max_length=6)
    design: HardwareDesign | None = None
    specs: list[HardwareSpec] = Field(default_factory=list, max_length=50)
    links: list[HardwareLink] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def validate_visual(self) -> "HardwareData":
        if self.visual in {"esp32", "pico", "uno"}:
            if self.design is None:
                # Legacy board drafts predate the design editor. Do not guess electrical ratings.
                self.design = HardwareDesign(kind="board", role="开发板")
            elif self.design.kind not in {"board", "other"}:
                raise ValueError("内置开发板不能配置为其他类型的装配件。")
        if self.visual == "quadcopter" and self.design and self.design.kind != "other":
            raise ValueError("四旋翼整机不能作为装配件。")
        return self


class HardwareVersion(HardwareInput):
    expected_version: int = Field(ge=1)


class HardwareUpdate(HardwareData, HardwareVersion):
    pass


class HardwareItem(HardwareData):
    id: str
    book_id: str
    version: int
    status: Literal["draft", "published"]
    has_changes: bool


class HardwareList(BaseModel):
    items: list[HardwareItem]


def _check_book(db: Session, book_id: str, *, public: bool = False, lock: bool = False) -> None:
    query = select(Course.id).where(
        Course.id == book_id, Course.deleted_at.is_(None), Course.template == "hardware",
    )
    if public:
        query = query.where(Course.visible.is_(True))
    if lock:
        query = query.with_for_update()
    if not db.scalar(query):
        raise ApiError(404, "NOT_FOUND", "找不到这本硬件图鉴。")


def _set_draft(db: Session, item: Hardware, payload: HardwareData) -> None:
    if payload.asset_id is not None:
        asset = load_assets_map(db, {payload.asset_id}).get(payload.asset_id)
        if not asset or asset.status != "ready":
            raise ApiError(422, "INVALID_ASSET_REFERENCE", "引用的文件不存在或尚未完成上传。")
        if not ((payload.visual == "image" and asset.mime_type.startswith("image/"))
                or (payload.visual == "glb" and asset.mime_type == "model/gltf-binary")):
            raise ApiError(422, "INVALID_HARDWARE_ASSET", "请为自定义图片或模型选择匹配的文件，内置模型无需上传。")
    # Keep the single asset per view as an indexed FK, separate from the JSON.
    item.draft = payload.model_dump(exclude={"asset_id", "expected_version"})
    item.draft_asset_id = payload.asset_id


def _reader_fields(item: Hardware) -> dict:
    # Assembly data is private even when the illustrated book entry is published.
    return {key: value for key, value in item.draft.items() if key != "design"}


def _publish(item: Hardware) -> None:
    if not item.draft["parts"]:
        raise ApiError(422, "MISSING_PARTS", "发布前至少添加一个部件。")
    if item.draft["visual"] in {"image", "glb"} and not item.draft_asset_id:
        raise ApiError(422, "MISSING_ASSET", "发布前请上传对应的图片或 GLB 模型。")
    item.snapshot = _reader_fields(item)
    item.published_asset_id = item.draft_asset_id
    item.published_version = item.version


def _new_item(db: Session, book_id: str, payload: HardwareData, item_id: str | None = None) -> Hardware:
    _check_book(db, book_id, lock=True)
    item = Hardware(id=item_id, book_id=book_id)
    _set_draft(db, item, payload)
    db.add(item)
    db.flush()
    return item


def create_published_hardware(db: Session, book_id: str, payload: HardwareData, *, item_id: str | None = None) -> Hardware:
    """Seed a complete entry inside the caller's transaction."""
    item = _new_item(db, book_id, payload, item_id)
    _publish(item)
    db.flush()
    return item


def _edit(db: Session, book_id: str, item_id: str, expected: int) -> Hardware:
    _check_book(db, book_id, lock=True)
    conditions = (Hardware.id == item_id, Hardware.book_id == book_id, Hardware.deleted_at.is_(None))
    item = db.scalar(update(Hardware).where(*conditions, Hardware.version == expected)
                     .values(version=Hardware.version + 1, updated_at=utcnow()).returning(Hardware))
    if item is None:
        current = db.scalar(select(Hardware.version).where(*conditions))
        if current is None:
            raise ApiError(404, "NOT_FOUND", "硬件不存在或已删除。")
        raise ApiError(409, "VERSION_CONFLICT", "硬件已被修改，请刷新后重试。", {"current_version": current})
    return item


def _admin(item: Hardware) -> HardwareItem:
    return HardwareItem(
        **item.draft, id=item.id, book_id=item.book_id, version=item.version, asset_id=item.draft_asset_id,
        status="published" if item.snapshot is not None else "draft",
        has_changes=_reader_fields(item) != item.snapshot or item.draft_asset_id != item.published_asset_id,
    )


def _save(db: Session, item: Hardware, auth: AuthContext, action: str) -> HardwareItem:
    record_audit(db, actor_id=auth.user.id, action="hardware." + action, object_type="hardware",
                 object_id=item.id, changes={"book_id": item.book_id, "version": item.version, "name": item.draft["name"]})
    db.commit()
    return _admin(item)


@router.get("/public/books/{book_id}/hardware")
def public_hardware(book_id: str, db: Session = Depends(get_db)) -> HardwareList:
    _check_book(db, book_id, public=True)
    rows = db.execute(select(Hardware.id, Hardware.snapshot, Hardware.published_version,
                             Hardware.published_asset_id).where(
        Hardware.book_id == book_id, Hardware.deleted_at.is_(None), Hardware.published_version.is_not(None),
    ).order_by(Hardware.created_at, Hardware.id))
    items = [HardwareItem(**row.snapshot, id=row.id, book_id=book_id, version=row.published_version,
                          asset_id=row.published_asset_id, status="published", has_changes=False) for row in rows]
    return HardwareList(items=sorted(items, key=lambda item: item.sort_order))


@router.get(_ADMIN)
def admin_hardware(book_id: str, db: Session = Depends(get_db),
                   _user: User = Depends(get_current_user)) -> HardwareList:
    _check_book(db, book_id)
    rows = db.scalars(select(Hardware).where(
        Hardware.book_id == book_id, Hardware.deleted_at.is_(None),
    ).order_by(Hardware.created_at, Hardware.id))
    return HardwareList(items=sorted(map(_admin, rows), key=lambda item: item.sort_order))


@router.post(_ADMIN, status_code=201)
def create_hardware(book_id: str, payload: HardwareData, db: Session = Depends(get_db),
                    auth: AuthContext = Depends(require_csrf)) -> HardwareItem:
    return _save(db, _new_item(db, book_id, payload), auth, "create")


@router.put(_ITEM)
def update_hardware(book_id: str, item_id: str, payload: HardwareUpdate, db: Session = Depends(get_db),
                    auth: AuthContext = Depends(require_csrf)) -> HardwareItem:
    item = _edit(db, book_id, item_id, payload.expected_version)
    _set_draft(db, item, payload)
    return _save(db, item, auth, "update")


@router.post(_ITEM + "/publish")
def publish_hardware(book_id: str, item_id: str, payload: HardwareVersion, db: Session = Depends(get_db),
                     auth: AuthContext = Depends(require_csrf)) -> HardwareItem:
    item = _edit(db, book_id, item_id, payload.expected_version)
    _publish(item)
    return _save(db, item, auth, "publish")


@router.post(_ITEM + "/unpublish")
def unpublish_hardware(book_id: str, item_id: str, payload: HardwareVersion, db: Session = Depends(get_db),
                       auth: AuthContext = Depends(require_csrf)) -> HardwareItem:
    item = _edit(db, book_id, item_id, payload.expected_version)
    item.snapshot = item.published_version = item.published_asset_id = None
    return _save(db, item, auth, "unpublish")


@router.delete(_ITEM)
def delete_hardware(book_id: str, item_id: str, expected_version: int = Query(ge=1),
                    db: Session = Depends(get_db), auth: AuthContext = Depends(require_csrf)) -> StatusOkResponse:
    item = _edit(db, book_id, item_id, expected_version)
    if item.snapshot is not None:
        raise ApiError(409, "HARDWARE_PUBLISHED", "请先下架该硬件再删除。")
    item.deleted_at = utcnow()
    item.draft_asset_id = None
    _save(db, item, auth, "delete")
    return StatusOkResponse()
