"""Small, administrator-selected imports of public documentation. No recursive crawler."""

from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from functools import lru_cache
from urllib.parse import unquote, urljoin, urlsplit

import httpx
from bs4 import BeautifulSoup
from protego import Protego
from pydantic import BaseModel, Field

from app.core.errors import ApiError

BOT = "DroneLearning"
HEADERS = {"User-Agent": BOT + "/1.0 (educational documentation importer)", "Accept-Encoding": "identity"}
# Exact HTTPS origins. Never accept a host, port, proxy or authentication header from the browser.
ORIGINS = {
    "docs.px4.io", "docs.qgroundcontrol.com", "ardupilot.org", "docs.espressif.com",
    "www.bitcraze.io", "mavlink.io", "mavsdk.mavlink.io",
}
FORBIDDEN = "网站不允许读取此页，已停止导入。"
TOO_FREQUENT = "网站限流或暂时不可用，已停止访问，请稍后再试。"
RESTRICTED = re.compile(r"\b(noindex|noarchive|nosnippet|none|noai)\b", re.I)


class WebRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)


class WebLink(BaseModel):
    url: str
    title: str


class WebPreview(WebLink):
    site: str
    pages: list[WebLink]
    message: str


@dataclass
class Page:
    preview: WebPreview
    content: str


@dataclass
class Site:
    lock: threading.Lock = field(default_factory=threading.Lock)
    next_request: float = 0
    expires: float = 0
    delay: float = 2
    rules: Protego | None = None
    last_preview: Page | None = None
    preview_until: float = 0


@lru_cache(maxsize=128)
def _site(host: str) -> Site:
    return Site()


def _url(value: str, hosts: set[str]) -> str:
    value = value.strip()
    try:
        parts = urlsplit(value)
        host = parts.hostname or ""
        if (
            len(value) > 2048 or parts.scheme != "https" or host not in hosts
            or parts.netloc.lower() not in (host, host + ":443")
            or not re.fullmatch(r"[a-z0-9][a-z0-9.-]*\.[a-z]{2,}", host)
            or parts.query or re.search(r"[\\\s\x00-\x1f]", value)
            or re.search(r"\\|[\x00-\x1f]|(?:^|/)\.\.?(?:/|$)", unquote(parts.path))
        ):
            raise ValueError
        path = parts.path or "/"
        # PX4 links the same article both with and without VitePress's .html suffix.
        if host == "docs.px4.io":
            path = path.removesuffix(".html")
            if path.endswith("/index"):
                path = path[:-5]
        return str(httpx.URL("https://" + host + path))
    except (ValueError, httpx.InvalidURL):
        raise ApiError(422, "INVALID_WEB_URL",
                       "请使用已允许的公开文档 HTTPS 链接，不含账号、端口或查询参数。额外域名可由服务器设置 SAG_WEB_HOSTS。")


