"""Read-only assembly advisor. Resolve the working list on the server for every turn."""
from __future__ import annotations

import re

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.deps import AuthContext, get_db, get_settings_dep, require_csrf
from app.routers.assemblies import AssemblyData, SwapReport, compare, resolve_modules
from app.routers.hardware import HardwareItem
from app.services.sag_answer import (
    Answer, Evidence, HistoryItem, Provider, Question, failure_reason, model_answer,
)

router = APIRouter(prefix="/api/v1/admin/assemblies", tags=["assemblies"])
GUIDANCE = (
    "当前是管理员的民用教学模型工作区。先根据本轮清单、选中项、板载位号和换件对照回答。"
    "设计备注是目标，历史是对话背景，两者都不得覆盖参数。候选件尚未装入。"
    "有冲突时不得建议直接替换，缺项要点出需要补录的参数。参数匹配不代表实物适配或整机验证通过。"
    "不要推断接线、飞行能力或实际测试结果。无法修改清单。只写简短的中文结论与依据。"
)
VERDICTS = {
    "match": "已登记的对比项匹配，仍需核对实物资料。",
    "unknown": "资料不足，暂时无法判断是否能直接替换。",
    "conflict": "存在参数冲突，不建议直接替换。",
}


class AssemblyQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    project: AssemblyData
    question: str = Field(min_length=1, max_length=2000)
    selected_id: str | None = Field(None, max_length=36)
    selected_ref: str | None = Field(None, max_length=100)
    candidate_id: str | None = Field(None, max_length=36)
    provider: Provider = "local"
    history: list[HistoryItem] = Field(default_factory=list, max_length=10)


def _specs(item: HardwareItem) -> dict[str, str]:
    design = item.design
    assert design is not None

    def unit(n: float | None, suffix: str) -> str:
        return f"{n:g} {suffix}" if n is not None else "未填"

    return {
        "用途": design.role or "未填",
        "电压下限": unit(design.voltage_min, "V"),
        "电压上限": unit(design.voltage_max, "V"),
        "电流": unit(design.current_a, "A"),
        "重量": unit(design.weight_g, "g"),
        "接口": "、".join(design.interfaces) or "未填",
        "安装孔距": unit(design.mount_mm, "mm"),
        "宽": unit(design.width_mm, "mm"),
        "长": unit(design.length_mm, "mm"),
        "高": unit(design.height_mm, "mm"),
    }


def _board_parts(item: HardwareItem, ref: str | None) -> str:
    parts = item.design.components
    if ref:
        parts = [part for part in parts if part.ref == ref]
        if not parts:
            raise ApiError(409, "PART_CHANGED", "所选位号已变化，请重新选择。")
    return "\n".join(
        f"{c.ref} {c.name} {c.value} · {c.width_mm:g} × {c.length_mm:g} × {c.height_mm:g} mm"
        f" · 中心 ({c.x:g}%, {c.y:g}%) · 旋转 {c.rotation:g}°" for c in parts
    )


def _report_text(before: HardwareItem, after: HardwareItem, report: SwapReport) -> str:
    changes = [f"{before.name} → {after.name}。{VERDICTS[report.status]}"]
    for check in report.checks:
        if check.status != "match" or check.before != check.after:
            changes.append(f"{check.label}  {check.before} → {check.after}。{check.detail}")
    return "\n".join(changes)


def _resolve(db: Session, query: AssemblyQuestion) -> dict[str, HardwareItem]:
    ids = {line.hardware_id for line in query.project.lines}
    if (query.selected_id and query.selected_id not in ids) or (
        (query.candidate_id or query.selected_ref) and not query.selected_id
    ) or (query.candidate_id and query.candidate_id in ids):
        raise ApiError(422, "INVALID_SELECTION", "请选择清单内的原件和清单外的候选件。")
    if query.candidate_id:
        ids.add(query.candidate_id)
    return resolve_modules(db, ids)


