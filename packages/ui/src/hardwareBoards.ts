import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { BoardKind } from "./index";

// These are illustrations. The component footprints and traces are not manufacturing data.
type XYZ = [number, number, number];
type XZ = [number, number];
type Hole = [number, number, number];
type Paint = CanvasRenderingContext2D;
const tau = Math.PI * 2;
const sides = [-1, 1];
const white = "#f5fbf8";
const finishes = {
  black: [0x171d20], graphite: [0x323a3d], steel: [0xb9c8d0, .23],
  tin: [0xe5eaf0, .28], gold: [0xf1b84c, .21], tan: [0xb28d68],
  ceramic: [0xf6f3dd], red: [0xe75347], green: [0x86fc9a, 0, 0x2e9437],
  diode: [0xd8faff, 0, 0x75aeff], ruby: [0xff3e34, 0, 0xba251d],
} satisfies Record<string, [number, number?, number?]>;
type Finish = keyof typeof finishes;

function texture(w: number, h: number, paint: (ctx: Paint) => void) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(384, 1792 / Math.max(w, h));
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(canvas.width / w, canvas.height / h);
  ctx.lineJoin = ctx.lineCap = "round";
  paint(ctx);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

function text(ctx: Paint, label: string, x: number, z: number, size: number, color = white, angle = 0) {
  ctx.save();
  ctx.translate(x, z);
  ctx.rotate(angle);
  ctx.scale(.001, .001);
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold " + Math.round(size * 1000) + "px Arial, sans-serif";
  ctx.fillText(label, 0, 0);
  ctx.restore();
}

function line(ctx: Paint, color: string, width: number, ...points: XZ[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, z]) => ctx.lineTo(x, z));
  ctx.stroke();
}

// Batch geometry by finish within each removable component. No material or
// transform is shared across the six independent hover/exploded-view groups.
class Board {
  object = new T.Group();
  fixed = new T.Group();
  parts = Array.from({ length: 6 }, () => new T.Group());
  batches = new Map<T.Group, Map<string, T.Matrix4[]>>();

  constructor() {
    this.object.add(this.fixed, ...this.parts);
  }

  solid(group: T.Group, kind: Finish, pos: XYZ, size: XYZ, shape = "box") {
    if (!this.batches.has(group)) this.batches.set(group, new Map());
    const layer = this.batches.get(group)!;
    const key = shape + ":" + kind;
    if (!layer.has(key)) layer.set(key, []);
    layer.get(key)!.push(new T.Matrix4().makeScale(...size).setPosition(...pos));
  }

  box(group: T.Group, kind: Finish, x: number, y: number, z: number, w: number, h: number, d: number) {
    this.solid(group, kind, [x, y, z], [w, h, d]);
  }

  cylinder(group: T.Group, kind: Finish, x: number, y: number, z: number, r: number, h: number) {
    this.solid(group, kind, [x, y, z], [r, h, r], "cylinder");
  }

  pad(group: T.Group, kind: Finish, x: number, z: number, r: number, y = .007) {
    this.solid(group, kind, [x, y, z], [r, 1, r], "ring");
  }

  print(group: T.Group, x: number, y: number, z: number, w: number, d: number, paint: (ctx: Paint) => void) {
    const surface = new T.Mesh(new T.PlaneGeometry(w, d),
      new T.MeshStandardMaterial({ map: texture(w, d, paint), transparent: true, roughness: .56 }));
    surface.rotateX(-Math.PI / 2);
    surface.position.set(x, y, z);
    group.add(surface);
  }

