"""Shelf administration, publication boundaries and legacy migration."""
from importlib import import_module

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import select, text

from app.models import Chapter, Course, Document, SiteSetting
from app.seed import DEMO_BOOKS, DRONE_TOPIC, seed_database
from app.seed_demo import DEMO_DOCUMENTS, seed_demo_content

ADMIN = "/api/v1/admin"
BOOKS = ADMIN + "/books"
CHAPTERS = ADMIN + "/chapters"
PUBLIC = "/api/v1/public"


def create_chapter(editor, name, **values):
    response = editor.post(CHAPTERS, json={"title": name, **values})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def publish(editor, chapter_id, slug):
    document = editor.post(ADMIN + "/documents", json={
        "title": slug, "slug": slug, "type": "workflow", "chapter_id": chapter_id,
        "body_md": "书架测试文章",
    }).json()
    response = editor.post(ADMIN + f"/documents/{document['id']}/publish",
                           json={"expected_version": document["version"]})
    assert response.status_code == 200, response.text
    return document["id"]


def test_admin_books_metadata_validation_and_empty_book_protection(client, admin1_client):
    editor, csrf = admin1_client
    assert client.get(BOOKS).status_code == 401
    assert editor.post(BOOKS, json={"name": "书籍"}).status_code == 403
    editor.headers.update({"X-CSRF-Token": csrf})
    for invalid in ({"name": "  "}, {"slug": "/bad"}, {"tags": [" "]}, {"tags": ["a"] * 11}):
        assert editor.post(BOOKS, json={"name": "书籍", **invalid}).status_code == 422
    result = editor.post(BOOKS, json={"name": "  数据与图形 ", "tags": ["编程", " 数据 ", "编程"]})
    assert result.status_code == 201, result.text
    book = result.json()
    assert book["name"] == "数据与图形" and book["tags"] == ["编程", "数据"]
    assert book["slug"].startswith("book-") and book["chapter_count"] == 0
    assert editor.post(BOOKS, json={"name": "新书", "slug": book["slug"]}).status_code == 409
    url = BOOKS + "/" + book["id"]
    chapter = create_chapter(editor, "数据", course_id=book["id"])
    assert client.get(PUBLIC + "/navigation").json()["courses"] == []
    assert editor.delete(url).status_code == 409
    update = {"expected_version": book["version"], "description": "简短说明", "sort_order": -2}
    changed = editor.patch(url, json=update).json()
    assert changed["version"] == book["version"] + 1 and changed["chapter_count"] == 1
    assert changed["tags"] == book["tags"] and changed["slug"] == book["slug"]
    assert editor.get(BOOKS).json()["items"][0] == changed
    assert editor.patch(url, json=update).status_code == 409
    assert editor.delete(CHAPTERS + "/" + chapter).status_code == 200
    assert editor.delete(url).status_code == 200
    assert book["id"] not in {row["id"] for row in editor.get(BOOKS).json()["items"]}
    assert editor.post(CHAPTERS, json={"title": "数据", "course_id": book["id"]}).status_code == 422


def test_move_entire_tree_and_update_visibility_everywhere(client, admin1_client):
    editor, csrf = admin1_client
    editor.headers.update({"X-CSRF-Token": csrf})
    first, second = editor.get(BOOKS).json()["items"][:2]
    a, b = first["id"], second["id"]
    root = create_chapter(editor, "一", course_id=a)
    child = create_chapter(editor, "二", parent_id=root)
    later = create_chapter(editor, "三", course_id=a, sort_order=90)
    dest = create_chapter(editor, "实验", course_id=b)
    deep = create_chapter(editor, "实验附录", parent_id=dest)
    publish(editor, later, "last")
    publish(editor, dest, "another")
    doc = publish(editor, child, "start")
    assert editor.post(ADMIN + "/sag2/sources/document", json={"document_id": doc}).status_code == 200
    detail = PUBLIC + "/documents/start"
    assert client.get(detail).json()["next"]["slug"] == "last"
    assert client.get(PUBLIC + "/documents/another").json()["next"] is None
    path = CHAPTERS + "/" + root
    for invalid in ({"parent_id": dest}, {"course_id": b, "parent_id": deep}, {"course_id": "missing"}):
        assert editor.patch(path, json=invalid).status_code == 422
    assert editor.patch(path, json={"course_id": b, "parent_id": dest}).status_code == 200
    parts = editor.get(CHAPTERS, params={"course_id": b}).json()["items"]
    tree = {ch["id"]: ch["parent_id"] for ch in parts}
    assert tree[root] == dest and tree[child] == root
    for api in (client, editor):
        url = (PUBLIC if api == client else ADMIN) + "/documents"
        assert api.get(url, params={"course_id": a}).json()["total"] == 1
        assert api.get(url, params={"course_id": b}).json()["total"] == 2
        assert api.get(url, params={"course_id": a, "chapter_id": child}).json()["total"] == 0
    moved = client.get(detail).json()
    assert moved["prev"]["slug"] == "another" and moved["next"] is None
    hide = editor.patch(BOOKS + "/" + b, json={"expected_version": second["version"], "visible": False})
    assert hide.status_code == 200
    assert client.get(detail).status_code == 404
    assert client.get(PUBLIC + "/documents", params={"course_id": b}).json()["total"] == 0
    assert not client.get(PUBLIC + "/search?q=start").json()["documents"]
    assert [book["id"] for book in client.get(PUBLIC + "/navigation").json()["courses"]] == [a]
    assert not editor.get(ADMIN + "/sag2/sources").json()["items"][0]["available"]
    restored = editor.patch(path, json={"course_id": a})
    assert restored.json()["parent_id"] is None and client.get(detail).status_code == 200


