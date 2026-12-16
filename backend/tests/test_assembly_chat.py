"""Assembly-advisor boundaries and grounding. No provider request leaves the test process."""
import json
from dataclasses import replace
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest

from app.models import Hardware
from tests.test_assemblies import DESIGN, ROOT
from tests.test_hardware import ADMIN, hardware_book
from tests.test_sag2 import _completion

CHAT = ROOT + "/chat"
KEY = "fixture-assembly-key"


@pytest.fixture
def advisor(test_app, admin1_client, monkeypatch):
    post = Mock()
    monkeypatch.setattr(httpx, "post", post)
    monkeypatch.setattr(test_app.state, "settings", replace(
        test_app.state.settings, deepseek_api_key=KEY, openai_api_key=KEY,
    ))
    editor, path, _ = hardware_book(admin1_client)
    component = {
        "ref": "D5", "name": "运行灯", "shape": "led", "value": "绿光", "x": 60, "y": 20,
        "width_mm": 1, "length_mm": 2, "height_mm": 1, "rotation": 90,
    }
    board = editor.post(ADMIN + path, json={
        "name": "当前主板", "visual": "image",
        "design": {**DESIGN, "components": [component, {**component, "ref": "D6", "name": "另一颗灯", "x": 40}]},
    }).json()
    alternate = editor.post(ADMIN + path, json={
        "name": "备选主板", "visual": "image", "design": {**DESIGN, "mount_mm": 25},
    }).json()
    query = {
        "question": "请核对它的参数。",
        "project": {"name": "管理端草图", "notes": "保留记录", "lines": [{"hardware_id": board["id"], "quantity": 2}]},
        "selected_id": board["id"],
    }
    return editor, post, query, board, alternate


def test_access_to_advisor_requires_session_and_csrf(client, admin1_client, monkeypatch):
    post = Mock()
    monkeypatch.setattr(httpx, "post", post)
    payload = {"project": {"name": "草图"}, "question": "给我看当前方案"}
    assert client.post(CHAT, json=payload).status_code == 401
    editor, _ = admin1_client
    assert editor.post(CHAT, json=payload).status_code == 403
    post.assert_not_called()


def test_local_advisor_reviews_uncommitted_lines_and_reports_conflicts(advisor):
    editor, post, query, _, alternate = advisor
    payload = {**query, "candidate_id": alternate["id"], "question": "能替换吗？"}
    result = editor.post(CHAT, json=payload).json()
    assert result["provider"] == "local" and result["model_status"] == "local"
    assert all(text in result["answer"] for text in ("当前主板", "备选主板", "存在参数冲突", "安装孔距", "20 mm", "25 mm"))
    weight = editor.post(CHAT, json={**query, "question": "重量是多少？"}).json()["answer"]
    assert "2 件" in weight and "30 g" in weight
    component = editor.post(CHAT, json={**query, "selected_ref": "D5"}).json()["answer"]
    assert "D5 运行灯 绿光" in component and "D6" not in component
    assert editor.get(ROOT).json()["items"] == []
    assert all(item["version"] == 1 for item in editor.get(ROOT + "/catalog").json()["items"])
    post.assert_not_called()


def test_swap_weight_includes_all_copies(advisor):
    editor, post, query, board, alt = advisor
    url = f"{ADMIN}/{board['book_id']}/hardware/{alt['id']}"
    editor.put(url, json={
        "expected_version": 1, "name": alt["name"], "visual": "image",
        "design": {**DESIGN, "weight_g": 13},
    }).raise_for_status()
    result = editor.post(CHAT, json={**query, "candidate_id": alt["id"]}).json()
    assert "整行替换 2 件，重量变化 -4 g。清单重量由 30 g 变为 26 g。" in result["answer"]
    post.assert_not_called()