  // Carve real through-holes in both the substrate and the solder mask.
  substrate(width: number, depth: number, mask: string, label: string, holes: Hole[],
            paint: (ctx: Paint) => void, outline?: T.Shape) {
    const shape = outline ?? new T.Shape();
    const w = width / 2, d = depth / 2;
    if (!outline) {
      const r = .12;
      shape.moveTo(-w + r, -d).lineTo(w - r, -d).quadraticCurveTo(w, -d, w, -d + r)
        .lineTo(w, d - r).quadraticCurveTo(w, d, w - r, d)
        .lineTo(-w + r, d).quadraticCurveTo(-w, d, -w, d - r)
        .lineTo(-w, -d + r).quadraticCurveTo(-w, -d, -w + r, -d);
    }
    for (const [x, z, radius] of holes) {
      const path = new T.Path();
      path.absarc(x, -z, radius, 0, tau, true);
      shape.holes.push(path);
    }
    const inner = new T.Mesh(
      new T.ExtrudeGeometry(shape, { depth: .217, curveSegments: 8, bevelEnabled: false }),
      new T.MeshStandardMaterial({ color: new T.Color(mask).multiplyScalar(.62) }),
    );
    inner.rotateX(-Math.PI / 2);
    inner.position.y = -.22;
    this.fixed.add(inner);
    const face = new T.ShapeGeometry(shape, 8);
    const uv = face.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / width + .5, uv.getY(i) / depth + .5);
    for (const back of [false, true]) {
      const map = texture(width, depth, ctx => {
        ctx.fillStyle = mask;
        ctx.fillRect(-w, -d, width, depth);
        ctx.strokeStyle = "#ffffff35";
        ctx.lineWidth = .017;
        ctx.strokeRect(-w + .04, -d + .04, width - .08, depth - .08);
        if (!back) paint(ctx);
        else {
          ctx.scale(1, -1);
          tracks(ctx, .3, 0, width * .36, depth * .37, 28);
          text(ctx, label, 0, 0, .36);
        }
      });
      const plane = new T.Mesh(face, new T.MeshStandardMaterial({
        map, side: back ? T.BackSide : T.FrontSide, roughness: .62, metalness: .035,
      }));
      plane.rotateX(-Math.PI / 2);
      plane.position.y = back ? -.224 : 0;
      this.fixed.add(plane);
    }
  }

  finish(positions: XYZ[]) {
    const geometries: Record<string, T.BufferGeometry> = {
      box: new RoundedBoxGeometry(1, 1, 1, 1, .054),
      cylinder: new T.CylinderGeometry(1, 1, 1, 24),
      ring: new T.RingGeometry(.59, 1, 24).rotateX(-Math.PI / 2),
    };
    for (const [group, layer] of this.batches) {
      for (const [key, matrices] of layer) {
        const [shape, kind] = key.split(":");
        const [color, metalness = .05, emissive = 0] = finishes[kind as Finish];
        const material = new T.MeshStandardMaterial({
          color, roughness: metalness > .1 ? .38 : .57, metalness, emissive,
          side: shape === "ring" ? T.DoubleSide : T.FrontSide,
        });
        const mesh = new T.InstancedMesh(geometries[shape], material, matrices.length);
        matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
        group.add(mesh);
      }
    }
    return { object: this.object, anchors: positions.map(p => new T.Vector3(...p)), parts: this.parts };
  }
}

function tracks(ctx: Paint, x: number, z: number, dx: number, dz: number, count: number) {
  for (const side of sides) {
    for (let i = 0; i < count; i++) {
      const start = (i - (count - 1) / 2) * .085;
      const end = start * dx * 2 / (count * .085);
      const bend = Math.min(Math.abs(end - start), dz * .63);
      const stop = x + end;
      const edge = z + side * (dz - .038 * ((i * 7) % 4));
      line(ctx, i % 9 === 6 ? "#fffcc443" : "#d7fffd26", i % 7 === 2 ? .036 : .017,
        [x + start, z], [x + start, z + side * dz * .21],
        [x + start + Math.sign(start) * bend, z + side * (dz * .21 + bend)], [stop, edge]);
      ctx.fillStyle = "#061a265e";
      ctx.beginPath();
      ctx.arc(stop, edge, .029, 0, tau);
      ctx.fill();
    }
  }
}

function passive(board: Board, x: number, z: number, vertical = false, color: Finish = "tan") {
  board.box(board.fixed, color, x, .069, z, vertical ? .10 : .16, .11, vertical ? .16 : .10);
  for (const s of sides) {
    board.box(board.fixed, "steel", x + (vertical ? 0 : s * .1), .065, z + (vertical ? s * .1 : 0),
      vertical ? .108 : .05, .114, vertical ? .05 : .108);
  }
}

