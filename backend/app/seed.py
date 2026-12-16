from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.db import make_session_factory, utcnow
from app.core.security import hash_password
from app.deps import GATEWAY_USERNAME, get_or_create_gateway_user
from app.models import (
    Board,
    Chapter,
    CollectorConfig,
    Course,
    SiteSetting,
    User,
)


class SeedError(RuntimeError):
    pass


@dataclass(frozen=True)
class DemoBook:
    slug: str
    name: str
    chapter: str
    description: str
    tags: tuple[str, ...]


# The book names match the legacy root chapters and the demo documents' topic keys.
DRONE_TOPIC = "从 0 到 1 无人机"
DEMO_BOOKS = (
    DemoBook("drone-from-zero", "认识无人机", "结构、原理与选型",
             "从四旋翼的结构与飞行原理入手，了解不同部件如何协同工作。", (DRONE_TOPIC, "入门基础", "硬件")),
    DemoBook("drone-hardware", "硬件组装", "机架、动力与电源",
             "认识机架与动力系统，结合整机组装笔记理解各部件之间的关系。", (DRONE_TOPIC, "硬件", "实践")),
    DemoBook("drone-firmware", "飞控与固件", "PX4 与地面站",
             "了解 PX4 固件与地面站的关系，查阅配置说明和问题记录。", (DRONE_TOPIC, "PX4", "硬件")),
    DemoBook("drone-simulation", "仿真与调试", "Gazebo 仿真环境",
             "在虚拟环境中学习 PX4 仿真、调试与日志分析。", (DRONE_TOPIC, "PX4", "仿真")),
    DemoBook("drone-flight", "飞行测试", "检查单与测试记录",
             "查阅测试前的检查单与飞行记录，了解常见问题和复盘方法。", (DRONE_TOPIC, "实践", "安全")),
)


def ensure_demo_books(db: Session, now: datetime) -> tuple[dict[str, Chapter], int]:
    """Create the demo shelf only on first setup. Never restore removed or renamed chapters on restart."""
    if db.scalar(select(Course.id).limit(1)) is not None:
        rows = db.execute(
            select(Course.slug, Chapter).join(Chapter, Chapter.course_id == Course.id)
            .where(Course.deleted_at.is_(None), Chapter.deleted_at.is_(None), Chapter.parent_id.is_(None))
        )
        by_key = {(slug, ch.title): ch for slug, ch in rows}
        return {
            book.name: by_key[(book.slug, book.chapter)] for book in DEMO_BOOKS
            if (book.slug, book.chapter) in by_key
        }, 0

    chapters = {}
    for index, book in enumerate(DEMO_BOOKS, 1):
        course = Course(name=book.name, slug=book.slug, description=book.description, tags=list(book.tags),
                        sort_order=index * 10, created_at=now, updated_at=now)
        chapter = Chapter(course=course, title=book.chapter, sort_order=index * 10, created_at=now, updated_at=now)
        db.add(chapter)
        chapters[book.name] = chapter
    db.flush()
    return chapters, len(chapters)

DEFAULT_BOARD_NAME = "无人机项目"

DEFAULT_RELEVANCE_RULES: dict[str, Any] = {
    "rule_version": "keyword_v1",
    "strong_terms": [
        "无人机",
        "quadrotor",
        "quadcopter",
        "multirotor",
        "unmanned aerial",
        "aerial robotics",
        "PX4",
        "ArduPilot",
        "MAVLink",
        "MAVSDK",
    ],
    "weak_terms": ["drone", "UAV", "UAS"],
    "context_terms": [
        "aerial",
        "flight",
        "autopilot",
        "swarm",
        "navigation",
        "飞行",
        "飞控",
    ],
    "exclude_terms": [
        "Drone CI",
        "continuous integration",
        "CI/CD runner",
    ],
}

DEFAULT_COLLECTOR_CONFIGS: dict[str, dict[str, Any]] = {
    "hackertube": {
        "source_page": "https://hackertube.org/data",
        "catalog_url": "https://hackertube.org/download/videos.jsonl",
        "schema_doc_url": "https://hackertube.org/download/DATA.md",
        "schedule": "daily",
        "license": "ODC-By 1.0",
        "attribution": "HackerTube and open-index/hacker-news",
        "relevance": DEFAULT_RELEVANCE_RULES,
    },
    "github": {
        "api_url": "https://api.github.com/search/repositories",
        "queries": ["drone", "UAV", "quadrotor", "PX4", "ArduPilot", "MAVSDK"],
        "min_stars": 100,
        "per_page": 50,
        "max_pages_per_query": 2,
        "max_requests_per_run": 12,
        "schedule": "daily",
        "relevance": DEFAULT_RELEVANCE_RULES,
    },
    "pmlr": {
        "volumes": [
            {"venue": "ICML", "year": 2024, "volume": 235, "url": "https://proceedings.mlr.press/v235/"},
            {"venue": "ICML", "year": 2025, "volume": 267, "url": "https://proceedings.mlr.press/v267/"},
            {"venue": "ICML", "year": 2026, "volume": 306, "url": "https://proceedings.mlr.press/v306/"},
        ],
        "max_detail_pages_per_run": 100,
        "schedule": "weekly",
        "relevance": DEFAULT_RELEVANCE_RULES,
    },
    "openreview": {
        "api_base_url": "https://api2.openreview.net",
        "venues": [
            "ICLR.cc/2026/Conference",
            "NeurIPS.cc/2025/Conference",
        ],
        "page_size": 100,
        "max_pages_per_run": 20,
        "schedule": "weekly",
        "relevance": DEFAULT_RELEVANCE_RULES,
    },
}


