import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, Box, Braces, Check, ChevronRight, Circle,
  CornerDownRight, Eye, FilePenLine, Image, ListChecks, ListTree, Plus, Save, Sigma, Table2, Trash2, Upload, X,
} from "lucide-react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { api, apiJson } from "@drone/api-client";
import { flowNumbers, type AdminFlow, type FlowContent, type FlowSection } from "@drone/ui";
import { FlowArt } from "@drone/ui/flow-art";
import pcbPhoto from "@drone/ui/pcb-photo.jpg";
import { renderMarkdown } from "@drone/content-renderer";
import { AlertBanner, EmptyState, ErrorState, ExpandableField, LoadingState, PageHeader, StatusBadge } from "../components";
import { formatDateTime, getErrorMessage } from "../lib/utils";
import { usePublishedPages } from "./BookChapterPicker";
import "./flow.css";

const stageUrl = "/api/v1/admin/flows";
const assetsUrl = "/api/v1/admin/assets";
const flowKey = ["admin", "flows"];
const publicPage = (import.meta.env.DEV ? location.protocol + "//" + location.hostname + ":3000" : "") + "/process";
const presets = {
  cover: { frame: "框架", pcb: "电路板", assembly: "组装", vision: "视觉" },
  image: { schematic: "电路示意图", "pcb-photo": "参考实物图", "rc-plot": "仿真曲线" },
  model: { pcb: "电路板示意模型" },
};
const blocks = [
  ["image", "图片", Image], ["model", "模型", Box], ["parameters", "参数表", Table2],
  ["formula", "公式", Sigma], ["code", "代码", Braces], ["checklist", "清单", ListChecks],
] as const;
type BlockName = typeof blocks[number][0];
type Alert = { kind: "success" | "error"; message: string };
type UploadFile = (file: File, model: boolean, done: (id: string) => void) => void;
type StageList = { items: AdminFlow[] };
const emptySection: FlowSection = {
  title: "", depth: 1, body: "", image: "", caption: "", model: "", parameters: [],
  formula: "", code: "", language: "", checklist: [],
};

function content({ title, summary, sort_order, cover, sections, references }: FlowContent): FlowContent {
  return { title, summary, sort_order, cover, sections, references };
}

function StageArt({ name }: { name: string }) {
  if (!name) return <ListTree size={30} />;
  if (name === "pcb-photo") return <img src={pcbPhoto} alt="参考实物图" />;
  if (Object.hasOwn(presets.cover, name) || Object.hasOwn(presets.image, name)) return <FlowArt name={name} />;
  return <img src={assetsUrl + "/" + name} alt="上传图片" />;
}

function State({ stage }: { stage: AdminFlow }) {
  if (!stage.published) return <StatusBadge>草稿</StatusBadge>;
  return stage.has_unpublished_changes
    ? <StatusBadge tone="warn">有未发布修改</StatusBadge>
    : <StatusBadge tone="ok">已发布</StatusBadge>;
}

function Attachment({ field, value, change, upload }: {
  field: keyof typeof presets; value: string; change: (id: string) => void; upload: UploadFile;
}) {
  const model = field === "model";
  const label = field === "cover" ? "封面" : model ? "模型" : "图片";
  const input = useRef<HTMLInputElement>(null);
  const custom = !!value && !Object.hasOwn(presets[field], value);
  return (
    <div className="flow-file">
      {!model && value && <div className="flow-art"><StageArt name={value} /></div>}
      <div>
        <div className="flow-inline">
          <select className="input" aria-label={label + "素材"} value={value} onChange={e => change(e.target.value)}>
            <option value="">无{label}</option>
            {Object.entries(presets[field]).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            {custom && <option value={value}>已上传的{label}</option>}
          </select>
          <button className="btn btn-sm" onClick={() => input.current?.click()}>
            <Upload size={14} />{custom ? "替换" : "上传"}{label}
          </button>
          <input ref={input} hidden type="file" aria-label={"选择" + label + "文件"}
            accept={model ? ".glb,model/gltf-binary" : "image/jpeg,image/png,image/webp"}
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) upload(file, model, change);
            }} />
          {custom && <a className="small" target="_blank" rel="noreferrer" href={assetsUrl + "/" + value}>
            {model ? "下载模型" : "查看原图"} ↗
          </a>}
        </div>
        <p className="form-hint">{model
          ? "GLB 2.0 静态模型，最大 20 MiB。请内嵌贴图，不含外链、压缩插件或动画。"
          : "JPG、PNG 或 WebP，最大 10 MiB。"}</p>
      </div>
    </div>
  );
}

