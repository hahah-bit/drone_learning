from __future__ import annotations

import ipaddress
import json
import os
import random
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.collectors.relevance import assess_detailed
from app.core.db import utcnow
from app.models import Resource, ResourceSource

DEFAULT_CONNECT_TIMEOUT = 10.0
DEFAULT_READ_TIMEOUT = 30.0
DEFAULT_MAX_RETRIES = 2
MAX_METADATA_BYTES = 64 * 1024  # 64 KiB per SPEC 10.1

ALLOWED_EXTERNAL_HOSTS: frozenset[str] = frozenset(
    {
        "api.github.com",
        "github.com",
        "proceedings.mlr.press",
        "api2.openreview.net",
        "openreview.net",
        "hackertube.org",
        "www.hackertube.org",
    }
)

VALID_RESOURCE_TYPES: frozenset[str] = frozenset({"video", "paper", "project"})
VALID_SOURCES: frozenset[str] = frozenset({"hackertube", "github", "pmlr", "openreview"})


class CollectorError(Exception):
    error_code: str = "collector_error"
    health: str = "source_unavailable"

    def __init__(self, message: str, *, error_code: str | None = None, health: str | None = None) -> None:
        super().__init__(message)
        if error_code is not None:
            self.error_code = error_code
        if health is not None:
            self.health = health


class RateLimited(CollectorError):
    error_code = "rate_limited"
    health = "rate_limited"

    def __init__(
        self,
        message: str = "Rate limited by upstream source",
        *,
        retry_after: int | None = None,
        retry_after_at: datetime | None = None,
    ) -> None:
        super().__init__(message)
        self.retry_after = retry_after
        self.retry_after_at = retry_after_at


class SourceUnavailable(CollectorError):
    error_code = "source_unavailable"
    health = "source_unavailable"


class SchemaChanged(CollectorError):
    error_code = "schema_changed"
    health = "schema_changed"


class ConfigError(CollectorError):
    error_code = "config_error"
    health = "source_unavailable"


def make_http_client(
    *,
    timeout: httpx.Timeout | None = None,
    headers: dict[str, str] | None = None,
    transport: httpx.BaseTransport | None = None,
) -> httpx.Client:
    eff_timeout = timeout or httpx.Timeout(
        connect=DEFAULT_CONNECT_TIMEOUT,
        read=DEFAULT_READ_TIMEOUT,
        write=DEFAULT_CONNECT_TIMEOUT,
        pool=DEFAULT_CONNECT_TIMEOUT,
    )
    eff_headers = {"User-Agent": "drone-learning-collector/0.1"}
    if headers:
        eff_headers.update(headers)
    kwargs: dict[str, Any] = {
        "timeout": eff_timeout,
        "headers": eff_headers,
        "follow_redirects": False,
    }
    # 部分环境 NO_PROXY 含 [::1] 等条目会使 httpx 环境解析抛 InvalidURL；
    # 创建客户端前剔除带方括号的条目，保留代理等其余环境配置。
    for key in ("NO_PROXY", "no_proxy"):
        val = os.environ.get(key)
        if val and "[" in val:
            os.environ[key] = ",".join(x for x in val.split(",") if "[" not in x)
    if transport is not None:
        kwargs["transport"] = transport
    return httpx.Client(**kwargs)


def validate_external_url(url: str, *, allowed_hosts: Sequence[str] | frozenset[str] | None = None) -> str:
    """Validate URL scheme (http/https), reject private/loopback IPs, and check host whitelist."""
    cleaned = (url or "").strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ConfigError(f"Invalid external URL: {cleaned!r}")
    host = (parsed.hostname or "").lower()
    if not host or host in {"localhost", "0.0.0.0"} or host.endswith(".local"):
        raise ConfigError(f"Blocked internal host in URL: {host!r}")
    try:
        ip = ipaddress.ip_address(host)
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise ConfigError(f"Blocked non-public IP address: {host!r}")
    except ValueError:
        pass
    if allowed_hosts is not None:
        allowed_lower = {h.lower() for h in allowed_hosts}
        if host not in allowed_lower:
            raise ConfigError(f"Host {host!r} is not in allowed whitelist")
    return cleaned


def is_safe_link_url(url: str) -> bool:
    """Verify outbound resource link uses http:// or https:// and non-private host."""
    try:
        validate_external_url(url, allowed_hosts=None)
        return True
    except ConfigError:
        return False


