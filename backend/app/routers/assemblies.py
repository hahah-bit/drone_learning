"""Admin assembly projects use live hardware-book drafts, including unpublished modules."""
from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from unicodedata import normalize

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.db import utcnow
from app.core.errors import ApiError
from app.deps import AuthContext, get_current_user, get_db, require_csrf
from app.models import Assembly as AssemblyRow
from app.models import Course, Hardware, User
from app.routers.hardware import HardwareItem, _admin
from app.schemas import StatusOkResponse
from app.services.audit import record_audit

router = APIRouter(prefix="/api/v1/admin/assemblies", tags=["assemblies"])
KINDS = {"board": "电路板", "motor": "电机", "camera": "摄像头"}
HardwareId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")]
Offset = Annotated[float, Field(ge=-1000, le=1000, strict=True)]


class AssemblyLine(BaseModel):
    model_config = ConfigDict(extra="forbid")
    hardware_id: HardwareId
    quantity: int = Field(1, ge=1, le=16, strict=True)
    x: Offset = 0
    y: Offset = 0
    z: Offset = 0
    rotation: float = Field(0, ge=-360, le=360, strict=True)


class AssemblyData(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
    notes: str = Field("", max_length=10_000)
    lines: list[AssemblyLine] = Field(default_factory=list, max_length=32)

    @field_validator("lines")
    @classmethod
    def validate_lines(cls, lines: list[AssemblyLine]) -> list[AssemblyLine]:
        if len({line.hardware_id for line in lines}) != len(lines):
            raise ValueError("同一款硬件只能占一行，请调整数量。")
        if sum(line.quantity for line in lines) > 32:
            raise ValueError("一份方案最多包含 32 件硬件。")
        return lines


class AssemblyUpdate(AssemblyData):
    expected_version: int = Field(ge=1, strict=True)


class Assembly(AssemblyData):
    id: str
    version: int
    created_at: datetime
    updated_at: datetime


class AssemblyList(BaseModel):
    items: list[Assembly]


class CatalogBook(BaseModel):
    id: str
    name: str


class Catalog(BaseModel):
    books: list[CatalogBook]
    items: list[HardwareItem]


class SwapRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    old_id: HardwareId
    new_id: HardwareId


class SwapCheck(BaseModel):
    label: str
    before: str
    after: str
    status: Literal["conflict", "unknown", "match", "info"]
    detail: str


class SwapReport(BaseModel):
    status: Literal["conflict", "unknown", "match"]
    checks: list[SwapCheck]


def _modules(db: Session, ids: set[str] | None = None, *, lock: bool = False) -> list[HardwareItem]:
    query = select(Hardware).join(Course, Course.id == Hardware.book_id).where(
        Course.template == "hardware", Course.deleted_at.is_(None), Hardware.deleted_at.is_(None),
    ).order_by(Hardware.created_at, Hardware.id)
    if ids is not None:
        query = query.where(Hardware.id.in_(ids))
    if lock:
        query = query.with_for_update(read=True, of=Hardware)
    return [item for item in map(_admin, db.scalars(query))
            if item.design and item.design.kind in KINDS and item.visual != "quadcopter"]


def catalog(db: Session) -> Catalog:
    books = [CatalogBook(id=row.id, name=row.name) for row in db.execute(
        select(Course.id, Course.name).where(Course.template == "hardware", Course.deleted_at.is_(None))
        .order_by(Course.sort_order, Course.created_at, Course.id)
    )]
    order = {book.id: i for i, book in enumerate(books)}
    items = [item for item in _modules(db) if item.book_id in order]
    items.sort(key=lambda item: (order[item.book_id], item.sort_order))
    return Catalog(books=books, items=items)


def resolve_modules(db: Session, ids: set[str], *, lock: bool = False) -> dict[str, HardwareItem]:
    if not ids:
        return {}
    items = {item.id: item for item in _modules(db, ids, lock=lock)}
    missing = ids - items.keys()
    if missing:
        raise ApiError(422, "INVALID_ASSEMBLY_HARDWARE", "部分硬件已失效或不属于电路板、电机、摄像头，请重新选择。",
                       {"hardware_ids": sorted(missing)})
    return items


def _key(value: str) -> str:
    return normalize("NFKC", value).strip().casefold()


def _value(number: float | None, unit: str = "") -> str:
    return "未填写" if number is None else str(number).removesuffix(".0") + unit


def compare(old: HardwareItem, new: HardwareItem) -> SwapReport:
    """Directional, conservative comparison against the original module's stated properties."""
    a, b = old.design, new.design
    if not a or not b or a.kind not in KINDS or b.kind not in KINDS:
        raise ApiError(422, "INVALID_ASSEMBLY_HARDWARE", "只能比较硬件书中的电路板、电机或摄像头。")
    checks: list[SwapCheck] = []

    def check(label: str, before: str, after: str, status: Literal["conflict", "unknown", "match", "info"],
              detail: str) -> None:
        checks.append(SwapCheck(label=label, before=before, after=after, status=status, detail=detail))

    same_kind = a.kind == b.kind
    check("类别", KINDS[a.kind], KINDS[b.kind], "match" if same_kind else "conflict",
          "同类模块。" if same_kind else "模块类别不同，不能直接替换。")
    if not a.role or not b.role:
        check("用途", a.role or "未填写", b.role or "未填写", "unknown", "请在硬件书补充模块用途。")
    else:
        same_role = _key(a.role) == _key(b.role)
        check("用途", a.role, b.role, "match" if same_role else "conflict",
              "用途一致。" if same_role else "标注的用途不同，请核实模块功能。")

    old_range = f"{_value(a.voltage_min)} – {_value(a.voltage_max)} V"
    new_range = f"{_value(b.voltage_min)} – {_value(b.voltage_max)} V"
    if a.voltage_min is None or a.voltage_max is None or b.voltage_min is None or b.voltage_max is None:
        check("供电范围", old_range, new_range, "unknown", "需要两款模块完整的电压上下限。")
    else:
        covers = b.voltage_min <= a.voltage_min and b.voltage_max >= a.voltage_max
        check("供电范围", old_range, new_range, "match" if covers else "conflict",
              "候选件覆盖原件电压范围。" if covers else "未覆盖原件全部电压范围，需核实实际供电。")

    old_ports = "、".join(a.interfaces) or "未填写"
    new_ports = "、".join(b.interfaces) or "未填写"
    if not a.interfaces or not b.interfaces:
        check("接口", old_ports, new_ports, "unknown", "请补充接口名称与规格。")
    else:
        available = {_key(port) for port in b.interfaces}
        missing = [port for port in a.interfaces if _key(port) not in available]
        check("接口", old_ports, new_ports, "conflict" if missing else "match",
              f"候选件未列出 {'、'.join(missing)}。" if missing else "名称均已覆盖，还需确认引脚、电平与协议版本。")

    old_mount, new_mount = _value(a.mount_mm, " mm"), _value(b.mount_mm, " mm")
    if a.mount_mm is None or b.mount_mm is None:
        check("安装孔距", old_mount, new_mount, "unknown", "请核对固定方式与孔位。")
    else:
        equal = a.mount_mm == b.mount_mm
        check("安装孔距", old_mount, new_mount, "match" if equal else "conflict",
              "标称孔距一致。" if equal else "孔距不同，原孔位无法直接复用。")

    dims_a = (a.length_mm, a.width_mm, a.height_mm)
    dims_b = (b.length_mm, b.width_mm, b.height_mm)
    old_size, new_size = (" × ".join(_value(v) for v in dims) + " mm" for dims in (dims_a, dims_b))
    same_size = None not in dims_a + dims_b and dims_a == dims_b
    check("长 × 宽 × 高", old_size, new_size, "match" if same_size else "unknown",
          "标称外形尺寸一致。" if same_size else "尺寸变化或资料不全，请检查实际安装空间与接插件位置。")

    for label, unit, orig, candidate, reminder in (
        ("峰值需求电流", " A", a.current_a, b.current_a, "确认电源的可用电流"),
        ("单件重量", " g", a.weight_g, b.weight_g, "重新核对整机重量与分布"),
    ):
        before, after = _value(orig, unit), _value(candidate, unit)
        if orig is None or candidate is None:
            check(label, before, after, "unknown", f"缺少{label}，请{reminder}。")
        elif candidate > orig:
            check(label, before, after, "unknown", f"{label}增加，请{reminder}。")
        else:
            check(label, before, after, "match", f"{label}未增加。")

    if a.kind == b.kind == "board" and (a.components or b.components):
        old_parts = {_key(c.ref): c for c in a.components}
        new_parts = {_key(c.ref): c for c in b.components}
        changed = [c.ref for key, c in (old_parts | new_parts).items() if old_parts.get(key) != new_parts.get(key)]
        detail = "已登记的位号和参数相同。"
        if changed:
            refs = "、".join(changed[:6])
            detail = f"{refs} 等 {len(changed)} 个位号有差异，请另核对板载功能和固件。"
        check("板载元件", f"{len(a.components)} 项", f"{len(b.components)} 项", "info", detail)

    check("核对范围", f"{old.name} v{old.version}", f"{new.name} v{new.version}", "info",
          "仅比较硬件书登记参数，整机供电、布线、驱动和实际安装仍需复核。")
    states = {item.status for item in checks}
    return SwapReport(status="conflict" if "conflict" in states else "unknown" if "unknown" in states else "match",
                      checks=checks)


@router.get("/catalog")
def assembly_catalog(db: Session = Depends(get_db), _user: User = Depends(get_current_user)) -> Catalog:
    return catalog(db)


@router.post("/compare")
def compare_modules(payload: SwapRequest, db: Session = Depends(get_db),
                    _auth: AuthContext = Depends(require_csrf)) -> SwapReport:
    items = resolve_modules(db, {payload.old_id, payload.new_id})
    return compare(items[payload.old_id], items[payload.new_id])


@router.get("")
def list_assemblies(db: Session = Depends(get_db), _user: User = Depends(get_current_user)) -> AssemblyList:
    # Keep unresolved IDs in saved projects so that owners can explicitly repair their lists.
    rows = db.scalars(select(AssemblyRow).where(AssemblyRow.deleted_at.is_(None))
                      .order_by(AssemblyRow.updated_at.desc(), AssemblyRow.id))
    return AssemblyList(items=[Assembly.model_validate(row, from_attributes=True) for row in rows])


def _edit(db: Session, assembly_id: str, expected: int) -> AssemblyRow:
    conditions = (AssemblyRow.id == assembly_id, AssemblyRow.deleted_at.is_(None))
    row = db.scalar(update(AssemblyRow).where(*conditions, AssemblyRow.version == expected)
                    .values(version=AssemblyRow.version + 1, updated_at=utcnow()).returning(AssemblyRow))
    if row is None:
        current = db.scalar(select(AssemblyRow.version).where(*conditions))
        if current is None:
            raise ApiError(404, "NOT_FOUND", "该组装方案不存在或已删除。")
        raise ApiError(409, "VERSION_CONFLICT", "组装方案已被修改，请刷新后重试。", {"current_version": current})
    return row


def _save(db: Session, row: AssemblyRow, auth: AuthContext, payload: AssemblyData | None) -> Assembly:
    if payload is None:
        row.deleted_at = utcnow()
        action = "delete"
    else:
        resolve_modules(db, {line.hardware_id for line in payload.lines}, lock=True)
        row.name, row.notes = payload.name, payload.notes
        row.lines = [line.model_dump() for line in payload.lines]
        action = "update" if row.id else "create"
        db.add(row)
    db.flush()
    record_audit(db, actor_id=auth.user.id, action="assembly." + action, object_type="assembly",
                 object_id=row.id, changes={"name": row.name, "version": row.version, "lines": len(row.lines)})
    db.commit()
    return Assembly.model_validate(row, from_attributes=True)


@router.post("", status_code=201)
def create_assembly(payload: AssemblyData, db: Session = Depends(get_db),
                    auth: AuthContext = Depends(require_csrf)) -> Assembly:
    return _save(db, AssemblyRow(), auth, payload)


@router.put("/{assembly_id}")
def update_assembly(assembly_id: str, payload: AssemblyUpdate, db: Session = Depends(get_db),
                    auth: AuthContext = Depends(require_csrf)) -> Assembly:
    return _save(db, _edit(db, assembly_id, payload.expected_version), auth, payload)


@router.delete("/{assembly_id}")
def delete_assembly(assembly_id: str, expected_version: int = Query(ge=1),
                    db: Session = Depends(get_db), auth: AuthContext = Depends(require_csrf)) -> StatusOkResponse:
    _save(db, _edit(db, assembly_id, expected_version), auth, None)
    return StatusOkResponse()
