import json

import pytest
from pydantic import ValidationError

from app.services.pcb_model import DrawingPlan


def test_actions_round_trip_as_the_editor_expects() -> None:
    result = {
        "summary": "添加电阻和测试点并同步手册",
        "actions": [
            {"op": "template", "id": "led"},
            {"op": "resize", "width": 60, "height": 40},
            {"op": "rename", "name": "测试板"},
            {"op": "place", "kind": "resistor", "ref": "R2", "between": ["J1", "R1"], "wiring": "auto"},
            {"op": "place", "kind": "pad", "ref": "TP1", "anchor": "R1", "side": "below", "distance": 10},
            {"op": "place", "kind": "header", "ref": "J2", "pins": ["SIG", "GND"], "x": 52, "y": 20},
            {"op": "move", "ref": "J2", "x": 50, "y": 20},
            {"op": "rotate", "ref": "J2", "degrees": -90},
            {"op": "value", "ref": "R2", "value": "330 Ω"},
            {"op": "connect", "from": "J2.1", "to": "TP1.1", "layer": "bottom", "width": 0.5, "net": "SIG"},
            {"op": "trace", "points": [{"x": 34, "y": 32}, {"x": 46, "y": 32}]},
            {"op": "unroute", "id": "T5"},
            {"op": "remove", "ref": "TP1"},
            {"op": "sample", "part": "C1234"},
            {"op": "sheet", "sheet": {"params": [], "pins": [["1", "SIG", "", ""]], "electrical": []}},
            {"op": "row", "section": "params", "cells": ["R2", "330", "Ω"]},
        ],
    }
    plan = DrawingPlan.model_validate_json(json.dumps(result))
    assert plan.model_dump(mode="json", exclude_none=True) == result


def test_clarification_and_action_limit() -> None:
    assert DrawingPlan(summary="连接到哪个引脚？", actions=[]).actions == []
    steps = [{"op": "new", "width": 50, "height": 32}] + [{"op": "place", "kind": "pad"}] * 39
    assert len(DrawingPlan.model_validate({"summary": "新建测试板", "actions": steps}).actions) == 40
    with pytest.raises(ValidationError):
        DrawingPlan.model_validate({"summary": "新建测试板", "actions": steps + steps[-1:]})


@pytest.mark.parametrize("position", [
    {"x": 18}, {"y": 3}, {"x": "2", "y": 4}, {"x": False, "y": 0},
    {"anchor": "R1"}, {"side": "left"}, {"distance": 5},
    {"anchor": "R1", "side": "top"}, {"anchor": "R1", "side": "right", "distance": 0},
    {"between": ["R1"]}, {"between": ["R1", "r1"]}, {"wiring": "auto"},
    {"between": ["R1", "J1"], "wiring": "parallel"},
    {"between": ["R1", "J1"], "x": 2, "y": 4},
    {"between": ["R1", "J1"], "anchor": "R1", "side": "above"},
    {"between": ["R1", "J1"], "wiring": "series", "pins": ["1"]},
])
def test_reject_invalid_placement(position: dict) -> None:
    with pytest.raises(ValidationError):
        DrawingPlan.model_validate({"summary": "新增", "actions": [{"op": "place", "kind": "resistor", **position}]})


@pytest.mark.parametrize("action", [
    {"op": "eval", "code": "alert(1)"},
    {"op": "new", "width": 50, "height": 32},
    {"op": "template", "id": "led"},
    {"op": "resize", "width": 501, "height": 32},
    {"op": "rotate", "ref": "D1", "degrees": float("inf")},
    {"op": "remove", "ref": "  "},
    {"op": "place", "kind": "capacitor", "between": ["R1", "J1"], "wiring": "series"},
    {"op": "place", "kind": "resistor", "script": "fetch('/')"},
    {"op": "connect", "from": "J1", "to": "R1"},
    {"op": "connect", "from": "J1.1", "to": "j1.1"},
    {"op": "connect", "from": "J1.1", "to": "R1.2", "layer": "inner"},
    {"op": "connect", "from": "J1.1", "to": "R1.2", "width": 0.01},
    {"op": "trace", "points": [{"x": 1, "y": 0}, {"x": 4, "y": 1, "z": 3}]},
    {"op": "sheet", "sheet": {"params": [], "pins": [], "electrical": [["VCC"]]}},
    {"op": "row", "section": "pins", "cells": ["1", "IN", ""]},
])
def test_invalid_step_rejects_entire_plan(action: dict) -> None:
    with pytest.raises(ValidationError):
        DrawingPlan.model_validate_json(json.dumps({
            "summary": "调整画板", "actions": [{"op": "rename", "name": "测试板"}, action],
        }))


def test_plan_rejects_unexpected_keys() -> None:
    with pytest.raises(ValidationError):
        DrawingPlan.model_validate_json('{"summary":"无操作","actions":[],"apply":true}')
