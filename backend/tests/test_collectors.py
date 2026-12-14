from __future__ import annotations

import json
from datetime import timedelta

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.collectors import github, hackertube, openreview, pmlr
from app.collectors.base import (
    Candidate,
    RateLimited,
    SchemaChanged,
    SourceUnavailable,
    upsert_candidates,
)
from app.collectors.relevance import assess, assess_detailed
from app.collectors.runner import run_collector
from app.core.db import utcnow
from app.models import CollectionRun, CollectorConfig, Resource, ResourceSource
from app.routers import admin_resources
from app.worker import recover_interrupted_runs, run_due_collectors, run_worker
from tests.conftest import (
    TEST_ADMIN_1_PASS,
    TEST_ADMIN_1_USER,
    login_as,
    make_test_settings,
)

ORIGIN_HEADER = {"Origin": "http://localhost:5173"}


@pytest.fixture()
def admin_res_app(test_app):
    """Mount admin_resources.router locally inside tests without touching main.py/conftest.py."""
    existing_paths = {getattr(r, "path", "") for r in test_app.routes}
    if "/api/v1/admin/resources" not in existing_paths:
        test_app.include_router(admin_resources.router)
    return test_app


@pytest.fixture()
def admin_res_client(admin_res_app):
    with TestClient(admin_res_app) as c:
        csrf = login_as(c, TEST_ADMIN_1_USER, TEST_ADMIN_1_PASS)
        yield c, csrf


# --- 1. Relevance Rules (keyword_v1) ---


def test_relevance_strong_terms_and_word_boundaries():
    matched, terms, score = assess("Autonomous Quadrotor Trajectory Optimization", "MPC for agile flight", [])
    assert matched is True
    assert any(t.lower() == "quadrotor" for t in terms)
    assert score >= 100.0

    # Chinese strong phrase
    zh_matched, zh_terms, zh_score = assess("从零组装四旋翼无人机实战", "飞控参数调优", [])
    assert zh_matched is True
    assert "无人机" in zh_terms
    assert zh_score >= 100.0

    # Word boundary check: 'syndrome' must NOT match 'drone'
    sb_matched, sb_terms, sb_score = assess("Syndrome Flight Analysis", "Aviation medical syndrome study", [])
    assert sb_matched is False
    assert sb_terms == []
    assert sb_score == 0.0


def test_relevance_weak_term_requires_aviation_context():
    # 'drone' without aviation context -> rejected
    matched_no_ctx, terms_no_ctx, score_no_ctx = assess("Drone Music Synthesizer", "Ambient audio generator", ["audio"])
    assert matched_no_ctx is False
    assert terms_no_ctx == []
    assert score_no_ctx == 0.0

    # 'drone' with aviation context -> accepted
    matched_ctx, terms_ctx, score_ctx = assess(
        "Open Drone Firmware", "Autonomous flight and autopilot stack", ["embedded"]
    )
    assert matched_ctx is True
    assert any(t.lower() == "drone" for t in terms_ctx)
    assert score_ctx >= 80.0


def test_relevance_excludes_drone_ci():
    matched, terms, score = assess(
        "Drone CI",
        "Continuous integration platform built on containers",
        ["drone", "ci", "devops"],
    )
    assert matched is False
    assert terms == []
    assert score == 0.0

    matched2, _, _ = assess(
        "drone/drone-runner-docker",
        "Official CI/CD runner for Drone CI pipelines",
        ["drone", "flight"],
    )
    assert matched2 is False


def test_relevance_title_weight_highest():
    m_title, _, s_title = assess("PX4 Flight Controller", "Embedded C++ software", [])
    m_tag, _, s_tag = assess("Embedded Flight Controller", "C++ software", ["PX4"])
    m_desc, _, s_desc = assess("Embedded Controller", "Compatible with PX4 firmware", [])
    assert m_title and m_tag and m_desc
    assert s_title > s_tag > s_desc

    detail = assess_detailed("Quadrotor Swarm Control", "Built for MAVLink telemetry", [])
    assert detail.relevance_tier == 1
    assert any("标题命中" in r for r in detail.match_reasons)


# --- 2. Upsert Idempotency & Admin Override Preservation ---


def test_upsert_idempotent_and_preserves_admin_overrides(test_app):
    cand_v1 = Candidate(
        type="project",
        title="PX4/PX4-Autopilot",
        description="PX4 Autopilot Software for quadrotor flight control",
        url="https://github.com/PX4/PX4-Autopilot",
        source="github",
        source_id="5298790",
        canonical_key="github:5298790",
        year=2024,
        stars=8200,
        language="C++",
        authors=["PX4"],
        venue=None,
        tags=["px4", "uav", "autopilot"],
        license="BSD-3-Clause",
        attribution="GitHub (PX4/PX4-Autopilot)",
        metadata={"full_name": "PX4/PX4-Autopilot", "archived": False},
    )

    with test_app.state.session_factory() as db:
        c1 = upsert_candidates(db, [cand_v1])
        db.commit()
        assert c1.scanned == 1
        assert c1.matched == 1
        assert c1.created == 1
        assert c1.updated == 0
        assert c1.skipped == 0

        # Exact same candidate again -> no duplicate rows, skipped=1 (unchanged)
        c2 = upsert_candidates(db, [cand_v1])
        db.commit()
        assert c2.created == 0
        assert c2.updated == 0
        assert c2.skipped == 1
        assert len(db.execute(select(Resource)).scalars().all()) == 1
        assert len(db.execute(select(ResourceSource)).scalars().all()) == 1

        # Apply admin overrides + hide
        res = db.execute(select(Resource).where(Resource.canonical_key == "github:5298790")).scalar_one()
        res.admin_hidden = True
        res.admin_title = "PX4 官方飞控固件（人工精校标题）"
        res.admin_description = "人工整理的 PX4 简介"
        res.admin_tags = ["飞控", "PX4"]
        db.commit()

        # Re-collect with updated upstream stars & description
        cand_v2 = Candidate(
            type="project",
            title="PX4/PX4-Autopilot",
            description="Updated upstream PX4 Autopilot quadrotor description",
            url="https://github.com/PX4/PX4-Autopilot",
            source="github",
            source_id="5298790",
            canonical_key="github:5298790",
            year=2024,
            stars=9500,
            language="C++",
            authors=["PX4"],
            venue=None,
            tags=["px4", "uav", "autopilot", "mavlink"],
            license="BSD-3-Clause",
            attribution="GitHub (PX4/PX4-Autopilot)",
            metadata={"full_name": "PX4/PX4-Autopilot", "archived": False},
        )
        c3 = upsert_candidates(db, [cand_v2])
        db.commit()
        assert c3.created == 0
        assert c3.updated == 1

        refreshed = db.execute(select(Resource).where(Resource.canonical_key == "github:5298790")).scalar_one()
        assert refreshed.stars == 9500
        assert refreshed.description == "Updated upstream PX4 Autopilot quadrotor description"
        # Admin fields MUST NOT be overwritten
        assert refreshed.admin_hidden is True
        assert refreshed.admin_title == "PX4 官方飞控固件（人工精校标题）"
        assert refreshed.admin_description == "人工整理的 PX4 简介"
        assert refreshed.admin_tags == ["飞控", "PX4"]


def test_upsert_same_source_adds_doi_alias_without_duplicating(test_app):
    p1 = Candidate(
        type="paper",
        title="Agile Quadrotor Flight via Deep RL",
        description="Quadrotor trajectory tracking",
        url="https://proceedings.mlr.press/v235/smith24a.html",
        source="pmlr",
        source_id="https://proceedings.mlr.press/v235/smith24a.html",
        canonical_key="pmlr:https://proceedings.mlr.press/v235/smith24a.html",
        year=2024,
        authors=["Alice Smith"],
        venue="ICML 2024",
    )
    p2_with_doi = Candidate(
        type="paper",
        title="Agile Quadrotor Flight via Deep RL",
        description="Quadrotor trajectory tracking",
        url="https://proceedings.mlr.press/v235/smith24a.html",
        source="pmlr",
        source_id="https://proceedings.mlr.press/v235/smith24a.html",
        canonical_key="doi:10.1234/icml.2024.smith",
        year=2024,
        authors=["Alice Smith"],
        venue="ICML 2024",
        identifier_aliases=["pmlr:https://proceedings.mlr.press/v235/smith24a.html"],
    )

    with test_app.state.session_factory() as db:
        upsert_candidates(db, [p1])
        db.commit()
        c2 = upsert_candidates(db, [p2_with_doi])
        db.commit()
        assert c2.created == 0
        assert c2.updated == 1
        rows = db.execute(select(Resource)).scalars().all()
        assert len(rows) == 1
        assert rows[0].canonical_key == "pmlr:https://proceedings.mlr.press/v235/smith24a.html"
        assert "doi:10.1234/icml.2024.smith" in rows[0].identifier_aliases


# --- 3. GitHub Adapter & Rate Limiting ---


def test_github_adapter_sample_parsing():
    captured_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        return httpx.Response(
            200,
            json={
                "total_count": 2,
                "items": [
                    {
                        "id": 123456,
                        "full_name": "ArduPilot/ardupilot",
                        "html_url": "https://github.com/ArduPilot/ardupilot",
                        "description": "ArduPlane, ArduCopter, ArduRover, ArduSub source",
                        "stargazers_count": 11000,
                        "language": "C++",
                        "pushed_at": "2026-10-01T12:00:00Z",
                        "created_at": "2012-09-01T00:00:00Z",
                        "archived": False,
                        "license": {"spdx_id": "GPL-3.0", "name": "GNU GPL v3"},
                        "topics": ["ardupilot", "uav", "autopilot"],
                        "owner": {"login": "ArduPilot"},
                    },
                    {
                        "id": 999999,
                        "full_name": "old/archived-drone",
                        "html_url": "https://github.com/old/archived-drone",
                        "description": "Old archived quadrotor",
                        "stargazers_count": 500,
                        "language": "Python",
                        "pushed_at": "2020-01-01T00:00:00Z",
                        "archived": True,
                        "license": None,
                        "topics": [],
                    },
                ],
            },
            headers={"X-RateLimit-Remaining": "25"},
        )

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as client:
        cands = github.fetch(
            {"queries": ["ArduPilot"], "star_threshold": 100, "per_page": 50, "max_pages": 1},
            client,
            token="dummy-test-token",
        )

    assert len(captured_requests) == 1
    req = captured_requests[0]
    assert req.headers.get("accept") == "application/vnd.github+json"
    assert req.headers.get("authorization") == "Bearer dummy-test-token"
    assert "ArduPilot in:name,description stars:>=100 fork:false archived:false" in req.url.params["q"]
    assert req.url.params["sort"] == "stars"

    # Archived repo skipped
    assert len(cands) == 1
    c = cands[0]
    assert c.type == "project"
    assert c.source == "github"
    assert c.source_id == "123456"
    assert c.canonical_key == "github:123456"
    assert c.stars == 11000
    assert c.language == "C++"
    assert c.license == "GPL-3.0"
    assert "ardupilot" in c.tags
    assert c.metadata["pushed_at"] == "2026-10-01T12:00:00Z"


def test_github_adapter_403_raises_rate_limited():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            json={"message": "API rate limit exceeded"},
            headers={"Retry-After": "120"},
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(RateLimited) as exc_info:
            github.fetch({"queries": ["PX4"], "per_page": 10, "max_pages": 1}, client)

    assert exc_info.value.retry_after == 120


# --- 4. OpenReview Adapter (venueid exact filtering + API v2 value structure) ---


