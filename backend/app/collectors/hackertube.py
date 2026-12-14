from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from typing import Any

import httpx

from app.collectors.base import (
    Candidate,
    SchemaChanged,
    SourceUnavailable,
    make_http_client,
    request_with_retry,
)

HACKERTUBE_ALLOWED_HOSTS = frozenset({"hackertube.org", "www.hackertube.org"})
DEFAULT_CATALOG_URL = "https://hackertube.org/download/videos.jsonl"
DEFAULT_SOURCE_PAGE = "https://hackertube.org/data"
DEFAULT_LICENSE = "ODC-By 1.0"
DEFAULT_LICENSE_URL = "https://opendatacommons.org/licenses/by/1-0/"
DEFAULT_ATTRIBUTION = "HackerTube / open-index/hacker-news"

# Top-level explicit video ID keys accepted in JSONL snapshots; never guess nested objects
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,64}$")
_KNOWN_VIDEO_ID_KEYS = ("vid", "video_id", "youtube_id", "yt_id", "id")  # vid 为 2026-12-14 实取样本确认字段


def _looks_like_html(text: str, content_type: str = "") -> bool:
    ct = (content_type or "").lower()
    if "text/html" in ct or "application/xhtml" in ct:
        return True
    stripped = text.lstrip("\ufeff \t\r\n").lower()
    return stripped.startswith("<!doctype") or stripped.startswith("<html") or stripped.startswith("<head") or stripped.startswith("<body")


def _extract_video_id(record: dict[str, Any], field_map: dict[str, str]) -> str | None:
    if "video_id" in field_map:
        val = record.get(field_map["video_id"])
        if isinstance(val, str) and _VIDEO_ID_RE.match(val.strip()):
            return val.strip()
        return None
    for key in _KNOWN_VIDEO_ID_KEYS:
        val = record.get(key)
        if isinstance(val, str) and _VIDEO_ID_RE.match(val.strip()):
            return val.strip()
    return None


def _parse_optional_dt(value: Any) -> datetime | None:
    if not value or not isinstance(value, str):
        return None
    cleaned = value.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _parse_optional_year(record: dict[str, Any], published_at: datetime | None) -> int | None:
    for key in ("published_year", "year"):
        val = record.get(key)
        if isinstance(val, int) and 1990 <= val <= 2100:
            return val
    if published_at is not None:
        return published_at.year
    return None


def _record_to_candidate(record: dict[str, Any], config: dict[str, Any]) -> Candidate | None:
    field_map = config.get("field_map") if isinstance(config.get("field_map"), dict) else {}

    video_id = _extract_video_id(record, field_map)
    title_key = field_map.get("title", "title")
    raw_title = record.get(title_key)
    title = str(raw_title).strip() if isinstance(raw_title, str) else ""

    if not video_id or not title:
        return None

    desc_val = record.get(field_map.get("description", "description"))
    if not isinstance(desc_val, str):
        desc_val = record.get("summary")
    description = desc_val.strip() if isinstance(desc_val, str) else ""

    channel: str | None = None
    for ch_key in (field_map.get("channel", ""), "channel", "channel_title", "channel_name", "author"):
        if ch_key and isinstance(record.get(ch_key), str) and record[ch_key].strip():
            channel = record[ch_key].strip()
            break

    tags: list[str] = []
    for t_key in (field_map.get("tags", ""), "tags", "topics"):
        if t_key and isinstance(record.get(t_key), list):
            tags = [str(t).strip() for t in record[t_key] if str(t).strip()]
            break

    score: float | None = None
    for s_key in (field_map.get("score", ""), "score", "hn_score", "points"):
        if s_key and isinstance(record.get(s_key), (int, float)) and not isinstance(record.get(s_key), bool):
            score = float(record[s_key])
            break

    published_at = _parse_optional_dt(record.get("published_at") or record.get("upload_date"))
    year = _parse_optional_year(record, published_at)

    license_val = str(config.get("license") or DEFAULT_LICENSE).strip()
    attribution = str(config.get("attribution") or DEFAULT_ATTRIBUTION).strip()
    source_page = str(config.get("source_page") or DEFAULT_SOURCE_PAGE).strip()
    catalog_url = str(config.get("url") or config.get("catalog_url") or DEFAULT_CATALOG_URL).strip()

    watch_url = f"https://www.youtube.com/watch?v={video_id}"
    authors = [channel] if channel else []

    return Candidate(
        type="video",
        title=title,
        description=description,
        url=watch_url,
        source="hackertube",
        source_id=video_id,
        canonical_key=f"youtube:{video_id}",
        year=year,
        stars=None,
        language=str(record["language"]).strip() if isinstance(record.get("language"), str) and record["language"].strip() else None,
        authors=authors,
        venue=None,
        tags=tags,
        license=license_val,
        attribution=attribution,
        metadata={
            "video_id": video_id,
            "channel": channel,
            "score": score,
            "source_page": source_page,
            "catalog_url": catalog_url,
            "license_url": DEFAULT_LICENSE_URL,
            "description_from_source": True,
        },
        channel=channel,
        score=score,
        published_at=published_at,
    )


