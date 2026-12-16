"""SAG2 admin source ingestion and publication boundaries."""

from __future__ import annotations

import hashlib
import io
import re
from collections.abc import Iterator
from pathlib import Path
from urllib.parse import urlsplit

from pypdf import PdfReader
from sqlalchemy import delete, insert, or_, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core.db import utcnow
from app.core.errors import ApiError
from app.models import Document, DocumentRevision
from app.sag_models import SagChunk, SagSource
from app.services.audit import record_audit
from app.services.content import get_public_chapter_ids, select_public_document_revisions

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_TEXT_CHARS = 2_000_000
CHUNK_SIZE = 900
HEADING = re.compile(r"^(#{1,6})[ \t]+(.+)$", re.MULTILINE)
DOCUMENT_PATHS = {"workflow": "tutorials", "process": "process", "issue": "issues"}


def file_to_text(filename: str, data: bytes) -> str:
    if len(data) > MAX_FILE_BYTES:
        raise ApiError(413, "FILE_TOO_LARGE", "文件不能超过 10 MiB")
    extension = Path(filename).suffix.lower()
    if extension in {".md", ".markdown", ".txt"}:
        try:
            return data.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise ApiError(422, "INVALID_ENCODING", "请将文件另存为 UTF-8 编码后重试") from exc
    if extension != ".pdf":
        raise ApiError(415, "UNSUPPORTED_FILE", "请选择 Markdown、纯文本或 PDF 文件")

    try:
        pdf = PdfReader(io.BytesIO(data))
        if pdf.is_encrypted:
            raise ApiError(422, "ENCRYPTED_PDF", "请先解除 PDF 文件的密码保护")
        if len(pdf.pages) > 500:
            raise ApiError(413, "TOO_MANY_PAGES", "请将 PDF 分拆为每份 500 页以内")
        pages = []
        length = 0
        for number, page in enumerate(pdf.pages, start=1):
            body = (page.extract_text() or "").strip()
            length += len(body)
            if length > MAX_TEXT_CHARS:
                raise ApiError(413, "TEXT_TOO_LONG", "PDF 文本超过 200 万字符")
            if body:
                pages.append(f"# 第 {number} 页\n{body}")
    except ApiError:
        raise
    except Exception as exc:
        raise ApiError(422, "INVALID_PDF", "无法解析该 PDF，请检查文件或上传文本版") from exc
    if not pages:
        raise ApiError(422, "EMPTY_PDF", "PDF 没有可提取的文字，请上传 OCR 后的文字版")
    return "\n\n".join(pages)