function qfn(board: Board, group: T.Group, x: number, z: number, size: number, count: number, label: string) {
  board.box(group, "black", x, .13, z, size, .23, size);
  for (const s of sides) for (let i = 0; i < count; i++) {
    const shift = (i - (count - 1) / 2) * size / (count + 1);
    board.box(group, "steel", x + s * size / 2, .052, z + shift, .16, .088, .044);
    board.box(group, "steel", x + shift, .052, z + s * size / 2, .044, .088, .16);
  }
  board.print(group, x, .251, z, size, size, ctx => {
    text(ctx, label, 0, 0, size * .189, "#cfdbdf");
    ctx.fillStyle = "#bcc5c6";
    ctx.beginPath();
    ctx.arc(-size * .36, -size * .36, size * .04, 0, tau);
    ctx.fill();
  });
}

function microUsb(board: Board, part: T.Group, z: number) {
  board.box(part, "steel", -4.6, .238, z, 1.10, .463, 1.28);
  board.box(part, "tin", -5.114, .235, z, .108, .483, 1.324);
  board.box(part, "black", -5.177, .232, z, .022, .362, 1.192);
  board.box(part, "graphite", -5.194, .277, z, .032, .10, .808);
  for (let i = -2; i <= 2; i++) {
    board.box(part, "gold", -5.214, .243, z + i * .146, .02, .029, .066);
    board.box(part, "steel", -4.03, .062, z + i * .146, .18, .11, .066);
  }
  for (const s of sides) {
    board.box(part, "graphite", -4.804, .47, z + s * .328, .247, .012, .142);
    board.box(part, "tin", -4.828, .48, z + s * .328, .151, .016, .128);
    board.box(part, "tin", -4.38, .053, z + s * .66, .268, .096, .12);
  }
}

function pushButton(board: Board, group: T.Group, x: number, z: number, cap: Finish, height = 0) {
  board.box(group, "black", x, .113 + height / 2, z, .59, .202 + height, .71);
  board.box(group, "steel", x, .218 + height, z, .582, .056, .707);
  board.cylinder(group, "graphite", x, .26 + height, z, .228, .058);
  board.cylinder(group, cap, x, .343 + height, z, .176, .149);
  for (const a of sides) for (const b of sides) {
    board.box(group, "steel", x + a * .32, .054, z + b * .198, .125, .1, .129);
    board.cylinder(group, "graphite", x + a * .23, .248 + height, z + b * .285, .032, .018);
  }
}

