from __future__ import annotations

import re
from collections.abc import Generator
from datetime import datetime, timezone
from typing import Any

import httpx

from app.collectors.base import (
    Candidate,
    ConfigError,
    SchemaChanged,
    SourceUnavailable,
    make_http_client,
    request_with_retry,
)

OPENREVIEW_ALLOWED_HOSTS = frozenset({"api2.openreview.net", "openreview.net"})
DEFAULT_API_BASE_URL = "https://api2.openreview.net"

WHITELIST_VENUES: tuple[str, ...] = (
    "ICLR.cc/2026/Conference",
    "NeurIPS.cc/2025/Conference",
)
WHITELIST_VENUE_SET: frozenset[str] = frozenset(WHITELIST_VENUES)

_YEAR_RE = re.compile(r"\b(20\d{2})\b")


def _extract_value(content: dict[str, Any], key: str) -> Any:
    raw = content.get(key)
    if isinstance(raw, dict) and "value" in raw:
        return raw["value"]
    return raw


def _parse_year_from_venue(venue_id: str, note: dict[str, Any]) -> int | None:
    m = _YEAR_RE.search(venue_id)
    if m:
        return int(m.group(1))
    for ts_key in ("pdate", "cdate", "tcdate"):
        ts = note.get(ts_key)
        if isinstance(ts, (int, float)) and ts > 0:
            try:
                return datetime.fromtimestamp(ts / 1000.0, tz=timezone.utc).year
            except (OverflowError, OSError, ValueError):
                pass
    return None