function Formula({ value }: { value: string }) {
  if (!value.trim()) return null;
  try {
    const html = katex.renderToString(value, { displayMode: true, trust: false, maxSize: 20, maxExpand: 500 });
    return <div className="flow-formula" dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return <p className="small text-danger" role="alert">公式无法排版，请检查 LaTeX 语法，无需包裹 $ 符号。</p>;
  }
}

function SectionPreview({ section, number }: { section: FlowSection; number: string }) {
  const template = document.createElement("template");
  template.innerHTML = renderMarkdown(section.body, assetsUrl);
  for (const img of template.content.querySelectorAll("img")) {
    if (!img.getAttribute("src")?.startsWith(assetsUrl + "/")) img.replaceWith(img.alt);
  }
  return (
    <article className="flow-preview prose">
      <h2>{number} {section.title || "未命名小节"}</h2>
      <div dangerouslySetInnerHTML={{ __html: template.innerHTML }} />
      {section.image && <figure className="flow-figure">
        <StageArt name={section.image} />
        {section.caption && <figcaption>{section.caption}</figcaption>}
      </figure>}
      {section.model && <p className="flow-inline"><Box size={17} />
        {section.model === "pcb" ? "电路板示意模型" : "已上传 GLB 模型"} · 发布后可在展示端交互查看
      </p>}
      {!!section.parameters.length && <table>
        <thead><tr><th>参数</th><th>取值</th><th>单位</th></tr></thead>
        <tbody>{section.parameters.map((row, i) => <tr key={i}>
          <td>{row.name}</td><td>{row.value}</td><td>{row.unit}</td>
        </tr>)}</tbody>
      </table>}
      <Formula value={section.formula} />
      {section.code && <><small>{section.language}</small><pre><code>{section.code}</code></pre></>}
      {section.checklist.filter(Boolean).map((item, i) => <p key={i} className="flow-inline"><Circle size={12} />{item}</p>)}
    </article>
  );
}

