"""Flows keep published text and file grants independent of drafts."""

from dataclasses import replace
from importlib import import_module
import json
import struct
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import select, text

from app.models import AuditEvent
from app.routers.flows import FlowContent, create_published_flow
from tests.test_media_import import _make_png


ADMIN = "/api/v1/admin/flows"
PUBLIC = "/api/v1/public/flows"
ASSETS = "/api/v1/admin/assets"
FILES = "/api/v1/public/assets/"


def test_process_example_installs_once_and_preserves_edits(client, admin1_client, test_app):
    from app.seed_flows import seed_flows

    with test_app.state.session_factory() as db:
        assert seed_flows(db) == 4
    stages = client.get(PUBLIC).json()["items"]
    assert [s["cover"] for s in stages] == ["frame", "pcb", "assembly", "vision"]
    pcb = stages[1]
    assert [s["depth"] for s in pcb["sections"][:3]] == [1, 2, 3]
    assert {"pcb-photo", "schematic", "rc-plot"} <= {s["image"] for s in pcb["sections"]}
    assert pcb["sections"][0]["model"] == "pcb"
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    path = f"{ADMIN}/{pcb['id']}"
    version = editor.get(path).json()["version"]
    editor.put(path, json={"expected_version": version, "title": "课堂记录"}).raise_for_status()
    with test_app.state.session_factory() as db:
        assert seed_flows(db) == 0
    assert editor.get(path).json()["title"] == "课堂记录"
    assert client.get(PUBLIC).json()["items"] == stages


def _glb(**overrides):
    # A single triangle using an embedded, uncompressed vertex buffer.
    data = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    doc = {
        "asset": {"version": "2.0"}, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "buffers": [{"byteLength": len(data)}], "bufferViews": [{"buffer": 0, "byteLength": len(data)}],
        "accessors": [{"type": "VEC3", "componentType": 5126, "count": 3, "bufferView": 0,
                       "min": [0, 0, 0], "max": [1, 1, 0]}],
        **overrides,
    }
    raw = json.dumps(doc).encode()
    raw += b" " * (-len(raw) % 4)
    return (struct.pack("<4sIII4s", b"glTF", 2, 28 + len(raw) + len(data), len(raw), b"JSON") +
            raw + struct.pack("<I4s", len(data), b"BIN\x00") + data)


def test_milestone_versions_visibility_order_and_permissions(client, admin1_client, test_app):
    editor, csrf = admin1_client
    assert client.get(ADMIN).status_code == 401
    assert editor.post(ADMIN, json={"title": "draft"}).status_code == 403
    editor.headers.update({"X-CSRF-Token": csrf})
    created = editor.post(ADMIN, json={"title": "目录", "sort_order": 10, "cover": "frame"}).json()
    url = f"{ADMIN}/{created['id']}"
    assert not created["published"] and created["version"] == 1
    assert created == editor.get(url).json()
    assert created["id"] not in client.get(PUBLIC).text
    assert editor.post(url + "/publish", json={"expected_version": 1}).json()["published"]
    assert editor.delete(url + "?expected_version=2").status_code == 409
    second = editor.post(ADMIN, json={"title": "阶段二", "sort_order": 20}).json()
    other = f"{ADMIN}/{second['id']}"
    editor.post(other + "/publish", json={"expected_version": 1}).raise_for_status()
    saved = editor.put(url, json={
        "title": "详细展示", "sort_order": 30, "cover": "pcb", "expected_version": 2,
        "sections": [
            {"title": "定义", "body": "说明", "model": "pcb", "image": "schematic"},
            {"title": "原理", "depth": 2, "formula": "x^2", "checklist": ["复核"]},
            {"title": "计算", "depth": 3, "code": "  print(x)", "language": "python",
             "parameters": [{"name": "x", "value": "3", "unit": ""}]},
        ],
        "references": [{"title": "站内教材", "url": "/tutorials"}],
    }).json()
    assert saved["published"] and saved["has_unpublished_changes"] and saved["version"] == 3
    assert saved["sections"][2]["code"] == "  print(x)"
    assert editor.put(url, json={"title": "old", "expected_version": 2}).status_code == 409
    assert editor.post(url + "/publish", json={"expected_version": 2}).status_code == 409
    assert editor.post(url + "/unpublish", json={"expected_version": 2}).status_code == 409

    def visible():
        return [item for item in client.get(PUBLIC).json()["items"] if item["id"] in {created["id"], second["id"]}]

    before = visible()
    assert [item["title"] for item in before] == ["目录", "阶段二"]
    assert all(field not in before[0] for field in ["draft", "version", "published", "has_unpublished_changes"])
    released = editor.post(url + "/publish", json={"expected_version": 3}).json()
    assert not released["has_unpublished_changes"]
    assert [item["title"] for item in visible()] == ["阶段二", "详细展示"]
    assert editor.post(url + "/unpublish", json={"expected_version": 4}).status_code == 200
    assert len(visible()) == 1
    assert editor.delete(url + "?expected_version=5").status_code == 200
    assert editor.get(url).status_code == 404
    assert created["id"] not in editor.get(ADMIN).text
    with test_app.state.session_factory() as db:
        assert set(db.scalars(select(AuditEvent.action).where(AuditEvent.object_id == created["id"]))) == {
            "flow.create", "flow.update", "flow.publish", "flow.unpublish", "flow.delete",
        }


