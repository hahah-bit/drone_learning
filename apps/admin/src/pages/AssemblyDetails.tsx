import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, ArrowUpRight, Check, CircleAlert, CircleHelp, Info, RotateCcw, X } from "lucide-react";
import { apiJson } from "@drone/api-client";
import { getErrorMessage } from "../lib/utils";
import { assemblyApi, dimensions, editLink, footprintWarnings, showAdvisor, status, verdict, volts, type Comparison, type Line, type Module } from "./assembly";

const mark = { conflict: CircleAlert, match: Check, unknown: CircleHelp, info: Info };

export function Swap({ current, next, quantity, onReplace, cancel, checkCurrent }: {
  current: Module; next: Module; quantity: number; onReplace: () => void; cancel: () => void; checkCurrent: () => Promise<boolean>;
}) {
  const original = current.design.weight_g, replacement = next.design.weight_g;
  const delta = original != null && replacement != null ? +((replacement - original) * quantity).toFixed(3) : null;
  const [confirming, setConfirming] = useState(false);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    section.current?.scrollIntoView({ block: "start" });
  }, [current.id, next.id]);
  const [error, setError] = useState("");
  const { data, isFetching, isError, refetch } = useQuery({
    queryKey: ["admin", "assemblies", "compare", current.id, current.version, next.id, next.version],
    queryFn: () => apiJson<Comparison>(assemblyApi + "/compare", "POST", { old_id: current.id, new_id: next.id }),
    staleTime: 0,
  });
  async function apply() {
    if (!data || data.status === "conflict" || (data.status === "unknown" &&
      !confirm("仍有待核对的参数，是否仅在当前设计中替换？"))) return;
    setConfirming(true);
    try {
      if (await checkCurrent()) onReplace();
      else setError("硬件版本已变化，请核对最新结果后再确认。");
    } catch (e) { setError(getErrorMessage(e)); }
    finally { setConfirming(false); }
  }
  return <section ref={section} className="asm-card asm-swap">
    <header className="asm-row">
      <h2>{current.name} → {next.name}</h2>
      <button className="asm-icon" onClick={cancel} disabled={confirming} aria-label="取消对比"><X size={16} /></button>
    </header>
    {isError ? <button className="btn" onClick={() => refetch()}>对比失败，重试</button> : !data ? <p>正在核对…</p> : <>
      <div className="asm-row">
        <strong className={"asm-" + data.status}>{verdict[data.status]}</strong>
        <button className="asm-link asm-mobile-link" onClick={showAdvisor}>问助手</button>
        <Link to={editLink(next)} target="_blank">查看候选件 <ArrowUpRight size={13} /></Link>
      </div>
      <small>按整行 {quantity} 件计算，{delta === null ? "缺少单件重量" :
        delta === 0 ? "清单重量不变" : "清单重量" + (delta > 0 ? "增加 " : "减少 ") + Math.abs(delta) + " g"}。</small>
      <div className="asm-checks">
        {data.checks.map(c => {
          const Icon = mark[c.status];
          return <div key={c.label} className={"asm-" + c.status}>
            <Icon size={14} />
            <span>{c.label}</span>
            <div>{c.before === c.after ? c.before : c.before + " → " + c.after}
              <small>{c.detail}</small></div>
          </div>;
        })}
      </div>
      <div className="asm-row">
        <small>{data.status === "conflict" ? "请先处理冲突或另选型号。" : "保留原有数量和偏移。替换前可向助手提问。"}</small>
        <button className="btn btn-sm btn-primary" disabled={confirming || isFetching || data.status === "conflict"} onClick={apply}>确认替换</button>
      </div>
      {error && <p className="asm-warning">{error}</p>}
    </>}
  </section>;
}

const axes = { x: "X 横向", y: "Y 高度", z: "Z 前后", rotation: "旋转 °" };
type Axis = keyof typeof axes;
function Offset({ value, field, change }: { value: number; field: Axis; change: (v: number) => void }) {
  const limit = field === "rotation" ? 360 : 1000;
  const [draft, setDraft] = useState<string>();
  return <label>{axes[field]}
    <input type="number" step="any" className="input" min={-limit} max={limit} value={draft ?? value}
      onChange={e => {
        setDraft(e.target.value);
        if (e.target.value && e.target.validity.valid) change(e.target.valueAsNumber);
      }}
      onBlur={e => {
        if (e.target.value && !e.target.validity.valid) change(Math.max(-limit, Math.min(limit, +e.target.value)));
        setDraft(undefined);
      }} />
  </label>;
}

export function ModuleDetails({ item, line, book, selectedRef, focus, patch, swap }: {
  item: Module; line: Line; book?: string; selectedRef?: string; focus: (ref?: string) => void;
  patch: (changes: Partial<Line>) => void; swap: () => void;
}) {
  const design = item.design;
  const warnings = footprintWarnings(design);
  const part = design.components.find(c => c.ref === selectedRef);
  return <section className="asm-card asm-details">
    <header className="asm-row">
      <div><h2>{item.name}</h2><small>{book} · {status(item)} v{item.version}</small></div>
      <button className="btn btn-sm" onClick={swap}><ArrowLeftRight size={14} />换件</button>
      <Link to={editLink(item)} target="_blank" className="btn btn-sm">编辑硬件 <ArrowUpRight size={13} /></Link>
    </header>
    <dl>
      {[
        ["电压范围", volts(design)], ["峰值需求", design.current_a == null ? "—" : design.current_a + " A"],
        ["单件重量", design.weight_g == null ? "—" : design.weight_g + " g"],
        ["宽 × 长 × 高", dimensions(design)], ["安装孔距", design.mount_mm == null ? "—" : design.mount_mm + " mm"],
        ["接口", design.interfaces.join(" / ") || "—"],
      ].map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
    </dl>
    {design.kind === "board" && <div className="asm-parts">
      <div className="asm-row"><strong>板载元器件 · {design.components.length}</strong>
        <Link to={editLink(item)} target="_blank">配置元件 <ArrowUpRight size={13} /></Link></div>
      {!!warnings.length && <small className="asm-warning">{warnings.join("，")}。请核对俯视布局。</small>}
      {design.components.length ? <>
        <div>{design.components.map(c => <button key={c.ref} aria-pressed={part === c}
          onClick={() => focus(c === part ? undefined : c.ref)}>{c.ref} {c.name}</button>)}</div>
        {part && <div className="asm-part">
          <strong>{part.ref} · {part.name} {part.value}</strong>
          <span>{dimensions(part)}</span>
          <span>中心 ({part.x}%, {part.y}%) · {part.rotation}°</span>
        </div>}
      </> : <small>未配置板载清单，可在硬件书中按位号添加。</small>}
    </div>}
    <div className="asm-row"><strong>整组偏移 · mm</strong>
      <button className="asm-link" onClick={() => patch({ x: 0, y: 0, z: 0, rotation: 0 })}><RotateCcw size={13} />归零</button>
    </div>
    <div className="asm-offsets">{(Object.keys(axes) as Axis[]).map(axis =>
      <Offset key={axis} field={axis} value={line[axis]} change={value => patch({ [axis]: value })} />)}</div>
  </section>;
}
