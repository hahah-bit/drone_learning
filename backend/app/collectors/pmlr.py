from __future__ import annotations

import hashlib
import re
from collections.abc import Generator
from typing import Any
from urllib.parse import urljoin, urlparse, urlunparse

import httpx
from bs4 import BeautifulSoup

from app.collectors.base import (
    Candidate,
    ConfigError,
    RateLimited,
    SchemaChanged,
    SourceUnavailable,
    make_http_client,
    request_with_retry,
)

PMLR_ALLOWED_HOSTS = frozenset({"proceedings.mlr.press"})

# Verified whitelist per SPEC 9.5
WHITELIST_VOLUMES: dict[int, dict[str, Any]] = {
    235: {"venue": "ICML", "year": 2024, "volume": 235, "url": "https://proceedings.mlr.press/v235/"},
    267: {"venue": "ICML", "year": 2025, "volume": 267, "url": "https://proceedings.mlr.press/v267/"},
    306: {"venue": "ICML", "year": 2026, "volume": 306, "url": "https://proceedings.mlr.press/v306/"},
}

_DOI_RE = re.compile(r"\b(10\.\d{4,9}/[-._;()/:A-Za-z0-9]+)\b")


def normalize_url(url: str) -> str:
    parsed = urlparse(url.strip())
    scheme = parsed.scheme.lower()
    netloc = parsed.netloc.lower()
    path = parsed.path
    if path.endswith("/") and path.count("/") > 1 and ".html" in path:
        path = path.rstrip("/")
    return urlunparse((scheme, netloc, path, "", "", ""))


def normalize_doi(raw: str | None) -> str | None:
    if not raw:
        return None
    s = raw.strip()
    for prefix in ("https://doi.org/", "http://doi.org/", "https://dx.doi.org/", "doi:"):
        if s.lower().startswith(prefix):
            s = s[len(prefix) :].strip()
    m = _DOI_RE.search(s)
    if not m:
        return None
    return m.group(1).rstrip(".,;)").lower()


def _resolve_volumes(config: dict[str, Any]) -> list[dict[str, Any]]:
    raw = config.get("volumes")
    if raw is None:
        return [dict(v) for v in WHITELIST_VOLUMES.values()]
    if not isinstance(raw, list) or not raw:
        raise ConfigError("PMLR config 'volumes' must be a non-empty list")

    resolved: list[dict[str, Any]] = []
    for entry in raw:
        if isinstance(entry, int):
            if entry not in WHITELIST_VOLUMES:
                raise ConfigError(f"PMLR volume {entry} is not in whitelist {sorted(WHITELIST_VOLUMES)}")
            resolved.append(dict(WHITELIST_VOLUMES[entry]))
        elif isinstance(entry, dict):
            vol_num = entry.get("volume")
            if not isinstance(vol_num, int) or vol_num not in WHITELIST_VOLUMES:
                raise ConfigError(f"PMLR volume {vol_num!r} is not in whitelist {sorted(WHITELIST_VOLUMES)}")
            base = dict(WHITELIST_VOLUMES[vol_num])
            if entry.get("url"):
                base["url"] = str(entry["url"]).strip()
            if entry.get("venue"):
                base["venue"] = str(entry["venue"]).strip()
            if isinstance(entry.get("year"), int):
                base["year"] = entry["year"]
            resolved.append(base)
        else:
            raise ConfigError(f"Invalid PMLR volume entry: {entry!r}")
    return resolved


def _split_authors(raw: str) -> list[str]:
    cleaned = raw.replace("\xa0", " ").strip()
    if not cleaned:
        return []
    parts = re.split(r",\s*|\s+and\s+", cleaned)
    return [p.strip() for p in parts if p.strip()]


