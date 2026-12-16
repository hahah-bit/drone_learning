from __future__ import annotations

import math

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.deps import get_db
from app.models import Chapter, Document, DocumentRevision, Hardware, Resource, SiteSetting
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
    select_public_document_revisions,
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
            select_public_document_revisions(public_chapter_ids)
            .with_only_columns(
                Document.slug, Document.type, DocumentRevision.chapter_id, DocumentRevision.title,
                DocumentRevision.summary, DocumentRevision.metadata_json,
                func.length(DocumentRevision.body_md).label("chars"),
            )
            .order_by(Document.published_at.asc(), Document.id.asc())
        )
        for rev in rows:
            meta = extract_metadata(rev.metadata_json)
            docs_by_chapter.setdefault(rev.chapter_id, []).append(
                PublicNavDocument(
                    slug=rev.slug,
                    title=rev.title,
                    type=rev.type,
                    summary=rev.summary,
                    reading_minutes=max(1, math.ceil((rev.chars or 0) / 400)),
                    tags=meta["tags"],
                    cover_asset_id=meta["cover_asset_id"],
                )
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

    hardware_books = [c.id for c in visible_courses.values() if c.template == "hardware"]
    hardware_counts = dict(db.execute(
        select(Hardware.book_id, func.count()).where(
            Hardware.book_id.in_(hardware_books), Hardware.published_version.is_not(None), Hardware.deleted_at.is_(None),
        ).group_by(Hardware.book_id)
    ).all()) if hardware_books else {}
    course_items: list[PublicNavCourse] = []
    for course in sorted(visible_courses.values(), key=lambda c: (c.sort_order, c.created_at, c.id)):
        root_nodes: list[PublicNavChapter] = []
        for root_ch in children_by_parent.get((course.id, None), []):
            built = _build_node(root_ch)
            if built is not None:
                root_nodes.append(built)
        hardware_count = hardware_counts.get(course.id, 0)
        if not root_nodes and not hardware_count:
            continue
        course_items.append(
            PublicNavCourse(
                id=course.id,
                name=course.name,
                slug=course.slug,
                description=course.description,
                tags=course.tags,
                sort_order=course.sort_order,
                template=course.template,
                hardware_count=hardware_count,
                chapters=root_nodes,
            )
        )

    return PublicNavigationResponse(courses=course_items)


@router.get("/documents", response_model=PublicDocumentListResponse)
def list_public_documents(
    type: DocumentType | None = None,
    chapter_id: str | None = None,
    course_id: str | None = None,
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
    if course_id is not None:
        allowed_chapters = {cid for cid in allowed_chapters if chapter_map[cid].course_id == course_id}
    if chapter_id is not None:
        allowed_chapters = get_descendant_chapter_ids(chapter_id, chapter_map, allowed_chapters)
    if not allowed_chapters:
        return PublicDocumentListResponse(items=[], page=page, page_size=page_size, total=0)

    stmt = select_public_document_revisions(allowed_chapters)
    if type is not None:
        stmt = stmt.where(Document.type == type)
    if issue_status is not None:
        stmt = stmt.where(DocumentRevision.metadata_json["issue_status"].as_string() == issue_status)
    if q and q.strip():
        like_pat = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                DocumentRevision.title.ilike(like_pat),
                DocumentRevision.summary.ilike(like_pat),
                DocumentRevision.body_md.ilike(like_pat),
            )
        )

    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    page_rows = db.execute(
        stmt.order_by(Document.published_at.desc(), Document.id.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    return PublicDocumentListResponse(
        items=[_doc_rev_to_list_item(doc, rev) for doc, rev in page_rows],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.get("/documents/{slug}", response_model=PublicDocumentDetail)
def get_public_document(slug: str, db: Session = Depends(get_db)) -> PublicDocumentDetail:
    public_chapter_ids, chapter_map, _ = get_public_chapter_ids(db)
    published_docs = select_public_document_revisions(public_chapter_ids)
    row = db.execute(
        published_docs.where(Document.slug == slug)
    ).one_or_none()
    if row is None:
        raise ApiError(404, "NOT_FOUND", "Document not found")

    doc, rev = row
    meta = extract_metadata(rev.metadata_json)

    # Related process / issue documents referencing this document as related_workflow_id
    related_items: list[PublicDocumentBrief] = []
    if doc.type == "workflow":
        related_rows = db.execute(
            published_docs
            .where(
                Document.type.in_(["process", "issue"]),
                DocumentRevision.metadata_json["related_workflow_id"].as_string() == doc.id,
            )
            .order_by(Document.published_at.asc(), Document.id.asc())
        ).all()
        related_items = [
            PublicDocumentBrief(slug=item.slug, type=item.type, title=item_rev.title)  # type: ignore[arg-type]
            for item, item_rev in related_rows
        ]

    related_workflow: PublicDocumentBrief | None = None
    rel_wf_id = meta.get("related_workflow_id")
    if rel_wf_id:
        wf_row = db.execute(
            published_docs.where(Document.id == rel_wf_id, Document.type == "workflow")
        ).one_or_none()
        if wf_row is not None:
            related_workflow = PublicDocumentBrief(
                slug=wf_row[0].slug,
                type=wf_row[0].type,  # type: ignore[arg-type]
                title=wf_row[1].title,
            )

    # Follow the same depth-first chapter order as the shelf, without crossing into a different book.
    book_id = chapter_map[rev.chapter_id].course_id
    book_chapters = {cid for cid in public_chapter_ids if chapter_map[cid].course_id == book_id}

    def chapter_path(cid: str) -> list[tuple[int, str]]:
        ch = chapter_map[cid]
        parent = chapter_path(ch.parent_id) if ch.parent_id else []
        return [*parent, (ch.sort_order, ch.id)]

    paths = {cid: chapter_path(cid) for cid in book_chapters}
    rows = db.execute(
        select_public_document_revisions(book_chapters)
        .with_only_columns(Document.slug, DocumentRevision.title, DocumentRevision.chapter_id)
        .where(Document.type == doc.type)
        .order_by(Document.published_at, Document.id)
    )
    siblings = [
        PublicDocumentBrief(slug=item.slug, title=item.title, type=doc.type)
        for item in sorted(rows, key=lambda item: paths[item.chapter_id])
    ]
    index = next((idx for idx, item in enumerate(siblings) if item.slug == doc.slug), None)
    prev_brief = siblings[index - 1] if index is not None and index > 0 else None
    next_brief = siblings[index + 1] if index is not None and index + 1 < len(siblings) else None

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
            select_public_document_revisions(public_chapter_ids)
            .where(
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
        return {"site_name": "学习书架", "site_description": "按主题浏览书籍、教程与实践记录。"}
    display = row.display_settings or {}
    # Selections can outlive a publication or a chapter's visibility.
    tutorial = display.get("featured_tutorial")
    issue = display.get("featured_issue")
    slugs = [slug for slug in (tutorial, issue) if isinstance(slug, str) and slug]
    visible = {}
    if slugs:
        chapters, _, _ = get_public_chapter_ids(db)
        visible = dict(db.execute(
            select_public_document_revisions(chapters)
            .with_only_columns(Document.slug, Document.type)
            .where(Document.slug.in_(slugs))
        ).all())
    return {
        "site_name": row.site_name,
        "site_description": row.site_description,
        "featured_tutorial": tutorial if isinstance(tutorial, str) and visible.get(tutorial) == "workflow" else None,
        "featured_issue": issue if isinstance(issue, str) and visible.get(issue) == "issue" else None,
        "show_updates": display.get("show_updates") is not False,
        "show_issues": display.get("show_issues") is not False,
    }
