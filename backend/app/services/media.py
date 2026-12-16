from __future__ import annotations

import codecs
import hashlib
import io
import os
import re
import shutil
import stat
import struct
import tempfile
import uuid
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any, BinaryIO
from urllib.parse import quote, unquote

from fastapi import UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import ApiError
from app.models import (
    Asset,
    AssetReference,
    Course,
    Document,
    DocumentRevision,
    Flow,
    FlowAssetReference,
    Hardware,
)
from app.services.glb import validate_glb
from app.services.audit import record_audit
from app.services.content import (
    ASSET_URI_RE,
    create_document_draft,
    extract_metadata,
    get_public_chapter_ids,
    normalize_metadata,
    select_public_document_revisions,
)

STREAM_CHUNK_SIZE = 64 * 1024

MAX_IMAGE_DIMENSION = 12_000
MAX_IMAGE_PIXELS = MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION

MAX_MARKDOWN_BYTES = 2 * 1024 * 1024
MARKDOWN_EXTENSIONS = {".md", ".markdown"}
MAX_ZIP_COMPRESSED_BYTES = 50 * 1024 * 1024
MAX_ZIP_UNCOMPRESSED_BYTES = 200 * 1024 * 1024
MAX_ZIP_FILES = 300

# extension -> (canonical_mime, category, canonical_ext)
ALLOWED_EXT_SPEC: dict[str, tuple[str, str, str]] = {
    ".jpg": ("image/jpeg", "image", ".jpg"),
    ".jpeg": ("image/jpeg", "image", ".jpg"),
    ".png": ("image/png", "image", ".png"),
    ".webp": ("image/webp", "image", ".webp"),
    ".mp4": ("video/mp4", "video", ".mp4"),
    ".webm": ("video/webm", "video", ".webm"),
    ".pdf": ("application/pdf", "attachment", ".pdf"),
    ".txt": ("text/plain", "attachment", ".txt"),
}

INLINE_MIME_TYPES: set[str] = {
    "image/jpeg",
    "image/png",
    "image/webp",
}

_DANGEROUS_TEXT_PREFIXES = (
    "<!doctype html",
    "<html",
    "<head",
    "<body",
    "<script",
    "<svg",
    "<?xml",
    "<?php",
    "<iframe",
    "#!/",
)

_BINARY_MAGIC_PREFIXES = (
    b"\x7fELF",
    b"\x89PNG\r\n\x1a\n",
    b"\xff\xd8\xff",
    b"GIF87a",
    b"GIF89a",
    b"RIFF",
    b"%PDF-",
    b"PK\x03\x04",
    b"\x1a\x45\xdf\xa3",
    b"\xca\xfe\xba\xbe",
    b"\xcf\xfa\xed\xfe",
    b"\xce\xfa\xed\xfe",
)

_WINDOWS_DRIVE_RE = re.compile(r"^[a-zA-Z]:")
_EXTERNAL_SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")
_H1_RE = re.compile(r"^\s*#\s+(.+?)\s*#*\s*$")
_FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")


def _repo_root() -> Path:
    # backend/app/services/media.py -> repo root is 3 levels up
    return Path(__file__).resolve().parents[3]


def get_media_root(settings: Settings) -> Path:
    raw = Path(settings.media_root)
    if raw.is_absolute():
        return raw.resolve()
    return (_repo_root() / raw).resolve()


def resolve_storage_path(settings: Settings, storage_key: str) -> Path:
    root = get_media_root(settings)
    if not storage_key or storage_key.startswith("/") or "\\" in storage_key:
        raise ApiError(404, "NOT_FOUND", "Asset file not found")
    target = (root / storage_key).resolve()
    try:
        target.relative_to(root)
    except ValueError as exc:
        raise ApiError(404, "NOT_FOUND", "Asset file not found") from exc
    return target


def sanitize_original_name(filename: str | None, fallback_ext: str = "") -> str:
    raw = (filename or "").replace("\\", "/")
    base = raw.rsplit("/", 1)[-1]
    base = re.sub(r"[\x00-\x1f\x7f]+", "", base).strip()
    if not base or base in {".", ".."}:
        base = f"unnamed{fallback_ext}"
    if len(base) > 255:
        stem, dot, ext = base.rpartition(".")
        if dot and len(ext) <= 16:
            base = f"{stem[: 254 - len(ext)]}.{ext}"
        else:
            base = base[:255]
    return base


def build_content_disposition(mime_type: str, original_name: str) -> str:
    disposition = "inline" if mime_type in INLINE_MIME_TYPES else "attachment"
    safe = sanitize_original_name(original_name)
    ascii_fallback = re.sub(r'[^A-Za-z0-9._ -]+', "_", safe).strip(" .") or "download"
    encoded = quote(safe, safe="")
    return f'{disposition}; filename="{ascii_fallback}"; filename*=UTF-8\'\'{encoded}'


def generate_storage_key(canonical_ext: str) -> str:
    token = uuid.uuid4().hex
    return f"objects/{token[:2]}/{token}{canonical_ext}"


def get_limit_for_category(settings: Settings, category: str) -> int:
    if category == "image":
        return settings.max_image_bytes
    if category == "video":
        return settings.max_video_bytes
    if category == "attachment":
        return settings.max_attachment_bytes
    raise ApiError(422, "UNSUPPORTED_FILE_TYPE", "Unsupported file category")


def validate_extension(filename: str | None, *, allow_model: bool = False) -> tuple[str, str, str, str]:
    safe_name = sanitize_original_name(filename)
    ext = Path(safe_name).suffix.lower()
    if allow_model and ext == ".glb":
        return safe_name, "model/gltf-binary", "attachment", ext
    spec = ALLOWED_EXT_SPEC.get(ext)
    if spec is None:
        raise ApiError(
            status_code=422,
            code="UNSUPPORTED_FILE_TYPE",
            message=f"File extension '{ext or '(none)'}' is not allowed",
            details={"filename": safe_name, "extension": ext},
        )
    mime_type, category, canonical_ext = spec
    return safe_name, mime_type, category, canonical_ext


