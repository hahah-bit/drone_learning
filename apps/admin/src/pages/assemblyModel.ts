import * as T from "three";
import { componentShapes, type HardwareComponent, type HardwareData } from "@drone/ui";

export interface AssemblyLine {
  item: HardwareData & { id: string };
  quantity: number;
  x: number;
  y: number;
  z: number;
  rotation: number;
}

export interface Module {
  line: AssemblyLine;
  index: number;
  w: number;
  h: number;
  d: number;
  base: T.Matrix4;
  shift: T.Vector3;
}
const num = (n: number | null | undefined, fallback: number) => n && n > 0 && isFinite(n) ? n : fallback;
const deg = T.MathUtils.degToRad;
const ratio = (n: number) => Number.isFinite(n) ? n / 100 - .5 : 0;

// X right, Y up, +Z towards the nose. Editing a line offsets its entire group in mm.
// These are display extents for missing dimensions, never compatibility or BOM values.
export function layout(lines: AssemblyLine[]) {
  const slots: Module[] = [];
  for (const line of lines) {
    const p = line.item.design;
    if (!p || p.kind === "other") continue;
    // Only the hardware editor passes a single, standalone package for preview.
    if (p.kind === "component" && (lines.length !== 1 || line.quantity !== 1)) continue;
    const builtin = ["pico", "esp32", "uno"].includes(line.item.visual);
    const [w, h, d] = p.kind === "motor" ? [28, 20, 28] : p.kind === "camera" ? [20, 20, 22]
      : p.kind === "component" ? [4, 1, 4]
      : builtin && !p.components.length ? [52, 10, line.item.visual === "uno" ? 39 : 23] : [36, 1.6, 36];
    for (let i = 0; i < line.quantity; ++i) {
      slots.push({ line, index: i, w: num(p.width_mm, w), d: num(p.length_mm, d), h: num(p.height_mm, h),
        base: new T.Matrix4().makeRotationY(-deg(line.rotation || 0)), shift: new T.Vector3() });
    }
  }
  const by = (kind: string) => slots.filter(s => s.line.item.design!.kind === kind);
  const boards = by("board"), motors = by("motor"), cameras = by("camera");
  const span = (m: Module) => Math.hypot(m.w, m.d);
  const boardSize = Math.max(0, ...boards.map(span));
  const width = Math.max(0, ...motors.map(m => Math.max(m.w, m.d)));
  const lens = Math.max(0, ...cameras.map(span));
  function place(m: Module, x: number, y: number, z: number) {
    const l = m.line;
    m.base.setPosition(x + (l.x || 0), y + (l.y || 0), z + (l.z || 0));
    m.shift.set(x * .28, y * .6, z * .28);
  }
  let height = 0;
  boards.forEach((m, i) => {
    const componentHeight = Math.max(0, ...m.line.item.design!.components.map(c => num(c.height_mm, 1)));
    place(m, 0, height + (i ? m.h / 2 : 0), 0);
    height += m.h + componentHeight + 4;
    m.shift.y += i * boardSize * .2;
  });
  const radius = motors.length === 1 && slots.length === 1 ? 0 :
    Math.max((boardSize + width) * .7, (width + 5) / (2 * Math.sin(Math.PI / Math.max(2, motors.length))));
  motors.forEach((m, i) => {
    const angle = 2 * Math.PI * (i + .5) / motors.length;
    place(m, radius * Math.sin(angle), 0, radius * Math.cos(angle));
  });
  const front = cameras.length === 1 && motors.length <= 4 && motors.length !== 3
    ? Math.max(boardSize / 2, radius / 2) : Math.max(boardSize / 2, radius + width / 2);
  cameras.forEach((m, i) => {
    place(m, (i - (cameras.length - 1) / 2) * (lens + 4), 0, front ? front + lens / 2 + 4 : 0);
    m.shift.y -= boards.length ? m.h * .7 : 0;
  });
  return slots;
}

