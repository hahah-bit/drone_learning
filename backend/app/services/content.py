from __future__ import annotations

import hashlib
import json
import re
import uuid
from typing import Any

from sqlalchemy import Select, and_, delete, select
from sqlalchemy.orm import Session

from app.core.db import utcnow
from app.core.errors import ApiError
from app.models import (
    Asset,
    AssetReference,
    Chapter,
    Course,
    Document,
    DocumentDraft,
    DocumentRevision,
)

ASSET_URI_RE = re.compile(
    r"asset://([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})"
)
NON_ASCII_SLUG_RE = re.compile(r"[^a-z0-9]+")


def normalize_metadata(
    *,
    tags: list[str] | None = None,
    cover_asset_id: str | None = None,
    related_workflow_id: str | None = None,
    issue_status: str | None = None,
    environment: str | None = None,
) -> dict[str, Any]:
    return {
        "tags": list(tags or []),
        "cover_asset_id": cover_asset_id,
        "related_workflow_id": related_workflow_id,
        "issue_status": issue_status,
        "environment": environment,
    }


def extract_metadata(meta: dict[str, Any] | None) -> dict[str, Any]:
    src = meta or {}
    return normalize_metadata(
        tags=src.get("tags") or [],
        cover_asset_id=src.get("cover_asset_id"),
        related_workflow_id=src.get("related_workflow_id"),
        issue_status=src.get("issue_status"),
        environment=src.get("environment"),
    )


def compute_content_hash(
    *,
    title: str,
    summary: str,
    body_md: str,
    chapter_id: str | None,
    metadata: dict[str, Any],
) -> str:
    payload = {
        "title": title,
        "summary": summary,
        "body_md": body_md,
        "chapter_id": chapter_id,
        "metadata": extract_metadata(metadata),
    }
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def extract_asset_ids(body_md: str, cover_asset_id: str | None) -> set[str]:
    found = {m.group(1).lower() for m in ASSET_URI_RE.finditer(body_md or "")}
    if cover_asset_id:
        found.add(cover_asset_id.lower())
    return found


def generate_unique_slug(db: Session, title: str, explicit_slug: str | None = None) -> str:
    if explicit_slug:
        exists = db.execute(select(Document.id).where(Document.slug == explicit_slug)).scalar_one_or_none()
        if exists is not None:
            raise ApiError(409, "SLUG_CONFLICT", "Slug is already in use")
        return explicit_slug

    ascii_base = NON_ASCII_SLUG_RE.sub("-", title.lower()).strip("-")
    ascii_base = re.sub(r"-{2,}", "-", ascii_base)[:120].strip("-")
    if len(ascii_base) >= 2:
        candidate = ascii_base
        exists = db.execute(select(Document.id).where(Document.slug == candidate)).scalar_one_or_none()
        if exists is None:
            return candidate
        for _ in range(10):
            short = uuid.uuid4().hex[:8]
            candidate = f"{ascii_base[:160]}-{short}"
            if db.execute(select(Document.id).where(Document.slug == candidate)).scalar_one_or_none() is None:
                return candidate

    while True:
        candidate = f"doc-{uuid.uuid4().hex[:10]}"
        if db.execute(select(Document.id).where(Document.slug == candidate)).scalar_one_or_none() is None:
            return candidate


def validate_draft_chapter(db: Session, chapter_id: str | None) -> None:
    if chapter_id is None:
        return
    active_id = db.scalar(select(Chapter.id).where(Chapter.id == chapter_id, Chapter.deleted_at.is_(None)))
    if active_id is None:
        raise ApiError(422, "INVALID_CHAPTER", "Chapter does not exist or has been deleted")


def create_document_draft(
    db: Session,
    *,
    doc_type: str,
    title: str,
    summary: str,
    body_md: str,
    chapter_id: str | None,
    metadata: dict[str, Any],
    actor_id: str,
    explicit_slug: str | None = None,
) -> Document:
    validate_draft_chapter(db, chapter_id)

    now = utcnow()
    doc = Document(
        type=doc_type,
        slug=generate_unique_slug(db, title, explicit_slug),
        status="draft",
        version=1,
        created_by=actor_id,
        updated_by=actor_id,
        created_at=now,
        updated_at=now,
        draft=DocumentDraft(
            title=title,
            summary=summary,
            body_md=body_md,
            chapter_id=chapter_id,
            metadata_json=metadata,
            content_hash=compute_content_hash(
                title=title,
                summary=summary,
                body_md=body_md,
                chapter_id=chapter_id,
                metadata=metadata,
            ),
            updated_by=actor_id,
            updated_at=now,
        ),
    )
    db.add(doc)
    db.flush()
    validate_and_sync_draft_assets(
        db,
        document_id=doc.id,
        body_md=body_md,
        cover_asset_id=metadata.get("cover_asset_id"),
    )
    return doc


