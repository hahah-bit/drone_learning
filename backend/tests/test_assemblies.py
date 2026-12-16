"""Admin projects keep live references to the hardware book, not copied modules."""
from importlib import import_module
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import select

from app.models import AuditEvent
from tests.test_hardware import ADMIN, BOARD, PUBLIC, hardware_book


ROOT = "/api/v1/admin/assemblies"
DESIGN = {
    "kind": "board", "role": "主板", "voltage_min": 4.5, "voltage_max": 5.5, "current_a": 1.2, "weight_g": 15,
    "width_mm": 32, "length_mm": 33, "height_mm": 2, "mount_mm": 20, "interfaces": ["USB", "I²C"],
}


def test_private_routes_and_migration(test_app, client, admin1_client):
    migration = import_module("migrations.versions.0007_assemblies")
    with test_app.state.engine.begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            migration.downgrade()
            migration.upgrade()
            migration.upgrade()
    assert client.get(ROOT).status_code == 401
    assert client.get(ROOT + "/catalog").status_code == 401
    assert client.get("/api/v1/public/assemblies").status_code == 404
    editor, token = admin1_client
    assert editor.post(ROOT, json={"name": "测试"}).status_code == 403
    assert editor.post(ROOT + "/compare", json={"old_id": str(uuid4()), "new_id": str(uuid4())}).status_code == 403
    assert editor.get(ROOT).json() == {"items": []}
    editor.headers.update({"X-CSRF-Token": token})
    saved = editor.post(ROOT, json={"name": " 空清单 "}).json()
    assert saved["name"] == "空清单" and saved["lines"] == [] and saved["version"] == 1


def test_catalog_live_edits_project_repair_and_versioning(admin1_client, client, test_app):
    editor, path, book_id = hardware_book(admin1_client)
    source = ADMIN + path
    editor.post(ADMIN, json={"name": "普通书"}).raise_for_status()
    board = editor.post(source, json=BOARD).json()
    board_url = source + "/" + board["id"]
    editor.post(board_url + "/publish", json={"expected_version": 1}).raise_for_status()
    motor = editor.post(source, json={"name": "电机", "visual": "image", "design": {"kind": "motor"}}).json()
    camera = editor.post(source, json={"name": "镜头", "visual": "image", "design": {"kind": "camera"}}).json()
    catalog = editor.get(ROOT + "/catalog").json()
    assert catalog["books"] == [{"id": book_id, "name": "认识硬件"}]
    assert [i["id"] for i in catalog["items"]] == [board["id"], motor["id"], camera["id"]]
    assert catalog["items"][0]["design"]["kind"] == "board"
    lines = [
        {"hardware_id": board["id"]},
        {"hardware_id": motor["id"], "quantity": 4, "x": 42.5, "y": -10, "z": 2, "rotation": -90},
        {"hardware_id": camera["id"]},
    ]
    data = {"name": "样机", "notes": "记录设计目标", "lines": lines}
    response = editor.post(ROOT, json=data)
    assert response.status_code == 201, response.text
    project = response.json()
    endpoint = ROOT + "/" + project["id"]
    assert project["lines"][1] == lines[1]
    assert set(project["lines"][0]) == {"hardware_id", "quantity", "x", "y", "z", "rotation"}
    editor.put(board_url, json={**BOARD, "name": "更新的草稿", "design": DESIGN, "expected_version": 2}).raise_for_status()
    assert client.get(PUBLIC + path).json()["items"][0]["name"] == BOARD["name"]
    editor.patch(f"{ADMIN}/{book_id}", json={"visible": False, "expected_version": 1}).raise_for_status()
    updated = editor.get(ROOT + "/catalog").json()["items"][0]
    assert updated["name"] == "更新的草稿" and updated["design"]["mount_mm"] == 20 and updated["version"] == 3
    assert editor.get(ROOT).json()["items"] == [project]

    # Removed and demoted entries stay visible as unresolved IDs, but cannot be saved again.
    editor.put(source + "/" + motor["id"], json={
        "name": "元器件", "visual": "image", "design": {"kind": "component"}, "expected_version": 1,
    }).raise_for_status()
    editor.delete(source + "/" + camera["id"] + "?expected_version=1").raise_for_status()
    assert editor.get(ROOT + "/catalog").json()["items"] == [updated]
    payload = {**data, "expected_version": 1}
    bad = editor.put(endpoint, json=payload)
    assert bad.status_code == 422
    assert set(bad.json()["details"]["hardware_ids"]) == {motor["id"], camera["id"]}
    assert editor.get(ROOT).json()["items"] == [project]
    repaired = {**payload, "lines": lines[:1]}
    assert editor.put(endpoint, json=repaired).json()["version"] == 2
    assert editor.put(endpoint, json=repaired).status_code == 409
    assert editor.delete(endpoint + "?expected_version=1").status_code == 409
    editor.delete(endpoint + "?expected_version=2").raise_for_status()
    assert editor.get(ROOT).json()["items"] == []
    assert editor.put(endpoint, json=repaired).status_code == 404
    assert editor.delete(endpoint + "?expected_version=3").status_code == 404
    with test_app.state.session_factory() as db:
        events = db.scalars(select(AuditEvent.action).where(AuditEvent.object_id == project["id"]))
        assert sorted(events) == ["assembly.create", "assembly.delete", "assembly.update"]


