export type Point = { x: number; y: number };
export type Pad = Point & { num: string; name: string };
export type Part = Point & { ref: string; value: string; rotation: number; pads: Pad[] };
export type Track = { id: string; layer: "top" | "bottom"; width: number; points: Point[]; net: string };
export type Board = { width: number; height: number; parts: Part[]; tracks: Track[] };
export type Sheet = { params: string[][]; pins: string[][]; electrical: string[][] };
export type PcbSample = { name: string; vendor: string; part: string; productUrl: string;
  pdfUrl: string; pages: string; sheet: Sheet };
export type Project = { schema: 1; name: string; board: Board; sheet: Sheet; source: string;
  pdf?: { name: string; data: string } };
export type Template = { id: string; name: string; specs: { label: string; value: string }[];
  parts: (Point & { name: string; icon: string })[] };

export const columns = {
  params: ["参数", "值", "单位 / 说明"], pins: ["脚号", "名称", "类型", "功能"],
  electrical: ["特性", "测试条件", "最小", "典型", "最大", "单位"],
};
export const sectionNames = { params: "参数", pins: "引脚功能", electrical: "电气特性" };
export const sections = Object.keys(columns) as (keyof Sheet)[];
export const emptySheet = (): Sheet => ({ params: [], pins: [], electrical: [] });
export function blank(name = "我的练习板", width = 50, height = 32): Project {
  return { schema: 1, name, board: { width, height, parts: [], tracks: [] }, sheet: emptySheet(), source: "" };
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function str(value: unknown, max: number, required = false) {
  assert(typeof value === "string" && value.length <= max && (!required || value.trim()), "请检查文本长度、位号和名称。");
  return value;
}
function num(value: unknown, low: number, high: number) {
  assert(typeof value === "number" && Number.isFinite(value) && value >= low && value <= high,
    "数值或位置超出范围（" + low + " 至 " + high + "）。");
  return value;
}
export function record(value: unknown): Record<string, unknown> {
  assert(value && typeof value === "object" && !Array.isArray(value), "数据结构不正确。");
  return value as Record<string, unknown>;
}
function list(value: unknown, max: number, min = 0): unknown[] {
  assert(Array.isArray(value) && value.length >= min && value.length <= max, "项目数量需在 " + min + " 至 " + max + " 之间。");
  return value;
}
function unique(items: string[]) {
  assert(new Set(items).size === items.length, "位号、焊盘号或走线编号重复。");
}

export function readSheet(value: unknown): Sheet {
  const data = record(value), sheet = emptySheet();
  for (const key of sections) {
    const n = columns[key].length;
    sheet[key] = list(data[key], 512).map(row => list(row, n, n).map(cell => str(cell, 600)));
  }
  return sheet;
}
export const round = (n: number) => Math.round(n * 1e5) / 1e5;
export function absolute(part: Part, pad: Pad): Point {
  const t = part.rotation * Math.PI / 180;
  return { x: round(part.x + pad.x * Math.cos(t) - pad.y * Math.sin(t)),
    y: round(part.y + pad.x * Math.sin(t) + pad.y * Math.cos(t)) };
}
export const same = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 0.001;

export function readBoard(value: unknown): Board {
  const b = record(value), width = num(b.width, 5, 500), height = num(b.height, 5, 500);
  function point(input: unknown) {
    const p = record(input);
    return { x: num(p.x, 0, width), y: num(p.y, 0, height) };
  }
  let totalPads = 0, totalPoints = 0;
  const parts = list(b.parts, 300).map(raw => {
    const p = record(raw);
    const pads = list(p.pads, 256, 1).map(item => {
      const pad = record(item);
      return { num: str(pad.num, 32, true), name: str(pad.name, 100),
        x: num(pad.x, -710, 710), y: num(pad.y, -710, 710) };
    });
    totalPads += pads.length;
    assert(totalPads <= 10000, "超过 10000 个焊盘，请拆分大板。");
    unique(pads.map(pad => pad.num));
    const part = { ...point(p), ref: str(p.ref, 32, true), value: str(p.value, 160),
      rotation: num(p.rotation, 0, 360), pads };
    for (const pad of pads) {
      const { x, y } = absolute(part, pad);
      assert(x >= -0.001 && x <= width + 0.001 && y >= -0.001 && y <= height + 0.001,
        part.ref + " 的焊盘超出板框，请移动元件或放大板框。");
    }
    return part;
  });
  const tracks = list(b.tracks, 2000).map((raw): Track => {
    const t = record(raw);
    assert(t.layer === "top" || t.layer === "bottom", "请选择顶层或底层。");
    const points = list(t.points, 512, 2).map(point);
    totalPoints += points.length;
    assert(totalPoints <= 50000, "走线节点过多，请拆分大板。");
    assert(points.some(p => !same(p, points[0])), "起点与终点不能重合。");
    return { id: str(t.id, 64, true), layer: t.layer, net: str(t.net, 100), width: num(t.width, 0.05, 10), points };
  });
  unique(parts.map(part => part.ref.toUpperCase()));
  unique(tracks.map(track => track.id));
  return { width, height, parts, tracks };
}

export const pdfLimit = 12 * 1024 * 1024;
export function readProject(value: unknown): Project {
  const raw = record(value);
  assert(raw.schema === 1, "无法识别该工程版本。");
  const doc: Project = { schema: 1, name: str(raw.name, 160, true), board: readBoard(raw.board),
    sheet: readSheet(raw.sheet), source: str(raw.source, 500) };
  if (raw.pdf !== undefined) {
    const pdf = record(raw.pdf), data = str(pdf.data, pdfLimit * 4 / 3 + 28);
    assert(data.startsWith("data:application/pdf;base64,JVBERi0") && !/[^a-zA-Z0-9+/=]/.test(data.slice(28)),
      "请导入有效的 PDF 文件。");
    doc.pdf = { name: str(pdf.name, 255, true), data };
  }
  return doc;
}

export const library = [
  { kind: "resistor", title: "电阻", prefix: "R", value: "1 kΩ", pins: ["1", "2"] },
  { kind: "capacitor", title: "电容", prefix: "C", value: "100 nF", pins: ["1", "2"] },
  { kind: "led", title: "指示灯", prefix: "D", value: "LED", pins: ["A", "K"] },
  { kind: "header", title: "排针", prefix: "J", value: "2P", pins: ["1", "2"] },
  { kind: "chip", title: "芯片", prefix: "U", value: "IC", pins: ["1","2","3","4","5","6","7","8"] },
  { kind: "pad", title: "焊盘", prefix: "TP", value: "测试点", pins: ["1"] },
];
export function makePart(kind: string, ref: string, at: Point, value?: string, names?: string[]): Part {
  const model = library.find(item => item.kind === kind);
  assert(model, "没有这种元件。");
  const labels = names ?? model.pins;
  const n = Math.ceil(labels.length / 2);
  const pads = labels.map((name, i) => {
    const left = i < n;
    const single = labels.length === 1;
    const right = labels.length - n;
    const row = left ? i : right < 2 ? (n - 1) / 2 : (labels.length - 1 - i) * (n - 1) / (right - 1);
    const pos = single ? { x: 0, y: 0 } : kind === "header" ?
      { x: 0, y: (i - (labels.length - 1) / 2) * 3 } :
      { x: left ? -3 : 3, y: (row - (n - 1) / 2) * 2.54 };
    return { ...pos, num: String(i + 1), name };
  });
  return { ref, value: value ?? model.value, x: at.x, y: at.y, rotation: 0, pads };
}
export function nextId(used: string[], prefix: string) {
  const ids = new Set(used.map(key => key.toUpperCase()));
  let i = 1;
  while (ids.has(prefix + i)) i++;
  return prefix + i;
}
export function movePart(board: Board, ref: string, change: Partial<Pick<Part, "x" | "y" | "rotation">>) {
  const part = board.parts.find(p => p.ref === ref);
  assert(part, "找不到 " + ref);
  const next = { ...part, ...change };
  const pairs = part.pads.map(pad => [absolute(part, pad), absolute(next, pad)]);
  const tracks = board.tracks.map(track => ({ ...track, points: track.points.map((p, i) =>
    i === 0 || i === track.points.length - 1 ? pairs.find(([from]) => same(from, p))?.[1] ?? p : p) }));
  return { ...board, parts: board.parts.map(p => p === part ? next : p), tracks };
}
export function practice(): Project {
  const project = blank("LED 指示灯练习板");
  const j = makePart("header", "J1", { x: 7, y: 16 }, "POWER", ["VCC", "GND"]);
  const r = makePart("resistor", "R1", { x: 24, y: 9 });
  const d = { ...makePart("led", "D1", { x: 40, y: 16 }), rotation: 90 };
  project.board.parts = [j, r, d];
  project.board.tracks = [
    { id: "T1", layer: "top", width: 0.55, net: "VCC", points: [{x:7,y:14.5},{x:11,y:14.5},{x:16.5,y:9},{x:21,y:9}] },
    { id: "T2", layer: "top", width: 0.55, net: "LED_A", points: [{x:27,y:9},{x:36,y:9},{x:40,y:13}] },
    { id: "T3", layer: "bottom", width: 0.65, net: "GND", points: [{x:40,y:19},{x:35,y:24},{x:13.5,y:24},{x:7,y:17.5}] },
  ];
  project.sheet = { params: [["限流电阻", "1", "kΩ · R1"], ["指示灯", "LED", "D1"]],
    pins: [["J1.1","VCC","电源","经 R1 接指示灯阳极"],["J1.2","GND","地","接指示灯阴极"]],
    electrical: [["供电电压","练习假设，须核对器件","","3.3","","V"]] };
  project.source = "教学示例 · 数值仅供练习";
  return project;
}
export function fromHardware(item: Template): Project {
  const doc = blank(item.name, 64, 44);
  doc.source = "图鉴 · " + item.name + "（标注位置与焊盘仅作示意）";
  doc.sheet.params = item.specs.map(s => [s.label, s.value, "图鉴"]);
  for (const part of item.parts) {
    const kind = part.icon === "led" ? "led" : ["power", "usb", "pins", "button"].includes(part.icon) ? "header" :
      part.icon === "antenna" ? "pad" : "chip";
    const prefix = library.find(i => i.kind === kind)!.prefix;
    // Atlas callouts are points on an illustration. Keep each new footprint near
    // its callout while leaving room for adjacent pads and reference labels.
    const desired = { x: 6 + part.x * .52, y: 8 + part.y * .29 };
    let best = Infinity, at = desired;
    for (let y=8; y<=37; y++) for (let x=6; x<=58; x++) {
      const distance = (x-desired.x)**2 + (y-desired.y)**2;
      if (distance >= best || doc.board.parts.some(p=> Math.abs(p.x-x)<11 && Math.abs(p.y-y)<13)) continue;
      best = distance;
      at = {x,y};
    }
    doc.board.parts.push(makePart(kind, nextId(doc.board.parts.map(p => p.ref), prefix), at, part.name));
  }
  return readProject(doc);
}