function ExtraFields({ section: s, update, upload }: {
  section: FlowSection; update: (partial: Partial<FlowSection>) => void; upload: UploadFile;
}) {
  const [open, setOpen] = useState<BlockName[]>(() => blocks.filter(([k]) => s[k].length).map(([k]) => k));
  return (
    <>
      <div className="flow-inline flow-tools" role="group" aria-label="可选内容">
        {blocks.map(([key, label, Icon]) => (
          <button className="btn btn-sm" key={key} aria-pressed={open.includes(key)}
            onClick={() => setOpen(open.includes(key) ? open.filter(k => k !== key) : [...open, key])}>
            <Icon size={14} />{label}{!!s[key].length && <Check size={13} />}
          </button>
        ))}
      </div>
      {blocks.filter(([key]) => open.includes(key)).map(([key, label]) => (
        <section className="flow-block" key={key}>
          <div className="flow-row">
            <h3>{label}</h3>
            <button className="btn btn-sm btn-ghost" aria-label={"移除" + label} title={"移除" + label}
              onClick={() => {
                if (s[key].length && !confirm("确定移除本节的" + label + "？")) return;
                update({ [key]: emptySection[key], ...(key === "image" ? { caption: "" } : key === "code" ? { language: "" } : {}) });
                setOpen(open.filter(k => k !== key));
              }}><Trash2 size={14} /></button>
          </div>
          {key === "image" && <>
            <Attachment field="image" value={s.image} change={image => update({ image })} upload={upload} />
            <ExpandableField value={s.caption} maxLength={1000} placeholder="图注、来源或拍摄环境" aria-label="图注"
              onChange={e => update({ caption: e.target.value })} />
          </>}
          {key === "model" && <Attachment field="model" value={s.model} change={model => update({ model })} upload={upload} />}
          {key === "parameters" && <>
            {s.parameters.map((row, i) => <div className="flow-params" key={i}>
              {(["name", "value", "unit"] as const).map((item, col) => {
                const name = ["参数名称", "参数值", "单位"][col];
                return <ExpandableField key={item} aria-label={name + (i + 1)} value={row[item]} maxLength={[100, 500, 50][col]}
                  placeholder={name} onChange={e => update({ parameters: s.parameters.map((p, j) =>
                    i === j ? { ...p, [item]: e.target.value } : p) })} />;
              })}
              <button className="btn btn-ghost" aria-label={"删除参数" + (i + 1)}
                onClick={() => update({ parameters: s.parameters.filter((_, j) => i !== j) })}><X size={15} /></button>
            </div>)}
            <button className="btn btn-sm" disabled={s.parameters.length >= 100}
              onClick={() => update({ parameters: [...s.parameters, { name: "", value: "", unit: "" }] })}>
              <Plus size={14} /> 添加参数
            </button>
          </>}
          {key === "formula" && <>
            <ExpandableField className="input flow-code" rows={2} aria-label="LaTeX 公式" placeholder="输入 LaTeX，例如 E = mc^2"
              maxLength={4000} value={s.formula} onChange={e => update({ formula: e.target.value })} spellCheck={false} />
            <Formula value={s.formula} />
          </>}
          {key === "code" && <>
            <ExpandableField aria-label="代码语言" placeholder="代码语言，例如 Python" maxLength={40}
              value={s.language} onChange={e => update({ language: e.target.value })} />
            <ExpandableField aria-label="代码内容" placeholder="粘贴代码" className="input flow-code" spellCheck={false}
              rows={5} maxLength={50000} value={s.code} onChange={e => update({ code: e.target.value })} />
          </>}
          {key === "checklist" && <ExpandableField aria-label="清单内容" value={s.checklist.join("\n")} rows={4}
            placeholder="每行一个检查项，最多 100 项，每项最多 500 字"
            onChange={e => update({ checklist: e.target.value.split("\n") })} />}
        </section>
      ))}
    </>
  );
}


// Move a heading with all of its descendants. Never silently re-parent its children.
function afterBranch(sections: FlowSection[], index: number) {
  let end = index + 1;
  while (end < sections.length && sections[end].depth > sections[index].depth) end++;
  return end;
}