# --- Stdlib image & media format validators ---


def parse_png_dimensions(fp: BinaryIO) -> tuple[int, int] | None:
    fp.seek(0)
    header = fp.read(24)
    if len(header) < 24:
        return None
    if header[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    chunk_len = struct.unpack_from(">I", header, 8)[0]
    if chunk_len < 13 or header[12:16] != b"IHDR":
        return None
    width, height = struct.unpack_from(">II", header, 16)
    return int(width), int(height)


def parse_jpeg_dimensions(fp: BinaryIO) -> tuple[int, int] | None:
    fp.seek(0)
    sig = fp.read(2)
    if sig != b"\xff\xd8":
        return None
    sof_markers = {
        0xC0,
        0xC1,
        0xC2,
        0xC3,
        0xC5,
        0xC6,
        0xC7,
        0xC9,
        0xCA,
        0xCB,
        0xCD,
        0xCE,
        0xCF,
    }
    standalone_markers = {0x01, 0xD0, 0xD1, 0xD2, 0xD3, 0xD4, 0xD5, 0xD6, 0xD7, 0xD8}

    while True:
        b = fp.read(1)
        if not b:
            return None
        if b != b"\xff":
            return None
        # Skip fill 0xFF bytes
        while b == b"\xff":
            b = fp.read(1)
            if not b:
                return None
        marker = b[0]
        if marker in {0xD9, 0xDA}:
            return None
        if marker in standalone_markers:
            continue
        len_bytes = fp.read(2)
        if len(len_bytes) < 2:
            return None
        seg_len = struct.unpack(">H", len_bytes)[0]
        if seg_len < 2:
            return None
        if marker in sof_markers:
            if seg_len < 7:
                return None
            sof_data = fp.read(5)
            if len(sof_data) < 5:
                return None
            height, width = struct.unpack_from(">HH", sof_data, 1)
            return int(width), int(height)
        fp.seek(seg_len - 2, os.SEEK_CUR)


def parse_webp_dimensions(fp: BinaryIO) -> tuple[int, int] | None:
    fp.seek(0)
    header = fp.read(30)
    if len(header) < 25:
        return None
    if header[:4] != b"RIFF" or header[8:12] != b"WEBP":
        return None
    fourcc = header[12:16]
    if fourcc == b"VP8 ":
        if len(header) < 30:
            return None
        if (header[20] & 1) != 0:
            return None
        if header[23:26] != b"\x9d\x01\x2a":
            return None
        width = struct.unpack_from("<H", header, 26)[0] & 0x3FFF
        height = struct.unpack_from("<H", header, 28)[0] & 0x3FFF
        return int(width), int(height)
    if fourcc == b"VP8L":
        if header[20] != 0x2F:
            return None
        bits = struct.unpack_from("<I", header, 21)[0]
        width = (bits & 0x3FFF) + 1
        height = ((bits >> 14) & 0x3FFF) + 1
        return int(width), int(height)
    if fourcc == b"VP8X":
        if len(header) < 30:
            return None
        chunk_size = struct.unpack_from("<I", header, 16)[0]
        if chunk_size < 10:
            return None
        width = 1 + int.from_bytes(header[24:27], "little")
        height = 1 + int.from_bytes(header[27:30], "little")
        return int(width), int(height)
    return None


def _validate_image_dimensions(width: int, height: int) -> None:
    if width <= 0 or height <= 0:
        raise ApiError(
            422,
            "INVALID_IMAGE",
            "Image dimensions are invalid",
        )
    if width > MAX_IMAGE_DIMENSION or height > MAX_IMAGE_DIMENSION or (width * height) > MAX_IMAGE_PIXELS:
        raise ApiError(
            422,
            "IMAGE_DIMENSIONS_EXCEEDED",
            f"Image dimensions {width}x{height} exceed the maximum allowed limit ({MAX_IMAGE_DIMENSION}x{MAX_IMAGE_DIMENSION})",
            details={"width": width, "height": height, "max_dimension": MAX_IMAGE_DIMENSION},
        )


def _validate_mp4(fp: BinaryIO) -> bool:
    fp.seek(0)
    head = fp.read(16)
    if len(head) < 12:
        return False
    box_size = struct.unpack_from(">I", head, 0)[0]
    if head[4:8] != b"ftyp":
        return False
    if box_size != 0 and box_size < 12:
        return False
    brand = head[8:12]
    return all(32 <= b <= 126 for b in brand)


def _validate_webm(fp: BinaryIO) -> bool:
    fp.seek(0)
    head = fp.read(4096)
    if len(head) < 8:
        return False
    if not head.startswith(b"\x1a\x45\xdf\xa3"):
        return False
    return b"webm" in head.lower()


def _validate_pdf(fp: BinaryIO) -> bool:
    fp.seek(0)
    head = fp.read(8)
    return head.startswith(b"%PDF-") and len(head) >= 7 and head[5:6].isdigit()


def _validate_plain_text(fp: BinaryIO) -> None:
    fp.seek(0)
    first_chunk = fp.read(4096)
    for magic in _BINARY_MAGIC_PREFIXES:
        if first_chunk.startswith(magic):
            raise ApiError(422, "FILE_TYPE_MISMATCH", "File content does not match plain text")

    fp.seek(0)
    decoder = codecs.getincrementaldecoder("utf-8")()
    prefix_buf: list[str] = []
    prefix_len = 0
    while True:
        chunk = fp.read(STREAM_CHUNK_SIZE)
        if not chunk:
            break
        if b"\x00" in chunk:
            raise ApiError(422, "FILE_TYPE_MISMATCH", "Binary content is not allowed in plain text files")
        try:
            text_part = decoder.decode(chunk, final=False)
        except UnicodeDecodeError as exc:
            raise ApiError(422, "FILE_TYPE_MISMATCH", "Text file must be valid UTF-8") from exc
        if prefix_len < 512:
            prefix_buf.append(text_part)
            prefix_len += len(text_part)
    try:
        tail = decoder.decode(b"", final=True)
        if prefix_len < 512:
            prefix_buf.append(tail)
    except UnicodeDecodeError as exc:
        raise ApiError(422, "FILE_TYPE_MISMATCH", "Text file must be valid UTF-8") from exc

    leading = "".join(prefix_buf).lstrip("\ufeff \t\r\n").lower()
    for bad in _DANGEROUS_TEXT_PREFIXES:
        if leading.startswith(bad):
            raise ApiError(
                422,
                "UNSUPPORTED_FILE_TYPE",
                "HTML, SVG, XML, or script content is not allowed",
            )


def validate_file_content(file_path: Path, expected_mime: str, size_bytes: int) -> None:
    if size_bytes <= 0:
        raise ApiError(422, "EMPTY_FILE", "Uploaded file cannot be empty")

    with file_path.open("rb") as fp:
        if expected_mime == "image/png":
            dims = parse_png_dimensions(fp)
            if dims is None:
                raise ApiError(422, "FILE_TYPE_MISMATCH", "File is not a valid PNG image")
            _validate_image_dimensions(*dims)
        elif expected_mime == "image/jpeg":
            dims = parse_jpeg_dimensions(fp)
            if dims is None:
                raise ApiError(422, "FILE_TYPE_MISMATCH", "File is not a valid JPEG image")
            _validate_image_dimensions(*dims)
        elif expected_mime == "image/webp":
            dims = parse_webp_dimensions(fp)
            if dims is None:
                raise ApiError(422, "FILE_TYPE_MISMATCH", "File is not a valid WebP image")
            _validate_image_dimensions(*dims)
        elif expected_mime == "video/mp4":
            if not _validate_mp4(fp):
                raise ApiError(422, "FILE_TYPE_MISMATCH", "File is not a valid MP4 video")
        elif expected_mime == "video/webm":
            if not _validate_webm(fp):
                raise ApiError(422, "FILE_TYPE_MISMATCH", "File is not a valid WebM video")
        elif expected_mime == "application/pdf":
            if not _validate_pdf(fp):
                raise ApiError(422, "FILE_TYPE_MISMATCH", "File is not a valid PDF document")
        elif expected_mime == "text/plain":
            _validate_plain_text(fp)
        elif expected_mime == "model/gltf-binary":
            validate_glb(fp, size_bytes, {"image/jpeg": parse_jpeg_dimensions, "image/png": parse_png_dimensions})
        else:
            raise ApiError(422, "UNSUPPORTED_FILE_TYPE", "Unsupported MIME type")


# --- Streaming & storage lifecycle ---


def stream_to_temp_file(src_stream: BinaryIO, tmp_dir: Path, max_bytes: int) -> tuple[Path, int, str]:
    tmp_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix="upload-", dir=str(tmp_dir))
    tmp_path = Path(tmp_name)
    hasher = hashlib.sha256()
    total = 0
    try:
        with os.fdopen(fd, "wb") as out:
            while True:
                chunk = src_stream.read(STREAM_CHUNK_SIZE)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise ApiError(
                        status_code=413,
                        code="PAYLOAD_TOO_LARGE",
                        message=f"File exceeds the maximum allowed size of {max_bytes} bytes",
                        details={"max_bytes": max_bytes},
                    )
                hasher.update(chunk)
                out.write(chunk)
        return tmp_path, total, hasher.hexdigest()
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def store_uploaded_asset(
    db: Session,
    *,
    settings: Settings,
    upload_file: UploadFile,
    actor_id: str,
) -> Asset:
    safe_name, mime_type, category, canonical_ext = validate_extension(upload_file.filename, allow_model=True)
    max_bytes = get_limit_for_category(settings, category)
    if mime_type == "model/gltf-binary":
        max_bytes = min(max_bytes, 20 * 1024 * 1024)

    media_root = get_media_root(settings)
    tmp_dir = media_root / ".tmp"
    storage_key = generate_storage_key(canonical_ext)
    final_path = resolve_storage_path(settings, storage_key)

    now = utcnow()
    asset = Asset(
        storage_key=storage_key,
        original_name=safe_name,
        mime_type=mime_type,
        size_bytes=0,
        sha256="0" * 64,
        status="uploading",
        uploaded_by=actor_id,
        created_at=now,
        updated_at=now,
    )
    db.add(asset)
    db.commit()

    tmp_path: Path | None = None
    try:
        tmp_path, size_bytes, sha256_hex = stream_to_temp_file(upload_file.file, tmp_dir, max_bytes)
        validate_file_content(tmp_path, mime_type, size_bytes)

        final_path.parent.mkdir(parents=True, exist_ok=True)
        os.replace(tmp_path, final_path)
        tmp_path = None

        asset.size_bytes = size_bytes
        asset.sha256 = sha256_hex
        asset.status = "ready"
        asset.updated_at = utcnow()
        record_audit(
            db,
            actor_id=actor_id,
            action="asset.upload",
            object_type="asset",
            object_id=asset.id,
            changes={"original_name": asset.original_name, "mime_type": asset.mime_type, "size_bytes": size_bytes},
        )
        db.commit()
        db.refresh(asset)
        return asset
    except Exception:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        asset.status = "failed"
        asset.updated_at = utcnow()
        db.commit()
        raise