def load_assets_map(db: Session, asset_ids: set[str]) -> dict[str, Asset]:
    if not asset_ids:
        return {}
    stmt = select(Asset).where(Asset.id.in_(asset_ids)).order_by(Asset.id)
    # Row-level lock on PostgreSQL (SQLite ignores/no-ops or we only apply on non-sqlite)
    bind = db.get_bind()
    if bind is not None and bind.dialect.name != "sqlite":
        stmt = stmt.with_for_update()
    rows = db.execute(stmt).scalars().all()
    return {row.id.lower(): row for row in rows}


def validate_and_sync_draft_assets(
    db: Session,
    *,
    document_id: str,
    body_md: str,
    cover_asset_id: str | None,
) -> set[str]:
    asset_ids = extract_asset_ids(body_md, cover_asset_id)
    assets_map = load_assets_map(db, asset_ids)

    missing_or_deleted: list[str] = []
    for aid in sorted(asset_ids):
        asset = assets_map.get(aid)
        if asset is None or asset.status in {"deleting", "deleted"} or asset.mime_type == "model/gltf-binary":
            missing_or_deleted.append(aid)

    if missing_or_deleted:
        raise ApiError(
            status_code=422,
            code="INVALID_ASSET_REFERENCE",
            message="Referenced assets do not exist or are being deleted",
            details={"asset_ids": missing_or_deleted},
        )

    db.execute(
        delete(AssetReference).where(
            AssetReference.document_id == document_id,
            AssetReference.scope == "draft",
        )
    )
    now = utcnow()
    for aid in sorted(asset_ids):
        asset = assets_map[aid]
        db.add(
            AssetReference(
                asset_id=asset.id,
                document_id=document_id,
                scope="draft",
                revision_id=None,
                created_at=now,
            )
        )
    return asset_ids


def validate_assets_ready_for_publish(
    db: Session,
    *,
    body_md: str,
    cover_asset_id: str | None,
) -> dict[str, Asset]:
    asset_ids = extract_asset_ids(body_md, cover_asset_id)
    assets_map = load_assets_map(db, asset_ids)

    not_ready: list[str] = []
    for aid in sorted(asset_ids):
        asset = assets_map.get(aid)
        if asset is None or asset.status != "ready" or asset.mime_type == "model/gltf-binary":
            not_ready.append(aid)

    if not_ready:
        raise ApiError(
            status_code=422,
            code="ASSET_NOT_READY",
            message="All referenced assets must be in ready status before publishing",
            details={"asset_ids": not_ready},
        )

    if cover_asset_id:
        cover = assets_map.get(cover_asset_id.lower())
        if cover is not None and not cover.mime_type.startswith("image/"):
            raise ApiError(
                status_code=422,
                code="INVALID_COVER_ASSET",
                message="Cover asset must be an image",
                details={"cover_asset_id": cover_asset_id},
            )

    return assets_map


def create_revision_from_draft(
    db: Session,
    *,
    doc: Document,
    draft: DocumentDraft,
    actor_id: str | None,
    note: str | None = None,
    reuse_if_same_hash: bool = True,
) -> tuple[DocumentRevision, bool]:
    latest_rev = db.execute(
        select(DocumentRevision)
        .where(DocumentRevision.document_id == doc.id)
        .order_by(DocumentRevision.revision_no.desc())
        .limit(1)
    ).scalar_one_or_none()

    if reuse_if_same_hash and latest_rev is not None and latest_rev.content_hash == draft.content_hash:
        return latest_rev, False

    max_no = latest_rev.revision_no if latest_rev is not None else 0
    now = utcnow()
    meta = extract_metadata(draft.metadata_json)
    rev = DocumentRevision(
        document_id=doc.id,
        revision_no=max_no + 1,
        title=draft.title,
        summary=draft.summary,
        body_md=draft.body_md,
        chapter_id=draft.chapter_id,
        metadata_json=meta,
        content_hash=draft.content_hash,
        note=note,
        created_by=actor_id,
        created_at=now,
    )
    db.add(rev)
    db.flush()

    asset_ids = extract_asset_ids(draft.body_md, meta.get("cover_asset_id"))
    assets_map = load_assets_map(db, asset_ids)
    for aid in sorted(asset_ids):
        asset = assets_map.get(aid)
        if asset is not None:
            db.add(
                AssetReference(
                    asset_id=asset.id,
                    document_id=doc.id,
                    scope="revision",
                    revision_id=rev.id,
                    created_at=now,
                )
            )
    return rev, True


