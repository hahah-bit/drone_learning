"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import {
  ArrowUpRight, ChevronLeft, ChevronRight, Crosshair, Fan, Layers, Maximize2, Minimize2, Minus,
  Move3d, Plus, RotateCcw, RotateCw, Scan, X,
} from "lucide-react";
import type { HardwareData, HardwareLink, HardwarePart } from "./index";
import type { mountBoard } from "./hardwareScene";
import { PartArt } from "./PartArt";
import { useExpandedSheet } from "./useExpandedSheet";
import "./hardware.css";

type Point = { x: number; y: number };
type Scene = Awaited<ReturnType<typeof mountBoard>>;
type Props = {
  item: HardwareData;
  publicRoot?: string;
  assetUrl?: string;
  placing?: number | null;
  onPlace?: (x: number, y: number) => void;
};
function Links({ items, publicRoot = "" }: { items: HardwareLink[]; publicRoot?: string }) {
  return <div className="at-sources">{items.map(({ label, url }, i) =>
    /^(https:\/\/|\/(?![\\/]))/i.test(url) && <a key={i} href={url.startsWith("/") ? publicRoot + url : url} target="_blank" rel="noreferrer">
      {label}<ArrowUpRight size={13} />
    </a>)}</div>;
}
function Title({ part, i }: { part: HardwarePart; i: number }) {
  return <span className="at-title">
    <PartArt icon={part.icon} /><b>{i + 1}</b><strong>{part.name || "待命名"}</strong>
  </span>;
}