def _store_verified_local_file(
    db: Session,
    *,
    settings: Settings,
    source_path: Path,
    original_name: str,
    mime_type: str,
    canonical_ext: str,
    size_bytes: int,
    sha256_hex: str,
    actor_id: str,
) -> tuple[Asset, Path]:
    media_root = get_media_root(settings)
    tmp_dir = media_root / ".tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    storage_key = generate_storage_key(canonical_ext)
    final_path = resolve_storage_path(settings, storage_key)

    fd, tmp_name = tempfile.mkstemp(prefix="import-", dir=str(tmp_dir))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as out, source_path.open("rb") as src:
            shutil.copyfileobj(src, out, length=STREAM_CHUNK_SIZE)
        final_path.parent.mkdir(parents=True, exist_ok=True)
        os.replace(tmp_path, final_path)
        tmp_path = None
    except Exception:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        raise

    now = utcnow()
    asset = Asset(
        storage_key=storage_key,
        original_name=sanitize_original_name(original_name, canonical_ext),
        mime_type=mime_type,
        size_bytes=size_bytes,
        sha256=sha256_hex,
        status="ready",
        uploaded_by=actor_id,
        created_at=now,
        updated_at=now,
    )
    db.add(asset)
    db.flush()
    return asset, final_path


# --- Public access check & delete protection ---