function esp32() {
  const board = new Board();
  const [usb, buttons, led, module, antenna, pins] = board.parts;
  const pinLabels = [
    "GND 5V 14 13 12 11 10 9 46 3 8 18 17 16 15 7 6 5 4 EN 3V3 3V3".split(" "),
    "GND GND 19 20 21 47 48 45 0 35 36 37 38 39 40 41 42 2 1 RX TX GND".split(" "),
  ];
  const outline = new T.Shape();
  outline.moveTo(-4.88, -2.02).lineTo(4.174, -2.02).lineTo(4.174, 2.02)
    .lineTo(-4.88, 2.02).quadraticCurveTo(-5, 2.02, -5, 1.9)
    .lineTo(-5, -1.9).quadraticCurveTo(-5, -2.02, -4.88, -2.02);
  board.substrate(10, 4.04, "#334d4b", "ESP32-S3-DevKitC-1", [], ctx => {
    tracks(ctx, -1.71, 0, 2.41, 1.42, 22);
    tracks(ctx, 2.34, 0, 2.68, 1.45, 24);
    for (let i = 0; i < 7; i++) {
      const z = (i - 3) * .101;
      line(ctx, "#e6fffd35", .025, [-4.5, z - .58], [-3.7, z - .58], [-3.12, z],
        [-.71, z], [-.19, z + .52], [1.6, z + .52]);
    }
    text(ctx, "ESP32-S3-DevKitC-1", -.48, .026, .22);
    text(ctx, "v1.1", -.73, .287, .134);
    text(ctx, "UART", -3.735, -.956, .14, white, -Math.PI / 2);
    text(ctx, "USB", -3.735, .956, .14, white, -Math.PI / 2);
    text(ctx, "BOOT", -2.986, -1.248, .13);
    text(ctx, "RST", -2.986, 1.248, .13);
    text(ctx, "RGB", -.81, -1.32, .13);
    for (const side of sides) pinLabels[side < 0 ? 0 : 1].forEach((name, i) =>
      text(ctx, name, (i - 10.5) * .37, side * 1.533, .133));
    ctx.strokeStyle = white;
    ctx.lineWidth = .02;
    ctx.strokeRect(-1.16, -1.226, .70, .70);
  }, outline);
  for (const s of sides) {
    microUsb(board, usb, s * .95);
    pushButton(board, buttons, -2.98, s * .78, "graphite");
    for (let i = 0; i < 22; i++) {
      const x = (i - 10.5) * .37, z = s * 1.8;
      board.cylinder(pins, "gold", x, .026, z, .144, .049);
      board.cylinder(pins, "steel", x, .059, z, .108, .04);
      board.box(pins, "tin", x, .102, z, .093, .072, .093);
      board.box(pins, "black", x, -.395, z, .369, .349, .375);
      board.box(pins, "gold", x, -.906, z, .105, .765, .105);
    }
  }
  board.box(led, "ceramic", -.81, .101, -.87, .614, .189, .614);
  board.cylinder(led, "diode", -.81, .217, -.87, .232, .048);
  board.box(led, "tin", -.81, .245, -.87, .165, .018, .145);
  for (const s of sides) for (const t of sides) {
    board.box(led, "steel", -.81 + s * .33, .058, -.87 + t * .165, .123, .108, .148);
  }
  board.box(module, "black", 2.61, .126, 0, 2.94, .22, 2.94);
  board.box(module, "steel", 2.62, .434, 0, 2.73, .462, 2.746);
  for (let i = 0; i < 14; i++) {
    const along = (i - 6.5) * .198;
    for (const side of sides) board.box(module, "gold", 2.61 + along, .13, side * 1.464, .099, .137, .081);
    board.box(module, "gold", 1.121, .13, along, .093, .14, .106);
  }
  board.print(module, 2.62, .671, 0, 2.6, 2.60, ctx => {
    const metal = ctx.createLinearGradient(-1, -.52, 1, .52);
    metal.addColorStop(0, "#bacbd3");
    metal.addColorStop(.56, "#e7eef3");
    metal.addColorStop(1, "#bdcfd8");
    ctx.fillStyle = metal;
    ctx.fillRect(-1.3, -1.3, 2.6, 2.6);
    ctx.strokeStyle = "#8b9da4";
    ctx.lineWidth = .023;
    ctx.strokeRect(-1.24, -1.24, 2.48, 2.48);
    text(ctx, "ESPRESSIF", 0, -.53, .294, "#61777d");
    text(ctx, "ESP32-S3-WROOM-1", 0, .43, .191, "#637379");
    text(ctx, "N16R8", 0, .716, .176, "#738a91");
  });
  board.box(antenna, "black", 4.54, .131, 0, .923, .21, 2.94);
  board.print(antenna, 4.54, .24, 0, .91, 2.93, ctx => {
    const trace: XZ[] = [[-.45, -1.24], [.307, -1.24]];
    for (let i = 1; i <= 7; i++) {
      const z = -1.24 + i * .352;
      const x = i % 2 ? .307 : -.286;
      trace.push([x, z], [-x, z]);
    }
    line(ctx, "#ffc659", .062, ...trace);
    line(ctx, "#ffc659", .062, [-.445, -.908], [.312, -.908]);
  });
  qfn(board, board.fixed, -2.037, 0, .649, 6, "CP2102");
  board.box(board.fixed, "steel", .292, .058, .529, .502, .111, .431);
  board.box(board.fixed, "black", .292, .191, .873, .72, .289, .39);
  for (const s of [-1, 0, 1]) board.box(board.fixed, "tin", .292 + s * .232, .064, 1.194, .114, .098, .253);
  for (let i = 0; i < 6; i++) {
    passive(board, -2.41 + i * .155, .591, true, i % 2 ? "black" : "tan");
    passive(board, -2.41 + i * .155, -.591, true, i % 2 ? "tan" : "graphite");
    passive(board, -.23 + i * .19, -.478, true, i % 2 ? "black" : "tan");
  }
  passive(board, -1.29, 1.038, false, "ruby");
  passive(board, -.845, 1.038);
  passive(board, -.845, .73, false, "black");
  qfn(board, board.fixed, .131, -.99, .426, 3, "");
  return board.finish([
    [-4.68, .52, -.95], [-2.98, .44, .78], [-.81, .26, -.87],
    [2.68, .72, 0], [4.61, .24, .61], [.52, .14, 1.8],
  ]);
}

