import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight, BookOpen, FileText, FileUp, MessageCircle, Plus, Search, Trash2, X,
} from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import { DOC_TYPES, type DocType } from "@drone/ui";
import { AlertBanner, EmptyState, ErrorState, LoadingState, Modal, Pagination } from "../components";
import { adminDocTypeLabel, formatBytes, formatDateTime, getErrorMessage } from "../lib/utils";

export const sagApi = "/api/v1/admin/sag2";
const sourceKey = ["admin", "sag2", "sources"];

export interface SagSource {
  id: string;
  kind: "file" | "text" | "document";
  title: string;
  url: string | null;
  document_id: string | null;
  document_type: DocType | null;
  enabled: boolean;
  available: boolean;
  chunk_count: number;
  updated_at: string;
}

export function useSources() {
  return useQuery({
    queryKey: sourceKey,
    queryFn: async () => (await api<{ items: SagSource[] }>(sagApi + "/sources")).items,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
}

export function SourceLink({ url, title }: { url: string | null; title: string }) {
  if (!url || !/^(https?:\/\/|\/(?:tutorials|issues|process)\/)/i.test(url)) {
    return <span>{title}</span>;
  }
  const href = import.meta.env.DEV && url.startsWith("/")
    ? `${location.protocol}//${location.hostname}:3000${url}` : url;
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {title} <ArrowUpRight size={13} aria-hidden />
    </a>
  );
}

interface SiteDocument {
  id: string;
  title: string;
  type: DocType;
  has_unpublished_changes: boolean;
  published_at: string;
}

type SourceAction =
  | { type: "add"; documentId: string }
  | { type: "remove"; source: SagSource }
  | { type: "toggle"; source: SagSource };

async function changeSource(action: SourceAction) {
  if (action.type === "add") {
    await apiJson(sagApi + "/sources/document", "POST", { document_id: action.documentId });
    return;
  }
  const path = sagApi + "/sources/" + encodeURIComponent(action.source.id);
  if (action.type === "remove") {
    await api(path, { method: "DELETE" });
  } else {
    await apiJson(path, "PATCH", { enabled: !action.source.enabled });
  }
}

export type LibraryTab = "library" | "site" | "import";

interface LibraryProps {
  initialTab: LibraryTab;
  sources: SagSource[];
  askSource: (id: string) => void;
}

export function AssistantSources({ initialTab, sources, askSource }: LibraryProps) {
  const client = useQueryClient();
  const [tab, setTab] = useState<LibraryTab>(initialTab);
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 12;
  const site = useQuery({
    queryKey: ["admin", "documents", "sag2", page, type, search],
    enabled: tab === "site",
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        page: String(page), page_size: String(pageSize), q: search.trim(), status: "published",
      });
      if (type) params.set("type", type);
      return api<{ items: SiteDocument[]; total: number }>("/api/v1/admin/documents?" + params, { signal });
    },
  });
  const change = useMutation({
    mutationFn: changeSource,
    onSuccess: () => client.invalidateQueries({ queryKey: sourceKey }),
  });
  const indexed = new Map(sources.filter(s => s.document_id).map(s => [s.document_id, s]));
  const matches = sources.filter(s => s.title.toLowerCase().includes(search.trim().toLowerCase()));
  const visiblePage = Math.min(page, Math.max(1, Math.ceil(matches.length / pageSize)));
  const offset = (visiblePage - 1) * pageSize;

  function switchTab(next: LibraryTab) {
    change.reset();
    setSearch("");
    setPage(1);
    setTab(next);
  }

  return (
    <section className="sag-library">
      <div className="sag-library-bar" aria-busy={change.isPending}>
        <div className="sag-segment" role="group" aria-label="资料来源">
          <button type="button" aria-pressed={tab === "library"} onClick={() => switchTab("library")}>
            已入库 {sources.length}
          </button>
          <button type="button" aria-pressed={tab === "site"} onClick={() => switchTab("site")}>站内内容</button>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setTab("import")}>
          <Plus size={16} /> 添加资料
        </button>
      </div>
      <div className="sag-filters">
        <label className="sag-search">
          <Search size={16} />
          <input
            type="search" aria-label="搜索资料" value={search}
            onChange={e => { setSearch(e.target.value); setPage(1); }}
            placeholder={tab === "site" ? "搜索已发布的教程、问题和笔记" : "搜索资料标题"}
          />
        </label>
        {tab === "site" && (
          <select className="input" aria-label="内容类型" value={type} onChange={e => { setType(e.target.value); setPage(1); }}>
            <option value="">全部类型</option>
            {DOC_TYPES.map(t => <option key={t.value} value={t.value}>{adminDocTypeLabel(t.value)}</option>)}
          </select>
        )}
      </div>
      {change.isError && (
        <AlertBanner kind="error" message={getErrorMessage(change.error, "资料更新失败，请检查发布状态再重试")} onClose={change.reset} />
      )}
      {tab === "site" ? (
        <>
          <p className="sag-note">勾选后使用当前公开版本。内容更新时跟随发布，下架后停止检索。</p>
          {site.isPending ? <LoadingState /> : site.isError ? (
            <ErrorState message="获取已发布内容失败" onRetry={() => site.refetch()} />
          ) : (
            <>
              {!site.data.items.length && <EmptyState title="没有符合条件的已发布内容" />}
              {site.data.items.map(doc => {
                const source = indexed.get(doc.id);
                const pending = change.isPending && (
                  change.variables.type === "add"
                    ? change.variables.documentId === doc.id
                    : change.variables.source.document_id === doc.id
                );
                const checked = pending
                  ? change.variables.type === "add" || !change.variables.source.enabled
                  : !!source?.enabled;
                return (
                  <label className="sag-row sag-doc" key={doc.id}>
                    <input type="checkbox" aria-label={doc.title} checked={checked} disabled={change.isPending}
                      onChange={() => change.mutate(source ? { type: "toggle", source } : { type: "add", documentId: doc.id })} />
                    <span className="sag-row-copy">
                      <strong>{doc.title}</strong>
                      <span>{adminDocTypeLabel(doc.type)} · {formatDateTime(doc.published_at)}
                        {doc.has_unpublished_changes && " · 有未发布改动"}
                      </span>
                    </span>
                    {pending ? <span className="sag-note" role="status">同步中…</span> : source?.enabled && (
                      <span className="sag-index-status">{source.available ? "已入库" : "暂不可用"}</span>
                    )}
                  </label>
                );
              })}
              <Pagination page={page} total={site.data.total} pageSize={pageSize} onChange={setPage} />
            </>
          )}
        </>
      ) : (
        <>
          {!matches.length && (
            <EmptyState title={search ? "未找到匹配的资料" : "知识库还没有资料"}
              description={!search ? "可添加文件、粘贴正文，或在站内内容中勾选已发布的文章。" : undefined} />
          )}
          {matches.slice(offset, offset + pageSize).map(source => {
            const kind = source.document_type ? adminDocTypeLabel(source.document_type) : source.kind === "file" ? "文件" : "文本";
            const active = source.enabled && source.available;
            return (
              <div className="sag-row" key={source.id}>
                <span className="sag-file-icon">{source.document_type ? <BookOpen size={17} /> : <FileText size={17} />}</span>
                <div className="sag-row-copy">
                  <strong><SourceLink url={source.url} title={source.title} /></strong>
                  <span>{kind} · {source.chunk_count} 个片段 · {formatDateTime(source.updated_at)}</span>
                </div>
                <div className="sag-actions">
                  {active && (
                    <button type="button" className="sag-action" onClick={() => askSource(source.id)}>
                      <MessageCircle size={14} /> 提问
                    </button>
                  )}
                  {source.available ? (
                    <button type="button" className="sag-switch" role="switch" title={active ? "停用" : "启用"}
                      aria-label={`用于检索 ${source.title}`} aria-checked={active} disabled={change.isPending}
                      onClick={() => change.mutate({ type: "toggle", source })} />
                  ) : <span className="sag-note">暂不可用</span>}
                  <button type="button" className="sag-icon" aria-label={`移除 ${source.title}`} title="从知识库移除"
                    disabled={change.isPending} onClick={() => {
                      if (window.confirm(`确认从知识库移除「${source.title}」？`)) change.mutate({ type: "remove", source });
                    }}>
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            );
          })}
          <Pagination page={visiblePage} total={matches.length} pageSize={pageSize} onChange={setPage} />
        </>
      )}
      {tab === "import" && <SourceImport close={() => switchTab("library")} />}
    </section>
  );
}