def is_asset_publicly_readable(db: Session, asset_id: str) -> Asset | None:
    asset = db.execute(select(Asset).where(Asset.id == asset_id)).scalar_one_or_none()
    if asset is None or asset.status != "ready":
        return None

    published_flow = select(FlowAssetReference.flow_id).join(Flow).where(
        FlowAssetReference.asset_id == asset.id, FlowAssetReference.published.is_(True),
        Flow.deleted_at.is_(None), Flow.published_at.is_not(None),
    )
    if db.scalar(published_flow.limit(1)):
        return asset
    published_hardware = select(Hardware.id).join(Course).where(
        Hardware.published_asset_id == asset.id, Hardware.published_version.is_not(None), Hardware.deleted_at.is_(None),
        Course.template == "hardware", Course.visible.is_(True), Course.deleted_at.is_(None),
    )
    if db.scalar(published_hardware.limit(1)):
        return asset
    if asset.mime_type == "model/gltf-binary":
        return None

    public_chapter_ids, _, _ = get_public_chapter_ids(db)
    reference_exists = (
        select_public_document_revisions(public_chapter_ids)
        .join(
            AssetReference,
            (AssetReference.document_id == Document.id)
            & (AssetReference.revision_id == DocumentRevision.id),
        )
        .where(
            AssetReference.asset_id == asset.id,
            AssetReference.scope == "revision",
        )
    ).exists()
    return asset if db.scalar(select(reference_exists)) else None


def get_asset_references_info(db: Session, asset_id: str) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = [
        {"flow_id": flow.id, "document_title": (flow.snapshot if published else flow.draft)["title"],
         "scope": "流程已发布" if published else "流程草稿"}
        for flow, published in db.execute(select(Flow, FlowAssetReference.published)
                                         .join(FlowAssetReference)
                                         .where(FlowAssetReference.asset_id == asset_id))
    ]
    for source, field, label in (
        (Hardware.draft_asset_id, Hardware.draft, "硬件草稿"),
        (Hardware.published_asset_id, Hardware.snapshot, "硬件已发布"),
    ):
        for item_id, data in db.execute(select(Hardware.id, field).where(source == asset_id)):
            result.append({"hardware_id": item_id, "document_title": data["name"], "scope": label})
    refs = db.execute(
        select(AssetReference)
        .where(AssetReference.asset_id == asset_id)
        .order_by(AssetReference.created_at.asc(), AssetReference.id.asc())
    ).scalars().all()
    if not refs:
        return result

    doc_ids = {r.document_id for r in refs}
    docs = (
        db.execute(
            select(Document)
            .options(joinedload(Document.draft))
            .where(Document.id.in_(doc_ids))
        )
        .scalars()
        .all()
    )
    doc_map = {d.id: d for d in docs}

    for ref in refs:
        doc = doc_map.get(ref.document_id)
        result.append(
            {
                "document_id": ref.document_id,
                "slug": doc.slug if doc is not None else None,
                "title": doc.draft.title if (doc is not None and doc.draft is not None) else None,
                "status": doc.status if doc is not None else None,
                "deleted": (doc.deleted_at is not None) if doc is not None else False,
                "scope": ref.scope,
                "revision_id": ref.revision_id,
            }
        )
    return result


def delete_asset_with_protection(
    db: Session,
    *,
    settings: Settings,
    asset_id: str,
    actor_id: str,
) -> Asset:
    stmt = select(Asset).where(Asset.id == asset_id)
    bind = db.get_bind()
    if bind is not None and bind.dialect.name != "sqlite":
        stmt = stmt.with_for_update()
    asset = db.execute(stmt).scalar_one_or_none()
    if asset is None or asset.status == "deleted":
        raise ApiError(404, "NOT_FOUND", "Asset not found")

    references = get_asset_references_info(db, asset.id)
    if references:
        raise ApiError(
            status_code=409,
            code="ASSET_IN_USE",
            message="Asset is referenced by drafts or revisions and cannot be deleted",
            details={
                "asset_id": asset.id,
                "references": references,
            },
        )

    asset.status = "deleting"
    asset.updated_at = utcnow()
    db.commit()

    file_path = resolve_storage_path(settings, asset.storage_key)
    try:
        file_path.unlink(missing_ok=True)
    except OSError as exc:
        raise ApiError(
            status_code=500,
            code="ASSET_DELETE_FAILED",
            message="Failed to remove asset file from storage; asset remains in deleting state",
            details={"asset_id": asset.id},
        ) from exc

    asset.status = "deleted"
    asset.updated_at = utcnow()
    record_audit(
        db,
        actor_id=actor_id,
        action="asset.delete",
        object_type="asset",
        object_id=asset.id,
        changes={"original_name": asset.original_name},
    )
    db.commit()
    db.refresh(asset)
    return asset


# --- Markdown reference scanning & import/export ---


@dataclass
class MarkdownRef:
    start: int
    end: int
    target_start: int
    target_end: int
    is_image: bool
    raw_target: str
    decoded_path: str
    anchor_or_query: str


