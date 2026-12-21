import test from "node:test";
import assert from "node:assert/strict";
import { importEasyEda } from "../apps/web/src/lib/pcbImport.ts";
import { absolute, movePart, readBoard } from "../apps/web/src/lib/pcb.ts";

// 依据标准版字段顺序构造最小样例，保留真实文件常见的空字段和绝对坐标。
const board = (...shape) => ({ head: { docType: "3", editorVersion: "6.5.46" }, shape });
const outline = "TRACK~1~10~~4000 3100 4100 3100 4100 3150 4000 3150 4000 3100~gge1~0";
const track = "TRACK~1~1~3V3~4010 3110 4030 3110 4050 3130~gge2~0";
const pad = "PAD~RECT~4010~3110~6~5~1~3V3~1~0~~90~gge10~0~~Y~0";
const part = [
  "LIB~4010~3115~package`R0603`~90~~gge3~1",
  "TEXT~N~4009~3111~0.6~90~~3~~4.5~1k~M 4009 3111~none~gge4",
  "TEXT~P~4005~3111~0.6~90~~3~~4.5~R1~M 4005 3111~~gge5",
  "TRACK~1~3~~4009 3110 4009 3120~gge6",
  pad,
  "PAD~RECT~4010~3120~6~5~1~GND~2~0~~90~gge11~0~~Y~0",
].join("#@$");

test("按 10 mil 换算非零板框起点、双层走线、网络和已旋转的封装焊盘", () => {
  const raw = board(part, track, "TRACK~2~2~GND~4010 3120 4030 3130~gge7", "VIA~4030~3130~3~GND~1~gge8", outline);
  const { board: parsed, warnings } = importEasyEda(raw);
  assert.deepEqual(readBoard(parsed), parsed);
  assert.equal(parsed.width, 25.4);
  assert.equal(parsed.height, 12.7);
  assert.deepEqual(parsed.tracks.map(t => [t.layer, t.net, t.width]), [["top", "3V3", 0.254], ["bottom", "GND", 0.508]]);
  assert.deepEqual(parsed.tracks[0].points, [{ x: 2.54, y: 2.54 }, { x: 7.62, y: 2.54 }, { x: 12.7, y: 7.62 }]);
  assert.equal(parsed.parts.length, 1);
  const r = parsed.parts[0];
  assert.deepEqual([r.ref, r.value, r.rotation], ["R1", "1k", 270]);
  assert.deepEqual(r.pads[0], { num: "1", name: "3V3", x: 1.27, y: 0 });
  assert.deepEqual(absolute(r, r.pads[1]), parsed.tracks[1].points[0]);
  assert.match(warnings.join(" "), /略过 1 个/);
  const moved = movePart(parsed, "R1", { x: 10, rotation: 0 });
  assert.deepEqual(moved.tracks[0].points[0], { x: 11.27, y: 3.81 });
  assert.deepEqual(moved.tracks[1].points[0], { x: 8.73, y: 3.81 });
});

test("旧版头、独立焊盘与缺失板框按包围盒或几何尺寸回退", () => {
  const raw = { head: "3~1.7.5~", shape: [pad], BBox: { x: 3990, y: 3100, width: 100, height: 40 } };
  const { board: fromBBox, warnings } = importEasyEda(raw);
  assert.equal(fromBBox.parts[0].x, 5.08);
  assert.equal(fromBBox.height, 10.16);
  assert.match(warnings.join(" "), /包围盒/);
  const { board: inferred } = importEasyEda(board(pad));
  assert.equal(inferred.width, 5.08);
  assert.deepEqual(absolute(inferred.parts[0], inferred.parts[0].pads[0]), { x: 2.54, y: 2.54 });
  assert.equal(importEasyEda(board("CIRCLE~4010~3110~30~1~10~gge0", pad)).board.width, 15.24);
});

test("重复位号、同一元件多个同号焊盘保留位置并分配唯一编号", () => {
  const second = part.replace("R1~M", "r1~M").replace("GND~2", "GND~1");
  const { board: parsed, warnings } = importEasyEda(board("RECT~4000~3100~100~50~10~gge8", part, second));
  assert.deepEqual(readBoard(parsed), parsed);
  assert.equal(parsed.parts.length, 2);
  assert.equal(parsed.parts[1].pads.length, 2);
  assert.match(warnings.join(" "), /重复的焊盘号/);
  assert.match(warnings.join(" "), /重复的位号/);
});

test("类型、范围、坐标和容量异常直接拒绝", () => {
  for (const bad of [
    null, {}, { ...board(pad), head: { docType: 1 } }, board(123), board({}),
    board(outline), board("VIA~4030~3130~3~GND~1~gge8"), board("TRACK~1~1~~0 0 20"),
    board(track.replace("3110", "Infinity")), board(track.replace("3110", "0xFF")),
    board(track.replace("~1~1", "~60~1")), board("TRACK~1~1~~10 10 10 10"),
    board(pad.replace("~4010~", "~~")), board(pad.replace("~4010~", "~3999~"), outline),
    board("RECT~4000~3100~3000~50~10~gge8", track), board("RECT~4010~3110~1~2~10~gge8", pad),
    board(...Array(301).fill(pad)), board(...Array(2001).fill(track)),
    board("LIB~4010~3110~package`a`~0" + ("#@$" + pad).repeat(257)),
    board("TRACK~1~2~~" + "10 10 ".repeat(513)),
  ]) assert.throws(() => importEasyEda(bad), Error);
});
