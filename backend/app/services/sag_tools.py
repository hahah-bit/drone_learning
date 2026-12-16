"""Read-only search tools and answer skills. No model-supplied endpoints or executable tools."""

from __future__ import annotations

import asyncio
import ipaddress
import re
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlsplit

import httpx

from app.core.errors import ApiError

SearchEngine = Literal["exa", "deepseek"]
Skill = Literal["auto", "research", "tutor", "diagnose", "compare"]
# Adapted for a closed set of read-only tools from the Exa search skill and the RAG workflow.
# https://github.com/exa-labs/exa-mcp-server/tree/main/skills/search
# https://github.com/ericrisco/rsc-harness/blob/main/skills/rag/SKILL.md
SKILLS = {
    "research": "先核实问题的范围和时间。优先引用原始资料，检查来源是否独立，并标明相互矛盾或缺少依据的地方。概括整本书时交代主旨、关键章节和适用对象。",
    "tutor": "从读者已有基础出发，用一个简短例子说明核心概念，再列有先后顺序的练习和可核对的学习目标。篇幅与问题难度匹配。",
    "diagnose": "先区分已知现象和待验证假设。按成本与风险排列可逆的验证方法，每项写明预期现象和分支。材料不足时只追问最关键的信息。",
    "compare": "先明确选择约束，用相同维度核对各方案。必要时用 Markdown 对照表。按适用场景给建议，缺失的数据不推测。",
}
OBJECTIVES = {
    "tutor": "优先找原作者的入门教程、教材、示例与验证标准。",
    "diagnose": "优先找相同版本的官方排障手册、已确认的问题记录和发布说明。",
    "compare": "优先找各个对象的原始规格、版本和适用条件，排除广告与营销软文。",
    "research": "优先找原始文档、研究资料或官方发布，提供直接回答问题的段落及日期。",
}
ENGINES = {"exa": "Exa MCP", "deepseek": "DeepSeek Search"}
EXA_URL = "https://mcp.exa.ai/mcp?tools=web_search_exa"
DEEPSEEK_SEARCH = "https://api.deepseek.com/v1/tools/search"


def select_skill(skill: Skill, question: str) -> str:
    if skill != "auto":
        return skill
    for match, selected in (
        (r"排查|报错|失败|出错|无法|不工作|故障|error\b|exception\b", "diagnose"),
        (r"比较|对比|区别|怎么选|差异|优缺点|\bvs\b", "compare"),
        (r"从零|入门|教程|新手|怎么学|准备什么|0[-到]1|初学", "tutor"),
    ):
        if re.search(match, question, re.I):
            return selected
    return "research"


@dataclass(frozen=True)
class WebResult:
    title: str
    url: str
    body: str
    date: str


def check_query(value: str) -> str:
    value = " ".join(value.split())
    if not value or len(value) > 320:
        raise ApiError(422, "SEARCH_QUERY", "请单独填写不超过 320 字的公开检索词。")
    if re.search(r"sk-[\w-]{12,}|bearer\s+\S+|(?:password|api[_ -]?key|token|密钥|密码)\s*[:=：]\s*\S+", value, re.I):
        raise ApiError(422, "PRIVATE_QUERY", "检索词可能含有凭据，请改用公开关键词。")
    return value


def _clean(rows: list[dict]) -> list[WebResult]:
    result, seen = [], set()
    for row in rows[:12]:
        if not isinstance(row, dict):
            continue
        url = str(row.get("url") or "").strip().split("#")[0]
        try:
            u = urlsplit(url)
            if (u.scheme != "https" or not u.hostname or "." not in u.hostname or u.username is not None
                    or u.port not in (443, None) or re.search(r"[\s\\\x00-\x1f]", url)
                    or u.hostname.endswith((".internal", ".local", ".localhost")) or len(url) > 2048 or url in seen):
                continue
            if re.fullmatch(r"[\d.]+", u.hostname) and not ipaddress.ip_address(u.hostname).is_global:
                continue
        except ValueError:
            continue
        body = " ".join(str(row.get("snippet") or row.get("summary") or "").split())[:1000]
        if len(body) < 15:
            continue
        title = " ".join(str(row.get("title") or u.hostname).split())[:200]
        date = str(row.get("date") or "")[:10]
        result.append(WebResult(title, url, body, date if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date) else ""))
        seen.add(url)
        if len(result) >= 5:
            break
    return result


def parse_exa(text: str) -> list[dict]:
    rows = []
    for part in re.split(r"(?m)^Title: ", text[:100_000])[1:]:
        url = re.search(r"(?m)^URL:\s*(https://\S+)", part)
        date = re.search(r"(?m)^Published(?: Date)?:\s*([0-9-]+)", part)
        content = re.search(r"(?ms)^(?:Highlights|Text|Summary|Snippet):\s*(.+)", part)
        if url and content:
            rows.append({"title": part.splitlines()[0], "url": url[1], "date": date[1] if date else "",
                         "snippet": content[1].strip()})
    return rows


async def _exa_search(query: str, skill: str) -> list[dict]:
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    async with asyncio.timeout(22), streamable_http_client(EXA_URL) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            tools = await session.list_tools()
            tool = next(tool for tool in tools.tools if tool.name == "web_search_exa")
            args = {"query": query, "numResults": 5}
            if "objective" in tool.input_schema.get("properties", {}):
                args["objective"] = OBJECTIVES[skill]
            result = await session.call_tool("web_search_exa", args)
            if result.is_error:
                return []
            rows = []
            for block in result.content:
                if block.type == "text":
                    rows.extend(parse_exa(block.text))
            return rows


def search_web(query: str, engine: SearchEngine, skill: str, key: str) -> list[WebResult]:
    """Only the explicit search term is sent. No documents, conversation history or model output."""
    query = check_query(query)
    if engine == "deepseek":
        response = httpx.post(DEEPSEEK_SEARCH, headers={"Authorization": f"Bearer {key}"},
                              json={"query": query, "count": 5, "need_content": False},
                              follow_redirects=False, timeout=18)
        response.raise_for_status()
        rows = response.json()["results"]
    else:
        rows = asyncio.run(_exa_search(query, skill))
    return _clean(rows)
