import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight, ArrowUpRight, Box, FilePlus2, Layers, Minus, Plus, RefreshCw, Save,
  Scan, Trash2, X,
} from "lucide-react";
import { Link } from "react-router-dom";
import { api, apiJson } from "@drone/api-client";
import { AlertBanner, ErrorState, ExpandableField, LoadingState } from "../components";
import { useEditorGuard } from "../lib/useEditorGuard";
import { getErrorMessage } from "../lib/utils";
import { useAuth } from "../auth";
import { assemblyApi, blank, catalogChannel, catalogKey, demo, kindLabels, line, projectsKey, status,
  showAdvisor, type Catalog, type Design, type Line, type Module, type Project } from "./assembly";
import AssemblyAdvisor from "./AssemblyAdvisor";
import AssemblyPicker, { icons } from "./AssemblyPicker";
import { ModuleDetails, Swap } from "./AssemblyDetails";
import "./assembly.css";

const AssemblyView = lazy(() => import("./AssemblyView"));
type ProjectList = { items: Project[] };
const designOf = ({ name, notes, lines }: Design): Design => ({ name, notes, lines });
const count = (lines: Line[]) => lines.reduce((sum, l) => sum + l.quantity, 0);

export default function AssemblyPage() {
  const cache = useQueryClient();
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(catalogChannel);
    channel.onmessage = () => { void cache.invalidateQueries({ queryKey: catalogKey }); };
    return () => channel.close();
  }, [cache]);
  const catalog = useQuery({
    queryKey: catalogKey, queryFn: () => api<Catalog>(assemblyApi + "/catalog"),
    staleTime: 0, refetchOnWindowFocus: "always", refetchInterval: 15_000,
  });
  const projects = useQuery({
    queryKey: projectsKey, queryFn: () => api<ProjectList>(assemblyApi),
    staleTime: 0, refetchOnWindowFocus: "always",
  });
  if (!catalog.data || !projects.data) {
    if (catalog.error || projects.error) return <ErrorState message={getErrorMessage(catalog.error ?? projects.error)}
      onRetry={() => { void catalog.refetch(); void projects.refetch(); }} />;
    return <LoadingState text="正在读取硬件书与组装方案…" />;
  }
  return <Workbench catalog={catalog.data} projects={projects.data.items} offline={!!catalog.error || !!projects.error}
    refresh={async () => (await catalog.refetch({ throwOnError: true })).data!} />;
}

