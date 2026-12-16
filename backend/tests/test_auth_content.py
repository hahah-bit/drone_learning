from __future__ import annotations

import os
import subprocess
import sys
import uuid
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.db import Base, utcnow
from app.core.security import verify_password
from app.main import create_app
from app.models import Asset, AssetReference, Board, Chapter, CollectorConfig, Course, User
from app.seed import SeedError, seed_database
from tests.conftest import (
    TEST_ADMIN_1_PASS,
    TEST_ADMIN_1_USER,
    TEST_ADMIN_2_PASS,
    TEST_ADMIN_2_USER,
    login_as,
    make_test_settings,
)


def _csrf_headers(csrf: str) -> dict[str, str]:
    return {"X-CSRF-Token": csrf, "Origin": "http://localhost:5173"}


def test_gateway_admin_uses_passwordless_sessions_with_csrf(test_db_url: str) -> None:
    settings = make_test_settings(
        test_db_url, admin_auth_mode="gateway",
        bootstrap_admin_1_password="", bootstrap_admin_2_password="",
    )
    app = create_app(settings=settings, database_url=test_db_url)
    Base.metadata.create_all(bind=app.state.engine)
    try:
        with app.state.session_factory() as db:
            seed_database(db, settings)
        with TestClient(app) as editor, TestClient(app) as second_editor:
            session_url = "/api/v1/auth/session"
            assert editor.get("/api/v1/admin/overview").status_code == 401
            wrong_origin = editor.post(session_url, headers={"Origin": "https://unrelated.example"})
            assert wrong_origin.status_code == 403
            assert not editor.cookies

            started = editor.post(session_url)
            assert started.status_code == 200, started.text
            session = started.json()["session"]
            assert started.json()["mode"] == "gateway"
            assert "HttpOnly" in started.headers["set-cookie"]
            assert editor.post(session_url).json() == started.json()
            other_session = second_editor.post(session_url).json()["session"]
            assert other_session["user"] == session["user"]
            assert other_session["csrf_token"] != session["csrf_token"]

            chapters = editor.get("/api/v1/admin/chapters")
            assert chapters.status_code == 200
            assert chapters.json()["items"]
            board_path = "/api/v1/admin/boards"
            assert editor.post(board_path, json={"name": "课题板"}).status_code == 403
            saved = editor.post(board_path, json={"name": "课题板"}, headers=_csrf_headers(session["csrf_token"]))
            assert saved.status_code == 201, saved.text
            disabled_login = editor.post("/api/v1/auth/login", json={"username": "gateway-admin", "password": "test"})
            assert disabled_login.json()["code"] == "PASSWORD_AUTH_DISABLED"
    finally:
        app.state.engine.dispose()


def test_health_and_anonymous_boundaries(client: TestClient) -> None:
    live = client.get("/health/live")
    assert live.status_code == 200
    assert live.json() == {"status": "ok"}
    assert client.post("/api/v1/auth/session").json() == {"mode": "password", "session": None}

    ready = client.get("/health/ready")
    assert ready.status_code == 200
    assert ready.json()["status"] == "ok"

    # Anonymous access to admin endpoints must return 401 with unified error schema
    for path in [
        "/api/v1/auth/me",
        "/api/v1/admin/documents",
        "/api/v1/admin/chapters",
        "/api/v1/admin/boards",
        "/api/v1/admin/settings",
        "/api/v1/admin/overview",
    ]:
        r = client.get(path)
        assert r.status_code == 401, path
        body = r.json()
        assert body["code"] == "UNAUTHORIZED"
        assert "request_id" in body and body["request_id"]
        assert r.headers.get("cache-control") == "no-store"

    # Placeholder public routes exist
    pub_res = client.get("/api/v1/public/resources")
    assert pub_res.status_code == 200
    assert pub_res.json()["items"] == []
    assert pub_res.headers.get("cache-control") == "no-store"

    pub_asset = client.get(f"/api/v1/public/assets/{uuid.uuid4()}")
    assert pub_asset.status_code == 404