def _compute_code_exclusion_ranges(text: str) -> list[tuple[int, int]]:
    """Return character offset ranges belonging to fenced code blocks or inline code spans."""
    ranges: list[tuple[int, int]] = []
    pos = 0
    in_fence = False
    fence_char = ""
    fence_len = 0
    fence_start = 0

    for line in text.splitlines(keepends=True):
        line_end = pos + len(line)
        m = _FENCE_RE.match(line)
        if not in_fence:
            if m:
                in_fence = True
                fence_char = m.group(1)[0]
                fence_len = len(m.group(1))
                fence_start = pos
        else:
            if m and m.group(1)[0] == fence_char and len(m.group(1)) >= fence_len and line[m.end() :].strip() == "":
                in_fence = False
                ranges.append((fence_start, line_end))
        pos = line_end

    if in_fence:
        ranges.append((fence_start, len(text)))

    # Also find inline code spans outside fenced blocks
    n = len(text)
    i = 0
    fenced_idx = 0
    inline_ranges: list[tuple[int, int]] = []
    while i < n:
        while fenced_idx < len(ranges) and i >= ranges[fenced_idx][1]:
            fenced_idx += 1
        if fenced_idx < len(ranges) and ranges[fenced_idx][0] <= i < ranges[fenced_idx][1]:
            i = ranges[fenced_idx][1]
            continue
        if text[i] == "`":
            j = i
            while j < n and text[j] == "`":
                j += 1
            tick_len = j - i
            close_marker = "`" * tick_len
            close_pos = text.find(close_marker, j)
            if close_pos != -1:
                inline_ranges.append((i, close_pos + tick_len))
                i = close_pos + tick_len
                continue
            i = j
        else:
            i += 1

    all_ranges = sorted(ranges + inline_ranges)
    return all_ranges


def _in_excluded(offset: int, ranges: list[tuple[int, int]]) -> bool:
    for start, end in ranges:
        if start <= offset < end:
            return True
        if start > offset:
            break
    return False


def _split_md_destination(dest: str) -> tuple[str, str]:
    """Split a Markdown link destination into (path_part, query_or_fragment)."""
    raw = dest.strip()
    if raw.startswith("<") and raw.endswith(">"):
        raw = raw[1:-1].strip()
    for sep in ("#", "?"):
        idx = raw.find(sep)
        if idx != -1:
            return raw[:idx], raw[idx:]
    return raw, ""


def is_relative_local_target(raw_target: str) -> bool:
    target, _ = _split_md_destination(raw_target)
    if not target:
        return False
    if target.startswith("#") or target.startswith("//"):
        return False
    if _EXTERNAL_SCHEME_RE.match(target):
        return False
    return True


def scan_markdown_references(body_md: str) -> list[MarkdownRef]:
    """Scan Markdown for ![alt](target ...) and [label](target ...) outside code blocks."""
    excluded = _compute_code_exclusion_ranges(body_md)
    refs: list[MarkdownRef] = []
    n = len(body_md)
    i = 0

    while i < n:
        if _in_excluded(i, excluded):
            i += 1
            continue

        is_image = False
        start = i
        if body_md[i] == "!" and i + 1 < n and body_md[i + 1] == "[":
            is_image = True
            bracket_open = i + 1
        elif body_md[i] == "[":
            bracket_open = i
        else:
            i += 1
            continue

        # Find matching ']'
        depth = 1
        j = bracket_open + 1
        while j < n and depth > 0:
            ch = body_md[j]
            if ch == "\\" and j + 1 < n:
                j += 2
                continue
            if ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
            j += 1

        if depth != 0 or j >= n or body_md[j] != "(":
            i = bracket_open + 1
            continue

        # Parse destination inside (...)
        p = j + 1
        while p < n and body_md[p] in " \t":
            p += 1
        if p >= n:
            i = j + 1
            continue

        target_start = p
        if body_md[p] == "<":
            p += 1
            while p < n and body_md[p] not in ">\r\n":
                if body_md[p] == "\\" and p + 1 < n:
                    p += 2
                    continue
                p += 1
            if p >= n or body_md[p] != ">":
                i = j + 1
                continue
            target_end = p + 1
            p = target_end
        else:
            paren_depth = 0
            while p < n:
                ch = body_md[p]
                if ch == "\\" and p + 1 < n:
                    p += 2
                    continue
                if ch in " \t\r\n":
                    break
                if ch == "(":
                    paren_depth += 1
                elif ch == ")":
                    if paren_depth == 0:
                        break
                    paren_depth -= 1
                p += 1
            target_end = p

        # Advance to closing ')' allowing optional title
        k = p
        while k < n and body_md[k] in " \t\r\n":
            k += 1
        if k < n and body_md[k] in "\"'":
            quote_ch = body_md[k]
            k += 1
            while k < n and body_md[k] != quote_ch:
                if body_md[k] == "\\" and k + 1 < n:
                    k += 2
                    continue
                k += 1
            if k < n and body_md[k] == quote_ch:
                k += 1
            while k < n and body_md[k] in " \t\r\n":
                k += 1

        if k >= n or body_md[k] != ")":
            i = j + 1
            continue

        raw_target = body_md[target_start:target_end]
        path_part, suffix = _split_md_destination(raw_target)
        refs.append(
            MarkdownRef(
                start=start,
                end=k + 1,
                target_start=target_start,
                target_end=target_end,
                is_image=is_image,
                raw_target=raw_target,
                decoded_path=unquote(path_part),
                anchor_or_query=suffix,
            )
        )
        i = k + 1

    return refs


def extract_title_from_markdown(body_md: str, fallback_filename: str) -> str:
    in_fence = False
    fence_char = ""
    fence_len = 0
    for line in body_md.splitlines():
        m_fence = _FENCE_RE.match(line)
        if not in_fence:
            if m_fence:
                in_fence = True
                fence_char = m_fence.group(1)[0]
                fence_len = len(m_fence.group(1))
                continue
        else:
            if m_fence and m_fence.group(1)[0] == fence_char and len(m_fence.group(1)) >= fence_len:
                in_fence = False
            continue
        m_h1 = _H1_RE.match(line)
        if m_h1:
            candidate = m_h1.group(1).strip()
            if candidate:
                return candidate[:150]

    stem = Path(sanitize_original_name(fallback_filename)).stem.strip()
    if stem:
        return stem[:150]
    return "Untitled Document"


