import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Axis3D, Minus, Plus, RotateCcw, RotateCw, Scan, SquareDashed } from "lucide-react";
import type { AssemblyLine } from "./assemblyModel";
import type { mountAssembly } from "./assemblyScene";
import "./assemblyView.css";

type Viewer = ReturnType<typeof mountAssembly>;
type Props = {
  lines: AssemblyLine[];
  selected: string | null;
  selectedRef?: string;
  onSelect: (id: string, ref?: string) => void;
  exploded: boolean;
};

export default function AssemblyView({ lines, selected, selectedRef, onSelect, exploded }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ground = useRef<HTMLCanvasElement>(null);
  const marker = useRef<HTMLSpanElement>(null);
  const [viewer, setViewer] = useState<Viewer>();
  const [notice, setNotice] = useState("正在载入模型…");
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(false);

  useEffect(() => {
    const el = canvas.current!;
    const load = new AbortController();
    import("./assemblyScene").then(({ mountAssembly }) => {
      if (load.signal.aborted) return;
      let controller = new AbortController();
      load.signal.addEventListener("abort", () => controller.abort(), { once: true });
      function start(fallback: boolean) {
        controller.abort();
        controller = new AbortController();
        setViewer(mountAssembly(el, ground.current!, marker.current!, controller.signal, setNotice, fallback));
      }
      try { start(!el.getContext("webgl2", { alpha: true, antialias: true })); }
      catch { start(true); }
      el.addEventListener("webglcontextlost", () => start(true), { signal: load.signal });
    }).catch(() => { if (!load.signal.aborted) setNotice("模型资源加载失败，请刷新后重试"); });
    return () => load.abort();
  }, []);
  useEffect(() => viewer?.update(lines), [viewer, lines]);
  useEffect(() => viewer?.select(selected, selectedRef), [viewer, selected, selectedRef]);
  useEffect(() => viewer?.explode(exploded), [viewer, exploded]);
  useEffect(() => {
    if (!viewer) return;
    const el = canvas.current!;
    function wheel(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey || !e.deltaY) return;
      const delta = e.deltaY * (e.deltaMode === 0 ? 1 : 20);
      if (viewer?.zoom(Math.exp(-Math.max(-150, Math.min(150, delta)) * .002))) e.preventDefault();
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [viewer]);

  function press(e: PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0 || !viewer) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    viewer.hover();
    moved.current = pointers.current.size > 0;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  function relative(e: PointerEvent<HTMLCanvasElement>): [number, number] {
    const r = e.currentTarget.getBoundingClientRect();
    return [(e.clientX-r.left)/r.width, (e.clientY-r.top)/r.height];
  }
  function drag(e: PointerEvent<HTMLCanvasElement>) {
    const start = pointers.current.get(e.pointerId);
    if (!start) {
      if (e.pointerType === "mouse" && !pointers.current.size) viewer?.hover(...relative(e));
      return;
    }
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!moved.current && Math.hypot(dx, dy) < 4) return;
    moved.current = true;
    const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)?.[1];
    if (other) {
      const distance = Math.hypot(start.x - other.x, start.y - other.y);
      if (distance > 4) viewer?.zoom(Math.hypot(e.clientX - other.x, e.clientY - other.y) / distance);
    } else viewer?.rotate(dx*.01, dy*.01);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  function release(e: PointerEvent<HTMLCanvasElement>) {
    if (!pointers.current.delete(e.pointerId) || moved.current) return;
    const pick = viewer?.pick(...relative(e));
    if (pick) onSelect(pick.module.line.item.id, pick.component?.ref);
  }
  return <div className="asm-view">
    <canvas ref={ground} aria-hidden="true" />
    <canvas ref={canvas} className="asm-grab" tabIndex={0}
      aria-label="组装模型，方向键旋转，加减键缩放，Home 复位"
      onPointerDown={press} onPointerMove={drag} onPointerUp={release} onPointerLeave={() => viewer?.hover()}
      onPointerCancel={e => pointers.current.delete(e.pointerId)}
      onLostPointerCapture={e => pointers.current.delete(e.pointerId)}
      onKeyDown={e => {
        if (e.ctrlKey || e.metaKey || e.altKey || !viewer) return;
        switch (e.key) {
          case "ArrowLeft": viewer.rotate(-.28, 0); break;
          case "ArrowRight": viewer.rotate(.28, 0); break;
          case "ArrowUp": viewer.rotate(0, -.28); break;
          case "ArrowDown": viewer.rotate(0, .28); break;
          case "+": case "=": viewer.zoom(1.25); break;
          case "-": viewer.zoom(.8); break;
          case "Home": viewer.home(); break;
          default: return;
        }
        e.preventDefault();
      }} />
    <span className="asm-mark" ref={marker} hidden />
    <span className="asm-mode"><Axis3D size={14} />{notice}</span>
    <div className="asm-tools" role="group" aria-label="组装视图操作">
      {([
        ["向左旋转", RotateCcw, () => viewer?.rotate(-.4, 0)],
        ["向右旋转", RotateCw, () => viewer?.rotate(.4, 0)],
        ["俯视图", SquareDashed, () => viewer?.home(true)],
        ["缩小", Minus, () => viewer?.zoom(.8)],
        ["放大", Plus, () => viewer?.zoom(1.25)],
        ["复位视角", Scan, () => viewer?.home()],
      ] as const).map(([label, Icon, action]) =>
        <button type="button" key={label} aria-label={label} title={label} disabled={!viewer} onClick={action}><Icon size={16} /></button>)}
    </div>
  </div>;
}
