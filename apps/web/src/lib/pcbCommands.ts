import { absolute, blank, fromHardware, library, makePart, movePart, nextId, practice, readProject, record,
  sections, type Project, type Template, type Sheet, type PcbSample, type Track } from "./pcb.ts";
import { between, beside } from "./pcbPlacement.ts";

export const guide = [
  "所有长度为 mm，原点在左上角，x 向右、y 向下。一次最多 40 步，按顺序执行。新建与模板会替换当前工程。",
  "new(width,height,name?) / template(id: led 或图鉴 id) / resize(width,height) / rename(name)",
  "place(kind: resistor|capacitor|led|header|chip|pad, x?,y?,ref?,value?,pins?:string[])",
  "place 也可省略坐标，传 between:['J1','R1'] 和 wiring:'auto'|'none'|'series'（默认对唯一无分支直连串入电阻），或 anchor:'R1', side:'left'|'right'|'above'|'below', distance?:中心间距。",
  "move(ref,x,y) / rotate(ref,degrees 顺时针增量) / value(ref,value) / remove(ref) / unroute(id)",
  "connect(from: J1.1,to: R1.1,layer?:top|bottom,width?,net?) / trace(points:[{x,y},...],layer?,width?,net?)",
  "sample(part:商城编号) 填入三表 / sheet(sheet:{params,pins,electrical}) 替换三表 / row(section,cells:string[]) 增加一行",
  "每项用 op 指定操作，如 {op:'place',kind:'led',ref:'D2',x:25,y:16}。先 pcb_plan 再按返回的 revision 调用 pcb_apply。",
];
type Action = Record<string, unknown>;
type Context = { templates: Template[]; samples: PcbSample[]; selected?: string; hardware?: string };
function string(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw Error("请填写非空的名称或编号。");
  return value.trim();
}
function number(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw Error("坐标、角度和尺寸须为数字。");
  return value;
}

function findSample(query: string, ctx: Context) {
  const key = query.trim().toUpperCase();
  if (key.length < 4) return;
  const matches = ctx.samples.filter(s => s.part === key || s.name.startsWith(key));
  return matches.length === 1 ? matches[0] : undefined;
}

