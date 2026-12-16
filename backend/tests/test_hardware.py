"""Template choice, public snapshots, media grants and migration compatibility."""

from dataclasses import replace
from importlib import import_module
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import select, text

from app.models import AuditEvent, Course
from app.seed_hardware import BOOK_ID, SLUG, seed_hardware
from tests.test_flows import _glb
from tests.test_media_import import _make_png

ADMIN = "/api/v1/admin/books"
CHAPTERS = "/api/v1/admin/chapters"
ASSETS = "/api/v1/admin/assets"
PUBLIC = "/api/v1/public/books"
NAV = "/api/v1/public/navigation"
FILES = "/api/v1/public/assets/"
PART = {"name": "USB", "icon": "usb", "x": 10.5, "y": 55, "links": [{"url": "/tutorials", "label": "教程"}]}
BOARD = {"name": "开发板", "visual": "esp32", "parts": [PART], "specs": [{"label": "接口", "value": "USB"}]}


def hardware_book(admin1_client):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    book = editor.post(ADMIN, json={"name": "认识硬件", "template": "hardware"}).json()
    assert book["template"] == "hardware" and book["hardware_count"] == 0
    return editor, f"/{book['id']}/hardware", book["id"]


def test_template_isolation_and_validation(client, admin1_client):
    editor, token = admin1_client
    assert editor.post(ADMIN + "/missing/hardware", json=BOARD).status_code == 403
    editor, path, book_id = hardware_book(admin1_client)
    assert client.get(ADMIN + path).status_code == 401
    assert editor.post(ADMIN, json={"name": "书", "template": "invalid"}).status_code == 422
    standard = editor.post(ADMIN, json={"name": "教程"}).json()
    assert standard["template"] == "standard"
    assert editor.post(f"{ADMIN}/{standard['id']}/hardware", json=BOARD).status_code == 404
    assert editor.patch(f"{ADMIN}/{book_id}", json={"expected_version": 1, "template": "standard"}).status_code == 422
    assert editor.post(CHAPTERS, json={"title": "参数", "course_id": book_id}).status_code == 422
    chapter = editor.post(CHAPTERS, json={"title": "参数", "course_id": standard["id"]}).json()
    assert editor.patch(f"{CHAPTERS}/{chapter['id']}", json={"course_id": book_id, "expected_version": 1}).status_code == 422
    for changes in (
        {"name": "  "}, {"visual": "remote"}, {"asset_id": str(uuid4())}, {"parts": [PART] * 7},
        {"parts": [{**PART, "x": -1}]}, {"parts": [{**PART, "y": 101}]}, {"parts": [{**PART, "icon": "unknown"}]},
        *[{"links": [{"label": "外部", "url": url}]} for url in (
            "javascript:alert(1)", "//not-local", "/\\unsafe", "http://example.org", "https://foo@example.org",
        )],
    ):
        assert editor.post(ADMIN + path, json={**BOARD, **changes}).status_code == 422
    for changes, code in (({"parts": []}, "MISSING_PARTS"), ({"visual": "image"}, "MISSING_ASSET")):
        draft = editor.post(ADMIN + path, json={**BOARD, **changes}).json()
        result = editor.post(f"{ADMIN}{path}/{draft['id']}/publish", json={"expected_version": 1})
        assert result.status_code == 422 and result.json()["code"] == code
    assert all(item["version"] == 1 for item in editor.get(ADMIN + path).json()["items"])
    assert client.get(PUBLIC + path).json()["items"] == []
    assert client.get(NAV).json()["courses"] == []