def compute_has_unpublished_changes(doc: Document, draft: DocumentDraft | None, published_rev: DocumentRevision | None) -> bool:
    if draft is None or doc.published_revision_id is None or published_rev is None:
        return False
    return draft.content_hash != published_rev.content_hash


def get_public_chapter_ids(db: Session) -> tuple[set[str], dict[str, Chapter], dict[str, Course]]:
    """Return (publicly_visible_chapter_ids, chapter_by_id, visible_course_by_id).

    A chapter is publicly readable iff:
    - chapter.deleted_at is None
    - chapter.visible is True
    - its course exists and course.visible is True
    - every ancestor chapter up to root exists, is not deleted, and is visible.
    """
    courses = db.scalars(select(Course).where(Course.visible.is_(True), Course.deleted_at.is_(None))).all()
    visible_courses = {c.id: c for c in courses}

    chapters = db.execute(select(Chapter).where(Chapter.deleted_at.is_(None))).scalars().all()
    chapter_map = {ch.id: ch for ch in chapters}

    public_ids: set[str] = set()
    for ch in chapters:
        if ch.course_id not in visible_courses:
            continue
        cur: Chapter | None = ch
        ok = True
        seen: set[str] = set()
        while cur is not None:
            if cur.id in seen:
                ok = False
                break
            seen.add(cur.id)
            if not cur.visible or cur.deleted_at is not None or cur.course_id != ch.course_id:
                ok = False
                break
            if cur.parent_id is None:
                break
            cur = chapter_map.get(cur.parent_id)
            if cur is None:
                ok = False
                break
        if ok:
            public_ids.add(ch.id)

    return public_ids, chapter_map, visible_courses


def get_descendant_chapter_ids(root_id: str, chapter_map: dict[str, Chapter], allowed_ids: set[str]) -> set[str]:
    if root_id not in allowed_ids:
        return set()
    children_by_parent: dict[str | None, list[str]] = {}
    for cid in allowed_ids:
        ch = chapter_map[cid]
        children_by_parent.setdefault(ch.parent_id, []).append(cid)

    result: set[str] = set()
    stack = [root_id]
    while stack:
        current = stack.pop()
        if current in result:
            continue
        result.add(current)
        for child_id in children_by_parent.get(current, []):
            stack.append(child_id)
    return result


def select_public_document_revisions(chapter_ids: set[str]) -> Select[tuple[Document, DocumentRevision]]:
    return (
        select(Document, DocumentRevision)
        .join(
            DocumentRevision,
            and_(
                Document.published_revision_id == DocumentRevision.id,
                DocumentRevision.document_id == Document.id,
            ),
        )
        .where(
            Document.deleted_at.is_(None),
            Document.status == "published",
            DocumentRevision.chapter_id.in_(chapter_ids),
        )
    )


def chapter_depth(chapter_id: str | None, chapter_map: dict[str, Chapter]) -> int:
    depth = 0
    cur_id = chapter_id
    seen: set[str] = set()
    while cur_id is not None:
        if cur_id in seen:
            return 999
        seen.add(cur_id)
        ch = chapter_map.get(cur_id)
        if ch is None:
            break
        depth += 1
        cur_id = ch.parent_id
    return depth


def chapter_subtree_height(chapter_id: str, chapter_map: dict[str, Chapter]) -> int:
    children_by_parent: dict[str | None, list[str]] = {}
    for ch in chapter_map.values():
        children_by_parent.setdefault(ch.parent_id, []).append(ch.id)

    def _height(cid: str, seen: set[str]) -> int:
        if cid in seen:
            return 1
        seen.add(cid)
        kids = children_by_parent.get(cid, [])
        if not kids:
            return 1
        return 1 + max(_height(k, seen) for k in kids)

    return _height(chapter_id, set())


def is_chapter_descendant(candidate_parent_id: str, chapter_id: str, chapter_map: dict[str, Chapter]) -> bool:
    cur_id: str | None = candidate_parent_id
    seen: set[str] = set()
    while cur_id is not None:
        if cur_id == chapter_id:
            return True
        if cur_id in seen:
            return True
        seen.add(cur_id)
        ch = chapter_map.get(cur_id)
        cur_id = ch.parent_id if ch is not None else None
    return False
