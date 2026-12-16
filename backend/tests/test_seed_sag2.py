from __future__ import annotations

import hashlib
from dataclasses import replace

import httpx
import pytest
from sqlalchemy import select

from app import seed_sag2
from app.sag_models import SagChunk, SagSource
from app.services.sag_answer import Question, _retrieve


def fixture_book():
    return seed_sag2.Book(
        "仿真实验手册",
        "https://example.org/guide.pdf",
        "用虚拟场景验证传感器。",
        hashlib.sha256(b"demo").hexdigest(),
        "作者及来源",
        (seed_sag2.Passage(3, "虚拟场景", "模拟器可以模拟声呐传感器。", "The simulator", "sonar."),),
    )


def test_education_catalog_keeps_web_sources_and_distinct_editions():
    assert len(seed_sag2.READINGS) == 6
    catalog = (*seed_sag2.READINGS, *seed_sag2.BOOKS)
    assert len({item.url for item in catalog}) == len(catalog)
    assert len({book.sha256 for book in seed_sag2.BOOKS}) == len(seed_sag2.BOOKS)
    for book in seed_sag2.BOOKS:
        assert book.url.startswith("https://") and book.url.endswith(".pdf")
        assert len(bytes.fromhex(book.sha256)) == 32 and book.credit and book.introduction
        assert len({(part.page, part.topic) for part in book.passages}) == len(book.passages)
        assert all(part.page > 0 and part.note for part in book.passages)


def test_pdf_seed_keeps_pages_and_never_reactivates_existing_sources(test_app, monkeypatch):
    book = fixture_book()
    calls = []
    transport = httpx.MockTransport(lambda request: httpx.Response(200, content=b"demo"))
    client_factory = httpx.Client
    sessions = test_app.state.session_factory

    def extract(filename, data):
        assert filename.endswith(".pdf") and data == b"demo"
        calls.append(data)
        return "# 第 1 页\nContents\n\n# 第 3 页\nHeader\nThe simu-\nlator supports sonar.\nFooter"

    monkeypatch.setattr(seed_sag2, "SessionLocal", sessions)
    monkeypatch.setattr(seed_sag2, "READINGS", ())
    monkeypatch.setattr(seed_sag2, "BOOKS", (book,))
    monkeypatch.setattr(seed_sag2, "file_to_text", extract)
    monkeypatch.setattr(httpx, "Client", lambda **options: client_factory(transport=transport, **options))
    assert seed_sag2.main() == 0
    with sessions() as db:
        source = db.scalars(select(SagSource)).one()
        assert source.kind == "file" and source.url == book.url and source.chunk_count == 3
        chunks = db.scalars(select(SagChunk).order_by(SagChunk.ordinal)).all()
        assert [chunk.section for chunk in chunks] == ["中文导读", "第 3 页 · 虚拟场景", "出处与授权"]
        assert chunks[1].body == "模拟器可以模拟声呐传感器。\n\n原文节选：The simulator supports sonar."
        assert chunks[2].body == book.credit
        hits, _ = _retrieve(db, Question(question="声呐传感器"))
        assert hits[0].section == chunks[1].section
        source.enabled = False
        db.commit()
    assert seed_sag2.main() == 0
    with sessions() as db:
        assert not db.scalars(select(SagSource)).one().enabled
    assert calls == [b"demo"]


def test_pdf_seed_rejects_changed_editions_and_misplaced_quotes(monkeypatch):
    book = fixture_book()
    transport = httpx.MockTransport(lambda request: httpx.Response(200, content=b"demo"))
    with httpx.Client(transport=transport) as client:
        with pytest.raises(ValueError, match="版本"):
            seed_sag2.download(client, replace(book, sha256="0" * 64))
        monkeypatch.setattr(seed_sag2, "file_to_text", lambda *_: "# 第 2 页\nThe simulator supports sonar.")
        with pytest.raises(ValueError, match="第 3 页"):
            seed_sag2.download(client, book)
        monkeypatch.setattr(seed_sag2, "MAX_FILE_BYTES", 3)
        with pytest.raises(ValueError, match="大小上限"):
            seed_sag2.download(client, book)