interface IncomingFile {
  file: File;
  status: "queued" | "parsing" | "done" | "failed";
  detail: string;
}

function SourceImport({ close }: { close: () => void }) {
  const client = useQueryClient();
  const [kind, setKind] = useState<"file" | "text">("file");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [content, setContent] = useState("");
  const [files, setFiles] = useState<IncomingFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const single = kind === "text" || files.length < 2;
  const finished = kind === "file" && files.length > 0 && files.every(item => item.status === "done");
  const ready = kind === "text" ? !!title.trim() && !!content.trim() : files.length > 0;

  function stageFiles(list: FileList | null) {
    if (!list || !list.length || busy) return;
    const staged = Array.from(list);
    const bad = staged.find(f => !/\.(md|markdown|txt|pdf)$/i.test(f.name) || !f.size || f.size > 10 * 1024 ** 2);
    if (bad) {
      setError(`「${bad.name}」不符合格式或大小要求，请重新选择。`);
      return;
    }
    setError("");
    setFiles(staged.map(file => ({ file, status: "queued", detail: formatBytes(file.size) })));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    if (finished) return close();
    setError("");
    setBusy(true);
    try {
      if (kind === "text") {
        await apiJson(sagApi + "/sources/text", "POST", { title: title.trim(), url: url.trim() || undefined, content });
        await client.invalidateQueries({ queryKey: sourceKey });
        close();
        return;
      }
      // Sequential uploads bound PDF parsing work and retain successful rows on retry.
      const queue = files.slice();
      for (const [index, item] of queue.entries()) {
        if (item.status === "done") continue;
        const data = new FormData();
        data.append("file", item.file);
        if (single && title.trim()) data.append("title", title.trim());
        if (single && url.trim()) data.append("url", url.trim());
        queue[index] = { ...item, status: "parsing", detail: "解析中…" };
        setFiles(queue.slice());
        try {
          const source = await api<SagSource>(sagApi + "/sources/file", { method: "POST", body: data });
          queue[index] = { ...item, status: "done", detail: `已入库 · ${source.chunk_count} 个片段` };
        } catch (err) {
          queue[index] = { ...item, status: "failed", detail: getErrorMessage(err, "解析失败，请检查文件") };
        }
        setFiles(queue.slice());
      }
      await client.invalidateQueries({ queryKey: sourceKey });
    } catch (err) {
      setError(getErrorMessage(err, "导入失败，请检查正文和来源链接"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title="添加资料" onClose={() => { if (!busy) close(); }}>
      <form onSubmit={submit} className="sag-import">
        <div className="sag-segment" role="group" aria-label="导入方式">
          <button type="button" disabled={busy} aria-pressed={kind === "file"} onClick={() => { setKind("file"); setError(""); }}>上传文件</button>
          <button type="button" disabled={busy} aria-pressed={kind === "text"} onClick={() => { setKind("text"); setError(""); }}>粘贴正文</button>
        </div>
        {kind === "file" && (
          <>
            <input ref={input} type="file" hidden multiple accept=".pdf,.md,.markdown,.txt" aria-label="选择资料文件"
              onChange={event => { stageFiles(event.target.files); event.target.value = ""; }} />
            <button type="button" disabled={busy} className={`sag-drop ${dragging ? "sag-dragging" : ""}`}
              onClick={() => input.current?.click()}
              onDragOver={event => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={event => { event.preventDefault(); setDragging(false); stageFiles(event.dataTransfer.files); }}>
              <FileUp size={24} />
              选择文件或拖到这里
              <span className="sag-note">PDF、Markdown 或 TXT，每份不超过 10 MiB</span>
            </button>
            <div aria-live="polite">
              {files.map((item, i) => (
                <div className="sag-row" key={i}>
                  <span className="sag-row-copy">
                    <strong>{item.file.name}</strong>
                    <span className={item.status === "failed" ? "sag-error" : ""}>{item.detail}</span>
                  </span>
                  {item.status !== "done" && (
                    <button type="button" aria-label={`移除 ${item.file.name}`} className="sag-icon" disabled={busy}
                      onClick={() => setFiles(files.filter((_, index) => index !== i))}><X size={14} /></button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
        {single && !finished && (
          <>
            <label className="form-group">
              <span className="form-label">资料标题{kind === "file" && "（可选）"}</span>
              <input className="input" disabled={busy} maxLength={200} value={title} onChange={e => setTitle(e.target.value)} required={kind === "text"} />
            </label>
            <label className="form-group">
              <span className="form-label">来源链接（可选）</span>
              <input type="url" className="input" disabled={busy} maxLength={2048} value={url} onChange={e => setUrl(e.target.value)} placeholder="https://" />
            </label>
          </>
        )}
        {kind === "text" && (
          <label className="form-group">
            <span className="form-label">正文</span>
            <textarea className="input" required disabled={busy} rows={7} maxLength={2_000_000} value={content} onChange={e => setContent(e.target.value)} />
          </label>
        )}
        {error && <AlertBanner kind="error" message={error} />}
        <div className="modal-footer">
          {!finished && <button type="button" className="btn" disabled={busy} onClick={close}>关闭</button>}
          <button type="submit" className="btn btn-primary" disabled={busy || !ready}>
            {finished ? "查看知识库" : busy ? "正在解析…" : "解析并入库"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
