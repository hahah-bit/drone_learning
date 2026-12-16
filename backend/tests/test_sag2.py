from __future__ import annotations

import io
import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from unittest.mock import Mock

import httpx
import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from sqlalchemy import select

from app.models import Chapter
from app.sag_models import SagChunk, SagSource
from app.seed_sag2 import READINGS
from app.services.sag2 import add_document_source

BASE = "/api/v1/admin/sag2"


def test_admin_only_ingestion_dedup_selection_and_removal(client, admin1_client, test_app):
    editor, token = admin1_client
    headers = {"X-CSRF-Token": token}
    assert client.get(f"{BASE}/settings").status_code == 401
    assert client.get(f"{BASE}/sources").status_code == 401
    assert client.post(f"{BASE}/chat", json={"question": "资料"}).status_code == 401
    assert editor.post(f"{BASE}/chat", json={"question": "资料"}).status_code == 403
    editor.headers.update(headers)
    assert editor.post(f"{BASE}/chat", json={"question": "资料", "web_search": True}).status_code == 422
    assert editor.post(f"{BASE}/chat", json={"question": "   "}).status_code == 422
    text = "# 实验记录\n\n观察记录标注日期和时间，归档编号是 ARCHIVE-2026。"
    uploaded = editor.post(
        f"{BASE}/sources/file",
        files={"file": ("记录.md", text.encode("utf-8-sig"), "text/markdown")},
        data={"url": "https://example.org/notes"},
    )
    assert uploaded.status_code == 200, uploaded.text
    source = uploaded.json()
    assert source["title"] == "记录" and source["kind"] == "file"
    assert source["chunk_count"] == 1
    duplicate = editor.post(f"{BASE}/sources/text", json={"title": "副本", "content": text.replace("\n", "\r\n")})
    assert duplicate.json()["id"] == source["id"]
    assert len(editor.get(f"{BASE}/sources").json()["items"]) == 1
    wrong_scope = editor.post(f"{BASE}/chat", json={"question": "归档编号是什么", "source_ids": []})
    assert wrong_scope.json()["citations"] == []
    negative = editor.post(f"{BASE}/chat", json={"question": "近代石油开采文献"})
    assert negative.json()["citations"] == []
    question = {"question": "归档编号是什么", "source_ids": [source["id"]]}
    result = editor.post(f"{BASE}/chat", json=question).json()
    assert "ARCHIVE-2026" in result["answer"]
    assert result["citations"][0]["section"] == "实验记录"
    assert result["citations"][0]["url"] == "https://example.org/notes"
    path = f"{BASE}/sources/{source['id']}"
    disabled = editor.patch(path, json={"enabled": False}).json()
    assert disabled["available"] and not disabled["enabled"]
    assert editor.post(f"{BASE}/chat", json=question).json()["citations"] == []
    assert editor.patch(path, json={"enabled": True}).json()["enabled"]
    assert editor.delete(path).status_code == 200
    assert editor.post(f"{BASE}/chat", json=question).json()["citations"] == []
    with test_app.state.session_factory() as db:
        assert db.scalar(select(SagChunk).where(SagChunk.source_id == source["id"])) is None


