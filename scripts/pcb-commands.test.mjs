import test from "node:test";
import assert from "node:assert/strict";
import { plan } from "../apps/web/src/lib/pcbCommands.ts";
import { practice } from "../apps/web/src/lib/pcb.ts";
import { pcbSamples } from "../apps/web/src/lib/pcbSamples.ts";

const ctx = { templates: [{ id:"a", name:"ESP32-S3", parts:[], specs:[] }], samples:[], hardware:"a", selected:"R1" };
const run = text => plan(practice(), {text}, ctx).doc;

test("多步中文指令按顺序新建、放件、连线、改值", () => {
  const doc = run("新建 50×30 的 PCB 板，放置电阻 R1 在 12，18，放置 LED D1 在 30，18，底层连接 R1.2 和 D1.A；R1 改为 470 Ω");
  assert.equal(doc.board.parts[0].value, "470 Ω");
  assert.equal(doc.board.tracks[0].layer, "bottom");
  assert.deepEqual(doc.board.tracks[0].points, [{ x:15, y:18 }, { x:27, y:18 }]);
});
test("按商城编号放置芯片，按管脚名连线并引用型号手册", () => {
  const text = "画一块 60x35 的 PCB，放置 C51118 在 20,16，在 35,16 放一个 1µF 的电容，连接 U1.VOUT 和 C1.1，套用 AP2112K 的数据手册";
  const {doc} = plan(practice(), {text}, {...ctx,samples:pcbSamples});
  assert.equal(doc.board.parts[0].value, "AP2112K-3.3TRG1");
  assert.equal(doc.board.parts[1].value, "1µF");
  assert.deepEqual(doc.board.tracks[0].points[0], {x:23,y:13.46});
  assert.deepEqual(doc.sheet, pcbSamples[0].sheet);
  assert.equal(run("按 ESP32 硬件模板画图").name,"ESP32-S3");
});
test("当前选择、模糊模板、布线联动", () => {
  assert.equal(run("旋转选中元件").board.parts[1].rotation, 90);
  assert.equal(run("将 R1 移到 23,12；旋转 R1 180度").board.tracks[0].points.at(-1).x, 26);
  assert.equal(run("根据当前硬件画图").name, "ESP32-S3");
  assert.equal(run("使用 ESP32 模板").name, "ESP32-S3");
  assert.equal(run("画一个LED指示灯练习板").board.parts.length, 3);
  assert.equal(run("在 21,20 放一个电容").board.parts.at(-1).ref, "C1");
});
test("结构化操作与中文共享校验，失败或预览不改变原项目", () => {
  const doc = practice();
  for (const input of [
    {text:"删除 R1；放电阻在 200,200"}, {text:"连线到错误焊盘"},
    {text:"连接 R1.3 和 D1.2"}, {actions:[{op:"eval"}]},
    {actions:[{op:"place",kind:"header",pins:[]}]}, {actions:[{op:"row",section:"__proto__",cells:[]}]},
    {actions:[{op:"remove",ref:"R1"},{op:"connect",from:"R1.2",to:"D1.A"}]},
    {actions:[{op:"trace",points:[{x:1,y:2},{x:3,y:4}],layer:"internal"}]},
  ]) assert.throws(() => plan(doc,input,ctx));
  const { doc:next } = plan(doc, { actions:[
    {op:"place",kind:"chip",pins:["VIN","GND","EN","NC","VOUT"],x:20,y:16},
    {op:"row",section:"params",cells:["版本","1",""]},
  ] }, ctx);
  assert.equal(next.board.parts.at(-1).pads[3].y,2.54);
  assert.equal(next.sheet.params.length,doc.sheet.params.length+1);
  assert.deepEqual(doc,practice());
});
