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
test("按实际位置在 J1 和 R1 之间放电阻，拆开唯一的直连，不留下旁路", () => {
  const original = run("移动 R1 到 26,8");
  const result = plan(original,{text:"在j1和r1之间放一个电阻"},ctx);
  const {parts,tracks} = result.doc.board;
  const r = parts.at(-1);
  assert.deepEqual([r.ref,r.x,r.y,r.value],["R2",16.5,12,"1 kΩ"]);
  assert.equal(tracks.length,4);
  assert.deepEqual(tracks[0].points.at(-1),{x:13.5,y:12});
  assert.deepEqual(tracks[1].points[0],{x:19.5,y:12});
  assert.notEqual(tracks[0].net,tracks[1].net);
  assert.deepEqual(tracks.slice(2),original.board.tracks.slice(1));
  assert.deepEqual(original,run("移动 R1 到 26,8"));
  const loosePreview = plan(original,{actions:[result.alternative]},ctx);
  const loose = loosePreview.doc;
  assert.deepEqual(plan(original,{actions:[loosePreview.alternative]},ctx).doc,result.doc);
  assert.deepEqual(loose.board.tracks,original.board.tracks);
  assert.deepEqual(loose,plan(original,{text:"在 J1 和 R1 之间只放一个电阻，不连线"},ctx).doc);
});
test("相对定位支持多种语序、改值、上下左右和多步依赖", () => {
  assert.equal(run("把一个470欧电阻放在 r1 与 J1 中间").board.parts.at(-1).value,"470欧");
  assert.equal(run("在 j1 和 r1 之间，串联一个 2kΩ 的电阻 R8").board.parts.at(-1).ref,"R8");
  const doc = run("在 R1 下方 8mm 加个电容，C1 右边放一个焊盘");
  assert.deepEqual(doc.board.parts.slice(-2).map(p=>[p.ref,p.x,p.y]),[["C1",24,17],["TP1",34,17]]);
  assert.throws(()=>run("在 J1 和 R7 之间放一个电阻"),/找不到元件/);
  assert.throws(()=>run("在 J1 和 j1 之间放一个电阻"),/两个不同/);
  assert.throws(()=>run("在 J1 左侧 3mm 放一个电阻"),/没有足够/);
});
test("无直连、多条直连、分支线不自动改线，显式串联时说明原因", () => {
  for (const d of [run("删除走线 T1"),run("连接 J1.2 和 R1.2"),practice()]) {
    if (d.board.tracks.length===3) d.board.tracks.push({id:"branch",net:"VCC",layer:"top",width:.4,
      points:[{x:11,y:14.5},{x:11,y:18}]});
    const loose = plan(d,{text:"在 J1 和 R1 之间放电阻"},ctx);
    assert.deepEqual(loose.doc.board.tracks,d.board.tracks);
    assert.match(loose.changes[0],/仅放置/);
    assert.throws(()=>plan(d,{text:"在 J1 和 R1 之间串联电阻"},ctx),/焊盘/);
  }
});
test("竖向底层走线可逆向串入电阻，保留线宽和图层", () => {
  const result = run("新建 40×40，放置焊盘 TP1 在 20,5，放置焊盘 TP2 在 20,35，底层连接 TP2.1 和 TP1.1，在 TP1 和 TP2 之间放一个电阻");
  assert.equal(result.board.parts.at(-1).rotation,90);
  assert.deepEqual(result.board.tracks.map(t=>[t.layer,t.width,t.points.map(p=>p.y)]),
    [["bottom",.4,[35,23]],["bottom",.4,[17,5]]]);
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