def parse_retry_after(headers: httpx.Headers, now: datetime | None = None) -> tuple[int | None, datetime | None]:
    """Parse Retry-After or X-RateLimit-Reset header into (seconds, datetime)."""
    ref = now or utcnow()
    retry_raw = headers.get("retry-after")
    if retry_raw:
        retry_raw = retry_raw.strip()
        if retry_raw.isdigit():
            secs = max(1, int(retry_raw))
            return secs, ref + timedelta(seconds=secs)
        try:
            dt = parsedate_to_datetime(retry_raw)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            else:
                dt = dt.astimezone(timezone.utc)
            secs = max(1, int((dt - ref).total_seconds()))
            return secs, dt
        except Exception:
            pass

    reset_raw = headers.get("x-ratelimit-reset")
    if reset_raw:
        reset_raw = reset_raw.strip()
        try:
            ts = int(float(reset_raw))
            dt = datetime.fromtimestamp(ts, tz=timezone.utc)
            secs = max(1, int((dt - ref).total_seconds()))
            return secs, dt
        except Exception:
            pass

    return None, None


def request_with_retry(
    client: httpx.Client,
    method: str,
    url: str,
    *,
    params: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    allowed_hosts: Sequence[str] | frozenset[str] | None = ALLOWED_EXTERNAL_HOSTS,
    max_retries: int = DEFAULT_MAX_RETRIES,
    backoff_base: float = 0.5,
    sleep_fn: Callable[[float], None] = time.sleep,
    max_redirects: int = 3,
) -> httpx.Response:
    """Execute an HTTP request with whitelist validation, safe redirects, retries, and rate-limit detection."""
    current_url = validate_external_url(url, allowed_hosts=allowed_hosts)
    current_params = params

    for _redir in range(max_redirects + 1):
        last_exc: Exception | None = None
        response: httpx.Response | None = None

        for attempt in range(max_retries + 1):
            try:
                response = client.request(
                    method,
                    current_url,
                    params=current_params,
                    headers=headers,
                    timeout=httpx.Timeout(
                        connect=DEFAULT_CONNECT_TIMEOUT,
                        read=DEFAULT_READ_TIMEOUT,
                        write=DEFAULT_CONNECT_TIMEOUT,
                        pool=DEFAULT_CONNECT_TIMEOUT,
                    ),
                )
            except (httpx.TimeoutException, httpx.ConnectError, httpx.RemoteProtocolError, httpx.NetworkError) as exc:
                last_exc = exc
                if attempt < max_retries:
                    delay = backoff_base * (2**attempt) + random.uniform(0.0, 0.25)
                    sleep_fn(delay)
                    continue
                raise SourceUnavailable(f"Network error requesting {current_url}: {type(exc).__name__}") from exc

            if response.status_code in (403, 429):
                retry_secs, retry_at = parse_retry_after(response.headers)
                raise RateLimited(
                    f"HTTP {response.status_code} rate limited from {urlparse(current_url).hostname}",
                    retry_after=retry_secs,
                    retry_after_at=retry_at,
                )

            if response.status_code in (500, 502, 503, 504):
                if attempt < max_retries:
                    delay = backoff_base * (2**attempt) + random.uniform(0.0, 0.25)
                    sleep_fn(delay)
                    continue
                raise SourceUnavailable(f"Upstream HTTP {response.status_code} from {urlparse(current_url).hostname}")

            break

        if response is None:
            raise SourceUnavailable(f"Failed to obtain response from {current_url}") from last_exc

        if response.status_code in (301, 302, 303, 307, 308):
            location = response.headers.get("location")
            if not location:
                return response
            next_url = str(response.url.join(location))
            current_url = validate_external_url(next_url, allowed_hosts=allowed_hosts)
            current_params = None
            continue

        return response

    raise SourceUnavailable(f"Too many redirects requesting {url}")


@dataclass
class Candidate:
    type: str
    title: str
    description: str
    url: str
    source: str
    source_id: str
    canonical_key: str
    year: int | None = None
    stars: int | None = None
    language: str | None = None
    authors: list[str] = field(default_factory=list)
    venue: str | None = None
    tags: list[str] = field(default_factory=list)
    license: str | None = None
    attribution: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)
    channel: str | None = None
    score: float | None = None
    published_at: datetime | None = None
    identifier_aliases: list[str] = field(default_factory=list)


@dataclass
class UpsertCounts:
    scanned: int = 0
    matched: int = 0
    created: int = 0
    updated: int = 0
    skipped: int = 0

    def add(self, other: "UpsertCounts") -> None:
        self.scanned += other.scanned
        self.matched += other.matched
        self.created += other.created
        self.updated += other.updated
        self.skipped += other.skipped

    def to_dict(self) -> dict[str, int]:
        return {
            "scanned": self.scanned,
            "matched": self.matched,
            "created": self.created,
            "updated": self.updated,
            "skipped": self.skipped,
        }


