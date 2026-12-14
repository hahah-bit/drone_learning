from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, File, Header, Query, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.collectors import github, hackertube, openreview, pmlr
from app.collectors.base import CollectorError, ConfigError, upsert_candidates, validate_external_url
from app.collectors.runner import (
    compute_next_run_at,
    compute_scan_fingerprint,
    get_active_run,
    run_collector,
)
from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import ApiError
from app.deps import AuthContext, get_current_user, get_db, get_settings_dep, require_csrf
from app.models import (
    CollectionRun,
    CollectorConfig,
    IdempotencyRequest,
    Resource,
    ResourceSource,
    User,
)
from app.services.audit import record_audit

router = APIRouter(prefix="/api/v1", tags=["admin-resources"])

IDEMPOTENCY_TTL_HOURS = 24
MAX_IMPORT_BYTES = 50 * 1024 * 1024  # 50 MiB


# --- Pydantic Schemas ---


class AdminResourceSourceOut(BaseModel):
    id: str
    source: str
    source_id: str
    canonical_url: str
    license: str | None = None
    attribution: str | None = None
    collected_at: datetime


class AdminResourceItem(BaseModel):
    id: str
    canonical_key: str
    identifier_aliases: list[str] = Field(default_factory=list)
    type: str
    title: str
    description: str
    canonical_url: str
    authors: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    published_year: int | None = None
    published_at: datetime | None = None
    venue: str | None = None
    channel: str | None = None
    stars: int | None = None
    score: float | None = None
    language: str | None = None
    admin_hidden: bool
    admin_title: str | None = None
    admin_description: str | None = None
    admin_tags: list[str] | None = None
    effective_title: str
    effective_description: str
    effective_tags: list[str] = Field(default_factory=list)
    rule_version: str
    matched_terms: list[str] = Field(default_factory=list)
    match_reasons: list[str] = Field(default_factory=list)
    relevance_tier: int
    first_collected_at: datetime
    last_collected_at: datetime
    created_at: datetime
    updated_at: datetime
    sources: list[AdminResourceSourceOut] = Field(default_factory=list)


class AdminResourceListResponse(BaseModel):
    items: list[AdminResourceItem]
    page: int
    page_size: int
    total: int