function pico() {
  const board = new Board();
  const [usb, boot, led, chip, swd, pads] = board.parts;
  const holes: Hole[] = [];
  const edge = new T.Shape();
  // Each castellation has a through-hole and a half-round cut into the edge.
  for (const s of sides) {
    if (s === -1) edge.moveTo(-5, -2.06);
    else edge.lineTo(5, 2.06);
    for (let i = 0; i < 20; i++) {
      const x = (9.5 - i) * .498 * s;
      const z = -s * 1.72;
      const angle = s < 0 ? Math.PI : 0;
      edge.absarc(x, 2.06 * s, .096, angle, angle - Math.PI, true);
      holes.push([x, z, .098]);
      for (const y of [.009, -.229]) {
        board.pad(pads, "tin", x, z, .177, y);
        for (const side of sides) board.box(pads, "steel", x + side * .138, y, -s * 1.934, .084, .012, .252);
        board.box(pads, "steel", x, y, -s * 1.911, .214, .014, .1);
      }
    }
    edge.lineTo(-5 * s, 2.06 * s);
    for (const t of sides) {
      holes.push([3.914 * s, 1.117 * t, .185]);
      board.pad(board.fixed, "tin", 3.914 * s, 1.117 * t, .258);
    }
  }
  edge.closePath();
  for (let i = -1; i <= 1; i++) {
    holes.push([4.68, i * .5, .115]);
    for (const y of [.009, -.229]) board.pad(swd, "tin", 4.68, i * .5, .193, y);
  }
  board.substrate(10, 4.12, "#218354", "Raspberry Pi Pico", holes, ctx => {
    tracks(ctx, .05, 0, 2.81, 1.53, 28);
    tracks(ctx, -2.24, -.15, 1.14, 1.175, 8);
    line(ctx, white, .015, [4.39, -.77], [4.39, .77], [4.965, .77], [4.965, -.77], [4.39, -.77]);
    text(ctx, "DEBUG", 4.25, 0, .163, white, -Math.PI / 2);
    text(ctx, "BOOTSEL", -2.15, 1.307, .166);
    text(ctx, "LED", -4.674, .928, .131);
    text(ctx, "Raspberry Pi", 2.903, -.302, .227);
    text(ctx, "Pico", 2.899, .132, .586);
    for (const side of sides) for (let i = 0; i < 20; i += 5) {
      text(ctx, String(side === 1 ? i + 1 : 40 - i), (i - 9.5) * .498, side * 1.486, .111);
    }
  }, edge);
  microUsb(board, usb, 0);
  pushButton(board, boot, -2.15, .75, "ceramic");
  board.box(led, "ceramic", -4.72, .071, 1.24, .282, .138, .151);
  board.box(led, "green", -4.72, .147, 1.24, .17, .057, .151);
  qfn(board, chip, .12, 0, 1.405, 14, "RP2040");
  qfn(board, board.fixed, -1.302, .447, .615, 3, "");
  qfn(board, board.fixed, -2.722, -.676, .581, 3, "");
  board.box(board.fixed, "graphite", -1.962, .244, -.657, .54, .465, .549);
  board.box(board.fixed, "steel", -1.282, .158, -.415, .433, .268, .343);
  board.box(board.fixed, "steel", 1.625, .143, .102, .481, .263, .376);
  for (let i = 0; i < 9; i++) {
    passive(board, -.608 + i * .179, -.984, true, i % 2 ? "black" : "tan");
    passive(board, -.608 + i * .179, 1.091, true);
    passive(board, 1.11, -.83 + i * .199, false, i % 3 ? "tan" : "black");
    if (i < 6) passive(board, -3.38, -.839 + i * .248, false, i % 3 ? "black" : "tan");
  }
  for (const s of sides) for (let i = 0; i < 4; i++) {
    passive(board, 1.474 + i * .181, .667 * s, true, i % 2 ? "black" : "tan");
  }
  return board.finish([
    [-4.60, .54, 0], [-2.15, .44, .75], [-4.72, .20, 1.24],
    [.12, .27, 0], [4.82, .013, 0], [2.38, .013, 1.72],
  ]);
}

