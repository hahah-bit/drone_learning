from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from app.schemas import TASK_STATUS_ORDER

SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")


def _csrf_headers(csrf: str) -> dict[str, str]:
    return {"X-CSRF-Token": csrf, "Origin": "http://localhost:5173"}


def test_board_five_statuses_move_dates_conflict_and_overdue(
    admin1_client: tuple[TestClient, str],
    admin2_client: tuple[TestClient, str],
) -> None:
    a1, csrf1 = admin1_client
    a2, csrf2 = admin2_client

    # Default board exists from seed
    boards = a1.get("/api/v1/admin/boards").json()["items"]
    assert len(boards) == 1
    assert boards[0]["name"] == "无人机项目"
    board_id = boards[0]["id"]
    board_version = boards[0]["version"]

    # Check five columns in exact display order
    detail = a1.get(f"/api/v1/admin/boards/{board_id}").json()
    assert [c["status"] for c in detail["columns"]] == TASK_STATUS_ORDER

    # Date validation: due_date < start_date -> 422
    bad_dates = a1.post(
        f"/api/v1/admin/boards/{board_id}/tasks",
        json={
            "title": "错误日期任务",
            "start_date": "2026-12-20",
            "due_date": "2026-12-10",
        },
        headers=_csrf_headers(csrf1),
    )
    assert bad_dates.status_code == 422

    # Create tasks across all 5 statuses
    today_sh = datetime.now(SHANGHAI_TZ).date()
    yesterday = (today_sh - timedelta(days=1)).isoformat()
    tomorrow = (today_sh + timedelta(days=1)).isoformat()

    created_ids: dict[str, str] = {}
    for st in TASK_STATUS_ORDER:
        due = yesterday if st in {"todo", "done"} else tomorrow
        resp = a1.post(
            f"/api/v1/admin/boards/{board_id}/tasks",
            json={
                "title": f"任务-{st}",
                "status": st,
                "start_date": (today_sh - timedelta(days=3)).isoformat(),
                "due_date": due,
            },
            headers=_csrf_headers(csrf1),
        )
        assert resp.status_code == 201, resp.text
        data = resp.json()
        created_ids[st] = data["id"]
        board_version = data["board_version"]

        # Overdue check: past due + not done => True; past due + done => False; future => False
        if st == "todo":
            assert data["overdue"] is True
            assert data["completed_at"] is None
        elif st == "done":
            assert data["overdue"] is False
            assert data["completed_at"] is not None
        else:
            assert data["overdue"] is False

    # PATCH task rejects status / sort_order / board_id with 422
    todo_id = created_ids["todo"]
    for forbidden_field in [{"status": "done"}, {"sort_order": 999}, {"board_id": board_id}]:
        bad_patch = a1.patch(
            f"/api/v1/admin/tasks/{todo_id}",
            json={"expected_version": 1, **forbidden_field},
            headers=_csrf_headers(csrf1),
        )
        assert bad_patch.status_code == 422, forbidden_field

    # PATCH task with invalid date order -> 422
    bad_patch_date = a1.patch(
        f"/api/v1/admin/tasks/{todo_id}",
        json={"expected_version": 1, "start_date": "2026-12-25", "due_date": "2026-12-20"},
        headers=_csrf_headers(csrf1),
    )
    assert bad_patch_date.status_code == 422

    # Valid PATCH task bumps task version (1 -> 2), keeps board version unchanged
    ok_patch = a1.patch(
        f"/api/v1/admin/tasks/{todo_id}",
        json={"expected_version": 1, "title": "任务-todo-已更新"},
        headers=_csrf_headers(csrf1),
    )
    assert ok_patch.status_code == 200
    assert ok_patch.json()["version"] == 2
    assert a1.get(f"/api/v1/admin/boards/{board_id}").json()["version"] == board_version

    # Move todo task to done (placed BEFORE existing done task): sets completed_at, overdue becomes False
    done_id = created_ids["done"]
    move1 = a1.post(
        f"/api/v1/admin/tasks/{todo_id}/move",
        json={
            "expected_version": 2,
            "expected_board_version": board_version,
            "target_status": "done",
            "before_task_id": done_id,
        },
        headers=_csrf_headers(csrf1),
    )
    assert move1.status_code == 200, move1.text
    move1_data = move1.json()
    assert move1_data["task"]["status"] == "done"
    assert move1_data["task"]["completed_at"] is not None
    assert move1_data["task"]["overdue"] is False
    assert move1_data["task"]["version"] == 3
    new_board_version = move1_data["board_version"]
    assert new_board_version == board_version + 1

    # Verify ordering in done column: todo_id is now before done_id
    done_col = a1.get(f"/api/v1/admin/boards/{board_id}").json()["tasks_by_status"]["done"]
    assert [t["id"] for t in done_col] == [todo_id, done_id]
    assert done_col[0]["sort_order"] < done_col[1]["sort_order"]

    # Concurrent move by Admin 2 with stale expected_board_version -> 409 VERSION_CONFLICT
    conflict_move = a2.post(
        f"/api/v1/admin/tasks/{done_id}/move",
        json={
            "expected_version": 1,
            "expected_board_version": board_version,  # stale!
            "target_status": "in_progress",
        },
        headers=_csrf_headers(csrf2),
    )
    assert conflict_move.status_code == 409
    assert conflict_move.json()["code"] == "VERSION_CONFLICT"
    assert conflict_move.json()["details"]["current_board_version"] == new_board_version

    # Move task OUT of done -> clears completed_at, and since due_date was yesterday, overdue becomes True again!
    move_out = a1.post(
        f"/api/v1/admin/tasks/{todo_id}/move",
        json={
            "expected_version": 3,
            "expected_board_version": new_board_version,
            "target_status": "pending_verification",
        },
        headers=_csrf_headers(csrf1),
    )
    assert move_out.status_code == 200
    out_task = move_out.json()["task"]
    assert out_task["status"] == "pending_verification"
    assert out_task["completed_at"] is None
    assert out_task["overdue"] is True
    board_version_after_out = move_out.json()["board_version"]

    # Soft delete task bumps board_version and removes it from board detail
    del_resp = a1.delete(f"/api/v1/admin/tasks/{todo_id}", headers=_csrf_headers(csrf1))
    assert del_resp.status_code == 200
    assert del_resp.json()["board_version"] == board_version_after_out + 1

    pv_col = a1.get(f"/api/v1/admin/boards/{board_id}").json()["tasks_by_status"]["pending_verification"]
    assert all(t["id"] != todo_id for t in pv_col)