class AdminResourcePatchRequest(BaseModel):
    admin_hidden: bool | None = None
    admin_title: str | None = None
    admin_description: str | None = None
    admin_tags: list[str] | None = None

    @field_validator("admin_title")
    @classmethod
    def check_admin_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned or len(cleaned) > 500:
            raise ValueError("admin_title must be between 1 and 500 characters")
        return cleaned

    @field_validator("admin_tags")
    @classmethod
    def check_admin_tags(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        if len(v) > 30:
            raise ValueError("at most 30 admin_tags are allowed")
        cleaned: list[str] = []
        for tag in v:
            item = str(tag).strip()
            if not item or len(item) > 64:
                raise ValueError("each tag must be between 1 and 64 characters")
            cleaned.append(item)
        return cleaned


class AdminCollectorConfigOut(BaseModel):
    id: str
    adapter: str
    enabled: bool
    config: dict[str, Any] = Field(default_factory=dict)
    config_version: int
    cursor: dict[str, Any] = Field(default_factory=dict)
    scan_fingerprint: str
    next_run_at: datetime | None = None
    retry_after_at: datetime | None = None
    health: str
    last_success_at: datetime | None = None
    last_error_code: str | None = None
    last_error_message: str | None = None
    created_at: datetime
    updated_at: datetime


class AdminCollectorListResponse(BaseModel):
    items: list[AdminCollectorConfigOut]


class AdminCollectorPatchRequest(BaseModel):
    enabled: bool | None = None
    config: dict[str, Any] | None = None


class CollectionRunOut(BaseModel):
    id: str
    config_id: str
    adapter: str | None = None
    status: str
    outcome: str | None = None
    start_cursor: dict[str, Any] = Field(default_factory=dict)
    end_cursor: dict[str, Any] = Field(default_factory=dict)
    scanned_count: int
    matched_count: int
    created_count: int
    updated_count: int
    skipped_count: int
    started_at: datetime | None = None
    finished_at: datetime | None = None
    error_code: str | None = None
    error_message: str | None = None
    created_at: datetime


class CollectionRunListResponse(BaseModel):
    items: list[CollectionRunOut]
    page: int
    page_size: int
    total: int


# --- Helpers ---


def _is_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _request_hash(payload: dict[str, Any]) -> str:
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _parse_optional_bool(value: str | None, field_name: str) -> bool | None:
    if value is None or not value.strip():
        return None
    low = value.strip().lower()
    if low in {"true", "1", "yes"}:
        return True
    if low in {"false", "0", "no"}:
        return False
    raise ApiError(422, "VALIDATION_ERROR", f"Invalid boolean value for '{field_name}': {value!r}")


def _validate_relevance_config(rel: Any) -> None:
    if not isinstance(rel, dict):
        raise ApiError(422, "VALIDATION_ERROR", "config.relevance must be an object")
    for key in ("strong_terms", "weak_terms", "context_terms", "exclude_terms"):
        if key in rel:
            val = rel[key]
            if not isinstance(val, list) or not all(isinstance(x, str) and x.strip() for x in val):
                raise ApiError(422, "VALIDATION_ERROR", f"config.relevance.{key} must be a list of non-empty strings")


def _validate_adapter_config(adapter: str, config: dict[str, Any]) -> None:
    if not isinstance(config, dict):
        raise ApiError(422, "VALIDATION_ERROR", "config must be a JSON object")

    if "schedule" in config and config["schedule"] not in ("daily", "weekly"):
        raise ApiError(422, "VALIDATION_ERROR", "config.schedule must be 'daily' or 'weekly'")

    if "relevance" in config:
        _validate_relevance_config(config["relevance"])

    try:
        if adapter == "github":
            if "api_url" in config:
                validate_external_url(str(config["api_url"]), allowed_hosts=github.GITHUB_ALLOWED_HOSTS)
            if "queries" in config:
                q = config["queries"]
                if not isinstance(q, list) or not q or not all(isinstance(x, str) and x.strip() for x in q):
                    raise ApiError(422, "VALIDATION_ERROR", "github config.queries must be a non-empty list of strings")
            for k in ("min_stars", "star_threshold"):
                if k in config and (not _is_int(config[k]) or config[k] < 0):
                    raise ApiError(422, "VALIDATION_ERROR", f"github config.{k} must be an integer >= 0")
            if "per_page" in config and (not _is_int(config["per_page"]) or not (1 <= config["per_page"] <= 100)):
                raise ApiError(422, "VALIDATION_ERROR", "github config.per_page must be an integer between 1 and 100")
            for k in ("max_pages", "max_pages_per_query"):
                if k in config and (not _is_int(config[k]) or not (1 <= config[k] <= 10)):
                    raise ApiError(422, "VALIDATION_ERROR", f"github config.{k} must be an integer between 1 and 10")
            if "max_requests_per_run" in config and (
                not _is_int(config["max_requests_per_run"]) or not (1 <= config["max_requests_per_run"] <= 100)
            ):
                raise ApiError(422, "VALIDATION_ERROR", "github config.max_requests_per_run must be between 1 and 100")

        elif adapter == "pmlr":
            if "volumes" in config:
                vols = config["volumes"]
                if not isinstance(vols, list) or not vols:
                    raise ApiError(422, "VALIDATION_ERROR", "pmlr config.volumes must be a non-empty list")
                for entry in vols:
                    if _is_int(entry):
                        if entry not in pmlr.WHITELIST_VOLUMES:
                            raise ApiError(422, "VALIDATION_ERROR", f"pmlr volume {entry} is not whitelisted")
                    elif isinstance(entry, dict):
                        vnum = entry.get("volume")
                        if not _is_int(vnum) or vnum not in pmlr.WHITELIST_VOLUMES:
                            raise ApiError(422, "VALIDATION_ERROR", f"pmlr volume {vnum!r} is not whitelisted")
                        if "url" in entry:
                            validate_external_url(str(entry["url"]), allowed_hosts=pmlr.PMLR_ALLOWED_HOSTS)
                    else:
                        raise ApiError(422, "VALIDATION_ERROR", "invalid pmlr volume entry")
            for k in ("detail_limit", "max_detail_pages_per_run"):
                if k in config and (not _is_int(config[k]) or not (0 <= config[k] <= 500)):
                    raise ApiError(422, "VALIDATION_ERROR", f"pmlr config.{k} must be an integer between 0 and 500")

        elif adapter == "openreview":
            if "api_base_url" in config:
                validate_external_url(str(config["api_base_url"]), allowed_hosts=openreview.OPENREVIEW_ALLOWED_HOSTS)
            if "venues" in config:
                venues = config["venues"]
                if not isinstance(venues, list) or not venues:
                    raise ApiError(422, "VALIDATION_ERROR", "openreview config.venues must be a non-empty list")
                for v in venues:
                    if not isinstance(v, str) or v.strip() not in openreview.WHITELIST_VENUE_SET:
                        raise ApiError(422, "VALIDATION_ERROR", f"openreview venue {v!r} is not whitelisted")
            for k in ("page_size", "limit"):
                if k in config and (not _is_int(config[k]) or not (1 <= config[k] <= 1000)):
                    raise ApiError(422, "VALIDATION_ERROR", f"openreview config.{k} must be between 1 and 1000")
            for k in ("max_pages_per_run", "max_pages"):
                if k in config and (not _is_int(config[k]) or not (1 <= config[k] <= 100)):
                    raise ApiError(422, "VALIDATION_ERROR", f"openreview config.{k} must be between 1 and 100")

        elif adapter == "hackertube":
            for k in ("url", "catalog_url", "source_page", "schema_doc_url"):
                if k in config and config[k]:
                    validate_external_url(str(config[k]), allowed_hosts=hackertube.HACKERTUBE_ALLOWED_HOSTS)
            for k in ("license", "attribution"):
                if k in config and not isinstance(config[k], str):
                    raise ApiError(422, "VALIDATION_ERROR", f"hackertube config.{k} must be a string")
    except ConfigError as exc:
        raise ApiError(422, "VALIDATION_ERROR", str(exc)) from exc


def _to_resource_item(res: Resource, sources: list[ResourceSource]) -> AdminResourceItem:
    return AdminResourceItem(
        id=res.id,
        canonical_key=res.canonical_key,
        identifier_aliases=list(res.identifier_aliases or []),
        type=res.type,
        title=res.title,
        description=res.description,
        canonical_url=res.canonical_url,
        authors=list(res.authors or []),
        tags=list(res.tags or []),
        published_year=res.published_year,
        published_at=res.published_at,
        venue=res.venue,
        channel=res.channel,
        stars=res.stars,
        score=res.score,
        language=res.language,
        admin_hidden=res.admin_hidden,
        admin_title=res.admin_title,
        admin_description=res.admin_description,
        admin_tags=list(res.admin_tags) if res.admin_tags is not None else None,
        effective_title=res.admin_title if res.admin_title is not None else res.title,
        effective_description=res.admin_description if res.admin_description is not None else res.description,
        effective_tags=list(res.admin_tags if res.admin_tags is not None else (res.tags or [])),
        rule_version=res.rule_version,
        matched_terms=list(res.matched_terms or []),
        match_reasons=list(res.match_reasons or []),
        relevance_tier=res.relevance_tier,
        first_collected_at=res.first_collected_at,
        last_collected_at=res.last_collected_at,
        created_at=res.created_at,
        updated_at=res.updated_at,
        sources=[
            AdminResourceSourceOut(
                id=s.id,
                source=s.source,
                source_id=s.source_id,
                canonical_url=s.canonical_url,
                license=s.license,
                attribution=s.attribution,
                collected_at=s.collected_at,
            )
            for s in sources
        ],
    )


def _to_collector_out(cfg: CollectorConfig) -> AdminCollectorConfigOut:
    return AdminCollectorConfigOut(
        id=cfg.id,
        adapter=cfg.adapter,
        enabled=cfg.enabled,
        config=dict(cfg.config or {}),
        config_version=cfg.config_version,
        cursor=dict(cfg.cursor or {}),
        scan_fingerprint=cfg.scan_fingerprint,
        next_run_at=cfg.next_run_at,
        retry_after_at=cfg.retry_after_at,
        health=cfg.health,
        last_success_at=cfg.last_success_at,
        last_error_code=cfg.last_error_code,
        last_error_message=cfg.last_error_message,
        created_at=cfg.created_at,
        updated_at=cfg.updated_at,
    )


def _to_run_out(run: CollectionRun, adapter: str | None = None) -> CollectionRunOut:
    return CollectionRunOut(
        id=run.id,
        config_id=run.config_id,
        adapter=adapter,
        status=run.status,
        outcome=run.outcome,
        start_cursor=dict(run.start_cursor or {}),
        end_cursor=dict(run.end_cursor or {}),
        scanned_count=run.scanned_count,
        matched_count=run.matched_count,
        created_count=run.created_count,
        updated_count=run.updated_count,
        skipped_count=run.skipped_count,
        started_at=run.started_at,
        finished_at=run.finished_at,
        error_code=run.error_code,
        error_message=run.error_message,
        created_at=run.created_at,
    )


def _load_collector_or_404(db: Session, collector_id: str) -> CollectorConfig:
    cfg = db.execute(
        select(CollectorConfig).where(
            or_(CollectorConfig.id == collector_id, CollectorConfig.adapter == collector_id)
        )
    ).scalar_one_or_none()
    if cfg is None:
        raise ApiError(404, "NOT_FOUND", "Collector config not found")
    return cfg


# --- Resource Routes ---


@router.get("/admin/resources", response_model=AdminResourceListResponse)
def list_admin_resources(
    type: str | None = None,
    q: str | None = None,
    hidden: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AdminResourceListResponse:
    stmt = select(Resource)
    if type and type.strip():
        stmt = stmt.where(Resource.type == type.strip())
    hidden_bool = _parse_optional_bool(hidden, "hidden")
    if hidden_bool is not None:
        stmt = stmt.where(Resource.admin_hidden.is_(hidden_bool))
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
    rows = (
        db.execute(
            stmt.order_by(Resource.first_collected_at.desc(), Resource.id.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        .scalars()
        .all()
    )

    res_ids = [r.id for r in rows]
    sources_by_res: dict[str, list[ResourceSource]] = {}
    if res_ids:
        src_rows = (
            db.execute(
                select(ResourceSource)
                .where(ResourceSource.resource_id.in_(res_ids))
                .order_by(ResourceSource.collected_at.desc(), ResourceSource.id.asc())
            )
            .scalars()
            .all()
        )
        for s in src_rows:
            sources_by_res.setdefault(s.resource_id, []).append(s)

    return AdminResourceListResponse(
        items=[_to_resource_item(r, sources_by_res.get(r.id, [])) for r in rows],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.patch("/admin/resources/{resource_id}", response_model=AdminResourceItem)
def patch_admin_resource(
    resource_id: str,
    payload: AdminResourcePatchRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> AdminResourceItem:
    res = db.execute(select(Resource).where(Resource.id == resource_id)).scalar_one_or_none()
    if res is None:
        raise ApiError(404, "NOT_FOUND", "Resource not found")

    provided = payload.model_fields_set
    changes: dict[str, Any] = {}
    if "admin_hidden" in provided and payload.admin_hidden is not None:
        res.admin_hidden = payload.admin_hidden
        changes["admin_hidden"] = payload.admin_hidden
    if "admin_title" in provided:
        res.admin_title = payload.admin_title
        changes["admin_title"] = payload.admin_title
    if "admin_description" in provided:
        res.admin_description = payload.admin_description
        changes["admin_description"] = payload.admin_description
    if "admin_tags" in provided:
        res.admin_tags = payload.admin_tags
        changes["admin_tags"] = payload.admin_tags

    res.updated_at = utcnow()
    record_audit(
        db,
        actor_id=auth.user.id,
        action="resource.update",
        object_type="resource",
        object_id=res.id,
        changes=changes,
    )
    db.commit()

    sources = (
        db.execute(
            select(ResourceSource)
            .where(ResourceSource.resource_id == res.id)
            .order_by(ResourceSource.collected_at.desc(), ResourceSource.id.asc())
        )
        .scalars()
        .all()
    )
    return _to_resource_item(res, list(sources))


# --- Collector Config & Run Routes ---


@router.get("/admin/collectors", response_model=AdminCollectorListResponse)
def list_admin_collectors(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AdminCollectorListResponse:
    rows = db.execute(select(CollectorConfig).order_by(CollectorConfig.adapter.asc())).scalars().all()
    return AdminCollectorListResponse(items=[_to_collector_out(c) for c in rows])


@router.post("/admin/collectors/hackertube/import", response_model=CollectionRunOut)
async def import_hackertube_snapshot(
    file: UploadFile = File(...),
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> CollectionRunOut:
    cfg = db.execute(select(CollectorConfig).where(CollectorConfig.adapter == "hackertube")).scalar_one_or_none()
    if cfg is None:
        raise ApiError(404, "NOT_FOUND", "HackerTube collector config not found")

    active = get_active_run(db, cfg.id)
    if active is not None:
        return _to_run_out(active, adapter=cfg.adapter)

    raw_bytes = await file.read(MAX_IMPORT_BYTES + 1)
    if len(raw_bytes) > MAX_IMPORT_BYTES:
        raise ApiError(413, "PAYLOAD_TOO_LARGE", "Snapshot file exceeds 50 MiB limit")

    try:
        text_content = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ApiError(422, "VALIDATION_ERROR", "Snapshot file must be valid UTF-8 JSONL") from exc

    now = utcnow()
    run = CollectionRun(
        config_id=cfg.id,
        status="running",
        outcome=None,
        start_cursor=dict(cfg.cursor or {}),
        end_cursor=dict(cfg.cursor or {}),
        scanned_count=0,
        matched_count=0,
        created_count=0,
        updated_count=0,
        skipped_count=0,
        started_at=now,
        created_at=now,
    )
    db.add(run)
    db.commit()

    raw_config = dict(cfg.config or {})
    relevance_rules = raw_config.get("relevance") if isinstance(raw_config.get("relevance"), dict) else None

    try:
        candidates = hackertube.import_jsonl(text_content, config=raw_config)
        counts = upsert_candidates(db, candidates, relevance_rules=relevance_rules, now=utcnow())
        finished_at = utcnow()

        run.scanned_count = counts.scanned
        run.matched_count = counts.matched
        run.created_count = counts.created
        run.updated_count = counts.updated
        run.skipped_count = counts.skipped
        run.status = "succeeded"
        if counts.matched == 0:
            run.outcome = "no_match"
        elif counts.created == 0 and counts.updated == 0:
            run.outcome = "unchanged"
        else:
            run.outcome = "completed"
        run.finished_at = finished_at

        content_hash = hashlib.sha256(raw_bytes).hexdigest()
        new_cursor = dict(cfg.cursor or {})
        new_cursor["content_hash"] = content_hash
        new_cursor["done"] = True
        cfg.cursor = new_cursor
        run.end_cursor = dict(new_cursor)

        cfg.health = "ready" if cfg.enabled else "disabled"
        cfg.last_success_at = finished_at
        cfg.last_error_code = None
        cfg.last_error_message = None
        cfg.retry_after_at = None
        cfg.next_run_at = compute_next_run_at(cfg.adapter, raw_config, finished_at)
        cfg.updated_at = finished_at

        record_audit(
            db,
            actor_id=auth.user.id,
            action="collector.hackertube_import",
            object_type="collection_run",
            object_id=run.id,
            changes={
                "filename": file.filename or "",
                "scanned": counts.scanned,
                "matched": counts.matched,
                "created": counts.created,
                "updated": counts.updated,
                "skipped": counts.skipped,
            },
        )
        db.commit()
        return _to_run_out(run, adapter=cfg.adapter)

    except CollectorError as exc:
        finished_at = utcnow()
        run.status = "failed"
        run.outcome = exc.error_code
        run.error_code = exc.error_code
        run.error_message = str(exc)[:1000]
        run.finished_at = finished_at

        cfg.health = exc.health
        cfg.last_error_code = exc.error_code
        cfg.last_error_message = run.error_message
        cfg.updated_at = finished_at
        db.commit()
        raise ApiError(422, exc.error_code.upper(), str(exc)) from exc


@router.get("/admin/collectors/{collector_id}", response_model=AdminCollectorConfigOut)
def get_admin_collector(
    collector_id: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AdminCollectorConfigOut:
    cfg = _load_collector_or_404(db, collector_id)
    return _to_collector_out(cfg)


@router.patch("/admin/collectors/{collector_id}", response_model=AdminCollectorConfigOut)
def patch_admin_collector(
    collector_id: str,
    payload: AdminCollectorPatchRequest,
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
) -> AdminCollectorConfigOut:
    cfg = _load_collector_or_404(db, collector_id)
    provided = payload.model_fields_set
    changes: dict[str, Any] = {}

    if "config" in provided and payload.config is not None:
        merged_config = {**dict(cfg.config or {}), **payload.config}
        _validate_adapter_config(cfg.adapter, merged_config)
        new_fp = compute_scan_fingerprint(merged_config)
        cfg.config = merged_config
        cfg.config_version += 1
        if new_fp != cfg.scan_fingerprint:
            cfg.scan_fingerprint = new_fp
            cfg.cursor = {}
        changes["config_version"] = cfg.config_version

    if "enabled" in provided and payload.enabled is not None:
        cfg.enabled = payload.enabled
        if not payload.enabled:
            cfg.health = "disabled"
        elif cfg.health == "disabled":
            cfg.health = "ready"
        changes["enabled"] = payload.enabled

    cfg.updated_at = utcnow()
    record_audit(
        db,
        actor_id=auth.user.id,
        action="collector.update",
        object_type="collector_config",
        object_id=cfg.id,
        changes=changes,
    )
    db.commit()
    return _to_collector_out(cfg)


@router.post("/admin/collectors/{collector_id}/runs", response_model=CollectionRunOut)
def trigger_collector_run(
    collector_id: str,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    auth: AuthContext = Depends(require_csrf),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings_dep),
) -> CollectionRunOut | JSONResponse:
    cfg = _load_collector_or_404(db, collector_id)
    now = utcnow()
    operation = f"trigger_collector_run:{cfg.id}"
    req_hash = _request_hash({"config_id": cfg.id})

    if idempotency_key:
        existing_idem = db.execute(
            select(IdempotencyRequest).where(
                IdempotencyRequest.actor_id == auth.user.id,
                IdempotencyRequest.operation == operation,
                IdempotencyRequest.key == idempotency_key,
            )
        ).scalar_one_or_none()
        if existing_idem is not None:
            if existing_idem.expires_at > now:
                if existing_idem.request_hash != req_hash:
                    raise ApiError(
                        409,
                        "IDEMPOTENCY_KEY_REUSED",
                        "Idempotency-Key was already used with a different request payload",
                    )
                if existing_idem.response_code is None or existing_idem.response_json is None:
                    raise ApiError(
                        409,
                        "OPERATION_IN_PROGRESS",
                        "Operation with this Idempotency-Key is currently in progress",
                    )
                return JSONResponse(
                    status_code=existing_idem.response_code,
                    content=existing_idem.response_json,
                )
            else:
                db.delete(existing_idem)
                db.flush()

    active = get_active_run(db, cfg.id)
    if active is not None:
        result = _to_run_out(active, adapter=cfg.adapter)
        if idempotency_key:
            db.add(
                IdempotencyRequest(
                    actor_id=auth.user.id,
                    operation=operation,
                    key=idempotency_key,
                    request_hash=req_hash,
                    response_code=200,
                    response_json=result.model_dump(mode="json"),
                    expires_at=now + timedelta(hours=IDEMPOTENCY_TTL_HOURS),
                    created_at=now,
                )
            )
            db.commit()
        return result

    fetchers_map = getattr(request.app.state, "collector_fetchers", None) or {}
    custom_fetcher = fetchers_map.get(cfg.adapter) or fetchers_map.get(cfg.id)

    run = run_collector(db, cfg.id, fetcher=custom_fetcher, settings=settings)
    result = _to_run_out(run, adapter=cfg.adapter)

    record_audit(
        db,
        actor_id=auth.user.id,
        action="collector.run",
        object_type="collection_run",
        object_id=run.id,
        changes={"adapter": cfg.adapter, "status": run.status, "outcome": run.outcome},
    )

    if idempotency_key:
        db.add(
            IdempotencyRequest(
                actor_id=auth.user.id,
                operation=operation,
                key=idempotency_key,
                request_hash=req_hash,
                response_code=200,
                response_json=result.model_dump(mode="json"),
                expires_at=now + timedelta(hours=IDEMPOTENCY_TTL_HOURS),
                created_at=now,
            )
        )

    db.commit()
    return result


@router.get("/admin/collection-runs", response_model=CollectionRunListResponse)
def list_collection_runs(
    config_id: str | None = None,
    adapter: str | None = None,
    status: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CollectionRunListResponse:
    stmt = select(CollectionRun, CollectorConfig.adapter).join(
        CollectorConfig, CollectionRun.config_id == CollectorConfig.id
    )
    if config_id and config_id.strip():
        stmt = stmt.where(CollectionRun.config_id == config_id.strip())
    if adapter and adapter.strip():
        stmt = stmt.where(CollectorConfig.adapter == adapter.strip())
    if status and status.strip():
        stmt = stmt.where(CollectionRun.status == status.strip())

    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.order_by(CollectionRun.created_at.desc(), CollectionRun.id.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    return CollectionRunListResponse(
        items=[_to_run_out(run, adapter=adp) for run, adp in rows],
        page=page,
        page_size=page_size,
        total=total,
    )


@router.get("/admin/collection-runs/{run_id}", response_model=CollectionRunOut)
def get_collection_run(
    run_id: str,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CollectionRunOut:
    row = db.execute(
        select(CollectionRun, CollectorConfig.adapter)
        .join(CollectorConfig, CollectionRun.config_id == CollectorConfig.id)
        .where(CollectionRun.id == run_id)
    ).one_or_none()
    if row is None:
        raise ApiError(404, "NOT_FOUND", "Collection run not found")
    run, adapter = row
    return _to_run_out(run, adapter=adapter)