def test_login_lockout_origin_csrf_and_password_rotation(test_app) -> None:
    with TestClient(test_app) as c:
        # Disallowed origin rejected with 403
        bad_origin = c.post(
            "/api/v1/auth/login",
            json={"username": TEST_ADMIN_1_USER, "password": TEST_ADMIN_1_PASS},
            headers={"Origin": "https://evil.example.com"},
        )
        assert bad_origin.status_code == 403
        assert bad_origin.json()["code"] == "INVALID_ORIGIN"

        # 5 consecutive failed logins trigger 15-minute lock
        for _ in range(5):
            fail = c.post(
                "/api/v1/auth/login",
                json={"username": TEST_ADMIN_1_USER, "password": "WrongPassword999!"},
            )
            assert fail.status_code == 401
            assert fail.json()["code"] == "INVALID_CREDENTIALS"

        # 6th attempt even with correct password returns 429 ACCOUNT_LOCKED
        locked = c.post(
            "/api/v1/auth/login",
            json={"username": TEST_ADMIN_1_USER, "password": TEST_ADMIN_1_PASS},
        )
        assert locked.status_code == 429
        assert locked.json()["code"] == "ACCOUNT_LOCKED"
        assert "locked_until" in locked.json()["details"]

    # Admin 2 logs in cleanly, tests CSRF enforcement, password change & session rotation
    with TestClient(test_app) as c1, TestClient(test_app) as c2:
        csrf1 = login_as(c1, TEST_ADMIN_2_USER, TEST_ADMIN_2_PASS)
        _csrf2 = login_as(c2, TEST_ADMIN_2_USER, TEST_ADMIN_2_PASS)

        # Missing CSRF on write -> 403
        no_csrf = c1.post("/api/v1/admin/boards", json={"name": "Blocked"})
        assert no_csrf.status_code == 403
        assert no_csrf.json()["code"] == "INVALID_CSRF_TOKEN"

        # /auth/me returns user and csrf_token
        me = c1.get("/api/v1/auth/me")
        assert me.status_code == 200
        assert me.json()["user"]["username"] == TEST_ADMIN_2_USER
        assert me.json()["csrf_token"] == csrf1

        # Change password revokes other sessions (c2) and rotates c1's session + csrf
        new_pass = "RotatedNewPass!2026"
        pw_resp = c1.post(
            "/api/v1/auth/password",
            json={"old_password": TEST_ADMIN_2_PASS, "new_password": new_pass},
            headers=_csrf_headers(csrf1),
        )
        assert pw_resp.status_code == 200
        rotated_csrf = pw_resp.json()["csrf_token"]
        assert rotated_csrf != csrf1

        # Other session c2 must now be revoked -> 401
        assert c2.get("/api/v1/auth/me").status_code == 401
        # c1 works with new session + new csrf
        assert c1.get("/api/v1/auth/me").status_code == 200

        # Logout revokes current session
        out = c1.post("/api/v1/auth/logout", headers=_csrf_headers(rotated_csrf))
        assert out.status_code == 200
        assert c1.get("/api/v1/auth/me").status_code == 401


