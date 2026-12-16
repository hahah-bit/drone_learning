from __future__ import annotations

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile, status
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.deps import AuthContext, get_current_user, get_db, get_settings_dep, require_csrf
from app.models import Asset, AssetReference, FlowAssetReference, User
from app.schemas import DocumentType
from app.services.media import (
    build_content_disposition,
    delete_asset_with_protection,
    export_document_zip,
    import_markdown_upload,
    is_asset_publicly_readable,
    resolve_storage_path,
    store_uploaded_asset,
)

router = APIRouter(prefix="/api/v1", tags=["media"])


class AssetUploadResponse(BaseModel):
    id: str
    original_name: str
    mime_type: str
    size_bytes: int
    sha256: str
    status: str
    url: str
    uploaded_by: str | None
    created_at: datetime


class AssetListItem(BaseModel):
    id: str
    original_name: str
    mime_type: str
    size_bytes: int
    sha256: str
    status: str
    url: str
    reference_count: int
    uploaded_by: str | None
    created_at: datetime
    updated_at: datetime


class AssetListResponse(BaseModel):
    items: list[AssetListItem]
    page: int
    page_size: int
    total: int


class AssetDeleteResponse(BaseModel):
    id: str
    status: str


class MarkdownImportResponse(BaseModel):
    document_id: str
    slug: str
    title: str
    warnings: list[str] = Field(default_factory=list)


def _asset_admin_url(asset_id: str) -> str:
    return f"/api/v1/admin/assets/{asset_id}"


@router.post("/admin/assets", response_model=AssetUploadResponse, status_code=status.HTTP_201_CREATED)
def upload_admin_asset(
    file: UploadFile = File(...),
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> AssetUploadResponse:
    asset = store_uploaded_asset(
        db,
        settings=settings,
        upload_file=file,
        actor_id=auth.user.id,
    )
    return AssetUploadResponse(
        id=asset.id,
        original_name=asset.original_name,
        mime_type=asset.mime_type,
        size_bytes=asset.size_bytes,
        sha256=asset.sha256,
        status=asset.status,
        url=_asset_admin_url(asset.id),
        uploaded_by=asset.uploaded_by,
        created_at=asset.created_at,
    )


@router.get("/admin/assets", response_model=AssetListResponse)
def list_admin_assets(
    status: str | None = None,
    q: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AssetListResponse:
    stmt = select(Asset).where(Asset.status != "deleted")
    if status is not None:
        stmt = stmt.where(Asset.status == status)
    if q and q.strip():
        like_pat = f"%{q.strip()}%"
        stmt = stmt.where(Asset.original_name.ilike(like_pat))

    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    assets = (
        db.execute(
            stmt.order_by(Asset.created_at.desc(), Asset.id.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        .scalars()
        .all()
    )

    ref_counts: dict[str, int] = {}
    if assets:
        asset_ids = [a.id for a in assets]
        rows = db.execute(
            select(AssetReference.asset_id, func.count(AssetReference.id))
            .where(AssetReference.asset_id.in_(asset_ids))
            .group_by(AssetReference.asset_id)
        ).all()
        ref_counts = {str(aid): int(cnt) for aid, cnt in rows}
        for aid, count in db.execute(
            select(FlowAssetReference.asset_id, func.count())
            .where(FlowAssetReference.asset_id.in_(asset_ids))
            .group_by(FlowAssetReference.asset_id)
        ):
            ref_counts[aid] = ref_counts.get(aid, 0) + count

    items = [
        AssetListItem(
            id=a.id,
            original_name=a.original_name,
            mime_type=a.mime_type,
            size_bytes=a.size_bytes,
            sha256=a.sha256,
            status=a.status,
            url=_asset_admin_url(a.id),
            reference_count=ref_counts.get(a.id, 0),
            uploaded_by=a.uploaded_by,
            created_at=a.created_at,
            updated_at=a.updated_at,
        )
        for a in assets
    ]
    return AssetListResponse(
        items=items,
        page=page,
        page_size=page_size,
        total=total,
    )


@router.get("/admin/assets/{asset_id}")
def get_admin_asset(
    asset_id: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> FileResponse:
    asset = db.execute(select(Asset).where(Asset.id == asset_id)).scalar_one_or_none()
    if asset is None or asset.status != "ready":
        raise ApiError(404, "NOT_FOUND", "Asset not found")

    file_path = resolve_storage_path(settings, asset.storage_key)
    if not file_path.is_file():
        raise ApiError(404, "NOT_FOUND", "Asset file not found")

    return FileResponse(
        path=str(file_path),
        media_type=asset.mime_type,
        headers={
            "Content-Disposition": build_content_disposition(asset.mime_type, asset.original_name),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.delete("/admin/assets/{asset_id}", response_model=AssetDeleteResponse)
def delete_admin_asset(
    asset_id: str,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> AssetDeleteResponse:
    asset = delete_asset_with_protection(
        db,
        settings=settings,
        asset_id=asset_id,
        actor_id=auth.user.id,
    )
    return AssetDeleteResponse(id=asset.id, status=asset.status)


@router.get("/public/assets/{asset_id}")
def get_public_asset(
    asset_id: str,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> FileResponse:
    asset = is_asset_publicly_readable(db, asset_id)
    if asset is None:
        raise ApiError(404, "NOT_FOUND", "Asset not found")

    file_path = resolve_storage_path(settings, asset.storage_key)
    if not file_path.is_file():
        raise ApiError(404, "NOT_FOUND", "Asset not found")

    return FileResponse(
        path=str(file_path),
        media_type=asset.mime_type,
        headers={
            "Content-Disposition": build_content_disposition(asset.mime_type, asset.original_name),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.post("/admin/imports/markdown", response_model=MarkdownImportResponse, status_code=status.HTTP_201_CREATED)
def import_markdown(
    file: UploadFile = File(...),
    chapter_id: str | None = Form(default=None),
    doc_type: DocumentType = Form(default="workflow", alias="type"),
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> MarkdownImportResponse:
    result = import_markdown_upload(
        db,
        settings=settings,
        upload_file=file,
        actor_id=auth.user.id,
        chapter_id=chapter_id,
        doc_type=doc_type,
    )
    return MarkdownImportResponse(**result)


@router.get("/admin/documents/{doc_id}/export")
def export_admin_document(
    doc_id: str,
    source: Literal["draft", "published"] = Query("draft"),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> Response:
    zip_name, zip_bytes = export_document_zip(
        db,
        settings=settings,
        doc_id=doc_id,
        source=source,
    )
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={
            "Content-Disposition": build_content_disposition("application/zip", zip_name),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )
