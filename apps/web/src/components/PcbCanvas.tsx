"use client";

import { memo, useEffect, useRef, useState, type PointerEvent } from "react";
import { Check, Hand, Minus, MousePointer2, Plus, Route, Scan, X } from "lucide-react";
import { absolute, movePart, same, type Board, type Part, type Point, type Track } from "@/lib/pcb";

export type Selection = { part?: string; track?: string };
export type Tool = "select" | "route" | "pan" | { kind: string; title: string; pins?: string[]; value?: string };
type Props = {
  board: Board; tool: Tool; setTool: (tool: Tool) => void;
  selection: Selection; select: (s: Selection) => void;
  run: (action: Record<string, unknown>) => boolean;
  revision: number; previewing:boolean; cancelPreview:()=>void;
};

const Package = memo(function Package({ p, selected, routing }: { p: Part; selected: boolean; routing: boolean }) {
  const x = p.pads.map(pad => pad.x), y = p.pads.map(pad => pad.y);
  const left = Math.min(...x), top = Math.min(...y);
  const w = Math.max(...x) - left, h = Math.max(...y) - top;
  const cx = left + w/2, cy = top + h/2;
  const small = p.pads.length > 12 || p.pads.length > 1 && Math.max(w,h) < 4;
  const radius = small ? .48 : 1;
  const led = p.ref.startsWith("D") && p.pads.length === 2;
  const passive = p.pads.length === 2 && w > 4;
  return <g data-part={p.ref} transform={'translate(' + p.x + ' ' + p.y + ') rotate(' + p.rotation + ')'}
    style={{ cursor: routing ? "crosshair" : "grab" }}>
    <title>{p.ref+" · "+p.value}</title>
    <rect x={left-radius-.55} y={top-radius-.55} width={w+2*radius+1.1} height={h+2*radius+1.1} rx=".55"
      stroke={selected ? "#d4fb55" : "#e4f6da"} strokeWidth={selected ? .27 : .095}
      fill={selected ? "#d4fb5528" : "#ffffff02"} strokeDasharray={selected ? ".5 .25" : undefined} />
    {passive && <>
      <rect x={left} y={cy-.77} width={w} height="1.54" rx=".22" fill="#b6c2c2" />
      <rect x={cx-1.66} y={cy-1.05} width="3.32" height="2.1" rx=".18"
        fill={led ? "#fbf4cf" : p.ref.startsWith("C") ? "#ce9359" : "#22282d"} stroke="#10171c" strokeWidth=".1" />
      {led ? <circle cx={cx} cy={cy} r=".76" fill="#d4fb55" stroke="#b0bc3d" strokeWidth=".13" /> :
        <text x={cx} y={cy+.26} fontSize=".78" fill="#fff" textAnchor="middle">{p.value.slice(0,6)}</text>}
    </>}
    {p.pads.length > 2 && w > 3 && <rect x={left+1} y={top-.5} width={w-2} height={h+1} rx=".3"
      fill="#1b252b" stroke="#52626a" strokeWidth=".12" />}
    {p.pads.map((pad, i) => <g key={pad.num} transform={'translate(' + pad.x + ' ' + pad.y + ')'} data-pin={pad.num}>
      <title>{p.ref+"."+pad.num+" · "+pad.name}</title>
      <rect x={-radius} y={-radius} width={radius*2} height={radius*2} rx={i ? radius : radius*.24}
        fill="#f1bc66" stroke="#fbe8a0" strokeWidth=".11" />
      <circle r={radius*.44} fill="#533916" />
      <circle r={radius*1.27} className="pcb-pad-target" />
    </g>)}
    <text x={cx} y={top-radius-1.12} fill={selected ? "#d4fb55" : "#f0f6ec"} fontWeight="bold"
      fontSize={small ? 1 : 1.42} textAnchor="middle" paintOrder="stroke" stroke="#15463f" strokeWidth=".21">{p.ref}</text>
  </g>;
});
const traceColor = { top: "#ff896f", bottom: "#60baff" };
function points(list: Point[]) { return list.map(p => p.x + "," + p.y).join(" "); }
const snap = (n: number, step: number) => Math.round(n / step) * step;