def test_draft_publish_snapshot_isolation_unpublish_and_idempotency(
    client: TestClient,
    admin1_client: tuple[TestClient, str],
) -> None:
    admin, csrf = admin1_client
    chapters = admin.get("/api/v1/admin/chapters").json()["items"]
    ch_id = chapters[0]["id"]

    # Create draft
    create_resp = admin.post(
        "/api/v1/admin/documents",
        json={
            "type": "workflow",
            "slug": "px4-setup-guide",
            "title": "PX4 飞控配置指南",
            "summary": "从零配置 PX4 固件",
            "body_md": "## 步骤一\n刷写固件",
            "chapter_id": ch_id,
            "tags": ["PX4", "飞控"],
        },
        headers=_csrf_headers(csrf),
    )
    assert create_resp.status_code == 201, create_resp.text
    doc = create_resp.json()
    doc_id = doc["id"]
    assert doc["version"] == 1
    assert doc["status"] == "draft"
    assert doc["has_unpublished_changes"] is False

    # Draft slug is 404 to anonymous visitor
    assert client.get("/api/v1/public/documents/px4-setup-guide").status_code == 404

    # Publish with Idempotency-Key
    idem_key = str(uuid.uuid4())
    pub_resp = admin.post(
        f"/api/v1/admin/documents/{doc_id}/publish",
        json={"expected_version": 1, "note": "Initial publish"},
        headers={**_csrf_headers(csrf), "Idempotency-Key": idem_key},
    )
    assert pub_resp.status_code == 200, pub_resp.text
    pub_data = pub_resp.json()
    assert pub_data["status"] == "published"
    assert pub_data["version"] == 2
    assert pub_data["has_unpublished_changes"] is False

    # Replaying same Idempotency-Key + same payload returns original response (before version check!)
    replay_resp = admin.post(
        f"/api/v1/admin/documents/{doc_id}/publish",
        json={"expected_version": 1, "note": "Initial publish"},
        headers={**_csrf_headers(csrf), "Idempotency-Key": idem_key},
    )
    assert replay_resp.status_code == 200
    assert replay_resp.json() == pub_data

    # Reusing same Idempotency-Key with DIFFERENT payload returns 409 IDEMPOTENCY_KEY_REUSED
    reuse_resp = admin.post(
        f"/api/v1/admin/documents/{doc_id}/publish",
        json={"expected_version": 2, "note": "Different note"},
        headers={**_csrf_headers(csrf), "Idempotency-Key": idem_key},
    )
    assert reuse_resp.status_code == 409
    assert reuse_resp.json()["code"] == "IDEMPOTENCY_KEY_REUSED"

    # Now publicly visible
    pub_detail = client.get("/api/v1/public/documents/px4-setup-guide")
    assert pub_detail.status_code == 200
    assert pub_detail.json()["title"] == "PX4 飞控配置指南"
    assert pub_detail.json()["body_md"] == "## 步骤一\n刷写固件"

    # Public list & navigation & search contain it
    pub_list = client.get("/api/v1/public/documents?type=workflow")
    assert pub_list.status_code == 200
    assert pub_list.json()["total"] == 1
    assert pub_list.json()["items"][0]["title"] == "PX4 飞控配置指南"
    nav = client.get("/api/v1/public/navigation").json()
    card = nav["courses"][0]["chapters"][0]["documents"][0]
    assert card["reading_minutes"] == 1
    assert card["summary"] == "从零配置 PX4 固件" and card["tags"] == ["PX4", "飞控"]
    assert "body_md" not in card
    selections = {"featured_tutorial": doc["slug"], "featured_issue": doc["slug"], "show_updates": False}
    saved = admin.patch("/api/v1/admin/settings", json={"display_settings": selections}, headers=_csrf_headers(csrf))
    assert saved.status_code == 200
    homepage = client.get("/api/v1/public/settings").json()
    assert homepage["featured_tutorial"] == doc["slug"] and homepage["featured_issue"] is None
    assert not homepage["show_updates"] and homepage["show_issues"]

    search_resp = client.get("/api/v1/public/search?q=PX4")
    assert search_resp.status_code == 200
    assert len(search_resp.json()["documents"]) == 1
    assert search_resp.json()["resources"] == []

    # Slug is locked after first publish -> attempting to change slug returns 422
    slug_change = admin.patch(
        f"/api/v1/admin/documents/{doc_id}",
        json={"expected_version": 2, "draft": {"slug": "new-slug-forbidden"}},
        headers=_csrf_headers(csrf),
    )
    assert slug_change.status_code == 422
    assert slug_change.json()["code"] == "SLUG_LOCKED"

    # Edit draft title: visitor MUST still see old published snapshot!
    patch_resp = admin.patch(
        f"/api/v1/admin/documents/{doc_id}",
        json={
            "expected_version": 2,
            "draft": {
                "title": "PX4 草稿新标题（未发布）",
                "body_md": "## 草稿正文\n未发布修改",
            },
        },
        headers=_csrf_headers(csrf),
    )
    assert patch_resp.status_code == 200
    assert patch_resp.json()["version"] == 3
    assert patch_resp.json()["has_unpublished_changes"] is True

    # Public detail & list still serve old snapshot title
    still_old = client.get("/api/v1/public/documents/px4-setup-guide").json()
    assert still_old["title"] == "PX4 飞控配置指南"
    assert still_old["body_md"] == "## 步骤一\n刷写固件"
    assert client.get("/api/v1/public/documents").json()["items"][0]["title"] == "PX4 飞控配置指南"

    # Unpublish -> immediately 404 on public detail and gone from public search/list
    unpub = admin.post(
        f"/api/v1/admin/documents/{doc_id}/unpublish",
        json={"expected_version": 3},
        headers=_csrf_headers(csrf),
    )
    assert unpub.status_code == 200
    assert unpub.json()["status"] == "offline"
    assert unpub.json()["version"] == 4
    assert client.get("/api/v1/public/settings").json()["featured_tutorial"] is None

    assert client.get("/api/v1/public/documents/px4-setup-guide").status_code == 404
    assert client.get("/api/v1/public/documents").json()["total"] == 0
    assert client.get("/api/v1/public/search?q=PX4").json()["documents"] == []

    # Soft delete and undelete (restores to offline since it has a published_revision_id)
    del_resp = admin.delete(f"/api/v1/admin/documents/{doc_id}", headers=_csrf_headers(csrf))
    assert del_resp.status_code == 200
    undel_resp = admin.post(f"/api/v1/admin/documents/{doc_id}/undelete", headers=_csrf_headers(csrf))
    assert undel_resp.status_code == 200
    assert undel_resp.json()["status"] == "offline"


