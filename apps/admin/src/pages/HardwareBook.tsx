import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { replaceEqualDeep, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, Box, Check, ChevronRight, Copy, Cpu, Crosshair, Drone,
  CircuitBoard, Eye, Image, Layers, Link2, Pencil, Plus, Save, Table2, Trash2, Upload, X,
} from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import {
  boardPresets, componentShapes as shapes, type HardwareComponent, type HardwareData, type HardwareDesign,
  type HardwareItem, type HardwareLink, type HardwarePart,
} from "@drone/ui";
import { PartArt } from "@drone/ui/part-art";
import { AlertBanner, EmptyState, ErrorState, ExpandableField, LoadingState, PageHeader, StatusBadge } from "../components";
import { useEditorGuard } from "../lib/useEditorGuard";
import { getErrorMessage } from "../lib/utils";
import { type Book, usePublishedPages } from "./BookChapterPicker";
import { catalogChannel, catalogKey, footprintWarnings } from "./assembly";
import "./hardware.css";

const HardwareView = lazy(() => import("@drone/ui/hardware-view").then(m => ({ default: m.HardwareView })));
const AssemblyView = lazy(() => import("./AssemblyView"));
const assets = "/api/v1/admin/assets";
const site = import.meta.env.DEV ? location.protocol + "//" + location.hostname + ":3000" : "";
const visuals = {
  esp32: boardPresets.esp32.name, pico: boardPresets.pico.name, uno: boardPresets.uno.name,
  quadcopter: boardPresets.quadcopter.name,
  image: "自定义图片", glb: "自定义 GLB",
} satisfies Record<HardwareData["visual"], string>;
const icons = {
  usb: "USB 接口", button: "按键", led: "指示灯", chip: "芯片", antenna: "天线",
  pins: "排针", power: "电源", clock: "时钟", sensor: "传感器",
  rotor: "螺旋桨", motor: "无刷电机", frame: "X 形机架", battery: "电池", shell: "机身外壳", camera: "云台相机",
  other: "其他",
} satisfies Record<HardwarePart["icon"], string>;
const tabs = [
  ["basic", "基本信息", Cpu], ["parts", "部件标注", Crosshair], ["specs", "参数与资料", Table2],
  ["design", "装配设计", CircuitBoard],
] as const;
type Tab = typeof tabs[number][0] | "preview";
type Visual = HardwareData["visual"];
type Catalog = { items: HardwareItem[] };
type Notice = { kind: "success" | "error"; text: string };
type Edit = (patch: Partial<HardwareData>) => void;
const custom = (v: Visual): v is "image" | "glb" => v === "image" || v === "glb";
const assetUrl = (data: HardwareData) => data.asset_id ? assets + "/" + data.asset_id : "";
const webUrl = (book: Book, id?: string) => site + "/tutorials?book=" + encodeURIComponent(book.slug) + (id ? "&hardware=" + id : "");

function fields({ name, subtitle, description, visual, asset_id, parts, specs, links, sort_order, design }: HardwareData): HardwareData {
  return { name, subtitle, description, visual, asset_id, parts, specs, links, sort_order, design };
}

type Kind = HardwareDesign["kind"];
const kindLabels = { board: "电路板", motor: "电机", camera: "摄像头", component: "元器件", other: "仅图鉴" };
const kinds = Object.keys(kindLabels) as Kind[];
function blankDesign(kind: Kind): HardwareDesign {
  return { kind, role: kind === "other" ? "" : kind === "component" ? "芯片" : kindLabels[kind], interfaces: [], components: [] };
}

function validLink(link: HardwareLink) {
  const url = link.url.trim();
  if (!link.label.trim() || /[\s\\\x00-\x1f]/.test(url) || !/^(?:https:\/\/|\/(?!\/))/i.test(url)) return false;
  try {
    const parsed = new URL(url, location.origin);
    return !parsed.username && !parsed.password;
  } catch { return false; }
}

function Links({ links, change, part }: {
  links: HardwareLink[]; change: (links: HardwareLink[]) => void; part?: boolean;
}) {
  const pages = usePublishedPages();
  const options = (pages.data ?? []).map(page => ({
    label: page.title.slice(0, 100),
    url: ({ workflow: "/tutorials/", process: "/process/", issue: "/issues/" })[page.type] + encodeURIComponent(page.slug),
  })).filter(item => !links.some(link => link.url === item.url));
  return (
    <section className="hwb-block">
      <div className="hwb-row">
        <h3><Link2 size={16} />{part ? "相关实验与资料" : "参考资料"}</h3>
        <button className="btn btn-sm" disabled={links.length >= 30} onClick={() => change([...links, { label: "", url: "" }])}>
          <Plus size={14} /> 添加链接
        </button>
      </div>
      <select aria-label="关联已发布的内容" className="input" value="" disabled={!options.length || links.length >= 30}
        onChange={e => {
          const option = options.find(o => o.url === e.target.value);
          if (option) change([...links, option]);
        }}>
        <option value="">{pages.isError ? "站内内容读取失败，可手动添加链接" : pages.isPending ? "正在读取内容…" :
          options.length ? "关联已发布的教程、笔记或问题…" : "暂无更多可关联的内容"}</option>
        {options.map(o => <option key={o.url} value={o.url}>{o.label}</option>)}
      </select>
      {links.map((link, i) => <div key={i} className="hwb-pair">
        <ExpandableField aria-label={"链接名称 " + (i + 1)} maxLength={100} placeholder="链接名称" value={link.label}
          onChange={e => change(links.map((r, j) => i === j ? { ...r, label: e.target.value } : r))} />
        <ExpandableField aria-label={"链接地址 " + (i + 1)} maxLength={2048} placeholder="https:// 或站内路径 /…" value={link.url}
          onChange={e => change(links.map((r, j) => i === j ? { ...r, url: e.target.value } : r))} />
        <button className="btn btn-ghost" aria-label={"移除链接 " + (i + 1)}
          onClick={() => change(links.filter((_, j) => i !== j))}><X size={15} /></button>
      </div>)}
    </section>
  );
}