def sanitize_metadata(metadata: dict[str, Any] | None, max_bytes: int = MAX_METADATA_BYTES) -> dict[str, Any]:
    """Ensure source_metadata is valid JSON and bounded to <= 64 KiB."""
    if not metadata or not isinstance(metadata, dict):
        return {}
    cleaned = json.loads(json.dumps(metadata, default=str, ensure_ascii=False))
    encoded = json.dumps(cleaned, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) <= max_bytes:
        return cleaned

    trimmed: dict[str, Any] = {}
    for k, v in cleaned.items():
        if isinstance(v, str) and len(v) > 2048:
            trimmed[k] = v[:2048] + "...[truncated]"
        elif isinstance(v, list) and len(v) > 50:
            trimmed[k] = v[:50]
        else:
            trimmed[k] = v
    trimmed["_truncated"] = True
    encoded2 = json.dumps(trimmed, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded2) <= max_bytes:
        return trimmed
    return {"_truncated": True, "_reason": "exceeded_64kib_limit"}


def _clean_str_list(values: Sequence[str] | None, max_items: int = 100) -> list[str]:
    if not values:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for v in values:
        s = str(v).strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
            if len(out) >= max_items:
                break
    return out


def _merge_aliases(existing: Sequence[str] | None, canonical_key: str, new_keys: Sequence[str]) -> list[str]:
    merged: list[str] = []
    seen: set[str] = {canonical_key}
    for k in [*(existing or []), *new_keys]:
        s = str(k).strip()
        if s and s not in seen:
            seen.add(s)
            merged.append(s)
    return merged


def _find_existing_resource(
    db: Session,
    candidate: Candidate,
) -> tuple[Resource | None, ResourceSource | None]:
    # 1. Lookup by (source, source_id) first per SPEC 9.7
    src = db.execute(
        select(ResourceSource).where(
            ResourceSource.source == candidate.source,
            ResourceSource.source_id == candidate.source_id,
        )
    ).scalar_one_or_none()
    if src is not None:
        res = db.execute(select(Resource).where(Resource.id == src.resource_id)).scalar_one_or_none()
        return res, src

    # 2. Lookup by canonical_key or identifier_aliases
    lookup_keys = _clean_str_list([candidate.canonical_key, *candidate.identifier_aliases])
    if not lookup_keys:
        return None, None

    res = db.execute(select(Resource).where(Resource.canonical_key.in_(lookup_keys))).scalar_one_or_none()
    if res is not None:
        return res, None

    # Check existing identifier_aliases for same resource type
    key_set = set(lookup_keys)
    same_type_resources = db.execute(select(Resource).where(Resource.type == candidate.type)).scalars().all()
    for existing in same_type_resources:
        aliases = existing.identifier_aliases or []
        if any(a in key_set for a in aliases):
            return existing, None

    return None, None