def _create_imported_document(
    db: Session,
    *,
    title: str,
    body_md: str,
    actor_id: str,
    chapter_id: str | None,
    doc_type: str,
) -> Document:
    if len(body_md.encode("utf-8")) > MAX_MARKDOWN_BYTES:
        raise ApiError(413, "PAYLOAD_TOO_LARGE", "Markdown content exceeds 2 MiB limit")

    doc = create_document_draft(
        db,
        doc_type=doc_type,
        title=title,
        summary="",
        body_md=body_md,
        chapter_id=chapter_id,
        metadata=normalize_metadata(issue_status="open" if doc_type == "issue" else None),
        actor_id=actor_id,
    )
    record_audit(
        db,
        actor_id=actor_id,
        action="document.import",
        object_type="document",
        object_id=doc.id,
        changes={"type": doc.type, "slug": doc.slug, "title": title},
    )
    return doc


def _validate_zip_entry_path(raw_name: str) -> PurePosixPath:
    if not raw_name or "\x00" in raw_name:
        raise ApiError(422, "ZIP_PATH_TRAVERSAL", "Archive contains an invalid entry path")
    if raw_name.startswith("/") or raw_name.startswith("\\") or _WINDOWS_DRIVE_RE.match(raw_name):
        raise ApiError(
            422,
            "ZIP_PATH_TRAVERSAL",
            f"Archive contains an absolute path: {raw_name}",
            details={"entry": raw_name},
        )
    normalized = raw_name.replace("\\", "/")
    parts = [p for p in normalized.split("/") if p]
    if any(p == ".." for p in parts):
        raise ApiError(
            422,
            "ZIP_PATH_TRAVERSAL",
            f"Archive contains path traversal: {raw_name}",
            details={"entry": raw_name},
        )
    return PurePosixPath(*parts) if parts else PurePosixPath(".")


def _safe_extract_zip(zip_path: Path, unpack_dir: Path) -> list[Path]:
    unpack_root = unpack_dir.resolve()
    extracted_files: list[Path] = []
    total_uncompressed = 0

    try:
        zf = zipfile.ZipFile(zip_path, "r")
    except zipfile.BadZipFile as exc:
        raise ApiError(422, "INVALID_ZIP", "Uploaded file is not a valid ZIP archive") from exc

    with zf:
        infos = zf.infolist()
        file_count = 0
        for info in infos:
            # Reject encrypted entries
            if info.flag_bits & 0x1:
                raise ApiError(
                    422,
                    "ZIP_ENCRYPTED",
                    "Encrypted ZIP archives are not supported",
                    details={"entry": info.filename},
                )

            # Reject symlinks and special unix file types
            unix_mode = (info.external_attr >> 16) & 0xFFFF
            if unix_mode != 0:
                if stat.S_ISLNK(unix_mode):
                    raise ApiError(
                        422,
                        "ZIP_SYMLINK_FORBIDDEN",
                        f"Symlinks are not allowed in ZIP archive: {info.filename}",
                        details={"entry": info.filename},
                    )
                if stat.S_ISFIFO(unix_mode) or stat.S_ISCHR(unix_mode) or stat.S_ISBLK(unix_mode) or stat.S_ISSOCK(unix_mode):
                    raise ApiError(
                        422,
                        "ZIP_INVALID_ENTRY",
                        f"Special file types are not allowed in ZIP archive: {info.filename}",
                        details={"entry": info.filename},
                    )

            rel_posix = _validate_zip_entry_path(info.filename)
            if info.is_dir() or info.filename.endswith("/"):
                continue

            file_count += 1
            if file_count > MAX_ZIP_FILES:
                raise ApiError(
                    422,
                    "ZIP_TOO_MANY_FILES",
                    f"ZIP archive contains more than {MAX_ZIP_FILES} files",
                    details={"max_files": MAX_ZIP_FILES},
                )

            ext = rel_posix.suffix.lower()
            if ext != ".md" and ext not in ALLOWED_EXT_SPEC:
                raise ApiError(
                    422,
                    "UNSUPPORTED_FILE_TYPE",
                    f"Disallowed file type in ZIP archive: {info.filename}",
                    details={"entry": info.filename, "extension": ext},
                )

            if info.file_size > MAX_ZIP_UNCOMPRESSED_BYTES:
                raise ApiError(
                    413,
                    "PAYLOAD_TOO_LARGE",
                    f"Uncompressed ZIP size exceeds {MAX_ZIP_UNCOMPRESSED_BYTES} bytes",
                )

            target_path = (unpack_root / Path(*rel_posix.parts)).resolve()
            try:
                target_path.relative_to(unpack_root)
            except ValueError as exc:
                raise ApiError(
                    422,
                    "ZIP_PATH_TRAVERSAL",
                    f"Archive entry escapes target directory: {info.filename}",
                    details={"entry": info.filename},
                ) from exc

            target_path.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info, "r") as src, target_path.open("wb") as dst:
                while True:
                    chunk = src.read(STREAM_CHUNK_SIZE)
                    if not chunk:
                        break
                    total_uncompressed += len(chunk)
                    if total_uncompressed > MAX_ZIP_UNCOMPRESSED_BYTES:
                        raise ApiError(
                            413,
                            "PAYLOAD_TOO_LARGE",
                            f"Uncompressed ZIP content exceeds {MAX_ZIP_UNCOMPRESSED_BYTES} bytes",
                            details={"max_uncompressed_bytes": MAX_ZIP_UNCOMPRESSED_BYTES},
                        )
                    dst.write(chunk)
            extracted_files.append(target_path)

    return extracted_files


def _sha256_file(path: Path) -> tuple[int, str]:
    hasher = hashlib.sha256()
    total = 0
    with path.open("rb") as fp:
        while True:
            chunk = fp.read(STREAM_CHUNK_SIZE)
            if not chunk:
                break
            total += len(chunk)
            hasher.update(chunk)
    return total, hasher.hexdigest()


