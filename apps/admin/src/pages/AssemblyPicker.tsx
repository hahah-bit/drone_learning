import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ArrowUpRight, Camera, CircuitBoard, Fan, Plus, Search, X } from "lucide-react";
import { dimensions, editLink, kindLabels, status, volts, type Catalog, type Kind, type Line, type Module } from "./assembly";

export const icons = { board: CircuitBoard, motor: Fan, camera: Camera };

export default function AssemblyPicker({ catalog, lines, original, choose, cancel }: {
  catalog: Catalog; lines: Line[]; original?: Module; choose: (item: Module) => void; cancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [book, setBook] = useState("");
  const [kind, setKind] = useState<Kind | "">(original?.design.kind ?? "");
  const destination = book || original?.book_id || catalog.books[0]?.id;
  const items = catalog.items.filter(m =>
    (!kind || m.design.kind === kind) && (!book || book === m.book_id) && m.id !== original?.id &&
    [m.name, m.design.role, ...m.design.interfaces, m.subtitle].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={dialog} aria-label="从硬件书选择" className="asm-picker" onCancel={cancel}
    onClick={e => { if (e.target === e.currentTarget) cancel(); }}>
    <div>
      <header className="asm-row">
        <h2>{original ? "选择替换件" : "从硬件书添加"}</h2>
        <button className="asm-icon" onClick={cancel} aria-label="关闭选择"><X size={18} /></button>
      </header>
      <p>{original ? "原件为「" + original.name + "」。选定后先对照参数，确认后才会替换整行。" :
        "这里列出所有硬件书中的板卡、电机和摄像头，包含未发布的草稿。"}</p>
      <div className="asm-find">
        <label><Search size={15} /><input value={query} placeholder="名称、用途或接口" aria-label="搜索硬件" type="search"
          onChange={e => setQuery(e.target.value)} /></label>
        <select className="input" value={book} onChange={e => setBook(e.target.value)} aria-label="筛选硬件书">
          <option value="">所有硬件书</option>{catalog.books.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </div>
      {!original && <div className="asm-switch">
        <button aria-pressed={!kind} onClick={() => setKind("")}>全部</button>
        {Object.entries(kindLabels).map(([k, label]) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k as Kind)}>{label}</button>)}
      </div>}
      <div className="asm-results">
        {items.map(m => {
          const Icon = icons[m.design.kind];
          const existing = lines.find(l => l.hardware_id === m.id);
          const disabled = !!existing && (!!original || existing.quantity >= 16);
          return <div key={m.id}>
            <button disabled={disabled} onClick={() => choose(m)}>
              <span className="asm-module-icon"><Icon size={20} /></span>
              <span>
                <strong>{m.name}</strong> <small>{status(m)} · v{m.version}</small>
                <small>{catalog.books.find(b => b.id === m.book_id)?.name} / {m.design.role || kindLabels[m.design.kind]} · {volts(m.design)}</small>
                <small>{dimensions(m.design)} · {m.design.interfaces.join(" / ") || "接口未填"}</small>
                {m.subtitle && <small>{m.subtitle}</small>}
              </span>
              {disabled ? <small>已在清单</small> : existing ? <small>再加一件</small> : original ? <ArrowRight size={17} /> : <Plus size={17} />}
            </button>
            <Link target="_blank" className="asm-icon" title="在硬件书编辑" aria-label={"编辑 " + m.name} to={editLink(m)}><ArrowUpRight size={16}/></Link>
          </div>;
        })}
        {!items.length && <p>没有符合条件的硬件。可以调整筛选，或在硬件书中添加。</p>}
      </div>
      <footer>
        {destination ? <>
          <small>在《{catalog.books.find(b => b.id === destination)?.name}》新建</small>
          {(Object.keys(kindLabels) as Kind[]).filter(k => !kind || k === kind).map(k =>
            <Link key={k} target="_blank" className="btn btn-sm" to={"/chapters?book=" + destination + "&hardware=new&kind=" + k}>
              {kindLabels[k]} <ArrowUpRight size={13} /></Link>)}
        </> : <Link to="/chapters" target="_blank" className="btn">先创建硬件书 <ArrowUpRight size={14} /></Link>}
      </footer>
    </div>
  </dialog>;
}