export type Solid = {
  shape: "box" | "round" | "cylinder";
  transform: T.Matrix4;
  color: T.Color;
};
export interface Body {
  module: Module;
  component?: HardwareComponent;
  start: T.Matrix4;
  delta: T.Vector3;
  size: T.Vector3;
  shapes: Solid[];
}

// Dimensions inside a package are fractional. The package itself has the exact
// footprint, height and orientation provided in the hardware book.
function palette(body: Body) {
  function solid(shape: Solid["shape"], color: number, x: number, y: number, z: number,
    w: number, h: number, d: number, turn = 0, pitch = 0) {
    const transform = new T.Matrix4().makeRotationFromEuler(new T.Euler(pitch, turn, 0));
    transform.scale(new T.Vector3(w, h, d)).setPosition(x, y, z);
    body.shapes.push({ shape, transform, color: new T.Color(color) });
  }
  return {
    box: solid.bind(null, "box"),
    round: solid.bind(null, "round"),
    disc: solid.bind(null, "cylinder"),
  };
}

const steel = 0xb5c4ca, gold = 0xf1b550, copper = 0xb8602b, black = 0x172029, dark = 0x343d48;
const sides = [-1, 1];

function motor(b: Body) {
  const { disc, box, round } = palette(b);
  disc(black, 0, -.44, 0, .89, .12, .89);
  disc(steel, 0, -.36, 0, .86, .04, .86);
  disc(copper, 0, -.28, 0, .9, .12, .9);
  disc(dark, 0, 0, 0, 1, .46, 1);
  disc(black, 0, .22, 0, .96, .06, .96);
  disc(0x445563, 0, .26, 0, .47, .12, .47);
  disc(steel, 0, .34, 0, .26, .07, .26);
  disc(black, 0, .38, 0, .19, .04, .19);
  disc(steel, 0, .43, 0, .13, .14, .13);
  for (let i = 0; i < 12; ++i) {
    const a = i * Math.PI / 6, x = Math.sin(a), z = Math.cos(a);
    round(copper, .33*x, .252, .33*z, .11, .075, .21, a);
    box(0xe09456, .33*x, .29, .33*z, .025, .008, .17, a);
    round(black, .48*x, 0, .48*z, .12, .36, .052, a);
    if (i % 2 === 0) round(dark, .341*x, .314, .341*z, .097, .055, .3, a + .26);
  }
}

function camera(b: Body) {
  const { round, box, disc } = palette(b);
  round(dark, 0, 0, -.24, 1, 1, .52);
  round(black, 0, 0, -.06, .96, .96, .22);
  for (const x of sides) for (const y of sides) {
    disc(steel, x*.395, y*.395, .05, .063, .021, .063, 0, Math.PI / 2);
    box(black, x*.395, y*.395, .062, .04, .009, .01);
  }
  for (const [z, diameter, depth, color] of [
    [.1, .8, .18, 0x4b5866], [.235, .72, .14, black], [.29, .75, .036, gold],
    [.38, .72, .15, dark], [.447, .6, .042, black], [.468, .51, .02, 0x436d86],
    [.478, .415, .025, 0x172f46], [.49, .27, .02, 0x11181f],
  ]) disc(color, 0, 0, z, diameter, depth, diameter, 0, Math.PI / 2);
  disc(0x94ebfc, -.097, .091, .5, .08, .005, .08, 0, Math.PI / 2);
}