@pytest.mark.parametrize(("kind", "prefix"), [("workflow", "tutorials"), ("process", "process"), ("issue", "issues")])
def test_opt_in_follows_only_published_revision_and_revokes_access(test_app, admin1_client, kind, prefix):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    chapter_id = editor.get("/api/v1/admin/chapters").json()["items"][0]["id"]
    created = editor.post("/api/v1/admin/documents", json={
        "type": kind, "title": "实验记录", "chapter_id": chapter_id,
        "body_md": "光照观测的数据使用蓝色文件夹存储。",
    }).json()
    doc_path = f"/api/v1/admin/documents/{created['id']}"
    select_doc = {"document_id": created["id"]}
    question = {"question": "光照观测"}
    assert editor.post(f"{BASE}/sources/document", json=select_doc).status_code == 422
    first = editor.post(f"{doc_path}/publish", json={"expected_version": created["version"]}).json()
    assert editor.post(f"{BASE}/chat", json=question).json()["citations"] == []
    selected = editor.post(f"{BASE}/sources/document", json=select_doc)
    assert selected.status_code == 200, selected.text
    source = selected.json()
    assert source["url"] == f"/{prefix}/{created['slug']}"
    assert editor.post(f"{BASE}/sources/document", json=select_doc).json()["id"] == source["id"]
    draft = editor.patch(doc_path, json={
        "expected_version": first["version"], "draft": {"body_md": "光照观测的数据使用红色文件夹存储。"},
    }).json()
    answer = editor.post(f"{BASE}/chat", json=question).json()["answer"]
    assert "蓝色" in answer and "红色" not in answer
    second = editor.post(f"{doc_path}/publish", json={"expected_version": draft["version"]}).json()
    updated = editor.post(f"{BASE}/chat", json=question).json()["answer"]
    assert "红色" in updated and "蓝色" not in updated
    with test_app.state.session_factory() as db:
        chapter = db.get(Chapter, chapter_id)
        chapter.visible = False
        db.commit()
        assert not editor.get(f"{BASE}/sources").json()["items"][0]["available"]
        assert editor.post(f"{BASE}/chat", json=question).json()["citations"] == []
        chapter.visible = True
        db.commit()
    assert editor.post(f"{doc_path}/unpublish", json={"expected_version": second["version"]}).status_code == 200
    assert not editor.get(f"{BASE}/sources").json()["items"][0]["available"]
    assert editor.get(f"{BASE}/sources/{source['id']}/chunks").status_code == 404
    assert editor.post(f"{BASE}/chat", json=question).json()["citations"] == []


def test_review_chunks_by_page_section_or_literal_substring(admin1_client, client):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    source = editor.post(f"{BASE}/sources/text", json={
        "title": "日志笔记", "content": "# 开始\n文字材料\n# 附录\nFlight Review 100%\n# 结束\n存档",
    }).json()
    endpoint = f"{BASE}/sources/{source['id']}/chunks"
    assert client.get(endpoint).status_code == 401
    assert editor.get(endpoint, params={"page_size": 51}).status_code == 422
    response = editor.get(endpoint, params={"page_size": 1, "page": 2}).json()
    assert response == {"items": [{"ordinal": 1, "section": "附录", "body": "Flight Review 100%"}], "total": 3}
    for term in ("附录", "flight", "%"):
        assert editor.get(endpoint, params={"q": term}).json() == {**response, "total": 1}


@pytest.mark.parametrize("provider", ["deepseek", "openai"])
def test_model_uses_server_secret_and_withdraws_unverified_or_stale_results(
    test_app, admin1_client, monkeypatch, provider,
):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    key = "dummy-credential-for-local-test"
    test_app.state.settings = replace(test_app.state.settings, **{f"{provider}_api_key": key})
    config = editor.get(f"{BASE}/settings")
    assert key not in config.text
    quote = "入库编号是 TEST-429。"
    source = editor.post(f"{BASE}/sources/text", json={"title": "实验日志", "content": quote}).json()
    question = {"question": "入库编号", "provider": provider}
    claim = {"text": "编号为 TEST-429。", "source": 1, "quote": quote}
    remove_during_call = False

    def model_stub(url: str, **kwargs):
        assert url.startswith(f"https://api.{provider}.com/")
        assert kwargs["headers"]["Authorization"] == f"Bearer {key}"
        assert key not in str(kwargs["json"])
        assert quote in kwargs["json"]["messages"][1]["content"]
        if remove_during_call:
            with test_app.state.session_factory() as db:
                db.get(SagSource, source["id"]).enabled = False
                db.commit()
        message = {"content": json.dumps({"claims": [claim]})}
        return httpx.Response(200, request=httpx.Request("POST", url), json={"choices": [{"message": message}]})

    monkeypatch.setattr(httpx, "post", model_stub)
    verified = editor.post(f"{BASE}/chat", json=question)
    assert key not in verified.text
    assert verified.json()["provider"] == provider
    assert verified.json()["answer"] == "编号为 TEST-429。 [1]"
    claim["quote"] = "不在原文中的引用"
    fallback = editor.post(f"{BASE}/chat", json=question).json()
    assert fallback["warning"] and fallback["provider"] == "local"
    assert quote in fallback["answer"]
    claim["quote"] = quote
    remove_during_call = True
    withdrawn = editor.post(f"{BASE}/chat", json=question)
    assert withdrawn.status_code == 409
    assert quote not in withdrawn.text


@pytest.fixture()
def configured_chat(test_app, admin1_client, monkeypatch):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    settings = replace(test_app.state.settings, deepseek_api_key="dummy-test-key", deepseek_model="configured-model")
    monkeypatch.setattr(test_app.state, "settings", settings)
    post = Mock()
    monkeypatch.setattr(httpx, "post", post)
    source = editor.post(f"{BASE}/sources/text", json={
        "title": "实验归档手册",
        "content": "# 归档记录\n观察笔记的归档编号是 A-51。\n\n# 附录\n现场记录的归档编号是 B-62。",
    })
    assert source.status_code == 200
    return editor, post, source.json()["id"]


def _completion(*, claims=(), supplement="", tokens=100, finish_reason="stop"):
    reply = json.dumps({"claims": claims, "supplement": supplement}, ensure_ascii=False)
    return httpx.Response(200, request=httpx.Request("POST", "https://api.deepseek.com/chat/completions"), json={
        "model": "returned-model-version",
        "usage": {"total_tokens": tokens},
        "choices": [{"message": {"content": reply}, "finish_reason": finish_reason}],
    })


def test_hybrid_followup_retains_valid_claims_and_reports_actual_model_usage(configured_chat):
    editor, post, source_id = configured_chat
    history = [{"role": "user", "content": "归档编号"}, {"role": "assistant", "content": "见手册。"}]
    post.return_value = _completion(claims=[
        {"text": "现场记录对应 B-62。", "sources": [2]},
        {"text": "不存在的资料。", "sources": [1, 83]},
        {"text": "错误归档编号为 A-99。", "sources": [1]},
        {"text": "张冠李戴的 B-62。", "sources": [1]},
        {"text": "1. 两类记录分别为 A-51 和 B-62。", "sources": [1, 2, 1]},
    ], supplement="建议按日期整理。", tokens=418)
    response = editor.post(f"{BASE}/chat", json={
        "provider": "deepseek", "mode": "hybrid", "question": "这个主要讲了什么",
        "history": history, "prior_source_ids": [source_id],
    })
    assert response.status_code == 200
    post.assert_called_once()
    body = post.call_args.kwargs["json"]
    assert body["model"] == "configured-model"
    payload = json.loads(body["messages"][1]["content"])
    assert payload["question"] == "这个主要讲了什么" and payload["prior_dialog"] == history
    assert [(item["number"], item["previous"]) for item in payload["evidence"]] == [(1, True), (2, True)]
    data = response.json()
    assert data["provider"] == data["requested_provider"] == "deepseek"
    assert data["model_status"] == "answered" and data["model"] == "returned-model-version"
    assert data["total_tokens"] == 418 and data["elapsed_ms"] >= 0 and data["retrieved_count"] == 2
    assert data["warning"] and "现场记录对应 B-62。 [1]" in data["answer"]
    assert "1. 两类记录分别为 A-51 和 B-62。 [2][1]" in data["answer"]
    assert "模型补充" in data["answer"] and "建议按日期整理" in data["answer"]
    assert not any(text in data["answer"] for text in ("不存在", "A-99", "张冠李戴"))
    assert [(c["number"], c["section"]) for c in data["citations"]] == [(1, "附录"), (2, "归档记录")]


@pytest.mark.parametrize(("mode", "scope"), [("strict", None), ("hybrid", [])])
def test_no_evidence_in_strict_or_explicit_scope_skips_cloud(configured_chat, mode, scope):
    editor, post, _ = configured_chat
    data = editor.post(f"{BASE}/chat", json={
        "provider": "deepseek", "mode": mode, "question": "葡萄糖浓度", "source_ids": scope,
    }).json()
    post.assert_not_called()
    assert data["model_status"] == "no_evidence" and data["requested_provider"] == "deepseek"
    assert data["provider"] == "local" and not data["citations"] and data["retrieved_count"] == 0


def test_pure_model_sends_no_library_content_even_with_selected_sources(configured_chat):
    editor, post, source_id = configured_chat
    post.return_value = _completion(supplement="先确定归档规则。")
    data = editor.post(f"{BASE}/chat", json={
        "provider": "deepseek", "mode": "model", "question": "怎么制定归档编号？",
        "source_ids": [source_id], "prior_source_ids": [source_id],
    }).json()
    post.assert_called_once()
    messages = post.call_args.kwargs["json"]["messages"]
    assert json.loads(messages[1]["content"])["evidence"] == []
    assert not any(text in str(messages) for text in [source_id, "实验归档手册", "A-51", "B-62"])
    assert data["provider"] == "deepseek" and data["answer"] == "先确定归档规则。"
    assert not data["citations"] and data["retrieved_count"] == 0