def test_board_create_rename_and_anchor_validation(admin1_client: tuple[TestClient, str]) -> None:
    admin, csrf = admin1_client
    b = admin.post("/api/v1/admin/boards", json={"name": "新硬件迭代"}, headers=_csrf_headers(csrf))
    assert b.status_code == 201
    bid = b.json()["id"]

    renamed = admin.patch(f"/api/v1/admin/boards/{bid}", json={"name": "硬件 V2"}, headers=_csrf_headers(csrf))
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "硬件 V2"
    bver = renamed.json()["version"]

    t1 = admin.post(
        f"/api/v1/admin/boards/{bid}/tasks",
        json={"title": "任务 A", "status": "todo"},
        headers=_csrf_headers(csrf),
    ).json()
    bver = t1["board_version"]

    # Anchor pointing to self -> 422
    self_anchor = admin.post(
        f"/api/v1/admin/tasks/{t1['id']}/move",
        json={
            "expected_version": 1,
            "expected_board_version": bver,
            "target_status": "todo",
            "before_task_id": t1["id"],
        },
        headers=_csrf_headers(csrf),
    )
    assert self_anchor.status_code == 422

    # Both before and after specified -> 422
    both_anchors = admin.post(
        f"/api/v1/admin/tasks/{t1['id']}/move",
        json={
            "expected_version": 1,
            "expected_board_version": bver,
            "target_status": "todo",
            "before_task_id": t1["id"],
            "after_task_id": t1["id"],
        },
        headers=_csrf_headers(csrf),
    )
    assert both_anchors.status_code == 422