function SectionActions({ index, sections, change }: {
  index: number; sections: FlowSection[]; change: (sections: FlowSection[], active: number) => void;
}) {
  const { depth, title } = sections[index];
  const end = afterBranch(sections, index);
  const branch = sections.slice(index, end);
  let prior = index - 1;
  while (prior >= 0 && sections[prior].depth > depth) prior--;
  const next = sections[end]?.depth === depth ? afterBranch(sections, end) : end;
  const hasChildren = branch.length > 1;
  const maxDepth = Math.min((sections[index - 1]?.depth || 0) + 1, 3 - Math.max(...branch.map(s => s.depth)) + depth);
  const full = sections.length >= 100;
  function add(level: FlowSection["depth"]) {
    change([...sections.slice(0, end), { ...emptySection, depth: level }, ...sections.slice(end)], end);
  }
  return <>
    <div className="flow-row flow-structure">
      <select className="input" aria-label="小节层级" value={depth} onChange={e => {
        const delta = Number(e.target.value) - depth;
        change([...sections.slice(0, index), ...branch.map(s => ({ ...s, depth: (s.depth + delta) as FlowSection["depth"] })),
          ...sections.slice(end)], index);
      }}>
        {["一级", "二级", "三级"].map((label, i) => <option key={label} disabled={i >= maxDepth} value={i + 1}>{label}</option>)}
      </select>
      <div className="flow-inline">
        <button className="btn btn-sm" onClick={() => add(depth)} disabled={full}><Plus size={14} />同级</button>
        <button className="btn btn-sm" onClick={() => add((depth + 1) as FlowSection["depth"])} disabled={full || depth === 3}>
          <CornerDownRight size={14} />下级
        </button>
        <button className="btn btn-ghost" title="上移至同级前一节" aria-label="上移小节"
          disabled={sections[prior]?.depth !== depth} onClick={() =>
            change([...sections.slice(0, prior), ...branch, ...sections.slice(prior, index), ...sections.slice(end)], prior)}>
          <ArrowUp size={16} />
        </button>
        <button className="btn btn-ghost" title="下移至同级后一节" aria-label="下移小节"
          disabled={next === end} onClick={() =>
            change([...sections.slice(0, index), ...sections.slice(end, next), ...branch, ...sections.slice(next)], index + next - end)}>
          <ArrowDown size={16} />
        </button>
        <button className="btn btn-ghost" title="删除小节" aria-label="删除小节" onClick={() => {
          if (!confirm("确认删除「" + (title || "未命名小节") + "」" + (hasChildren ? "及其下级内容" : "") + "？")) return;
          change([...sections.slice(0, index), ...sections.slice(end)], index - 1);
        }}><Trash2 size={15} /></button>
      </div>
    </div>
    {hasChildren && <small className="form-hint">移动、改层级或删除本节时，会同时处理下属的 {branch.length - 1} 个小节。</small>}
  </>;
}

function StageFields({ data, update, upload }: {
  data: FlowContent; update: (patch: Partial<FlowContent>) => void; upload: UploadFile;
}) {
  const pages = usePublishedPages();
  const options = (pages.data ?? []).map(page => ({
    title: ({ workflow: "教程", process: "笔记", issue: "问题" })[page.type] + " · " + page.title,
    url: ({ workflow: "/tutorials/", process: "/process/", issue: "/issues/" })[page.type] + encodeURIComponent(page.slug),
  })).filter(item => !data.references.some(ref => ref.url === item.url));
  return (
    <>
      <div className="flow-basics">
        <label className="form-group">
          <span className="form-label">步骤名称 *</span>
          <ExpandableField required placeholder="例如，飞控 PCB 设计" maxLength={150}
            value={data.title} onChange={e => update({ title: e.target.value })} />
        </label>
        <label className="form-group">
          <span className="form-label">排序值，越小越靠前</span>
          <input className="input" type="number" min={-2147483648} max={2147483647} step={1}
            value={Number.isFinite(data.sort_order) ? data.sort_order : ""}
            onChange={e => update({ sort_order: e.target.valueAsNumber })} />
        </label>
      </div>
      <label className="form-group">
        <span className="form-label">步骤简介</span>
        <ExpandableField rows={3} value={data.summary} maxLength={1000} onChange={e => update({ summary: e.target.value })}
          placeholder="简要说说这一步要解决的问题和取得的成果" />
      </label>
      <div className="form-group">
        <span className="form-label">封面</span>
        <Attachment field="cover" value={data.cover} change={cover => update({ cover })} upload={upload} />
      </div>
      <div className="flow-block">
        <div className="flow-row">
          <h3>参考资料</h3>
          <button className="btn btn-sm" disabled={data.references.length >= 30}
            onClick={() => update({ references: [...data.references, { title: "", url: "" }] })}>
            <Plus size={14} /> 添加链接
          </button>
        </div>
        <select className="input" aria-label="关联已发布的站内内容" value=""
          disabled={!options.length || data.references.length >= 30}
          onChange={event => {
            const chosen = options.find(item => item.url === event.target.value);
            if (chosen) update({ references: [...data.references, chosen] });
          }}>
          <option value="">{pages.isError ? "暂时无法读取站内内容，可手动添加链接" : pages.isPending ? "正在读取站内内容…" :
            options.length ? "关联已发布的教程、问题或笔记…" : "暂无更多可关联的内容"}</option>
          {options.map(item => <option key={item.url} value={item.url}>{item.title}</option>)}
        </select>
        {!data.references.length && <small className="form-hint">选中的内容会显示在本阶段末尾，也可以手动添加外部资料。</small>}
        {data.references.map((ref, i) => <div className="flow-reference" key={i}>
          <ExpandableField value={ref.title} aria-label={"资料标题" + (i + 1)} maxLength={200} placeholder="资料标题"
            onChange={e => update({ references: data.references.map((r, j) => j === i ? { ...r, title: e.target.value } : r) })} />
          <ExpandableField value={ref.url} aria-label={"资料网址" + (i + 1)} maxLength={2048} placeholder="完整网址或 / 开头的站内路径"
            onChange={e => update({ references: data.references.map((r, j) => j === i ? { ...r, url: e.target.value } : r) })} />
          <button className="btn btn-ghost" aria-label={"删除资料" + (i + 1)}
            onClick={() => update({ references: data.references.filter((_, j) => i !== j) })}><X size={15} /></button>
        </div>)}
      </div>
    </>
  );
}