def test_snapshots_order_visibility_and_version_conflicts(client, admin1_client, test_app):
    editor, path, book_id = hardware_book(admin1_client)
    board = editor.post(ADMIN + path, json=BOARD).json()
    item = f"{ADMIN}{path}/{board['id']}"
    assert board["version"] == 1 and board["status"] == "draft"
    assert editor.delete(f"{ADMIN}/{book_id}").status_code == 409
    other = editor.post(ADMIN, json={"name": "其他硬件", "template": "hardware"}).json()
    assert editor.put(f"{ADMIN}/{other['id']}/hardware/{board['id']}", json={**BOARD, "expected_version": 1}).status_code == 404
    before = editor.post(item + "/publish", json={"expected_version": 1}).json()
    assert before["status"] == "published" and not before["has_changes"]
    assert editor.delete(item + "?expected_version=2").status_code == 409
    second = editor.post(ADMIN + path, json={**BOARD, "name": "Pico", "visual": "pico", "sort_order": 10}).json()
    nav_book = client.get(NAV).json()["courses"][0]
    assert nav_book["id"] == book_id and nav_book["hardware_count"] == 1 and nav_book["chapters"] == []
    assert nav_book["template"] == "hardware"
    books = {b["id"]: b for b in editor.get(ADMIN).json()["items"]}
    assert books[book_id]["hardware_count"] == 2
    edit = {**BOARD, "name": "新版本", "sort_order": 20, "expected_version": 2}
    draft = editor.put(item, json=edit).json()
    assert draft["has_changes"] and draft["status"] == "published"
    assert client.get(PUBLIC + path).json()["items"] == [before]
    assert editor.put(item, json=edit).status_code == 409
    assert editor.post(item + "/unpublish", json={"expected_version": 2}).status_code == 409
    assert editor.post(item + "/publish", json={"expected_version": 2}).status_code == 409
    editor.post(f"{ADMIN}{path}/{second['id']}/publish", json={"expected_version": 1}).raise_for_status()
    assert [i["name"] for i in client.get(PUBLIC + path).json()["items"]] == ["开发板", "Pico"]
    assert [i["name"] for i in editor.get(ADMIN + path).json()["items"]] == ["Pico", "新版本"]
    editor.post(item + "/publish", json={"expected_version": 3}).raise_for_status()
    assert [i["name"] for i in client.get(PUBLIC + path).json()["items"]] == ["Pico", "新版本"]
    editor.post(item + "/unpublish", json={"expected_version": 4}).raise_for_status()
    assert board["id"] not in client.get(PUBLIC + path).text
    assert editor.delete(item + "?expected_version=5").status_code == 200
    assert board["id"] not in editor.get(ADMIN + path).text
    with test_app.state.session_factory() as db:
        assert set(db.scalars(select(AuditEvent.action).where(AuditEvent.object_id == board["id"]))) == {
            "hardware.create", "hardware.update", "hardware.publish", "hardware.unpublish", "hardware.delete",
        }


def test_media_and_book_permissions(client, admin1_client, test_app, tmp_path):
    test_app.state.settings = replace(test_app.state.settings, media_root=str(tmp_path))
    editor, path, book_id = hardware_book(admin1_client)
    book_url = f"{ADMIN}/{book_id}"
    image = editor.post(ASSETS, files={"file": ("part.png", _make_png())}).json()
    model = editor.post(ASSETS, files={"file": ("part.glb", _glb())}).json()
    for kind, asset in (("esp32", image), ("glb", image), ("image", model)):
        assert editor.post(ADMIN + path, json={**BOARD, "visual": kind, "asset_id": asset["id"]}).status_code == 422
    draft = editor.post(ADMIN + path, json={**BOARD, "visual": "image", "asset_id": image["id"]}).json()
    item = f"{ADMIN}{path}/{draft['id']}"
    assert client.get(FILES + image["id"]).status_code == 404
    assert editor.delete(image["url"]).status_code == 409
    editor.post(item + "/publish", json={"expected_version": 1}).raise_for_status()
    assert client.get(FILES + image["id"]).status_code == 200
    assert [i["reference_count"] for i in editor.get(ASSETS).json()["items"] if i["id"] == image["id"]] == [2]
    editor.put(item, json={**BOARD, "visual": "glb", "asset_id": model["id"], "expected_version": 2}).raise_for_status()
    assert client.get(FILES + image["id"]).status_code == 200
    assert client.get(FILES + model["id"]).status_code == 404
    for asset in (image, model):
        assert editor.delete(asset["url"]).status_code == 409
    editor.post(item + "/publish", json={"expected_version": 3}).raise_for_status()
    assert client.get(FILES + model["id"]).content == _glb()
    assert client.get(FILES + image["id"]).status_code == 404
    assert editor.delete(image["url"]).status_code == 200
    hidden = editor.patch(book_url, json={"visible": False, "expected_version": 1}).json()
    assert hidden["hardware_count"] == 1
    assert client.get(FILES + model["id"]).status_code == 404
    assert client.get(PUBLIC + path).status_code == 404
    assert client.get(NAV).json()["courses"] == []
    assert editor.get(ADMIN + path).json()["items"][0]["asset_id"] == model["id"]
    editor.patch(book_url, json={"visible": True, "expected_version": 2}).raise_for_status()
    assert client.get(FILES + model["id"]).status_code == 200
    editor.post(item + "/unpublish", json={"expected_version": 4}).raise_for_status()
    assert client.get(FILES + model["id"]).status_code == 404
    assert editor.delete(model["url"]).status_code == 409
    assert editor.delete(item + "?expected_version=5").status_code == 200
    assert editor.delete(model["url"]).status_code == 200
    assert editor.delete(book_url).status_code == 200
    assert editor.post(ADMIN + path, json=BOARD).status_code == 404
    assert client.get(PUBLIC + path).status_code == 404