def test_previous_citations_do_not_confuse_the_new_numbering(configured_chat):
    editor, post, source = configured_chat
    post.side_effect = [
        _completion(claims=[{"text": "无效。", "sources": [12]}], supplement="仅供参考"),
        _completion(claims=[{"text": "编号为 A-51。[1]", "sources": [1]}]),
    ]
    data = editor.post(f"{BASE}/chat", json={
        "provider": "deepseek", "question": "这个主要讲了什么", "prior_source_ids": [source],
        "history": [{"role": "assistant", "content": "之前说的手册。 [12][3]"}],
    }).json()
    history = json.loads(post.call_args.kwargs["json"]["messages"][1]["content"])["prior_dialog"]
    assert history[0]["content"] == "之前说的手册。"
    assert data["answer"] == "编号为 A-51。 [1]" and data["total_tokens"] == 200


def test_strict_retries_truncated_output_once_and_never_displays_supplement(configured_chat):
    editor, post, source_id = configured_chat
    post.side_effect = [
        _completion(finish_reason="length", tokens=90),
        _completion(claims=[{"text": "笔记归档为 A-51。", "sources": [1]}], supplement="未经核实", tokens=32),
    ]
    data = editor.post(f"{BASE}/chat", json={
        "provider": "deepseek", "mode": "strict", "question": "请总结这份资料", "source_ids": [source_id],
    }).json()
    assert post.call_count == 2 and data["total_tokens"] == 122
    assert data["answer"] == "笔记归档为 A-51。 [1]" and data["model_status"] == "answered"


@pytest.mark.parametrize(("status", "reason"), [(401, "密钥无效"), (429, "请求过于频繁")])
def test_provider_errors_fall_back_without_retrying_or_leaking_secrets(configured_chat, status, reason):
    editor, post, _ = configured_chat
    post.return_value = httpx.Response(
        status, request=httpx.Request("POST", "https://api.deepseek.com/chat/completions"),
        json={"error": {"message": "Internal trace, invalid key dummy-test-key"}},
    )
    response = editor.post(f"{BASE}/chat", json={"provider": "deepseek", "question": "观察笔记的归档编号"})
    post.assert_called_once()
    assert response.status_code == 200 and "dummy-test-key" not in response.text and "Internal trace" not in response.text
    data = response.json()
    assert data["requested_provider"] == "deepseek" and data["provider"] == "local"
    assert data["model_status"] == "unavailable" and reason in data["warning"]
    assert "A-51" in data["answer"] and data["citations"] and data["total_tokens"] is None


def test_pdf_page_citation_and_explicit_file_errors(admin1_client):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    pdf = PdfWriter()
    pdf.add_blank_page(120, 120)
    page = pdf.add_blank_page(120, 120)
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 5 80 Td (Archive folder names) Tj ET")
    page[NameObject("/Contents")] = pdf._add_object(stream)
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({
            NameObject("/F1"): DictionaryObject({
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }),
        }),
    })
    out = io.BytesIO()
    pdf.write(out)
    result = editor.post(f"{BASE}/sources/file", files={"file": ("notes.pdf", out.getvalue())})
    assert result.status_code == 200, result.text
    answer = editor.post(f"{BASE}/chat", json={"question": "archive"}).json()
    assert answer["citations"][0]["section"] == "第 2 页"
    for name, content, expected in [
        ("empty.pdf", b"not a pdf", 422),
        ("unsupported.jpg", b"image", 415),
        ("empty.txt", b"  ", 422),
        ("bad.md", b"\xff", 422),
    ]:
        failure = editor.post(f"{BASE}/sources/file", files={"file": (name, content)})
        assert failure.status_code == expected
    assert len(editor.get(f"{BASE}/sources").json()["items"]) == 1


