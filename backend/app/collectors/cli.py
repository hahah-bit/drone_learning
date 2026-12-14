from __future__ import annotations

import argparse
import sys

from sqlalchemy import select

from app.collectors.base import CollectorError
from app.collectors.runner import run_collector
from app.core.config import get_settings
from app.core.db import make_session_factory
from app.models import CollectorConfig


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run a single drone resource collector source.")
    parser.add_argument(
        "source",
        help="Collector adapter name (github, pmlr, openreview, hackertube) or 'all'",
    )
    args = parser.parse_args(argv)
    source = args.source.strip().lower()
    valid_sources = {"github", "pmlr", "openreview", "hackertube", "all"}
    if source not in valid_sources:
        print(f"Unknown collector source: {source}", file=sys.stderr)
        return 2

    settings = get_settings()
    engine, session_factory = make_session_factory(settings.database_url)
    exit_code = 0

    try:
        with session_factory() as db:
            if source == "all":
                configs = (
                    db.execute(
                        select(CollectorConfig)
                        .where(CollectorConfig.enabled.is_(True))
                        .order_by(CollectorConfig.adapter.asc())
                    )
                    .scalars()
                    .all()
                )
                if not configs:
                    print("No enabled collectors configured.", file=sys.stderr)
                    return 1
            else:
                cfg = db.execute(
                    select(CollectorConfig).where(CollectorConfig.adapter == source)
                ).scalar_one_or_none()
                if cfg is None:
                    print(f"Unknown collector source: {source}", file=sys.stderr)
                    return 2
                configs = [cfg]

            for cfg in configs:
                try:
                    run = run_collector(db, cfg.id, settings=settings)
                except CollectorError as exc:
                    print(f"[{cfg.adapter}] error: {exc}", file=sys.stderr)
                    exit_code = 1
                    continue

                print(
                    f"[{cfg.adapter}] run_id={run.id} status={run.status} outcome={run.outcome} "
                    f"scanned={run.scanned_count} matched={run.matched_count} "
                    f"created={run.created_count} updated={run.updated_count} skipped={run.skipped_count}"
                )
                if run.error_code or run.error_message:
                    print(f"[{cfg.adapter}] error_code={run.error_code} message={run.error_message}", file=sys.stderr)
                if run.status == "failed":
                    exit_code = 1
    finally:
        engine.dispose()

    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