def upsert_candidate(
    db: Session,
    candidate: Candidate,
    *,
    relevance_rules: dict[str, Any] | None = None,
    apply_relevance: bool = True,
    now: datetime | None = None,
) -> tuple[str, bool]:
    """Upsert a single candidate into resources + resource_sources.

    Returns (action, matched) where action is one of 'created', 'updated', 'skipped'.
    Never overwrites admin_hidden, admin_title, admin_description, admin_tags.
    """
    ts = now or utcnow()

    if (
        candidate.type not in VALID_RESOURCE_TYPES
        or candidate.source not in VALID_SOURCES
        or not (candidate.title or "").strip()
        or not (candidate.source_id or "").strip()
        or not (candidate.canonical_key or "").strip()
        or not is_safe_link_url(candidate.url)
    ):
        return "skipped", False

    rel = assess_detailed(
        candidate.title,
        candidate.description,
        candidate.tags,
        rules=relevance_rules,
    )
    if apply_relevance and not rel.matched:
        return "skipped", False

    matched = rel.matched if apply_relevance else True

    title = candidate.title.strip()[:500]
    description = (candidate.description or "").strip()
    canonical_url = candidate.url.strip()[:1000]
    authors = _clean_str_list(candidate.authors, max_items=100)
    tags = _clean_str_list(candidate.tags, max_items=50)
    venue = candidate.venue.strip()[:150] if candidate.venue else None
    channel = candidate.channel.strip()[:200] if candidate.channel else None
    language = candidate.language.strip()[:64] if candidate.language else None
    license_val = candidate.license.strip()[:128] if candidate.license else None
    attribution_val = candidate.attribution.strip() if candidate.attribution else None
    safe_meta = sanitize_metadata(candidate.metadata)

    existing_res, existing_src = _find_existing_resource(db, candidate)

    if existing_res is None:
        aliases = _merge_aliases([], candidate.canonical_key, candidate.identifier_aliases)
        res = Resource(
            canonical_key=candidate.canonical_key.strip()[:255],
            identifier_aliases=aliases,
            type=candidate.type,
            title=title,
            description=description,
            canonical_url=canonical_url,
            authors=authors,
            tags=tags,
            published_year=candidate.year,
            published_at=candidate.published_at,
            venue=venue,
            channel=channel,
            stars=candidate.stars,
            score=candidate.score,
            language=language,
            admin_title=None,
            admin_description=None,
            admin_tags=None,
            admin_hidden=False,
            rule_version=rel.rule_version,
            matched_terms=rel.matched_terms,
            match_reasons=rel.match_reasons,
            relevance_tier=rel.relevance_tier,
            first_collected_at=ts,
            last_collected_at=ts,
            created_at=ts,
            updated_at=ts,
        )
        db.add(res)
        db.flush()

        src = ResourceSource(
            resource_id=res.id,
            source=candidate.source,
            source_id=candidate.source_id.strip()[:255],
            canonical_url=canonical_url,
            source_metadata=safe_meta,
            license=license_val,
            attribution=attribution_val,
            collected_at=ts,
        )
        db.add(src)
        db.flush()
        return "created", matched

    # Existing resource found: update ONLY collector-owned fields; NEVER touch admin_* fields!
    changed = False
    new_aliases = _merge_aliases(
        existing_res.identifier_aliases,
        existing_res.canonical_key,
        [candidate.canonical_key, *candidate.identifier_aliases],
    )
    if new_aliases != list(existing_res.identifier_aliases or []):
        existing_res.identifier_aliases = new_aliases
        changed = True

    def _set_if_changed(attr: str, value: Any, *, preserve_non_empty: bool = False) -> None:
        nonlocal changed
        current = getattr(existing_res, attr)
        if preserve_non_empty and (value is None or value == "" or value == []) and current not in (None, "", []):
            return
        if current != value:
            setattr(existing_res, attr, value)
            changed = True

    # If matched via same source, allow updating source fields directly;
    # if attaching a second source via alias, preserve already-populated fields when new value is empty.
    preserve = existing_src is None
    _set_if_changed("title", title, preserve_non_empty=preserve)
    _set_if_changed("description", description, preserve_non_empty=True)
    _set_if_changed("canonical_url", canonical_url, preserve_non_empty=preserve)
    _set_if_changed("authors", authors, preserve_non_empty=True)
    _set_if_changed("tags", tags, preserve_non_empty=True)
    _set_if_changed("published_year", candidate.year, preserve_non_empty=True)
    _set_if_changed("published_at", candidate.published_at, preserve_non_empty=True)
    _set_if_changed("venue", venue, preserve_non_empty=True)
    _set_if_changed("channel", channel, preserve_non_empty=True)
    _set_if_changed("stars", candidate.stars, preserve_non_empty=True)
    _set_if_changed("score", candidate.score, preserve_non_empty=True)
    _set_if_changed("language", language, preserve_non_empty=True)

    if rel.matched:
        _set_if_changed("rule_version", rel.rule_version)
        _set_if_changed("matched_terms", rel.matched_terms)
        _set_if_changed("match_reasons", rel.match_reasons)
        _set_if_changed("relevance_tier", rel.relevance_tier)

    existing_res.last_collected_at = ts

    if existing_src is None:
        src = ResourceSource(
            resource_id=existing_res.id,
            source=candidate.source,
            source_id=candidate.source_id.strip()[:255],
            canonical_url=canonical_url,
            source_metadata=safe_meta,
            license=license_val,
            attribution=attribution_val,
            collected_at=ts,
        )
        db.add(src)
        changed = True
    else:
        if existing_src.canonical_url != canonical_url:
            existing_src.canonical_url = canonical_url
            changed = True
        if existing_src.source_metadata != safe_meta:
            existing_src.source_metadata = safe_meta
            changed = True
        if existing_src.license != license_val:
            existing_src.license = license_val
            changed = True
        if existing_src.attribution != attribution_val:
            existing_src.attribution = attribution_val
            changed = True
        existing_src.collected_at = ts

    if changed:
        existing_res.updated_at = ts
        db.flush()
        return "updated", matched

    db.flush()
    return "skipped", matched


def upsert_candidates(
    db: Session,
    candidates: Sequence[Candidate],
    *,
    relevance_rules: dict[str, Any] | None = None,
    apply_relevance: bool = True,
    now: datetime | None = None,
) -> UpsertCounts:
    """Upsert a batch of candidates, returning scanned/matched/created/updated/skipped counts."""
    ts = now or utcnow()
    counts = UpsertCounts()
    for candidate in candidates:
        counts.scanned += 1
        action, matched = upsert_candidate(
            db,
            candidate,
            relevance_rules=relevance_rules,
            apply_relevance=apply_relevance,
            now=ts,
        )
        if matched:
            counts.matched += 1
        if action == "created":
            counts.created += 1
        elif action == "updated":
            counts.updated += 1
        else:
            counts.skipped += 1
    return counts