function Workbench({ catalog, projects, offline, refresh }: {
  catalog: Catalog; projects: Project[]; offline: boolean; refresh: () => Promise<Catalog>;
}) {
  const client = useQueryClient();
  const { user } = useAuth();
  const example = demo(catalog.items);
  const [saved, setSaved] = useState<Project | undefined>(projects[0]);
  const [draft, setDraft] = useState<Design>(() => saved ? designOf(saved) : example ?? blank());
  const [selected, setSelected] = useState<string | null>(draft.lines[0]?.hardware_id ?? null);
  const [ref, setRef] = useState<string>();
  const [exploded, setExploded] = useState(false);
  const [solo, setSolo] = useState(false);
  const [picker, setPicker] = useState<"add" | "replace">();
  const [candidate, setCandidate] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [session, setSession] = useState(0);
  const stage = useRef<HTMLElement>(null);
  const showStage = () => stage.current?.scrollIntoView({ block: "nearest" });
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  useEditorGuard(dirty, busy);

  const byId = useMemo(() => new Map(catalog.items.map(i => [i.id, i])), [catalog.items]);
  const active = selected ? byId.get(selected) : undefined;
  const selectedRef = active?.design.components.find(c => c.ref === ref)?.ref;
  const position = draft.lines.find(l => l.hardware_id === selected);
  const next = candidate ? byId.get(candidate) : undefined;
  const models = useMemo(() => draft.lines.flatMap(l => {
    const item = byId.get(l.hardware_id);
    return item ? [{ ...l, item }] : [];
  }), [draft.lines, byId]);
  const shown = useMemo(() => solo && active ? models.filter(m => m.item === active) : models, [solo, active, models]);
  const stale = models.length !== draft.lines.length;
  const total = count(draft.lines);
  const missingWeight = stale || models.some(m => m.item.design.weight_g == null);
  const grams = models.reduce((n, m) => n + (m.item.design.weight_g || 0) * m.quantity, 0);
  const updated = saved && projects.find(p => p.id === saved.id);
  const conflict = saved && saved.version !== updated?.version;
  const hasExamples = models.some(m => m.item.subtitle === "组装示例 · 虚拟参数");

  useEffect(() => {
    if (candidate && (!next || !active)) {
      setCandidate(undefined);
      setNotice({ error: true, text: "对比的硬件已失效，请重新选择。" });
    }
  }, [candidate, next, active]);

  function edit(patch: Partial<Design>) {
    setDraft(prev => ({ ...prev, ...patch }));
    setDirty(true);
    setNotice(undefined);
  }
  function select(id: string | null, part?: string) {
    if (id !== selected) setCandidate(undefined);
    setSelected(id);
    setRef(part);
    if (!id) setSolo(false);
  }
  function start(data: Design, project?: Project, force = false) {
    if (!force && dirty && !confirm("放弃当前未保存的修改？")) return;
    setSaved(project);
    setDraft(designOf(data));
    select(data.lines[0]?.hardware_id ?? null);
    setCandidate(undefined);
    setSolo(false);
    setExploded(false);
    setDirty(false);
    setNotice(undefined);
    setSession(s => s + 1);
  }
  async function persist(remove = false) {
    if (busy || (remove && (!saved || !confirm("删除当前组装方案？硬件书中的原件会保留。")))) return;
    setBusy(true);
    try {
      if (remove && saved) {
        await apiJson(assemblyApi + "/" + saved.id + "?expected_version=" + saved.version, "DELETE");
        try { localStorage.removeItem("drone.assembly." + user?.id + "." + saved.id); } catch { /* Storage unavailable */ }
        const other = projects.find(p => p.id !== saved.id);
        start(other ?? blank(), other, true);
        client.setQueryData(projectsKey, { items: projects.filter(p => p.id !== saved.id) });
      } else {
        const result = saved
          ? await apiJson<Project>(assemblyApi + "/" + saved.id, "PUT", { ...draft, expected_version: saved.version })
          : await apiJson<Project>(assemblyApi, "POST", draft);
        client.setQueryData(projectsKey, { items: [result, ...projects.filter(p => p.id !== result.id)] });
        setSaved(result);
        setDraft(designOf(result));
        setDirty(false);
        setNotice({ error: false, text: "已保存「" + result.name + "」 · v" + result.version });
      }
    } catch (e) { setNotice({ error: true, text: getErrorMessage(e) }); }
    finally {
      setBusy(false);
      void client.invalidateQueries({ queryKey: projectsKey });
      void client.invalidateQueries({ queryKey: catalogKey });
    }
  }

  function change(id: string, patch: Partial<Line>) {
    edit({ lines: draft.lines.map(l => l.hardware_id === id ? { ...l, ...patch } : l) });
  }
  function removeLine(id: string) {
    const lines = draft.lines.filter(l => l.hardware_id !== id);
    if (id === selected) select(lines[0]?.hardware_id ?? null);
    edit({ lines });
  }
  function choose(item: Module) {
    if (picker === "replace") setCandidate(item.id);
    else {
      const existing = draft.lines.find(l => l.hardware_id === item.id);
      if (existing) change(item.id, { quantity: existing.quantity + 1 });
      else edit({ lines: [...draft.lines, line(item.id)] });
      select(item.id);
      setSolo(false);
    }
    setPicker(undefined);
  }
  const add = () => setPicker("add");
  return <div className="asm">
    <header className="asm-bar">
      <div className="asm-title">
        <h1>无人机组装</h1>
        <small>{dirty ? "有未保存的修改" : saved ? "已保存 · v" + saved.version : "未保存的方案"}</small>
      </div>
      <div className="asm-actions">
        <select className="input" aria-label="选择组装方案" disabled={busy} value={saved?.id ?? ""}
          onChange={e => {
            const p = projects.find(item => item.id === e.target.value);
            if (p) start(p, p);
            else if (example && e.target.value === "example") start(example);
          }}>
          {!saved && <option value="" disabled>当前草稿</option>}
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          {example && <option value="example">载入教学示例</option>}
        </select>
        <button className="btn" disabled={busy} onClick={() => start(blank())}><FilePlus2 size={15} />新建</button>
        {saved && <button className="asm-icon" title="删除方案" aria-label="删除方案" disabled={busy} onClick={() => persist(true)}>
          <Trash2 size={16} /></button>}
        <button className="btn btn-primary" disabled={busy || stale || !draft.name.trim() || !!conflict}
          onClick={() => persist()}><Save size={15} />{busy ? "处理中…" : "保存方案"}</button>
      </div>
    </header>

    {notice && <AlertBanner kind={notice.error ? "error" : "success"} message={notice.text} onClose={() => setNotice(undefined)} />}
    {offline && <AlertBanner kind="warning" message="暂时无法同步，当前显示上次读取的数据。" />}
    {stale && <AlertBanner kind="error" message="部分硬件已失效，未计入模型。请移除失效行并重新选择后保存。" />}
    {conflict && <AlertBanner kind="warning"><div className="asm-row">该方案已在其他位置更新或删除。
      <button className="btn btn-sm" onClick={() => start(updated ?? blank(), updated)}>重新载入</button>
      <button className="btn btn-sm" onClick={() => { setSaved(undefined); edit({}); }}>作为新方案编辑</button>
    </div></AlertBanner>}
    <div className="asm-grid">
      <fieldset className="asm-card asm-inventory" disabled={busy}>
        <div className="asm-row"><h2>硬件清单 <span>{total}</span></h2>
          <button className="asm-icon" aria-label="刷新硬件书" title="刷新硬件书" onClick={() => {
            refresh().then(() => setNotice({ error: false, text: "已同步硬件书的最新草稿。" }))
              .catch(e => setNotice({ error: true, text: getErrorMessage(e) }));
          }}><RefreshCw size={15} /></button>
        </div>
        <div className="asm-list">{draft.lines.map(l => {
          const id = l.hardware_id;
          const item = byId.get(id);
          const Icon = item ? icons[item.design.kind] : Box;
          const name = item?.name ?? "已失效 · " + id.slice(0, 8);
          return <div key={id} className="asm-line" data-selected={id === selected}>
            <button className="asm-select" disabled={!item} aria-pressed={id === selected} onClick={() => select(id)}>
              <span className="asm-module-icon"><Icon size={19} /></span>
              <span><strong>{name}</strong>
                <small>{item ? (item.design.role || kindLabels[item.design.kind]) + " · " + status(item) + " v" + item.version : "未渲染"}</small>
              </span>
            </button>
            <div className="asm-row">
              <div className="asm-qty">
                <button aria-label={"减少 " + name} disabled={!item || l.quantity === 1} onClick={() => change(id, { quantity: l.quantity - 1 })}><Minus size={12} /></button>
                <b>{l.quantity}</b>
                <button aria-label={"增加 " + name} disabled={!item || l.quantity >= 16 || total >= 32} onClick={() => change(id, { quantity: l.quantity + 1 })}><Plus size={12} /></button>
              </div>
              <button className="asm-link" aria-label={"换件 " + name} disabled={!item}
                onClick={() => { select(id); setPicker("replace"); }}><ArrowLeftRight size={13} />换件</button>
              <button className="asm-icon" aria-label={"移除 " + name} title="从方案移除" onClick={() => removeLine(id)}><X size={14} /></button>
            </div>
          </div>;
        })}</div>
        <button className="btn asm-add" disabled={total >= 32} onClick={add}><Plus size={15} />{total >= 32 ? "已满 32 件" : "从硬件书添加"}</button>
        <div className="asm-row asm-weight"><small>{missingWeight ? "已填重量小计" : "清单重量"}</small>
          <strong>{+grams.toFixed(3)} <small>g</small></strong></div>
        <label>方案名称<ExpandableField maxLength={150} value={draft.name} onChange={e => edit({ name: e.target.value })} /></label>
        <label>设计备注<ExpandableField rows={3} maxLength={10000} placeholder="记录设计目标、约束和选型偏好…" value={draft.notes}
          onChange={e => edit({ notes: e.target.value })} /></label>
        <Link className="asm-book-link" to={catalog.books.length ? "/chapters?book=" +
          (active?.book_id ?? catalog.books[0].id) : "/chapters"} target="_blank">管理硬件书 <ArrowUpRight size={14} /></Link>
      </fieldset>

      <fieldset className="asm-center" disabled={busy}>
        <section className="asm-card asm-stage" ref={stage}>
          <header className="asm-row">
            <h2><Box size={16} />装配视图</h2>
            <div className="asm-switch">
              <button aria-pressed={!solo} onClick={() => setSolo(false)}>整机</button>
              <button aria-pressed={solo} disabled={!active} onClick={() => setSolo(true)}><Scan size={13} />单看</button>
            </div>
            <button className="asm-expand" aria-pressed={exploded} disabled={!models.length}
              onClick={() => setExploded(v => !v)}><Layers size={14} />{exploded ? "合拢" : "展开"}</button>
          </header>
          <div className="asm-canvas">
            {shown.length ? <Suspense fallback={<LoadingState text="正在构建模型…" />}>
              <AssemblyView lines={shown} selected={selected} onSelect={select} selectedRef={selectedRef} exploded={exploded} />
            </Suspense> : <div className="asm-empty">
              <Box size={42} strokeWidth={1.25} />
              <strong>从第一件硬件开始</strong><small>按清单生成模型，可添加板卡、电机和摄像头。</small>
              <button className="btn btn-primary" onClick={add}><Plus size={15} />选择硬件</button>
              {example && !draft.lines.length && <button className="asm-link" onClick={() => start(example)}>载入四旋翼教学示例</button>}
            </div>}
          </div>
          <footer className="asm-row">
            <small>{shown.length} 款 · {count(shown)} 件{hasExamples ? " · 含虚拟示例" : ""}</small>
            <button className="asm-link asm-mobile-link" onClick={showAdvisor}>问助手</button>
            <small>{shown.some(m => !m.item.design.width_mm || !m.item.design.height_mm || !m.item.design.length_mm) ?
              "缺少尺寸处使用示意外形" : "拖动旋转 · 滚轮缩放 · 点击选中"}</small>
          </footer>
        </section>
        {active && next && position && <Swap current={active} next={next} quantity={position.quantity} cancel={() => setCandidate(undefined)}
          checkCurrent={async () => {
            const live = await refresh();
            return [active, next].every(m => live.items.some(n => n.id === m.id && n.version === m.version));
          }}
          onReplace={() => {
            change(active.id, { hardware_id: next.id });
            select(next.id);
            showStage();
            setNotice({ error: false, text: "已换为「" + next.name + "」。保存方案后生效。" });
          }} />}
        {active && position && <ModuleDetails key={active.id} item={active} line={position}
          book={catalog.books.find(b => b.id === active.book_id)?.name}
          selectedRef={selectedRef} focus={r => { setRef(r); if (r) { setSolo(true); showStage(); } }}
          patch={changes => change(active.id, changes)} swap={() => setPicker("replace")} />}
      </fieldset>

      <AssemblyAdvisor key={session} project={draft} projectId={saved?.id} selected={active} selectedRef={selectedRef}
        candidate={next} invalid={stale} />
    </div>
    {picker && <AssemblyPicker catalog={catalog} lines={draft.lines} original={picker === "replace" ? active : undefined}
      choose={choose} cancel={() => setPicker(undefined)} />}
  </div>;
}
