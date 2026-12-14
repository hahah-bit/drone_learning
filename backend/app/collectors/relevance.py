from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

RULE_VERSION = "keyword_v1"

DEFAULT_STRONG_TERMS: list[str] = [
    "无人机",
    "quadrotor",
    "quadcopter",
    "multirotor",
    "unmanned aerial",
    "aerial robotics",
    "PX4",
    "ArduPilot",
    "MAVLink",
    "MAVSDK",
]

DEFAULT_WEAK_TERMS: list[str] = [
    "drone",
    "UAV",
    "UAS",
]

DEFAULT_CONTEXT_TERMS: list[str] = [
    "aerial",
    "flight",
    "autopilot",
    "swarm",
    "navigation",
    "飞行",
    "飞控",
]

DEFAULT_EXCLUDE_TERMS: list[str] = [
    "Drone CI",
    "continuous integration",
    "CI/CD runner",
]

DEFAULT_RULES: dict[str, Any] = {
    "rule_version": RULE_VERSION,
    "strong_terms": DEFAULT_STRONG_TERMS,
    "weak_terms": DEFAULT_WEAK_TERMS,
    "context_terms": DEFAULT_CONTEXT_TERMS,
    "exclude_terms": DEFAULT_EXCLUDE_TERMS,
}

_CJK_RE = re.compile(r"[\u4e00-\u9fff]")


@dataclass(frozen=True)
class RelevanceResult:
    matched: bool
    matched_terms: list[str] = field(default_factory=list)
    score: float = 0.0
    relevance_tier: int = 3
    match_reasons: list[str] = field(default_factory=list)
    rule_version: str = RULE_VERSION
    excluded_by: list[str] = field(default_factory=list)


def _contains_cjk(term: str) -> bool:
    return bool(_CJK_RE.search(term))


def _compile_term_pattern(term: str) -> re.Pattern[str]:
    cleaned = term.strip()
    if _contains_cjk(cleaned):
        return re.compile(re.escape(cleaned), re.IGNORECASE)
    parts = re.split(r"\s+", cleaned)
    escaped = r"[\s\-_]+".join(re.escape(p) for p in parts if p)
    return re.compile(rf"(?<![a-z0-9]){escaped}(?![a-z0-9])", re.IGNORECASE)


def _find_matches(text: str, terms: Sequence[str]) -> list[str]:
    if not text:
        return []
    found: list[str] = []
    seen_lower: set[str] = set()
    for term in terms:
        cleaned = term.strip()
        if not cleaned:
            continue
        key = cleaned.lower()
        if key in seen_lower:
            continue
        if _compile_term_pattern(cleaned).search(text):
            found.append(cleaned)
            seen_lower.add(key)
    return found


def _dedup_preserve(items: Sequence[str]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in items:
        key = item.lower()
        if key not in seen:
            seen.add(key)
            out.append(item)
    return out


def assess_detailed(
    title: str | None,
    description: str | None = "",
    tags: Sequence[str] | None = None,
    rules: dict[str, Any] | None = None,
) -> RelevanceResult:
    effective_rules = rules or DEFAULT_RULES
    rule_version = str(effective_rules.get("rule_version") or RULE_VERSION)
    strong_terms = list(effective_rules.get("strong_terms") or DEFAULT_STRONG_TERMS)
    weak_terms = list(effective_rules.get("weak_terms") or DEFAULT_WEAK_TERMS)
    context_terms = list(effective_rules.get("context_terms") or DEFAULT_CONTEXT_TERMS)
    exclude_terms = list(effective_rules.get("exclude_terms") or DEFAULT_EXCLUDE_TERMS)

    title_text = (title or "").strip()
    desc_text = (description or "").strip()
    tags_list = [str(t).strip() for t in (tags or []) if str(t).strip()]
    tags_text = " ".join(tags_list)
    combined_text = " ".join(part for part in (title_text, tags_text, desc_text) if part)

    if not combined_text:
        return RelevanceResult(matched=False, rule_version=rule_version)

    # 1. Exclusion rules take priority (narrow CI/CD exclusions per SPEC 9.6)
    excluded = _find_matches(combined_text, exclude_terms)
    if excluded:
        return RelevanceResult(
            matched=False,
            matched_terms=[],
            score=0.0,
            relevance_tier=3,
            match_reasons=[],
            rule_version=rule_version,
            excluded_by=excluded,
        )

    # 2. Match strong, weak, and context terms per field
    title_strong = _find_matches(title_text, strong_terms)
    tags_strong = _find_matches(tags_text, strong_terms)
    desc_strong = _find_matches(desc_text, strong_terms)

    title_weak = _find_matches(title_text, weak_terms)
    tags_weak = _find_matches(tags_text, weak_terms)
    desc_weak = _find_matches(desc_text, weak_terms)

    all_strong = _dedup_preserve([*title_strong, *tags_strong, *desc_strong])
    all_weak = _dedup_preserve([*title_weak, *tags_weak, *desc_weak])
    all_context = _find_matches(combined_text, context_terms)

    weak_qualified = bool(all_weak and all_context)
    if not all_strong and not weak_qualified:
        return RelevanceResult(matched=False, rule_version=rule_version)

    # 3. Build human-readable match reasons & determine relevance_tier / score
    # Title hits always outrank tag hits, which always outrank description hits.
    reasons: list[str] = []
    for term in title_strong:
        reasons.append(f"标题命中 {term}")
    for term in tags_strong:
        reasons.append(f"标签命中 {term}")
    for term in desc_strong:
        reasons.append(f"简介命中 {term}")

    ctx_note = "、".join(all_context[:3])
    if weak_qualified:
        for term in title_weak:
            reasons.append(f"标题命中 {term}（航空上下文: {ctx_note}）")
        for term in tags_weak:
            reasons.append(f"标签命中 {term}（航空上下文: {ctx_note}）")
        for term in desc_weak:
            reasons.append(f"简介命中 {term}（航空上下文: {ctx_note}）")

    matched_terms = _dedup_preserve(
        [*all_strong, *(all_weak if weak_qualified else []), *(all_context if weak_qualified else [])]
    )
    extra_hits = max(0, len(matched_terms) - 1)

    if title_strong:
        tier = 1
        score = 100.0 + min(15.0, 2.0 * extra_hits)
    elif weak_qualified and title_weak:
        tier = 1
        score = 80.0 + min(15.0, 2.0 * extra_hits)
    elif tags_strong:
        tier = 2
        score = 50.0 + min(15.0, 2.0 * extra_hits)
    elif weak_qualified and tags_weak:
        tier = 2
        score = 40.0 + min(15.0, 2.0 * extra_hits)
    elif desc_strong:
        tier = 3
        score = 20.0 + min(10.0, 2.0 * extra_hits)
    else:
        tier = 3
        score = 15.0 + min(10.0, 2.0 * extra_hits)

    return RelevanceResult(
        matched=True,
        matched_terms=matched_terms,
        score=score,
        relevance_tier=tier,
        match_reasons=reasons,
        rule_version=rule_version,
    )


def assess(
    title: str | None,
    description: str | None = "",
    tags: Sequence[str] | None = None,
    rules: dict[str, Any] | None = None,
) -> tuple[bool, list[str], float]:
    """Assess drone relevance using keyword_v1 rules.

    Returns (matched, matched_terms, score) with title matches weighted highest.
    """
    result = assess_detailed(title, description, tags, rules=rules)
    return result.matched, result.matched_terms, result.score