def _fingerprint(config: dict[str, Any]) -> str:
    raw = json.dumps(config, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _seed_password_admins(db: Session, settings: Settings, now: datetime, summary: dict[str, Any]) -> str | None:
    admin_specs = [
        ("BOOTSTRAP_ADMIN_1_PASSWORD", settings.bootstrap_admin_1_username.strip(), settings.bootstrap_admin_1_password),
        ("BOOTSTRAP_ADMIN_2_PASSWORD", settings.bootstrap_admin_2_username.strip(), settings.bootstrap_admin_2_password),
    ]
    first_admin_id: str | None = None
    for env_var_name, username, password in admin_specs:
        if not username:
            raise SeedError(f"Admin username cannot be empty for {env_var_name}")
        if username == GATEWAY_USERNAME:
            raise SeedError(f"Admin username is reserved: {username}")
        existing = db.execute(select(User).where(User.username == username)).scalar_one_or_none()
        if existing is not None:
            summary["users_existing"].append(username)
            if first_admin_id is None:
                first_admin_id = existing.id
            continue
        if not password:
            raise SeedError(
                f"Missing required environment variable {env_var_name} to create initial admin '{username}'"
            )
        user = User(
            username=username,
            password_hash=hash_password(password),
            is_active=True,
            failed_login_count=0,
            locked_until=None,
            created_at=now,
            updated_at=now,
        )
        db.add(user)
        db.flush()
        summary["users_created"].append(username)
        if first_admin_id is None:
            first_admin_id = user.id
    return first_admin_id


def seed_database(db: Session, settings: Settings) -> dict[str, Any]:
    now = utcnow()
    summary: dict[str, Any] = {
        "users_created": [],
        "users_existing": [],
        "course_created": False,
        "chapters_created": 0,
        "board_created": False,
        "collectors_created": 0,
        "site_settings_created": False,
    }

    if settings.admin_auth_mode == "gateway":
        first_admin_id = get_or_create_gateway_user(db).id
    else:
        first_admin_id = _seed_password_admins(db, settings, now, summary)

    _, created = ensure_demo_books(db, now)
    summary["course_created"] = bool(created)
    summary["chapters_created"] = created

    # Default shared board
    board = db.execute(
        select(Board).where(Board.name == DEFAULT_BOARD_NAME, Board.deleted_at.is_(None))
    ).scalar_one_or_none()
    if board is None:
        db.add(
            Board(
                name=DEFAULT_BOARD_NAME,
                version=1,
                created_by=first_admin_id,
                created_at=now,
                updated_at=now,
            )
        )
        summary["board_created"] = True

    # 4 default collector_configs
    for adapter, default_cfg in DEFAULT_COLLECTOR_CONFIGS.items():
        existing_cfg = db.execute(
            select(CollectorConfig).where(CollectorConfig.adapter == adapter)
        ).scalar_one_or_none()
        if existing_cfg is None:
            db.add(
                CollectorConfig(
                    adapter=adapter,
                    enabled=True,
                    config=default_cfg,
                    config_version=1,
                    cursor={},
                    scan_fingerprint=_fingerprint(default_cfg),
                    health="ready",
                    created_at=now,
                    updated_at=now,
                )
            )
            summary["collectors_created"] += 1

    # Default site_settings
    site_setting = db.execute(select(SiteSetting).where(SiteSetting.id == "default")).scalar_one_or_none()
    if site_setting is None:
        db.add(
            SiteSetting(
                id="default",
                display_settings={},
                updated_by=first_admin_id,
                updated_at=now,
            )
        )
        summary["site_settings_created"] = True

    db.commit()
    return summary


def main() -> int:
    settings = get_settings()
    engine, factory = make_session_factory(settings.database_url)
    try:
        from app.seed_demo import seed_demo_content
        from app.seed_flows import seed_flows
        from app.seed_hardware import seed_hardware
        from app.seed_assembly import seed_assembly

        with factory() as db:
            result = seed_database(db, settings)
            demo_result = seed_demo_content(db)
            flows_created = seed_flows(db)
            hardware_created = seed_hardware(db)
            assembly_examples = seed_assembly(db)
        print(
            "Seed completed: "
            f"users_created={len(result['users_created'])}, "
            f"users_existing={len(result['users_existing'])}, "
            f"course_created={result['course_created']}, "
            f"chapters_created={result['chapters_created']}, "
            f"board_created={result['board_created']}, "
            f"collectors_created={result['collectors_created']}, "
            f"flows_created={flows_created}, "
            f"hardware_created={hardware_created}, "
            f"assembly_examples={assembly_examples}, "
            f"site_settings_created={result['site_settings_created']}, "
            f"demo_created={len(demo_result['created'])}, "
            f"demo_skipped={len(demo_result['skipped'])}"
        )
        return 0
    except SeedError as exc:
        print(f"Seed failed: {exc}", file=sys.stderr)
        return 1
    finally:
        engine.dispose()


if __name__ == "__main__":
    raise SystemExit(main())
