from __future__ import annotations

import logging
import signal
import sys
import threading
import time
from typing import Any

from sqlalchemy import Connection, Engine, or_, select, text
from sqlalchemy.orm import Session

from app.collectors.runner import FetcherFn, run_collector
from app.core.config import Settings, get_settings
from app.core.db import make_session_factory, utcnow
from app.models import CollectionRun, CollectorConfig

logger = logging.getLogger(__name__)

# Dedicated 64-bit PostgreSQL advisory lock key for single-instance collector worker
WORKER_ADVISORY_LOCK_KEY = 421908374123456
DEFAULT_POLL_INTERVAL_SECONDS = 30.0


def acquire_advisory_lock(engine: Engine) -> tuple[bool, Connection | None]:
    """Acquire a session-level PostgreSQL advisory lock on a dedicated connection.

    On SQLite (local dev/tests), skips advisory lock and returns (True, None).
    On PostgreSQL, keeps the connection open for the full worker lifetime per SPEC 9.8.
    """
    if engine.dialect.name != "postgresql":
        logger.info("Non-PostgreSQL dialect (%s): skipping advisory lock (single-process mode)", engine.dialect.name)
        return True, None

    conn = engine.connect()
    try:
        acquired = bool(
            conn.execute(
                text("SELECT pg_try_advisory_lock(:lock_key)"),
                {"lock_key": WORKER_ADVISORY_LOCK_KEY},
            ).scalar_one()
        )
    except Exception:
        conn.close()
        raise

    if not acquired:
        conn.close()
        return False, None

    return True, conn


def is_lock_connection_alive(lock_conn: Connection | None) -> bool:
    if lock_conn is None:
        return True
    try:
        lock_conn.execute(text("SELECT 1"))
        return True
    except Exception:
        logger.error("Worker advisory lock connection lost; stopping immediately")
        return False


def release_advisory_lock(lock_conn: Connection | None) -> None:
    if lock_conn is None:
        return
    try:
        lock_conn.execute(
            text("SELECT pg_advisory_unlock(:lock_key)"),
            {"lock_key": WORKER_ADVISORY_LOCK_KEY},
        )
    except Exception:
        pass
    finally:
        try:
            lock_conn.close()
        except Exception:
            pass


def recover_interrupted_runs(db: Session) -> int:
    """Mark any leftover 'running' CollectionRuns as failed(interrupted) and schedule resume."""
    now = utcnow()
    stale_runs = (
        db.execute(select(CollectionRun).where(CollectionRun.status == "running"))
        .scalars()
        .all()
    )
    if not stale_runs:
        return 0

    affected_config_ids: set[str] = set()
    for run in stale_runs:
        run.status = "failed"
        run.outcome = "interrupted"
        run.error_code = "interrupted"
        run.error_message = "Worker restarted while collection run was in progress"
        run.finished_at = now
        affected_config_ids.add(run.config_id)

    if affected_config_ids:
        configs = (
            db.execute(select(CollectorConfig).where(CollectorConfig.id.in_(affected_config_ids)))
            .scalars()
            .all()
        )
        for cfg in configs:
            if cfg.enabled:
                cfg.next_run_at = now
                cfg.updated_at = now

    db.commit()
    logger.warning("Recovered %d interrupted collection run(s)", len(stale_runs))
    return len(stale_runs)


def run_due_collectors(
    db: Session,
    *,
    settings: Settings | None = None,
    fetchers: dict[str, FetcherFn] | None = None,
) -> list[CollectionRun]:
    """Execute all enabled collectors whose next_run_at (and retry_after_at) is due."""
    now = utcnow()
    due_configs = (
        db.execute(
            select(CollectorConfig)
            .where(
                CollectorConfig.enabled.is_(True),
                or_(CollectorConfig.next_run_at.is_(None), CollectorConfig.next_run_at <= now),
                or_(CollectorConfig.retry_after_at.is_(None), CollectorConfig.retry_after_at <= now),
            )
            .order_by(CollectorConfig.adapter.asc())
        )
        .scalars()
        .all()
    )

    runs: list[CollectionRun] = []
    fetcher_map = fetchers or {}
    for cfg in due_configs:
        try:
            custom_fetcher = fetcher_map.get(cfg.adapter) or fetcher_map.get(cfg.id)
            run = run_collector(db, cfg.id, fetcher=custom_fetcher, settings=settings)
            runs.append(run)
        except Exception:
            logger.exception("Unhandled error running due collector %s; continuing to next source", cfg.adapter)
            db.rollback()
    return runs


def run_worker(
    *,
    settings: Settings | None = None,
    poll_interval: float = DEFAULT_POLL_INTERVAL_SECONDS,
    max_iterations: int | None = None,
    fetchers: dict[str, FetcherFn] | None = None,
    stop_event: threading.Event | None = None,
) -> int:
    """Run the single-instance collector worker loop."""
    eff_settings = settings or get_settings()
    logging.basicConfig(
        level=getattr(logging, eff_settings.log_level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )

    if not eff_settings.collector_enabled:
        logger.info("COLLECTOR_ENABLED=false; collector worker exiting cleanly.")
        return 0

    engine, session_factory = make_session_factory(eff_settings.database_url)
    lock_conn: Connection | None = None
    stopper = stop_event or threading.Event()

    if threading.current_thread() is threading.main_thread():
        def _handle_signal(_signum: int, _frame: Any) -> None:
            logger.info("Shutdown signal received; stopping worker loop")
            stopper.set()

        signal.signal(signal.SIGTERM, _handle_signal)
        signal.signal(signal.SIGINT, _handle_signal)

    try:
        acquired, lock_conn = acquire_advisory_lock(engine)
        if not acquired:
            logger.info("Another worker instance already holds the advisory lock; exiting.")
            return 0

        with session_factory() as db:
            recover_interrupted_runs(db)

        iterations = 0
        while not stopper.is_set():
            if not is_lock_connection_alive(lock_conn):
                return 1

            with session_factory() as db:
                run_due_collectors(db, settings=eff_settings, fetchers=fetchers)

            iterations += 1
            if max_iterations is not None and iterations >= max_iterations:
                break

            stopper.wait(timeout=max(0.1, poll_interval))

        return 0
    finally:
        release_advisory_lock(lock_conn)
        engine.dispose()


def main() -> int:
    return run_worker()


if __name__ == "__main__":
    raise SystemExit(main())
