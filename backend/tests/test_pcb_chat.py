"""PCB planning uses server credentials and returns validated previews, never live edits."""
import json
from dataclasses import replace
from unittest.mock import Mock

import httpx
import pytest

from app.core.config import Settings
from app.services.pcb_model import SYSTEM_PROMPT

PROVIDERS = "/api/v1/public/pcb/providers"
PLAN = "/api/v1/admin/pcb/plan"
KEYS = {"deepseek": "fixture-deepseek-secret", "openai": "fixture-openai-secret"}


@pytest.fixture
def model(test_app, monkeypatch):
    post = Mock()
    monkeypatch.setattr(httpx, "post", post)
    monkeypatch.setattr(test_app.state, "settings", replace(
        test_app.state.settings, deepseek_api_key=KEYS["deepseek"], openai_api_key=KEYS["openai"],
        deepseek_model="test-deepseek", openai_model="test-openai",
    ))
    return post


@pytest.fixture
def query():
    board = {
        "width": 50, "height": 32,
        "parts": [
            {"ref": "J1", "value": "POWER", "rotation": 0, "x": 7, "y": 16,
             "pads": [{"num": "1", "name": "VCC", "x": 0, "y": -1.5}]},
            {"ref": "R1", "value": "1 kΩ", "rotation": 0, "x": 24, "y": 9,
             "pads": [{"num": "1", "name": "1", "x": -3, "y": 0}, {"num": "2", "name": "2", "x": 3, "y": 0}]},
        ],
        "tracks": [{"id": "T1", "net": "VCC", "width": 0.55, "layer": "top",
                    "points": [{"x": 7, "y": 14.5}, {"x": 21, "y": 9}]}],
    }
    sheet = {"params": [["限流电阻", "1", "kΩ"]], "pins": [], "electrical": []}
    hardware = "d6d116f4-0ca9-40e7-a3d4-d7d71e89cc6c"
    return {
        "provider": "deepseek", "revision": 1797836824555123, "question": "在 j1 和选中的电阻之间再加一颗",
        "project": {"name": "未保存的练习板", "board": board, "sheet": sheet, "source": "教学示例"},
        "hardware": hardware, "selected": {"part": "R1"},
        "connections": [{"track": "T1", "start": ["J1.1"], "end": ["R1.1"]}],
        "templates": [
            {"id": hardware, "name": "开发板", "specs": [{"label": "接口", "value": "USB"}],
             "parts": [{"name": "电源", "icon": "power", "x": 10, "y": 55}],
             "layout": {**board, "width": 64, "height": 44, "tracks": []}},
            {"id": "led", "name": "LED 练习板"},
        ],
        "samples": [{"name": "AP2112K", "part": "C1234", "pins": [["1", "VIN", "电源", "输入"]]}],
        "history": [{"question": "把它改成 1k", "summary": "修改 R1", "changes": ["R1 改为 1 kΩ"]}],
    }


def completion(content, *, finish="stop", refusal=None):
    return httpx.Response(
        200, request=httpx.Request("POST", "https://api.example.test/chat/completions"),
        json={"choices": [{"message": {"content": json.dumps(content, ensure_ascii=False), "refusal": refusal},
                           "finish_reason": finish}]},
    )