def test_cross_language_follow_up_and_single_source_summary(admin1_client):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    body = "# Overview\nThe simulator records timestamps.\n\n## Details\nThe frame identifier is stored separately."
    source = editor.post(f"{BASE}/sources/text", json={"title": "Notebook", "content": body}).json()
    response = editor.post(f"{BASE}/chat", json={"question": "模拟器"}).json()
    assert "timestamps" in response["answer"]
    next_turn = editor.post(f"{BASE}/chat", json={
        "question": "具体呢？",
        "history": [{"role": "user", "content": "模拟器"}, {"role": "assistant", "content": "old answer"}],
    }).json()
    assert "timestamps" in next_turn["answer"] and "old answer" not in next_turn["answer"]
    summary = editor.post(f"{BASE}/chat", json={"question": "请概括这篇笔记", "source_ids": [source["id"]]}).json()
    assert [fragment["section"] for fragment in summary["citations"]] == ["Overview", "Overview / Details"]


def test_concurrent_document_selection_has_one_index(test_app, admin1_client):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    chapter_id = editor.get("/api/v1/admin/chapters").json()["items"][0]["id"]
    doc = editor.post("/api/v1/admin/documents", json={
        "type": "process", "title": "测量笔记", "chapter_id": chapter_id, "body_md": "测量天气温度。",
    }).json()
    result = editor.post(f"/api/v1/admin/documents/{doc['id']}/publish", json={"expected_version": doc["version"]})
    assert result.status_code == 200

    def add() -> str:
        with test_app.state.session_factory() as db:
            source = add_document_source(db, doc["id"], doc["updated_by"])
            db.commit()
            return source.id

    with ThreadPoolExecutor(max_workers=4) as executor:
        futures = [executor.submit(add) for _ in range(4)]
        assert len({future.result() for future in futures}) == 1
    with test_app.state.session_factory() as db:
        assert len(db.scalars(select(SagChunk)).all()) == 1


def test_local_answers_prioritize_a_complete_guide_over_similar_articles(admin1_client):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    for reading in READINGS:
        body = (
            f"# 中文导读\n{reading.introduction}\n\n"
            "# 原文\nThe drone manual has diagrams and general notes.\n\n"
            "## 主要组件\nESP-Drone 的主控板和扩展板见图。"
        )
        added = editor.post(f"{BASE}/sources/text", json={
            "title": reading.title, "url": reading.url, "content": body,
        })
        assert added.status_code == 200
    cases = [
        ("ESP-Drone 的主控板和扩展板有什么区别？", "教育四旋翼入门"),
        ("微型无人机为什么要设计可拆卸的桨叶保护罩？", "可拆卸的桨叶保护罩"),
        ("推荐一份手搓无人机的组装教程", "2.x 微型四旋翼组装"),
    ]
    for question, title in cases:
        reading = next(item for item in READINGS if title in item.title)
        result = editor.post(f"{BASE}/chat", json={"question": question}).json()
        assert result["answer"].startswith(reading.introduction + " [1]")
        assert result["citations"][0]["url"] == reading.url
        assert result["citations"][0]["section"] == "中文导读"
        assert result["citations"][0]["excerpt"] == reading.introduction
        assert "The drone manual" not in result["answer"]


def test_local_answers_suppress_nearby_topic_and_duplicate_excerpt(admin1_client):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    passage = "桃花书签位于第六页。"
    for title, text in [
        ("第一份记录", passage),
        ("第二份记录", "海棠书签位于第七页。"),
        ("重复摘录", f"## 分节\n{passage}"),
    ]:
        editor.post(f"{BASE}/sources/text", json={"title": title, "content": text})
    result = editor.post(f"{BASE}/chat", json={"question": "桃花书签位于第几页？"}).json()
    assert result["answer"] == passage + " [1]"
    assert len(result["citations"]) == 1


def test_local_answer_selects_an_intact_english_sentence(admin1_client):
    editor, token = admin1_client
    editor.headers.update({"X-CSRF-Token": token})
    sentence = "Cloudberry specimens have a separate folder in the archive."
    text = ("Background information. " * 16) + sentence + (" More observations." * 12)
    editor.post(f"{BASE}/sources/text", json={"title": "Field notes", "content": text})
    result = editor.post(f"{BASE}/chat", json={"question": "Cloudberry"}).json()
    assert result["citations"][0]["excerpt"] == sentence
    assert result["answer"] == sentence + " [1]"


