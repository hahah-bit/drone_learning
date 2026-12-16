from __future__ import annotations

import os
from collections.abc import Generator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.db import Base
from app.main import create_app
from app.seed import seed_database

TEST_ADMIN_1_USER = "test_admin_alpha"
TEST_ADMIN_1_PASS = "AlphaTestPass!2026"
TEST_ADMIN_2_USER = "test_admin_beta"
TEST_ADMIN_2_PASS = "BetaTestPass!2026"


def make_test_settings(db_url: str, **overrides: object) -> Settings:
    defaults: dict[str, object] = {
        "app_env": "test",
        "public_base_url": "http://localhost:3000",
        "internal_api_url": "http://localhost:8000",
        "database_url": db_url,
        "session_secret": "unit-test-session-secret-0123456789abcdef",
        "bootstrap_admin_1_username": TEST_ADMIN_1_USER,
        "bootstrap_admin_1_password": TEST_ADMIN_1_PASS,
        "bootstrap_admin_2_username": TEST_ADMIN_2_USER,
        "bootstrap_admin_2_password": TEST_ADMIN_2_PASS,
        "media_root": "./media",
        "max_image_bytes": 10_485_760,
        "max_video_bytes": 104_857_600,
        "max_attachment_bytes": 20_971_520,
        "collector_enabled": True,
        "collector_timezone": "Asia/Shanghai",
        "github_token": "",
        "log_level": "INFO",
        "admin_auth_mode": "password",
    }
    defaults.update(overrides)
    return Settings(**defaults)  # type: ignore[arg-type]


@pytest.fixture()
def test_db_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    db_file = tmp_path / "test_drone.db"
    url = f"sqlite:///{db_file}"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("SESSION_SECRET", "unit-test-session-secret-0123456789abcdef")
    monkeypatch.setenv("BOOTSTRAP_ADMIN_1_USERNAME", TEST_ADMIN_1_USER)
    monkeypatch.setenv("BOOTSTRAP_ADMIN_1_PASSWORD", TEST_ADMIN_1_PASS)
    monkeypatch.setenv("BOOTSTRAP_ADMIN_2_USERNAME", TEST_ADMIN_2_USER)
    monkeypatch.setenv("BOOTSTRAP_ADMIN_2_PASSWORD", TEST_ADMIN_2_PASS)
    return url


@pytest.fixture()
def test_app(test_db_url: str):
    settings = make_test_settings(test_db_url)
    app = create_app(settings=settings, database_url=test_db_url)
    Base.metadata.create_all(bind=app.state.engine)
    with app.state.session_factory() as db:
        seed_database(db, settings)
    yield app
    app.state.engine.dispose()


@pytest.fixture()
def client(test_app) -> Generator[TestClient, None, None]:
    with TestClient(test_app) as c:
        yield c


def login_as(client: TestClient, username: str, password: str) -> str:
    resp = client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password},
        headers={"Origin": "http://localhost:5173"},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["csrf_token"]


@pytest.fixture()
def admin1_client(test_app) -> Generator[tuple[TestClient, str], None, None]:
    with TestClient(test_app) as c:
        csrf = login_as(c, TEST_ADMIN_1_USER, TEST_ADMIN_1_PASS)
        yield c, csrf


@pytest.fixture()
def admin2_client(test_app) -> Generator[tuple[TestClient, str], None, None]:
    with TestClient(test_app) as c:
        csrf = login_as(c, TEST_ADMIN_2_USER, TEST_ADMIN_2_PASS)
        yield c, csrf