def test_seed_books_idempotent_even_after_edits(test_app):
    with test_app.state.session_factory() as db:
        assert len(seed_demo_content(db)["created"]) == len(DEMO_DOCUMENTS)
        first = db.scalar(select(Course).order_by(Course.sort_order))
        ch = db.scalar(select(Chapter).where(Chapter.course_id == first.id))
        first.name = "自定义名称"
        ch.title = "自定义目录"
        db.commit()
        assert seed_database(db, test_app.state.settings)["chapters_created"] == 0
        assert not seed_demo_content(db)["created"]
        assert len(db.scalars(select(Course)).all()) == len(DEMO_BOOKS)
        assert len(db.scalars(select(Chapter)).all()) == len(DEMO_BOOKS)
        assert first.name == "自定义名称" and ch.title == "自定义目录"


@pytest.mark.parametrize("customized", [False, True])
def test_upgrade_preserves_legacy_ids_and_custom_catalog(test_app, customized):
    migration = import_module("migrations.versions.0004_books")
    with test_app.state.session_factory() as db:
        seed_demo_content(db)
        old_docs = dict(db.execute(select(Document.slug, Document.published_revision_id)).all())
        books = db.scalars(select(Course).order_by(Course.sort_order)).all()
        roots = db.scalars(select(Chapter).order_by(Chapter.sort_order)).all()
        for root, book in zip(roots, books):
            root.title = book.name
            root.course_id = books[0].id
        roots[-1].visible = False
        nested = Chapter(title="脚注", course_id=books[0].id, parent_id=roots[-1].id)
        db.add(nested)
        books[0].name = migration.OLD_NAME
        books[0].description = migration.OLD_DESCRIPTION
        if customized:
            roots[1].title = "自定义章节"
        setting = db.get(SiteSetting, "default")
        setting.site_name = "我的站点"
        setting.site_description = migration.OLD_DESCRIPTION
        db.flush()
        for extra in books[1:]:
            db.delete(extra)
        db.commit()
    with test_app.state.engine.begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            migration.downgrade()
            migration.upgrade()
        assert not conn.execute(text("PRAGMA foreign_key_check")).all()
    with test_app.state.session_factory() as db:
        current = db.scalars(select(Course).order_by(Course.sort_order)).all()
        assert dict(db.execute(select(Document.slug, Document.published_revision_id)).all()) == old_docs
        assert set(db.scalars(select(Chapter.id))) == {nested.id, *(root.id for root in roots)}
        assert not db.get(Chapter, roots[-1].id).visible
        assert db.get(Chapter, nested.id).course_id == current[-1].id
        new_setting = db.get(SiteSetting, "default")
        assert new_setting.site_name == "我的站点" and new_setting.site_description != migration.OLD_DESCRIPTION
        if customized:
            assert len(current) == 1 and db.get(Chapter, roots[1].id).title == "自定义章节"
        else:
            assert [b.name for b in current] == [book.name for book in DEMO_BOOKS]
            assert all(DRONE_TOPIC in b.tags for b in current)
            assert all(db.get(Chapter, ch.id).title == spec.chapter for ch, spec in zip(roots, DEMO_BOOKS))
        assert not seed_demo_content(db)["created"]