def test_continuous_with_stream_and_search_uses_fresh_evidence_only(configured_chat, monkeypatch):
    from app.services.sag_tools import WebResult
    editor, post, _ = configured_chat
    search = Mock(return_value=[WebResult("教材", "https://example.org/book", "图书馆的索引页可以定位出版记录。", "2026-05-10")])
    monkeypatch.setattr("app.services.sag_answer.search_web", search)
    first = _completion(claims=[{"text": "先查索引。", "sources": [1]}], tokens=120)
    second = _completion(claims=[{"text": "查阅索引页即可定位出版记录。", "sources": [1]}], tokens=169)
    post.side_effect = [first, second]
    response = editor.post(f"{BASE}/chat/stream", json={
        "provider": "deepseek", "thinking": "continuous", "skill": "research",
        "web_search": True, "search_query": "图书馆", "question": "从哪里获得出版记录？", "source_ids": [],
        "history": [{"role": "assistant", "content": "不应发往搜索服务"}],
    })
    assert response.status_code == 200
    events = [json.loads(line) for line in response.text.splitlines() if line]
    assert events[-1]["type"] == "answer"
    data = events[-1]["data"]
    assert all(e["type"] == "step" for e in events[:-1])
    assert data["steps"] == [e["data"] for e in events[:-1]]
    assert data["reviewed"] and data["total_tokens"] == 289 and data["web_count"] == 1
    assert data["citations"][0]["url"] == "https://example.org/book"
    assert data["model_calls"] == 2 and "出版记录" in data["answer"]
    assert "dummy-test-key" not in response.text
    assert search.call_args.args[:3] == ("图书馆", "exa", "research")
    calls = [call.kwargs["json"] for call in post.call_args_list]
    assert calls[0]["thinking"]["type"] == "enabled" and calls[0]["reasoning_effort"] == "max"
    assert calls[1]["reasoning_effort"] == "high"
    assert "先查索引" in json.loads(calls[1]["messages"][1]["content"])["draft"]
    assert len(editor.get(f"{BASE}/sources").json()["items"]) == 1


def test_search_failures_disclosed_and_not_forwarded(configured_chat, monkeypatch):
    editor, post, _ = configured_chat
    search = Mock(side_effect=TimeoutError("sensitive-internal-information"))
    monkeypatch.setattr("app.services.sag_answer.search_web", search)
    post.return_value = _completion(supplement="需要更多信息。")
    result = editor.post(f"{BASE}/chat", json={
        "provider": "deepseek", "question": "无法获取晨报", "web_search": True, "thinking": "deep",
    }).json()
    assert result["web_count"] == 0 and result["skill"] == "diagnose"
    assert "Exa MCP" in result["warning"] and "sensitive" not in str(result)
    assert result["model_calls"] == 1 and "sensitive" not in str(post.call_args)
    assert post.call_args.kwargs["json"]["reasoning_effort"] == "high"


def test_review_failure_keeps_first_answer(configured_chat):
    editor, post, _ = configured_chat
    post.side_effect = [_completion(supplement="第一轮回答"), httpx.ReadTimeout("timeout")]
    result = editor.post(f"{BASE}/chat", json={
        "provider": "deepseek", "mode": "model", "thinking": "continuous", "question": "如何入门？",
    }).json()
    assert result["answer"] == "第一轮回答" and not result["reviewed"]
    assert "复核未完成" in result["warning"] and result["skill"] == "tutor"


def test_no_search_in_pure_or_strict_mode_and_no_credential_queries(configured_chat, monkeypatch):
    editor, post, _ = configured_chat
    search = Mock()
    monkeypatch.setattr("app.services.sag_answer.search_web", search)
    base = {"question": "归档编号", "provider": "deepseek", "web_search": True}
    for extra in ({"mode": "strict"}, {"mode": "model"}, {"search_query": "token=12345"}):
        assert editor.post(f"{BASE}/chat", json={**base, **extra}).status_code == 422
    post.assert_not_called()
    search.assert_not_called()


def test_exa_mcp_result_parser_rejects_unusable_urls():
    from app.services.sag_tools import parse_exa, _clean
    results = _clean(parse_exa(
        "Title: Guide\nURL: https://example.org/guide\nPublished: 2026-12-10\nHighlights:\nUseful public documentation.\n"
        "Title: Duplicate\nURL: https://example.org/guide#anchor\nText: Another excerpt in the same book.\n"
        "Title: Private\nURL: https://127.0.0.1/guide\nText: This URL is not a public source.\n"
        "Title: Invalid\nURL: javascript:alert()\nText: This URL cannot be a source.\n"
    ))
    assert len(results) == 1 and results[0].title == "Guide" and results[0].date == "2026-12-10"