function General({ data: d, edit, upload }: {
  data: HardwareData; edit: Edit; upload: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const glb = d.visual === "glb";
  function choose(visual: Visual) {
    if (visual === d.visual) return;
    const blank = { name: "", subtitle: "", description: "", specs: [], links: [], parts: [] };
    const before = custom(d.visual) ? blank : boardPresets[d.visual];
    const next = custom(visual) ? blank : boardPresets[visual];
    const sameParts = replaceEqualDeep(before.parts, d.parts) === before.parts;
    const resetsParts = !custom(visual) && d.parts.length && !sameParts;
    const incompatible = d.design && d.design.kind !== "other" &&
      (visual === "quadcopter" || !custom(visual) && d.design.kind !== "board");
    if (incompatible && !confirm("此素材与装配类型不符。切换将清除装配参数与板载元件，继续吗？")) return;
    if ((resetsParts || d.asset_id) && !confirm(resetsParts
      ? "切换到内置模型会用示例部件替换当前标注，并移除素材引用。继续吗？"
      : "切换后将移除素材引用。继续吗？")) return;
    // Replace preset defaults while retaining the writer's own text and rows.
    edit({
      visual, asset_id: null,
      design: visual === "quadcopter" ? null : custom(visual) ? d.design
        : !incompatible && d.design ? d.design : { ...blankDesign("board"), role: "开发板" },
      name: d.name === before.name ? next.name : d.name,
      subtitle: d.subtitle === before.subtitle ? next.subtitle : d.subtitle,
      description: d.description === before.description ? next.description : d.description,
      specs: replaceEqualDeep(before.specs, d.specs) === before.specs ? next.specs : d.specs,
      links: replaceEqualDeep(before.links, d.links) === before.links ? next.links : d.links,
      parts: custom(visual) && !sameParts ? d.parts : next.parts,
    });
  }
  return <>
    <div className="form-group">
      <span className="form-label">展示素材</span>
      <div className="hwb-choices" role="group" aria-label="展示素材">
        {(Object.keys(visuals) as Visual[]).map(v => {
          const Icon = v === "image" ? Image : v === "glb" ? Box : v === "quadcopter" ? Drone : Cpu;
          return <button key={v} aria-pressed={d.visual === v} onClick={() => choose(v)}>
            <Icon size={18} />{visuals[v]}{d.visual === v && <Check size={15} />}
          </button>;
        })}
      </div>
      {custom(d.visual) ? <div className="hwb-upload">
        <input type="file" ref={input} hidden aria-label="上传素材文件"
          accept={glb ? ".glb,model/gltf-binary" : "image/jpeg,image/png,image/webp"} onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) upload(file);
          }} />
        {!glb && d.asset_id && <img src={assetUrl(d)} alt="已上传的硬件" />}
        <button className="btn btn-sm" onClick={() => input.current?.click()}>
          <Upload size={14} /> {d.asset_id ? "替换" : "上传"}{glb ? "模型" : "图片"}
        </button>
        {d.asset_id && <a className="small" href={assetUrl(d)} target="_blank" rel="noreferrer">
          {glb ? "下载模型" : "查看原图"} ↗</a>}
        <small className="form-hint">{glb
          ? "GLB 2.0 静态模型，最大 20 MiB。请内嵌贴图，不含动画、外链或压缩插件。"
          : "支持 JPG、PNG 和 WebP，最大 10 MiB。"}</small>
      </div> : <small className="form-hint">内置模型自带六个部件和对应标注，可直接修改说明。</small>}
    </div>
    <div className="hwb-basics">
      <label className="form-group">
        <span className="form-label">硬件名称 *</span>
        <ExpandableField value={d.name} required maxLength={150} placeholder="输入型号或名称" onChange={e => edit({ name: e.target.value })} />
      </label>
      <label className="form-group">
        <span className="form-label">排序值，越小越靠前</span>
        <input className="input" type="number" value={Number.isFinite(d.sort_order) ? d.sort_order : ""}
          min={-2147483648} max={2147483647} step={1} onChange={e => edit({ sort_order: e.target.valueAsNumber })} />
      </label>
    </div>
    <label className="form-group">
      <span className="form-label">副标题</span>
      <ExpandableField value={d.subtitle} maxLength={200} placeholder="一句话介绍这款硬件适合做什么"
        onChange={e => edit({ subtitle: e.target.value })} />
    </label>
    <label className="form-group">
      <span className="form-label">详细介绍</span>
      <ExpandableField rows={5} value={d.description} maxLength={20000} placeholder="使用场景、学习建议或版本差异…"
        onChange={e => edit({ description: e.target.value })} />
    </label>
  </>;
}

function Specs({ data: d, edit }: { data: HardwareData; edit: Edit }) {
  return <>
    <section className="hwb-block">
      <div className="hwb-row">
        <h3><Table2 size={16} /> 硬件参数</h3>
        <button className="btn btn-sm" disabled={d.specs.length >= 50}
          onClick={() => edit({ specs: [...d.specs, { label: "", value: "" }] })}>
          <Plus size={14} /> 添加参数
        </button>
      </div>
      {d.specs.map((spec, i) => <div key={i} className="hwb-pair">
        <ExpandableField aria-label={"参数名 " + (i + 1)} maxLength={100} placeholder="参数名，例如 主控" value={spec.label}
          onChange={e => edit({ specs: d.specs.map((r, j) => i === j ? { ...r, label: e.target.value } : r) })} />
        <ExpandableField aria-label={"参数值 " + (i + 1)} maxLength={500} placeholder="取值和单位" value={spec.value}
          onChange={e => edit({ specs: d.specs.map((r, j) => i === j ? { ...r, value: e.target.value } : r) })} />
        <button className="btn btn-ghost" aria-label={"删除参数 " + (i + 1)}
          onClick={() => edit({ specs: d.specs.filter((_, j) => i !== j) })}><X size={15} /></button>
      </div>)}
    </section>
    <Links links={d.links} change={links => edit({ links })} />
  </>;
}