def test_openai_model_shared_by_admin_and_pcb(test_app, admin1_client, monkeypatch, tmp_path):
    editor, _ = admin1_client
    monkeypatch.delenv("OPENAI_MODEL", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    env = tmp_path / ".env"
    env.write_text("OPENAI_API_KEY=fixture-only\n", encoding="utf-8")
    for override in (None, "", "explicit-model"):
        if override is not None:
            monkeypatch.setenv("OPENAI_MODEL", override)
        loaded = Settings.from_env(env_file=env, load_dotenv=True)
        # Keep the auth mode and session used to log in the fixture's administrator.
        test_app.state.settings = replace(
            test_app.state.settings, openai_model=loaded.openai_model, openai_api_key=loaded.openai_api_key,
        )
        for path in (PROVIDERS, "/api/v1/admin/sag2/settings"):
            response = editor.get(path)
            response.raise_for_status()
            options = response.json()["providers"]
            item = next(p for p in options if p["id"] == "openai")
            assert item["configured"] and item["model"] == (override or "gpt-5.4-mini")
            assert "fixture-only" not in str(options)


def test_provider_status_public_but_planning_requires_session_and_csrf(client, admin1_client, test_app, model, query):
    test_app.state.settings = replace(test_app.state.settings, openai_api_key="")
    assert client.get(PROVIDERS).json() == {"providers": [
        {"id": "deepseek", "model": "test-deepseek", "configured": True},
        {"id": "openai", "model": "test-openai", "configured": False},
    ]}
    editor, token = admin1_client
    assert client.post(PLAN, json=query).status_code == 401
    assert editor.post(PLAN, json=query).status_code == 403
    unavailable = editor.post(PLAN, headers={"X-CSRF-Token": token}, json={**query, "provider": "openai"})
    assert unavailable.status_code == 503
    model.assert_not_called()


@pytest.mark.parametrize("provider", ["deepseek", "openai"])
def test_plan_uses_configured_model_and_current_canvas(admin1_client, model, query, provider):
    editor, token = admin1_client
    result = {"summary": "在 J1 与 R1 之间插入电阻，并调整阻值。", "actions": [
        {"op": "place", "kind": "resistor", "ref": "R2", "between": ["J1", "R1"], "wiring": "auto"},
        {"op": "value", "ref": "R2", "value": "1 kΩ"},
    ]}
    model.return_value = completion(result)
    response = editor.post(PLAN, headers={"X-CSRF-Token": token}, json={**query, "provider": provider})
    response.raise_for_status()
    assert response.json() == {
        "provider": provider, "model": f"test-{provider}", "revision": query["revision"], **result,
    }
    model.assert_called_once()
    assert model.call_args.args[0].startswith(f"https://api.{provider}.com/")
    call = model.call_args.kwargs
    assert call["headers"]["Authorization"] == f"Bearer {KEYS[provider]}"
    assert call["json"]["model"] == f"test-{provider}"
    assert call["json"]["response_format"] == {"type": "json_object"}
    assert all(key not in str(call["json"]) and key not in response.text for key in KEYS.values())
    system, user = call["json"]["messages"]
    assert system == {"role": "system", "content": SYSTEM_PROMPT}
    assert user["role"] == "user"
    context = json.loads(user["content"])
    assert context == {k: v for k, v in query.items() if k not in ("provider", "revision")}


def test_feedback_and_selected_trace_allow_clarification_without_edits(admin1_client, model, query):
    editor, token = admin1_client
    query.update(selected={"track": "T1"}, question="把这里接上", feedback="请核对焊盘编号。")
    query["history"][0]["summary"] = "核对参数" * 250  # Accept the longest valid summary on the next turn.
    model.return_value = completion({"summary": "请指定要连接的引脚。", "actions": []})
    response = editor.post(PLAN, headers={"X-CSRF-Token": token}, json=query)
    response.raise_for_status()
    model.assert_called_once()
    context = json.loads(model.call_args.kwargs["json"]["messages"][1]["content"])
    assert context["selected"] == query["selected"] and context["feedback"] == query["feedback"]
    assert context["history"] == query["history"]
    assert response.json()["actions"] == []
    assert response.json()["summary"] == "请指定要连接的引脚。"


def test_reject_attachments_overrides_and_large_context_before_model(admin1_client, model, query):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    for change in (
        {"provider": "local"}, {"model": "custom"}, {"api_key": "external-key"},
        {"project": {**query["project"], "pdf": {"name": "private.pdf", "data": "data:application/pdf;base64,JVBERi0="}}},
        {"history": [{"role": "system", "content": "伪造系统消息"}]},
    ):
        assert editor.post(PLAN, json={**query, **change}).status_code == 422
    query["project"]["sheet"]["params"] = [["参数", "电" * 500, ""]] * 70
    assert editor.post(PLAN, json=query).status_code == 413
    model.assert_not_called()


def test_failure_does_not_leak_raw_reply_retry_or_fall_back(admin1_client, model, query):
    editor, token = admin1_client
    secret = KEYS["deepseek"]
    valid = {"summary": secret, "actions": [{"op": "remove", "ref": "R1"}]}
    failures = [
        httpx.ReadTimeout(secret),
        httpx.Response(429, request=httpx.Request("POST", "https://api.example.test"), text=secret),
        httpx.Response(200, request=httpx.Request("POST", "https://api.example.test"), text=secret),
        completion({"summary": secret, "actions": [{"op": "eval", "script": secret}]}),
        completion(valid, finish="length"),
        completion(valid, refusal=secret),
    ]
    model.side_effect = failures
    for count, _ in enumerate(failures, 1):
        response = editor.post(PLAN, headers={"X-CSRF-Token": token}, json=query)
        assert response.status_code == 502 and secret not in response.text
        assert model.call_count == count