function validSource(url: string) {
  if (/[\s\\\x00-\x1f]/.test(url) || !/^(?:https?:\/\/|\/(?!\/))/i.test(url)) return false;
  try {
    const parsed = new URL(url, location.origin);
    return !parsed.username && !parsed.password;
  } catch { return false; }
}

function FlowEditor({ initial, nextOrder, refresh }: {
  initial?: AdminFlow; nextOrder: number; refresh: (stage: AdminFlow | null) => void;
}) {
  const [base, setBase] = useState(initial);
  const [data, setData] = useState<FlowContent>(() => initial ? content(initial)
    : { title: "", summary: "", sort_order: nextOrder, cover: "", sections: [], references: [] });
  const [dirty, setDirty] = useState(false);
  const [index, setIndex] = useState(-1);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState<Alert>();
  const [revision, setRevision] = useState(0);
  const cache = useQueryClient();
  const numbers = flowNumbers(data.sections);
  const section = data.sections[index];
  const full = data.sections.length >= 100;

  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    const check = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const link = e.target.closest("a");
      if (link && !link.target && (busy || !confirm("还有未保存的修改，确定离开吗？"))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", check, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", check, true);
    };
  }, [dirty, busy]);

  function update(patch: Partial<FlowContent>) {
    setData(prev => ({ ...prev, ...patch }));
    setFeedback(undefined);
    setDirty(true);
  }
  function editSection(patch: Partial<FlowSection>) {
    update({ sections: data.sections.map((s, i) => index === i ? { ...s, ...patch } : s) });
  }
  function select(i: number) {
    setIndex(i);
    window.scrollTo({ top: 0 });
  }
  function restructure(sections: FlowSection[], active: number) {
    update({ sections });
    setRevision(prev => prev + 1);
    select(active);
  }
  function invalid(i: number, message: string) {
    setPreview(false);
    select(i);
    setFeedback({ kind: "error", message });
  }

  const upload: UploadFile = async (file, model, done) => {
    const limit = model ? 20 : 10;
    if (file.size > limit * 1024 * 1024) return invalid(index, "文件最大为 " + limit + " MiB。");
    setFeedback(undefined);
    setBusy("正在上传 " + file.name);
    try {
      const body = new FormData();
      body.append("file", file);
      const asset = await api<{ id: string }>(assetsUrl, { method: "POST", body });
      done(asset.id);
      void cache.invalidateQueries({ queryKey: ["admin", "assets"] });
      setFeedback({ kind: "success", message: "已上传「" + file.name + "」。保存草稿后将保留引用。" });
    } catch (error) { invalid(index, getErrorMessage(error, "上传失败，请检查文件格式与大小。")); }
    finally { setBusy(""); }
  };

  async function save(publish: boolean) {
    if (busy) return;
    const payload = content(data);
    payload.references = data.references.map(r => ({ title: r.title.trim(), url: r.url.trim() })).filter(r => r.title || r.url);
    payload.sections = data.sections.map(s => ({
      ...s, parameters: s.parameters.filter(row => row.name || row.value || row.unit),
      checklist: s.checklist.map(t => t.trim()).filter(Boolean),
    }));
    if (!payload.title.trim()) return invalid(-1, "请填写步骤名称。");
    if (!Number.isInteger(payload.sort_order) || payload.sort_order < -2147483648 || payload.sort_order > 2147483647) {
      return invalid(-1, "请填写有效的整数排序值。");
    }
    if (payload.references.some(ref => !ref.title || !validSource(ref.url))) return invalid(-1, "请核对参考资料的标题、网址或站内路径。");
    for (const [i, s] of payload.sections.entries()) {
      if (!s.title.trim()) return invalid(i, "请填写第 " + numbers[i] + " 节的标题。");
      if (s.checklist.length > 100 || s.checklist.some(item => item.length > 500)) return invalid(i, "清单最多 100 项，每项最多 500 字。");
      if (s.parameters.some(p => !p.name.trim() || !p.value.trim())) return invalid(i, "请填写参数名称和取值。");
      if (publish && s.formula.trim()) {
        try { katex.renderToString(s.formula, { trust: false, maxSize: 20, maxExpand: 500 }); }
        catch { return invalid(i, "请先修正第 " + numbers[i] + " 节的公式。"); }
      }
    }
    setFeedback(undefined);
    setBusy(publish ? "正在发布…" : "正在保存…");
    let saved = base;
    try {
      if (!base || dirty) {
        saved = base ? await apiJson<AdminFlow>(stageUrl + "/" + base.id, "PUT", { ...payload, expected_version: base.version })
          : await apiJson<AdminFlow>(stageUrl, "POST", payload);
      }
      if (!saved) return;
      if (publish) saved = await apiJson<AdminFlow>(stageUrl + "/" + saved.id + "/publish", "POST", { expected_version: saved.version });
      success(saved, { kind: "success", message: publish ? "已发布，可前往展示端查看。" : "草稿已保存。" });
    } catch (err) {
      const message = getErrorMessage(err, "保存失败，请核对填写内容。");
      if (saved && saved !== base) success(saved, { kind: "error", message: "草稿已保存，发布失败。" + message });
      else { setFeedback({ kind: "error", message }); window.scrollTo({ top: 0 }); }
    } finally { setBusy(""); }
  }

  function success(item: AdminFlow, notice: Alert) {
    setBase(item);
    setData(content(item));
    setDirty(false);
    setFeedback(notice);
    refresh(item);
    window.scrollTo({ top: 0 });
  }

  async function remove() {
    if (!base || busy || dirty) return;
    if (!confirm(base.published ? "确认从展示端下架该步骤？草稿将保留。" : "确定删除该步骤？所有小节将一并删除。")) return;
    setBusy(base.published ? "正在下架…" : "正在删除…");
    setFeedback(undefined);
    try {
      const path = stageUrl + "/" + base.id;
      if (base.published) {
        success(await apiJson<AdminFlow>(path + "/unpublish", "POST", { expected_version: base.version }),
          { kind: "success", message: "已下架，草稿仍保留。" });
      } else {
        await api(path + "?expected_version=" + base.version, { method: "DELETE" });
        refresh(null);
      }
    } catch (err) { setFeedback({ kind: "error", message: getErrorMessage(err) }); }
    finally { setBusy(""); }
  }


  return (
    <>
      <div className="flow-row flow-breadcrumb">
        <Link to="/flows"><ArrowLeft size={15} /> 全部步骤</Link>
        {base?.published && <a target="_blank" rel="noreferrer" href={publicPage + "?stage=" + base.id}>
          已发布版本 <ArrowUpRight size={14} />
        </a>}
      </div>
      <PageHeader title={data.title || (base ? "编辑步骤" : "新建步骤")}
        subtitle={dirty ? "有未保存的修改" : base ? "更新于 " + formatDateTime(base.updated_at) : "先写步骤概览，再逐节补充细节。"}
        actions={<>
          <button className="btn btn-sm" disabled={!!busy} onClick={() => setPreview(!preview)}>
            {preview ? <><FilePenLine size={15} /> 继续编辑</> : <><Eye size={15} /> 预览</>}
          </button>
          <button className="btn btn-sm" disabled={!!busy || (!!base && !dirty)} onClick={() => void save(false)}>
            <Save size={15} />保存草稿
          </button>
          <button className="btn btn-primary btn-sm" disabled={!!busy || (base?.published && !base.has_unpublished_changes && !dirty)}
            onClick={() => void save(true)}>{base?.published ? "发布修改" : "发布步骤"}<ArrowUpRight size={15} /></button>
        </>} />
      {feedback && <AlertBanner {...feedback} onClose={() => setFeedback(undefined)} />}
      {busy && <AlertBanner kind="info" message={busy} />}
      <fieldset className="flow-editor" disabled={!!busy}>
        <nav className="flow-nav" aria-label="步骤大纲">
          <div className="flow-row">
            <h2><ListTree size={16} /> 步骤大纲</h2>
            {base && <State stage={base} />}
          </div>
          <div className="flow-outline">
            <button aria-current={index < 0} onClick={() => select(-1)}>步骤概览</button>
            {data.sections.map((s, i) => <button key={i} aria-current={index === i}
              style={{ paddingLeft: 12 + (s.depth - 1) * 10 }} onClick={() => select(i)}>
              <span>{numbers[i]}</span>{s.title || "未命名小节"}
            </button>)}
          </div>
          <button className="btn btn-sm flow-add" disabled={full}
            onClick={() => { setPreview(false); restructure([...data.sections, { ...emptySection }], data.sections.length); }}>
            <Plus size={14} /> 添加小节
          </button>
        </nav>
        <select className="flow-mobile input" aria-label="跳转小节" value={index} onChange={e => select(Number(e.target.value))}>
          <option value={-1}>步骤概览</option>
          {data.sections.map((s, i) => <option value={i} key={i}>{numbers[i]} {s.title || "未命名小节"}</option>)}
        </select>
        <div className="flow-edit-panel panel">
          {preview ? (
            section ? <SectionPreview section={section} number={numbers[index]} /> :
              <>
                <h2>{data.title || "步骤概览"}</h2>
                {data.cover && <figure className="flow-figure"><StageArt name={data.cover} /></figure>}
                {data.summary && <p className="flow-description">{data.summary}</p>}
                {data.sections.map((s, i) => <SectionPreview key={i} section={s} number={numbers[i]} />)}
                {!!data.references.length && <>
                  <h3>参考资料</h3>
                  {data.references.map((ref, i) => <p key={i}>{ref.title} · {ref.url}</p>)}
                </>}
              </>
          ) : section ? (
            <>
              <SectionActions index={index} sections={data.sections} change={restructure} />
              <label className="form-group">
                <span className="form-label">{numbers[index]}　小节标题 *</span>
                <ExpandableField value={section.title} maxLength={150} required placeholder="输入小节标题"
                  onChange={e => editSection({ title: e.target.value })} />
              </label>
              <label className="form-group">
                <span className="form-label">说明 <small>Markdown</small></span>
                <ExpandableField rows={6} value={section.body} maxLength={50000} placeholder="写下过程、依据和实际结果…"
                  onChange={e => editSection({ body: e.target.value })} />
              </label>
              <ExtraFields key={revision + "-" + index} section={section} update={editSection} upload={upload} />
            </>
          ) : (
            <>
              <h2>步骤概览</h2>
              <StageFields data={data} update={update} upload={upload} />
              {base && <div className="flow-row flow-danger">
                <small className="form-hint">{dirty ? "请先保存修改。" : base.published ? "下架后仅管理员可见。" : "删除后无法恢复。"}</small>
                <button className="btn btn-sm btn-danger" disabled={dirty} onClick={() => void remove()}>
                  {base.published ? "下架步骤" : "删除草稿"}
                </button>
              </div>}
            </>
          )}
          <div className="flow-row flow-next">
            {index >= 0 && <button className="btn btn-ghost btn-sm" onClick={() => select(index - 1)}>
              <ArrowLeft size={14} /> {index ? "上一节" : "步骤概览"}
            </button>}
            {index + 1 < data.sections.length && <button className="btn btn-sm" onClick={() => select(index + 1)}>
              {index < 0 ? "打开第一节" : "下一节"}<ChevronRight size={14} />
            </button>}
            {!preview && !full && <button className="btn btn-sm" onClick={() => restructure([...data.sections, { ...emptySection }], data.sections.length)}>
              <Plus size={14} /> {data.sections.length ? "末尾新增一级小节" : "添加第一节"}
            </button>}
          </div>
        </div>
      </fieldset>
    </>
  );
}