def test_upgrade_and_shared_presets(client, admin1_client, test_app):
    migration = import_module("migrations.versions.0006_hardware")
    with test_app.state.engine.begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            migration.downgrade()
            migration.upgrade()
            migration.upgrade()
        assert not conn.execute(text("PRAGMA foreign_key_check")).all()
    with test_app.state.session_factory() as db:
        assert set(db.scalars(select(Course.template))) == {"standard"}
        assert seed_hardware(db) == 4
    path = f"/{BOOK_ID}/hardware"
    boards = client.get(PUBLIC + path).json()["items"]
    assert [b["visual"] for b in boards] == ["esp32", "pico", "uno", "quadcopter"]
    assert all(len(b["parts"]) == 6 for b in boards)
    assert {p["icon"] for p in boards[-1]["parts"]} == {"rotor", "motor", "frame", "battery", "shell", "camera"}
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    editor.put(f"{ADMIN}{path}/{boards[0]['id']}", json={**BOARD, "expected_version": 1}).raise_for_status()
    with test_app.state.session_factory() as db:
        assert seed_hardware(db) == 0
    assert editor.get(ADMIN + path).json()["items"][0]["name"] == BOARD["name"]
    assert client.get(PUBLIC + path).json()["items"] == boards


def test_seed_existing_atlas_adds_only_quadcopter_and_respects_removals(client, admin1_client, test_app):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    path = f"/{BOOK_ID}/hardware"
    with test_app.state.session_factory() as db:
        db.add(Course(id=BOOK_ID, slug=SLUG, template="hardware", name="编辑后的图鉴"))
        db.commit()
    old = editor.post(ADMIN + path, json=BOARD).json()
    with test_app.state.session_factory() as db:
        assert seed_hardware(db) == 1
        assert seed_hardware(db) == 0
        assert db.get(Course, BOOK_ID).name == "编辑后的图鉴"
    quad, = client.get(PUBLIC + path).json()["items"]
    assert quad["visual"] == "quadcopter" and quad["status"] == "published"
    assert editor.get(ADMIN + path).json()["items"] == [old, quad]
    endpoint = f"{ADMIN}{path}/{quad['id']}"
    # Even replacing the original preset with a different model must not re-create it.
    editor.put(endpoint, json={**BOARD, "expected_version": 1}).raise_for_status()
    editor.post(endpoint + "/unpublish", json={"expected_version": 2}).raise_for_status()
    with test_app.state.session_factory() as db:
        assert seed_hardware(db) == 0
    assert client.get(PUBLIC + path).json()["items"] == []
    editor.delete(endpoint + "?expected_version=3").raise_for_status()
    with test_app.state.session_factory() as db:
        assert seed_hardware(db) == 0
    assert editor.get(ADMIN + path).json()["items"] == [old]


def test_seed_ignores_custom_atlas_and_manually_added_quadcopter(admin1_client, test_app):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    with test_app.state.session_factory() as db:
        custom = Course(slug=SLUG, template="hardware", name="自建图鉴")
        db.add(custom)
        db.commit()
        assert seed_hardware(db) == 0
        assert db.get(Course, BOOK_ID) is None
        custom.slug = "custom-atlas"
        db.commit()
        db.add(Course(id=BOOK_ID, slug=SLUG, template="hardware", name="认识硬件"))
        db.commit()
    path = f"{ADMIN}/{BOOK_ID}/hardware"
    draft = editor.post(path, json={**BOARD, "visual": "quadcopter"}).json()
    with test_app.state.session_factory() as db:
        assert seed_hardware(db) == 0
    assert editor.get(path).json()["items"] == [draft]