def test_version_conflict_checkpoint_and_restore_without_changing_online(
    client: TestClient,
    admin1_client: tuple[TestClient, str],
    admin2_client: tuple[TestClient, str],
) -> None:
    a1, csrf1 = admin1_client
    a2, csrf2 = admin2_client
    ch_id = a1.get("/api/v1/admin/chapters").json()["items"][0]["id"]

    # Admin 1 creates a doc
    doc = a1.post(
        "/api/v1/admin/documents",
        json={
            "type": "workflow",
            "slug": "flight-check",
            "title": "飞行前检查 V1",
            "body_md": "V1 检查清单",
            "chapter_id": ch_id,
        },
        headers=_csrf_headers(csrf1),
    ).json()
    doc_id = doc["id"]
    assert doc["version"] == 1

    # Admin 1 saves based on version 1 -> succeeds (version 2)
    r1 = a1.patch(
        f"/api/v1/admin/documents/{doc_id}",
        json={"expected_version": 1, "draft": {"title": "飞行前检查 V1.1"}},
        headers=_csrf_headers(csrf1),
    )
    assert r1.status_code == 200
    assert r1.json()["version"] == 2

    # Admin 2 saves based on stale version 1 -> 409 VERSION_CONFLICT with current_version=2
    r2 = a2.patch(
        f"/api/v1/admin/documents/{doc_id}",
        json={"expected_version": 1, "draft": {"title": "Admin2 冲突修改"}},
        headers=_csrf_headers(csrf2),
    )
    assert r2.status_code == 409
    err = r2.json()
    assert err["code"] == "VERSION_CONFLICT"
    assert err["details"]["current_version"] == 2

    # First checkpoint creates revision 1 and increments version 2 -> 3
    cp1 = a1.post(
        f"/api/v1/admin/documents/{doc_id}/checkpoint",
        json={"expected_version": 2, "note": "First snapshot"},
        headers=_csrf_headers(csrf1),
    )
    assert cp1.status_code == 200
    cp1_data = cp1.json()
    assert cp1_data["created"] is True
    assert cp1_data["revision_no"] == 1
    assert cp1_data["version"] == 3
    rev1_id = cp1_data["revision_id"]

    # Second checkpoint with NO content change returns existing revision and does NOT bump version
    cp2 = a1.post(
        f"/api/v1/admin/documents/{doc_id}/checkpoint",
        json={"expected_version": 3, "note": "No-op snapshot"},
        headers=_csrf_headers(csrf1),
    )
    assert cp2.status_code == 200
    cp2_data = cp2.json()
    assert cp2_data["created"] is False
    assert cp2_data["revision_id"] == rev1_id
    assert cp2_data["version"] == 3

    # Update draft to V2 and publish (version 3 -> 4 -> 5)
    p2 = a1.patch(
        f"/api/v1/admin/documents/{doc_id}",
        json={"expected_version": 3, "draft": {"title": "飞行前检查 V2", "body_md": "V2 正文"}},
        headers=_csrf_headers(csrf1),
    )
    assert p2.status_code == 200
    assert p2.json()["version"] == 4

    pub = a1.post(
        f"/api/v1/admin/documents/{doc_id}/publish",
        json={"expected_version": 4},
        headers=_csrf_headers(csrf1),
    )
    assert pub.status_code == 200
    assert pub.json()["version"] == 5
    assert client.get("/api/v1/public/documents/flight-check").json()["title"] == "飞行前检查 V2"

    # List revisions
    revs = a1.get(f"/api/v1/admin/documents/{doc_id}/revisions").json()["items"]
    assert len(revs) == 2

    # Restore revision 1 into draft -> draft becomes V1.1, online stays V2!
    restore = a1.post(
        f"/api/v1/admin/documents/{doc_id}/restore",
        json={"revision_id": rev1_id, "expected_version": 5},
        headers=_csrf_headers(csrf1),
    )
    assert restore.status_code == 200
    restored = restore.json()
    assert restored["version"] == 6
    assert restored["draft"]["title"] == "飞行前检查 V1.1"
    assert restored["has_unpublished_changes"] is True
    assert restored["status"] == "published"

    # Public still sees V2 until republished!
    online = client.get("/api/v1/public/documents/flight-check").json()
    assert online["title"] == "飞行前检查 V2"
    assert online["body_md"] == "V2 正文"