// Keep the potentially large SVG tree unchanged while the pointer readout moves.
const Artwork = memo(function Artwork({ shown, routing, selection }: { shown:Board; routing:boolean; selection:Selection }) {
  return <>
    {shown.tracks.map(t=>{
      const line = points(t.points);
      return <g key={t.id} data-track={t.id} style={{cursor:routing?"crosshair":"pointer"}}>
        <title>{(t.net || t.id)+" · "+t.width+" mm"}</title>
        <polyline points={line} stroke={selection.track===t.id?"#d4fb55":"transparent"} fill="none"
          strokeWidth={t.width+.55} strokeLinejoin="round" strokeLinecap="round"/>
        <polyline points={line} stroke={traceColor[t.layer]} fill="none" strokeWidth={t.width} strokeLinejoin="round" strokeLinecap="round"/>
      </g>;
    })}
    {shown.parts.map(p=><Package key={p.ref} p={p} routing={routing} selected={selection.part===p.ref}/>)}
  </>;
});

export function PcbCanvas({ board, tool, setTool, selection, select, run, revision, previewing, cancelPreview }: Props) {
  const [view, setView] = useState({ x:0, y:0, zoom:1 });
  const [side, setSide] = useState<Track["layer"]>("top");
  const [width, setWidth] = useState(.4);
  const [grid, setGrid] = useState(1);
  const [path, setPath] = useState<Point[]>([]);
  const [mouse, setMouse] = useState<Point | null>(null);
  const [drag, setDrag] = useState<Board>();
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<{ pointer:number; start:Point; part?:Part; view:typeof view; target?:Point } | null>(null);
  const { width:w, height:h } = board;
  const shown = drag ?? board;
  const ratio = Math.max(w/50, h/34);
  const vw = (w+9*ratio)/view.zoom, vh = (h+10*ratio)/view.zoom;
  const box = [view.x+(w-vw)/2, view.y+(h-vh)/2, vw, vh].join(" ");
  const routing = tool === "route";
  const color = traceColor[side];
  function reset() { setView({ x:0, y:0, zoom:1 }); }
  useEffect(reset, [w,h]);
  useEffect(() => { setPath([]); setDrag(undefined); gesture.current = null; }, [revision,tool,previewing]);
  function cancel() {
    gesture.current = null;
    setDrag(undefined);
    if (path.length) setPath([]);
    else setTool("select");
  }
  function finish(pts: Point[]) {
    if (pts.length < 2) return;
    if (run({op:"trace", layer:side, width, points:pts})) setPath([]);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (previewing) {
        if (e.key==="Escape" && !e.isComposing) cancelPreview();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as Element)?.closest("textarea,input,select,[contenteditable]")) return;
      switch (e.key.toLowerCase()) {
        case "escape": cancel(); break;
        case "w": setTool("route"); break;
        case "v": setTool("select"); break;
        case "b": if (!path.length) setSide("bottom"); break;
        case "t": if (!path.length) setSide("top"); break;
        case "enter": if (path.length > 1) { e.preventDefault(); finish(path); } break;
        case "r": if (selection.part) run({op:"rotate",ref:selection.part,degrees:90}); break;
        case "delete": case "backspace":
          if (path.length) setPath(path.slice(0,-1));
          else if (selection.part) run({op:"remove",ref:selection.part});
          else if (selection.track) run({op:"unroute",id:selection.track});
          else return;
          e.preventDefault();
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function coords(e: PointerEvent) {
    const m = svg.current!.getScreenCTM()!;
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  }
  function hit(e: PointerEvent, raw: Point) {
    if (routing) {
      const el = (e.target as Element).closest<SVGGElement>("[data-pin]");
      const p = board.parts.find(i => i.ref === el?.closest<SVGGElement>("[data-part]")?.dataset.part);
      const pad = p?.pads.find(i => i.num === el?.dataset.pin);
      if (p && pad) return { at: absolute(p,pad), pad:true };
    }
    return { at: { x: snap(raw.x,grid), y: snap(raw.y,grid) }, pad:false };
  }
  function down(e: PointerEvent<SVGSVGElement>) {
    if (!e.isPrimary || gesture.current || e.button === 2) return;
    const raw = coords(e), {at,pad} = hit(e,raw);
    if (tool === "pan" || e.button === 1) {
      gesture.current = { pointer:e.pointerId, start:{x:e.clientX,y:e.clientY}, view };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (typeof tool === "object") {
      if (run({ op:"place",kind:tool.kind,pins:tool.pins,value:tool.value,...at })) setTool("select");
      return;
    }
    if (routing) {
      if (at.x < 0 || at.y < 0 || at.x > w || at.y > h) return;
      if (path.length && same(path.at(-1)!,at)) return;
      if (pad && path.length) finish([...path,at]);
      else setPath([...path,at]);
      setMouse(at);
      return;
    }
    const target = e.target as Element;
    const part = board.parts.find(p => p.ref === target.closest<SVGGElement>("[data-part]")?.dataset.part);
    const track = target.closest<SVGGElement>("[data-track]")?.dataset.track;
    select({ part:part?.ref, track });
    if (part) {
      gesture.current = { pointer:e.pointerId,start:raw,part,view };
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    const raw = coords(e), g = gesture.current;
    setMouse(hit(e,raw).at);
    if (!g || g.pointer !== e.pointerId) return;
    if (!g.part) {
      const scale = svg.current!.getScreenCTM()!.a;
      setView({ ...view,x:g.view.x-(e.clientX-g.start.x)/scale,y:g.view.y-(e.clientY-g.start.y)/scale });
    } else {
      if (!g.target && Math.hypot(raw.x-g.start.x,raw.y-g.start.y)*svg.current!.getScreenCTM()!.a < 3) return;
      g.target = {x:snap(g.part.x+raw.x-g.start.x,grid),y:snap(g.part.y+raw.y-g.start.y,grid)};
      setDrag(movePart(board,g.part.ref,g.target));
    }
  }
  function release(e: PointerEvent<SVGSVGElement>) {
    const g = gesture.current;
    if (g?.pointer !== e.pointerId) return;
    gesture.current = null;
    setDrag(undefined);
    if (g.part && g.target && !same(g.part,g.target) && e.type === "pointerup")
      run({op:"move",ref:g.part.ref,...g.target});
  }
  const tip = previewing ? "预览中 · Esc 取消" : typeof tool === "object" ? "点板内放置" + tool.title : routing ?
    (path.length ? "点焊盘结束 · Enter 完成 · Esc 取消" : "点焊盘起线，再点空白处转弯") :
    tool === "pan" ? "拖动画布平移" : "拖动元件 · R 旋转 · W 布线";
  return <div className="pcb-stage">
    <div className="pcb-tools">
      <button title="选择与移动 (V)" aria-label="选择" aria-pressed={tool==="select"} onClick={()=>setTool("select")}><MousePointer2 size={16}/>选择</button>
      <button title="布线 (W)" aria-pressed={routing} onClick={()=>setTool("route")}><Route size={16}/>布线</button>
      <button title="平移" aria-label="平移" aria-pressed={tool==="pan"} onClick={()=>setTool("pan")}><Hand size={16}/></button>
      <i/>
      <label><b style={{background:color}}/><select aria-label="布线层" value={side} disabled={!!path.length}
        onChange={e=>setSide(e.target.value as Track["layer"])}><option value="top">顶层</option><option value="bottom">底层</option></select></label>
      <select aria-label="线宽" value={width} onChange={e=>setWidth(+e.target.value)}>
        {[.2,.3,.4,.5,.8,1,1.5,2].map(n=><option key={n} value={n}>{n} mm</option>)}</select>
      <div className="pcb-flex"/>
      <button aria-label="缩小" disabled={view.zoom<=.5} onClick={()=>setView({...view,zoom:Math.max(.5,view.zoom/1.25)})}><Minus size={15}/></button>
      <small>{Math.round(view.zoom*100)}%</small>
      <button aria-label="放大" disabled={view.zoom>=16} onClick={()=>setView({...view,zoom:Math.min(16,view.zoom*1.25)})}><Plus size={15}/></button>
      <button aria-label="适应板框" title="适应板框" onClick={reset}><Scan size={15}/></button>
    </div>
    <div className="pcb-drawing">
      {previewing && <span className="pcb-preview-flag">预览 · 尚未应用</span>}
      <svg viewBox={box} ref={svg} role="application" aria-label="PCB 交互画布" style={{cursor:tool==="pan"?"grab":tool==="select"?"default":"crosshair"}}
        onPointerDown={down} onPointerMove={move} onPointerLeave={()=>setMouse(null)}
        onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
        onContextMenu={e=>{e.preventDefault();cancel();}} onDoubleClick={()=>{if(routing)finish(path);}}>
        <defs>
          <pattern id="pcb-dot" width={grid} height={grid} patternUnits="userSpaceOnUse">
            <circle cx="0" cy="0" r={Math.min(.085*ratio/view.zoom,grid*.16)} fill="#aaded5" opacity=".47"/>
          </pattern>
          <linearGradient id="pcb-mask" x2="1" y2="1">
            <stop stopColor="#1e6151"/><stop offset="1" stopColor="#113f39"/>
          </linearGradient>
        </defs>
        <rect width={w} height={h} rx={.8*ratio} fill="url(#pcb-mask)" stroke="#89bda3" strokeWidth={.105*ratio}/>
        <rect width={w} height={h} fill="url(#pcb-dot)"/>
        <g stroke="#82959c" strokeWidth={.065*ratio} pointerEvents="none">
          <path d={'M0 0v'+(-2.8*ratio)+'m0 '+(.7*ratio)+'h'+w+'m0 '+(2.1*ratio)+'v'+(-2.8*ratio)}/>
          <path d={'M0 0h'+(-2.8*ratio)+'m'+(.7*ratio)+' 0v'+h+'m'+(2.1*ratio)+' 0h'+(-2.8*ratio)}/>
        </g>
        <g fontSize={1.02*ratio} fill="#b8c9cf" textAnchor="middle" fontFamily="monospace" pointerEvents="none">
          <text x={w/2} y={-2.75*ratio}>{w} mm</text>
          <text transform="rotate(-90)" x={-h/2} y={-2.75*ratio}>{h} mm</text>
        </g>
        <Artwork shown={shown} routing={routing} selection={selection}/>
        {!!path.length && <g pointerEvents="none" stroke={color} fill="none" strokeWidth={width} strokeLinecap="round">
          <polyline points={points(path)}/>
          {mouse && <polyline points={points([path.at(-1)!,mouse])} strokeDasharray=".55 .35"/>}
        </g>}
        {!shown.parts.length && !shown.tracks.length && !path.length && <text x={w/2} y={h/2} textAnchor="middle"
          fill="#d6f0dc" fontSize={Math.min(w/18,h/6)} pointerEvents="none">选择元件后，点板内放置</text>}
      </svg>
      {(path.length>0 || typeof tool==="object") && <div className="pcb-float">
        {path.length>1 && <button onClick={()=>finish(path)}><Check size={15}/>完成</button>}
        <button onClick={cancel}><X size={15}/>取消</button>
      </div>}
    </div>
    <div className="pcb-coords"><span>{tip}</span><small>{mouse ? mouse.x.toFixed(1)+" , "+mouse.y.toFixed(1) : "— , —"}</small>
      <select aria-label="吸附网格" value={grid} onChange={e=>setGrid(+e.target.value)}>
        {[.25,.5,1,2,5].map(n=><option key={n} value={n}>网格 {n} mm</option>)}
      </select>
    </div>
  </div>;
}
