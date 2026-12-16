from __future__ import annotations

from datetime import datetime, time, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.core.db import utcnow
from app.deps import AuthContext, get_current_user, get_db, require_csrf
from app.models import Board, CollectorConfig, Document, DocumentRevision, SiteSetting, Task, User
from app.routers.admin_boards import SHANGHAI_TZ, is_task_overdue, shanghai_today
from app.routers.admin_content import _build_admin_doc_list_item
from app.schemas import (
    CollectorHealthSummary,
    OverviewResponse,
    OverviewTaskCounts,
    SiteSettingsOut,
    SiteSettingsPatchRequest,
)
from app.services.audit import record_audit

router = APIRouter(prefix="/api/v1/admin", tags=["admin-misc"])

DEFAULT_SETTING_ID = "default"


def _get_or_create_settings(db: Session) -> SiteSetting:
    row = db.execute(select(SiteSetting).where(SiteSetting.id == DEFAULT_SETTING_ID)).scalar_one_or_none()
    if row is None:
        row = SiteSetting(
            id=DEFAULT_SETTING_ID,
            site_name="无人机从 0 到 1",
            site_description="无人机从 0 到 1 教程与资源知识库",
            display_settings={},
            updated_at=utcnow(),
        )
        db.add(row)
        db.flush()
    return row


@router.get("/settings", response_model=SiteSettingsOut)
def get_site_settings(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SiteSettingsOut:
    row = db.execute(select(SiteSetting).where(SiteSetting.id == DEFAULT_SETTING_ID)).scalar_one_or_none()
    if row is None:
        return SiteSettingsOut(
            site_name="无人机从 0 到 1",
            site_description="无人机从 0 到 1 教程与资源知识库",
            display_settings={},
            updated_at=None,
        )
    return SiteSettingsOut(
        site_name=row.site_name,
        site_description=row.site_description,
        display_settings=dict(row.display_settings or {}),
        updated_at=row.updated_at,
    )


@router.patch("/settings", response_model=SiteSettingsOut)
def patch_site_settings(
    payload: SiteSettingsPatchRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> SiteSettingsOut:
    row = _get_or_create_settings(db)
    provided = payload.model_fields_set
    if "site_name" in provided and payload.site_name is not None:
        row.site_name = payload.site_name
    if "site_description" in provided and payload.site_description is not None:
        row.site_description = payload.site_description
    if "display_settings" in provided and payload.display_settings is not None:
        row.display_settings = dict(payload.display_settings)
    row.updated_by = auth.user.id
    row.updated_at = utcnow()

    record_audit(
        db,
        actor_id=auth.user.id,
        action="settings.update",
        object_type="site_settings",
        object_id=row.id,
        changes={"site_name": row.site_name},
    )
    db.commit()
    return SiteSettingsOut(
        site_name=row.site_name,
        site_description=row.site_description,
        display_settings=dict(row.display_settings or {}),
        updated_at=row.updated_at,
    )


@router.get("/overview", response_model=OverviewResponse)
def get_admin_overview(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OverviewResponse:
    tasks = db.execute(
        select(Task)
        .join(Board, Board.id == Task.board_id)
        .where(Task.deleted_at.is_(None), Board.deleted_at.is_(None))
    ).scalars().all()

    today = shanghai_today()
    counts = {
        "todo": 0,
        "pending_approval": 0,
        "in_progress": 0,
        "done": 0,
        "pending_verification": 0,
        "overdue": 0,
    }
    for task in tasks:
        if task.status in counts:
            counts[task.status] += 1
        if is_task_overdue(task, today=today):
            counts["overdue"] += 1

    recent_docs = (
        db.execute(
            select(Document)
            .options(joinedload(Document.draft), joinedload(Document.published_revision))
            .where(Document.deleted_at.is_(None))
            .order_by(Document.updated_at.desc(), Document.id.asc())
            .limit(10)
        )
        .scalars()
        .all()
    )

    collectors = db.execute(
        select(CollectorConfig).order_by(CollectorConfig.adapter.asc())
    ).scalars().all()

    # One bucket per calendar day in the same time zone as board deadlines.
    first_day = today - timedelta(days=27)
    start = datetime.combine(first_day, time.min, tzinfo=SHANGHAI_TZ)
    activity = [0] * 28
    revisions = db.scalars(
        select(DocumentRevision.created_at)
        .join(Document, Document.id == DocumentRevision.document_id)
        .where(Document.deleted_at.is_(None), DocumentRevision.created_at >= start)
    )
    for timestamp in revisions:
        day = timestamp.astimezone(SHANGHAI_TZ).date()
        if day <= today:
            activity[(day - first_day).days] += 1
    totals = db.execute(
        select(Document.status, func.count(Document.id))
        .where(Document.deleted_at.is_(None))
        .group_by(Document.status)
    ).all()

    return OverviewResponse(
        activity_start=first_day,
        daily_revisions=activity,
        document_totals=dict(totals),
        task_counts=OverviewTaskCounts(**counts),
        recent_documents=[_build_admin_doc_list_item(d) for d in recent_docs],
        collectors=[
            CollectorHealthSummary(
                id=c.id,
                adapter=c.adapter,
                enabled=c.enabled,
                health=c.health,
                last_success_at=c.last_success_at,
                last_error_code=c.last_error_code,
                last_error_message=c.last_error_message,
            )
            for c in collectors
        ],
    )


@router.get("/users")
def list_admin_users(
    db: Session = Depends(get_db),
    _auth: AuthContext = Depends(get_current_user),
) -> dict:
    users = db.execute(select(User).where(User.is_active.is_(True)).order_by(User.username)).scalars().all()
    return {"items": [{"id": u.id, "username": u.username} for u in users]}
