import { readBoard, round, type Board, type Pad, type Part, type Point, type Track } from "./pcb.ts";

// 嘉立创 EDA 标准版源码始终以 10 mil 为一单位，和画布的显示单位无关。
const UNIT = 0.254;
const mm = (n: number) => round(n * UNIT) || 0;

function numeric(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e7) return value;
  if (typeof value === "string" && value.length <= 30 && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) {
    return numeric(Number(value));
  }
  throw new Error("PCB 坐标、角度或尺寸无效");
}

function label(text = "", max = 100) {
  const value = text.trim();
  if (value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new Error(`PCB 名称或编号含控制字符或超过 ${max} 个字符`);
  }
  return value;
}

function readTrackPoints(text: string) {
  const coordinates = text?.trim().split(/\s+/, 1025);
  if (!coordinates || coordinates.length % 2 || coordinates.length < 4) {
    throw new Error("PCB 走线必须包含 2 至 512 对坐标");
  }
  const points: Point[] = [];
  for (let i = 0; i < coordinates.length; i += 2) {
    points.push({ x: numeric(coordinates[i]), y: numeric(coordinates[i + 1]) });
  }
  return points;
}

class Bounds {
  left = Infinity;
  top = Infinity;
  right = -Infinity;
  bottom = -Infinity;

  include({ x, y }: Point) {
    this.left = Math.min(this.left, x);
    this.top = Math.min(this.top, y);
    this.right = Math.max(this.right, x);
    this.bottom = Math.max(this.bottom, y);
  }

  rectangle(x: number, y: number, width: number, height: number) {
    if (width <= 0 || height <= 0) throw new Error("PCB 边界尺寸无效");
    this.include({ x, y });
    this.include({ x: x + width, y: y + height });
  }
}

function readPad(fields: string[], seen: Set<string>, warnings: Set<string>): Pad {
  if (!fields[1] || numeric(fields[4]) <= 0 || numeric(fields[5]) <= 0 || !fields[6] || fields.length < 9) {
    throw new Error("PCB 焊盘信息不完整");
  }
  const original = label(fields[8], 32);
  let num = original;
  if (!num || seen.has(num)) {
    warnings.add("空白或重复的焊盘号已补编号，请核对引脚。");
    let serial = 1;
    do {
      const suffix = `_${serial++}`;
      num = (original || "P").slice(0, 32 - suffix.length) + suffix;
    } while (seen.has(num));
  }
  seen.add(num);
  return { num, name: label(fields[7]) || original || num, x: numeric(fields[2]), y: numeric(fields[3]) };
}

function readFootprint(shape: string, index: number, warnings: Set<string>): Part {
  const chunks = shape.split("#@$");
  const lib = chunks[0].split("~");
  const standalone = lib[0] === "PAD";
  const seen = new Set<string>();
  if (standalone) {
    const pad = readPad(lib, seen, warnings);
    return { ref: `PAD${index}`, value: "焊盘", x: pad.x, y: pad.y, rotation: 0, pads: [pad] };
  }

  let ref = "", value = "";
  const pads: Pad[] = [];
  for (let i = 1; i < chunks.length; i++) {
    const fields = chunks[i].split("~", 11);
    if (fields[0] === "PAD") {
      if (pads.length >= 256) throw new Error("单个元件最多导入 256 个焊盘");
      pads.push(readPad(fields, seen, warnings));
    } else if (fields[0] === "TEXT" && fields[1] === "P") {
      ref = label(fields[10], 32);
    } else if (fields[0] === "TEXT" && fields[1] === "N") {
      value = label(fields[10], 160);
    }
  }
  const attributes = lib[3]?.split("`") ?? [];
  const packageKey = attributes.indexOf("package");
  if (!value && packageKey !== -1) value = label(attributes[packageKey + 1], 160);
  // 源码中的正角为逆时针，练习画布在屏幕坐标系内顺时针旋转。
  const rotation = (360 - numeric(lib[4] || 0) % 360) % 360;
  return { ref, value: value || "元件", x: numeric(lib[1]), y: numeric(lib[2]), rotation, pads };
}