function circuit(b: Body) {
  const { round, box, disc } = palette(b);
  const { line, w, d } = b.module;
  const spacing = line.item.design!.mount_mm;
  const edge = Math.min(w, d);
  round(0x123432, 0, -.03, 0, 1, .94, 1);
  round(0x20645a, 0, .41, 0, .997, .18, .997);
  for (const s of sides) {
    box(0x62a18c, .47*s, .5, 0, .005, .013, .62);
    box(0x62a18c, 0, .5, .47*s, .62, .013, .005);
  }
  if (spacing && spacing < edge) {
    const diameter = Math.min(4.6, edge - spacing, spacing * .6);
    for (const x of sides) for (const z of sides) {
      const u = x*spacing/(2*w), v = z*spacing/(2*d);
      disc(gold, u, .508, v, diameter/w, .018, diameter/d);
      disc(black, u, .52, v, diameter*.63/w, .012, diameter*.63/d);
    }
  }
  for (const c of line.item.design!.components) {
    const x = ratio(c.x), z = ratio(c.y);
    const a = deg(c.rotation || 0);
    const cw = num(c.width_mm, 1), cd = num(c.length_mm, 1);
    // Only mark the footprints of actual entries. No invented electrical routing.
    const dx = Math.cos(a) * cw * .38, dz = Math.sin(a) * cw * .38;
    for (const s of sides) {
      // Rotate in millimetres before converting to the board's normalized space.
      const transform = new T.Matrix4().makeRotationY(-a)
        .scale(new T.Vector3(cw*.23, .018, cd*.75)).setPosition(x*w+s*dx, .509, z*d+s*dz)
        .premultiply(new T.Matrix4().makeScale(1/w, 1, 1/d));
      b.shapes.push({ shape: "box", transform, color: new T.Color(gold) });
    }
  }
}

function packageArt(b: Body, shape: HardwareComponent["shape"]) {
  const { round, box, disc } = palette(b);
  switch (shape) {
    case "chip": case "sensor": {
      round(black, 0, 0, 0, .83, 1, .83);
      round(shape === "chip" ? dark : steel, 0, .45, 0, .72, .12, .72);
      disc(0xe2e4ce, -.235, .52, -.235, .061, .018, .061);
      const n = Math.min(10, Math.max(3, Math.round(b.size.x)));
      for (let i = 0; i < n; ++i) for (const s of sides) {
        const t = .72 * ((i + .5) / n - .5);
        box(steel, t, -.28, .45*s, .4/n, .44, .1);
        box(steel, .45*s, -.28, t, .1, .44, .4/n);
      }
      break;
    }
    case "connector":
      round(0xf4efda, 0, 0, 0, 1, 1, 1);
      box(0x625f5b, 0, .5, 0, .84, .018, .61);
      for (let i = -2; i <= 2; ++i) box(gold, .16*i, .514, 0, .064, .03, .39);
      break;
    case "passive":
      box(dark, 0, 0, 0, 1, .84, 1);
      for (const s of sides) box(steel, .39*s, 0, 0, .22, 1, 1);
      break;
    case "led":
      round(0xf6f6ed, 0, -.15, 0, 1, .7, 1);
      round(0xb2f652, 0, .35, 0, .67, .3, .7);
      break;
    case "capacitor":
      round(black, 0, -.39, 0, 1, .22, 1);
      disc(dark, 0, .05, 0, .95, .72, .95);
      disc(steel, 0, .43, 0, .92, .14, .92);
      box(dark, 0, .504, 0, .64, .01, .045);
      break;
  }
}

export function bodies(module: Module) {
  const { line, w, h, d, base, shift } = module;
  const design = line.item.design!;
  const body: Body = { module, start: base, delta: shift, size: new T.Vector3(w, h, d), shapes: [] };
  if (design.kind === "motor") motor(body);
  else if (design.kind === "camera") camera(body);
  else if (design.kind === "component") {
    const shapes = Object.keys(componentShapes) as HardwareComponent["shape"][];
    packageArt(body, shapes.find(shape => componentShapes[shape] === design.role) ?? "chip");
  }
  else circuit(body);
  const list = [body];
  const lift = Math.min(w, d) * .265;
  for (const c of design.components) {
    const size = new T.Vector3(num(c.width_mm, 1), num(c.height_mm, 1), num(c.length_mm, 1));
    const local = new T.Matrix4().makeRotationY(-deg(c.rotation || 0))
      .setPosition(ratio(c.x)*w, (h + size.y)/2, ratio(c.y)*d);
    const child = { module, component: c, start: base.clone().multiply(local), size,
      delta: shift.clone().add(new T.Vector3(0, lift, 0)), shapes: [] };
    packageArt(child, c.shape);
    list.push(child);
  }
  return list;
}