export function FlowPage() {
  const [params, setParams] = useSearchParams();
  const [deleted, setDeleted] = useState(false);
  const cache = useQueryClient();
  const flows = useQuery({ queryKey: flowKey, queryFn: () => api<StageList>(stageUrl) });
  const stage = params.get("stage");
  const items = flows.data?.items ?? [];
  const active = items.find(item => item.id === stage);
  const live = items.filter(item => item.published).length;

  useEffect(() => {
    window.scrollTo({ top: 0 });
    if (stage) setDeleted(false);
  }, [stage]);

  function refresh(item: AdminFlow | null) {
    cache.setQueryData<StageList>(flowKey, previous => {
      const rest = (previous?.items ?? []).filter(row => row.id !== (item?.id || stage));
      return { items: item ? [...rest, item].sort((a, b) => a.sort_order - b.sort_order) : rest };
    });
    void cache.invalidateQueries({ queryKey: flowKey });
    if (!item) setDeleted(true);
    if (item?.id !== stage) setParams(item ? { stage: item.id } : {}, { replace: true });
  }

  if (flows.isPending) return <LoadingState text="正在读取流程…" />;
  if (!flows.data && flows.isError) return <ErrorState message="无法加载流程。" onRetry={() => void flows.refetch()} />;
  if (stage && stage !== "new" && !active) return <EmptyState title="找不到该步骤" action={<Link className="btn" to="/flows">返回流程</Link>} />;
  return (
    <div className="flow-admin">
      {stage ? <FlowEditor initial={active} refresh={refresh} nextOrder={Math.min((items.at(-1)?.sort_order ?? 0) + 10, 2147483647)} /> :
        <>
          <PageHeader title="项目流程" subtitle={items.length + " 个步骤 · " + live + " 个已发布"}
            actions={<>
              <a className="btn btn-sm" href={publicPage} target="_blank" rel="noreferrer">浏览展示端 <ArrowUpRight size={14} /></a>
              <Link className="btn btn-sm btn-primary" to="?stage=new"><Plus size={15} /> 新建步骤</Link>
            </>} />
          {deleted && <AlertBanner kind="success" message="步骤已删除。" onClose={() => setDeleted(false)} />}
          {!items.length ? <EmptyState title="还没有项目步骤" description="从第一个成果开始，逐节记录过程和依据。"
            action={<Link className="btn btn-sm" to="?stage=new">新建步骤</Link>} /> :
            <ol className="panel flow-stages">
              {items.map((item, i) => <li key={item.id}>
                <Link to={"?stage=" + item.id} className="flow-stage" aria-label={"编辑步骤「" + item.title + "」"}>
                  <span className="flow-number">{String(i + 1).padStart(2, "0")}</span>
                  <div className="flow-art"><StageArt name={item.cover} /></div>
                  <div className="flow-brief">
                    <h2>{item.title}</h2>
                    {item.summary && <p>{item.summary}</p>}
                    <small>{item.sections.length} 个小节　·　排序 {item.sort_order}　·　{formatDateTime(item.updated_at)} 更新</small>
                  </div>
                  <State stage={item} />
                  <ChevronRight size={17} />
                </Link>
              </li>)}
            </ol>}
        </>}
    </div>
  );
}