def _import_single_markdown(
    db: Session,
    *,
    settings: Settings,
    upload_file: UploadFile,
    safe_name: str,
    actor_id: str,
    chapter_id: str | None,
    doc_type: str,
) -> dict[str, Any]:
    media_root = get_media_root(settings)
    tmp_dir = media_root / ".tmp"
    tmp_path: Path | None = None
    try:
        tmp_path, size_bytes, _ = stream_to_temp_file(upload_file.file, tmp_dir, MAX_MARKDOWN_BYTES)
        if size_bytes == 0:
            raise ApiError(422, "EMPTY_FILE", "Markdown file cannot be empty")
        raw_bytes = tmp_path.read_bytes()
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass

    if b"\x00" in raw_bytes:
        raise ApiError(422, "INVALID_MARKDOWN", "Markdown file contains binary data")
    try:
        body_md = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ApiError(422, "INVALID_MARKDOWN", "Markdown file must be valid UTF-8") from exc

    warnings: list[str] = []
    seen_warnings: set[str] = set()
    for ref in scan_markdown_references(body_md):
        if not is_relative_local_target(ref.raw_target):
            continue
        if ref.is_image or Path(ref.decoded_path).suffix.lower() in ALLOWED_EXT_SPEC:
            msg = f"Missing relative resource: {ref.decoded_path}"
            if msg not in seen_warnings:
                seen_warnings.add(msg)
                warnings.append(msg)

    title = extract_title_from_markdown(body_md, safe_name)
    doc = _create_imported_document(
        db,
        title=title,
        body_md=body_md,
        actor_id=actor_id,
        chapter_id=chapter_id,
        doc_type=doc_type,
    )
    db.commit()
    return {
        "document_id": doc.id,
        "slug": doc.slug,
        "title": title,
        "warnings": warnings,
    }


def _import_zip_bundle(
    db: Session,
    *,
    settings: Settings,
    upload_file: UploadFile,
    actor_id: str,
    chapter_id: str | None,
    doc_type: str,
) -> dict[str, Any]:
    media_root = get_media_root(settings)
    tmp_dir = media_root / ".tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    zip_tmp_path: Path | None = None
    unpack_dir: Path | None = None
    moved_asset_files: list[Path] = []

    try:
        zip_tmp_path, zip_size, _ = stream_to_temp_file(upload_file.file, tmp_dir, MAX_ZIP_COMPRESSED_BYTES)
        if zip_size == 0:
            raise ApiError(422, "EMPTY_FILE", "ZIP archive cannot be empty")

        unpack_dir = Path(tempfile.mkdtemp(prefix="zip-unpack-", dir=str(tmp_dir)))
        unpack_root = unpack_dir.resolve()
        extracted_files = _safe_extract_zip(zip_tmp_path, unpack_root)

        md_files = [p for p in extracted_files if p.suffix.lower() in MARKDOWN_EXTENSIONS]
        if len(md_files) == 0:
            raise ApiError(422, "MISSING_MARKDOWN", "ZIP archive must contain one main Markdown (.md) file")
        if len(md_files) > 1:
            raise ApiError(
                422,
                "MULTIPLE_MARKDOWN_FILES",
                "ZIP archive must contain exactly one main Markdown (.md) file",
                details={"markdown_files": [str(p.relative_to(unpack_root)) for p in md_files]},
            )

        main_md_path = md_files[0]
        if main_md_path.stat().st_size > MAX_MARKDOWN_BYTES:
            raise ApiError(413, "PAYLOAD_TOO_LARGE", "Main Markdown file exceeds 2 MiB limit")

        raw_md = main_md_path.read_bytes()
        if b"\x00" in raw_md:
            raise ApiError(422, "INVALID_MARKDOWN", "Main Markdown file contains binary data")
        try:
            body_md = raw_md.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise ApiError(422, "INVALID_MARKDOWN", "Main Markdown file must be valid UTF-8") from exc

        # Pre-validate all non-md media files in the archive (type, size, magic, dimensions)
        verified_media: dict[Path, tuple[str, str, int, str]] = {}
        for fpath in extracted_files:
            if fpath == main_md_path:
                continue
            _, mime_type, category, canonical_ext = validate_extension(fpath.name)
            max_bytes = get_limit_for_category(settings, category)
            fsize, fsha = _sha256_file(fpath)
            if fsize > max_bytes:
                raise ApiError(
                    413,
                    "PAYLOAD_TOO_LARGE",
                    f"Media file '{fpath.relative_to(unpack_root)}' exceeds size limit of {max_bytes} bytes",
                    details={"file": str(fpath.relative_to(unpack_root)), "max_bytes": max_bytes},
                )
            validate_file_content(fpath, mime_type, fsize)
            verified_media[fpath.resolve()] = (mime_type, canonical_ext, fsize, fsha)

        # Inspect markdown references and resolve relative targets
        md_dir = main_md_path.parent.resolve()
        refs = scan_markdown_references(body_md)
        failed_refs: list[dict[str, str]] = []
        warnings: list[str] = []
        resolved_refs: list[tuple[MarkdownRef, Path]] = []

        for ref in refs:
            if not is_relative_local_target(ref.raw_target):
                continue

            decoded = ref.decoded_path
            if decoded.startswith("/") or decoded.startswith("\\") or _WINDOWS_DRIVE_RE.match(decoded):
                failed_refs.append({"target": decoded, "reason": "Absolute paths are not allowed"})
                continue

            candidate = (md_dir / decoded).resolve()
            try:
                candidate.relative_to(unpack_root)
            except ValueError:
                failed_refs.append({"target": decoded, "reason": "Reference escapes archive root"})
                continue

            if candidate in verified_media:
                resolved_refs.append((ref, candidate))
                continue

            # Missing target: required if it's an image or explicitly points to an allowed media extension
            ref_ext = Path(decoded).suffix.lower()
            if ref.is_image or ref_ext in ALLOWED_EXT_SPEC:
                failed_refs.append({"target": decoded, "reason": "Referenced file not found in archive"})
            else:
                warnings.append(f"Skipped non-media relative link: {decoded}")

        if failed_refs:
            raise ApiError(
                status_code=422,
                code="IMPORT_REFERENCE_FAILED",
                message="One or more required media references in the ZIP package could not be resolved",
                details={"failed_references": failed_refs},
            )

        # Persist referenced media files as Assets (deduplicated per archive path)
        asset_by_path: dict[Path, Asset] = {}
        try:
            for _ref, target_file in resolved_refs:
                if target_file in asset_by_path:
                    continue
                mime_type, canonical_ext, fsize, fsha = verified_media[target_file]
                asset, moved_path = _store_verified_local_file(
                    db,
                    settings=settings,
                    source_path=target_file,
                    original_name=target_file.name,
                    mime_type=mime_type,
                    canonical_ext=canonical_ext,
                    size_bytes=fsize,
                    sha256_hex=fsha,
                    actor_id=actor_id,
                )
                moved_asset_files.append(moved_path)
                asset_by_path[target_file] = asset

            # Rewrite relative targets to asset://<uuid> from right to left so offsets stay valid
            rewritten = body_md
            for ref, target_file in sorted(resolved_refs, key=lambda pair: pair[0].target_start, reverse=True):
                asset = asset_by_path[target_file]
                replacement = f"asset://{asset.id}{ref.anchor_or_query}"
                rewritten = rewritten[: ref.target_start] + replacement + rewritten[ref.target_end :]

            title = extract_title_from_markdown(rewritten, main_md_path.name)
            doc = _create_imported_document(
                db,
                title=title,
                body_md=rewritten,
                actor_id=actor_id,
                chapter_id=chapter_id,
                doc_type=doc_type,
            )
            db.commit()
        except Exception:
            db.rollback()
            for moved in moved_asset_files:
                try:
                    moved.unlink(missing_ok=True)
                except OSError:
                    pass
            raise

        # Note any unused media files in the archive as informational warnings
        used_paths = set(asset_by_path.keys())
        for fpath in sorted(verified_media.keys()):
            if fpath not in used_paths:
                warnings.append(f"Unused file in archive: {fpath.relative_to(unpack_root)}")

        return {
            "document_id": doc.id,
            "slug": doc.slug,
            "title": title,
            "warnings": warnings,
        }
    finally:
        if zip_tmp_path is not None:
            try:
                zip_tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        if unpack_dir is not None:
            shutil.rmtree(unpack_dir, ignore_errors=True)


