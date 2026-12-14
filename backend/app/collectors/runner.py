from __future__ import annotations

import hashlib
import json
import logging
import time
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.collectors import github, hackertube, openreview, pmlr
from app.collectors.base import (
    Candidate,
    CollectorError,
    ConfigError,
    RateLimited,
    UpsertCounts,
    upsert_candidates,
)
from app.core.config import Settings, get_settings
from app.core.db import utcnow
from app.models import CollectionRun, CollectorConfig

logger = logging.getLogger(__name__)

DEFAULT_MAX_RUNTIME_SECONDS = 20 * 60  # 20 minutes per SPEC 9.8
BUDGET_RESUME_MINUTES = 5
DEFAULT_RATE_LIMIT_RETRY_SECONDS = 15 * 60

DAILY_ADAPTERS = frozenset({"github", "hackertube"})
WEEKLY_ADAPTERS = frozenset({"pmlr", "openreview"})

FetcherFn = Callable[[dict[str, Any], httpx.Client | None], list[Candidate]]


def compute_scan_fingerprint(config: dict[str, Any]) -> str:
    raw = json.dumps(config or {}, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def compute_next_run_at(adapter: str, config: dict[str, Any] | None, now: datetime) -> datetime:
    schedule = str((config or {}).get("schedule") or "").strip().lower()
    if schedule == "daily":
        return now + timedelta(days=1)
    if schedule == "weekly":
        return now + timedelta(days=7)
    if adapter in DAILY_ADAPTERS:
        return now + timedelta(days=1)
    if adapter in WEEKLY_ADAPTERS:
        return now + timedelta(days=7)
    return now + timedelta(days=1)


def get_active_run(db: Session, config_id: str) -> CollectionRun | None:
    return db.execute(
        select(CollectionRun)
        .where(
            CollectionRun.config_id == config_id,
            CollectionRun.status.in_(("queued", "running")),
        )
        .order_by(CollectionRun.created_at.desc())
    ).scalar_one_or_none()


def _load_config_or_raise(db: Session, config_id: str) -> CollectorConfig:
    cfg = db.execute(select(CollectorConfig).where(CollectorConfig.id == config_id)).scalar_one_or_none()
    if cfg is None:
        raise ConfigError(f"CollectorConfig not found: {config_id}")
    return cfg


def _apply_counts(run: CollectionRun, counts: UpsertCounts) -> None:
    run.scanned_count += counts.scanned
    run.matched_count += counts.matched
    run.created_count += counts.created
    run.updated_count += counts.updated
    run.skipped_count += counts.skipped


def _sanitize_error_message(exc: Exception) -> str:
    msg = str(exc).strip() or type(exc).__name__
    return msg[:1000]


def run_collector(
    db: Session,
    config_id: str,
    *,
    fetcher: FetcherFn | None = None,
    client: httpx.Client | None = None,
    settings: Settings | None = None,
    max_runtime_seconds: int = DEFAULT_MAX_RUNTIME_SECONDS,
) -> CollectionRun:
    """Execute one collection run synchronously for a CollectorConfig.

    - If a queued/running CollectionRun already exists for config_id, returns it directly.
    - Commits upsert + cursor progress page-by-page for built-in paginated adapters.
    - Never deletes existing resources on error and never leaks tokens.
    """
    cfg = _load_config_or_raise(db, config_id)

    active = get_active_run(db, cfg.id)
    if active is not None:
        return active

    now = utcnow()
    eff_settings = settings or get_settings()
    raw_config = dict(cfg.config or {})
    relevance_rules = raw_config.get("relevance") if isinstance(raw_config.get("relevance"), dict) else None

    # Reset cursor if config fingerprint changed (SPEC 9.8)
    new_fp = compute_scan_fingerprint(raw_config)
    if cfg.scan_fingerprint != new_fp:
        cfg.cursor = {}
        cfg.scan_fingerprint = new_fp

    start_cursor = dict(cfg.cursor or {})
    run = CollectionRun(
        config_id=cfg.id,
        status="running",
        outcome=None,
        start_cursor=start_cursor,
        end_cursor=dict(start_cursor),
        scanned_count=0,
        matched_count=0,
        created_count=0,
        updated_count=0,
        skipped_count=0,
        started_at=now,
        finished_at=None,
        error_code=None,
        error_message=None,
        created_at=now,
    )
    db.add(run)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing_active = get_active_run(db, cfg.id)
        if existing_active is not None:
            return existing_active
        raise

    start_mono = time.monotonic()
    done = True
    unchanged_by_source = False

    try:
        if fetcher is not None:
            candidates = fetcher(raw_config, client)
            counts = upsert_candidates(db, candidates, relevance_rules=relevance_rules, now=utcnow())
            _apply_counts(run, counts)
            run.end_cursor = dict(cfg.cursor or {})
            db.commit()
        elif cfg.adapter == "github":
            done = False
            saw_any_page = False
            for page_cands, new_cursor, page_done in github.fetch_pages(
                raw_config,
                client,
                cursor=dict(cfg.cursor or {}),
                token=eff_settings.github_token,
            ):
                saw_any_page = True
                counts = upsert_candidates(db, page_cands, relevance_rules=relevance_rules, now=utcnow())
                _apply_counts(run, counts)
                cfg.cursor = dict(new_cursor)
                run.end_cursor = dict(new_cursor)
                done = page_done
                db.commit()
                if not done and (time.monotonic() - start_mono) >= max_runtime_seconds:
                    break
            if not saw_any_page:
                done = True
        elif cfg.adapter == "pmlr":
            done = False
            saw_any_page = False
            for page_cands, new_cursor, page_done in pmlr.fetch_pages(
                raw_config,
                client,
                cursor=dict(cfg.cursor or {}),
            ):
                saw_any_page = True
                counts = upsert_candidates(db, page_cands, relevance_rules=relevance_rules, now=utcnow())
                _apply_counts(run, counts)
                cfg.cursor = dict(new_cursor)
                run.end_cursor = dict(new_cursor)
                done = page_done
                db.commit()
                if not done and (time.monotonic() - start_mono) >= max_runtime_seconds:
                    break
            if not saw_any_page:
                done = True
                unchanged_by_source = True
        elif cfg.adapter == "openreview":
            done = False
            saw_any_page = False
            for page_cands, new_cursor, page_done in openreview.fetch_pages(
                raw_config,
                client,
                cursor=dict(cfg.cursor or {}),
            ):
                saw_any_page = True
                counts = upsert_candidates(db, page_cands, relevance_rules=relevance_rules, now=utcnow())
                _apply_counts(run, counts)
                cfg.cursor = dict(new_cursor)
                run.end_cursor = dict(new_cursor)
                done = page_done
                db.commit()
                if not done and (time.monotonic() - start_mono) >= max_runtime_seconds:
                    break
            if not saw_any_page:
                done = True
        elif cfg.adapter == "hackertube":
            candidates, new_cursor, unchanged_by_source = hackertube.fetch_with_meta(
                raw_config,
                client,
                cursor=dict(cfg.cursor or {}),
            )
            if not unchanged_by_source:
                counts = upsert_candidates(db, candidates, relevance_rules=relevance_rules, now=utcnow())
                _apply_counts(run, counts)
            cfg.cursor = dict(new_cursor)
            run.end_cursor = dict(new_cursor)
            done = True
            db.commit()
        else:
            raise ConfigError(f"Unsupported collector adapter: {cfg.adapter}")

        finished_at = utcnow()
        if not done:
            run.status = "partial"
            run.outcome = "budget_exhausted"
            cfg.next_run_at = finished_at + timedelta(minutes=BUDGET_RESUME_MINUTES)
        else:
            run.status = "succeeded"
            if unchanged_by_source or (
                run.matched_count > 0 and run.created_count == 0 and run.updated_count == 0
            ):
                run.outcome = "unchanged"
            elif run.matched_count == 0:
                run.outcome = "no_match"
            else:
                run.outcome = "completed"
            cfg.next_run_at = compute_next_run_at(cfg.adapter, raw_config, finished_at)

        cfg.health = "ready" if cfg.enabled else "disabled"
        cfg.last_success_at = finished_at
        cfg.last_error_code = None
        cfg.last_error_message = None
        cfg.retry_after_at = None
        cfg.updated_at = finished_at
        run.end_cursor = dict(cfg.cursor or {})
        run.finished_at = finished_at
        db.commit()
        return run

    except RateLimited as exc:
        finished_at = utcnow()
        retry_at = exc.retry_after_at or (
            finished_at + timedelta(seconds=exc.retry_after or DEFAULT_RATE_LIMIT_RETRY_SECONDS)
        )
        has_partial = run.created_count > 0 or run.updated_count > 0 or run.scanned_count > 0
        run.status = "partial" if has_partial else "failed"
        run.outcome = "rate_limited"
        run.error_code = "rate_limited"
        run.error_message = _sanitize_error_message(exc)
        run.end_cursor = dict(cfg.cursor or {})
        run.finished_at = finished_at

        cfg.health = "rate_limited"
        cfg.retry_after_at = retry_at
        cfg.next_run_at = retry_at
        cfg.last_error_code = "rate_limited"
        cfg.last_error_message = run.error_message
        cfg.updated_at = finished_at
        db.commit()
        logger.warning("Collector %s rate limited until %s", cfg.adapter, retry_at.isoformat())
        return run

    except CollectorError as exc:
        finished_at = utcnow()
        has_partial = run.created_count > 0 or run.updated_count > 0
        run.status = "partial" if has_partial else "failed"
        run.outcome = exc.error_code
        run.error_code = exc.error_code
        run.error_message = _sanitize_error_message(exc)
        run.end_cursor = dict(cfg.cursor or {})
        run.finished_at = finished_at

        cfg.health = exc.health
        cfg.last_error_code = exc.error_code
        cfg.last_error_message = run.error_message
        cfg.next_run_at = compute_next_run_at(cfg.adapter, raw_config, finished_at)
        cfg.updated_at = finished_at
        db.commit()
        logger.warning("Collector %s failed with %s: %s", cfg.adapter, exc.error_code, run.error_message)
        return run

    except Exception as exc:
        db.rollback()
        finished_at = utcnow()
        run_ref = db.execute(select(CollectionRun).where(CollectionRun.id == run.id)).scalar_one()
        cfg_ref = db.execute(select(CollectorConfig).where(CollectorConfig.id == cfg.id)).scalar_one()
        msg = f"{type(exc).__name__}: {_sanitize_error_message(exc)}"[:1000]
        run_ref.status = "failed"
        run_ref.outcome = "unexpected_error"
        run_ref.error_code = "unexpected_error"
        run_ref.error_message = msg
        run_ref.finished_at = finished_at

        cfg_ref.health = "source_unavailable"
        cfg_ref.last_error_code = "unexpected_error"
        cfg_ref.last_error_message = msg
        cfg_ref.next_run_at = compute_next_run_at(cfg_ref.adapter, raw_config, finished_at)
        cfg_ref.updated_at = finished_at
        db.commit()
        logger.exception("Collector %s encountered unexpected error", cfg_ref.adapter)
        return run_ref


def run_collector_by_adapter(
    db: Session,
    adapter: str,
    *,
    fetcher: FetcherFn | None = None,
    client: httpx.Client | None = None,
    settings: Settings | None = None,
) -> CollectionRun:
    cfg = db.execute(select(CollectorConfig).where(CollectorConfig.adapter == adapter)).scalar_one_or_none()
    if cfg is None:
        raise ConfigError(f"CollectorConfig not found for adapter: {adapter}")
    return run_collector(db, cfg.id, fetcher=fetcher, client=client, settings=settings)