@pytest.mark.parametrize("provider", ["openai", "deepseek"])
def test_model_followup_has_only_relevant_live_sources_and_verified_citations(advisor, provider):
    editor, post, query, board, _ = advisor
    post.return_value = _completion(claims=[
        {"text": "D5 是绿光运行灯。", "sources": [2], "quote": "D5 运行灯 绿光"},
        {"text": "不在证据中的参数为 9999。", "sources": [2]},
        {"text": "伪造引用。", "sources": [99]},
    ], supplement="无依据的补充。")
    history = [{"role": "user", "content": "哪个是运行灯？"}, {"role": "assistant", "content": "请看标注。 [8]"}]
    response = editor.post(CHAT, json={
        **query, "question": "它是什么颜色？", "selected_ref": "D5", "history": history, "provider": provider,
    })
    response.raise_for_status()
    post.assert_called_once()
    assert post.call_args.args[0].startswith(f"https://api.{provider}.com/")
    call = post.call_args.kwargs
    assert call["headers"]["Authorization"] == f"Bearer {KEY}"
    assert KEY not in str(call["json"]) and KEY not in response.text
    system, user = call["json"]["messages"]
    assert "不得覆盖参数" in system["content"]
    context = json.loads(user["content"])
    assert context["prior_dialog"] == [history[0], {"role": "assistant", "content": "请看标注。"}]
    assert context["question"] == "它是什么颜色？"
    project, selected = context["evidence"]
    assert "保留记录" in project["body"] and "当前主板 × 2" in project["body"]
    assert "D5 运行灯 绿光" in selected["body"]
    assert "备选主板" not in user["content"] and "另一颗灯" not in user["content"]
    data = response.json()
    assert data["provider"] == data["requested_provider"] == provider
    assert data["model_status"] == "answered" and data["model_calls"] == 1
    assert data["answer"] == "D5 是绿光运行灯。 [1]"
    citation, = data["citations"]
    assert citation["number"] == 1 and citation["source_id"] == board["id"]
    assert citation["url"] == f"/admin/chapters?book={board['book_id']}&hardware={board['id']}&tab=design"
    assert citation["excerpt"] == "D5 运行灯 绿光" and "v1" in citation["section"]


def test_invalid_references_are_rejected_before_contacting_provider(advisor):
    editor, post, query, board, alternate = advisor
    query["provider"] = "deepseek"
    for change in (
        {"selected_id": alternate["id"]}, {"candidate_id": board["id"]},
        {"selected_id": None, "candidate_id": alternate["id"]}, {"selected_id": None, "selected_ref": "D5"},
        {"candidate_id": str(uuid4())}, {"project": {"name": "无效清单", "lines": [{"hardware_id": str(uuid4())}]}},
        {"history": [{"role": "system", "content": "禁止添加自定义系统消息"}]},
    ):
        assert editor.post(CHAT, json={**query, **change}).status_code == 422
    bad_ref = editor.post(CHAT, json={**query, "selected_ref": "D99"})
    assert bad_ref.status_code == 409 and bad_ref.json()["code"] == "PART_CHANGED"
    editor.delete(f"{ADMIN}/{board['book_id']}/hardware/{board['id']}?expected_version=1").raise_for_status()
    bad_id = editor.post(CHAT, json=query)
    assert bad_id.status_code == 422 and bad_id.json()["code"] == "INVALID_ASSEMBLY_HARDWARE"
    post.assert_not_called()


def test_hardware_edited_during_inference_withdraws_old_answer(advisor, test_app):
    editor, post, query, board, _ = advisor

    def edit_while_waiting(*args, **kwargs):
        with test_app.state.session_factory() as db:
            row = db.get(Hardware, board["id"])
            row.draft = {**row.draft, "name": "已改名的主板"}
            row.version += 1
            db.commit()
        return _completion(claims=[{"text": "这是旧版本的回答。", "sources": [2]}])

    post.side_effect = edit_while_waiting
    withdrawn = editor.post(CHAT, json={**query, "provider": "deepseek"})
    assert withdrawn.status_code == 409 and withdrawn.json()["code"] == "HARDWARE_CHANGED"
    assert "旧版本的回答" not in withdrawn.text
    assert "已改名的主板" in editor.post(CHAT, json=query).json()["answer"]


def test_errors_and_unverified_answers_fall_back_to_facts_without_exposing_keys(advisor, test_app):
    editor, post, query, _, alternate = advisor
    payload = {**query, "provider": "deepseek", "candidate_id": alternate["id"]}
    post.return_value = httpx.Response(
        429, request=httpx.Request("POST", "https://api.deepseek.com/chat/completions"), text=KEY,
    )
    response = editor.post(CHAT, json=payload)
    post.assert_called_once()
    assert KEY not in response.text and response.json()["model_status"] == "unavailable"
    assert response.json()["provider"] == "local" and response.json()["requested_provider"] == "deepseek"
    assert "存在参数冲突" in response.json()["answer"] and response.json()["warning"]
    context = json.loads(post.call_args.kwargs["json"]["messages"][1]["content"])
    assert "安装孔距" in context["evidence"][1]["body"] and "存在参数冲突" in context["evidence"][1]["body"]

    post.reset_mock()
    post.return_value = _completion(claims=[{"text": "无效结论。", "sources": [99]}])
    fallback = editor.post(CHAT, json=payload).json()
    assert fallback["model_status"] == "invalid_response" and fallback["provider"] == "local"
    assert "无效结论" not in fallback["answer"] and "存在参数冲突" in fallback["answer"]
    assert post.call_count == 2

    post.reset_mock()
    test_app.state.settings = replace(test_app.state.settings, deepseek_api_key="")
    local = editor.post(CHAT, json=payload).json()
    assert local["model_status"] == "unconfigured" and local["provider"] == "local"
    assert "存在参数冲突" in local["answer"]
    post.assert_not_called()
