from __future__ import annotations

import os
from collections.abc import Generator
from datetime import datetime, timezone
from typing import Any

import httpx

from app.collectors.base import (
    Candidate,
    ConfigError,
    RateLimited,
    SchemaChanged,
    SourceUnavailable,
    make_http_client,
    parse_retry_after,
    request_with_retry,
)

GITHUB_ALLOWED_HOSTS = frozenset({"api.github.com", "github.com"})
DEFAULT_API_URL = "https://api.github.com/search/repositories"
DEFAULT_QUERIES = ["drone", "UAV", "quadrotor", "PX4", "ArduPilot", "MAVSDK"]


def _parse_iso_dt(value: Any) -> datetime | None:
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


def _build_query_string(keyword: str, star_threshold: int) -> str:
    kw = keyword.strip()
    if " " in kw and not (kw.startswith('"') and kw.endswith('"')):
        kw = f'"{kw}"'
    return f"{kw} in:name,description stars:>={star_threshold} fork:false archived:false"


def _repo_to_candidate(item: dict[str, Any], keyword: str) -> Candidate | None:
    repo_id = item.get("id")
    if repo_id is None:
        return None
    full_name = str(item.get("full_name") or item.get("name") or "").strip()
    html_url = str(item.get("html_url") or "").strip()
    if not full_name or not html_url:
        return None

    archived = bool(item.get("archived", False))
    if archived:
        return None

    description = str(item.get("description") or "").strip()
    stars_raw = item.get("stargazers_count")
    stars = int(stars_raw) if isinstance(stars_raw, int) else None
    language = str(item["language"]).strip() if item.get("language") else None
    pushed_at_str = item.get("pushed_at") if isinstance(item.get("pushed_at"), str) else None
    created_at_dt = _parse_iso_dt(item.get("created_at"))
    pushed_at_dt = _parse_iso_dt(pushed_at_str)
    year = created_at_dt.year if created_at_dt else (pushed_at_dt.year if pushed_at_dt else None)

    license_val: str | None = None
    lic = item.get("license")
    if isinstance(lic, dict):
        spdx = lic.get("spdx_id")
        name = lic.get("name")
        if isinstance(spdx, str) and spdx.strip() and spdx.strip().upper() != "NOASSERTION":
            license_val = spdx.strip()
        elif isinstance(name, str) and name.strip():
            license_val = name.strip()

    raw_topics = item.get("topics")
    topics: list[str] = []
    if isinstance(raw_topics, list):
        topics = [str(t).strip() for t in raw_topics if str(t).strip()]

    owner = item.get("owner")
    authors: list[str] = []
    if isinstance(owner, dict) and owner.get("login"):
        authors = [str(owner["login"]).strip()]

    return Candidate(
        type="project",
        title=full_name,
        description=description,
        url=html_url,
        source="github",
        source_id=str(repo_id),
        canonical_key=f"github:{repo_id}",
        year=year,
        stars=stars,
        language=language,
        authors=authors,
        venue=None,
        tags=topics,
        license=license_val,
        attribution=f"GitHub ({full_name})",
        metadata={
            "id": repo_id,
            "full_name": full_name,
            "pushed_at": pushed_at_str,
            "archived": archived,
            "topics": topics,
            "query": keyword,
        },
        published_at=created_at_dt,
    )


def fetch_pages(
    config: dict[str, Any],
    client: httpx.Client | None = None,
    *,
    cursor: dict[str, Any] | None = None,
    token: str | None = None,
) -> Generator[tuple[list[Candidate], dict[str, Any], bool], None, None]:
    """Yield (page_candidates, updated_cursor, is_finished) per GitHub search API page."""
    api_url = str(config.get("api_url") or DEFAULT_API_URL).strip()
    queries = config.get("queries")
    if queries is None:
        queries = DEFAULT_QUERIES
    if not isinstance(queries, list) or not queries:
        raise ConfigError("GitHub config 'queries' must be a non-empty list")

    star_threshold = int(config.get("star_threshold", config.get("min_stars", 100)))
    per_page = max(1, min(100, int(config.get("per_page", 50))))
    max_pages = max(1, int(config.get("max_pages", config.get("max_pages_per_query", 2))))
    max_requests = max(1, int(config.get("max_requests_per_run", max_pages * len(queries))))

    eff_token = token if token is not None else (os.environ.get("GITHUB_TOKEN") or "")
    headers: dict[str, str] = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if eff_token.strip():
        headers["Authorization"] = f"Bearer {eff_token.strip()}"

    state = dict(cursor or {})
    start_q_idx = int(state.get("query_index", 0))
    start_page = int(state.get("page", 1))
    if start_q_idx >= len(queries):
        start_q_idx = 0
        start_page = 1

    owns_client = client is None
    http_client = client or make_http_client()
    requests_made = 0
    seen_ids: set[str] = set()

    try:
        for q_idx in range(start_q_idx, len(queries)):
            keyword = str(queries[q_idx]).strip()
            if not keyword:
                continue
            first_page = start_page if q_idx == start_q_idx else 1

            for page in range(first_page, max_pages + 1):
                if requests_made >= max_requests:
                    new_cursor = {"query_index": q_idx, "page": page, "done": False}
                    yield [], new_cursor, False
                    return

                params = {
                    "q": _build_query_string(keyword, star_threshold),
                    "sort": "stars",
                    "order": "desc",
                    "per_page": per_page,
                    "page": page,
                }
                resp = request_with_retry(
                    http_client,
                    "GET",
                    api_url,
                    params=params,
                    headers=headers,
                    allowed_hosts=GITHUB_ALLOWED_HOSTS,
                )
                requests_made += 1

                if resp.status_code != 200:
                    raise SourceUnavailable(f"GitHub search API returned HTTP {resp.status_code}")

                try:
                    data = resp.json()
                except Exception as exc:
                    raise SchemaChanged("GitHub search API returned invalid JSON") from exc

                if not isinstance(data, dict) or not isinstance(data.get("items"), list):
                    raise SchemaChanged("GitHub search API response missing 'items' list")

                items = data["items"]
                page_candidates: list[Candidate] = []
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    cand = _repo_to_candidate(item, keyword)
                    if cand is None or cand.source_id in seen_ids:
                        continue
                    seen_ids.add(cand.source_id)
                    page_candidates.append(cand)

                has_more_pages_for_query = len(items) >= per_page and page < max_pages
                if has_more_pages_for_query:
                    next_q_idx, next_page = q_idx, page + 1
                else:
                    next_q_idx, next_page = q_idx + 1, 1

                finished = next_q_idx >= len(queries)
                new_cursor = {
                    "query_index": 0 if finished else next_q_idx,
                    "page": 1 if finished else next_page,
                    "done": finished,
                }

                yield page_candidates, new_cursor, finished

                if not finished and resp.headers.get("x-ratelimit-remaining") == "0":
                    retry_secs, retry_at = parse_retry_after(resp.headers)
                    raise RateLimited(
                        "GitHub search API rate limit exhausted (X-RateLimit-Remaining=0)",
                        retry_after=retry_secs,
                        retry_after_at=retry_at,
                    )

                if not has_more_pages_for_query:
                    break
    finally:
        if owns_client:
            http_client.close()


def fetch(
    config: dict[str, Any],
    client: httpx.Client | None = None,
    *,
    token: str | None = None,
) -> list[Candidate]:
    """Fetch drone-related GitHub repository candidates using the Search REST API."""
    results: list[Candidate] = []
    for page_candidates, _cursor, _finished in fetch_pages(config, client, token=token):
        results.extend(page_candidates)
    return results