def _note_to_candidate(note: dict[str, Any], expected_venue: str) -> Candidate | None:
    content = note.get("content")
    if not isinstance(content, dict):
        return None

    # Strict venueid exact match per SPEC 9.5 (exclude rejected/withdrawn/workshop)
    actual_venueid = _extract_value(content, "venueid")
    if not isinstance(actual_venueid, str) or actual_venueid.strip() != expected_venue:
        return None

    forum_id = str(note.get("forum") or note.get("id") or "").strip()
    title_raw = _extract_value(content, "title")
    title = str(title_raw).strip() if title_raw is not None else ""
    if not forum_id or not title:
        return None

    abstract_raw = _extract_value(content, "abstract")
    abstract = str(abstract_raw).strip() if abstract_raw is not None else ""

    authors_raw = _extract_value(content, "authors")
    authors: list[str] = []
    if isinstance(authors_raw, list):
        authors = [str(a).strip() for a in authors_raw if str(a).strip()]
    elif isinstance(authors_raw, str) and authors_raw.strip():
        authors = [authors_raw.strip()]

    keywords_raw = _extract_value(content, "keywords")
    tags: list[str] = []
    if isinstance(keywords_raw, list):
        tags = [str(k).strip() for k in keywords_raw if str(k).strip()]

    venue_display_raw = _extract_value(content, "venue")
    venue_display = str(venue_display_raw).strip() if isinstance(venue_display_raw, str) and venue_display_raw.strip() else expected_venue

    year = _parse_year_from_venue(expected_venue, note)

    doi_raw = _extract_value(content, "doi")
    doi = str(doi_raw).strip().lower() if isinstance(doi_raw, str) and doi_raw.strip() else None
    aliases = [f"doi:{doi}"] if doi else []

    published_at: datetime | None = None
    pdate = note.get("pdate")
    if isinstance(pdate, (int, float)) and pdate > 0:
        try:
            published_at = datetime.fromtimestamp(pdate / 1000.0, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            published_at = None

    return Candidate(
        type="paper",
        title=title,
        description=abstract,
        url=f"https://openreview.net/forum?id={forum_id}",
        source="openreview",
        source_id=forum_id,
        canonical_key=f"openreview:{forum_id}",
        year=year,
        stars=None,
        language=None,
        authors=authors,
        venue=venue_display,
        tags=tags,
        license=None,
        attribution=f"OpenReview ({expected_venue})",
        metadata={
            "forum": forum_id,
            "venueid": actual_venueid.strip(),
            "venue": venue_display,
            "doi": doi,
        },
        published_at=published_at,
        identifier_aliases=aliases,
    )


def _resolve_venues(config: dict[str, Any]) -> list[str]:
    raw = config.get("venues")
    if raw is None:
        return list(WHITELIST_VENUES)
    if not isinstance(raw, list) or not raw:
        raise ConfigError("OpenReview config 'venues' must be a non-empty list")
    venues: list[str] = []
    for v in raw:
        s = str(v).strip()
        if s not in WHITELIST_VENUE_SET:
            raise ConfigError(f"OpenReview venue {s!r} is not in whitelist {sorted(WHITELIST_VENUE_SET)}")
        venues.append(s)
    return venues


def fetch_pages(
    config: dict[str, Any],
    client: httpx.Client | None = None,
    *,
    cursor: dict[str, Any] | None = None,
) -> Generator[tuple[list[Candidate], dict[str, Any], bool], None, None]:
    """Yield (page_candidates, updated_cursor, is_finished) using OpenReview API v2."""
    api_base = str(config.get("api_base_url") or DEFAULT_API_BASE_URL).strip().rstrip("/")
    notes_url = f"{api_base}/notes"
    venues = _resolve_venues(config)
    page_size = max(1, min(1000, int(config.get("page_size", config.get("limit", 100)))))
    max_pages = max(1, int(config.get("max_pages_per_run", config.get("max_pages", 20))))

    state = dict(cursor or {})
    start_v_idx = int(state.get("venue_index", 0))
    start_offset = int(state.get("offset", 0))
    if start_v_idx >= len(venues):
        start_v_idx = 0
        start_offset = 0

    owns_client = client is None
    http_client = client or make_http_client()
    pages_fetched = 0
    seen_forums: set[str] = set()

    try:
        for v_idx in range(start_v_idx, len(venues)):
            venue = venues[v_idx]
            offset = start_offset if v_idx == start_v_idx else 0

            while True:
                if pages_fetched >= max_pages:
                    yield [], {"venue_index": v_idx, "offset": offset, "done": False}, False
                    return

                params = {
                    "content.venueid": venue,
                    "limit": page_size,
                    "offset": offset,
                }
                resp = request_with_retry(
                    http_client,
                    "GET",
                    notes_url,
                    params=params,
                    allowed_hosts=OPENREVIEW_ALLOWED_HOSTS,
                )
                pages_fetched += 1

                if resp.status_code in (401, 404):
                    raise ConfigError(f"OpenReview venue {venue!r} returned HTTP {resp.status_code}")
                if resp.status_code != 200:
                    raise SourceUnavailable(f"OpenReview API returned HTTP {resp.status_code}")

                try:
                    data = resp.json()
                except Exception as exc:
                    raise SchemaChanged("OpenReview API returned invalid JSON") from exc

                if not isinstance(data, dict) or not isinstance(data.get("notes"), list):
                    raise SchemaChanged("OpenReview API response missing 'notes' list")

                notes = data["notes"]
                page_candidates: list[Candidate] = []
                for note in notes:
                    if not isinstance(note, dict):
                        continue
                    cand = _note_to_candidate(note, venue)
                    if cand is None or cand.source_id in seen_forums:
                        continue
                    seen_forums.add(cand.source_id)
                    page_candidates.append(cand)

                has_more_in_venue = len(notes) >= page_size
                if has_more_in_venue:
                    next_v_idx, next_offset = v_idx, offset + len(notes)
                else:
                    next_v_idx, next_offset = v_idx + 1, 0

                finished = next_v_idx >= len(venues)
                new_cursor = {
                    "venue_index": 0 if finished else next_v_idx,
                    "offset": 0 if finished else next_offset,
                    "done": finished,
                }

                yield page_candidates, new_cursor, finished

                if not has_more_in_venue:
                    break
                offset = next_offset
    finally:
        if owns_client:
            http_client.close()


def fetch(
    config: dict[str, Any],
    client: httpx.Client | None = None,
) -> list[Candidate]:
    """Fetch accepted main-conference papers from OpenReview API v2."""
    results: list[Candidate] = []
    for page_candidates, _cursor, _finished in fetch_pages(config, client):
        results.extend(page_candidates)
    return results
