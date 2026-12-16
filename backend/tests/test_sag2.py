from __future__ import annotations

import io
import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace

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
    assert editor.post(f"{BASE}/chat", json={"question": "资料", "web_search": True}).status_code == 501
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
    assert editor.post(f"{BASE}/chat", json=question).json()["citations"] == []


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