function Inspector({ item, assetUrl, publicRoot, placing = null, onPlace }: Props) {
  const { parts, visual } = item;
  const { ref: sheet, expanded: full, toggle: fullscreen, onCancel } = useExpandedSheet();
  const details = useRef<HTMLDialogElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const photo = useRef<HTMLImageElement>(null);
  const scene = useRef<Scene | null>(null);
  const [ready, setReady] = useState<"loading" | "ready" | "error">("loading");
  const [active, setActive] = useState(-1);
  const [over, setOver] = useState(-1);
  const [split, setSplit] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const [photoZoom, setPhotoZoom] = useState(1);
  const pointers = useRef(new Map<number, Point>());
  const moved = useRef(false);
  const marked = placing ?? (over >= 0 ? over : active);
  const isPhoto = visual === "image";
  const url = assetUrl ?? (item.asset_id ? "/api/v1/public/assets/" + encodeURIComponent(item.asset_id) : "");
  const half = Math.ceil(parts.length / 2);
  const pins = useRef<Point[]>([]);

  // Recompute only on camera or layout changes. Do not run React reconciliation per frame.
  function drawLines(points: Point[] = pins.current) {
    pins.current = points;
    const grid = plot.current, surface = pane.current;
    if (!grid || !surface) return;
    const field = surface.getBoundingClientRect();
    const rect = grid.getBoundingClientRect();
    const cards = [...grid.querySelectorAll<HTMLElement>("[data-lead]")];
    const positions: Point[] = [];
    grid.querySelectorAll<HTMLElement>(".at-badge").forEach((el, i) => {
      const source = points[i];
      const line = grid.querySelector<SVGPathElement>('[data-line="' + i + '"]')!;
      const hidden = !source || source.x < 0 || source.x > field.width || source.y < 0 || source.y > field.height;
      el.hidden = hidden;
      if (hidden) { line.removeAttribute("d"); return; }
      const p = { x: Math.min(field.width - 13, Math.max(13, source.x)),
        y: Math.min(field.height - 13, Math.max(13, source.y)) };
      // Keep nearby hit targets separate when two parts overlap in projection.
      for (let n = 0; n < 32 && positions.some(prior => Math.hypot(prior.x - p.x, prior.y - p.y) < 27); n++) {
        const r = 30 * (1 + Math.floor(n / 8));
        p.y = Math.max(14, Math.min(field.height - 14, source.y + r * Math.cos(n * Math.PI / 4)));
        p.x = Math.max(14, Math.min(field.width - 14, source.x + r * Math.sin(n * Math.PI / 4)));
      }
      positions.push(p);
      el.style.left = p.x + "px";
      el.style.top = p.y + "px";
      const card = cards.find(node => Number(node.dataset.lead) === i);
      if (!card || !card.offsetWidth) { line.removeAttribute("d"); return; }
      const c = card.getBoundingClientRect();
      const left = c.left < field.left;
      const x = (left ? c.right : c.left) - rect.left;
      const y = c.top + c.height / 2 - rect.top;
      line.setAttribute("d", "M" + x + " " + y + "h" + (left ? 17 : -17)
        + "L" + (field.left - rect.left + p.x) + " " + (field.top - rect.top + p.y));
    });
  }

  useEffect(() => {
    if (visual === "image") return;
    const el = canvas.current!;
    const controller = new AbortController();
    const { signal } = controller;
    function fail() {
      if (!signal.aborted) setReady("error");
      controller.abort();
    }
    async function open() {
      try {
        const { mountBoard } = await import("./hardwareScene");
        if (signal.aborted) return;
        if (!el.getContext("webgl2", { antialias: true, alpha: true })) throw Error();
        const view = await mountBoard(el, visual as Exclude<typeof visual, "image">, url, signal, drawLines);
        if (signal.aborted) return;
        scene.current = view;
        setReady("ready");
        el.addEventListener("webglcontextlost", fail, { signal });
      } catch { fail(); }
    }
    void open();
    return () => { controller.abort(); scene.current = null; };
  }, [visual, url]);

  useEffect(() => {
    if (ready === "ready") scene.current?.place(parts);
  }, [parts, ready]);
  useEffect(() => { scene.current?.highlight(marked); }, [marked, ready]);
  useEffect(() => { scene.current?.select(active); }, [active, ready]);
  useEffect(() => {
    const frame = pane.current!;
    const grid = plot.current!;
    function render() {
      if (isPhoto && photo.current && ready === "ready") {
        const img = photo.current.getBoundingClientRect(), box = frame.getBoundingClientRect();
        drawLines(parts.map(p => ({
          x: img.left - box.left + p.x * img.width / 100,
          y: img.top - box.top + p.y * img.height / 100,
        })));
      } else drawLines();
    }
    const watch = new ResizeObserver(render);
    watch.observe(frame);
    watch.observe(grid);
    grid.querySelectorAll("[data-lead]").forEach(c => watch.observe(c));
    if (photo.current) watch.observe(photo.current);
    render();
    return () => watch.disconnect();
  }, [parts, active, full, isPhoto, ready, photoZoom]);

  function select(i: number) {
    setActive(i);
    if (isPhoto) setPhotoZoom(1);
    setOver(-1);
    if (i >= 0 && sheet.current!.clientWidth <= 895) {
      requestAnimationFrame(() => {
        if (full) sheet.current?.scrollTo({ top: 0 });
        else plot.current?.scrollIntoView({ block: "start", behavior: "instant" });
      });
    }
  }
  function zoom(by: number) {
    if (isPhoto) setPhotoZoom(prev => Math.min(2.5, Math.max(.6, prev * by)));
    else scene.current?.zoom(by);
  }
  function reset() {
    select(-1); setSplit(false); setSpinning(false); setPhotoZoom(1); scene.current?.reset();
  }
  function press(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || (e.target as Element).closest("button") || ready !== "ready") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    moved.current = pointers.current.size > 0;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev || placing !== null) return;
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    if (!moved.current && Math.hypot(dx, dy) < 4) return;
    moved.current = true;
    const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)?.[1];
    if (other) {
      const d = Math.hypot(prev.x - other.x, prev.y - other.y);
      if (d > 4) zoom(Math.hypot(e.clientX - other.x, e.clientY - other.y) / d);
    } else scene.current?.rotate(dx * .011, dy * .011);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(e.pointerId) || moved.current) return;
    const box = e.currentTarget.getBoundingClientRect();
    if (placing !== null) {
      const side = Math.min(box.width, box.height);
      const area = photo.current?.getBoundingClientRect() ?? { left: box.left + (box.width - side) / 2,
        top: box.top + (box.height - side) / 2, width: side, height: side };
      const x = (e.clientX - area.left) / area.width, y = (e.clientY - area.top) / area.height;
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1) onPlace?.(x * 100, y * 100);
      return;
    }
    const i = scene.current?.pick((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
    if (i != null && i >= 0 && i < parts.length) select(i);
  }

  function card(part: HardwarePart, i: number) {
    return <button type="button" key={i} data-lead={i} className="at-note" aria-pressed={marked === i}
      onClick={() => select(i)} onPointerEnter={e => { if (e.pointerType === "mouse") setOver(i); }}
      onPointerLeave={() => setOver(-1)} onFocus={() => setOver(i)} onBlur={() => setOver(-1)}>
      <Title part={part} i={i} />
      <span className="at-summary">{part.summary}</span>
      <span className="at-more">{part.links[0]?.label || "查看详情"} <ChevronRight size={13} /></span>
    </button>;
  }
  function focusCard() {
    const part = parts[active];
    return <section className="at-focus" key={active} data-lead={active} aria-live="polite">
      <header><button type="button" onClick={() => select(-1)}><ChevronLeft size={15} />全部部件</button>
        <span>{active + 1} / {parts.length}</span></header>
      <Title part={part} i={active} />
      <div className="at-copy">
        <p>{part.summary}</p>{part.detail && <p>{part.detail}</p>}
        <Links items={part.links} publicRoot={publicRoot} />
      </div>
      {parts.length > 1 && <footer>
        <button type="button" onClick={() => select((active - 1 + parts.length) % parts.length)}><ChevronLeft size={15} />上一处</button>
        <button type="button" onClick={() => select((active + 1) % parts.length)}>下一处<ChevronRight size={15} /></button>
      </footer>}
    </section>;
  }
  const enabled = ready === "ready";
  return <div className="atlas-board">
    <dialog open ref={sheet} className="at-sheet" aria-label={item.name + " 交互图鉴"} onCancel={onCancel}>
      <div className="at-body">
        <header className="at-header">
          <div><h2>{item.name || "未命名硬件"}</h2>{item.subtitle && <p>{item.subtitle}</p>}</div>
          <div className="at-actions">
            {placing === null && <button type="button" className="at-info" onClick={() => details.current?.showModal()}>
              详细信息<ArrowUpRight size={15} /></button>}
            <button type="button" className="at-screen" onClick={fullscreen} aria-label={full ? "退出全屏" : "全屏查看"}
              title={full ? "退出全屏" : "全屏查看"}>{full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
          </div>
        </header>
        <div className="at-work" ref={plot} data-selected={active >= 0}>
          <svg aria-hidden="true" className="at-guides">
            {parts.map((_, i) => <path key={i} data-line={i} className={marked === i ? "at-current" : ""} />)}
          </svg>
          <div className="at-wing at-left" data-focus={active >= 0 && active < half}>
            {active >= 0 && active < half ? focusCard() : parts.slice(0, half).map(card)}
          </div>
          <div className="at-view">
            <span className="at-tips">{placing !== null ? <><Crosshair size={14} />点击画面定位部件 {placing + 1}</> :
              <><Move3d size={15} />{isPhoto ? "点选编号查看部件" : "拖动旋转 · 双指缩放 · 点选部件"}</>}</span>
            <div ref={pane} className="at-viewport" data-place={placing !== null} data-image={isPhoto}
              onPointerDown={press} onPointerMove={drag} onPointerUp={release}
              onPointerCancel={e => { pointers.current.delete(e.pointerId); }}
              onLostPointerCapture={e => { pointers.current.delete(e.pointerId); }}>
              {isPhoto ? <img src={url} ref={photo} alt={item.name} draggable={false} style={{ transform: "scale(" + photoZoom + ")" }}
                onLoad={() => setReady("ready")} onError={() => setReady("error")} /> :
                <canvas ref={canvas} tabIndex={enabled && placing === null ? 0 : -1}
                  aria-label="三维模型，方向键旋转，加减键缩放，Home 复位"
                  onKeyDown={e => {
                    if (e.ctrlKey || e.metaKey || e.altKey || placing !== null) return;
                    switch (e.key) {
                      case "ArrowRight": scene.current?.rotate(.28, 0); break;
                      case "ArrowLeft": scene.current?.rotate(-.28, 0); break;
                      case "ArrowUp": scene.current?.rotate(0, -.24); break;
                      case "ArrowDown": scene.current?.rotate(0, .24); break;
                      case "+": case "=": zoom(1.2); break;
                      case "-": zoom(1 / 1.2); break;
                      case "Home": reset(); break;
                      default: return;
                    }
                    e.preventDefault();
                  }} />}
              {!enabled && <div className="at-wait" role="status">{ready === "loading" ? "正在载入…" :
                (isPhoto ? "图片暂时无法显示" : "无法显示 3D 模型。请检查浏览器的 WebGL 支持或模型文件。")}</div>}
              {parts.map((p, i) => <button type="button" key={i} aria-label={"查看部件 " + (i + 1) + " " + p.name}
                className="at-badge" aria-pressed={marked === i} onClick={() => select(i)} hidden
                onPointerEnter={() => setOver(i)} onPointerLeave={() => setOver(-1)}>{i + 1}</button>)}
            </div>
            {placing === null && <div className="at-tools" role="group" aria-label="模型操作">
              {!isPhoto && <>
                <button type="button" disabled={!enabled} aria-label="向左旋转" title="向左旋转" onClick={() => scene.current?.rotate(-.48, 0)}><RotateCcw /></button>
                <button type="button" disabled={!enabled} aria-label="向右旋转" title="向右旋转" onClick={() => scene.current?.rotate(.48, 0)}><RotateCw /></button>
                <i />
              </>}
              <button type="button" disabled={!enabled} aria-label="缩小" title="缩小" onClick={() => zoom(1/1.22)}><Minus /></button>
              <button type="button" disabled={!enabled} aria-label="放大" title="放大" onClick={() => zoom(1.22)}><Plus /></button>
              <button type="button" disabled={!enabled} aria-label="复位" title="复位" onClick={reset}><Scan /></button>
              {visual === "quadcopter" && <><i />
                <button type="button" disabled={!enabled} className="at-spin" aria-pressed={spinning}
                  aria-label={spinning ? "暂停转桨" : "转桨"} title={spinning ? "暂停转桨" : "转桨"}
                  onClick={() => { scene.current?.spin(!spinning); setSpinning(!spinning); }}>
                  <Fan /><span>{spinning ? "暂停" : "转桨"}</span>
                </button>
              </>}
              {!isPhoto && (visual !== "glb" || scene.current?.canSplit) && <><i />
                <button type="button" disabled={!enabled} aria-pressed={split} onClick={() => {
                  scene.current?.split(!split); setSplit(!split);
                }}><Layers />{split ? "合拢" : "拆开"}</button>
              </>}
            </div>}
          </div>
          <div className="at-wing at-right" data-focus={active >= half}>
            {active >= half ? focusCard() : parts.slice(half).map((part, i) => card(part, i + half))}
          </div>
        </div>
      </div>
    </dialog>
    <dialog className="at-info-sheet" ref={details} aria-label="详细信息" onClick={e => {
      if (e.target === e.currentTarget) details.current?.close();
    }}>
      <article>
        <header><h2>{item.name}</h2><button type="button" className="at-screen" onClick={() => details.current?.close()}
          aria-label="关闭详细信息"><X size={17} /></button></header>
        <p>{item.description || item.subtitle}</p>
        {!!item.specs.length && <dl>{item.specs.map((s, i) => <div key={i}><dt>{s.label}</dt><dd>{s.value}</dd></div>)}</dl>}
        <Links items={item.links} publicRoot={publicRoot} />
      </article>
    </dialog>
  </div>;
}

export function HardwareView(props: Props) {
  return <Inspector key={props.item.visual + (props.assetUrl || props.item.asset_id || "")} {...props} />;
}
