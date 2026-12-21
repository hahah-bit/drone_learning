import { test } from "node:test";
import assert from "node:assert/strict";
import { readProject, practice, fromHardware, readSheet, movePart, absolute } from "../apps/web/src/lib/pcb.ts";

test("工程往返保留手册和附件，拒绝恶意结构与越界", () => {
  const doc = practice();
  doc.pdf = { name: "手册.pdf", data: "data:application/pdf;base64,JVBERi0xLjQK" };
  assert.deepEqual(readProject(JSON.parse(JSON.stringify(doc))), doc);
  assert.throws(() => readProject({ ...doc, pdf: { ...doc.pdf, data: "data:text/html,abc" } }));
  assert.throws(() => readSheet({ ...doc.sheet, pins: [["1", "GND"]] }));
  for (const mutate of [
    b => b.parts.push({ ...b.parts[0], ref: "j1" }),
    b => b.tracks[0].layer = "other", b => b.width = NaN,
    b => b.parts[1].x = 2, b => b.tracks[0].points[0].x = 65,
  ]) {
    const item = practice();
    mutate(item.board);
    assert.throws(() => readProject(item));
  }
});
test("移动和旋转同步两端走线，保留拐点与原工程", () => {
  const { board } = practice();
  const next = movePart(board, "R1", { x: 25, rotation: 90 });
  assert.deepEqual(next.tracks[0].points.at(-1), { x: 25, y: 6 });
  assert.deepEqual(next.tracks[1].points[0], { x: 25, y: 12 });
  assert.deepEqual(next.tracks[1].points[1], board.tracks[1].points[1]);
  assert.equal(board.parts[1].rotation, 0);
  assert.deepEqual(absolute(next.parts[1], next.parts[1].pads[0]), next.tracks[0].points.at(-1));
});
test("图鉴的边角标记转换到板内，只保留公开规格", () => {
  const item = fromHardware({ id: "1", name: "学习板", parts: [
    { x: 0, y: 100, name: "控制器", icon: "chip" }, { x: 100, y: 0, name: "接口", icon: "usb" },
  ], specs: [{ label: "型号", value: "演示" }] });
  assert.deepEqual(item.board.parts.map(p => p.ref), ["U1", "J1"]);
  assert.deepEqual(item.sheet.params, [["型号", "演示", "图鉴"]]);
  assert.deepEqual(item.sheet.pins, []);
});
test("六个重合的图鉴标注分开布局", () => {
  const parts = Array.from({length:6},()=>({x:48,y:49,icon:"chip",name:"模块"}));
  const {board} = fromHardware({id:"h",name:"图鉴",parts,specs:[]});
  for (const p of board.parts) for (const q of board.parts) {
    if (p!==q) assert.ok(Math.abs(p.x-q.x)>=11 || Math.abs(p.y-q.y)>=13);
  }
});