def test_hide_chapter_hides_public_docs_and_chapter_rules(
    client: TestClient,
    admin1_client: tuple[TestClient, str],
) -> None:
    admin, csrf = admin1_client
    chapters = admin.get("/api/v1/admin/chapters").json()["items"]
    root_ch = chapters[0]

    # Create level 2 and level 3 chapters
    lv2 = admin.post(
        "/api/v1/admin/chapters",
        json={"title": "子章节 L2", "parent_id": root_ch["id"], "sort_order": 1},
        headers=_csrf_headers(csrf),
    )
    assert lv2.status_code == 201
    lv2_id = lv2.json()["id"]

    lv3 = admin.post(
        "/api/v1/admin/chapters",
        json={"title": "孙章节 L3", "parent_id": lv2_id, "sort_order": 1},
        headers=_csrf_headers(csrf),
    )
    assert lv3.status_code == 201
    lv3_id = lv3.json()["id"]

    # Level 4 must be rejected (depth <= 3)
    lv4 = admin.post(
        "/api/v1/admin/chapters",
        json={"title": "超深章节 L4", "parent_id": lv3_id},
        headers=_csrf_headers(csrf),
    )
    assert lv4.status_code == 422
    assert lv4.json()["code"] == "CHAPTER_DEPTH_EXCEEDED"

    # Setting parent to own descendant must be rejected (cycle prevention)
    cycle = admin.patch(
        f"/api/v1/admin/chapters/{root_ch['id']}",
        json={"parent_id": lv3_id},
        headers=_csrf_headers(csrf),
    )
    assert cycle.status_code == 422
    assert cycle.json()["code"] == "CHAPTER_CYCLE"

    # Publish a doc in lv3
    doc = admin.post(
        "/api/v1/admin/documents",
        json={
            "type": "workflow",
            "slug": "nested-doc",
            "title": "嵌套章节教程",
            "body_md": "正文内容",
            "chapter_id": lv3_id,
        },
        headers=_csrf_headers(csrf),
    ).json()
    pub = admin.post(
        f"/api/v1/admin/documents/{doc['id']}/publish",
        json={"expected_version": 1},
        headers=_csrf_headers(csrf),
    )
    assert pub.status_code == 200

    # Visible publicly & in navigation
    assert client.get("/api/v1/public/documents/nested-doc").status_code == 200
    nav = client.get("/api/v1/public/navigation").json()
    assert len(nav["courses"]) == 1
    assert len(nav["courses"][0]["chapters"]) == 1

    # Deleting non-empty chapter (has child or doc) -> 409
    assert admin.delete(f"/api/v1/admin/chapters/{lv2_id}", headers=_csrf_headers(csrf)).status_code == 409
    assert admin.delete(f"/api/v1/admin/chapters/{lv3_id}", headers=_csrf_headers(csrf)).status_code == 409

    # Hide ancestor chapter (root_ch) -> descendant doc immediately hidden from public detail, list, nav, search!
    hide = admin.patch(
        f"/api/v1/admin/chapters/{root_ch['id']}",
        json={"visible": False},
        headers=_csrf_headers(csrf),
    )
    assert hide.status_code == 200
    assert client.get("/api/v1/public/documents/nested-doc").status_code == 404
    assert client.get("/api/v1/public/documents").json()["total"] == 0
    assert client.get("/api/v1/public/navigation").json()["courses"][0]["chapters"] == []

    # Re-show ancestor chapter -> doc becomes visible again without re-publishing
    show = admin.patch(
        f"/api/v1/admin/chapters/{root_ch['id']}",
        json={"visible": True},
        headers=_csrf_headers(csrf),
    )
    assert show.status_code == 200
    assert client.get("/api/v1/public/documents/nested-doc").status_code == 200

    # Deleting an empty chapter succeeds
    empty_ch = admin.post(
        "/api/v1/admin/chapters",
        json={"title": "临时空章节"},
        headers=_csrf_headers(csrf),
    ).json()
    del_empty = admin.delete(f"/api/v1/admin/chapters/{empty_ch['id']}", headers=_csrf_headers(csrf))
    assert del_empty.status_code == 200