def import_jsonl(text: str, config: dict[str, Any] | None = None) -> list[Candidate]:
    """Parse a HackerTube JSONL snapshot into Candidate records.

    Strictly validates JSONL format and required video_id + title fields; raises SchemaChanged
    on HTML, malformed JSON, or unrecognized schema without guessing nested structures.
    """
    cfg = config or {}
    cleaned = (text or "").lstrip("\ufeff")
    if not cleaned.strip():
        raise SchemaChanged("HackerTube JSONL content is empty")
    if _looks_like_html(cleaned):
        raise SchemaChanged("HackerTube returned HTML instead of JSONL")

    lines = [line.strip() for line in cleaned.splitlines() if line.strip()]
    if not lines:
        raise SchemaChanged("HackerTube JSONL content has no records")

    candidates: list[Candidate] = []
    seen_ids: set[str] = set()
    valid_objects = 0

    for line_no, line in enumerate(lines, start=1):
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as exc:
            raise SchemaChanged(f"HackerTube payload is not valid JSONL (line {line_no})") from exc
        if not isinstance(obj, dict):
            raise SchemaChanged(f"HackerTube JSONL line {line_no} is not a JSON object")
        valid_objects += 1

        cand = _record_to_candidate(obj, cfg)
        if cand is None or cand.source_id in seen_ids:
            continue
        seen_ids.add(cand.source_id)
        candidates.append(cand)

    if valid_objects > 0 and not candidates:
        raise SchemaChanged("HackerTube JSONL records do not match expected video_id/title schema")

    return candidates


def fetch_with_meta(
    config: dict[str, Any],
    client: httpx.Client | None = None,
    *,
    cursor: dict[str, Any] | None = None,
) -> tuple[list[Candidate], dict[str, Any], bool]:
    """Fetch HackerTube JSONL catalog and return (candidates, updated_cursor, unchanged)."""
    url = str(config.get("url") or config.get("catalog_url") or DEFAULT_CATALOG_URL).strip()
    state = dict(cursor or {})
    req_headers: dict[str, str] = {}
    if state.get("etag"):
        req_headers["If-None-Match"] = str(state["etag"])
    if state.get("last_modified"):
        req_headers["If-Modified-Since"] = str(state["last_modified"])

    owns_client = client is None
    http_client = client or make_http_client()
    try:
        resp = request_with_retry(
            http_client,
            "GET",
            url,
            headers=req_headers or None,
            allowed_hosts=HACKERTUBE_ALLOWED_HOSTS,
        )
    finally:
        if owns_client:
            http_client.close()

    if resp.status_code == 304:
        return [], state, True

    if resp.status_code != 200:
        raise SourceUnavailable(f"HackerTube catalog returned HTTP {resp.status_code}")

    content_type = resp.headers.get("content-type", "")
    body_text = resp.text
    if _looks_like_html(body_text, content_type):
        raise SchemaChanged(f"HackerTube catalog returned HTML (content-type={content_type!r})")
    if not body_text.strip():
        raise SourceUnavailable("HackerTube catalog returned an empty body")

    content_hash = hashlib.sha256(resp.content).hexdigest()
    new_cursor = {
        "etag": resp.headers.get("etag") or state.get("etag"),
        "last_modified": resp.headers.get("last-modified") or state.get("last_modified"),
        "content_hash": content_hash,
        "done": True,
    }

    if state.get("content_hash") and state["content_hash"] == content_hash:
        return [], new_cursor, True

    candidates = import_jsonl(body_text, config=config)
    return candidates, new_cursor, False


def fetch(
    config: dict[str, Any],
    client: httpx.Client | None = None,
) -> list[Candidate]:
    """Fetch and parse HackerTube video candidates from the configured JSONL URL."""
    candidates, _cursor, _unchanged = fetch_with_meta(config, client)
    return candidates
