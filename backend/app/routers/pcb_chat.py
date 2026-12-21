"""Prepare PCB edits without storing a board or granting the model access to the editor."""
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.deps import AuthContext, get_db, get_settings_dep, require_csrf
from app.services.pcb_model import DrawingPlan, SYSTEM_PROMPT, SheetData
from app.services.sag_answer import json_completion, failure_reason

router = APIRouter(prefix="/api/v1", tags=["pcb"])
Cloud = Literal["deepseek", "openai"]
Text = Annotated[str, Field(max_length=600)]
Question = Annotated[str, Field(min_length=1, max_length=1600, pattern=r"\S")]


class PcbProvider(BaseModel):
    id: Cloud
    model: str
    configured: bool


class PcbProviders(BaseModel):
    providers: list[PcbProvider]


def _config(settings: Settings, provider: Cloud) -> tuple[str, str]:
    if provider == "deepseek":
        return settings.deepseek_model, settings.deepseek_api_key
    return settings.openai_model, settings.openai_api_key


@router.get("/public/pcb/providers")
def providers(settings: Settings = Depends(get_settings_dep)) -> PcbProviders:
    available = []
    for provider in ("deepseek", "openai"):
        model, key = _config(settings, provider)
        available.append(PcbProvider(id=provider, model=model, configured=bool(model and key)))
    return PcbProviders(providers=available)


class _Context(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class PcbPoint(_Context):
    x: float
    y: float


class PcbPad(PcbPoint):
    num: Text
    name: Text


class PcbPart(PcbPoint):
    ref: Text
    value: Text
    rotation: float
    pads: list[PcbPad] = Field(min_length=1, max_length=256)


class PcbTrack(_Context):
    id: Text
    net: Text
    layer: Literal["top", "bottom"]
    width: float
    points: list[PcbPoint] = Field(min_length=2, max_length=512)


class PcbBoard(_Context):
    width: float = Field(ge=5, le=500)
    height: float = Field(ge=5, le=500)
    parts: list[PcbPart] = Field(max_length=300)
    tracks: list[PcbTrack] = Field(max_length=2000)


class PcbProject(_Context):
    name: Text
    board: PcbBoard
    source: Text
    sheet: SheetData


class PcbSelection(_Context):
    part: Text | None = None
    track: Text | None = None


class PcbEndpoints(_Context):
    track: Text
    start: list[Text]
    end: list[Text]


class PcbSpec(_Context):
    label: Text
    value: Text


class PcbMark(PcbPoint):
    name: Text
    icon: Text


class PcbTemplate(_Context):
    id: Text
    name: Text
    specs: list[PcbSpec] | None = None
    parts: list[PcbMark] | None = None
    layout: PcbBoard | None = None


class PcbSample(_Context):
    part: Text
    name: Text
    pins: list[list[Text]]


class PcbTurn(_Context):
    question: Question
    summary: str = Field(max_length=1000)
    changes: list[Text] = Field(max_length=40)


class PcbRequest(_Context):
    provider: Cloud
    revision: int = Field(ge=0, le=2**53-1)
    question: Question
    project: PcbProject
    hardware: Text
    templates: list[PcbTemplate]
    selected: PcbSelection
    connections: list[PcbEndpoints] | None = Field(None, max_length=2000)
    samples: list[PcbSample]
    history: list[PcbTurn] = Field(default_factory=list, max_length=4)
    feedback: str | None = Field(None, max_length=4000)


class PcbResponse(DrawingPlan):
    provider: Cloud
    revision: int
    model: str


@router.post("/admin/pcb/plan", response_model_exclude_none=True)
def plan(payload: PcbRequest, db: Session = Depends(get_db), _auth: AuthContext = Depends(require_csrf),
         settings: Settings = Depends(get_settings_dep)) -> PcbResponse:
    model, key = _config(settings, payload.provider)
    if not model or not key:
        raise ApiError(503, "PCB_NOT_CONFIGURED", "后台未配置所选模型，请切换模型或联系管理员。")
    content = payload.model_dump_json(exclude={"provider", "revision"}, exclude_none=True)
    if len(content.encode("utf-8")) > 96 * 1024:
        raise ApiError(413, "PCB_CONTEXT_LIMIT", "画板和对话超过 96 KiB，请清空对话或拆分工程。")
    db.rollback()  # Release the connection used by session validation before waiting on the provider.
    messages = [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": content}]
    try:
        response = json_completion(payload.provider, model, key, messages)
        choice = response.json()["choices"][0]
        if choice.get("finish_reason") not in (None, "stop") or choice["message"].get("refusal"):
            raise ValueError("Incomplete plan")
        result = DrawingPlan.model_validate_json(choice["message"]["content"])
    except httpx.HTTPError as exc:
        raise ApiError(502, "PCB_MODEL_FAILED", failure_reason(exc) + "。画板未修改。") from None
    except (ValueError, TypeError, IndexError, KeyError, AttributeError):
        raise ApiError(502, "PCB_INVALID_PLAN", "模型未返回完整有效的操作，请拆分需求后重试。画板未修改。") from None
    return PcbResponse(provider=payload.provider, model=model, revision=payload.revision,
                       summary=result.summary, actions=result.actions)