def import_markdown_upload(
    db: Session,
    *,
    settings: Settings,
    upload_file: UploadFile,
    actor_id: str,
    chapter_id: str | None = None,
    doc_type: str = "workflow",
) -> dict[str, Any]:
    safe_name = sanitize_original_name(upload_file.filename)
    ext = Path(safe_name).suffix.lower()
    if ext in MARKDOWN_EXTENSIONS:
        return _import_single_markdown(
            db,
            settings=settings,
            upload_file=upload_file,
            safe_name=safe_name,
            actor_id=actor_id,
            chapter_id=chapter_id,
            doc_type=doc_type,
        )
    if ext == ".zip":
        return _import_zip_bundle(
            db,
            settings=settings,
            upload_file=upload_file,
            actor_id=actor_id,
            chapter_id=chapter_id,
            doc_type=doc_type,
        )
    raise ApiError(
        status_code=422,
        code="UNSUPPORTED_IMPORT_FORMAT",
        message="Only .md, .markdown and .zip files are supported for Markdown import",
        details={"filename": safe_name, "extension": ext},
    )


def export_document_zip(
    db: Session,
    *,
    settings: Settings,
    doc_id: str,
    source: str = "draft",
) -> tuple[str, bytes]:
    doc = (
        db.execute(
            select(Document)
            .options(joinedload(Document.draft), joinedload(Document.published_revision))
            .where(Document.id == doc_id, Document.deleted_at.is_(None))
        )
        .scalar_one_or_none()
    )
    if doc is None:
        raise ApiError(404, "NOT_FOUND", "Document not found")

    if source == "published":
        if doc.published_revision is None:
            raise ApiError(404, "NOT_FOUND", "Document has no published revision")
        body_md = doc.published_revision.body_md
        meta = extract_metadata(doc.published_revision.metadata_json)
    else:
        if doc.draft is None:
            raise ApiError(500, "INTERNAL_ERROR", "Document draft missing")
        body_md = doc.draft.body_md
        meta = extract_metadata(doc.draft.metadata_json)

    asset_ids = {m.group(1).lower() for m in ASSET_URI_RE.finditer(body_md or "")}
    cover_id = meta.get("cover_asset_id")
    if cover_id:
        asset_ids.add(cover_id.lower())

    asset_map: dict[str, Asset] = {}
    if asset_ids:
        rows = db.execute(select(Asset).where(Asset.id.in_(asset_ids))).scalars().all()
        asset_map = {a.id.lower(): a for a in rows}

    # Assign unique export paths under assets/<filename>
    used_names: set[str] = set()
    rel_path_by_asset_id: dict[str, str] = {}
    files_to_pack: list[tuple[str, Path]] = []

    for aid in sorted(asset_ids):
        asset = asset_map.get(aid)
        if asset is None or asset.status != "ready":
            continue
        disk_path = resolve_storage_path(settings, asset.storage_key)
        if not disk_path.is_file():
            continue

        base_name = sanitize_original_name(asset.original_name)
        base_name = re.sub(r"[^A-Za-z0-9._\-\u4e00-\u9fff]+", "_", base_name).strip("._") or f"{aid[:8]}"
        if not Path(base_name).suffix and Path(asset.storage_key).suffix:
            base_name = f"{base_name}{Path(asset.storage_key).suffix}"

        candidate = base_name
        if candidate.lower() in used_names:
            candidate = f"{aid[:8]}_{base_name}"
        used_names.add(candidate.lower())

        rel_path = f"assets/{candidate}"
        rel_path_by_asset_id[aid] = rel_path
        files_to_pack.append((rel_path, disk_path))

    def _replace_uri(match: re.Match[str]) -> str:
        aid = match.group(1).lower()
        rel = rel_path_by_asset_id.get(aid)
        if rel is None:
            return match.group(0)
        return rel

    exported_md = ASSET_URI_RE.sub(_replace_uri, body_md or "")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(f"{doc.slug}.md", exported_md.encode("utf-8"))
        for arc_name, disk_path in files_to_pack:
            zf.write(disk_path, arcname=arc_name)

    return f"{doc.slug}.zip", buf.getvalue()
