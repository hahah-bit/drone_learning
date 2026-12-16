import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

// Decorative classroom model. The marks and tracks are illustrations, not a netlist.
const width = 6, height = 4.4;
const holes = [[-2.56, -1.76], [2.56, -1.76], [2.56, 1.76], [-2.56, 1.76]];

function artwork(back = false) {
  const canvas = document.createElement("canvas");
  canvas.width = width * 240;
  canvas.height = height * 240;
  const pen = canvas.getContext("2d")!;
  pen.translate(canvas.width / 2, canvas.height / 2);
  pen.scale(240, -240);
  pen.fillStyle = "#182329";
  pen.fillRect(-3, -2.2, width, height);
  pen.lineJoin = pen.lineCap = "round";
  for (let side = 0; side < 4; side++) {
    pen.save();
    pen.rotate(Math.PI * side / 2);
    for (let i = 0; i < 26; i++) {
      const x = (i - 12.5) * .083;
      const bend = x < 0 ? -.45 : .45;
      const end = 1.55 + ((i * 7 + side) % 13) * .065;
      pen.beginPath();
      pen.moveTo(x, .48);
      pen.lineTo(x, .88 + Math.abs(x) * .25);
      pen.lineTo(x + bend, 1.33 + Math.abs(x) * .25);
      pen.lineTo(x + bend, end);
      pen.strokeStyle = i % 11 ? "#3e5659" : "#a17e49";
      pen.lineWidth = i % 4 ? .016 : .028;
      pen.stroke();
      pen.beginPath();
      pen.arc(x + bend, end, .029, 0, Math.PI * 2);
      pen.strokeStyle = i % 5 ? "#829193" : "#ebbe67";
      pen.lineWidth = .012;
      pen.stroke();
    }
    pen.restore();
  }
  pen.lineWidth = .012;
  pen.strokeStyle = "#e2eeeb";
  pen.beginPath();
  pen.roundRect(-2.88, -2.08, 5.76, 4.16, .34);
  pen.stroke();
  function label(value: string, x: number, y: number, size = .104, accent = false) {
    pen.save();
    pen.scale(1, -1);
    pen.fillStyle = accent ? "#d6fa4f" : "#eef5f9";
    pen.font = "bold " + size * 1000 + "px monospace";
    pen.scale(.001, .001);
    pen.fillText(value, x * 1000, -y * 1000);
    pen.restore();
  }
  if (back) {
    pen.scale(1, -1);
    pen.fillStyle = "#182329";
    pen.fillRect(-1.3, -.44, 2.6, .88);
    label("PCB  /  STUDY", -1.02, .04, .258, true);
    label("ILLUSTRATION ONLY", -.91, -.24, .17);
  } else {
    label("FC·01", -2.08, 1.79, .182, true);
    label("REV A", -2.02, 1.58);
    label("U1", -.96, 1.12);
    label("U2", 1.12, 1.31);
    label("J1", -2.77, .53);
    label("S1", -1.99, -.95);
    label("PWR", -1.92, -1.9);
    label("LAB  /  01", 1.08, -1.95, .16, true);
    for (let i = 0; i < 9; i++) label("0" + (i + 1), 2.16, i * .31 - 1.28);
    pen.lineWidth = .014;
    pen.strokeStyle = "#d3e1dd";
    pen.strokeRect(-1.29, -1.04, 2.1, 2.1);
    pen.strokeRect(1.02, .32, 1.06, .94);
    pen.fillStyle = "#d7ff51";
    pen.beginPath();
    pen.moveTo(-.25, 2.02);
    pen.lineTo(-.02, 1.67);
    pen.lineTo(-.25, 1.76);
    pen.lineTo(-.48, 1.67);
    pen.fill();
  }
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function boardOutline() {
  const shape = new T.Shape();
  shape.moveTo(-2.53, -2.2);
  shape.lineTo(2.53, -2.2);
  shape.quadraticCurveTo(3, -2.2, 3, -1.73);
  shape.lineTo(3, 1.73);
  shape.quadraticCurveTo(3, 2.2, 2.53, 2.2);
  shape.lineTo(-2.53, 2.2);
  shape.quadraticCurveTo(-3, 2.2, -3, 1.73);
  shape.lineTo(-3, -1.73);
  shape.quadraticCurveTo(-3, -2.2, -2.53, -2.2);
  for (const [x, y] of holes) {
    const hole = new T.Path();
    hole.absarc(x, y, .205, 0, 2 * Math.PI, true);
    shape.holes.push(hole);
  }
  return shape;
}

export function pcbStudy() {
  const base = new T.Group(), fittings = new T.Group(), chips = new T.Group();
  const board = new T.Group();
  board.add(base, fittings, chips);
  const finish = (color: number, metalness = .3, roughness = .49) =>
    new T.MeshStandardMaterial({ color, metalness, roughness });
  const solder = finish(0xc8cfda, .88, .28);
  const gold = finish(0xf6be58, .82, .3);
  const ceramic = finish(0xf7f5df, .06);
  const silicon = finish(0x22232b, .28, .68);
  const dark = finish(0x0c1016, .25, .63);
  const sand = finish(0xae7e51);
  const marker = new T.MeshBasicMaterial({ color: 0xd6fa4f });
  const outline = boardOutline();
  const slab = new T.ExtrudeGeometry(outline, { depth: .184, bevelThickness: .008, bevelSize: .008, bevelSegments: 2 });
  const core = new T.Mesh(slab, finish(0x263433));
  core.position.z = -.192;
  base.add(core);
  const surface = new T.ShapeGeometry(outline);
  const uv = surface.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / width + .5, uv.getY(i) / height + .5);
  const pad = new T.RingGeometry(.203, .285, 48);
  for (const back of [false, true]) {
    const side = back ? T.BackSide : T.FrontSide;
    const mask = new T.Mesh(surface, new T.MeshStandardMaterial({ map: artwork(back), side, roughness: .47, metalness: .24 }));
    mask.position.z = back ? -.201 : .001;
    base.add(mask);
    for (const [x, y] of holes) {
      const ring = new T.Mesh(pad, gold);
      ring.position.set(x, y, back ? -.203 : .003);
      if (back) ring.rotateX(Math.PI);
      base.add(ring);
    }
  }

  // Hundreds of solder joints and ceramic parts share a small set of draw calls.
  const batches = new Map<T.Group, Map<T.Material, T.Matrix4[]>>();
  function part(layer: T.Group, material: T.Material, x: number, y: number, z: number,
                w: number, h: number, d: number) {
    if (!batches.has(layer)) batches.set(layer, new Map());
    const batch = batches.get(layer)!;
    if (!batch.has(material)) batch.set(material, []);
    batch.get(material)!.push(new T.Matrix4().makeScale(w, h, d).setPosition(x, y, z));
  }

  function chip(x: number, y: number, span: number, count: number, name: string) {
    part(chips, silicon, x, y, .173, span, span, .23);
    part(chips, dark, x, y, .09, span * .98, span * .98, .075);
    for (const edge of [-1, 1]) {
      for (let i = 0; i < count; i++) {
        const along = (i - (count - 1) / 2) * (span / (count + 1));
        const across = edge * (span / 2 + .055);
        part(chips, solder, x + along, y + across, .06, .041, .19, .062);
        part(chips, solder, x + across, y + along, .06, .19, .041, .062);
        part(base, gold, x + along, y + across, .014, .052, .237, .024);
        part(base, gold, x + across, y + along, .014, .237, .052, .024);
      }
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const pen = canvas.getContext("2d")!;
    pen.fillStyle = "#dce4ea";
    pen.font = "bold 47px monospace";
    pen.fillText(name, 26, 132);
    pen.font = "20px monospace";
    pen.fillText("LAB • 01", 28, 164);
    pen.beginPath();
    pen.arc(25, 25, 8, 0, Math.PI * 2);
    pen.fill();
    const stamp = new T.CanvasTexture(canvas);
    stamp.colorSpace = T.SRGBColorSpace;
    const print = new T.Mesh(new T.PlaneGeometry(span, span), new T.MeshBasicMaterial({ map: stamp, transparent: true }));
    print.position.set(x, y, .291);
    chips.add(print);
  }
  chip(-.24, .01, 1.56, 17, "CORE");
  chip(1.55, .79, .56, 5, "IMU");
  chip(1.52, -.71, .55, 5, "IC");
  for (let i = 0; i < 9; i++) {
    const y = i * .31 - 1.24;
    part(base, gold, 2.65, y, .018, .38, .213, .03);
    part(base, gold, 2.65, y, -.217, .38, .213, .03);
  }
  function passive(x: number, y: number, vertical: boolean, ceramicBody: boolean) {
    const unit = vertical ? .065 : .12;
    part(fittings, ceramicBody ? sand : dark, x, y, .075, unit, vertical ? .12 : .065, .104);
    for (const side of [-.08, .08]) {
      part(fittings, solder, x + (vertical ? 0 : side), y + (vertical ? side : 0), .067,
        vertical ? .073 : .046, vertical ? .046 : .073, .112);
    }
  }
  for (let i = 0; i < 14; i++) {
    passive(-1.08 + i * .136, -1.27, true, i % 4 === 0);
    passive(-1.08 + i * .136, 1.3, true, i % 3 !== 0);
    passive(-1.47, -.83 + i * .132, false, i % 3 !== 0);
    if (i < 9) passive(1.05 + i * .138, .015, true, i % 2 === 0);
  }
  for (let i = 0; i < 4; i++) {
    passive(-2.7 + i * .24, -.76, false, true);
    passive(-2.7 + i * .24, .82, false, false);
  }
  // Shielded edge socket, board-to-board headers, a button and indicators.
  part(fittings, solder, -2.62, -.05, .268, .94, .95, .5);
  part(fittings, dark, -3.095, -.05, .268, .025, .84, .387);
  part(fittings, silicon, -3.107, -.05, .268, .045, .66, .11);
  for (let i = 0; i < 9; i++) part(fittings, gold, -3.132, -.32 + i * .068, .29, .014, .03, .062);
  for (const side of [-1, 1]) {
    part(fittings, dark, -2.72, -.05 + side * .21, .52, .16, .12, .02);
    for (const x of [-2.72, -2.32]) part(fittings, solder, x, -.05 + side * .48, .047, .12, .18, .08);
  }
  for (const [x, y, count] of [[-.28, -1.84, 11], [1.49, 1.79, 6], [-.92, 1.79, 4]]) {
    const span = count * .151 + .18;
    part(fittings, ceramic, x, y, .135, span, .413, .22);
    part(fittings, dark, x, y, .245, span - .12, .3, .035);
    for (const side of [-1, 1]) {
      part(fittings, ceramic, x, y + side * .17, .32, span, .079, .28);
      part(fittings, ceramic, x + side * (span / 2 - .061), y, .32, .117, .398, .28);
    }
    for (let i = 0; i < count; i++) {
      const u = x + (i - (count - 1) / 2) * .151;
      part(fittings, gold, u, y, .32, .049, .07, .16);
      part(fittings, solder, u, y + (y > 0 ? -.22 : .22), .04, .073, .14, .073);
    }
  }
  part(fittings, solder, -1.84, -.52, .12, .424, .427, .196);
  const button = new T.Mesh(new T.CylinderGeometry(.14, .157, .134, 28), dark);
  button.rotation.x = Math.PI / 2;
  button.position.set(-1.84, -.52, .273);
  fittings.add(button);
  part(fittings, dark, -1.84, .41, .117, .4, .645, .194);
  part(fittings, solder, -1.84, .41, .222, .339, .585, .06);
  for (let i = 0; i < 3; i++) {
    part(fittings, solder, -1.79, -1.62 + i * .19, .052, .39, .124, .089);
    part(fittings, i === 2 ? marker : ceramic, -1.79, -1.62 + i * .19, .103, .25, .136, .094);
  }
  const cube = new RoundedBoxGeometry(1, 1, 1, 1, .052);
  for (const [layer, groups] of batches) {
    for (const [material, matrices] of groups) {
      const parts = new T.InstancedMesh(cube, material, matrices.length);
      matrices.forEach((matrix, i) => parts.setMatrixAt(i, matrix));
      layer.add(parts);
    }
  }
  return {
    board,
    separate(amount: number) {
      base.position.z = -1.36 * amount;
      chips.position.z = 1.38 * amount;
    },
  };
}
