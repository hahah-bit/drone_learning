from __future__ import annotations

import io
import stat
import struct
import zipfile
import zlib
from collections.abc import Generator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.db import Base
from app.main import create_app
from app.models import Asset, Document
from app.seed import seed_database
from tests.conftest import (
    TEST_ADMIN_1_PASS,
    TEST_ADMIN_1_USER,
    login_as,
    make_test_settings,
)


def _csrf_headers(csrf: str) -> dict[str, str]:
    return {"X-CSRF-Token": csrf, "Origin": "http://localhost:5173"}


def _make_png(width: int = 2, height: int = 2) -> bytes:
    """Create a valid minimal PNG with the requested IHDR dimensions."""

    def _chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    # Valid 1x1-style compressed payload (for small test dims)
    raw_scanline = b"\x00" + b"\xff\x00\x00" * min(width, 4)
    idat = zlib.compress(raw_scanline * min(height, 4))
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", idat)
        + _chunk(b"IEND", b"")
    )


def _make_jpeg(width: int = 16, height: int = 12) -> bytes:
    """Create a minimal valid JPEG header with SOI + SOF0 + EOI."""
    sof0_payload = struct.pack(">BHHB", 8, height, width, 3) + b"\x01\x11\x00\x02\x11\x00\x03\x11\x00"
    sof0 = b"\xff\xc0" + struct.pack(">H", len(sof0_payload) + 2) + sof0_payload
    return b"\xff\xd8" + sof0 + b"\xff\xd9"


def _make_webp_vp8l(width: int = 10, height: int = 8) -> bytes:
    """Create a minimal valid lossless WebP (VP8L) header."""
    bits = ((width - 1) & 0x3FFF) | (((height - 1) & 0x3FFF) << 14)
    vp8l_data = b"\x2f" + struct.pack("<I", bits) + b"\x00\x00\x00"
    riff_payload = b"WEBP" + b"VP8L" + struct.pack("<I", len(vp8l_data)) + vp8l_data
    return b"RIFF" + struct.pack("<I", len(riff_payload)) + riff_payload


def _make_mp4() -> bytes:
    """Create a minimal valid MP4 ftyp header."""
    ftyp = struct.pack(">I", 20) + b"ftypisom" + struct.pack(">I", 0) + b"isom"
    return ftyp + b"\x00" * 16


def _make_pdf() -> bytes:
    return b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n"


def _build_media_app(db_url: str, media_dir: Path, **overrides: object) -> FastAPI:
    settings = make_test_settings(db_url, media_root=str(media_dir), **overrides)
    app = create_app(settings=settings, database_url=db_url)
    Base.metadata.create_all(bind=app.state.engine)
    with app.state.session_factory() as db:
        seed_database(db, settings)
    return app


@pytest.fixture()
def media_dir(tmp_path: Path) -> Path:
    d = tmp_path / "media_store"
    d.mkdir(parents=True, exist_ok=True)
    return d


@pytest.fixture()
def media_app(test_db_url: str, media_dir: Path) -> Generator[FastAPI, None, None]:
    app = _build_media_app(test_db_url, media_dir)
    yield app
    app.state.engine.dispose()


@pytest.fixture()
def media_admin_client(media_app: FastAPI) -> Generator[tuple[TestClient, str], None, None]:
    with TestClient(media_app) as c:
        csrf = login_as(c, TEST_ADMIN_1_USER, TEST_ADMIN_1_PASS)
        yield c, csrf


@pytest.fixture()
def media_anon_client(media_app: FastAPI) -> Generator[TestClient, None, None]:
    with TestClient(media_app) as c:
        yield c