function Parts({ data: d, edit, index, select, place }: {
  data: HardwareData; edit: Edit; index: number; select: (i: number) => void; place: () => void;
}) {
  const { parts, visual } = d;
  const item = parts[index];
  function update(patch: Partial<HardwarePart>) {
    edit({ parts: parts.map((p, i) => i === index ? { ...p, ...patch } : p) });
  }
  function add() {
    const initial: HardwarePart = {
      name: "", icon: "other", summary: "", detail: "", links: [],
      x: parts.length < 3 ? 30 : 70, y: 25 + (parts.length % 3) * 25,
    };
    edit({ parts: [...parts, custom(visual) ? initial : boardPresets[visual].parts[parts.length]] });
    select(parts.length);
  }
  function move(to: number) {
    const reordered = [...parts];
    reordered.splice(to, 0, ...reordered.splice(index, 1));
    edit({ parts: reordered });
    select(to);
  }
  return <div className="hwb-parts">
    <nav aria-label="部件列表">
      <div className="hwb-row">
        <h3>部件 {parts.length} / 6</h3>
        {parts.length < 6 && <button className="btn btn-sm" onClick={add}><Plus size={14} />添加部件</button>}
      </div>
      {parts.map((p, i) => <button key={i} className="hwb-part" aria-current={i === index} onClick={() => select(i)}>
        <span>{i + 1}</span><PartArt icon={p.icon} />{p.name || "待命名部件"}
      </button>)}
      <small className="form-hint">{custom(visual) ? "选择部件后，可以直接在预览上点击定位。" :
        "编号对应固定的模型位置。如需减少标注，请从最后一个部件开始移除。"}</small>
    </nav>
    {!item ? <EmptyState title="添加第一个部件" description="写下它的用途，再在素材上标出位置。" /> :
      <div key={index} className="hwb-part-fields">
        <div className="hwb-row">
          <h3>编辑部件 {index + 1}</h3>
          <div className="hwb-inline">
            {custom(visual) && <>
              <button className="btn btn-sm" aria-label="部件上移" disabled={!index} onClick={() => move(index - 1)}><ArrowUp size={14} /></button>
              <button className="btn btn-sm" aria-label="部件下移" disabled={index === parts.length - 1}
                onClick={() => move(index + 1)}><ArrowDown size={14} /></button>
            </>}
            {(custom(visual) || index === parts.length - 1) &&
              <button className="btn btn-sm btn-danger" onClick={() => {
                if (item.name && !confirm("移除「" + item.name + "」及相关资料？")) return;
                edit({ parts: parts.filter((_, i) => i !== index) });
                select(Math.max(0, Math.min(index, parts.length - 2)));
              }}><Trash2 size={14} /> 移除</button>}
          </div>
        </div>
        <div className="hwb-basics">
          <label className="form-group">
            <span className="form-label">部件名称 *</span>
            <ExpandableField required value={item.name} maxLength={150} placeholder="例如，USB 接口" onChange={e => update({ name: e.target.value })} />
          </label>
          <label className="form-group">
            <span className="form-label">图标</span>
            <select className="input" value={item.icon} onChange={e => update({ icon: e.target.value as HardwarePart["icon"] })}>
              {Object.entries(icons).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div>
        {custom(visual) && <div className="hwb-position">
          <div className="hwb-inline">
            {(["x", "y"] as const).map(axis => <label key={axis}>{axis.toUpperCase()} %
              <input className="input" type="number" min={0} max={100} step="any"
                value={Number.isFinite(item[axis]) ? item[axis] : ""}
                onChange={e => update({ [axis]: e.target.valueAsNumber })} />
            </label>)}
            <button className="btn btn-sm" disabled={!d.asset_id} onClick={place}><Crosshair size={15} /> 点击定位</button>
          </div>
          <small className="form-hint">{!d.asset_id ? "先在基本信息上传素材，即可点击定位。" :
            visual === "glb" ? "位置以模型复位时的画面为准。" : "从图片左上角开始，坐标范围 0 到 100。"}</small>
        </div>}
        <label className="form-group">
          <span className="form-label">卡片简介</span>
          <ExpandableField rows={2} maxLength={500} value={item.summary} placeholder="简要说明这个部件的作用"
            onChange={e => update({ summary: e.target.value })} />
        </label>
        <label className="form-group">
          <span className="form-label">部件详情</span>
          <ExpandableField rows={4} maxLength={10000} value={item.detail} placeholder="点击部件后可阅读的详细说明"
            onChange={e => update({ detail: e.target.value })} />
        </label>
        <Links links={item.links} change={links => update({ links })} part />
      </div>}
  </div>;
}

const designFields = {
  voltage_min: "最低电压 · V", voltage_max: "最高电压 · V", current_a: "峰值需求电流 · A", weight_g: "重量 · g",
  width_mm: "宽度 · mm", length_mm: "长度 · mm", height_mm: "高度 · mm", mount_mm: "安装孔距 · mm",
};
const componentFields = {
  x: "中心 X · %", y: "中心 Y · %", rotation: "顺时针旋转 · °",
  width_mm: "宽度 · mm", length_mm: "长度 · mm", height_mm: "高度 · mm",
};
const interfaces = (d: HardwareDesign) => d.interfaces.map(s => s.trim()).filter(Boolean);
function designError(d: HardwareDesign) {
  for (const key of Object.keys(designFields) as (keyof typeof designFields)[]) {
    const value = d[key];
    const max = key === "weight_g" ? 1_000_000 : 10_000;
    if (value != null && (!Number.isFinite(value) || value < 0 || value > max || value === 0 && key !== "voltage_min")) {
      return designFields[key] + " 超出范围，请输入" + (key === "voltage_min" ? "非负数" : "正数") + "，最大 " + max + "。";
    }
  }
  if (d.voltage_min != null && d.voltage_max != null && d.voltage_min > d.voltage_max) return "最低电压不得超过最高电压。";
  const ports = interfaces(d);
  if (ports.length > 24 || ports.some(p => p.length > 100)) return "最多填写 24 种接口，每个接口名称最多 100 字。";
  if (new Set(ports.map(p => p.toLowerCase())).size !== ports.length) return "接口名称不可重复。";
  const refs = new Set<string>();
  for (const [index, p] of d.components.entries()) {
    const ref = p.ref.trim().toUpperCase();
    if (!ref || !p.name.trim()) return "第 " + (index + 1) + " 个元件需要位号和名称。";
    if (refs.has(ref)) return "位号 " + ref + " 重复，请修改。";
    refs.add(ref);
    if (![p.width_mm, p.length_mm, p.height_mm].every(n => n > 0 && n <= 10_000)) return ref + " 的尺寸应大于 0 且不超过 10000 mm。";
    if (![p.x, p.y].every(n => n >= 0 && n <= 100)) return ref + " 的中心坐标须在 0 到 100 之间。";
    if (!Number.isFinite(p.rotation) || Math.abs(p.rotation) > 360) return ref + " 的旋转范围为 -360° 到 360°。";
  }
}

function nextRef(parts: HardwareComponent[], prefix: string) {
  let n = 1;
  while (parts.some(p => p.ref.trim().toUpperCase() === prefix + n)) n++;
  return prefix + n;
}

function DesignPreview({ draft, design, index, select }: {
  draft: HardwareData; design: HardwareDesign; index?: number; select?: (index: number) => void;
}) {
  const [exploded, setExploded] = useState(false);
  const { name, visual, asset_id } = draft;
  const { kind, role, width_mm, length_mm, height_mm, mount_mm, components } = design;
  const selected = index == null ? undefined : components[index];
  const error = !name.trim() ? "填写硬件名称后即可预览。" : designError(design);
  // Electrical ratings and descriptive text have no effect on geometry.
  const lines = useDeferredValue(useMemo(() => error ? [] : [{
    item: { id: "preview", name, visual, asset_id, subtitle: "", description: "", sort_order: 0,
      specs: [], parts: [], links: [],
      design: { kind, role, components, width_mm, length_mm, height_mm, mount_mm, interfaces: [] } },
    quantity: 1, x: 0, y: 0, z: 0, rotation: 0,
  }], [error, name, visual, asset_id, kind, role, components, width_mm, length_mm, height_mm, mount_mm]));
  return <div className="hwb-model">
    <div className="hwb-row">
      <h3><Box size={16} /> 装配模型</h3>
      {!!components.length && <button className="btn btn-sm" disabled={!!error}
        aria-pressed={exploded} onClick={() => setExploded(!exploded)}>
        <Layers size={14} /> {exploded ? "合拢元件" : "分解元件"}
      </button>}
    </div>
    <div className="hwb-render">
      {error ? <div className="hwb-wait" role="status">{error}</div> :
        <Suspense fallback={<LoadingState text="正在加载三维预览…" />}>
          <AssemblyView lines={lines} selected={selected ? "preview" : null} selectedRef={selected?.ref}
            exploded={!!components.length && exploded}
            onSelect={(_, ref) => {
              const i = components.findIndex(c => c.ref === ref);
              if (i >= 0) select?.(i);
            }} />
        </Suspense>}
    </div>
    <small className="form-hint">{selected && <strong>{selected.ref} · {selected.name}　</strong>}
      {width_mm && length_mm && height_mm ? "单位为 mm。" : "缺少的尺寸仅按示意比例显示。"}
      {!!components.length && "按元器件清单建模，点选即可编辑。"}
    </small>
  </div>;
}

function BoardLayout({ draft, design, items, change }: {
  draft: HardwareData; design: HardwareDesign; items: HardwareItem[]; change: (parts: HardwareComponent[]) => void;
}) {
  const [index, setIndex] = useState(0);
  const drag = useRef<{ id: number; left: number; top: number; x: number; y: number } | null>(null);
  const parts = design.components;
  const current = parts[index];
  const size = (n?: number | null, fallback = 36) => n && n > 0 ? n : fallback;
  const width = size(design.width_mm), length = size(design.length_mm);
  const templates = useMemo(() => items.flatMap(item => {
    const d = item.design;
    if (!d) return [];
    if (d.kind === "component") {
      const shape = (Object.keys(shapes) as HardwareComponent["shape"][]).find(s => shapes[s] === d.role) ?? "chip";
      return [{ label: item.name, part: {
        shape, name: item.name, ref: "U", value: d.role, x: 50, y: 50, rotation: 0,
        width_mm: size(d.width_mm, 4), length_mm: size(d.length_mm, 4), height_mm: size(d.height_mm, 1),
      } }];
    }
    return d.components.map(part => ({ label: item.name + " · " + part.ref + " " + part.name, part }));
  }), [items]);
  function update(i: number, patch: Partial<HardwareComponent>) {
    change(parts.map((p, n) => i === n ? { ...p, ...patch } : p));
  }
  function add(source?: HardwareComponent) {
    const prefix = source?.ref.trim().replace(/\d+$/, "").toUpperCase().slice(0, 30) || "U";
    const x = source ? (source.x + 12) % 100 : 15 + 10 * (parts.length % 8);
    const y = source ? (source.y + 10) % 100 : 15 + 10 * Math.floor(parts.length / 8);
    change([...parts, {
      shape: "chip", name: "芯片", value: "", width_mm: 4, length_mm: 4, height_mm: 1, rotation: 0,
      ...source, ref: nextRef(parts, prefix), x: +x.toFixed(2), y: +y.toFixed(2),
    }]);
    setIndex(parts.length);
  }
  function place(e: React.PointerEvent<HTMLDivElement>, i: number, dragging = false) {
    if (!parts[i] || e.currentTarget.closest("fieldset:disabled")) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const percent = (n: number) => +Math.min(100, Math.max(0, n * 100)).toFixed(2);
    const start = dragging ? drag.current : null;
    if (start && (start.id !== e.pointerId || Math.hypot(e.clientX - start.left, e.clientY - start.top) < 3)) return;
    const x = percent((e.clientX - (start?.left ?? bounds.left)) / bounds.width + (start?.x ?? 0) / 100);
    const y = percent((e.clientY - (start?.top ?? bounds.top)) / bounds.height + (start?.y ?? 0) / 100);
    if (parts[i].x !== x || parts[i].y !== y) update(i, { x, y });
  }
  const aspect = Math.min(3, Math.max(1 / 3, width / length));
  const warnings = designError(design) ? [] : footprintWarnings(design);
  return <section className="hwb-block">
    <div className="hwb-row">
      <h3><CircuitBoard size={17} /> 板载元器件 · {parts.length} / 64</h3>
      <div className="hwb-inline">
        {!!templates.length && <select className="input hwb-reuse" disabled={parts.length >= 64}
          aria-label="从本书复制元器件" value="" onChange={e => add(templates[+e.target.value].part)}>
          <option disabled value="">从本书复制元器件…</option>
          {templates.map((t, i) => <option value={i} key={i}>{t.label}</option>)}
        </select>}
        <button className="btn btn-sm" disabled={parts.length >= 64} onClick={() => add()}><Plus size={14} /> 添加元件</button>
      </div>
    </div>
    <small className="form-hint">元器件随板保存，复制后独立编辑。点击空白处定位选中项，也可以拖动位号，或输入百分比坐标。</small>
    {!!warnings.length && <AlertBanner kind="warning" message={warnings.join("，") + "。请核对俯视布局。"} />}
    <div className="hwb-layout">
      <div className="hwb-top">
        <span>俯视 · {design.width_mm && design.length_mm ? width + " × " + length + " mm" : "待补尺寸"}</span>
        <div className="hwb-pcb" aria-label="元器件布局"
          style={{ aspectRatio: aspect, maxWidth: 310 * aspect }}
          onPointerDown={e => {
            if (e.target === e.currentTarget && e.button === 0) place(e, index);
          }}
          onPointerMove={e => {
            const target = e.target as HTMLElement;
            if (target.hasPointerCapture(e.pointerId) && target.dataset.part != null) place(e, +target.dataset.part, true);
          }}>
          {parts.map((p, i) => <button key={i} data-part={i}
            title={p.ref + " · " + p.name} aria-label={"选择元件 " + p.ref} aria-pressed={i === index}
            onPointerDown={e => {
              if (e.button !== 0) return;
              drag.current = { id: e.pointerId, left: e.clientX, top: e.clientY, x: p.x || 0, y: p.y || 0 };
              e.currentTarget.setPointerCapture(e.pointerId);
              setIndex(i);
            }} onClick={() => setIndex(i)}
            style={{ left: (p.x || 0) + "%", top: (p.y || 0) + "%",
              width: Math.min(100, size(p.width_mm, 1) / width * 100) + "%",
              height: Math.min(100, size(p.length_mm, 1) / length * 100) + "%",
              transform: "translate(-50%,-50%) rotate(" + (p.rotation || 0) + "deg)" }}>
            <span style={{ transform: "rotate(" + -(p.rotation || 0) + "deg)" }}>{p.ref || "?"}</span>
          </button>)}
        </div>
        <small>左上角为原点 · X 向右，Y 向下</small>
      </div>
      <DesignPreview draft={draft} design={design} index={index} select={setIndex} />
    </div>
      {current ? <div className="hwb-fields">
        <div className="hwb-row">
          <select className="input hwb-reuse" aria-label="编辑板载元器件" value={index} onChange={e => setIndex(+e.target.value)}>
            {parts.map((p, i) => <option key={i} value={i}>{p.ref || "?"} · {p.name || "待命名"}</option>)}
          </select>
          <div className="hwb-inline">
            <button className="btn btn-sm" disabled={parts.length >= 64} onClick={() => add(current)}><Copy size={14} /> 复制</button>
            <button className="btn btn-sm btn-danger" onClick={() => {
              if (!confirm("移除元件「" + current.ref + " " + current.name + "」？")) return;
              change(parts.filter((_, i) => i !== index));
              setIndex(Math.max(0, Math.min(index, parts.length - 2)));
            }}><Trash2 size={14} /> 移除</button>
          </div>
        </div>
        <div className="hwb-param-grid hwb-component">
          <label className="form-group">
            <span className="form-label">位号 *</span>
            <ExpandableField value={current.ref} maxLength={32} onChange={e => update(index, { ref: e.target.value })} />
          </label>
          <label className="form-group">
            <span className="form-label">外形</span>
            <select className="input" value={current.shape} onChange={e => {
              const shape = e.target.value as HardwareComponent["shape"];
              update(index, { shape, name: current.name === shapes[current.shape] ? shapes[shape] : current.name });
            }}>
              {Object.entries(shapes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="form-group hwb-unit-name">
            <span className="form-label">元件名称 *</span>
            <ExpandableField value={current.name} maxLength={150} onChange={e => update(index, { name: e.target.value })} />
          </label>
          <label className="form-group hwb-unit-value">
            <span className="form-label">型号或标称值</span>
            <ExpandableField value={current.value} maxLength={150} onChange={e => update(index, { value: e.target.value })} />
          </label>
          {(Object.keys(componentFields) as (keyof typeof componentFields)[]).map(key =>
            <label key={key} className="form-group">
              <span className="form-label">{componentFields[key]}</span>
              <input type="number" className="input" min={key === "rotation" ? -360 : 0} step="any"
                max={key === "rotation" ? 360 : key === "x" || key === "y" ? 100 : 10_000}
                value={Number.isFinite(current[key]) ? current[key] : ""}
                onChange={e => update(index, { [key]: e.target.valueAsNumber })} />
            </label>)}
        </div>
      </div> : <EmptyState title="这是一块空板" description="先添加第一颗元件，再设置外形、尺寸和位置。" />}
  </section>;
}

function DesignEditor({ draft, edit, items }: { draft: HardwareData; edit: Edit; items: HardwareItem[] }) {
  const design = draft.design ?? blankDesign(draft.visual === "quadcopter" || custom(draft.visual) ? "other" : "board");
  const set = (change: Partial<HardwareDesign>) => edit({ design: { ...design, ...change } });
  if (draft.visual === "quadcopter") return <EmptyState title="整机只用于图鉴展示"
    description="请在硬件书中分别添加电路板、电机或摄像头，通过清单进行装配。" />;
  function switchKind(kind: Kind) {
    if (design.kind === kind) return;
    if (design.kind !== "other" && !confirm("切换类型将清空装配参数和板载元件，继续吗？")) return;
    edit({ design: blankDesign(kind) });
  }
  return <>
    <section className="hwb-block hwb-design">
      <div className="hwb-row">
        <h3><CircuitBoard size={17} /> 装配设计</h3>
        <StatusBadge tone="accent">仅管理端</StatusBadge>
      </div>
      <small className="form-hint">保存草稿即可用于组装，无需发布或上传展示图。这里只填写可核对的参数，未知项留空。公开图鉴中的参数在「参数与资料」填写。</small>
      <div className="hwb-choices" role="group" aria-label="装配类型">
        {kinds.filter(k => custom(draft.visual) || k === "board" || k === "other").map(k =>
          <button key={k} aria-pressed={design.kind === k} onClick={() => switchKind(k)}>
            {kindLabels[k]}{design.kind === k && <Check size={15} />}
          </button>)}
      </div>
      {design.kind !== "other" && <div className={design.kind === "board" ? "hwb-block" : "hwb-config"}>
        <div className="hwb-param-grid">
          <label className="form-group hwb-wide">
            <span className="form-label">硬件名称 *</span>
            <ExpandableField value={draft.name} required maxLength={150} placeholder="输入型号或名称"
              onChange={e => edit({ name: e.target.value })} />
          </label>
          <label className="form-group hwb-wide">
            <span className="form-label">{design.kind === "component" ? "元器件外形" : "用途 · 同类替换时对照"}</span>
            {design.kind === "component" ? <select className="input" value={design.role}
              onChange={e => set({ role: e.target.value })}>
              {Object.values(shapes).map(shape => <option key={shape} value={shape}>{shape}</option>)}
            </select> : <ExpandableField maxLength={100} placeholder="如飞控板、扩展板、摄像头" value={design.role}
              onChange={e => set({ role: e.target.value })} />}
          </label>
          {(Object.keys(designFields) as (keyof typeof designFields)[]).map(key => <label key={key} className="form-group">
            <span className="form-label">{key === "height_mm" && design.kind === "board" ? "板厚 · mm" : designFields[key]}</span>
            <input className="input" type="number" min={0} step="any" max={key === "weight_g" ? 1_000_000 : 10_000}
              value={design[key] ?? ""} placeholder="未填写"
              onChange={e => set({ [key]: e.target.value === "" ? null : e.target.valueAsNumber })} />
          </label>)}
          <label className="form-group hwb-full">
            <span className="form-label">接口与协议 · 用逗号分开</span>
            <ExpandableField placeholder="USB, UART, I²C" value={design.interfaces.join(",")}
              onChange={e => set({ interfaces: e.target.value.split(/[,，]/) })} />
          </label>
        </div>
        {design.kind !== "board" && <DesignPreview draft={draft} design={design} />}
      </div>}
      {design.kind === "component" && <small className="form-hint">元器件可复制到本书任一电路板，不能直接加入整机清单。</small>}
    </section>
    {design.kind === "board" && <BoardLayout draft={draft} design={design} items={items} change={components => set({ components })} />}
  </>;
}

function Editor({ book, initial, duplicate, order, apiPath, back, refresh, items, kind, openDesign }: {
  book: Book; initial?: HardwareItem; duplicate?: HardwareItem; order: number;
  items: HardwareItem[]; kind?: Kind; openDesign: boolean;
  apiPath: string; back: string; refresh: (item: HardwareItem | null) => void;
}) {
  const [base, setBase] = useState(initial);
  const [data, setData] = useState<HardwareData>(() => initial ? fields(initial) : duplicate
    ? { ...fields(duplicate), name: duplicate.name.slice(0, 144) + "（副本）", sort_order: order }
    : kind ? { name: "", subtitle: "", description: "", visual: "image", parts: [], links: [], specs: [],
      asset_id: null, sort_order: order, design: blankDesign(kind) }
    : { ...boardPresets.esp32, visual: "esp32", asset_id: null, sort_order: order });
  const [dirty, setDirty] = useState(!!duplicate);
  const [tab, setTab] = useState<Tab>(kind || openDesign ? "design" : "basic");
  const [part, setPart] = useState(0);
  const [placing, setPlacing] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<Notice>();
  const cache = useQueryClient();
  const live = base?.status === "published";
  const hasMedia = !custom(data.visual) || !!data.asset_id;
  useEditorGuard(dirty, !!busy);

  function chooseTab(next: Tab, place = false) {
    setTab(next);
    setPlacing(place);
    window.scrollTo({ top: 0 });
  }
  const edit: Edit = patch => {
    if (patch.visual) setPart(0);
    setData(prev => ({ ...prev, ...patch }));
    setDirty(true);
    setNotice(undefined);
  };
  function error(text: string, section = tab) {
    setNotice({ kind: "error", text });
    chooseTab(section);
  }

  async function upload(file: File) {
    const glb = data.visual === "glb";
    const max = glb ? 20 : 10;
    if (file.size > max * 1024 * 1024) return error("文件大小不能超过 " + max + " MiB。");
    if (glb ? !/\.glb$/i.test(file.name) : !/\.(png|jpe?g|webp)$/i.test(file.name)) {
      return error(glb ? "请上传 GLB 模型。" : "请上传 JPG、PNG 或 WebP 图片。");
    }
    setBusy("正在上传…");
    setNotice(undefined);
    try {
      const body = new FormData();
      body.append("file", file);
      const asset = await api<{ id: string }>(assets, { method: "POST", body });
      edit({ asset_id: asset.id });
      void cache.invalidateQueries({ queryKey: ["admin", "assets"] });
      setNotice({ kind: "success", text: "素材上传成功。请在「部件标注」中核对位置，再保存草稿。" });
    } catch (err) { error(getErrorMessage(err, "请检查文件格式和大小。")); }
    finally { setBusy(""); }
  }

  function apply(item: HardwareItem, feedback: Notice) {
    setData(fields(item));
    setBase(item);
    setDirty(false);
    setNotice(feedback);
    refresh(item);
    window.scrollTo({ top: 0 });
  }

  async function save(publish: boolean) {
    if (busy) return;
    if (!data.name.trim()) return error("请输入硬件名称。", tab === "design" && data.design?.kind !== "other" ? "design" : "basic");
    const invalidDesign = data.design && designError(data.design);
    if (invalidDesign) return error(invalidDesign, "design");
    if (!Number.isInteger(data.sort_order) || data.sort_order < -2147483648 || data.sort_order > 2147483647) {
      return error("请填写有效的整数排序值。", "basic");
    }
    if (publish && !hasMedia) return error("发布前请先上传素材。", "basic");
    if (publish && !data.parts.length) return error("发布前请至少添加一个部件。", "parts");
    for (const [i, p] of data.parts.entries()) {
      const issue = !p.name.trim() ? "名称不能为空" :
        [p.x, p.y].some(n => !Number.isFinite(n) || n < 0 || n > 100) ? "坐标必须在 0 到 100 之间" :
        !p.links.every(validLink) ? "资料需填写名称和 HTTPS 网址或站内路径" : "";
      if (issue) {
        setPart(i);
        return error("部件 " + (i + 1) + " 的" + issue + "。", "parts");
      }
    }
    if (data.specs.some(row => !row.label.trim() || !row.value.trim())) return error("请填写完整的参数名和取值。", "specs");
    if (!data.links.every(validLink)) return error("请完善参考资料名称和有效的 HTTPS 网址或站内路径。", "specs");
    const trimUrl = (r: HardwareLink) => ({ ...r, url: r.url.trim() });
    const payload: HardwareData = {
      ...fields(data), links: data.links.map(trimUrl),
      design: data.design ? { ...data.design, interfaces: interfaces(data.design) } : undefined,
      parts: data.parts.map(p => ({ ...p, links: p.links.map(trimUrl) })),
    };
    setBusy(publish ? "正在发布…" : "正在保存…");
    setNotice(undefined);
    let saved = base;
    try {
      if (!base || dirty) {
        saved = base ? await apiJson<HardwareItem>(apiPath + "/" + base.id, "PUT", { ...payload, expected_version: base.version })
          : await apiJson<HardwareItem>(apiPath, "POST", payload);
      }
      if (!saved) return;
      if (publish) saved = await apiJson<HardwareItem>(apiPath + "/" + saved.id + "/publish", "POST", { expected_version: saved.version });
      apply(saved, { kind: "success", text: publish ? book.visible ? "硬件已发布，可在展示页查看。" :
        "硬件已发布。本书已隐藏，公开书籍后读者才可查看。" :
        saved.design && ["board", "motor", "camera"].includes(saved.design.kind)
          ? "草稿已保存，无人机组装将读取本次参数。图鉴内容需单独发布。"
          : live ? "修改已保存，发布后才会更新展示页。" : "草稿已保存。" });
    } catch (err) {
      const reason = getErrorMessage(err, "保存失败，请核对字段。");
      if (saved && saved !== base) apply(saved, { kind: "error", text: "草稿已保存，但发布失败。" + reason });
      else error(reason);
    } finally { setBusy(""); }
  }

  async function remove() {
    if (!base || dirty || busy) return;
    if (!confirm(live ? "从展示端下架「" + base.name + "」？草稿将保留。" :
      "永久删除「" + base.name + "」及其全部部件？")) return;
    const path = apiPath + "/" + base.id;
    setBusy(live ? "正在下架…" : "正在删除…");
    try {
      if (live) {
        const item = await apiJson<HardwareItem>(path + "/unpublish", "POST", { expected_version: base.version });
        apply(item, { kind: "success", text: "已下架，草稿仍保留。" });
      } else {
        await api(path + "?expected_version=" + base.version, { method: "DELETE" });
        refresh(null);
      }
    } catch (err) { error(getErrorMessage(err)); }
    finally { setBusy(""); }
  }

  function position(x: number, y: number) {
    edit({ parts: data.parts.map((p, i) => i === part ? { ...p, x: +x.toFixed(2), y: +y.toFixed(2) } : p) });
    chooseTab("parts");
    setNotice({ kind: "success", text: "部件 " + (part + 1) + " 的位置已更新，保存后生效。" });
  }

  return <div className="hwb-editor">
    <Link className="library-back" to={back}><ArrowLeft size={15} /> 返回《{book.name}》</Link>
    <PageHeader title={data.name || (base ? "编辑硬件" : "新增硬件")}
      subtitle={dirty ? "有未保存的修改" : !base ? kind ? "填写名称与已知参数，在本书中保存为草稿。" : "选择内置模型，或上传自己的图片和模型。" :
        live ? base.has_changes ? "已发布，有待发布的修改" : "已发布" : "草稿"}
      actions={<>
        {live && book.visible && <a className="btn btn-sm" href={webUrl(book, base.id)} target="_blank" rel="noreferrer">
          展示页 <ArrowUpRight size={14} />
        </a>}
        <button className="btn btn-sm" disabled={!!busy || !!base && !dirty} onClick={() => save(false)}><Save size={14} /> 保存草稿</button>
        <button className="btn btn-primary btn-sm" disabled={!!busy || live && !dirty && !base.has_changes} onClick={() => save(true)}>
          <Check size={15} />{busy || (live ? "发布修改" : "发布硬件")}
        </button>
      </>} />
    {notice && <AlertBanner kind={notice.kind} message={notice.text} onClose={() => setNotice(undefined)} />}
    <fieldset className="hwb-body" disabled={!!busy}>
      <nav className="hwb-tabs" aria-label="硬件编辑">
        {tabs.map(([key, title, Icon]) => <button key={key} aria-current={tab === key} onClick={() => chooseTab(key)}>
          <Icon size={15} />{title}
        </button>)}
        <button aria-current={tab === "preview"} onClick={() => chooseTab("preview")}><Eye size={15} /> 图鉴预览</button>
      </nav>
      {tab === "preview" ? !hasMedia ?
        <EmptyState title="还没有公开展示素材"
          description={data.design && data.design.kind !== "other" ? "装配模型可在「装配设计」中查看，保存组装草稿无需上传素材。" : ""}
          action={<div className="hwb-inline">
            {data.design && data.design.kind !== "other" &&
              <button className="btn btn-sm" onClick={() => chooseTab("design")}>查看装配模型</button>}
            <button className="btn btn-sm" onClick={() => chooseTab("basic")}>上传展示素材</button>
          </div>} /> :
        <>
          {placing && <div className="hwb-row hwb-placement">
            <h3><Crosshair size={16} /> 点击画面，定位部件 {part + 1}「{data.parts[part]?.name || "待命名"}」</h3>
            <button className="btn btn-sm" onClick={() => chooseTab("parts")}>取消定位</button>
          </div>}
          <Suspense fallback={<LoadingState text="正在载入交互预览…" />}>
            <HardwareView item={{ ...data, links: data.links.filter(validLink),
              parts: data.parts.map(p => ({ ...p, links: p.links.filter(validLink) })) }}
              publicRoot={site} assetUrl={assetUrl(data)} placing={placing ? part : null} onPlace={position} />
          </Suspense>
        </> : <div className="panel hwb-form">
          {tab === "basic" && <General data={data} edit={edit} upload={upload} />}
          {tab === "parts" && <Parts data={data} edit={edit} index={part} select={setPart} place={() => chooseTab("preview", true)} />}
          {tab === "specs" && <Specs data={data} edit={edit} />}
          {tab === "design" && <DesignEditor draft={data} edit={edit} items={items} />}
          <div className="hwb-row hwb-bottom">
            {base && <button className="btn btn-sm btn-danger" disabled={dirty} title={dirty ? "请先保存修改" : undefined}
              onClick={remove}>{live ? "下架硬件" : "删除草稿"}</button>}
            {tab === "design" && !hasMedia ?
              <button className="btn btn-primary btn-sm" disabled={!!base && !dirty} onClick={() => save(false)}>
                <Save size={14} /> 保存草稿
              </button> :
              <button className="btn btn-sm" onClick={() => chooseTab(tab === "basic" ? "parts" : tab === "parts" ? "specs" : tab === "specs" ? "design" : "preview")}>
                {tab === "basic" ? "部件标注" : tab === "parts" ? "参数与资料" : tab === "specs" ? "装配设计" : "预览"}<ChevronRight size={14} />
              </button>}
          </div>
        </div>}
    </fieldset>
  </div>;
}

export default function HardwareBook({ book }: { book: Book }) {
  const [params, setParams] = useSearchParams();
  const cache = useQueryClient();
  const key = ["admin", "hardware", book.id];
  const url = "/api/v1/admin/books/" + book.id + "/hardware";
  const list = useQuery({ queryKey: key, queryFn: () => api<Catalog>(url) });
  const id = params.get("hardware");
  const topic = params.get("topic");
  const back = "/chapters?book=" + book.id + (topic ? "&topic=" + encodeURIComponent(topic) : "");
  const items = list.data?.items ?? [];
  const active = items.find(item => item.id === id);
  const source = items.find(item => item.id === params.get("from"));
  const kind = id === "new" && !source ? kinds.find(k => k !== "other" && k === params.get("kind")) : undefined;
  const live = items.filter(item => item.status === "published").length;

  useEffect(() => { window.scrollTo({ top: 0 }); }, [id]);

  function refresh(item: HardwareItem | null) {
    cache.setQueryData<Catalog>(key, previous => {
      const rest = (previous?.items ?? []).filter(row => row.id !== (item?.id || id));
      return { items: item ? [...rest, item].sort((a, b) => a.sort_order - b.sort_order) : rest };
    });
    void cache.invalidateQueries({ queryKey: key });
    void cache.invalidateQueries({ queryKey: ["admin", "books"] });
    void cache.invalidateQueries({ queryKey: catalogKey });
    // Other open assembly tabs fetch fresh, authenticated drafts. Do not broadcast hardware data.
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(catalogChannel);
      channel.postMessage("refresh");
      channel.close();
    }
    if (item?.id !== id) {
      const next = new URLSearchParams(params);
      next.delete("from");
      next.delete("kind");
      if (item && kind) next.set("tab", "design");
      if (!item) next.delete("tab");
      if (item) next.set("hardware", item.id);
      else next.delete("hardware");
      setParams(next, { replace: true });
    }
  }

  if (list.isPending) return <LoadingState text="正在读取硬件图鉴…" />;
  if (list.isError && !list.data) return <ErrorState message="读取硬件失败。" onRetry={() => void list.refetch()} />;
  if (id && id !== "new" && !active) return <EmptyState title="找不到该硬件" action={<Link className="btn" to={back}>返回硬件列表</Link>} />;
  if (id) return <Editor book={book} initial={active} duplicate={source} apiPath={url} items={items} kind={kind}
    openDesign={params.get("tab") === "design"}
    order={Math.min((items.at(-1)?.sort_order ?? 0) + 10, 2147483647)} back={back} refresh={refresh} />;
  return <section className="panel library-index hwb-catalog">
    <header>
      <h2><Cpu size={18} /> 硬件图鉴 <span>{items.length}</span></h2>
      {!!live && book.visible && <a href={webUrl(book)} target="_blank" rel="noreferrer">
        展示页 · {live} 款已发布 <ArrowUpRight size={14} />
      </a>}
    </header>
    <div className="hwb-add-design">
      <span><CircuitBoard size={16} /> 新增装配草稿</span>
      {kinds.filter(k => k !== "other").map(k => <Link key={k} className="btn btn-sm"
        to={back + "&hardware=new&kind=" + k}><Plus size={14} /> {kindLabels[k]}</Link>)}
    </div>
    {!items.length && <EmptyState title="添加第一款硬件" description="从开发板或四旋翼无人机开始，也可以为自己的图片与模型添加部件标注。"
      action={<Link className="btn btn-sm" to={back + "&hardware=new"}><Plus size={14} /> 选择素材</Link>} />}
    {items.map((item, i) => {
      const edit = back + "&hardware=" + item.id;
      const published = item.status === "published";
      return <div key={item.id} className="library-entry">
        <div className="library-entry-title">
          <span className="hwb-number">{String(i + 1).padStart(2, "0")}</span>
          <div>
            <Link to={edit}>{item.name}</Link>
            <small>{item.design && item.design.kind !== "other" ? kindLabels[item.design.kind] +
              (item.design.kind === "board" ? " · " + item.design.components.length + " 个板载元件" : "") + " · " : ""}
              {custom(item.visual) && !item.asset_id ? "未上传公开素材" : (visuals[item.visual] === item.name ? "内置模型" : visuals[item.visual]) +
              " · " + item.parts.length + " 个部件"} · 排序 {item.sort_order}</small>
          </div>
        </div>
        <div className="library-actions">
          <StatusBadge tone={!published ? "neutral" : item.has_changes ? "warn" : "ok"}>
            {!published ? "草稿" : item.has_changes ? "有未发布修改" : "已发布"}
          </StatusBadge>
          <Link className="btn btn-sm" to={edit}><Pencil size={14} /> 编辑</Link>
          {item.visual !== "quadcopter" && <Link className="btn btn-sm" to={edit + "&tab=design"}>
            <CircuitBoard size={14} /> 装配设计
          </Link>}
          <Link className="btn btn-sm btn-ghost" to={back + "&hardware=new&from=" + item.id} title="复用内容新建硬件">
            <Copy size={14} /> 复制
          </Link>
          {published && book.visible && <a className="btn btn-sm btn-ghost" aria-label={"查看「" + item.name + "」的已发布版本"}
            href={webUrl(book, item.id)} target="_blank" rel="noreferrer"><ArrowUpRight size={16} /></a>}
        </div>
      </div>;
    })}
  </section>;
}
