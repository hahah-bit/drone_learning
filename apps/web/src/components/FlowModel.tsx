"use client";

import { useEffect, useRef, useState } from "react";
import { Box, Hand, Layers, Maximize2, Minimize2, Minus, Plus, RotateCcw, Scan } from "lucide-react";
import { FlowArt } from "@drone/ui/flow-art";
import { useExpandedSheet } from "@drone/ui/use-expanded-sheet";
import type { InspectionView, inspectModel } from "./flowScene";
import styles from "./FlowModel.module.css";

type Props = { model: string; poster?: string };
const views = [
  { mode: "front", label: "透视", Icon: Box },
  { mode: "top", label: "俯视", Icon: Scan },
  { mode: "layers", label: "分层", Icon: Layers },
] as const;

function ModelViewer({ model, poster }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<Awaited<ReturnType<typeof inspectModel>> | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const [view, setView] = useState<InspectionView | null>("front");
  const [level, setLevel] = useState(0);
  const pcb = model === "pcb";
  const ready = status === "ready";

  useEffect(() => {
    const el = canvas.current!;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const { inspectModel } = await import("./flowScene");
        if (signal.aborted) return;
        if (!el.getContext("webgl2", { alpha: true, antialias: true })) throw Error();
        const scene = await inspectModel(el, model, signal);
        if (signal.aborted) return;
        viewer.current = scene;
        setStatus("ready");
      } catch {
        if (!signal.aborted) setStatus("unavailable");
      }
    }
    void load();
    el.addEventListener("webglcontextlost", () => {
      setStatus("unavailable");
      controller.abort();
    }, { signal });
    return () => {
      controller.abort();
      viewer.current = null;
    };
  }, [model]);

  function select(mode: InspectionView) {
    viewer.current?.view(mode);
    setView(mode);
    setLevel(0);
  }
  function rotate(x: number, y: number) {
    viewer.current?.rotate(x, y);
    if (view && view !== "layers") setView(null);
  }
  function zoom(delta: number) {
    const next = Math.max(-2, Math.min(4, level + delta));
    viewer.current?.zoom(next);
    setLevel(next);
  }
  return (
    <>
      <div className={styles.legend}>
        <span><Box size={15} />{pcb ? "3D · 外观示意" : "3D · 模型"}</span>
        {ready && <span><Hand size={13} />拖动旋转</span>}
      </div>
      <canvas ref={canvas} className={styles.surface} tabIndex={ready ? 0 : -1} aria-hidden={!ready}
        aria-label="三维模型，方向键旋转，加减键缩放，Home 键复位"
        onPointerDown={e => {
          if (!ready || !e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY };
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onPointerMove={e => {
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          rotate(e.clientX - drag.current.x, e.clientY - drag.current.y);
          drag.current = { x: e.clientX, y: e.clientY };
        }}
        onKeyDown={e => {
          if (e.ctrlKey || e.metaKey || e.altKey || !ready) return;
          switch (e.key) {
            case "ArrowLeft": rotate(-14, 0); break;
            case "ArrowRight": rotate(14, 0); break;
            case "ArrowDown": rotate(0, 14); break;
            case "ArrowUp": rotate(0, -14); break;
            case "Home": select("front"); break;
            case "+": case "=": zoom(1); break;
            case "-": zoom(-1); break;
            default: return;
          }
          e.preventDefault();
        }}
      />
      {ready ? (
        <div className={styles.controls}>
          {views.map(({ mode, label, Icon }) => (mode !== "layers" || pcb) &&
            <button type="button" key={mode} aria-label={label} aria-pressed={view === mode}
              onClick={() => select(mode)}><Icon size={15} /><span>{label}</span></button>)}
          <i />
          <button type="button" aria-label="缩小模型" title="缩小" onClick={() => zoom(-1)} disabled={level <= -2}><Minus size={16} /></button>
          <button type="button" aria-label="放大模型" title="放大" onClick={() => zoom(1)} disabled={level >= 4}><Plus size={16} /></button>
          <button type="button" aria-label="重置模型" title="复位" onClick={() => select("front")}><RotateCcw size={15} /></button>
        </div>
      ) : (
        <div role="status" className={styles.fallback}>
          {poster ? <img alt="模型预览" src={poster} loading="lazy" /> : pcb && <FlowArt name="pcb" />}
          <span>{status === "loading" ? "正在加载模型…" :
            pcb || poster ? "当前无法打开三维视图，已显示静态预览" : "模型暂时无法加载，请检查浏览器是否支持 WebGL 2。"}</span>
        </div>
      )}
    </>
  );
}

export function FlowModel(props: Props) {
  const { ref: frame, toggle, onCancel, expanded } = useExpandedSheet();
  const [near, setNear] = useState(false);
  useEffect(() => {
    // Long articles may have many models. Only keep nearby GPU contexts alive.
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: "480px" });
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <dialog open className={styles.table} ref={frame} onCancel={onCancel}
      aria-label={props.model === "pcb" ? "PCB 元器件外观示意" : "三维模型查看器"}>
      {(near || expanded) && <ModelViewer key={props.model} {...props} />}
      <button type="button" className={styles.expand} onClick={toggle}
        aria-label={expanded ? "退出全屏" : "全屏查看模型"} title={expanded ? "退出全屏" : "全屏查看模型"}>
        {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </button>
    </dialog>
  );
}