def test_openreview_adapter_venueid_filtering():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params.get("content.venueid") == "ICLR.cc/2026/Conference"
        return httpx.Response(
            200,
            json={
                "notes": [
                    {
                        "id": "forum_acc_1",
                        "forum": "forum_acc_1",
                        "content": {
                            "title": {"value": "Vision-Based Quadrotor Racing at High Speed"},
                            "abstract": {"value": "Autonomous quadrotor flight with neural control."},
                            "authors": {"value": ["Jane Doe", "John Roe"]},
                            "keywords": {"value": ["quadrotor", "robotics"]},
                            "venueid": {"value": "ICLR.cc/2026/Conference"},
                            "venue": {"value": "ICLR 2026 Poster"},
                        },
                    },
                    {
                        "id": "forum_rej_2",
                        "forum": "forum_rej_2",
                        "content": {
                            "title": {"value": "Rejected Quadrotor Paper"},
                            "abstract": {"value": "Quadrotor study"},
                            "authors": {"value": ["Someone"]},
                            "venueid": {"value": "ICLR.cc/2026/Conference/Rejected_Submission"},
                            "venue": {"value": "Submitted to ICLR 2026"},
                        },
                    },
                    {
                        "id": "forum_ws_3",
                        "forum": "forum_ws_3",
                        "content": {
                            "title": {"value": "Workshop UAV Control"},
                            "abstract": {"value": "UAV autopilot"},
                            "authors": {"value": ["Other"]},
                            "venueid": {"value": "ICLR.cc/2026/Workshop/Robotics"},
                            "venue": {"value": "ICLR Workshop"},
                        },
                    },
                ]
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        cands = openreview.fetch(
            {"venues": ["ICLR.cc/2026/Conference"], "page_size": 100, "max_pages_per_run": 1},
            client,
        )

    assert len(cands) == 1
    c = cands[0]
    assert c.type == "paper"
    assert c.source == "openreview"
    assert c.source_id == "forum_acc_1"
    assert c.canonical_key == "openreview:forum_acc_1"
    assert c.url == "https://openreview.net/forum?id=forum_acc_1"
    assert c.year == 2026
    assert c.authors == ["Jane Doe", "John Roe"]
    assert "quadrotor" in c.tags


# --- 5. PMLR Adapter (Directory HTML + Detail Page Abstract & DOI) ---


def test_pmlr_adapter_directory_and_detail_parsing():
    index_html = """
    <html><body>
      <div class="paper">
        <p class="title">Safe Quadrotor Navigation Under Wind Disturbances</p>
        <p class="details"><span class="authors">Lin Zhang,&nbsp;Wei Chen</span>; PMLR 235:100-112</p>
        <p class="links">
          [<a href="https://proceedings.mlr.press/v235/zhang24a.html">abs</a>]
          [<a href="https://proceedings.mlr.press/v235/zhang24a/zhang24a.pdf">Download PDF</a>]
        </p>
      </div>
      <div class="paper">
        <p class="title">Aerial Robotics Planning with Learning</p>
        <p class="details"><span class="authors">Bob Lee</span>; PMLR 235:200-210</p>
        <p class="links">
          [<a href="lee24b.html">abs</a>]
          [<a href="lee24b/lee24b.pdf">Download PDF</a>]
        </p>
      </div>
    </body></html>
    """
    detail_zhang = """
    <html>
      <head>
        <meta name="citation_doi" content="10.48550/icml.2024.zhang24a" />
      </head>
      <body>
        <div id="abstract" class="abstract">We propose an adaptive quadrotor controller for wind resilience.</div>
      </body>
    </html>
    """
    detail_lee = """
    <html><body>
      <div id="abstract" class="abstract">Trajectory optimization for aerial robotics swarms.</div>
    </body></html>
    """

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == "https://proceedings.mlr.press/v235/":
            return httpx.Response(200, text=index_html, headers={"content-type": "text/html"})
        if url == "https://proceedings.mlr.press/v235/zhang24a.html":
            return httpx.Response(200, text=detail_zhang, headers={"content-type": "text/html"})
        if url == "https://proceedings.mlr.press/v235/lee24b.html":
            return httpx.Response(200, text=detail_lee, headers={"content-type": "text/html"})
        return httpx.Response(404, text="Not Found")

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        cands = pmlr.fetch({"volumes": [235], "detail_limit": 10}, client)

    assert len(cands) == 2
    by_title = {c.title: c for c in cands}

    z = by_title["Safe Quadrotor Navigation Under Wind Disturbances"]
    assert z.canonical_key == "doi:10.48550/icml.2024.zhang24a"
    assert "pmlr:https://proceedings.mlr.press/v235/zhang24a.html" in z.identifier_aliases
    assert z.url == "https://proceedings.mlr.press/v235/zhang24a.html"
    assert z.year == 2024
    assert z.venue == "ICML 2024"
    assert "wind resilience" in z.description
    assert z.authors == ["Lin Zhang", "Wei Chen"]

    l = by_title["Aerial Robotics Planning with Learning"]
    assert l.canonical_key == "pmlr:https://proceedings.mlr.press/v235/lee24b.html"
    assert l.url == "https://proceedings.mlr.press/v235/lee24b.html"
    assert "aerial robotics" in l.description


# --- 6. HackerTube Adapter (Non-JSONL error handling & Valid JSONL mapping) ---


def test_hackertube_non_jsonl_and_runner_health(test_app):
    # HTML response -> SchemaChanged
    def html_handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<!doctype html><html><body>Login</body></html>", headers={"content-type": "text/html"})

    with httpx.Client(transport=httpx.MockTransport(html_handler)) as client:
        with pytest.raises(SchemaChanged):
            hackertube.fetch({"url": "https://hackertube.org/download/videos.jsonl"}, client)

    # 404 response -> SourceUnavailable
    def not_found_handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(404, text="Not found")

    with httpx.Client(transport=httpx.MockTransport(not_found_handler)) as client:
        with pytest.raises(SourceUnavailable):
            hackertube.fetch({"url": "https://hackertube.org/download/videos.jsonl"}, client)

    # Verify runner records schema_changed and preserves existing resources
    with test_app.state.session_factory() as db:
        # Seed an existing hackertube resource first
        existing = Candidate(
            type="video",
            title="PX4 Quadrotor Tuning Guide",
            description="Complete PX4 flight tuning walkthrough",
            url="https://www.youtube.com/watch?v=abc123XYZ00",
            source="hackertube",
            source_id="abc123XYZ00",
            canonical_key="youtube:abc123XYZ00",
            license="ODC-By 1.0",
            attribution="HackerTube / open-index/hacker-news",
        )
        upsert_candidates(db, [existing])
        db.commit()

        cfg = db.execute(select(CollectorConfig).where(CollectorConfig.adapter == "hackertube")).scalar_one()
        with httpx.Client(transport=httpx.MockTransport(html_handler)) as client:
            run = run_collector(db, cfg.id, client=client)

        assert run.status == "failed"
        assert run.error_code == "schema_changed"
        db.refresh(cfg)
        assert cfg.health == "schema_changed"
        # Existing data MUST NOT be cleared
        assert db.execute(select(Resource).where(Resource.canonical_key == "youtube:abc123XYZ00")).scalar_one_or_none() is not None


def test_hackertube_import_jsonl_mapping():
    sample = "\n".join(
        [
            json.dumps(
                {
                    "video_id": "dQw4w9WgXcQ",
                    "title": "Building a PX4 Quadrotor From Scratch",
                    "description": "Step-by-step PX4 flight controller setup",
                    "channel": "Drone Lab",
                    "tags": ["px4", "quadrotor"],
                    "score": 42,
                }
            ),
            json.dumps(
                {
                    "video_id": "zzzz1111222",
                    "title": "Cooking Pasta",
                    "description": "Italian recipe",
                    "channel": "Chef",
                }
            ),
        ]
    )
    cands = hackertube.import_jsonl(sample)
    assert len(cands) == 2
    first = cands[0]
    assert first.type == "video"
    assert first.url == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert first.canonical_key == "youtube:dQw4w9WgXcQ"
    assert first.license == "ODC-By 1.0"
    assert "HackerTube" in (first.attribution or "")
    assert "open-index/hacker-news" in (first.attribution or "")
    assert first.score == 42.0
    assert first.published_at is None  # missing published date stays None


# --- 7. Runner Active-Run Deduplication & Scheduling ---


def test_runner_returns_active_run_and_sets_schedule(test_app):
    with test_app.state.session_factory() as db:
        gh_cfg = db.execute(select(CollectorConfig).where(CollectorConfig.adapter == "github")).scalar_one()
        or_cfg = db.execute(select(CollectorConfig).where(CollectorConfig.adapter == "openreview")).scalar_one()

        # Insert a running job for github -> run_collector must return the same run ID
        active = CollectionRun(
            config_id=gh_cfg.id,
            status="running",
            started_at=utcnow(),
            created_at=utcnow(),
        )
        db.add(active)
        db.commit()

        same_run = run_collector(db, gh_cfg.id, fetcher=lambda _cfg, _c: [])
        assert same_run.id == active.id

        # OpenReview weekly schedule check
        before = utcnow()
        or_run = run_collector(db, or_cfg.id, fetcher=lambda _cfg, _c: [])
        assert or_run.status == "succeeded"
        assert or_run.outcome == "no_match"
        db.refresh(or_cfg)
        assert or_cfg.last_success_at is not None
        assert or_cfg.next_run_at is not None
        assert (or_cfg.next_run_at - before) >= timedelta(days=6, hours=23)


# --- 8. Admin Resources & Collectors Router Tests ---


def test_admin_resources_auth_and_csrf_guards(admin_res_app, admin_res_client):
    with TestClient(admin_res_app) as anon:
        assert anon.get("/api/v1/admin/resources").status_code == 401
        assert anon.get("/api/v1/admin/collectors").status_code == 401
        assert anon.get("/api/v1/admin/collection-runs").status_code == 401

    client, _csrf = admin_res_client
    # Missing CSRF on write must return 403
    collectors = client.get("/api/v1/admin/collectors").json()["items"]
    gh_id = next(c["id"] for c in collectors if c["adapter"] == "github")
    resp = client.patch(f"/api/v1/admin/collectors/{gh_id}", json={"enabled": False}, headers=ORIGIN_HEADER)
    assert resp.status_code == 403


def test_admin_resources_endpoints_end_to_end(admin_res_app, admin_res_client):
    client, csrf = admin_res_client
    write_headers = {**ORIGIN_HEADER, "X-CSRF-Token": csrf}

    # Inject fake github fetcher via app.state
    fake_cand = Candidate(
        type="project",
        title="mavlink/MAVSDK",
        description="MAVSDK library for quadrotor and UAV mission control",
        url="https://github.com/mavlink/MAVSDK",
        source="github",
        source_id="777888",
        canonical_key="github:777888",
        year=2025,
        stars=1400,
        language="C++",
        authors=["mavlink"],
        tags=["mavsdk", "mavlink", "uav"],
        license="BSD-3-Clause",
        attribution="GitHub (mavlink/MAVSDK)",
        metadata={"full_name": "mavlink/MAVSDK"},
    )
    admin_res_app.state.collector_fetchers = {"github": lambda _cfg, _c: [fake_cand]}

    # 1. List collectors & patch config (valid + invalid schema)
    col_list = client.get("/api/v1/admin/collectors")
    assert col_list.status_code == 200
    items = col_list.json()["items"]
    assert {c["adapter"] for c in items} == {"github", "hackertube", "openreview", "pmlr"}
    gh_id = next(c["id"] for c in items if c["adapter"] == "github")

    # Invalid config returns 422
    bad_patch = client.patch(
        f"/api/v1/admin/collectors/{gh_id}",
        json={"config": {"min_stars": -5}},
        headers=write_headers,
    )
    assert bad_patch.status_code == 422

    # Valid config patch
    ok_patch = client.patch(
        f"/api/v1/admin/collectors/{gh_id}",
        json={"config": {"min_stars": 150}},
        headers=write_headers,
    )
    assert ok_patch.status_code == 200
    assert ok_patch.json()["config"]["min_stars"] == 150
    assert ok_patch.json()["config_version"] == 2

    # 2. Trigger run with Idempotency-Key
    idem_headers = {**write_headers, "Idempotency-Key": "run-gh-001"}
    r1 = client.post(f"/api/v1/admin/collectors/{gh_id}/runs", headers=idem_headers)
    assert r1.status_code == 200
    run1_data = r1.json()
    assert run1_data["status"] == "succeeded"
    assert run1_data["created_count"] == 1

    # Replay with same Idempotency-Key returns same run ID
    r2 = client.post(f"/api/v1/admin/collectors/{gh_id}/runs", headers=idem_headers)
    assert r2.status_code == 200
    assert r2.json()["id"] == run1_data["id"]

    # List & get collection runs
    runs_resp = client.get("/api/v1/admin/collection-runs?adapter=github")
    assert runs_resp.status_code == 200
    assert runs_resp.json()["total"] == 1
    run_detail = client.get(f"/api/v1/admin/collection-runs/{run1_data['id']}")
    assert run_detail.status_code == 200
    assert run_detail.json()["created_count"] == 1

    # 3. List admin resources & patch admin override/hide
    res_list = client.get("/api/v1/admin/resources?type=project&q=MAVSDK&hidden=false")
    assert res_list.status_code == 200
    assert res_list.json()["total"] == 1
    res_item = res_list.json()["items"][0]
    assert "MAVSDK" in res_item["matched_terms"]
    assert len(res_item["sources"]) == 1
    assert res_item["sources"][0]["source"] == "github"

    # Patch title/description/tags and verify public API reflects overrides
    res_id = res_item["id"]
    patched = client.patch(
        f"/api/v1/admin/resources/{res_id}",
        json={
            "admin_title": "MAVSDK 无人机开发库",
            "admin_description": "中文精选说明",
            "admin_tags": ["MAVSDK", "开发工具"],
        },
        headers=write_headers,
    )
    assert patched.status_code == 200
    assert patched.json()["effective_title"] == "MAVSDK 无人机开发库"

    pub = client.get("/api/v1/public/resources?type=project")
    assert pub.status_code == 200
    assert pub.json()["total"] == 1
    assert pub.json()["items"][0]["title"] == "MAVSDK 无人机开发库"

    # Hide resource -> disappears from public API, still visible in admin?hidden=true
    hide_resp = client.patch(
        f"/api/v1/admin/resources/{res_id}",
        json={"admin_hidden": True},
        headers=write_headers,
    )
    assert hide_resp.status_code == 200
    assert hide_resp.json()["admin_hidden"] is True
    assert client.get("/api/v1/public/resources").json()["total"] == 0
    assert client.get("/api/v1/admin/resources?hidden=true").json()["total"] == 1

    # 4. HackerTube snapshot multipart import (valid + invalid HTML)
    jsonl_payload = "\n".join(
        [
            json.dumps(
                {
                    "video_id": "uavVid00001",
                    "title": "PX4 Autonomy Quadcopter Demo",
                    "description": "Autonomous quadcopter flight test",
                    "channel": "AeroDev",
                    "score": 88,
                }
            ),
            json.dumps(
                {
                    "video_id": "nonDrone999",
                    "title": "Database Internals",
                    "description": "B-Tree indexing",
                    "channel": "DBTalks",
                }
            ),
        ]
    )
    imp_ok = client.post(
        "/api/v1/admin/collectors/hackertube/import",
        files={"file": ("videos.jsonl", jsonl_payload.encode("utf-8"), "application/x-ndjson")},
        headers=write_headers,
    )
    assert imp_ok.status_code == 200
    imp_data = imp_ok.json()
    assert imp_data["status"] == "succeeded"
    assert imp_data["scanned_count"] == 2
    assert imp_data["matched_count"] == 1
    assert imp_data["created_count"] == 1
    assert imp_data["skipped_count"] == 1

    # Invalid HTML upload -> 422 and collector health recorded as schema_changed
    imp_bad = client.post(
        "/api/v1/admin/collectors/hackertube/import",
        files={"file": ("bad.jsonl", b"<html><body>404</body></html>", "text/html")},
        headers=write_headers,
    )
    assert imp_bad.status_code == 422
    ht_cfg = client.get("/api/v1/admin/collectors/hackertube").json()
    assert ht_cfg["health"] == "schema_changed"


# --- 9. Worker Startup Recovery, Due Scheduling & Disabled Mode ---


def test_worker_recovery_due_execution_and_disabled(test_app, test_db_url):
    with test_app.state.session_factory() as db:
        gh_cfg = db.execute(select(CollectorConfig).where(CollectorConfig.adapter == "github")).scalar_one()
        # Simulate crashed leftover 'running' job
        stale = CollectionRun(
            config_id=gh_cfg.id,
            status="running",
            started_at=utcnow() - timedelta(minutes=10),
            created_at=utcnow() - timedelta(minutes=10),
        )
        db.add(stale)
        # Disable other collectors so only github is due
        for cfg in db.execute(select(CollectorConfig)).scalars().all():
            if cfg.adapter != "github":
                cfg.enabled = False
        db.commit()

        recovered = recover_interrupted_runs(db)
        assert recovered == 1
        db.refresh(stale)
        assert stale.status == "failed"
        assert stale.error_code == "interrupted"

        # Run due collectors with injected fake fetcher
        runs = run_due_collectors(
            db,
            fetchers={
                "github": lambda _cfg, _c: [
                    Candidate(
                        type="project",
                        title="worker/quadrotor-sim",
                        description="Quadrotor flight simulation",
                        url="https://github.com/worker/quadrotor-sim",
                        source="github",
                        source_id="555111",
                        canonical_key="github:555111",
                    )
                ]
            },
        )
        assert len(runs) == 1
        assert runs[0].status == "succeeded"
        assert runs[0].created_count == 1

        # Running due collectors immediately again should find none due
        runs2 = run_due_collectors(db, fetchers={"github": lambda _cfg, _c: []})
        assert runs2 == []

    # COLLECTOR_ENABLED=false -> exits cleanly with code 0
    disabled_settings = make_test_settings(test_db_url, collector_enabled=False)
    assert run_worker(settings=disabled_settings, max_iterations=1) == 0


def test_transient_retry_and_429_rate_limit(monkeypatch):
    from app.collectors import base as base_mod

    monkeypatch.setattr(base_mod.time, "sleep", lambda _s: None)
    attempts = {"n": 0}

    def flaky_handler(_req: httpx.Request) -> httpx.Response:
        attempts["n"] += 1
        if attempts["n"] <= 2:
            return httpx.Response(503, text="Service Unavailable")
        return httpx.Response(200, json={"items": []})

    with httpx.Client(transport=httpx.MockTransport(flaky_handler)) as client:
        res = github.fetch({"queries": ["PX4"], "per_page": 10, "max_pages": 1}, client)
    assert res == []
    assert attempts["n"] == 3

    # 429 with X-RateLimit-Reset
    future_ts = int((utcnow() + timedelta(seconds=90)).timestamp())

    def rl_handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"X-RateLimit-Reset": str(future_ts)})

    with httpx.Client(transport=httpx.MockTransport(rl_handler)) as client:
        with pytest.raises(RateLimited) as exc_info:
            github.fetch({"queries": ["PX4"], "per_page": 10, "max_pages": 1}, client)
    assert exc_info.value.retry_after is not None and exc_info.value.retry_after > 0


