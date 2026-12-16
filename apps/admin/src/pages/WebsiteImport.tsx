import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, CircleCheck, Globe2, LoaderCircle, Search } from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import { AlertBanner, ExpandableField } from "../components";
import { getErrorMessage } from "../lib/utils";
import type { SagSource } from "./AssistantSources";
import "./WebsiteImport.css";

const example = "https://docs.px4.io/main/zh/";
const limit = 10;
type Page = { title: string; url: string };
type Preview = { site: string; title: string; pages: Page[]; message: string };
type ImportProps = {
  apiRoot: string;
  close: () => void;
  setBusy: (value: boolean) => void;
  refresh: () => Promise<void>;
};

export function WebsiteImport({ apiRoot, close, setBusy, refresh }: ImportProps) {
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [phase, setPhase] = useState<"preview" | "import" | "stopping" | null>(null);
  const [progress, setProgress] = useState("");
  const [current, setCurrent] = useState("");
  const [imported, setImported] = useState<Record<string, number>>({});
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const stop = useRef(false);
  const busy = phase !== null;
  const pages = preview?.pages ?? [];
  const needle = filter.trim().toLowerCase();
  const shown = pages.filter(page => [page.title, page.url].some(s => s.toLowerCase().includes(needle)));
  const hiddenCount = selected.length - shown.filter(page => selected.includes(page.url)).length;
  const importedCount = Object.keys(imported).length;

  useEffect(() => () => {
    request.current?.abort();
    stop.current = true;
  }, []);

  function changeUrl(value: string) {
    setUrl(value);
    setPreview(null);
    setProgress("");
    setImported({});
    setSelected([]);
    setFilter("");
    setError("");
  }

  async function inspect(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const target = url.trim();
    if (!URL.canParse(target) || !/^https:\/\//i.test(target)) return setError("请输入完整的 HTTPS 网页地址。");
    const parsed = new URL(target);
    if (parsed.username || parsed.password) return setError("请使用不含账号和密码的公开网址。");
    changeUrl(target);
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setPhase("preview");
    try {
      const data = await api<Preview>(apiRoot + "/web/preview", {
        method: "POST", body: JSON.stringify({ url: target }), signal: controller.signal,
      });
      if (!data.pages.length) return setError(data.message || "该页面未找到可导入的内容。");
      setPreview(data);
      setSelected([data.pages[0].url]);
    } catch (err) {
      if (!controller.signal.aborted) setError(getErrorMessage(err, "无法预览此页面，请检查网址或稍后再试。"));
    } finally {
      request.current = null;
      setPhase(null);
      setBusy(false);
    }
  }

  async function importPages() {
    if (busy || !selected.length || selected.length > limit) return;
    const queue = pages.filter(page => selected.includes(page.url));
    stop.current = false;
    setFilter("");
    setError("");
    setBusy(true);
    setPhase("import");
    let done = 0;
    try {
      for (const page of queue) {
        if (stop.current) break;
        setCurrent(page.url);
        setProgress(`正在导入 ${done + 1}/${queue.length}　${page.title}`);
        const source = await apiJson<SagSource>(apiRoot + "/web/import", "POST", { url: page.url });
        setImported(previous => ({ ...previous, [page.url]: source.chunk_count }));
        setSelected(previous => previous.filter(value => value !== page.url));
        done++;
      }
      setProgress(done === queue.length ? `本次已导入 ${done} 页。` : `已停止，本次已导入 ${done} 页。其余页面仍保留勾选。`);
    } catch (err) {
      // Do not continue a batch on a denied request or a rate limit.
      setProgress(`已暂停，本次已导入 ${done} 页。`);
      setError(`「${queue[done].title}」${getErrorMessage(err, "导入失败，请检查网址或稍后再试。")}`);
    } finally {
      setCurrent("");
      setBusy(false);
      setPhase(null);
      if (done) await refresh();
    }
  }

  return (
    <div className="sag-web">
      <form onSubmit={inspect}>
        <label className="form-label" htmlFor="sag-website">公开文档网址</label>
        <div className="sag-web-controls">
          <ExpandableField id="sag-website" required inputMode="url" maxLength={2048}
            disabled={busy} value={url} placeholder={example} onChange={event => changeUrl(event.target.value)} />
          <button type="submit" className="btn" disabled={busy || !url.trim()}>
            <Globe2 size={15} />{phase === "preview" ? "读取中…" : "预览网页"}
          </button>
        </div>
      </form>
      {!preview && (
        <div className="sag-note">
          <button type="button" className="sag-web-example" disabled={busy} onClick={() => changeUrl(example)}>
            使用 PX4 中文文档示例
          </button>
          <p>粘贴允许访问的 HTTPS 文档链接，预览后勾选要导入的页面。请勿粘贴含密钥的网址。其他文档域名可在服务器的 SAG_WEB_HOSTS 中配置。</p>
        </div>
      )}
      {preview && (
        <>
          <div className="sag-web-heading">
            <strong>{preview.title || preview.site}</strong>
            <span className="sag-note">{preview.site} · {pages.length} 页可选</span>
          </div>
          <p className="sag-note">{preview.message} 相同网址会更新已有正文。</p>
          {pages.length > 1 && (
            <div className="sag-web-controls">
              <label className="sag-search">
                <Search size={15} />
                <input type="search" aria-label="筛选网页" placeholder="筛选页面标题或网址"
                  value={filter} disabled={busy} onChange={event => setFilter(event.target.value)} />
              </label>
              <button type="button" className="sag-action" disabled={busy || !selected.length} onClick={() => setSelected([])}>
                清空选择
              </button>
            </div>
          )}
          <div className="sag-web-pages" role="group" aria-label="可导入的网页">
            {!shown.length && <p className="sag-note">没有匹配的页面，请修改筛选条件。</p>}
            {shown.map(page => {
              const checked = selected.includes(page.url);
              const done = page.url in imported;
              return (
                <div className="sag-row" key={page.url}>
                  <label className="sag-web-page sag-doc">
                    <input type="checkbox" aria-label={page.title || page.url} checked={checked || done}
                      disabled={busy || done || (!checked && selected.length >= limit)}
                      onChange={() => setSelected(previous => checked
                        ? previous.filter(value => value !== page.url)
                        : [...previous, page.url].slice(0, limit))} />
                    <span className="sag-row-copy">
                      <strong>{page === pages[0] && <small>当前页</small>}{page.title || page.url}</strong>
                      <span title={page.url}>{page.url}</span>
                    </span>
                  </label>
                  {done && <span className="sag-web-done"><CircleCheck size={14} /> {imported[page.url]} 个片段</span>}
                  {page.url === current && <LoaderCircle className="sag-web-spin" aria-label="导入中" size={16} />}
                  {/^https:\/\//i.test(page.url) && (
                    <a className="sag-icon" href={page.url} aria-label={`打开原文 ${page.title}`} target="_blank" rel="noreferrer">
                      <ArrowUpRight size={15} />
                    </a>
                  )}
                </div>
              );
            })}
          </div>
          <p className="sag-note" role="status">
            {busy ? progress : `已选 ${selected.length} / ${limit} 页`}
            {!busy && hiddenCount > 0 && `，其中 ${hiddenCount} 页不在当前筛选结果中`}
            {!busy && progress && ` · ${progress}`}
          </p>
        </>
      )}
      {error && <AlertBanner kind="error" message={error} />}
      <div className="modal-footer">
        {phase === "preview" ? (
          <button type="button" className="btn" onClick={() => request.current?.abort()}>取消预览</button>
        ) : busy ? (
          <button type="button" className="btn" disabled={phase === "stopping"}
            onClick={() => { stop.current = true; setPhase("stopping"); }}>
            {phase === "stopping" ? "当前页完成后停止" : "停止后续导入"}
          </button>
        ) : (
          <>
            <button type="button" className="btn" onClick={close}>{importedCount ? "查看知识库" : "关闭"}</button>
            {preview && (!importedCount || selected.length > 0) && (
              <button type="button" className="btn btn-primary" disabled={!selected.length} onClick={importPages}>
                导入所选页面
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