def test_asset_references_and_publish_ready_check(
    test_app,
    admin1_client: tuple[TestClient, str],
) -> None:
    admin, csrf = admin1_client
    ch_id = admin.get("/api/v1/admin/chapters").json()["items"][0]["id"]

    # Insert an uploading (not ready) asset and a ready asset directly in DB
    uploading_id = str(uuid.uuid4())
    ready_id = str(uuid.uuid4())
    now = utcnow()
    with test_app.state.session_factory() as db:
        db.add(
            Asset(
                id=uploading_id,
                storage_key=f"uploads/{uploading_id}.png",
                original_name="pending.png",
                mime_type="image/png",
                size_bytes=123,
                sha256="a" * 64,
                status="uploading",
                created_at=now,
                updated_at=now,
            )
        )
        db.add(
            Asset(
                id=ready_id,
                storage_key=f"uploads/{ready_id}.png",
                original_name="ready.png",
                mime_type="image/png",
                size_bytes=456,
                sha256="b" * 64,
                status="ready",
                created_at=now,
                updated_at=now,
            )
        )
        db.commit()

    # Draft referencing uploading asset can be saved, and asset_references is tracked
    doc = admin.post(
        "/api/v1/admin/documents",
        json={
            "type": "workflow",
            "title": "带图片文章",
            "body_md": f"![pending](asset://{uploading_id}) and ![ready](asset://{ready_id})",
            "chapter_id": ch_id,
        },
        headers=_csrf_headers(csrf),
    )
    assert doc.status_code == 201
    doc_id = doc.json()["id"]

    with test_app.state.session_factory() as db:
        refs = db.execute(
            select(AssetReference).where(AssetReference.document_id == doc_id, AssetReference.scope == "draft")
        ).scalars().all()
        assert {r.asset_id for r in refs} == {uploading_id, ready_id}

    # Publishing with non-ready asset must fail with 422 ASSET_NOT_READY
    pub_fail = admin.post(
        f"/api/v1/admin/documents/{doc_id}/publish",
        json={"expected_version": 1},
        headers=_csrf_headers(csrf),
    )
    assert pub_fail.status_code == 422
    assert pub_fail.json()["code"] == "ASSET_NOT_READY"

    # Remove non-ready asset from draft and publish -> succeeds and records revision asset_references
    admin.patch(
        f"/api/v1/admin/documents/{doc_id}",
        json={"expected_version": 1, "draft": {"body_md": f"![ready](asset://{ready_id})", "cover_asset_id": ready_id}},
        headers=_csrf_headers(csrf),
    )
    pub_ok = admin.post(
        f"/api/v1/admin/documents/{doc_id}/publish",
        json={"expected_version": 2},
        headers=_csrf_headers(csrf),
    )
    assert pub_ok.status_code == 200
    rev_id = pub_ok.json()["published_revision_id"]

    with test_app.state.session_factory() as db:
        rev_refs = db.execute(
            select(AssetReference).where(
                AssetReference.document_id == doc_id,
                AssetReference.scope == "revision",
                AssetReference.revision_id == rev_id,
            )
        ).scalars().all()
        assert {r.asset_id for r in rev_refs} == {ready_id}