def _create_chapter(client: TestClient, csrf: str, title: str = "媒体测试章节") -> str:
    resp = client.post(
        "/api/v1/admin/chapters",
        json={"title": title, "visible": True},
        headers=_csrf_headers(csrf),
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


def test_upload_png_and_other_valid_types_and_list(
    media_admin_client: tuple[TestClient, str],
    media_anon_client: TestClient,
    media_dir: Path,
) -> None:
    client, csrf = media_admin_client

    # Anonymous access to admin media endpoints rejected with 401
    assert media_anon_client.get("/api/v1/admin/assets").status_code == 401
    assert media_anon_client.post("/api/v1/admin/assets").status_code == 401

    # Upload PNG without CSRF -> 403
    png_bytes = _make_png(32, 24)
    no_csrf = client.post(
        "/api/v1/admin/assets",
        files={"file": ("frame.png", png_bytes, "image/png")},
    )
    assert no_csrf.status_code == 403

    # Upload PNG succeeds
    up = client.post(
        "/api/v1/admin/assets",
        files={"file": ("frame.png", png_bytes, "image/png")},
        headers=_csrf_headers(csrf),
    )
    assert up.status_code == 201, up.text
    data = up.json()
    assert data["original_name"] == "frame.png"
    assert data["mime_type"] == "image/png"
    assert data["size_bytes"] == len(png_bytes)
    assert data["status"] == "ready"
    assert data["url"] == f"/api/v1/admin/assets/{data['id']}"

    # Admin can read PNG with inline disposition
    read_resp = client.get(data["url"])
    assert read_resp.status_code == 200
    assert read_resp.content == png_bytes
    assert read_resp.headers["content-type"].startswith("image/png")
    assert "inline" in read_resp.headers["content-disposition"]
    assert read_resp.headers.get("x-content-type-options") == "nosniff"

    # Also verify JPEG, WebP, MP4, PDF, TXT uploads and attachment disposition
    for fname, content, expected_mime, expected_disp in [
        ("motor.jpg", _make_jpeg(64, 48), "image/jpeg", "inline"),
        ("prop.webp", _make_webp_vp8l(20, 20), "image/webp", "inline"),
        ("flight.mp4", _make_mp4(), "video/mp4", "attachment"),
        ("manual.pdf", _make_pdf(), "application/pdf", "attachment"),
        ("notes.txt", b"PX4 tuning log\nOK\n", "text/plain", "attachment"),
    ]:
        r = client.post(
            "/api/v1/admin/assets",
            files={"file": (fname, content, expected_mime)},
            headers=_csrf_headers(csrf),
        )
        assert r.status_code == 201, f"{fname}: {r.text}"
        item = r.json()
        assert item["mime_type"] == expected_mime
        dl = client.get(item["url"])
        assert dl.status_code == 200
        assert dl.content == content
        assert expected_disp in dl.headers["content-disposition"]

    # List assets paginated with reference_count, uploaded_by, created_at
    lst = client.get("/api/v1/admin/assets?page=1&page_size=2")
    assert lst.status_code == 200
    body = lst.json()
    assert body["total"] == 6
    assert body["page"] == 1
    assert body["page_size"] == 2
    assert len(body["items"]) == 2
    for row in body["items"]:
        assert row["reference_count"] == 0
        assert row["uploaded_by"]
        assert row["created_at"]

    # No lingering temp files
    tmp_dir = media_dir / ".tmp"
    if tmp_dir.exists():
        assert list(tmp_dir.iterdir()) == []


def test_upload_forged_and_disallowed_types_return_422(
    media_admin_client: tuple[TestClient, str],
    media_app: FastAPI,
    media_dir: Path,
) -> None:
    client, csrf = media_admin_client

    # Forged PNG: plain text renamed to .png -> 422 and asset marked failed
    forged = client.post(
        "/api/v1/admin/assets",
        files={"file": ("fake.png", b"hello this is not a png file", "image/png")},
        headers=_csrf_headers(csrf),
    )
    assert forged.status_code == 422, forged.text
    assert forged.json()["code"] == "FILE_TYPE_MISMATCH"

    with media_app.state.session_factory() as db:
        failed_assets = db.execute(select(Asset).where(Asset.status == "failed")).scalars().all()
        assert len(failed_assets) == 1
        assert failed_assets[0].original_name == "fake.png"

    # Disallowed extensions: SVG, HTML, executable
    for fname, content in [
        ("diagram.svg", b'<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
        ("page.html", b"<!DOCTYPE html><html><body>hi</body></html>"),
        ("run.sh", b"#!/bin/sh\necho hi\n"),
        ("bin.exe", b"MZ\x90\x00\x03\x00\x00\x00"),
    ]:
        r = client.post(
            "/api/v1/admin/assets",
            files={"file": (fname, content, "application/octet-stream")},
            headers=_csrf_headers(csrf),
        )
        assert r.status_code == 422, f"{fname}: {r.text}"

    # HTML / SVG disguised as .txt -> 422
    for fname, content in [
        ("sneaky.txt", b"  <html><script>alert(1)</script></html>"),
        ("vector.txt", b"<svg onload=alert(1)></svg>"),
    ]:
        r = client.post(
            "/api/v1/admin/assets",
            files={"file": (fname, content, "text/plain")},
            headers=_csrf_headers(csrf),
        )
        assert r.status_code == 422, f"{fname}: {r.text}"

    # Oversized pixel dimensions (>12000) -> 422
    huge_dim_png = _make_png(width=12001, height=10)
    r_dim = client.post(
        "/api/v1/admin/assets",
        files={"file": ("huge_dim.png", huge_dim_png, "image/png")},
        headers=_csrf_headers(csrf),
    )
    assert r_dim.status_code == 422, r_dim.text
    assert r_dim.json()["code"] == "IMAGE_DIMENSIONS_EXCEEDED"

    # Temp files cleaned up
    tmp_dir = media_dir / ".tmp"
    if tmp_dir.exists():
        assert list(tmp_dir.iterdir()) == []


def test_upload_oversized_file_returns_413(test_db_url: str, tmp_path: Path) -> None:
    small_media_dir = tmp_path / "small_limit_media"
    app = _build_media_app(test_db_url, small_media_dir, max_image_bytes=64)
    try:
        with TestClient(app) as client:
            csrf = login_as(client, TEST_ADMIN_1_USER, TEST_ADMIN_1_PASS)
            png_bytes = _make_png(16, 16)
            assert len(png_bytes) > 64

            resp = client.post(
                "/api/v1/admin/assets",
                files={"file": ("big.png", png_bytes, "image/png")},
                headers=_csrf_headers(csrf),
            )
            assert resp.status_code == 413, resp.text
            assert resp.json()["code"] == "PAYLOAD_TOO_LARGE"

        # Temp files must be cleaned up
        tmp_dir = small_media_dir / ".tmp"
        if tmp_dir.exists():
            assert list(tmp_dir.iterdir()) == []
    finally:
        app.state.engine.dispose()


def test_public_asset_visibility_and_delete_protection_lifecycle(
    media_admin_client: tuple[TestClient, str],
    media_anon_client: TestClient,
    media_dir: Path,
    media_app: FastAPI,
) -> None:
    admin, csrf = media_admin_client
    anon = media_anon_client

    chapter_id = _create_chapter(admin, csrf)
    png_bytes = _make_png(10, 10)

    # 1. Upload PNG
    up = admin.post(
        "/api/v1/admin/assets",
        files={"file": ("drone.png", png_bytes, "image/png")},
        headers=_csrf_headers(csrf),
    )
    assert up.status_code == 201
    asset_id = up.json()["id"]

    # Unreferenced asset is NOT publicly readable
    assert anon.get(f"/api/v1/public/assets/{asset_id}").status_code == 404

    # 2. Reference in draft document -> still 404 anonymously
    create_doc = admin.post(
        "/api/v1/admin/documents",
        json={
            "type": "workflow",
            "title": "机架组装教程",
            "chapter_id": chapter_id,
            "body_md": f"# 机架组装\n\n![机架](asset://{asset_id})\n",
        },
        headers=_csrf_headers(csrf),
    )
    assert create_doc.status_code == 201, create_doc.text
    doc = create_doc.json()
    doc_id = doc["id"]
    doc_version = doc["version"]

    assert anon.get(f"/api/v1/public/assets/{asset_id}").status_code == 404

    # Asset referenced by draft cannot be deleted -> 409 with references listed
    del_in_draft = admin.delete(f"/api/v1/admin/assets/{asset_id}", headers=_csrf_headers(csrf))
    assert del_in_draft.status_code == 409, del_in_draft.text
    assert del_in_draft.json()["code"] == "ASSET_IN_USE"
    refs = del_in_draft.json()["details"]["references"]
    assert any(r["document_id"] == doc_id and r["scope"] == "draft" for r in refs)

    # Reference count reported in admin asset list
    lst = admin.get("/api/v1/admin/assets")
    listed = {item["id"]: item for item in lst.json()["items"]}
    assert listed[asset_id]["reference_count"] >= 1

    # 3. Publish document -> now anonymously readable (200)
    pub = admin.post(
        f"/api/v1/admin/documents/{doc_id}/publish",
        json={"expected_version": doc_version},
        headers=_csrf_headers(csrf),
    )
    assert pub.status_code == 200, pub.text
    doc_version = pub.json()["version"]

    pub_read = anon.get(f"/api/v1/public/assets/{asset_id}")
    assert pub_read.status_code == 200, pub_read.text
    assert pub_read.content == png_bytes
    assert pub_read.headers["content-type"].startswith("image/png")

    # 4. Hide chapter -> anonymous read immediately 404; re-show -> 200
    hide_ch = admin.patch(
        f"/api/v1/admin/chapters/{chapter_id}",
        json={"visible": False},
        headers=_csrf_headers(csrf),
    )
    assert hide_ch.status_code == 200
    assert anon.get(f"/api/v1/public/assets/{asset_id}").status_code == 404

    show_ch = admin.patch(
        f"/api/v1/admin/chapters/{chapter_id}",
        json={"visible": True},
        headers=_csrf_headers(csrf),
    )
    assert show_ch.status_code == 200
    assert anon.get(f"/api/v1/public/assets/{asset_id}").status_code == 200

    # 5. Unpublish document -> anonymous read immediately 404
    unpub = admin.post(
        f"/api/v1/admin/documents/{doc_id}/unpublish",
        json={"expected_version": doc_version},
        headers=_csrf_headers(csrf),
    )
    assert unpub.status_code == 200, unpub.text
    doc_version = unpub.json()["version"]
    assert anon.get(f"/api/v1/public/assets/{asset_id}").status_code == 404

    # 6. Even after removing reference from draft, historical revision still blocks delete -> 409
    patch_rm = admin.patch(
        f"/api/v1/admin/documents/{doc_id}",
        json={"expected_version": doc_version, "draft": {"body_md": "# 机架组装\n\n纯文字版本\n"}},
        headers=_csrf_headers(csrf),
    )
    assert patch_rm.status_code == 200
    del_in_rev = admin.delete(f"/api/v1/admin/assets/{asset_id}", headers=_csrf_headers(csrf))
    assert del_in_rev.status_code == 409
    assert any(r["scope"] == "revision" for r in del_in_rev.json()["details"]["references"])

    # 7. Unreferenced asset deletes cleanly (deleting -> file removed -> deleted)
    up2 = admin.post(
        "/api/v1/admin/assets",
        files={"file": ("unused.png", png_bytes, "image/png")},
        headers=_csrf_headers(csrf),
    )
    assert up2.status_code == 201
    unused_id = up2.json()["id"]

    with media_app.state.session_factory() as db:
        unused_row = db.execute(select(Asset).where(Asset.id == unused_id)).scalar_one()
        disk_file = media_dir / unused_row.storage_key
        assert disk_file.is_file()

    del_ok = admin.delete(f"/api/v1/admin/assets/{unused_id}", headers=_csrf_headers(csrf))
    assert del_ok.status_code == 200, del_ok.text
    assert del_ok.json() == {"id": unused_id, "status": "deleted"}
    assert not disk_file.exists()

    # Deleted asset excluded from list and returns 404 on admin read
    lst_after = admin.get("/api/v1/admin/assets").json()["items"]
    assert all(item["id"] != unused_id for item in lst_after)
    assert admin.get(f"/api/v1/admin/assets/{unused_id}").status_code == 404


def test_markdown_single_file_import(media_admin_client: tuple[TestClient, str]) -> None:
    admin, csrf = media_admin_client

    # With H1 title and missing relative image reference
    md_content = (
        "# 飞控校准指南\n\n"
        "按步骤校准传感器：\n\n"
        "![传感器接线](images/wiring.png)\n"
        "![外部图](https://example.com/ok.png)\n"
        "```markdown\n![代码里的忽略](images/ignored.png)\n```\n"
    ).encode("utf-8")

    resp = admin.post(
        "/api/v1/admin/imports/markdown",
        files={"file": ("calibration.md", md_content, "text/markdown")},
        headers=_csrf_headers(csrf),
    )
    assert resp.status_code == 201, resp.text
    res = resp.json()
    assert res["title"] == "飞控校准指南"
    assert res["slug"]
    assert res["document_id"]
    assert len(res["warnings"]) == 1
    assert "images/wiring.png" in res["warnings"][0]

    # Verify draft workflow document created with preserved body
    doc = admin.get(f"/api/v1/admin/documents/{res['document_id']}").json()
    assert doc["type"] == "workflow"
    assert doc["status"] == "draft"
    assert "![传感器接线](images/wiring.png)" in doc["draft"]["body_md"]

    # Without H1 -> title falls back to filename stem
    md_no_h1 = b"Just some steps without a top-level heading.\n"
    resp2 = admin.post(
        "/api/v1/admin/imports/markdown",
        files={"file": ("esc_setup.md", md_no_h1, "text/markdown")},
        headers=_csrf_headers(csrf),
    )
    assert resp2.status_code == 201
    assert resp2.json()["title"] == "esc_setup"
    assert resp2.json()["warnings"] == []


def test_import_issue_publish_answer_and_import_standalone_note(
    media_admin_client: tuple[TestClient, str],
    media_anon_client: TestClient,
) -> None:
    admin, csrf = media_admin_client
    public = media_anon_client
    headers = _csrf_headers(csrf)
    chapter_id = admin.get("/api/v1/admin/chapters").json()["items"][0]["id"]
    issue_body = "# 台架遥测掉线\n\n连接遥测时串口无数据。\n"
    imported_issue = admin.post(
        "/api/v1/admin/imports/markdown",
        data={"type": "issue", "chapter_id": chapter_id},
        files={"file": ("telemetry.markdown", issue_body.encode(), "text/markdown")},
        headers=headers,
    )
    assert imported_issue.status_code == 201, imported_issue.text
    issue_info = imported_issue.json()
    issue_path = f"/api/v1/admin/documents/{issue_info['document_id']}"
    public_issue_path = f"/api/v1/public/documents/{issue_info['slug']}"
    issue = admin.get(issue_path).json()
    assert issue["type"] == "issue"
    assert issue["status"] == "draft"
    assert issue["draft"]["issue_status"] == "open"
    assert public.get(public_issue_path).status_code == 404

    published = admin.post(f"{issue_path}/publish", json={"expected_version": issue["version"]}, headers=headers)
    assert published.status_code == 200, published.text
    assert public.get(public_issue_path).json()["body_md"] == issue_body

    solution_body = f"{issue_body}\n## 解决办法\n重新设置串口波特率。\n"
    answer = admin.patch(
        issue_path,
        json={
            "expected_version": published.json()["version"],
            "draft": {"body_md": solution_body, "issue_status": "resolved"},
        },
        headers=headers,
    )
    assert answer.status_code == 200, answer.text
    assert answer.json()["has_unpublished_changes"] is True
    assert public.get(public_issue_path).json()["issue_status"] == "open"
    assert public.get("/api/v1/public/search", params={"q": "波特率"}).json()["documents"] == []

    republished = admin.post(
        f"{issue_path}/publish", json={"expected_version": answer.json()["version"]}, headers=headers,
    )
    assert republished.status_code == 200, republished.text
    assert public.get(public_issue_path).json()["body_md"] == solution_body
    issue_list = public.get(
        "/api/v1/public/documents", params={"type": "issue", "issue_status": "resolved", "page_size": 1}
    ).json()
    assert issue_list["total"] == 1
    assert issue_list["items"][0]["slug"] == issue_info["slug"]
    answer_search = public.get("/api/v1/public/search", params={"q": "波特率"}).json()
    assert [item["slug"] for item in answer_search["documents"]] == [issue_info["slug"]]

    attachment = b"test_run=bench\n"
    bundle = io.BytesIO()
    with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("notes.md", "# 地面遥测实验笔记\n\n记录地面链路验证，附[实验日志](logs.txt)。\n")
        archive.writestr("logs.txt", attachment)
    imported_note = admin.post(
        "/api/v1/admin/imports/markdown",
        data={"type": "process", "chapter_id": chapter_id},
        files={"file": ("bench-note.zip", bundle.getvalue(), "application/zip")},
        headers=headers,
    )
    assert imported_note.status_code == 201, imported_note.text
    note_info = imported_note.json()
    note_path = f"/api/v1/admin/documents/{note_info['document_id']}"
    public_note_path = f"/api/v1/public/documents/{note_info['slug']}"
    note = admin.get(note_path).json()
    assert note["type"] == "process"
    assert note["draft"]["related_workflow_id"] is None
    asset_id = note["draft"]["body_md"].split("asset://", 1)[1].split(")", 1)[0]
    public_asset_path = f"/api/v1/public/assets/{asset_id}"
    assert public.get(public_note_path).status_code == 404
    assert public.get(public_asset_path).status_code == 404

    note_publish = admin.post(f"{note_path}/publish", json={"expected_version": note["version"]}, headers=headers)
    assert note_publish.status_code == 200, note_publish.text
    assert public.get(public_note_path).json()["related_workflow"] is None
    assert public.get(public_asset_path).content == attachment
    note_list = public.get("/api/v1/public/documents", params={"type": "process"}).json()
    assert [item["slug"] for item in note_list["items"]] == [note_info["slug"]]
    nav = public.get("/api/v1/public/navigation").json()
    assert {item["slug"] for item in nav["courses"][0]["chapters"][0]["documents"]} == {
        issue_info["slug"], note_info["slug"],
    }
    note_search = public.get("/api/v1/public/search", params={"q": "地面链路"}).json()
    assert [item["slug"] for item in note_search["documents"]] == [note_info["slug"]]


def test_zip_import_and_document_export_roundtrip(
    media_admin_client: tuple[TestClient, str],
    media_anon_client: TestClient,
) -> None:
    admin, csrf = media_admin_client
    png_bytes = _make_png(20, 15)
    txt_bytes = b"motor1=1000\nmotor2=1000\n"

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "guide.md",
            (
                "# 四旋翼装机全流程\n\n"
                "![框架图](images/frame.png)\n\n"
                "重复引用同一张图：![框架图2](./images/frame.png \"俯视图\")\n\n"
                "[参数表](attachments/params.txt)\n"
            ),
        )
        zf.writestr("images/frame.png", png_bytes)
        zf.writestr("attachments/params.txt", txt_bytes)

    imp = admin.post(
        "/api/v1/admin/imports/markdown",
        files={"file": ("bundle.zip", buf.getvalue(), "application/zip")},
        headers=_csrf_headers(csrf),
    )
    assert imp.status_code == 201, imp.text
    res = imp.json()
    assert res["title"] == "四旋翼装机全流程"
    assert res["warnings"] == []

    doc_id = res["document_id"]
    doc = admin.get(f"/api/v1/admin/documents/{doc_id}").json()
    body_md = doc["draft"]["body_md"]
    assert "images/frame.png" not in body_md
    assert "attachments/params.txt" not in body_md
    assert "asset://" in body_md

    # Extract asset IDs and verify deduplication (only 2 assets created, not 3)
    import re

    found_ids = re.findall(r"asset://([0-9a-f-]{36})", body_md)
    assert len(found_ids) == 3
    assert found_ids[0] == found_ids[1]  # deduplicated frame.png
    assert found_ids[0] != found_ids[2]  # distinct params.txt

    # Verify assets are readable by admin
    img_dl = admin.get(f"/api/v1/admin/assets/{found_ids[0]}")
    assert img_dl.status_code == 200
    assert img_dl.content == png_bytes

    # Export document requires admin auth (anonymous -> 401)
    assert media_anon_client.get(f"/api/v1/admin/documents/{doc_id}/export").status_code == 401

    # Export ZIP contains markdown with relative assets/<filename> links + actual files
    exp = admin.get(f"/api/v1/admin/documents/{doc_id}/export")
    assert exp.status_code == 200, exp.text
    assert exp.headers["content-type"].startswith("application/zip")
    assert "attachment" in exp.headers["content-disposition"]

    with zipfile.ZipFile(io.BytesIO(exp.content), "r") as ezf:
        names = set(ezf.namelist())
        md_name = f"{doc['slug']}.md"
        assert md_name in names
        assert "assets/frame.png" in names
        assert "assets/params.txt" in names
        assert ezf.read("assets/frame.png") == png_bytes
        assert ezf.read("assets/params.txt") == txt_bytes

        exported_md = ezf.read(md_name).decode("utf-8")
        assert "asset://" not in exported_md
        assert "![框架图](assets/frame.png)" in exported_md
        assert "[参数表](assets/params.txt)" in exported_md


def test_zip_import_security_and_missing_required_ref_rejections(
    media_admin_client: tuple[TestClient, str],
    media_app: FastAPI,
    media_dir: Path,
) -> None:
    admin, csrf = media_admin_client
    png_bytes = _make_png(8, 8)

    def _doc_count() -> int:
        with media_app.state.session_factory() as db:
            return len(db.execute(select(Document)).scalars().all())

    initial_docs = _doc_count()

    # 1. Path traversal entry (../escape.png) -> 422
    b_trav = io.BytesIO()
    with zipfile.ZipFile(b_trav, "w") as zf:
        zf.writestr("main.md", "# Test\n")
        zf.writestr("../escape.png", png_bytes)
    r_trav = admin.post(
        "/api/v1/admin/imports/markdown",
        files={"file": ("trav.zip", b_trav.getvalue(), "application/zip")},
        headers=_csrf_headers(csrf),
    )
    assert r_trav.status_code == 422, r_trav.text
    assert r_trav.json()["code"] == "ZIP_PATH_TRAVERSAL"

    # 2. Absolute path entry (/etc/evil.txt) -> 422
    b_abs = io.BytesIO()
    with zipfile.ZipFile(b_abs, "w") as zf:
        zf.writestr("main.md", "# Test\n")
        zf.writestr("/abs/evil.txt", b"hello")
    r_abs = admin.post(
        "/api/v1/admin/imports/markdown",
        files={"file": ("abs.zip", b_abs.getvalue(), "application/zip")},
        headers=_csrf_headers(csrf),
    )
    assert r_abs.status_code == 422, r_abs.text
    assert r_abs.json()["code"] == "ZIP_PATH_TRAVERSAL"

    # 3. Symlink entry -> 422
    b_sym = io.BytesIO()
    with zipfile.ZipFile(b_sym, "w") as zf:
        zf.writestr("main.md", "# Test\n")
        zi = zipfile.ZipInfo("link.png")
        zi.create_system = 3  # Unix
        zi.external_attr = (stat.S_IFLNK | 0o777) << 16
        zf.writestr(zi, "/etc/passwd")
    r_sym = admin.post(
        "/api/v1/admin/imports/markdown",
        files={"file": ("sym.zip", b_sym.getvalue(), "application/zip")},
        headers=_csrf_headers(csrf),
    )
    assert r_sym.status_code == 422, r_sym.text
    assert r_sym.json()["code"] == "ZIP_SYMLINK_FORBIDDEN"

    # 4. Encrypted entry flag -> 422
    b_enc = io.BytesIO()
    with zipfile.ZipFile(b_enc, "w") as zf:
        zf.writestr("main.md", "# Test\n")
    raw_enc = bytearray(b_enc.getvalue())
    # Set bit 0 (encrypted) in local header (offset 6) and central directory header
    raw_enc[6] |= 0x01
    cd_idx = raw_enc.find(b"PK\x01\x02")
    assert cd_idx != -1
    raw_enc[cd_idx + 8] |= 0x01
    r_enc = admin.post(
        "/api/v1/admin/imports/markdown",
        files={"file": ("enc.zip", bytes(raw_enc), "application/zip")},
        headers=_csrf_headers(csrf),
    )
    assert r_enc.status_code == 422, r_enc.text
    assert r_enc.json()["code"] == "ZIP_ENCRYPTED"

    # 5. Disallowed file type (.html) inside ZIP -> 422
    b_html = io.BytesIO()
    with zipfile.ZipFile(b_html, "w") as zf:
        zf.writestr("main.md", "# Test\n")
        zf.writestr("evil.html", b"<html><script>alert(1)</script></html>")
    r_html = admin.post(
        "/api/v1/admin/imports/markdown",
        files={"file": ("html.zip", b_html.getvalue(), "application/zip")},
        headers=_csrf_headers(csrf),
    )
    assert r_html.status_code == 422, r_html.text
    assert r_html.json()["code"] == "UNSUPPORTED_FILE_TYPE"

    # 6. Missing required image reference in ZIP -> 422 and no document created
    b_miss = io.BytesIO()
    with zipfile.ZipFile(b_miss, "w") as zf:
        zf.writestr("main.md", "# 缺失图片测试\n\n![缺失](images/not_found.png)\n")
        zf.writestr("images/other.png", png_bytes)
    r_miss = admin.post(
        "/api/v1/admin/imports/markdown",
        files={"file": ("missing.zip", b_miss.getvalue(), "application/zip")},
        headers=_csrf_headers(csrf),
    )
    assert r_miss.status_code == 422, r_miss.text
    assert r_miss.json()["code"] == "IMPORT_REFERENCE_FAILED"
    assert r_miss.json()["details"]["failed_references"][0]["target"] == "images/not_found.png"

    # No document created by any failed ZIP import
    assert _doc_count() == initial_docs

    # Temp unpack directory and temp zip files cleaned up
    tmp_dir = media_dir / ".tmp"
    if tmp_dir.exists():
        assert list(tmp_dir.iterdir()) == []