def test_assembly_accepts_only_modules_and_valid_placements(admin1_client):
    editor, path, _ = hardware_book(admin1_client)
    for fields in [
        {"visual": "quadcopter"}, {"visual": "image"}, {"visual": "image", "design": {"kind": "component"}},
        {"visual": "image", "design": {"kind": "other"}},
    ]:
        item = editor.post(ADMIN + path, json={"name": "其他类型", **fields}).json()
        data = {"name": "组装方案", "lines": [{"hardware_id": item["id"]}]}
        assert editor.post(ROOT, json=data).json()["code"] == "INVALID_ASSEMBLY_HARDWARE"
    assert editor.get(ROOT + "/catalog").json()["items"] == []
    lines = [{"hardware_id": editor.post(ADMIN + path, json=BOARD).json()["id"], "quantity": 16} for _ in range(3)]
    for payload in [
        {"name": "  "}, {"design": DESIGN}, {"lines": [lines[0], lines[0]]}, {"lines": lines},
        *[{"lines": [{**lines[0], **change}]} for change in (
            {"quantity": 0}, {"quantity": 17}, {"quantity": True}, {"quantity": 1.5}, {"name": "覆写"},
            {"x": 1001}, {"y": -1001}, {"z": "1.5"}, {"rotation": -361}, {"hardware_id": str(uuid4())},
        )],
    ]:
        assert editor.post(ROOT, json={"name": "组装方案", **payload}).status_code == 422
    assert editor.post(ROOT, json={"name": "上限", "lines": lines[:2]}).status_code == 201


def test_swap_checks_are_directional_and_read_only(admin1_client):
    editor, path, _ = hardware_book(admin1_client)

    def add(**specs):
        payload = {"name": "样件", "visual": "image", "design": {**DESIGN, **specs}}
        return editor.post(ADMIN + path, json=payload).json()["id"]

    def compare(old_id, new_id):
        reply = editor.post(ROOT + "/compare", json={"old_id": old_id, "new_id": new_id})
        reply.raise_for_status()
        report = reply.json()
        return report["status"], {c["label"]: c["status"] for c in report["checks"]}

    original = add()
    candidate = add(voltage_min=3, interfaces=["usb", "I2C", "UART"], weight_g=14)
    assert compare(original, candidate)[0] == "match"
    verdict, statuses = compare(candidate, original)
    assert verdict == "conflict" and statuses["供电范围"] == statuses["接口"] == "conflict"
    verdict, statuses = compare(original, add(current_a=2, length_mm=34, mount_mm=None))
    assert verdict == "unknown" and statuses["峰值需求电流"] == statuses["安装孔距"] == "unknown"
    assert compare(original, add(mount_mm=18))[0] == "conflict"
    assert compare(original, add(kind="motor"))[0] == "conflict"
    assert compare(original, add(interfaces=[], role="", voltage_max=None))[0] == "unknown"
    assert editor.get(ROOT).json()["items"] == []
    assert all(item["version"] == 1 for item in editor.get(ROOT + "/catalog").json()["items"])
