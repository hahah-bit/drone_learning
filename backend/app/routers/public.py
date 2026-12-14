from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.deps import get_db
from app.models import Chapter, Document, DocumentRevision, Resource, SiteSetting
from app.schemas import (
    DocumentType,
    IssueStatus,
    PublicDocumentBrief,
    PublicDocumentDetail,
    PublicDocumentListItem,
    PublicDocumentListResponse,
    PublicNavChapter,
    PublicNavCourse,
    PublicNavDocument,
    PublicNavigationResponse,
    PublicResourceItem,
    PublicResourceListResponse,
    PublicSearchResponse,
)
from app.services.content import (
    extract_metadata,
    get_descendant_chapter_ids,
    get_public_chapter_ids,
    is_document_publicly_readable,
)

router = APIRouter(prefix="/api/v1/public", tags=["public"])


def _doc_rev_to_list_item(doc: Document, rev: DocumentRevision) -> PublicDocumentListItem:
    meta = extract_metadata(rev.metadata_json)
    return PublicDocumentListItem(
        slug=doc.slug,
        type=doc.type,  # type: ignore[arg-type]
        title=rev.title,
        summary=rev.summary,
        tags=meta["tags"],
        chapter_id=rev.chapter_id,
        cover_asset_id=meta["cover_asset_id"],
        issue_status=meta["issue_status"],
        environment=meta["environment"],
        published_at=doc.published_at,
        updated_at=rev.created_at,
    )


def _resource_to_public(res: Resource) -> PublicResourceItem:
    return PublicResourceItem(
        id=res.id,
        type=res.type,
        title=res.admin_title if res.admin_title is not None else res.title,
        description=res.admin_description if res.admin_description is not None else res.description,
        canonical_url=res.canonical_url,
        authors=list(res.authors or []),
        tags=list(res.admin_tags if res.admin_tags is not None else (res.tags or [])),
        published_year=res.published_year,
        venue=res.venue,
        channel=res.channel,
        stars=res.stars,
        score=res.score,
        language=res.language,
        first_collected_at=res.first_collected_at,
        last_collected_at=res.last_collected_at,
    )


@router.get("/navigation", response_model=PublicNavigationResponse)
def get_navigation(db: Session = Depends(get_db)) -> PublicNavigationResponse:
    public_chapter_ids, chapter_map, visible_courses = get_public_chapter_ids(db)

    docs_by_chapter: dict[str, list[PublicNavDocument]] = {}
    if public_chapter_ids:
        rows = db.execute(
            select(Document, DocumentRevision)
            .join(DocumentRevision, Document.published_revision_id == DocumentRevision.id)
            .where(
                Document.deleted_at.is_(None),
                Document.status == "published",
                DocumentRevision.chapter_id.in_(public_chapter_ids),
            )
            .order_by(Document.published_at.asc(), Document.id.asc())
        ).all()
        for doc, rev in rows:
            if rev.chapter_id is not None:
                docs_by_chapter.setdefault(rev.chapter_id, []).append(
                    PublicNavDocument(slug=doc.slug, title=rev.title, type=doc.type)  # type: ignore[arg-type]
                )

    children_by_parent: dict[tuple[str, str | None], list[Chapter]] = {}
    for cid in public_chapter_ids:
        ch = chapter_map[cid]
        children_by_parent.setdefault((ch.course_id, ch.parent_id), []).append(ch)
    for ch_list in children_by_parent.values():
        ch_list.sort(key=lambda c: (c.sort_order, c.id))

    def _build_node(ch: Chapter) -> PublicNavChapter | None:
        child_nodes: list[PublicNavChapter] = []
        for child in children_by_parent.get((ch.course_id, ch.id), []):
            built = _build_node(child)
            if built is not None:
                child_nodes.append(built)
        docs = docs_by_chapter.get(ch.id, [])
        if not docs and not child_nodes:
            return None
        return PublicNavChapter(
            id=ch.id,
            title=ch.title,
            parent_id=ch.parent_id,
            sort_order=ch.sort_order,
            documents=docs,
            children=child_nodes,
        )

    course_items: list[PublicNavCourse] = []
    for course in sorted(visible_courses.values(), key=lambda c: (c.created_at, c.id)):
        root_nodes: list[PublicNavChapter] = []
        for root_ch in children_by_parent.get((course.id, None), []):
            built = _build_node(root_ch)
            if built is not None:
                root_nodes.append(built)
        course_items.append(
            PublicNavCourse(
                id=course.id,
                name=course.name,
                slug=course.slug,
                description=course.description,
                chapters=root_nodes,
            )
        )

    return PublicNavigationResponse(courses=course_items)