def test_settings_and_overview(admin1_client: tuple[TestClient, str]) -> None:
    admin, csrf = admin1_client
    s_get = admin.get("/api/v1/admin/settings")
    assert s_get.status_code == 200
    assert s_get.json()["site_name"] == "无人机从 0 到 1"

    s_patch = admin.patch(
        "/api/v1/admin/settings",
        json={"site_name": "无人机实验站", "site_description": "更新后的站点介绍"},
        headers=_csrf_headers(csrf),
    )
    assert s_patch.status_code == 200
    assert s_patch.json()["site_name"] == "无人机实验站"

    ov = admin.get("/api/v1/admin/overview")
    assert ov.status_code == 200
    ov_data = ov.json()
    assert ov_data["daily_revisions"] == [0] * 28
    assert ov_data["document_totals"] == {}
    assert len(ov_data["collectors"]) == 4
    assert {c["adapter"] for c in ov_data["collectors"]} == {"hackertube", "github", "pmlr", "openreview"}


def test_seed_idempotent_and_does_not_reset_password(tmp_path: Path) -> None:
    db_file = tmp_path / "seed_test.db"
    db_url = f"sqlite:///{db_file}"

    from app.core.db import make_session_factory

    eng, factory = make_session_factory(db_url)
    Base.metadata.create_all(bind=eng)

    try:
        # Missing password when admins don't exist -> must fail clearly
        missing_settings = make_test_settings(
            db_url,
            bootstrap_admin_1_password="",
            bootstrap_admin_2_password="",
        )
        with factory() as db:
            try:
                seed_database(db, missing_settings)
                raise AssertionError("Expected SeedError when password env var is missing")
            except SeedError as exc:
                assert "BOOTSTRAP_ADMIN_1_PASSWORD" in str(exc)

        # CLI subprocess exit code non-zero when missing passwords
        backend_dir = Path(__file__).resolve().parents[1]
        proc = subprocess.run(
            [sys.executable, "-m", "app.seed"],
            cwd=str(backend_dir),
            env={
                **os.environ,
                "APP_ENV": "test",
                "DATABASE_URL": db_url,
                "ADMIN_AUTH_MODE": "password",
                "BOOTSTRAP_ADMIN_1_USERNAME": TEST_ADMIN_1_USER,
                "BOOTSTRAP_ADMIN_2_USERNAME": TEST_ADMIN_2_USER,
                "BOOTSTRAP_ADMIN_1_PASSWORD": "",
                "BOOTSTRAP_ADMIN_2_PASSWORD": "",
            },
            capture_output=True,
            text=True,
        )
        assert proc.returncode != 0
        assert "BOOTSTRAP_ADMIN_1_PASSWORD" in proc.stderr

        # Initial seed with valid test passwords
        settings1 = make_test_settings(db_url)
        with factory() as db:
            res1 = seed_database(db, settings1)
            assert len(res1["users_created"]) == 2
            assert res1["course_created"] is True
            assert res1["chapters_created"] == 5
            assert res1["board_created"] is True
            assert res1["collectors_created"] == 4
            assert res1["site_settings_created"] is True

        # Re-run seed with DIFFERENT passwords -> must NOT reset existing users' passwords or duplicate rows
        settings2 = make_test_settings(
            db_url,
            bootstrap_admin_1_password="CompletelyDifferentPassword1!",
            bootstrap_admin_2_password="CompletelyDifferentPassword2!",
        )
        with factory() as db:
            res2 = seed_database(db, settings2)
            assert res2["users_created"] == []
            assert len(res2["users_existing"]) == 2
            assert res2["course_created"] is False
            assert res2["chapters_created"] == 0
            assert res2["board_created"] is False
            assert res2["collectors_created"] == 0
            assert res2["site_settings_created"] is False

            u1 = db.execute(select(User).where(User.username == TEST_ADMIN_1_USER)).scalar_one()
            assert verify_password(u1.password_hash, TEST_ADMIN_1_PASS)
            assert not verify_password(u1.password_hash, "CompletelyDifferentPassword1!")
            assert len(db.execute(select(Course)).scalars().all()) == 1
            assert len(db.execute(select(Chapter)).scalars().all()) == 5
            assert len(db.execute(select(Board)).scalars().all()) == 1
            assert len(db.execute(select(CollectorConfig)).scalars().all()) == 4
    finally:
        eng.dispose()