def test_pmlr_detail_limit_and_cursor_resume(test_app):
    index_html = """
    <html><body>
      <div class="paper">
        <p class="title">Quadrotor Control Part One</p>
        <p class="details"><span class="authors">Author One</span></p>
        <p class="links">[<a href="https://proceedings.mlr.press/v235/p1.html">abs</a>]</p>
      </div>
      <div class="paper">
        <p class="title">Quadrotor Control Part Two</p>
        <p class="details"><span class="authors">Author Two</span></p>
        <p class="links">[<a href="https://proceedings.mlr.press/v235/p2.html">abs</a>]</p>
      </div>
    </body></html>
    """

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == "https://proceedings.mlr.press/v235/":
            return httpx.Response(200, text=index_html)
        if url.endswith("p1.html"):
            return httpx.Response(200, text='<div class="abstract">Quadrotor abstract 1</div>')
        if url.endswith("p2.html"):
            return httpx.Response(200, text='<div class="abstract">Quadrotor abstract 2</div>')
        return httpx.Response(404)

    with test_app.state.session_factory() as db:
        cfg = db.execute(select(CollectorConfig).where(CollectorConfig.adapter == "pmlr")).scalar_one()
        cfg.config = {
            "volumes": [{"venue": "ICML", "year": 2024, "volume": 235, "url": "https://proceedings.mlr.press/v235/"}],
            "detail_limit": 1,
            "schedule": "weekly",
        }
        db.commit()

        with httpx.Client(transport=httpx.MockTransport(handler)) as client:
            r1 = run_collector(db, cfg.id, client=client)
            assert r1.status == "partial"
            assert r1.outcome == "budget_exhausted"
            assert r1.created_count == 1

            # Second run resumes from offset=1 even though index HTML hash is unchanged
            r2 = run_collector(db, cfg.id, client=client)
            assert r2.status == "succeeded"
            assert r2.created_count == 1
            assert len(db.execute(select(Resource)).scalars().all()) == 2


