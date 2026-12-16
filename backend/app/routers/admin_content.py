from __future__ import annotations

import hashlib
import json
from datetime import timedelta
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, Query, status
from fastapi.responses import JSONResponse
from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.core.db import utcnow
from app.core.errors import ApiError
from app.deps import AuthContext, get_current_user, get_db, require_csrf
from app.models import (
    Chapter,
    Course,
    Document,
    DocumentDraft,
    DocumentRevision,
    Hardware,
    IdempotencyRequest,
    User,
)
from app.schemas import (
    AdminDocumentDetail,
    AdminDocumentListItem,
    AdminDocumentListResponse,
    BookCreateRequest,
    BookListResponse,
    BookOut,
    BookUpdateRequest,
    ChapterCreateRequest,
    ChapterDeleteResponse,
    ChapterListResponse,
    ChapterOut,
    ChapterUpdateRequest,
    DocumentCheckpointRequest,
    DocumentCheckpointResponse,
    DocumentCreateRequest,
    DocumentDeleteResponse,
    DocumentDraftOut,
    DocumentDraftSaveResponse,
    DocumentPatchRequest,
    DocumentPublishRequest,
    DocumentPublishResponse,
    DocumentRestoreRequest,
    DocumentRevisionListResponse,
    DocumentRevisionOut,
    DocumentStatus,
    DocumentStatusChangeResponse,
    DocumentType,
    DocumentUnpublishRequest,
    StatusOkResponse,
)
from app.services.audit import record_audit
from app.services.sag2 import sync_published_source
from app.services.content import (
    chapter_depth,
    chapter_subtree_height,
    compute_content_hash,
    compute_has_unpublished_changes,
    create_document_draft,
    create_revision_from_draft,
    extract_metadata,
    get_descendant_chapter_ids,
    is_chapter_descendant,
    normalize_metadata,
    validate_and_sync_draft_assets,
    validate_assets_ready_for_publish,
    validate_draft_chapter,
)

router = APIRouter(prefix="/api/v1/admin", tags=["admin-content"])

IDEMPOTENCY_TTL_HOURS = 24
MAX_CHAPTER_DEPTH = 3


def _build_draft_out(draft: DocumentDraft) -> DocumentDraftOut:
    meta = extract_metadata(draft.metadata_json)
    return DocumentDraftOut(
        title=draft.title,
        summary=draft.summary,
        body_md=draft.body_md,
        chapter_id=draft.chapter_id,
        tags=meta["tags"],
        cover_asset_id=meta["cover_asset_id"],
        related_workflow_id=meta["related_workflow_id"],
        issue_status=meta["issue_status"],
        environment=meta["environment"],
        content_hash=draft.content_hash,
        updated_at=draft.updated_at,
        updated_by=draft.updated_by,
    )


def _build_admin_doc_detail(doc: Document) -> AdminDocumentDetail:
    if doc.draft is None:
        raise ApiError(500, "INTERNAL_ERROR", "Document draft missing")
    return AdminDocumentDetail(
        id=doc.id,
        type=doc.type,  # type: ignore[arg-type]
        slug=doc.slug,
        status=doc.status,  # type: ignore[arg-type]
        version=doc.version,
        published_revision_id=doc.published_revision_id,
        first_published_at=doc.first_published_at,
        published_at=doc.published_at,
        has_unpublished_changes=compute_has_unpublished_changes(doc, doc.draft, doc.published_revision),
        deleted_at=doc.deleted_at,
        created_at=doc.created_at,
        updated_at=doc.updated_at,
        updated_by=doc.updated_by,
        draft=_build_draft_out(doc.draft),
    )


def _build_admin_doc_list_item(doc: Document) -> AdminDocumentListItem:
    draft = doc.draft
    meta = extract_metadata(draft.metadata_json if draft else {})
    return AdminDocumentListItem(
        id=doc.id,
        type=doc.type,  # type: ignore[arg-type]
        slug=doc.slug,
        title=draft.title if draft else "",
        summary=draft.summary if draft else "",
        chapter_id=draft.chapter_id if draft else None,
        tags=meta["tags"],
        status=doc.status,  # type: ignore[arg-type]
        version=doc.version,
        published_revision_id=doc.published_revision_id,
        has_unpublished_changes=compute_has_unpublished_changes(doc, draft, doc.published_revision),
        deleted_at=doc.deleted_at,
        published_at=doc.published_at,
        updated_at=doc.updated_at,
        updated_by=doc.updated_by,
    )