def parse_volume_index(html: str, volume_url: str) -> list[dict[str, Any]]:
    """Parse PMLR volume directory HTML into raw paper entries."""
    soup = BeautifulSoup(html, "html.parser")
    paper_blocks = soup.select("div.paper")
    entries: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    for block in paper_blocks:
        title_el = block.select_one("p.title, .title, h3, h4")
        title = title_el.get_text(" ", strip=True) if title_el else ""
        if not title:
            continue

        authors_el = block.select_one("span.authors, .authors")
        authors = _split_authors(authors_el.get_text(" ", strip=True)) if authors_el else []

        abstract_el = block.select_one("div.abstract, p.abstract, .abstract")
        abstract = abstract_el.get_text(" ", strip=True) if abstract_el else ""

        detail_url: str | None = None
        links = block.select("a[href]")
        # Prefer explicit 'abs' / 'abstract' / 'details' link, otherwise first non-PDF .html link
        for a in links:
            href = str(a.get("href") or "").strip()
            text = a.get_text(" ", strip=True).lower()
            if not href or href.lower().endswith(".pdf"):
                continue
            if text in {"abs", "abstract", "details", "paper"}:
                detail_url = normalize_url(urljoin(volume_url, href))
                break
        if detail_url is None:
            for a in links:
                href = str(a.get("href") or "").strip()
                if href and ".html" in href.lower() and not href.lower().endswith(".pdf"):
                    detail_url = normalize_url(urljoin(volume_url, href))
                    break

        if not detail_url or detail_url in seen_urls:
            continue
        seen_urls.add(detail_url)

        entries.append(
            {
                "title": title,
                "authors": authors,
                "abstract": abstract,
                "detail_url": detail_url,
            }
        )

    return entries


def parse_detail_page(html: str) -> dict[str, Any]:
    """Extract abstract, DOI, and authors from a PMLR paper detail page."""
    soup = BeautifulSoup(html, "html.parser")

    abstract = ""
    abs_el = soup.select_one("div#abstract, div.abstract, p.abstract, .abstract")
    if abs_el:
        abstract = abs_el.get_text(" ", strip=True)
    if not abstract:
        meta_abs = soup.find("meta", attrs={"name": "citation_abstract"})
        if meta_abs and meta_abs.get("content"):
            abstract = str(meta_abs["content"]).strip()

    doi: str | None = None
    meta_doi = soup.find("meta", attrs={"name": "citation_doi"})
    if meta_doi and meta_doi.get("content"):
        doi = normalize_doi(str(meta_doi["content"]))
    if doi is None:
        for a in soup.select("a[href*='doi.org']"):
            doi = normalize_doi(str(a.get("href") or ""))
            if doi:
                break

    meta_authors = [
        str(m["content"]).strip()
        for m in soup.find_all("meta", attrs={"name": "citation_author"})
        if m.get("content") and str(m["content"]).strip()
    ]

    return {
        "abstract": abstract,
        "doi": doi,
        "authors": meta_authors,
    }


def _entry_to_candidate(
    entry: dict[str, Any],
    *,
    vol_info: dict[str, Any],
    abstract: str,
    doi: str | None,
    authors: list[str],
) -> Candidate:
    detail_url = entry["detail_url"]
    vol_num = int(vol_info["volume"])
    venue_name = str(vol_info["venue"])
    year = int(vol_info["year"])

    if doi:
        canonical_key = f"doi:{doi}"
        aliases = [f"pmlr:{detail_url}"]
    else:
        canonical_key = f"pmlr:{detail_url}"
        aliases = []

    return Candidate(
        type="paper",
        title=entry["title"],
        description=abstract,
        url=detail_url,
        source="pmlr",
        source_id=detail_url,
        canonical_key=canonical_key,
        year=year,
        stars=None,
        language=None,
        authors=authors,
        venue=f"{venue_name} {year}",
        tags=[venue_name, f"PMLR v{vol_num}"],
        license=None,
        attribution=f"PMLR Volume {vol_num} ({venue_name} {year})",
        metadata={
            "volume": vol_num,
            "venue": venue_name,
            "year": year,
            "doi": doi,
            "volume_url": vol_info["url"],
        },
        identifier_aliases=aliases,
    )