def test_flow_validation(admin1_client):
    editor, csrf = admin1_client
    editor.headers.update({"X-CSRF-Token": csrf})
    for changes in [
        {"title": "  "},
        {"sections": [{"title": "no", "depth": 2}]},
        {"sections": [{"title": "ok"}, {"title": "no", "depth": 3}]},
        {"sections": [{"title": "模型", "model": "https://example.com/a.glb"}]},
        {"cover": str(uuid4())},
        *[{"references": [{"title": "说明", "url": url}]} for url in
          ("javascript:alert(0)", "//not-an-internal-link", "/\\host.name", "https://no@credentials.invalid")],
    ]:
        assert editor.post(ADMIN, json={"title": "test", **changes}).status_code == 422


def test_flow_media_references_survive_draft_edits_and_revoke_on_unpublish(client, admin1_client, test_app, tmp_path):
    test_app.state.settings = replace(test_app.state.settings, media_root=str(tmp_path))
    editor, csrf = admin1_client
    editor.headers.update({"X-CSRF-Token": csrf})
    model = editor.post(ASSETS, files={"file": ("part.glb", _glb())}).json()
    image = editor.post(ASSETS, files={"file": ("part.png", _make_png())}).json()
    assert model["mime_type"] == "model/gltf-binary"
    assert editor.get(model["url"]).content == _glb()
    assert editor.post("/api/v1/admin/documents", json={
        "title": "教学文档", "type": "workflow", "body_md": f"![media](asset://{model['id']})",
    }).status_code == 422
    assert editor.post(ADMIN, json={"title": "test", "cover": model["id"]}).status_code == 422
    assert editor.post(ADMIN, json={"title": "test", "sections": [{"title": "图", "model": image["id"]}]}).status_code == 422
    step = editor.post(ADMIN, json={
        "title": "素材", "cover": image["id"],
        "sections": [{"title": "对照", "image": image["id"], "model": model["id"]}],
    }).json()
    url = f"{ADMIN}/{step['id']}"
    for item in (image, model):
        assert client.get(FILES + item["id"]).status_code == 404
        assert editor.delete(item["url"]).status_code == 409
    assert editor.post(url + "/publish", json={"expected_version": 1}).status_code == 200
    assert {item["reference_count"] for item in editor.get(ASSETS).json()["items"]} == {2}
    new_image = editor.post(ASSETS, files={"file": ("new.png", _make_png())}).json()
    assert editor.put(url, json={"title": "替换", "cover": new_image["id"], "expected_version": 2}).status_code == 200
    for item in (image, model):
        assert client.get(FILES + item["id"]).status_code == 200
        assert editor.delete(item["url"]).status_code == 409
    assert client.get(FILES + new_image["id"]).status_code == 404
    assert editor.post(url + "/publish", json={"expected_version": 3}).status_code == 200
    for item in (image, model):
        assert client.get(FILES + item["id"]).status_code == 404
        assert editor.delete(item["url"]).status_code == 200
    assert client.get(FILES + new_image["id"]).status_code == 200
    assert editor.post(url + "/unpublish", json={"expected_version": 4}).status_code == 200
    assert client.get(FILES + new_image["id"]).status_code == 404
    assert editor.delete(new_image["url"]).status_code == 409
    assert editor.delete(url + "?expected_version=5").status_code == 200
    assert editor.delete(new_image["url"]).status_code == 200


def test_glb_rejects_nonportable_assets(admin1_client, tmp_path, test_app):
    test_app.state.settings = replace(test_app.state.settings, media_root=str(tmp_path))
    editor, csrf = admin1_client
    editor.headers.update({"X-CSRF-Token": csrf})
    for data in (
        b"invalid", _glb()[:-1], _glb(images=[{"uri": "https://example.com/texture.png"}]),
        _glb(extensionsUsed=["KHR_draco_mesh_compression"]), _glb(nodes=[{"children": [0]}]),
        _glb(buffers=[{"byteLength": 36, "uri": "data:text/html;base64,xxx"}]),
        _glb(bufferViews=[{"buffer": 0, "byteLength": 37}]),
    ):
        response = editor.post(ASSETS, files={"file": ("part.glb", data)})
        assert response.status_code == 422 and response.json()["code"] == "INVALID_GLB"


def test_upgrade_and_create_example(client, test_app):
    migration = import_module("migrations.versions.0005_flows")
    with test_app.state.engine.begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            migration.downgrade()
            migration.upgrade()
            migration.upgrade()
        assert not conn.execute(text("PRAGMA foreign_key_check")).all()
    with test_app.state.session_factory() as db:
        example = create_published_flow(db, FlowContent(title="样例"))
        db.commit()
    assert client.get(PUBLIC).json()["items"][0]["id"] == example.id