def _split_section(section: str | None, body: str) -> Iterator[tuple[str | None, str]]:
    position = 0
    while position < len(body):
        end = position + CHUNK_SIZE
        if end < len(body):
            # Keep short paragraphs and individual steps together when possible.
            last_break = max(body.rfind(s, position + CHUNK_SIZE // 2, end) for s in ("\n", "。", ". ", "！"))
            if last_break > position:
                end = last_break + 1
        excerpt = body[position:end].strip()
        if excerpt:
            yield section, excerpt
        if end >= len(body):
            break
        position = end - 64


def _chunks(content: str) -> Iterator[tuple[str | None, str]]:
    if content.count("\n#") > 2000:
        yield from _split_section(None, content)
        return
    heading_path: dict[int, str] = {}
    offset = 0
    section = None
    for match in HEADING.finditer(content):
        yield from _split_section(section, content[offset:match.start()])
        level = len(match[1])
        heading_path = {depth: title for depth, title in heading_path.items() if depth < level}
        heading_path[level] = match[2].strip()
        section = " / ".join(heading_path.values())[-300:]
        offset = match.end()
    yield from _split_section(section, content[offset:])


def _index_content(db: Session, source: SagSource, content: str) -> None:
    fragments = []
    for index, (section, body) in enumerate(_chunks(content)):
        fragments.append({"source_id": source.id, "ordinal": index, "section": section, "body": body})
    if not fragments:
        fragments = [
            {"source_id": source.id, "ordinal": i, "section": None, "body": body}
            for i, (_, body) in enumerate(_split_section(None, content))
        ]
    db.execute(delete(SagChunk).where(SagChunk.source_id == source.id))
    db.execute(insert(SagChunk), fragments)
    source.chunk_count = len(fragments)
    source.updated_at = utcnow()
    db.flush()


def _validate_url(url: str | None) -> str | None:
    if not url or not url.strip():
        return None
    url = url.strip()
    try:
        parsed = urlsplit(url)
        if (parsed.scheme in {"https", "http"} and parsed.hostname and parsed.username is None
                and len(url) <= 2048 and not re.search(r"[\s\\\x00]", url)):
            return url
    except ValueError:
        pass
    raise ApiError(422, "INVALID_SOURCE_URL", "来源需要填写有效的 HTTP 或 HTTPS 网址")


def _insert_source(db: Session):
    if db.get_bind().dialect.name == "sqlite":
        return sqlite_insert(SagSource)
    return postgres_insert(SagSource)


def add_text_source(
    db: Session, *, title: str, content: str, url: str | None = None,
    actor_id: str | None = None, kind: str = "text",
) -> SagSource:
    title = title.strip()
    if not title or len(title) > 200 or "\x00" in title:
        raise ApiError(422, "INVALID_TITLE", "资料标题需为 1 至 200 个字符")
    content = content.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not content or "\x00" in content:
        raise ApiError(422, "EMPTY_CONTENT", "请上传包含有效文字的资料")
    if len(content) > MAX_TEXT_CHARS:
        raise ApiError(413, "TEXT_TOO_LONG", "资料正文超过 200 万字符")
    fingerprint = hashlib.sha256(content.encode()).hexdigest()
    stmt = (
        _insert_source(db)
        .values(kind=kind, title=title, url=_validate_url(url), fingerprint=fingerprint)
        .on_conflict_do_nothing(index_elements=["fingerprint"])
        .returning(SagSource)
    )
    source = db.scalar(stmt)
    if source is None:
        return db.scalars(select(SagSource).where(SagSource.fingerprint == fingerprint)).one()
    _index_content(db, source, content)
    record_audit(db, actor_id=actor_id, action="sag2.import", object_type="sag_source", object_id=source.id)
    return source


def upsert_web_source(db: Session, *, title: str, url: str, content: str, actor_id: str) -> SagSource:
    # The canonical URL is stable across edits. Never reactivate a source just because it was refreshed.
    fingerprint = hashlib.sha256(("web:" + url).encode()).hexdigest()
    revision = hashlib.sha256(content.encode()).hexdigest()[:36]
    db.execute(
        _insert_source(db)
        .values(kind="web", title=title, url=url, fingerprint=fingerprint)
        .on_conflict_do_nothing(index_elements=["fingerprint"])
    )
    source = db.scalars(select(SagSource).where(SagSource.fingerprint == fingerprint).with_for_update()).one()
    if source.revision_id != revision:
        source.title = title
        source.revision_id = revision
        _index_content(db, source, content)
        record_audit(db, actor_id=actor_id, action="sag2.web", object_type="sag_source", object_id=source.id)
    return source


def _index_document(db: Session, source: SagSource, doc: Document, revision: DocumentRevision) -> None:
    if source.revision_id == revision.id:
        return
    source.revision_id = revision.id
    source.title = revision.title
    source.url = f"/{DOCUMENT_PATHS[doc.type]}/{doc.slug}"
    source.document_type = doc.type
    # Published titles and summaries are also evidence when a page only contains media.
    body = "\n\n".join(part for part in (revision.summary, revision.body_md) if part.strip())
    _index_content(db, source, body or revision.title)


def sync_published_source(db: Session, doc: Document, revision: DocumentRevision) -> None:
    """Keep previously opted-in documents in sync inside the publishing transaction."""
    db.flush()
    selected = db.scalar(select(SagSource).where(SagSource.document_id == doc.id).with_for_update())
    if selected:
        _index_document(db, selected, doc, revision)


def add_document_source(db: Session, document_id: str, actor_id: str) -> SagSource:
    chapters, _, _ = get_public_chapter_ids(db)
    published = select_public_document_revisions(chapters).where(Document.id == document_id)
    row = db.execute(published.with_for_update(of=Document)).one_or_none()
    if row is None:
        raise ApiError(422, "DOCUMENT_NOT_PUBLIC", "仅可选择已发布且当前在展示端可见的内容")
    doc, revision = row
    # SQLite ignores FOR UPDATE. The upsert serializes two admins selecting the same document.
    source = db.scalars(
        _insert_source(db)
        .values(kind="document", document_id=doc.id, title=revision.title)
        .on_conflict_do_update(index_elements=["document_id"], set_={"enabled": True})
        .returning(SagSource)
        .execution_options(populate_existing=True)
    ).one()
    if db.scalar(select(Document.published_revision_id).where(Document.id == document_id)) != revision.id:
        raise ApiError(409, "SOURCES_CHANGED", "文档已重新发布，请刷新后再试")
    _index_document(db, source, doc, revision)
    record_audit(db, actor_id=actor_id, action="sag2.include", object_type="sag_source", object_id=source.id)
    return source


def available_source_filter(db: Session):
    """Enforce visibility and revision equality at retrieval time, including hidden ancestors."""
    chapters, _, _ = get_public_chapter_ids(db)
    published = select_public_document_revisions(chapters).with_only_columns(DocumentRevision.id)
    return or_(SagSource.document_id.is_(None), SagSource.revision_id.in_(published))