def fetch_pages(
    config: dict[str, Any],
    client: httpx.Client | None = None,
    *,
    cursor: dict[str, Any] | None = None,
) -> Generator[tuple[list[Candidate], dict[str, Any], bool], None, None]:
    """Yield (batch_candidates, updated_cursor, is_finished) across whitelisted PMLR volumes."""
    volumes = _resolve_volumes(config)
    detail_limit = max(0, int(config.get("detail_limit", config.get("max_detail_pages_per_run", 100))))
    fetch_details = bool(config.get("fetch_details", True))

    state: dict[str, Any] = dict(cursor or {})
    vol_cursors: dict[str, Any] = dict(state.get("volumes") or {})
    details_fetched = 0
    budget_hit = False

    owns_client = client is None
    http_client = client or make_http_client()

    try:
        for v_idx, vol_info in enumerate(volumes):
            vol_key = str(vol_info["volume"])
            vol_url = str(vol_info["url"])
            v_state = dict(vol_cursors.get(vol_key) or {})

            resp = request_with_retry(
                http_client,
                "GET",
                vol_url,
                allowed_hosts=PMLR_ALLOWED_HOSTS,
            )
            if resp.status_code != 200:
                raise SourceUnavailable(f"PMLR volume v{vol_key} returned HTTP {resp.status_code}")

            html = resp.text
            index_hash = hashlib.sha256(html.encode("utf-8", errors="ignore")).hexdigest()
            entries = parse_volume_index(html, vol_url)
            if not entries and "<html" not in html.lower() and "<div" not in html.lower():
                raise SchemaChanged(f"PMLR volume v{vol_key} did not return parseable HTML")

            prev_hash = v_state.get("index_hash")
            prev_done = bool(v_state.get("done", False))
            start_offset = int(v_state.get("offset", 0))
            if prev_hash != index_hash:
                # Index changed -> re-scan from start
                start_offset = 0
                prev_done = False

            if prev_done and prev_hash == index_hash:
                # Volume fully processed and catalog unchanged
                vol_cursors[vol_key] = {
                    "index_hash": index_hash,
                    "offset": len(entries),
                    "done": True,
                }
                continue

            batch: list[Candidate] = []
            next_offset = start_offset

            for idx in range(start_offset, len(entries)):
                entry = entries[idx]
                abstract = entry["abstract"]
                authors = list(entry["authors"])
                doi: str | None = None

                needs_detail = fetch_details and (not abstract or not authors)
                if needs_detail:
                    if details_fetched >= detail_limit:
                        budget_hit = True
                        break
                    try:
                        d_resp = request_with_retry(
                            http_client,
                            "GET",
                            entry["detail_url"],
                            allowed_hosts=PMLR_ALLOWED_HOSTS,
                        )
                        details_fetched += 1
                        if d_resp.status_code == 200:
                            parsed = parse_detail_page(d_resp.text)
                            if parsed["abstract"]:
                                abstract = parsed["abstract"]
                            if parsed["doi"]:
                                doi = parsed["doi"]
                            if not authors and parsed["authors"]:
                                authors = parsed["authors"]
                    except RateLimited:
                        # Save progress before propagating rate limit
                        vol_cursors[vol_key] = {
                            "index_hash": index_hash,
                            "offset": next_offset,
                            "done": False,
                        }
                        if batch:
                            yield batch, {"volumes": dict(vol_cursors), "done": False}, False
                        raise
                    except SourceUnavailable:
                        # Missing/unavailable single detail page should not abort the whole volume
                        details_fetched += 1

                batch.append(
                    _entry_to_candidate(
                        entry,
                        vol_info=vol_info,
                        abstract=abstract,
                        doi=doi,
                        authors=authors,
                    )
                )
                next_offset = idx + 1

            vol_done = next_offset >= len(entries)
            vol_cursors[vol_key] = {
                "index_hash": index_hash,
                "offset": next_offset,
                "done": vol_done,
            }

            all_done = (not budget_hit) and vol_done and (v_idx == len(volumes) - 1)
            yield batch, {"volumes": dict(vol_cursors), "done": all_done}, all_done

            if budget_hit:
                return
    finally:
        if owns_client:
            http_client.close()


def fetch(
    config: dict[str, Any],
    client: httpx.Client | None = None,
) -> list[Candidate]:
    """Fetch paper candidates from whitelisted PMLR volumes."""
    results: list[Candidate] = []
    for batch, _cursor, _done in fetch_pages(config, client):
        results.extend(batch)
    return results