/** 导入标准版独立 PCB 源文件。先以原坐标收集图元，最后统一平移、换算为毫米。 */
export function importEasyEda(raw: unknown): { board: Board; warnings: string[] } {
  const data = raw as { head?: string | { docType?: unknown }; shape?: unknown; BBox?: Point & { width: number; height: number } };
  const docType = typeof data?.head === "string" ? data.head.split("~", 1)[0] : data?.head?.docType;
  if ((docType !== "3" && docType !== 3) || !Array.isArray(data.shape)) {
    throw new Error("请选择嘉立创 EDA 标准版导出的单块 PCB 源码 JSON");
  }
  const warnings = new Set<string>();
  const parts: Part[] = [];
  const tracks: Track[] = [];
  const refs = new Set<string>();
  const outline = new Bounds();
  const content = new Bounds();
  let skipped = 0;
  let size = 0;
  let totalPads = 0;
  let totalPoints = 0;
  for (const shape of data.shape) {
    if (typeof shape !== "string" || !shape.includes("~")) throw new Error("PCB 图元格式无效");
    size += shape.length;
    if (size > 10 * 1024 * 1024 || data.shape.length > 20000) throw new Error("PCB 图元过多，请简化后再导入");
    if (shape.startsWith("LIB~") || shape.startsWith("PAD~")) {
      const part = readFootprint(shape, parts.length + 1, warnings);
      if (!part.pads.length) {
        skipped++;
        continue;
      }
      if (parts.length >= 300) throw new Error("单块板最多导入 300 个元件（含独立焊盘）");
      totalPads += part.pads.length;
      if (totalPads > 10000) throw new Error("单块板最多导入 10000 个焊盘");
      if (!part.ref || refs.has(part.ref.toUpperCase())) {
        warnings.add("空白或重复的位号已重新分配，请核对元件。");
        let serial = parts.length + 1;
        do { part.ref = `X${serial++}`; } while (refs.has(part.ref));
      }
      refs.add(part.ref.toUpperCase());
      parts.push(part);
      content.include(part);
      part.pads.forEach(pad => content.include(pad));
      continue;
    }
    const fields = shape.split("~", 6);
    const [kind, a, b, c, d, e] = fields;
    if (kind === "TRACK" && (b === "1" || b === "2")) {
      if (tracks.length >= 2000) throw new Error("单块板最多导入 2000 条走线");
      const width = mm(numeric(a));
      if (width < 0.05 || width > 10) throw new Error("走线宽度应在 0.05 至 10 mm 之间");
      const points = readTrackPoints(d);
      totalPoints += points.length;
      if (totalPoints > 50000) throw new Error("单块板最多导入 50000 个走线节点");
      points.forEach(point => content.include(point));
      tracks.push({ id: `eda${tracks.length + 1}`, layer: b === "1" ? "top" : "bottom", width, net: label(c), points });
    } else if (kind === "TRACK" && b === "10") {
      readTrackPoints(d).forEach(point => outline.include(point));
    } else if (kind === "RECT" && e === "10") {
      outline.rectangle(numeric(a), numeric(b), numeric(c), numeric(d));
    } else if (kind === "CIRCLE" && e === "10") {
      const radius = numeric(c);
      outline.rectangle(numeric(a) - radius, numeric(b) - radius, radius * 2, radius * 2);
    } else {
      skipped++;
    }
  }
  if (!tracks.length && !parts.length) throw new Error("文件中没有可编辑的元件、焊盘或顶底层走线");
  if (skipped) warnings.add(`已略过 ${skipped} 个不支持的图元（如铺铜、过孔、丝印或内层）。`);
  if (parts.length) warnings.add("封装只保留位号、名称和焊盘中心，焊盘名优先显示网络名。");
  if (outline.left < outline.right && outline.top < outline.bottom) {
    warnings.add("已按板框的矩形范围导入，异形边界和开槽不保留。");
  } else if (data.BBox) {
    const { x, y, width, height } = data.BBox;
    outline.rectangle(numeric(x), numeric(y), numeric(width), numeric(height));
    warnings.add("未识别完整板框，已采用文件包围盒，请核对板宽和板高。");
  } else {
    outline.rectangle(content.left - 10, content.top - 10, content.right - content.left + 20, content.bottom - content.top + 20);
    warnings.add("缺少板框和包围盒，已按图元范围四周各留 2.54 mm。");
  }
  const width = mm(outline.right - outline.left);
  const height = mm(outline.bottom - outline.top);
  function translate(point: Point) {
    point.x = mm(point.x - outline.left);
    point.y = mm(point.y - outline.top);
  }
  for (const part of parts) {
    // LIB 嵌套 PAD 已经是旋转后的绝对坐标。反向旋转一次得到元件局部坐标。
    const angle = -part.rotation * Math.PI / 180;
    for (const pad of part.pads) {
      const dx = pad.x - part.x;
      const dy = pad.y - part.y;
      pad.x = mm(dx * Math.cos(angle) - dy * Math.sin(angle));
      pad.y = mm(dx * Math.sin(angle) + dy * Math.cos(angle));
    }
    translate(part);
  }
  for (const track of tracks) track.points.forEach(translate);
  return { board: readBoard({ width, height, parts, tracks }), warnings: [...warnings] };
}