function parse(text: string, ctx: Context): Action {
  const s = text.trim().replace(/^(请|帮我|再|然后|把|将)+/, "").replace(/(?:当前)?选中(?:的?元件)?/g, () => ctx.selected ?? "未选中");
  if (/^(?:画|生成|新建|使用|加载|套用)?(?:一块|一个)?LED(?:指示灯)?(?:练习|示例|电路)?板(?:模板)?$/i.test(s.replace(/\s/g,"")))
    return { op: "template", id: "led" };
  let m = s.match(/^(?:使用|套用|加载|生成|按|根据)\s*([\w.-]+)\s*的?(?:数据)?手册(?:模板)?$/i);
  if (m) {
    const sample = findSample(m[1],ctx);
    if (!sample) throw Error("请指定常用芯片中的型号或商城编号。");
    return {op:"sample",part:sample.part};
  }
  m = s.match(/^(?:使用|套用|加载|按照|按|根据|画|生成)(.+?)(?:的)?(?:硬件)?(?:模板|(?:模板)?(?:布局|画板|画图))$/);
  if (m) {
    const key = m[1].trim().toLowerCase();
    const found = ctx.templates.filter(i => i.name.toLowerCase().includes(key));
    if (/^(当前|所选)(图鉴|硬件)?$/.test(key) && ctx.hardware) return { op: "template", id: ctx.hardware };
    if (found.length !== 1) throw Error("请用图鉴中的完整硬件名指定一个模板。");
    return { op: "template", id: found[0].id };
  }
  m = s.match(/^(新建|画|创建|生成|调整|设置|板框|板子|尺寸)(?:一[个块])?(?:空白|板框|尺寸|改为|设为|为|PCB|板子?|的|\s)*([\d.]+)\s*(?:mm|毫米)?\s*[x×*乘]\s*([\d.]+)\s*(?:mm|毫米)?(?:的|空白|PCB|板子?|\s)*$/i);
  if (m) return { op: /新建|画|创建|生成/.test(m[1]) ? "new" : "resize", width: +m[2], height: +m[3] };
  m = s.match(/^(?:板名|命名|改名)(?:为|叫)?\s*(.+)$/);
  if (m) return { op: "rename", name: m[1] };
  m = s.match(/^(?:删除|移除|去掉)\s*(走线)?\s*(\S+)$/);
  if (m) return m[1] ? { op: "unroute", id: m[2] } : { op: "remove", ref: m[2] };
  m = s.match(/^(?:旋转\s*(\S+)|(\S+?)\s*旋转)\s*(?:(-?\d+)\s*(?:度|°)?)?$/);
  if (m) return { op: "rotate", ref: m[1] ?? m[2], degrees: Number(m[3] ?? 90) };
  m = s.match(/^(\S+?)\s*(?:改成|改为|设为)\s*(.+)$/);
  if (m) return { op: "value", ref: m[1], value: m[2] };
  m = s.match(/^(?:用)?(顶层|底层)?(?:走线)?\s*(?:连接|从)?\s*([^\s]+?\.[^\s]+?)\s*(?:连接到|连接|连到|接到|到|和|接|至|与|→|->|连)\s*([^\s]+\.[^\s]+)$/i);
  if (m) return { op: "connect", from: m[2], to: m[3], layer: m[1] === "底层" ? "bottom" : "top" };
  const compact = s.replace(/\s+/g,"");
  const pair = compact.match(/(?:在|到)?([a-z][\w-]*\d)(?:和|与|跟|、|至|到)([a-z][\w-]*\d)(?:的)?(?:之间|中间|中点)/i);
  const side = !pair && compact.match(/(?:在|到)?([a-z][\w-]*\d)的?([左右上下])(?:侧|方|边|面)?(?:(\d+(?:\.\d+)?)(?:mm|毫米))?/i);
  let pos:Action = {}, rest = compact;
  if (pair || side) {
    const loose = /只放|仅放|不(?:接线|连线|布线)|保留原(?:走)?线/.test(compact);
    const series = /串(?:联|入|接)?/.test(compact);
    if (loose && series) throw Error("串联会改变走线。请选择串联或仅放置。");
    if (pair) {
      pos = {between:[pair[1],pair[2]], wiring:loose?"none":series?"series":"auto"};
      rest = compact.replace(pair[0],"");
    } else if (side) {
      if (series) throw Error("请指定串联的两个元件，例如“在 J1 和 R1 之间串联一个电阻”。");
      pos = {anchor:side[1], side:({左:"left",右:"right",上:"above",下:"below"} as Record<string,string>)[side[2]],
        distance:side[3] ? +side[3] : undefined};
      rest = compact.replace(side[0],"");
    }
    rest = rest.replace(/(?:不(?:接线|连线|布线)|保留原(?:走)?线)$/,"")
      .replace(/^(?:只|仅|再)?(?:串联接入|串联|串接|串入|串|插入|接入|加上|加装|放入|安放|摆放|放置|放|添加|新增|加)/,"放")
      .replace(/^(.+?)(?:放置|放|添加|插入|加到)$/,"放$1")
      .replace(/^放(?:一?个|一?颗|一?只|一?枚)/,"放");
  } else {
    const xy = s.match(/(?<![\w.])[（(]?\s*(\d+(?:\.\d+)?)\s*[,， ]\s*(\d+(?:\.\d+)?)\s*[）)]?(?:mm|毫米)?/i);
    if (xy) {
      pos = {x:+xy[1],y:+xy[2]};
      rest = s.replace(xy[0],"").replace(/\s+/g,"");
    }
  }
  m = rest.match(/^(?:移动(.+?)(?:到|至)?|(.+?)(?:移动到|移到|挪到|移至))$/);
  if (m && pos.x!==undefined) return { op: "move", ref: m[1] || m[2], ...pos };
  m = rest.match(/^(?:在)?(?:放置|放|添加|加|新增)(?:一[个颗只枚])?(?:芯片)?([\w.-]+)(?:放在|到|在)?$/i);
  if (m) {
    const sample = findSample(m[1],ctx);
    if (sample) return {op:"place",kind:"chip",value:sample.name,pins:sample.sheet.pins.map(row=>row[1]),...pos};
  }
  m = rest.match(/^(?:在)?(?:放置|放|添加|加|新增)(?:一[个颗只枚])?(\d+(?:\.\d+)?[kKmMµμuUnNpP]?(?:Ω|欧姆|欧|[fF])?)的?(电阻|电容)([a-z]+\d+)?(?:放在|到|在)?$/i);
  if (m) return {op:"place",kind:m[2]==="电阻"?"resistor":"capacitor",value:m[1],ref:m[3]?.toUpperCase(),...pos};
  m = rest.match(/^(?:在)?(?:放置|放|添加|加|新增|画)(?:一[个颗只枚])?(电阻|电容|指示灯|发光二极管|LED|排针|接插件|芯片|焊盘|测试点)([a-z]+\d+)?(?:放在|到|在)?$/i);
  if (m) {
    const title = m[1].replace(/led|发光二极管/i, "指示灯").replace("测试点", "焊盘").replace("接插件", "排针");
    return { op: "place", kind: library.find(item => item.title === title)!.kind, ref: m[2]?.toUpperCase(), ...pos };
  }
  throw Error("无法识别「" + text.slice(0, 70) + "」。可试“在 J1 和 R1 之间放一个电阻”或“在 R1 下方放电容”。");
}
function freeSpot(doc: Project) {
  const { width, height, parts } = doc.board;
  for (let y = 6; y <= height - 5; y += 12)
    for (let x = 6; x <= width - 4; x += 11)
      if (parts.every(p => Math.abs(x - p.x) >= 10 || Math.abs(y - p.y) >= 10)) return { x, y };
  throw Error("没有合适的空位，请指定坐标。");
}
export function plan(current: Project, input: Action, ctx: Context) {
  if (input.text !== undefined && input.actions !== undefined) throw Error("文字和操作列表请二选一。");
  let actions = input.actions;
  if (input.text !== undefined) {
    const text = string(input.text);
    if (text.length > 1600) throw Error("请将指令缩短到 1600 字以内。");
    actions = text.replace(/([0-9])，(?=\s*[0-9])/g, "$1,")
      .replace(/(之间|中间|中点|左侧|右侧|上方|下方)\s*[,，]\s*/g,"$1")
      .replace(/[,，]\s*(?=不(?:接线|连线|布线)|保留原(?:走)?线)/g,"")
      .split(/[；;。\n，]|,(?!\s*\d)|然后|接着/).filter(s => s.trim());
  }
  if (!Array.isArray(actions) || actions.length < 1 || actions.length > 40) throw Error("请提供 1 至 40 条指令。");
  let doc = current;
  let alternative:Action | undefined;
  const changes: string[] = [];
  for (const item of actions) {
    const a = input.text === undefined ? record(item) : parse(item, ctx), b = doc.board;
    const part = (ref: unknown) => {
      const target = b.parts.find(p => p.ref.toUpperCase() === string(ref).toUpperCase());
      if (!target) throw Error("找不到元件 " + string(ref));
      return target;
    };
    const pin = (key: unknown) => {
      const name = string(key), split = name.lastIndexOf(".");
      if (split < 1) throw Error("请按 J1.1 的格式填写焊盘。");
      const p = part(name.slice(0, split)), id = name.slice(split + 1);
      const pads = p.pads.filter(pad => pad.num === id);
      const matches = pads.length ? pads : p.pads.filter(pad => pad.name.toUpperCase() === id.toUpperCase());
      if (matches.length !== 1) throw Error("请核对 " + name + " 的焊盘编号。");
      return absolute(p, matches[0]);
    };
    switch (a.op) {
      case "template": {
        const t = ctx.templates.find(t => t.id === a.id);
        if (a.id !== "led" && !t) throw Error("图鉴模板不存在。");
        doc = t ? fromHardware(t) : practice();
        changes.push("替换工程为 " + doc.name);
        break;
      }
      case "new": case "resize": {
        const width = number(a.width), height = number(a.height);
        doc = a.op === "new" ? blank(a.name === undefined ? undefined : string(a.name), width, height)
          : { ...doc, board: { ...b, width, height } };
        changes.push((a.op === "new" ? "替换为新板 " : "调整板框 ") + width + " × " + height + " mm");
        break;
      }
      case "rename":
        doc = { ...doc, name: string(a.name) };
        changes.push("板名改为 " + doc.name);
        break;
      case "place": {
        const model = library.find(i => i.kind === a.kind);
        if (!model) throw Error("请指定元件库中的类型。");
        const ref = a.ref === undefined ? nextId(b.parts.map(p => p.ref), model.prefix) : string(a.ref);
        const relative = a.between!==undefined || a.anchor!==undefined;
        if ((relative && (a.x!==undefined || a.y!==undefined)) || (a.between!==undefined && a.anchor!==undefined))
          throw Error("请只指定一种放置位置。");
        const at = relative ? {x:0,y:0} : a.x === undefined && a.y === undefined ? freeSpot(doc) : { x: number(a.x), y: number(a.y) };
        if (a.pins !== undefined && (!Array.isArray(a.pins) || a.pins.length > 256)) throw Error("请检查引脚列表。");
        let p = makePart(model.kind, ref, at, a.value === undefined ? undefined : string(a.value), a.pins?.map(string));
        let tracks = b.tracks, detail = "";
        if (a.between!==undefined) {
          if (!Array.isArray(a.between) || a.between.length!==2) throw Error("请指定两个元件位号。");
          const first = part(a.between[0]), second = part(a.between[1]);
          const result = between(b,p,first,second,model.kind==="resistor",a.wiring);
          p = result.placed;
          tracks = result.tracks;
          detail = " · "+first.ref+" 与 "+second.ref+" 之间，"+result.detail;
          if (result.canSeries && actions.length===1) alternative = {...a,wiring:result.series ? "none" : "series"};
        } else if (a.anchor!==undefined) {
          p = beside(b,p,part(a.anchor),a.side,a.distance);
          detail = " · 仅放置，保留原走线";
        }
        doc = { ...doc, board: { ...b, tracks, parts: [...b.parts, p] } };
        changes.push("放置" + model.title + " " + p.ref + "（" + p.value + "）在 (" + p.x + ", " + p.y + ")" + detail);
        break;
      }
      case "move": case "rotate": {
        const p = part(a.ref);
        const delta = a.op === "move" ? { x: number(a.x), y: number(a.y) }
          : { rotation: ((p.rotation + number(a.degrees)) % 360 + 360) % 360 };
        doc = { ...doc, board: movePart(b, p.ref, delta) };
        changes.push(a.op === "move" ? "移动 " + p.ref + " 到 (" + a.x + ", " + a.y + ")" : "旋转 " + p.ref + " " + a.degrees + "°");
        break;
      }
      case "remove": case "value": {
        const p = part(a.ref);
        const parts = a.op === "remove" ? b.parts.filter(i => i !== p) :
          b.parts.map(i => i === p ? { ...p, value: string(a.value) } : i);
        doc = { ...doc, board: { ...b, parts } };
        changes.push(a.op === "remove" ? "删除 " + p.ref + "，保留走线" : p.ref + " 改为 " + a.value);
        break;
      }
      case "unroute":
        if (!b.tracks.some(t => t.id === a.id)) throw Error("找不到指定走线。");
        doc = { ...doc, board: { ...b, tracks: b.tracks.filter(t => t.id !== a.id) } };
        changes.push("删除走线 " + a.id);
        break;
      case "connect": case "trace": {
        const points = a.op === "trace" ? a.points : [pin(a.from), pin(a.to)];
        const track = { id: nextId(b.tracks.map(t => t.id), "T"), points, layer: a.layer ?? "top",
          net: a.net ?? "", width: a.width ?? 0.4 } as Track;
        doc = { ...doc, board: { ...b, tracks: [...b.tracks, track] } };
        changes.push((track.layer === "top" ? "顶层" : "底层") + "走线 " + track.id +
          (a.op === "connect" ? " · " + a.from + " → " + a.to : ""));
        break;
      }
      case "sample": {
        const sample = ctx.samples.find(s => s.part === a.part);
        if (!sample) throw Error("未找到对应商城编号。");
        doc = { ...doc, sheet: sample.sheet, source: [sample.name, sample.part, sample.pages].join(" · ") };
        changes.push("套用手册 " + sample.name);
        break;
      }
      case "sheet":
        doc = { ...doc, sheet: a.sheet as Sheet, source: "" };
        changes.push("替换手册三表");
        break;
      case "row": {
        const key = a.section as keyof Sheet;
        if (!sections.includes(key)) throw Error("请指定三表中的一张。");
        doc = { ...doc, sheet: { ...doc.sheet, [key]: [...doc.sheet[key], a.cells] } };
        changes.push("手册增加一行");
        break;
      }
      default: throw Error("不支持该操作，请查看 pcb_state 中的指令说明。");
    }
    // Each step is checked before it can be used by the next. Attachments never enter the command API.
    const { pdf, ...body } = doc;
    doc = readProject(body);
    if (pdf) doc.pdf = pdf;
  }
  return { doc, changes, alternative };
}