def _load_doc_or_404(db: Session, doc_id: str, *, allow_deleted: bool = False) -> Document:
    doc = db.execute(
        select(Document)
        .options(joinedload(Document.draft), joinedload(Document.published_revision))
        .where(Document.id == doc_id)
    ).scalar_one_or_none()
    if doc is None or (not allow_deleted and doc.deleted_at is not None):
        raise ApiError(404, "NOT_FOUND", "Document not found")
    return doc


def _verify_related_workflow(db: Session, related_workflow_id: str | None, self_doc_id: str | None = None) -> None:
    if related_workflow_id is None:
        return
    if self_doc_id and related_workflow_id == self_doc_id:
        raise ApiError(422, "INVALID_RELATED_WORKFLOW", "Document cannot reference itself as related workflow")
    wf = db.execute(
        select(Document).where(
            Document.id == related_workflow_id,
            Document.type == "workflow",
            Document.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if wf is None:
        raise ApiError(422, "INVALID_RELATED_WORKFLOW", "Referenced workflow does not exist")


def _assert_version(doc: Document, expected_version: int) -> None:
    if doc.version != expected_version:
        raise ApiError(
            status_code=409,
            code="VERSION_CONFLICT",
            message="内容已被另一位管理员修改，请保留本地输入并刷新版本",
            details={
                "current_version": doc.version,
                "updated_at": doc.updated_at.isoformat() if doc.updated_at else None,
                "updated_by": doc.updated_by,
            },
        )


def _request_hash(payload: dict[str, object]) -> str:
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


# --- Document Endpoints ---


@router.get("/documents", response_model=AdminDocumentListResponse)
def list_admin_documents(
    type: DocumentType | None = None,
    status: DocumentStatus | None = None,
    chapter_id: str | None = None,
    course_id: str | None = None,
    q: str | None = None,
    include_deleted: bool = False,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AdminDocumentListResponse:
    stmt = select(Document).join(DocumentDraft, DocumentDraft.document_id == Document.id)
    if not include_deleted:
        stmt = stmt.where(Document.deleted_at.is_(None))
    if type is not None:
        stmt = stmt.where(Document.type == type)
    if status is not None:
        stmt = stmt.where(Document.status == status)
    if chapter_id is not None:
        stmt = stmt.where(DocumentDraft.chapter_id == chapter_id)
    if course_id is not None:
        stmt = stmt.where(DocumentDraft.chapter_id.in_(
            select(Chapter.id).where(Chapter.course_id == course_id, Chapter.deleted_at.is_(None))
        ))
    if q and q.strip():
        like_pat = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                DocumentDraft.title.ilike(like_pat),
                DocumentDraft.summary.ilike(like_pat),
                DocumentDraft.body_md.ilike(like_pat),
                Document.slug.ilike(like_pat),
            )
        )

    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    docs = (
        db.execute(
            stmt.options(joinedload(Document.draft), joinedload(Document.published_revision))
            .order_by(Document.updated_at.desc(), Document.id.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        .scalars()
        .all()
    )

    return AdminDocumentListResponse(
        items=[_build_admin_doc_list_item(d) for d in docs],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.post("/documents", response_model=AdminDocumentDetail, status_code=status.HTTP_201_CREATED)
def create_document(
    payload: DocumentCreateRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> AdminDocumentDetail:
    _verify_related_workflow(db, payload.related_workflow_id)
    doc = create_document_draft(
        db,
        doc_type=payload.type,
        title=payload.title,
        summary=payload.summary,
        body_md=payload.body_md,
        chapter_id=payload.chapter_id,
        metadata=normalize_metadata(
            tags=payload.tags,
            cover_asset_id=payload.cover_asset_id,
            related_workflow_id=payload.related_workflow_id,
            issue_status=payload.issue_status,
            environment=payload.environment,
        ),
        actor_id=auth.user.id,
        explicit_slug=payload.slug,
    )
    record_audit(
        db,
        actor_id=auth.user.id,
        action="document.create",
        object_type="document",
        object_id=doc.id,
        changes={"type": doc.type, "slug": doc.slug},
    )
    db.commit()

    return _build_admin_doc_detail(doc)


@router.get("/documents/{doc_id}", response_model=AdminDocumentDetail)
def get_admin_document(
    doc_id: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AdminDocumentDetail:
    doc = _load_doc_or_404(db, doc_id, allow_deleted=True)
    return _build_admin_doc_detail(doc)


@router.patch("/documents/{doc_id}", response_model=DocumentDraftSaveResponse)
def patch_document_draft(
    doc_id: str,
    payload: DocumentPatchRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> DocumentDraftSaveResponse:
    doc = _load_doc_or_404(db, doc_id)
    _assert_version(doc, payload.expected_version)

    draft = doc.draft
    if draft is None:
        raise ApiError(500, "INTERNAL_ERROR", "Document draft missing")

    fields = payload.draft
    provided = fields.model_fields_set

    if "slug" in provided and fields.slug is not None and fields.slug != doc.slug:
        if doc.first_published_at is not None or doc.published_revision_id is not None:
            raise ApiError(422, "SLUG_LOCKED", "Slug cannot be modified after first publication")
        conflict = db.execute(
            select(Document.id).where(Document.slug == fields.slug, Document.id != doc.id)
        ).scalar_one_or_none()
        if conflict is not None:
            raise ApiError(409, "SLUG_CONFLICT", "Slug is already in use")
        doc.slug = fields.slug

    if "title" in provided:
        if fields.title is None:
            raise ApiError(422, "VALIDATION_ERROR", "title cannot be null")
        draft.title = fields.title

    if "summary" in provided:
        draft.summary = fields.summary if fields.summary is not None else ""

    if "body_md" in provided:
        draft.body_md = fields.body_md if fields.body_md is not None else ""

    if "chapter_id" in provided:
        validate_draft_chapter(db, fields.chapter_id)
        draft.chapter_id = fields.chapter_id

    meta = extract_metadata(draft.metadata_json)
    if "tags" in provided:
        meta["tags"] = fields.tags if fields.tags is not None else []
    if "cover_asset_id" in provided:
        meta["cover_asset_id"] = fields.cover_asset_id
    if "related_workflow_id" in provided:
        _verify_related_workflow(db, fields.related_workflow_id, self_doc_id=doc.id)
        meta["related_workflow_id"] = fields.related_workflow_id
    if "issue_status" in provided:
        meta["issue_status"] = fields.issue_status
    if "environment" in provided:
        meta["environment"] = fields.environment

    draft.metadata_json = meta
    draft.content_hash = compute_content_hash(
        title=draft.title,
        summary=draft.summary,
        body_md=draft.body_md,
        chapter_id=draft.chapter_id,
        metadata=meta,
    )
    now = utcnow()
    draft.updated_by = auth.user.id
    draft.updated_at = now

    validate_and_sync_draft_assets(
        db,
        document_id=doc.id,
        body_md=draft.body_md,
        cover_asset_id=meta.get("cover_asset_id"),
    )

    doc.version += 1
    doc.updated_by = auth.user.id
    doc.updated_at = now
    db.commit()

    return DocumentDraftSaveResponse(
        id=doc.id,
        version=doc.version,
        updated_at=doc.updated_at,
        updated_by=doc.updated_by,
        has_unpublished_changes=compute_has_unpublished_changes(doc, draft, doc.published_revision),
        content_hash=draft.content_hash,
    )


@router.post("/documents/{doc_id}/checkpoint", response_model=DocumentCheckpointResponse)
def checkpoint_document(
    doc_id: str,
    payload: DocumentCheckpointRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> DocumentCheckpointResponse:
    doc = _load_doc_or_404(db, doc_id)
    _assert_version(doc, payload.expected_version)

    draft = doc.draft
    if draft is None:
        raise ApiError(500, "INTERNAL_ERROR", "Document draft missing")

    rev, created = create_revision_from_draft(
        db,
        doc=doc,
        draft=draft,
        actor_id=auth.user.id,
        note=payload.note,
        reuse_if_same_hash=True,
    )
    if created:
        now = utcnow()
        doc.version += 1
        doc.updated_by = auth.user.id
        doc.updated_at = now
        record_audit(
            db,
            actor_id=auth.user.id,
            action="document.checkpoint",
            object_type="document",
            object_id=doc.id,
            changes={"revision_id": rev.id, "revision_no": rev.revision_no},
        )
        db.commit()

    return DocumentCheckpointResponse(
        revision_id=rev.id,
        revision_no=rev.revision_no,
        version=doc.version,
        created=created,
    )


@router.post("/documents/{doc_id}/publish", response_model=DocumentPublishResponse)
def publish_document(
    doc_id: str,
    payload: DocumentPublishRequest,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> DocumentPublishResponse | JSONResponse:
    now = utcnow()
    operation = f"publish_document:{doc_id}"
    req_hash = _request_hash(
        {
            "doc_id": doc_id,
            "expected_version": payload.expected_version,
            "note": payload.note,
        }
    )

    if idempotency_key:
        existing_idem = db.execute(
            select(IdempotencyRequest).where(
                IdempotencyRequest.actor_id == auth.user.id,
                IdempotencyRequest.operation == operation,
                IdempotencyRequest.key == idempotency_key,
            )
        ).scalar_one_or_none()
        if existing_idem is not None:
            if existing_idem.expires_at > now:
                if existing_idem.request_hash != req_hash:
                    raise ApiError(
                        409,
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    )
                if existing_idem.response_code is None or existing_idem.response_json is None:
                    raise ApiError(
                        409,
                        "OPERATION_IN_PROGRESS",
                        "Operation with this Idempotency-Key is currently in progress",
                    )
                return JSONResponse(
                    status_code=existing_idem.response_code,
                    content=existing_idem.response_json,
                )
            else:
                db.delete(existing_idem)
                db.flush()

    doc = _load_doc_or_404(db, doc_id)
    _assert_version(doc, payload.expected_version)

    draft = doc.draft
    if draft is None:
        raise ApiError(500, "INTERNAL_ERROR", "Document draft missing")

    if not draft.title or not draft.title.strip():
        raise ApiError(422, "TITLE_REQUIRED", "Title is required before publishing")

    if not draft.chapter_id:
        raise ApiError(422, "CHAPTER_REQUIRED", "A valid chapter is required before publishing")
    chapter = db.execute(
        select(Chapter).where(Chapter.id == draft.chapter_id, Chapter.deleted_at.is_(None))
    ).scalar_one_or_none()
    if chapter is None:
        raise ApiError(422, "CHAPTER_REQUIRED", "Selected chapter does not exist or has been deleted")

    meta = extract_metadata(draft.metadata_json)
    validate_assets_ready_for_publish(
        db,
        body_md=draft.body_md,
        cover_asset_id=meta.get("cover_asset_id"),
    )

    rev, _created = create_revision_from_draft(
        db,
        doc=doc,
        draft=draft,
        actor_id=auth.user.id,
        note=payload.note,
        reuse_if_same_hash=True,
    )

    doc.published_revision_id = rev.id
    doc.status = "published"
    doc.published_at = now
    if doc.first_published_at is None:
        doc.first_published_at = now
    doc.version += 1
    doc.updated_by = auth.user.id
    doc.updated_at = now

    sync_published_source(db, doc, rev)
    record_audit(
        db,
        actor_id=auth.user.id,
        action="document.publish",
        object_type="document",
        object_id=doc.id,
        changes={"revision_id": rev.id, "revision_no": rev.revision_no, "version": doc.version},
    )

    result = DocumentPublishResponse(
        id=doc.id,
        status="published",
        version=doc.version,
        published_revision_id=rev.id,
        revision_no=rev.revision_no,
        published_at=now,
        has_unpublished_changes=False,
    )

    if idempotency_key:
        db.add(
            IdempotencyRequest(
                actor_id=auth.user.id,
                operation=operation,
                key=idempotency_key,
                request_hash=req_hash,
                response_code=200,
                response_json=result.model_dump(mode="json"),
                expires_at=now + timedelta(hours=IDEMPOTENCY_TTL_HOURS),
                created_at=now,
            )
        )

    db.commit()
    return result


@router.post("/documents/{doc_id}/unpublish", response_model=DocumentStatusChangeResponse)
def unpublish_document(
    doc_id: str,
    payload: DocumentUnpublishRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> DocumentStatusChangeResponse:
    doc = _load_doc_or_404(db, doc_id)
    _assert_version(doc, payload.expected_version)

    now = utcnow()
    doc.status = "offline"
    doc.version += 1
    doc.updated_by = auth.user.id
    doc.updated_at = now

    record_audit(
        db,
        actor_id=auth.user.id,
        action="document.unpublish",
        object_type="document",
        object_id=doc.id,
        changes={"version": doc.version},
    )
    db.commit()

    return DocumentStatusChangeResponse(
        id=doc.id,
        status="offline",
        version=doc.version,
        updated_at=now,
    )


@router.get("/documents/{doc_id}/revisions", response_model=DocumentRevisionListResponse)
def list_document_revisions(
    doc_id: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DocumentRevisionListResponse:
    doc = _load_doc_or_404(db, doc_id, allow_deleted=True)
    revs = db.execute(
        select(DocumentRevision)
        .where(DocumentRevision.document_id == doc.id)
        .order_by(DocumentRevision.revision_no.desc())
    ).scalars().all()

    items = [
        DocumentRevisionOut(
            id=r.id,
            document_id=r.document_id,
            revision_no=r.revision_no,
            title=r.title,
            summary=r.summary,
            chapter_id=r.chapter_id,
            tags=extract_metadata(r.metadata_json)["tags"],
            content_hash=r.content_hash,
            note=r.note,
            created_by=r.created_by,
            created_at=r.created_at,
            is_published=(r.id == doc.published_revision_id),
        )
        for r in revs
    ]
    return DocumentRevisionListResponse(items=items)


@router.post("/documents/{doc_id}/restore", response_model=AdminDocumentDetail)
def restore_document_revision(
    doc_id: str,
    payload: DocumentRestoreRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> AdminDocumentDetail:
    doc = _load_doc_or_404(db, doc_id)
    _assert_version(doc, payload.expected_version)

    draft = doc.draft
    if draft is None:
        raise ApiError(500, "INTERNAL_ERROR", "Document draft missing")

    target_rev = db.execute(
        select(DocumentRevision).where(
            DocumentRevision.id == payload.revision_id,
            DocumentRevision.document_id == doc.id,
        )
    ).scalar_one_or_none()
    if target_rev is None:
        raise ApiError(404, "NOT_FOUND", "Revision not found for this document")

    # Backup current draft into revision history if it differs from latest revision
    create_revision_from_draft(
        db,
        doc=doc,
        draft=draft,
        actor_id=auth.user.id,
        note="Auto-backup before restore",
        reuse_if_same_hash=True,
    )

    now = utcnow()
    meta = extract_metadata(target_rev.metadata_json)
    draft.title = target_rev.title
    draft.summary = target_rev.summary
    draft.body_md = target_rev.body_md
    draft.chapter_id = target_rev.chapter_id
    draft.metadata_json = meta
    draft.content_hash = target_rev.content_hash
    draft.updated_by = auth.user.id
    draft.updated_at = now

    validate_and_sync_draft_assets(
        db,
        document_id=doc.id,
        body_md=draft.body_md,
        cover_asset_id=meta.get("cover_asset_id"),
    )

    # Restore NEVER alters status or published_revision_id
    doc.version += 1
    doc.updated_by = auth.user.id
    doc.updated_at = now

    record_audit(
        db,
        actor_id=auth.user.id,
        action="document.restore",
        object_type="document",
        object_id=doc.id,
        changes={"restored_revision_id": target_rev.id, "restored_revision_no": target_rev.revision_no},
    )
    db.commit()

    doc = _load_doc_or_404(db, doc.id)
    return _build_admin_doc_detail(doc)


@router.delete("/documents/{doc_id}", response_model=DocumentDeleteResponse)
def delete_document(
    doc_id: str,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> DocumentDeleteResponse:
    doc = _load_doc_or_404(db, doc_id)
    now = utcnow()
    doc.deleted_at = now
    doc.version += 1
    doc.updated_by = auth.user.id
    doc.updated_at = now

    record_audit(
        db,
        actor_id=auth.user.id,
        action="document.delete",
        object_type="document",
        object_id=doc.id,
    )
    db.commit()

    return DocumentDeleteResponse(id=doc.id, deleted_at=now, version=doc.version)


@router.post("/documents/{doc_id}/undelete", response_model=DocumentStatusChangeResponse)
def undelete_document(
    doc_id: str,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> DocumentStatusChangeResponse:
    doc = _load_doc_or_404(db, doc_id, allow_deleted=True)
    if doc.deleted_at is None:
        raise ApiError(409, "NOT_DELETED", "Document is not deleted")

    now = utcnow()
    doc.deleted_at = None
    doc.status = "offline" if doc.published_revision_id is not None else "draft"
    doc.version += 1
    doc.updated_by = auth.user.id
    doc.updated_at = now

    record_audit(
        db,
        actor_id=auth.user.id,
        action="document.undelete",
        object_type="document",
        object_id=doc.id,
        changes={"status": doc.status},
    )
    db.commit()

    return DocumentStatusChangeResponse(
        id=doc.id,
        status=doc.status,  # type: ignore[arg-type]
        version=doc.version,
        updated_at=now,
    )


# --- Book Endpoints ---


def _book_counts():
    chapters = select(func.count(Chapter.id)).where(
        Chapter.course_id == Course.id, Chapter.deleted_at.is_(None),
    ).correlate(Course).scalar_subquery()
    items = select(func.count(Hardware.id)).where(
        Hardware.book_id == Course.id, Hardware.deleted_at.is_(None),
    ).correlate(Course).scalar_subquery()
    return chapters, items


def _book_out(book: Course, chapter_count: int, hardware_count: int) -> BookOut:
    return BookOut.model_validate(book).model_copy(update={
        "chapter_count": chapter_count, "hardware_count": hardware_count,
    })


@router.get("/books")
def list_books(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BookListResponse:
    rows = db.execute(select(Course, *_book_counts()).where(Course.deleted_at.is_(None)).order_by(
        Course.sort_order, Course.created_at, Course.id,
    ))
    return BookListResponse(items=[_book_out(*row) for row in rows])


@router.post("/books", status_code=status.HTTP_201_CREATED)
def create_book(
    payload: BookCreateRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> BookOut:
    book = Course(slug=payload.slug or f"book-{uuid4().hex}", **payload.model_dump(exclude={"slug"}))
    db.add(book)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise ApiError(409, "SLUG_CONFLICT", "这个书籍地址已被使用。") from exc
    record_audit(db, actor_id=auth.user.id, action="book.create", object_type="book",
                 object_id=book.id, changes={"name": book.name, "tags": book.tags})
    db.commit()
    return _book_out(book, 0, 0)


@router.patch("/books/{book_id}")
def update_book(
    book_id: str,
    payload: BookUpdateRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> BookOut:
    fields = payload.model_dump(exclude={"expected_version"}, exclude_none=True, exclude_unset=True)
    if not fields:
        raise ApiError(422, "EMPTY_PATCH", "请至少填写一项修改。")
    try:
        book = db.scalar(
            update(Course).where(
                Course.id == book_id, Course.deleted_at.is_(None), Course.version == payload.expected_version,
            ).values(**fields, version=Course.version + 1, updated_at=utcnow()).returning(Course)
        )
    except IntegrityError as exc:
        db.rollback()
        raise ApiError(409, "SLUG_CONFLICT", "这个书籍地址已被使用。") from exc
    if book is None:
        current = db.scalar(select(Course.version).where(Course.id == book_id, Course.deleted_at.is_(None)))
        if current is None:
            raise ApiError(404, "NOT_FOUND", "书籍不存在或已删除。")
        raise ApiError(409, "VERSION_CONFLICT", "书籍已被其他管理员修改，请刷新后重试。",
                       {"current_version": current})
    counts = db.execute(select(*_book_counts()).select_from(Course).where(Course.id == book_id)).one()
    record_audit(db, actor_id=auth.user.id, action="book.update", object_type="book",
                 object_id=book.id, changes=fields)
    db.commit()
    return _book_out(book, *counts)


@router.delete("/books/{book_id}")
def delete_book(
    book_id: str,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> StatusOkResponse:
    book = db.scalar(select(Course).where(Course.id == book_id, Course.deleted_at.is_(None)).with_for_update())
    if book is None:
        raise ApiError(404, "NOT_FOUND", "书籍不存在或已删除。")
    if db.scalar(select(Chapter.id).where(Chapter.course_id == book_id, Chapter.deleted_at.is_(None)).limit(1)):
        raise ApiError(409, "BOOK_NOT_EMPTY", "书中还有章节，请先移动或删除章节。")
    if db.scalar(select(Hardware.id).where(Hardware.book_id == book_id, Hardware.deleted_at.is_(None)).limit(1)):
        raise ApiError(409, "BOOK_NOT_EMPTY", "书中还有硬件，请先删除硬件条目。")
    # Deleted chapters can still be referenced by document history. Keep their original parent row.
    book.deleted_at = utcnow()
    book.visible = False
    book.version += 1
    record_audit(db, actor_id=auth.user.id, action="book.delete", object_type="book", object_id=book.id)
    db.commit()
    return StatusOkResponse()


# --- Chapter Endpoints ---


def _chapter_to_out(ch: Chapter) -> ChapterOut:
    return ChapterOut(
        id=ch.id,
        course_id=ch.course_id,
        parent_id=ch.parent_id,
        title=ch.title,
        sort_order=ch.sort_order,
        visible=ch.visible,
        version=ch.version,
        created_at=ch.created_at,
        updated_at=ch.updated_at,
    )


@router.get("/chapters", response_model=ChapterListResponse)
def list_admin_chapters(
    course_id: str | None = None,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ChapterListResponse:
    stmt = select(Chapter).where(Chapter.deleted_at.is_(None))
    if course_id is not None:
        stmt = stmt.where(Chapter.course_id == course_id)
    chapters = db.execute(stmt.order_by(Chapter.sort_order.asc(), Chapter.id.asc())).scalars().all()
    return ChapterListResponse(items=[_chapter_to_out(c) for c in chapters])


@router.post("/chapters", response_model=ChapterOut, status_code=status.HTTP_201_CREATED)
def create_chapter(
    payload: ChapterCreateRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> ChapterOut:
    books = select(Course).where(Course.deleted_at.is_(None), Course.template == "standard")
    if payload.course_id is not None:
        books = books.where(Course.id == payload.course_id)
    elif payload.parent_id is not None:
        books = books.where(Course.id == select(Chapter.course_id).where(
            Chapter.id == payload.parent_id, Chapter.deleted_at.is_(None),
        ).scalar_subquery())
    course = db.scalar(books.order_by(Course.sort_order, Course.created_at, Course.id).limit(1).with_for_update())
    if course is None:
        raise ApiError(422, "INVALID_COURSE", "请先选择一本使用章节模板的书籍。")

    all_chapters = db.execute(
        select(Chapter).where(Chapter.course_id == course.id, Chapter.deleted_at.is_(None))
    ).scalars().all()
    chapter_map = {c.id: c for c in all_chapters}

    if payload.parent_id is not None:
        parent = chapter_map.get(payload.parent_id)
        if parent is None:
            raise ApiError(422, "INVALID_PARENT", "Parent chapter does not exist in this course")
        parent_depth = chapter_depth(parent.id, chapter_map)
        if parent_depth + 1 > MAX_CHAPTER_DEPTH:
            raise ApiError(
                422,
                "CHAPTER_DEPTH_EXCEEDED",
                f"Chapter hierarchy cannot exceed {MAX_CHAPTER_DEPTH} levels",
            )

    now = utcnow()
    chapter = Chapter(
        course_id=course.id,
        parent_id=payload.parent_id,
        title=payload.title,
        sort_order=payload.sort_order,
        visible=payload.visible,
        version=1,
        created_at=now,
        updated_at=now,
    )
    db.add(chapter)
    db.flush()
    record_audit(
        db,
        actor_id=auth.user.id,
        action="chapter.create",
        object_type="chapter",
        object_id=chapter.id,
        changes={"title": chapter.title, "parent_id": chapter.parent_id},
    )
    db.commit()
    return _chapter_to_out(chapter)


@router.patch("/chapters/{chapter_id}", response_model=ChapterOut)
def update_chapter(
    chapter_id: str,
    payload: ChapterUpdateRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> ChapterOut:
    origin = db.scalar(select(Chapter.course_id).where(Chapter.id == chapter_id, Chapter.deleted_at.is_(None)))
    if origin is None:
        raise ApiError(404, "NOT_FOUND", "Chapter not found")
    target = payload.course_id if payload.course_id is not None else origin
    # Serialize moves touching either tree. Acquire locks in the same order for moves in opposite directions.
    locked = set(db.scalars(select(Course.id).where(
        Course.id.in_({origin, target}), Course.deleted_at.is_(None), Course.template == "standard",
    ).order_by(Course.id).with_for_update()))
    if target not in locked:
        raise ApiError(422, "INVALID_COURSE", "请选择一本使用章节模板的目标书籍。")
    all_chapters = db.scalars(select(Chapter).where(
        Chapter.course_id.in_(locked), Chapter.deleted_at.is_(None),
    ).order_by(Chapter.id).with_for_update()).all()
    chapter_map = {ch.id: ch for ch in all_chapters}
    chapter = chapter_map.get(chapter_id)
    if chapter is None or chapter.course_id != origin:
        raise ApiError(409, "VERSION_CONFLICT", "章节位置已改变，请刷新后重试。")
    provided = payload.model_fields_set
    if target != origin or ("parent_id" in provided and payload.parent_id != chapter.parent_id):
        if payload.parent_id is not None:
            parent = chapter_map.get(payload.parent_id)
            if parent is None or parent.course_id != target:
                raise ApiError(422, "INVALID_PARENT", "上级章节必须属于目标书籍。")
            if is_chapter_descendant(payload.parent_id, chapter.id, chapter_map):
                raise ApiError(422, "CHAPTER_CYCLE", "Cannot set chapter parent to itself or its descendant")
            new_parent_depth = chapter_depth(payload.parent_id, chapter_map)
            sub_height = chapter_subtree_height(chapter.id, chapter_map)
            if new_parent_depth + sub_height > MAX_CHAPTER_DEPTH:
                raise ApiError(
                    422,
                    "CHAPTER_DEPTH_EXCEEDED",
                    f"Chapter hierarchy cannot exceed {MAX_CHAPTER_DEPTH} levels",
                )
        if target != origin:
            moving = get_descendant_chapter_ids(chapter.id, chapter_map, set(chapter_map))
            for cid in moving:
                ch = chapter_map[cid]
                ch.course_id = target
                if cid != chapter.id:
                    ch.version += 1
                    ch.updated_at = utcnow()
        chapter.parent_id = payload.parent_id

    if "title" in provided and payload.title is not None:
        chapter.title = payload.title
    if "sort_order" in provided and payload.sort_order is not None:
        chapter.sort_order = payload.sort_order
    if "visible" in provided and payload.visible is not None:
        chapter.visible = payload.visible

    chapter.version += 1
    chapter.updated_at = utcnow()
    record_audit(
        db,
        actor_id=auth.user.id,
        action="chapter.update",
        object_type="chapter",
        object_id=chapter.id,
        changes={
            "title": chapter.title,
            "course_id": chapter.course_id,
            "sort_order": chapter.sort_order,
            "visible": chapter.visible,
            "parent_id": chapter.parent_id,
        },
    )
    db.commit()
    return _chapter_to_out(chapter)


@router.delete("/chapters/{chapter_id}", response_model=ChapterDeleteResponse)
def delete_chapter(
    chapter_id: str,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> ChapterDeleteResponse:
    chapter = db.execute(
        select(Chapter).where(Chapter.id == chapter_id, Chapter.deleted_at.is_(None)).with_for_update()
    ).scalar_one_or_none()
    if chapter is None:
        raise ApiError(404, "NOT_FOUND", "Chapter not found")

    child_exists = db.execute(
        select(Chapter.id).where(Chapter.parent_id == chapter.id, Chapter.deleted_at.is_(None)).limit(1)
    ).scalar_one_or_none()
    if child_exists is not None:
        raise ApiError(409, "CHAPTER_NOT_EMPTY", "Chapter still contains sub-chapters")

    draft_ref_exists = db.execute(
        select(DocumentDraft.id)
        .join(Document, Document.id == DocumentDraft.document_id)
        .where(DocumentDraft.chapter_id == chapter.id, Document.deleted_at.is_(None))
        .limit(1)
    ).scalar_one_or_none()
    if draft_ref_exists is not None:
        raise ApiError(409, "CHAPTER_NOT_EMPTY", "Chapter is still referenced by active document drafts")

    pub_ref_exists = db.execute(
        select(Document.id)
        .join(DocumentRevision, Document.published_revision_id == DocumentRevision.id)
        .where(DocumentRevision.chapter_id == chapter.id, Document.deleted_at.is_(None))
        .limit(1)
    ).scalar_one_or_none()
    if pub_ref_exists is not None:
        raise ApiError(409, "CHAPTER_NOT_EMPTY", "Chapter is still referenced by published documents")

    now = utcnow()
    chapter.deleted_at = now
    chapter.version += 1
    chapter.updated_at = now

    record_audit(
        db,
        actor_id=auth.user.id,
        action="chapter.delete",
        object_type="chapter",
        object_id=chapter.id,
    )
    db.commit()
    return ChapterDeleteResponse(id=chapter.id, deleted_at=now)
