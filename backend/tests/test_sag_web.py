"""Public document import, entirely offline (including robots.txt and redirects)."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime

import httpx
import pytest
from sqlalchemy import select

from app.core.errors import ApiError
from app.sag_models import SagChunk
from app.services import sag_web

BASE = "/api/v1/admin/sag2"
SITE = "https://docs.px4.io"
ROBOTS = SITE + "/robots.txt"
ARTICLE = SITE + "/main/zh/"


def article(version: str = "第一版") -> httpx.Response:
    body = "每次观察后记录项目名称、日期和版本，便于查找对应资料。" * 6
    html = f"""
        <title>网站首页</title>
        <div class="VPSidebar"><a href="/guide">阅读指南</a></div>
        <main>
          <h1>文档索引 {version}<a class="header-anchor" href="#top">#</a></h1>
          <nav>不应入库的导航</nav>
          <h2>记录方法</h2><p>{body}</p>
          <p>当前记录为{version}。</p>
          <a href="intro#section">介绍</a><a href="intro">重复</a>
          <a href="other" rel="nofollow">忽略链接</a>
          <p data-nosnippet>不应入库的摘录</p>
          <a href="#top">回到本页</a><a href="/private/notes">受限页面</a>
          <a href="https://mavlink.io/">其他站点</a><a href="/book.pdf">下载</a>
          <script>不应入库的脚本</script><p hidden>不应入库的段落</p>
          <footer>不应入库的页脚</footer>
        </main>
    """
    return httpx.Response(200, html=html)


class OfflineSite:
    def __init__(self):
        self.now = 1000.0
        self.requests: list[str] = []
        self.responses = {
            ROBOTS: httpx.Response(200, text="User-agent: *\nDisallow: /private/\n"),
            ARTICLE: article(),
        }

    def monotonic(self):
        return self.now

    def sleep(self, seconds: float):
        self.now += seconds

    @contextmanager
    def stream(self, method, url, **kwargs):
        assert method == "GET" and kwargs["follow_redirects"] is False
        assert kwargs["headers"]["User-Agent"].startswith(sag_web.BOT)
        self.requests.append(url)
        yield self.responses[url]


@pytest.fixture
def site(monkeypatch):
    fake = OfflineSite()
    sag_web._site.cache_clear()
    monkeypatch.setattr(sag_web, "time", fake)
    monkeypatch.setattr(httpx, "stream", fake.stream)
    yield fake
    sag_web._site.cache_clear()


@pytest.mark.parametrize("url", [
    "http://docs.px4.io/main/zh/", "https://unlisted.example/", "https://docs.px4.io.invalid/",
    "https://127.0.0.1/", "https://[::1]/", "https://name@docs.px4.io/", SITE + ":8000/",
    SITE + "/?key=value", SITE + "/%2e%2e/", SITE + "/hidden%0Apath",
])
def test_address_rejected_before_any_request(site, url):
    with pytest.raises(ApiError) as exc:
        sag_web.read_page(url)
    assert (exc.value.status_code, exc.value.code) == (422, "INVALID_WEB_URL")
    assert not site.requests


def test_allow_list_addition_permits_only_that_origin(site):
    host = "docs.example.org"
    url = f"https://{host}"
    site.responses[url + "/robots.txt"] = httpx.Response(404)
    site.responses[url + "/"] = article()
    assert sag_web.read_page(url, extra_hosts=f" {host}, other.example.org").preview.site == host
    with pytest.raises(ApiError) as exc:
        sag_web.read_page(url)
    assert exc.value.code == "INVALID_WEB_URL"
    assert site.requests == [url + "/robots.txt", url + "/"]


@pytest.mark.parametrize(("target", "code"), [
    ("https://mavlink.io/", "REDIRECT_DENIED"),
    ("/private/notes", "ROBOTS_DENIED"),
])
def test_redirect_rechecked_even_for_other_allowed_site(site, target, code):
    site.responses[ARTICLE] = httpx.Response(302, headers={"location": target})
    with pytest.raises(ApiError) as exc:
        sag_web.read_page(ARTICLE)
    assert (exc.value.status_code, exc.value.code) == (403, code)
    assert site.requests == [ROBOTS, ARTICLE]


def test_disallowed_path_and_unreadable_robots_stop_before_article(site):
    with pytest.raises(ApiError) as exc:
        sag_web.read_page(SITE + "/private/notes")
    assert exc.value.code == "ROBOTS_DENIED"
    assert site.requests == [ROBOTS]
    site.sleep(1801)
    site.responses[ROBOTS] = httpx.Response(200, html="<p>Not a robots file</p>")
    with pytest.raises(ApiError) as exc:
        sag_web.read_page(ARTICLE)
    assert exc.value.code == "ROBOTS_UNREADABLE"
    assert site.requests == [ROBOTS, ROBOTS]


@pytest.mark.parametrize("directive", ["header", "meta", "noai"])
def test_page_level_restrictions_block_import(site, directive):
    if directive == "header":
        site.responses[ARTICLE].headers["X-Robots-Tag"] = "noarchive"
    elif directive == "noai":
        site.responses[ARTICLE].headers["X-Robots-Tag"] = "noai"
    else:
        site.responses[ARTICLE] = httpx.Response(200, html='<meta name="robots" content="noindex">')
    with pytest.raises(ApiError) as exc:
        sag_web.read_page(ARTICLE)
    assert (exc.value.status_code, exc.value.code) == (403, "SITE_DENIED")


@pytest.mark.parametrize("header", [True, False])
def test_nofollow_preview_only_lists_the_explicit_page(site, header):
    if header:
        site.responses[ARTICLE].headers["X-Robots-Tag"] = "nofollow"
    else:
        site.responses[ARTICLE] = httpx.Response(
            200, html='<meta name="robots" content="nofollow">' + article().text,
        )
    page = sag_web.read_page(ARTICLE, preview=True)
    assert [link.url for link in page.preview.pages] == [ARTICLE]
    assert "不应入库" not in page.content


@pytest.mark.parametrize("status", [401, 403, 429, 503])
def test_denials_and_retry_after_block_other_pages_on_same_site(site, status):
    site.responses[ARTICLE] = httpx.Response(status, headers={"retry-after": "120"})
    with pytest.raises(ApiError) as exc:
        sag_web.read_page(ARTICLE)
    assert exc.value.status_code == (403 if status in (401, 403) else 429)
    site.sleep(90)
    with pytest.raises(ApiError) as exc:
        sag_web.read_page(SITE + "/guide")
    assert (exc.value.status_code, exc.value.code) == (429, "SITE_COOLDOWN")
    assert site.requests == [ROBOTS, ARTICLE]
    site.sleep(31)
    site.responses[ARTICLE] = article()
    assert sag_web.read_page(ARTICLE).preview.url == ARTICLE


def test_retry_after_date_covers_the_entire_site(site):
    retry_at = datetime.now(timezone.utc) + timedelta(hours=1)
    site.responses[ARTICLE] = httpx.Response(429, headers={"Retry-After": format_datetime(retry_at, usegmt=True)})
    for url in (ARTICLE, SITE + "/guide"):
        with pytest.raises(ApiError) as exc:
            sag_web.read_page(url)
        assert exc.value.code == "SITE_COOLDOWN"
        site.sleep(1200)
    assert site.requests == [ROBOTS, ARTICLE]


def test_preview_filters_links_and_content_without_crawling(site):
    site.responses[ROBOTS] = httpx.Response(200, text="User-agent: *\nDisallow: /private/\nCrawl-delay: 4\n")
    before = site.now
    page = sag_web.read_page(ARTICLE + "#top", preview=True)
    assert site.now - before >= 4
    assert page.preview.title == "PX4 · 文档索引 第一版"
    assert [link.url for link in page.preview.pages] == [ARTICLE, ARTICLE + "intro", SITE + "/guide"]
    assert "## 记录方法" in page.content and "当前记录为第一版" in page.content
    assert "不应入库" not in page.content and "CC BY 4.0" in page.content
    assert site.requests == [ROBOTS, ARTICLE]


def test_preview_import_require_admin_and_csrf_then_refresh_in_place(site, client, admin1_client, test_app):
    editor, token = admin1_client
    payload = {"url": ARTICLE}
    preview_url, import_url = BASE + "/web/preview", BASE + "/web/import"
    for url in (preview_url, import_url):
        assert client.post(url, json=payload).status_code == 401
        assert editor.post(url, json=payload).status_code == 403
    assert not site.requests
    editor.headers.update({"X-CSRF-Token": token})
    preview = editor.post(preview_url, json=payload)
    assert preview.status_code == 200, preview.text
    assert preview.json()["pages"][0]["url"] == ARTICLE
    assert editor.get(BASE + "/sources").json()["items"] == []
    first = editor.post(import_url, json=payload)
    assert first.status_code == 200, first.text
    source = first.json()
    assert source["kind"] == "web" and source["enabled"] and source["chunk_count"] > 0
    assert source["url"] == ARTICLE and site.requests == [ROBOTS, ARTICLE]
    path = f"{BASE}/sources/{source['id']}"
    assert not editor.patch(path, json={"enabled": False}).json()["enabled"]
    site.sleep(91)  # Expire preview before reading a revised document.
    site.responses[ARTICLE] = article("第二版")
    refreshed = editor.post(import_url, json={"url": ARTICLE + "#top"})
    assert refreshed.status_code == 200, refreshed.text
    updated = refreshed.json()
    assert updated["id"] == source["id"] and not updated["enabled"]
    assert "第二版" in updated["title"] and site.requests == [ROBOTS, ARTICLE, ARTICLE]
    assert len(editor.get(BASE + "/sources").json()["items"]) == 1
    with test_app.state.session_factory() as db:
        bodies = list(db.scalars(select(SagChunk.body).where(SagChunk.source_id == source["id"])))
        assert len(bodies) == updated["chunk_count"]
        assert "第二版" in "".join(bodies) and "第一版" not in "".join(bodies)