def _retry_delay(value: str) -> float:
    if re.fullmatch(r"[0-9]{1,12}", value):
        return max(60, int(value))
    try:
        return max(60, (parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds())
    except (ValueError, TypeError, OverflowError):
        return 300


def _fetch(url: str, site: Site, *, robots: bool = False) -> tuple[bytes, str | None, bool]:
    wait = site.next_request - time.monotonic()
    if wait > 6:
        raise ApiError(429, "SITE_COOLDOWN", TOO_FREQUENT)
    if wait > 0:
        time.sleep(wait)
    limit = 512_000 if robots else 4_000_000
    started = time.monotonic()
    site.next_request = started + site.delay
    try:
        with httpx.stream("GET", url, headers=HEADERS, timeout=12, follow_redirects=False) as response:
            status = response.status_code
            if status in (401, 403, 429, 503):
                delay = _retry_delay(response.headers.get("retry-after", "").strip())
                site.next_request = time.monotonic() + max(site.delay, delay)
                if status in (401, 403):
                    raise ApiError(403, "SITE_DENIED", FORBIDDEN)
                raise ApiError(429, "SITE_COOLDOWN", TOO_FREQUENT)
            if robots and status in (404, 410):
                return b"", None, False
            if response.is_redirect and not robots and response.headers.get("location"):
                return b"", response.headers["location"], False
            if status != 200:
                raise ApiError(502, "SITE_UNAVAILABLE", f"读取站点失败（HTTP {status}），未尝试绕过限制。")
            mime = response.headers.get("content-type", "").split(";")[0].strip().lower()
            if robots and mime not in {"text/plain", "application/octet-stream"}:
                raise ApiError(403, "ROBOTS_UNREADABLE", "无法核实网站抓取规则，已停止。")
            if not robots and mime not in {"text/html", "application/xhtml+xml"}:
                raise ApiError(415, "HTML_ONLY", "网站导入仅接受 HTML 文章。PDF 请使用文件上传。")
            directives = response.headers.get("x-robots-tag", "")
            if RESTRICTED.search(directives):
                raise ApiError(403, "SITE_DENIED", FORBIDDEN)
            body = bytearray()
            for block in response.iter_bytes(65536):
                if len(body) + len(block) > limit or time.monotonic() - started > 24:
                    raise ApiError(413, "WEB_LIMIT", "页面过大或读取超时，已停止。")
                body.extend(block)
            return bytes(body), None, not re.search(r"\bnofollow\b", directives, re.I)
    except httpx.HTTPError:
        raise ApiError(502, "SITE_UNAVAILABLE", "站点暂时无法访问，已停止本次导入。")


def _rules(site: Site, host: str) -> Protego:
    if site.rules is None or site.expires <= time.monotonic():
        body, _, _ = _fetch("https://" + host + "/robots.txt", site, robots=True)
        try:
            rules = Protego.parse(body.decode("utf-8-sig"))
        except (UnicodeError, ValueError):
            raise ApiError(403, "ROBOTS_UNREADABLE", "无法核实网站抓取规则，已停止。")
        rate = rules.request_rate(BOT)
        if rate and (not rate.requests or rate.start_time or rate.end_time):
            raise ApiError(403, "LIMITED_WINDOW", "该站点限制访问时段，本次不采集。")
        site.delay = max(2, rules.crawl_delay(BOT) or 0, rate.seconds / rate.requests if rate else 0)
        site.next_request = time.monotonic() + site.delay
        site.rules = rules
        site.expires = time.monotonic() + 1800
    return site.rules


def _text(tag) -> str:
    return " ".join(tag.get_text(" ", strip=True).replace("\u200b", "").split())


def _extract(raw: bytes, url: str, host: str, rules: Protego, *, follow: bool = True) -> Page:
    soup = BeautifulSoup(raw, "html.parser", from_encoding="utf-8")
    for tag in soup.find_all("meta", attrs={"name": re.compile(r"^(robots|DroneLearning)$", re.I)}):
        directives = str(tag.get("content", ""))
        if RESTRICTED.search(directives):
            raise ApiError(403, "SITE_DENIED", FORBIDDEN)
        if re.search(r"\bnofollow\b", directives, re.I):
            follow = False
    for tag in soup.select("script,style,iframe,form,button,noscript,svg,.header-anchor,.headerlink,[hidden],[data-nosnippet]"):
        tag.decompose()
    main = soup.select_one(".vp-doc, .rst-content .document, .tutorial-content, article, main, [role=main]")
    if main is None:
        raise ApiError(422, "NO_ARTICLE", "未找到公开文档正文。请填写具体的文章链接。")
    heading = main.find("h1") or soup.title
    title = (_text(heading) if heading else "")[:160] or host
    if host == "docs.px4.io" and "PX4" not in title:
        title = f"PX4 · {title}"
    links = {url: title}
    # List links already present in this page. Preview never downloads the linked pages.
    candidates = [*main.select("a[href]"), *soup.select(".VPSidebar a[href], .wy-menu a[href]")] if follow else []
    for link in candidates:
        if "nofollow" in [rel.lower() for rel in link.get("rel", [])]:
            continue
        href = str(link["href"])
        name = _text(link)[:150]
        if not name or href.startswith("#") or re.search(r"\.(png|jpg|svg|zip|pdf|bin|mp4|px4)(#|$)", href, re.I):
            continue
        try:
            target = _url(urljoin(url, href), {host})
        except (ValueError, ApiError):
            continue
        if target in links and target != url and re.search(r"[\u3400-\u9fff]", name):
            links[target] = name
        elif target not in links and rules.can_fetch(target, BOT):
            links[target] = name
        if len(links) >= 100:
            break
    for tag in main.select("nav, aside, footer, .toctree-wrapper"):
        tag.decompose()
    blocks = []
    for tag in main.select("h1,h2,h3,h4,h5,h6,p,li,pre,tr,dt,dd"):
        if tag.find_parent(["tr", "pre"]) or (tag.name in ("li", "dd") and tag.find(["p", "li"])):
            continue
        value = _text(tag)
        if not value:
            continue
        if tag.name.startswith("h"):
            value = "#" * int(tag.name[1]) + " " + value
        if tag.name == "pre":
            value = tag.get_text().strip()
        blocks.append(value)
    content = "\n\n".join(blocks)
    if not 120 <= len(content) <= 500_000 or "\x00" in content:
        raise ApiError(422, "NO_ARTICLE", "正文过短、过长或格式异常。请改用具体的文章链接。")
    if host == "docs.px4.io":
        content += "\n\n## 来源\nPX4 Contributors · PX4 User Guide · CC BY 4.0 · 网页正文摘取，省略导航和插图。"
    return Page(WebPreview(
        url=url, site=host, title=title, pages=[WebLink(url=k, title=v) for k, v in links.items()],
        message="已检查 robots.txt。仅列出当前页及同站链接，请选择有权使用的内容。",
    ), content)


def read_page(value: str, extra_hosts: str = "", *, preview: bool = False) -> Page:
    hosts = ORIGINS | {host.strip().lower() for host in extra_hosts.split(",") if host.strip()}
    url = _url(value, hosts)
    host = urlsplit(url).hostname
    assert host
    site = _site(host)
    if not site.lock.acquire(blocking=False):
        raise ApiError(429, "SITE_BUSY", "该站点正在读取另一页，请稍后再试。")
    try:
        rules = _rules(site, host)
        for _ in range(3):
            if not rules.can_fetch(url, BOT):
                raise ApiError(403, "ROBOTS_DENIED", FORBIDDEN)
            if site.last_preview and site.last_preview.preview.url == url and time.monotonic() < site.preview_until:
                return site.last_preview
            raw, redirect, follow = _fetch(url, site)
            if redirect is None:
                page = _extract(raw, url, host, rules, follow=follow)
                if preview:
                    site.last_preview = page
                    site.preview_until = time.monotonic() + 90
                return page
            try:
                url = _url(urljoin(url, redirect), {host})
            except (ValueError, ApiError):
                raise ApiError(403, "REDIRECT_DENIED", "链接指向其他站点或非公开路径，已停止。")
        raise ApiError(422, "TOO_MANY_REDIRECTS", "重定向次数过多，已停止。")
    finally:
        site.lock.release()