def _context(query: AssemblyQuestion, items: dict[str, HardwareItem]) -> tuple[list[Evidence], str]:
    lines = query.project.lines
    selected = items.get(query.selected_id)
    candidate = items.get(query.candidate_id)
    count = sum(line.quantity for line in lines)
    known = sum((items[line.hardware_id].design.weight_g or 0) * line.quantity for line in lines)
    unknown = [items[line.hardware_id].name for line in lines if items[line.hardware_id].design.weight_g is None]
    weight = f"清单共 {count} 件，已填重量小计 {known:g} g。"
    if unknown:
        weight += f"以下硬件缺少重量，未计入小计。{'、'.join(unknown)}。"
    summary = [weight]
    review = []
    evidence = []
    swap = ""
    for line in lines:
        hw = items[line.hardware_id]
        specs = _specs(hw)
        missing = [key for key, value in specs.items() if value == "未填"]
        if missing:
            review.append(hw.name + " 缺少" + "、".join(missing) + "。")
        summary.append(f"{hw.name} × {line.quantity} · 偏移 ({line.x:g}, {line.y:g}, {line.z:g}) mm · {line.rotation:g}°")
        if hw is selected:
            summary.append("选中 " + hw.name + (" · " + query.selected_ref if query.selected_ref else ""))
    if review:
        summary.extend(review)
    if query.project.notes:
        summary.append("设计备注（待核对）\n" + query.project.notes[:3000])
    evidence.append(Evidence("project", None, query.project.name, None, "本轮清单", "\n".join(summary)))
    if candidate and selected:
        swap = _report_text(selected, candidate, compare(selected, candidate))
        quantity = next(line.quantity for line in lines if line.hardware_id == selected.id)
        previous, replacement = selected.design.weight_g, candidate.design.weight_g
        if previous is not None and replacement is not None:
            delta = (replacement - previous) * quantity
            swap += f"\n整行替换 {quantity} 件，重量变化 {delta:+g} g。"
            if not unknown:
                swap += f"清单重量由 {known:g} g 变为 {known + delta:g} g。"
        evidence.append(Evidence("swap", None, "换件对照", None, "尚未替换", swap))
    for item in items.values():
        section = ("候选件" if item is candidate else "清单") + f" · v{item.version}"
        fields = "，".join(k + " " + v for k, v in _specs(item).items())
        body = f"{item.subtitle[:160]}\n{fields}\n板载元器件 {len(item.design.components)} 项。"
        if item is selected or item is candidate:
            parts = _board_parts(item, query.selected_ref if item is selected else None)
            body += "\n" + parts[:4800]
            body += "\n" + "，".join(f"{s.label} {s.value}" for s in item.specs)[:800]
        url = f"/admin/chapters?book={item.book_id}&hardware={item.id}&tab=design"
        evidence.append(Evidence(item.id, str(item.version), item.name, url, section, body.strip()))

    # Local mode is intentionally limited to reporting facts, with no simulated model output.
    if not lines:
        local = "清单还是空的。先从硬件书添加板卡、电机或摄像头，再选择一项检查参数。"
    elif swap:
        local = swap
    elif re.search("替换|换件|能换|代替|可以换|能用", query.question):
        local = "在清单里点「换件」选定候选型号，我就能比对原件和候选件的参数。"
    elif re.search("重量|多重|质量|小计", query.question):
        local = weight
    elif selected and (query.selected_ref or re.search("元件|元器件|位号|板载", query.question)):
        local = _board_parts(selected, query.selected_ref) or "这项硬件未登记板载元器件。"
    elif selected and re.search("参数|接口|电压|电流|尺寸|孔距|规格", query.question):
        local = f"{selected.name}\n" + "\n".join(f"{k}  {v}" for k, v in _specs(selected).items())
    else:
        local = "\n".join([weight, *(review or ["各项基础参数均已填写，尚未验证整机适配性。"]),
                           "选择候选件可做逐项对照。其他问题可切换到已配置的模型。"])
    return evidence, local


@router.post("/chat")
def assembly_chat(payload: AssemblyQuestion, db: Session = Depends(get_db),
                  _auth: AuthContext = Depends(require_csrf),
                  settings: Settings = Depends(get_settings_dep)) -> Answer:
    items = _resolve(db, payload)
    evidence, facts = _context(payload, items)
    local = Answer(answer=facts, model="清单核对", requested_provider=payload.provider)
    if payload.provider == "local" or not items:
        return local
    if payload.provider == "deepseek":
        key, model = settings.deepseek_api_key, settings.deepseek_model
    else:
        key, model = settings.openai_api_key, settings.openai_model
    if not key:
        return local.model_copy(update={"model_status": "unconfigured", "warning": "所选模型未配置，已切换到本地核对。"})
    question = Question(question=payload.question, history=payload.history, provider=payload.provider,
                        skill="compare" if payload.candidate_id else "research", mode="strict")
    db.rollback()
    steps = []
    try:
        result = model_answer(question, evidence, model, key, tick=steps.append, guidance=GUIDANCE)
        if not result.citations:
            raise ValueError("Missing support")
        if payload.candidate_id:
            # Keep the rule-based verdict independent of model phrasing.
            result.answer = facts.split("\n", 1)[0] + "\n\n" + result.answer
        result.model_calls = len(steps)
        result.requested_provider = payload.provider
        result.skill = question.skill
    except httpx.HTTPError as exc:
        result = local.model_copy(update={"model_status": "unavailable", "warning": failure_reason(exc) + "，已用本地核对。"})
    except (ValueError, TypeError, KeyError, IndexError, AttributeError):
        result = local.model_copy(update={"model_status": "invalid_response", "warning": "未得到有依据的回答，已用本地核对。"})
    current = _resolve(db, payload)
    if any(item.version != current[k].version for k, item in items.items()):
        raise ApiError(409, "HARDWARE_CHANGED", "回答期间硬件资料发生变化，请刷新后重试。")
    return result