def test_public_related_prev_next_slug_generation_and_admin_list(
    client: TestClient,
    admin1_client: tuple[TestClient, str],
) -> None:
    admin, csrf = admin1_client
    ch_id = admin.get("/api/v1/admin/chapters").json()["items"][0]["id"]

    # Chinese title without explicit slug -> generates unique doc-* slug; pre-publish slug can be modified
    wf1 = admin.post(
        "/api/v1/admin/documents",
        json={"type": "workflow", "title": "机架组装第一步", "body_md": "步骤一", "chapter_id": ch_id},
        headers=_csrf_headers(csrf),
    )
    assert wf1.status_code == 201
    wf1_data = wf1.json()
    assert wf1_data["slug"].startswith("doc-")

    # Change slug before first publish -> allowed
    slug_ok = admin.patch(
        f"/api/v1/admin/documents/{wf1_data['id']}",
        json={"expected_version": 1, "draft": {"slug": "frame-step-1"}},
        headers=_csrf_headers(csrf),
    )
    assert slug_ok.status_code == 200
    assert admin.get(f"/api/v1/admin/documents/{wf1_data['id']}").json()["slug"] == "frame-step-1"

    assert (
        admin.post(
            f"/api/v1/admin/documents/{wf1_data['id']}/publish",
            json={"expected_version": 2},
            headers=_csrf_headers(csrf),
        ).status_code
        == 200
    )

    # Create and publish a second workflow in the same chapter (for prev/next)
    wf2 = admin.post(
        "/api/v1/admin/documents",
        json={
            "type": "workflow",
            "slug": "frame-step-2",
            "title": "机架组装第二步",
            "body_md": "步骤二",
            "chapter_id": ch_id,
        },
        headers=_csrf_headers(csrf),
    ).json()
    assert (
        admin.post(
            f"/api/v1/admin/documents/{wf2['id']}/publish",
            json={"expected_version": 1},
            headers=_csrf_headers(csrf),
        ).status_code
        == 200
    )

    # Create and publish an issue linked to wf1
    iss = admin.post(
        "/api/v1/admin/documents",
        json={
            "type": "issue",
            "slug": "motor-vibration",
            "title": "电机震动排查",
            "body_md": "检查桨叶平衡",
            "chapter_id": ch_id,
            "related_workflow_id": wf1_data["id"],
            "issue_status": "resolved",
            "environment": "PX4 1.15 / F450",
        },
        headers=_csrf_headers(csrf),
    ).json()
    assert (
        admin.post(
            f"/api/v1/admin/documents/{iss['id']}/publish",
            json={"expected_version": 1},
            headers=_csrf_headers(csrf),
        ).status_code
        == 200
    )

    # Verify prev/next & related on public detail
    d1 = client.get("/api/v1/public/documents/frame-step-1").json()
    assert d1["prev"] is None
    assert d1["next"]["slug"] == "frame-step-2"
    assert len(d1["related"]) == 1
    assert d1["related"][0]["slug"] == "motor-vibration"

    d2 = client.get("/api/v1/public/documents/frame-step-2").json()
    assert d2["prev"]["slug"] == "frame-step-1"
    assert d2["next"] is None

    # Verify admin document listing filters
    filtered = admin.get(f"/api/v1/admin/documents?type=issue&status=published&chapter_id={ch_id}&q=震动")
    assert filtered.status_code == 200
    f_body = filtered.json()
    assert f_body["total"] == 1
    assert f_body["items"][0]["slug"] == "motor-vibration"
    assert f_body["items"][0]["has_unpublished_changes"] is False