function uno() {
  const board = new Board();
  const [reset, usb, power, digital, mcu, analog] = board.parts;
  const { fixed } = board;
  const outline = new T.Shape();
  outline.moveTo(-4.57, -3.65).lineTo(4.25, -3.65).lineTo(4.25, -3.27)
    .lineTo(4.75, -2.77).lineTo(4.75, 2.33).lineTo(4.25, 2.83)
    .lineTo(4.25, 3.65).lineTo(-4.57, 3.65).lineTo(-4.75, 3.47)
    .lineTo(-4.75, -3.47).closePath();
  const holes: Hole[] = [[-2.904, -3.218, .212], [-2.59, 3.19, .212], [4.04, -2.23, .212], [4.04, 1.682, .212]];
  for (const [x, z] of holes) {
    board.pad(fixed, "steel", x, z, .315);
    board.pad(fixed, "steel", x, z, .315, -.23);
  }
  const headers: [T.Group, number, number, string[]][] = [
    [digital, -2.29, -3.20, ["SCL", "SDA", "AREF", "GND", "13", "12", "~11", "~10", "~9", "8"]],
    [digital, 1.405, -3.20, ["7", "~6", "~5", "4", "~3", "2", "TX1", "RX0"]],
    [fixed, -.636, 3.20, ["", "IOREF", "RESET", "3V3", "5V", "GND", "GND", "VIN"]],
    [analog, 2.222, 3.20, ["A0", "A1", "A2", "A3", "A4", "A5"]],
  ];
  board.substrate(9.5, 7.3, "#057b91", "UNO  R3", holes, ctx => {
    tracks(ctx, -.54, 0, 3.15, 2.59, 23);
    tracks(ctx, 1.21, .64, 2.32, 2.19, 18);
    for (const [, first, z, pins] of headers) {
      pins.forEach((name, i) => {
        const angle = name.length <= 2 ? 0 : -Math.PI / 2;
        const offset = angle ? .53 : .39;
        text(ctx, name, first + i * .349, z - Math.sign(z) * offset, .153, white, angle);
      });
    }
    text(ctx, "DIGITAL  ( ~ PWM )", 1.75, -2.358, .213);
    text(ctx, "ANALOG IN", 3.096, 2.424, .208);
    text(ctx, "POWER", .55, 2.213, .206);
    text(ctx, "RESET", -3.552, -3.01, .175, white, -Math.PI / 2);
    text(ctx, "ICSP", 4.16, .638, .153);
    text(ctx, "ON", 3.566, -1.567, .15);
    text(ctx, "RX", -.38, -.982, .163);
    text(ctx, "TX", -.38, -.677, .163);
    text(ctx, "L", -.38, -1.764, .163);
    ctx.strokeStyle = white;
    ctx.lineWidth = .052;
    ctx.beginPath();
    ctx.roundRect(.55, -1.85, 2.59, 1.455, .732);
    ctx.stroke();
    text(ctx, "UNO", 1.838, -1.228, .69);
    text(ctx, "R E V   3", 1.838, -.751, .186);
    line(ctx, white, .022, [1.716, 2.518], [1.716, 2.252], [2.2, 2.252]);
  }, outline);
  for (const [group, x, z, pins] of headers) {
    const mid = x + (pins.length - 1) * .349 / 2;
    board.box(group, "black", mid, .553, z, pins.length * .349, 1.064, .397);
    pins.forEach((_, i) => {
      const px = x + i * .349;
      board.box(group, "graphite", px, 1.088, z, .304, .056, .318);
      board.box(group, "black", px, 1.116, z, .208, .022, .197);
      board.box(group, "gold", px, 1.126, z - .07, .121, .011, .029);
      board.cylinder(group, "steel", px, -.248, z, .122, .051);
      board.box(group, "tin", px, -.315, z, .088, .186, .09);
    });
  }
  pushButton(board, reset, -4.18, -3.13, "red", .388);
  board.box(usb, "steel", -4.251, .728, -1.52, 2.109, 1.447, 1.624);
  board.box(usb, "tin", -5.238, .749, -1.52, .181, 1.432, 1.648);
  board.box(usb, "black", -5.352, .74, -1.52, .074, 1.177, 1.359);
  board.box(usb, "ceramic", -5.403, .716, -1.52, .034, .473, .747);
  for (const s of sides) {
    board.box(usb, "graphite", -4.696, 1.456, -1.52 + s * .409, .581, .015, .204);
    board.box(usb, "tin", -4.728, 1.469, -1.52 + s * .409, .439, .014, .154);
    for (const t of sides) board.box(usb, "gold", -5.421, .716 + t * .245, -1.52 + s * .194, .02, .059, .114);
  }
  // Barrel jack with a recessed metal centre contact.
  board.box(power, "black", -3.642, .707, 2.52, 1.456, 1.403, 1.28);
  board.box(power, "graphite", -4.624, .339, 2.52, .718, .65, 1.287);
  for (const [x, radius, depth, color] of [
    [-4.72, .66, 1.045, 0x202627], [-5.249, .513, .035, 0x596268],
    [-5.28, .421, .036, 0x090e11], [-5.317, .147, .063, 0xc6d3d5],
  ]) {
    const barrel = new T.Mesh(new T.CylinderGeometry(radius, radius, depth, 32),
      new T.MeshStandardMaterial({ color, roughness: .42 }));
    barrel.position.set(x, .741, 2.52);
    barrel.rotateZ(Math.PI / 2);
    power.add(barrel);
  }
  // Socket and removable dual-inline package.
  board.box(mcu, "black", 1.147, .256, 1.24, 4.955, .469, 1.296);
  board.box(mcu, "graphite", 1.147, .687, 1.24, 4.763, .409, .961);
  for (const s of sides) for (let i = 0; i < 14; i++) {
    const x = 1.147 + (i - 6.5) * .349;
    board.box(mcu, "steel", x, .576, 1.24 + s * .515, .13, .288, .178);
    board.box(mcu, "tin", x, -.244, 1.24 + s * .515, .078, .167, .067);
  }
  board.print(mcu, 1.147, .898, 1.24, 4.608, .915, ctx => {
    text(ctx, "ATmega328P", 0, .016, .328, "#ccd3d3");
    ctx.fillStyle = "#121a1a";
    ctx.beginPath();
    ctx.arc(-2.294, 0, .171, 0, tau);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-1.986, .278, .073, 0, tau);
    ctx.fill();
  });
  qfn(board, fixed, -2.084, -1.442, .922, 8, "16U2");
  qfn(board, fixed, -2.011, .69, .677, 5, "");
  for (let i = 0; i < 2; i++) {
    const x = -2.71 + i * .821;
    board.cylinder(fixed, "graphite", x, .559, 1.731, .346, 1.078);
    board.cylinder(fixed, "steel", x, 1.126, 1.731, .337, .103);
    board.box(fixed, "graphite", x, 1.178, 1.731, .561, .011, .026);
  }
  for (const [x, z] of [[-2.11, -2.384], [-1.91, -.491]]) {
    board.box(fixed, "black", x, .093, z, .861, .176, .414);
    board.box(fixed, "steel", x, .263, z, .781, .281, .345);
  }
  board.box(fixed, "graphite", -3.681, .164, .354, .912, .314, .728);
  for (let i = 0; i < 3; i++) board.box(fixed, "tin", -2.993, .067, .354 + (i - 1) * .251, .514, .118, .13);
  for (let i = 0; i < 12; i++) {
    passive(board, -1.192, -2.423 + i * .21, false, i % 2 ? "black" : "tan");
    passive(board, .114 + i * .278, .083, true, i % 4 ? "graphite" : "tan");
  }
  for (const z of [-1.764, -.982, -.677]) passive(board, -.751, z, false, "ruby");
  passive(board, 3.56, -1.311, false, "green");
  for (const x of [3.952, 4.281]) for (const z of [-.422, -.091, .24]) {
    board.box(fixed, "black", x, .164, z, .326, .327, .326);
    board.box(fixed, "gold", x, .668, z, .092, .765, .093);
  }
  return board.finish([
    [-4.18, .845, -3.13], [-3.72, 1.47, -1.28], [-4.14, 1.42, 2.52],
    [2.9, 1.18, -3.2], [1.62, .96, 1.24], [3.08, 1.18, 3.2],
  ]);
}

export function createBoard(kind: Exclude<BoardKind, "quadcopter">) {
  return { esp32, pico, uno }[kind]();
}