@router.get("/documents", response_model=PublicDocumentListResponse)
def list_public_documents(
    type: DocumentType | None = None,
    chapter_id: str | None = None,
    issue_status: IssueStatus | None = None,
    q: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
) -> PublicDocumentListResponse:
    public_chapter_ids, chapter_map, _ = get_public_chapter_ids(db)
    if not public_chapter_ids:
        return PublicDocumentListResponse(items=[], page=page, page_size=page_size, total=0)

    allowed_chapters = public_chapter_ids
    if chapter_id is not None:
        allowed_chapters = get_descendant_chapter_ids(chapter_id, chapter_map, public_chapter_ids)
        if not allowed_chapters:
            return PublicDocumentListResponse(items=[], page=page, page_size=page_size, total=0)

    stmt = (
        select(Document, DocumentRevision)
        .join(DocumentRevision, Document.published_revision_id == DocumentRevision.id)
        .where(
            Document.deleted_at.is_(None),
            Document.status == "published",
            DocumentRevision.chapter_id.in_(allowed_chapters),
        )
    )
    if type is not None:
        stmt = stmt.where(Document.type == type)
    if q and q.strip():
        like_pat = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                DocumentRevision.title.ilike(like_pat),
                DocumentRevision.summary.ilike(like_pat),
                DocumentRevision.body_md.ilike(like_pat),
            )
        )

    stmt = stmt.order_by(Document.published_at.desc(), Document.id.asc())
    all_rows = db.execute(stmt).all()

    if issue_status is not None:
        all_rows = [
            (d, r) for (d, r) in all_rows if extract_metadata(r.metadata_json).get("issue_status") == issue_status
        ]

    total = len(all_rows)
    start = (page - 1) * page_size
    page_rows = all_rows[start : start + page_size]

    return PublicDocumentListResponse(
        items=[_doc_rev_to_list_item(doc, rev) for doc, rev in page_rows],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.get("/documents/{slug}", response_model=PublicDocumentDetail)
def get_public_document(slug: str, db: Session = Depends(get_db)) -> PublicDocumentDetail:
    public_chapter_ids, _, _ = get_public_chapter_ids(db)
    row = db.execute(
        select(Document, DocumentRevision)
        .join(DocumentRevision, Document.published_revision_id == DocumentRevision.id)
        .where(Document.slug == slug)
    ).one_or_none()
    if row is None:
        raise ApiError(404, "NOT_FOUND", "Document not found")

    doc, rev = row
    if not is_document_publicly_readable(db, doc, rev, public_chapter_ids):
        raise ApiError(404, "NOT_FOUND", "Document not found")

    meta = extract_metadata(rev.metadata_json)

    # Related process / issue documents referencing this document as related_workflow_id
    related_items: list[PublicDocumentBrief] = []
    if public_chapter_ids:
        cand_rows = db.execute(
            select(Document, DocumentRevision)
            .join(DocumentRevision, Document.published_revision_id == DocumentRevision.id)
            .where(
                Document.deleted_at.is_(None),
                Document.status == "published",
                Document.type.in_(["process", "issue"]),
                DocumentRevision.chapter_id.in_(public_chapter_ids),
            )
            .order_by(Document.published_at.asc(), Document.id.asc())
        ).all()
        for c_doc, c_rev in cand_rows:
            if c_doc.id == doc.id:
                continue
            c_meta = extract_metadata(c_rev.metadata_json)
            if c_meta.get("related_workflow_id") == doc.id:
                related_items.append(
                    PublicDocumentBrief(slug=c_doc.slug, type=c_doc.type, title=c_rev.title)  # type: ignore[arg-type]
                )

    related_workflow: PublicDocumentBrief | None = None
    rel_wf_id = meta.get("related_workflow_id")
    if rel_wf_id:
        wf_row = db.execute(
            select(Document, DocumentRevision)
            .join(DocumentRevision, Document.published_revision_id == DocumentRevision.id)
            .where(Document.id == rel_wf_id)
        ).one_or_none()
        if wf_row is not None and is_document_publicly_readable(db, wf_row[0], wf_row[1], public_chapter_ids):
            related_workflow = PublicDocumentBrief(
                slug=wf_row[0].slug,
                type=wf_row[0].type,  # type: ignore[arg-type]
                title=wf_row[1].title,
            )

    # Prev / next within the same chapter and same document type
    prev_brief: PublicDocumentBrief | None = None
    next_brief: PublicDocumentBrief | None = None
    if rev.chapter_id is not None:
        sibling_rows = db.execute(
            select(Document, DocumentRevision)
            .join(DocumentRevision, Document.published_revision_id == DocumentRevision.id)
            .where(
                Document.deleted_at.is_(None),
                Document.status == "published",
                Document.type == doc.type,
                DocumentRevision.chapter_id == rev.chapter_id,
            )
            .order_by(Document.published_at.asc(), Document.id.asc())
        ).all()
        for idx, (s_doc, _s_rev) in enumerate(sibling_rows):
            if s_doc.id == doc.id:
                if idx > 0:
                    p_doc, p_rev = sibling_rows[idx - 1]
                    prev_brief = PublicDocumentBrief(
                        slug=p_doc.slug, type=p_doc.type, title=p_rev.title  # type: ignore[arg-type]
                    )
                if idx + 1 < len(sibling_rows):
                    n_doc, n_rev = sibling_rows[idx + 1]
                    next_brief = PublicDocumentBrief(
                        slug=n_doc.slug, type=n_doc.type, title=n_rev.title  # type: ignore[arg-type]
                    )
                break

    return PublicDocumentDetail(
        slug=doc.slug,
        type=doc.type,  # type: ignore[arg-type]
        title=rev.title,
        summary=rev.summary,
        body_md=rev.body_md,
        tags=meta["tags"],
        chapter_id=rev.chapter_id,
        cover_asset_id=meta["cover_asset_id"],
        related_workflow_id=rel_wf_id,
        related_workflow=related_workflow,
        issue_status=meta["issue_status"],
        environment=meta["environment"],
        published_at=doc.published_at,
        updated_at=rev.created_at,
        related=related_items,
        prev=prev_brief,
        next=next_brief,
    )


@router.get("/search", response_model=PublicSearchResponse)
def public_search(
    q: str = Query("", max_length=200),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
) -> PublicSearchResponse:
    keyword = q.strip()
    if not keyword:
        return PublicSearchResponse(documents=[], resources=[])

    public_chapter_ids, _, _ = get_public_chapter_ids(db)
    like_pat = f"%{keyword}%"

    doc_items: list[PublicDocumentListItem] = []
    if public_chapter_ids:
        doc_rows = db.execute(
            select(Document, DocumentRevision)
            .join(DocumentRevision, Document.published_revision_id == DocumentRevision.id)
            .where(
                Document.deleted_at.is_(None),
                Document.status == "published",
                DocumentRevision.chapter_id.in_(public_chapter_ids),
                or_(
                    DocumentRevision.title.ilike(like_pat),
                    DocumentRevision.summary.ilike(like_pat),
                    DocumentRevision.body_md.ilike(like_pat),
                ),
            )
            .order_by(Document.published_at.desc(), Document.id.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
        doc_items = [_doc_rev_to_list_item(doc, rev) for doc, rev in doc_rows]

    res_rows = db.execute(
        select(Resource)
        .where(
            Resource.admin_hidden.is_(False),
            or_(
                Resource.title.ilike(like_pat),
                Resource.description.ilike(like_pat),
                Resource.admin_title.ilike(like_pat),
                Resource.admin_description.ilike(like_pat),
            ),
        )
        .order_by(Resource.first_collected_at.desc(), Resource.id.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).scalars().all()
    res_items = [_resource_to_public(r) for r in res_rows]

    return PublicSearchResponse(documents=doc_items, resources=res_items)


@router.get("/resources", response_model=PublicResourceListResponse)
def list_public_resources(
    type: str | None = None,
    q: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
) -> PublicResourceListResponse:
    stmt = select(Resource).where(Resource.admin_hidden.is_(False))
    if type:
        stmt = stmt.where(Resource.type == type)
    if q and q.strip():
        like_pat = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                Resource.title.ilike(like_pat),
                Resource.description.ilike(like_pat),
                Resource.admin_title.ilike(like_pat),
                Resource.admin_description.ilike(like_pat),
            )
        )

    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.order_by(Resource.first_collected_at.desc(), Resource.id.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).scalars().all()

    return PublicResourceListResponse(
        items=[_resource_to_public(r) for r in rows],
        page=page,
        page_size=page_size,
        total=total,
    )




@router.get("/settings")
def get_public_settings(db: Session = Depends(get_db)) -> dict:
    row = db.execute(select(SiteSetting).where(SiteSetting.id == "default")).scalar_one_or_none()
    if row is None:
        return {"site_name": "无人机从 0 到 1", "site_description": ""}
    return {"site_name": row.site_name, "site_description": row.site_description}