def test_admin_empty_query_params_and_active_run_dedup(admin_res_app, admin_res_client):
    client, csrf = admin_res_client
    write_headers = {**ORIGIN_HEADER, "X-CSRF-Token": csrf}

    # Empty query params ?type=&q=&hidden= must succeed cleanly
    resp = client.get("/api/v1/admin/resources?type=&q=&hidden=")
    assert resp.status_code == 200
    assert resp.json()["total"] == 0

    # Active running job -> POST /runs returns same run id
    with admin_res_app.state.session_factory() as db:
        gh_cfg = db.execute(select(CollectorConfig).where(CollectorConfig.adapter == "github")).scalar_one()
        active = CollectionRun(
            config_id=gh_cfg.id,
            status="running",
            started_at=utcnow(),
            created_at=utcnow(),
        )
        db.add(active)
        db.commit()
        active_id = active.id
        gh_id = gh_cfg.id

    r = client.post(f"/api/v1/admin/collectors/{gh_id}/runs", headers=write_headers)
    assert r.status_code == 200
    assert r.json()["id"] == active_id
    assert r.json()["status"] == "running"


def test_cli_unknown_source_and_manual_run(test_app, monkeypatch, capsys):
    from app.collectors import cli as cli_mod

    assert cli_mod.main(["nonexistent_source"]) == 2

    # Run 'github' via CLI with mocked github.fetch_pages
    monkeypatch.setattr(
        github,
        "fetch_pages",
        lambda _cfg, _c, cursor=None, token=None: iter(
            [
                (
                    [
                        Candidate(
                            type="project",
                            title="cli/px4-demo",
                            description="PX4 quadrotor CLI test",
                            url="https://github.com/cli/px4-demo",
                            source="github",
                            source_id="991122",
                            canonical_key="github:991122",
                        )
                    ],
                    {"done": True},
                    True,
                )
            ]
        ),
    )
    rc = cli_mod.main(["github"])
    assert rc == 0
    out = capsys.readouterr().out
    assert "[github]" in out
    assert "created=1" in out

