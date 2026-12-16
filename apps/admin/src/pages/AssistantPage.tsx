import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft, ArrowUp, BookOpen, Check, ChevronDown, Copy, Database,
  History, Library, Paperclip, Plus, Square, Trash2,
} from "lucide-react";
import { api } from "@drone/api-client";
import { renderMarkdown } from "@drone/content-renderer";
import { useAuth } from "../auth";
import { AlertBanner, EmptyState, ErrorState, LoadingState, Modal, PageHeader } from "../components";
import { formatDateTime, getErrorMessage, safeUuid } from "../lib/utils";
import { AssistantSources, SourceLink, sagApi, useSources, type LibraryTab } from "./AssistantSources";
import "./assistant.css";

const providerNames = { local: "本地检索", deepseek: "DeepSeek", openai: "OpenAI" };
type Provider = keyof typeof providerNames;
const modes = { hybrid: "资料 + 模型", strict: "仅据资料", model: "纯模型" };
type Mode = keyof typeof modes;
interface ModelOption {
  id: Provider;
  model: string;
  configured: boolean;
}
interface Citation {
  number: number;
  source_id: string;
  title: string;
  url: string | null;
  excerpt: string;
  section: string | null;
}
interface Answer {
  answer: string;
  provider: Provider;
  model: string;
  warning: string | null;
  citations: Citation[];
  requested_provider?: Provider;
  model_status?: "local" | "answered" | "no_evidence" | "unconfigured" | "unavailable" | "invalid_response";
  elapsed_ms?: number;
  total_tokens?: number;
  retrieved_count?: number;
}
interface Turn extends Answer {
  question: string;
  scope?: string;
  mode?: Mode;
}
interface Thread {
  id: string;
  updated: string;
  turns: Turn[];
  scope?: string;
  mode?: Mode;
}

function readThreads(prefix: string): Thread[] {
  const items: Thread[] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix) || key === prefix + "provider") continue;
      const thread = JSON.parse(localStorage.getItem(key) || "null");
      if (thread?.id && Array.isArray(thread.turns) && thread.turns.length) items.push(thread);
    }
  } catch {
    // Storage can be unavailable in a private browser. Keep this session usable.
  }
  return items.sort((a, b) => b.updated.localeCompare(a.updated));
}

function citationUrl(c: Citation) {
  const page = c.section?.match(/第\s*(\d+)\s*页/);
  return page && c.url && /\.pdf([?#]|$)/i.test(c.url) ? c.url.split("#")[0] + "#page=" + page[1] : c.url;
}

function Reply({ turn, retry }: { turn: Turn; retry?: () => void }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const references = useRef<HTMLDetailsElement>(null);
  const cloud = turn.provider !== "local";
  const fallback = !cloud && turn.requested_provider && turn.requested_provider !== "local";
  const html = useMemo(() => {
    // Do not let generated Markdown initiate remote media requests.
    const template = document.createElement("template");
    template.innerHTML = renderMarkdown(turn.answer);
    for (const image of template.content.querySelectorAll("img")) image.replaceWith(image.alt);
    const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
    const nodes: Node[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      if (node.parentElement?.closest("a,code,pre")) continue;
      const value = node.textContent ?? "";
      const fragment = document.createDocumentFragment();
      let last = 0;
      for (const match of value.matchAll(/\[(\d+)\]/g)) {
        const citation = turn.citations.find(item => item.number === Number(match[1]));
        if (!citation) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.title = citation.title;
        button.dataset.cite = match[1];
        button.setAttribute("aria-label", "查看出处 " + match[1] + " " + citation.title);
        button.textContent = match[1];
        fragment.append(value.slice(last, match.index), button);
        last = match.index + match[0].length;
      }
      if (last) {
        fragment.append(value.slice(last));
        node.parentNode?.replaceChild(fragment, node);
      }
    }
    return template.innerHTML;
  }, [turn]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    const references = turn.citations.map(c => `[${c.number}] ${c.title} ${c.section || ""} ${citationUrl(c) || ""}`.trim());
    try {
      await navigator.clipboard.writeText([turn.answer, references.join("\n")].filter(Boolean).join("\n\n"));
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }

  return (
    <article className="sag-reply">
      <div className="sag-byline">
        <span className="sag-indicator" />{fallback && !turn.citations.length ? "未生成回答" : providerNames[turn.provider]}{cloud && ` · ${turn.model}`}
        {cloud && <span className="sag-origin">{turn.citations.length ? "有资料引用" : "无资料引用"}</span>}
        {turn.elapsed_ms != null && <span>{(turn.elapsed_ms / 1000).toFixed(1)} 秒</span>}
        {!!turn.total_tokens && <span>{turn.total_tokens.toLocaleString()} tokens</span>}
        <button type="button" className="sag-icon" onClick={copy} title="复制回答与来源" aria-label="复制回答与来源">
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
        {copyError && <span role="alert">复制失败，请手动选择文本</span>}
      </div>
      {turn.warning && <div className="sag-warning" role="status">
        {fallback && <strong>{providerNames[turn.requested_provider!]} · </strong>}
        {turn.warning} {retry && <button type="button" onClick={retry}>重新提问</button>}
      </div>}
      <div className="prose" onClick={e => {
        const number = (e.target as HTMLElement).dataset.cite;
        const panel = references.current;
        if (!panel || !number || !/^\d+$/.test(number)) return;
        panel.open = true;
        const block = panel.querySelector<HTMLElement>(`[data-number="${number}"]`);
        block?.focus({ preventScroll: true });
        block?.scrollIntoView({ block: "nearest" });
      }} dangerouslySetInnerHTML={{ __html: html }} />
      {!!turn.citations.length && (
        <details className="sag-citations" ref={references}>
          <summary><BookOpen size={15} /> 参考片段 · {turn.citations.length} <ChevronDown size={14} /></summary>
          {turn.citations.map(c => (
            <div key={c.number} tabIndex={-1} data-number={c.number}>
              <strong>[{c.number}] <SourceLink url={citationUrl(c)} title={c.title} /></strong>
              {c.section && <span className="sag-note"> · {c.section}</span>}
              <p>{c.excerpt}</p>
            </div>
          ))}
        </details>
      )}
    </article>
  );
}

function Signal() {
  return (
    <div className="sag-signal" aria-hidden>
      {[2, 3, 2, 4, 6, 4, 2, 5, 8, 10, 7, 4, 3, 6, 5, 3, 2, 3, 2].map((dots, index) => (
        <i key={index} style={{ height: dots * 6, animationDelay: `${index * 35}ms` }} />
      ))}
    </div>
  );
}

export function AssistantPage() {
  const { user } = useAuth();
  return user && <AssistantWorkspace key={user.id} historyPrefix={`drone.sag2.${user.id}.`} />;
}

function AssistantWorkspace({ historyPrefix }: { historyPrefix: string }) {
  const sources = useSources();
  const settings = useQuery({
    queryKey: ["admin", "sag2", "settings"],
    queryFn: () => api<{ providers: ModelOption[] }>(sagApi + "/settings"),
    refetchOnWindowFocus: true,
  });
  const [library, setLibrary] = useState<LibraryTab | null>(null);
  const [modal, setModal] = useState<"history" | "models" | null>(null);
  const preferenceKey = historyPrefix + "provider";
  const [preferred, setPreferred] = useState<Provider | null>(() => {
    try {
      const saved = localStorage.getItem(preferenceKey);
      return saved && Object.hasOwn(providerNames, saved) ? saved as Provider : null;
    } catch { return null; }
  });
  const provider = preferred ?? settings.data?.providers.find(p => p.configured && p.id !== "local")?.id ?? "local";
  const [mode, setMode] = useState<Mode>("hybrid");
  const effectiveMode = provider === "local" ? "strict" : mode;
  const [scope, setScope] = useState("");
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState("");
  const [error, setError] = useState("");
  const [thread, setThread] = useState<Thread | null>(null);
  const [recent, setRecent] = useState<Thread[]>([]);
  const pending = useRef<AbortController | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const previousTop = useRef<number | undefined>(undefined);
  const enabled = sources.data?.filter(item => item.enabled && item.available) ?? [];
  const scoped = enabled.find(item => item.id === scope);
  const invalidScope = effectiveMode !== "model" && !!scope && !scoped;
  const availableModel = settings.data?.providers.some(p => p.id === provider && p.configured);
  const active = !!thread || !!sending;
  const ready = (enabled.length > 0 || effectiveMode !== "strict") && !invalidScope && availableModel;
  const introduction = enabled.length
    ? `从 ${enabled.length} 份资料中查找答案和原文出处`
    : "可导入文件、粘贴文本，或选用站内已发布的内容。";

  useEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => {
    if (!field.current) return;
    field.current.style.height = "auto";
    field.current.style.height = field.current.scrollHeight + "px";
  }, [question, library]);
  useLayoutEffect(() => {
    const box = composer.current;
    if (previousTop.current != null && box && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const delta = previousTop.current - box.getBoundingClientRect().top;
      box.animate([{ translate: `0 ${delta}px` }, { translate: "0 0" }], { duration: 350, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
    previousTop.current = undefined;
    const log = transcript.current;
    const latest = log?.querySelector<HTMLElement>(".sag-turn:last-child");
    if (log && latest) {
      log.scrollTop += latest.getBoundingClientRect().top - log.getBoundingClientRect().top - 18;
    }
  }, [thread, sending, library]);

  function openThread(next: Thread | null) {
    setModal(null);
    setThread(next);
    setQuestion("");
    setScope(next?.scope ?? "");
    if (next?.mode) setMode(next.mode);
    setError("");
    field.current?.focus();
  }

  function deleteThread(item: Thread) {
    if (!window.confirm("从这台设备删除此对话？")) return;
    try {
      localStorage.removeItem(historyPrefix + item.id);
      setRecent(recent.filter(t => t.id !== item.id));
      if (thread?.id === item.id) openThread(null);
    } catch {
      setError("无法删除这台设备上的对话记录");
      setModal(null);
    }
  }

  async function send() {
    const prompt = question.trim();
    if (pending.current || !ready || !prompt) return;
    const request = new AbortController();
    pending.current = request;
    if (!active) previousTop.current = composer.current?.getBoundingClientRect().top;
    setSending(prompt);
    setQuestion("");
    setError("");
    const turns = thread?.turns ?? [];
    const history = turns.slice(-4).flatMap(t => {
      if ((t.scope ?? "") !== scope || (t.mode && t.mode !== effectiveMode)
        || (provider !== "local" && (t.requested_provider ?? t.provider) !== provider)) return [];
      const previous = [{ role: "user", content: t.question }];
      if (t.provider === provider && provider !== "local") {
        previous.push({ role: "assistant", content: t.answer.slice(0, 1200) });
      }
      return previous;
    });
    const lastTurn = turns.at(-1);
    const previous = lastTurn && (lastTurn.scope ?? "") === scope && lastTurn.mode === effectiveMode
      ? lastTurn.citations : [];
    try {
      const reply = await api<Answer>(sagApi + "/chat", {
        method: "POST",
        signal: request.signal,
        body: JSON.stringify({
          question: prompt, provider, mode: effectiveMode, history,
          source_ids: effectiveMode !== "model" && scope ? [scope] : undefined,
          prior_source_ids: [...new Set(previous.map(c => c.source_id))].slice(0, 12),
          web_search: false,
        }),
      });
      const next: Thread = {
        id: thread?.id ?? safeUuid(), updated: new Date().toISOString(), scope, mode,
        turns: [...turns, { question: prompt, scope, mode: effectiveMode, ...reply }],
      };
      setThread(next);
      try {
        localStorage.setItem(historyPrefix + next.id, JSON.stringify(next));
      } catch {
        setError("本机存储不可用，本次对话仅在当前页面保留");
      }
    } catch (err) {
      setQuestion(prompt);
      if (!request.signal.aborted) setError(getErrorMessage(err, "回答生成失败，请检查模型配置并重试"));
    } finally {
      pending.current = null;
      setSending("");
    }
  }

  return (
    <div className="sag">
      <PageHeader title={library ? "SAG2 知识库" : "SAG2 助手"} actions={library ? (
        <button type="button" className="btn" onClick={() => setLibrary(null)}><ArrowLeft size={16} /> 返回对话</button>
      ) : (
        <>
          <button type="button" className="sag-action" disabled={!!sending} onClick={() => {
            setRecent(readThreads(historyPrefix));
            setModal("history");
          }}><History size={16} /> 历史对话</button>
          <button type="button" className="btn" onClick={() => setLibrary("library")} disabled={!!sending}>
            <Library size={16} /> 知识库
          </button>
          <button type="button" className="btn btn-primary" onClick={() => openThread(null)} disabled={!!sending}>
            <Plus size={15} /> 新对话
          </button>
        </>
      )} />

      {sources.isPending ? <LoadingState /> : sources.isError ? (
        <ErrorState message="无法读取知识库" onRetry={() => sources.refetch()} />
      ) : library ? (
        <AssistantSources initialTab={library} sources={sources.data} askSource={id => {
          setScope(id);
          if (mode === "model") setMode("hybrid");
          setThread(null);
          setQuestion("");
          setLibrary(null);
        }} />
      ) : (
        <section className={`sag-chat ${active ? "sag-active" : ""}`}>
          <div className="sag-log" ref={transcript} role="log" aria-label="问答记录">
            {active ? (
              <div className="sag-stream">
                {thread?.turns.map((turn, index) => (
                  <div key={thread.id + index} className="sag-turn">
                    <div className="sag-question">{turn.question}</div>
                    <Reply turn={turn} retry={!sending && !question && index === thread.turns.length - 1
                      ? () => { setQuestion(turn.question); field.current?.focus(); } : undefined} />
                  </div>
                ))}
                {sending && (
                  <div className="sag-turn">
                    <div className="sag-question">{sending}</div>
                    <p className="sag-wait"><span className="sag-indicator" />
                      {provider === "local" ? "正在检索资料…" : effectiveMode === "model"
                        ? `正在请求 ${providerNames[provider]}…` : `正在检索资料并请求 ${providerNames[provider]}…`}
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className="sag-welcome">
                <Signal />
                <h2>{enabled.length || effectiveMode !== "strict" ? "想了解什么？" : "先为助手添加资料"}</h2>
                <p title={scoped?.title}>{effectiveMode === "model" ? "直接向模型提问，不检索知识库" :
                  scoped ? `当前检索范围 · ${scoped.title}` : introduction}</p>
                {enabled.length > 0 && effectiveMode !== "model" && <div className="sag-prompts">
                  {(scoped ? ["这份资料主要讲了什么？", "请梳理重点和学习顺序"] :
                    ["从零开始学无人机要准备什么？", "PX4 仿真有哪些入门资料？"]).map(example =>
                    <button className="btn" type="button" key={example} onClick={() => {
                      setQuestion(example); field.current?.focus();
                    }}>{example}</button>)}
                </div>}
              </div>
            )}
          </div>
          <div className="sag-foot">
            {settings.isError && <ErrorState message="模型设置加载失败" onRetry={() => settings.refetch()} />}
            {error && <AlertBanner kind="error" message={error} onClose={() => setError("")} />}
            {invalidScope && <AlertBanner kind="warning" message="选定的资料已停用或移除，请重新选择检索范围。" />}
            {settings.data && !availableModel && <AlertBanner kind="warning" message="选定的模型当前不可用，请切换模型。" />}
            <form className="sag-composer" ref={composer} onSubmit={e => { e.preventDefault(); void send(); }}>
              <textarea ref={field} value={question} rows={2} maxLength={4000} readOnly={!!sending}
                aria-label="向 SAG2 提问" placeholder={thread ? "继续提问…" : "输入问题，Shift + Enter 换行"}
                onChange={e => setQuestion(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    void send();
                  }
                }} />
              <div className="sag-bar">
                <button type="button" className="sag-icon" aria-label="添加资料" title="添加资料" disabled={!!sending}
                  onClick={() => setLibrary("import")}><Paperclip size={17} /></button>
                {effectiveMode !== "model" && <label className="sag-scope" title={scoped?.title || "检索范围"}>
                  <Database size={14} />
                  <select aria-label="检索范围" value={scope} disabled={!!sending} onChange={e => setScope(e.target.value)}>
                    <option value="">全部资料</option>
                    {invalidScope && <option value={scope} disabled>已失效</option>}
                    {enabled.map(s => <option value={s.id} key={s.id}>{s.title}</option>)}
                  </select>
                  <ChevronDown size={13} />
                </label>}
                {provider !== "local" && <select className="sag-mode" value={mode} aria-label="回答方式" disabled={!!sending}
                  onChange={e => setMode(e.target.value as Mode)}>
                  {Object.entries(modes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>}
                <button type="button" className="sag-action sag-model" disabled={!!sending || !settings.data} onClick={() => setModal("models")}
                  aria-label="模型设置">{providerNames[provider]} <ChevronDown size={14} /></button>
                {sending ? (
                  <button type="button" className="sag-send" aria-label="停止回答" onClick={() => pending.current?.abort()}><Square size={13} fill="currentColor" /></button>
                ) : (
                  <button type="submit" className="sag-send" aria-label="发送问题" disabled={!ready || !question.trim()}><ArrowUp size={19} /></button>
                )}
              </div>
            </form>
            {provider !== "local" && <p className="sag-disclosure">
              {effectiveMode === "model" ? "本轮与近期对话" : "本轮与近期对话、命中的资料片段"}会发送给 {providerNames[provider]}。
              {mode === "hybrid" && "模型补充会单独标注。"}
            </p>}
            {!enabled.length && (
              <div className="sag-onboarding">
                <button type="button" className="sag-action" onClick={() => setLibrary("import")}><Plus size={14} /> 添加资料</button>
                <button type="button" className="sag-action" onClick={() => setLibrary("site")}><BookOpen size={14} /> 选择站内内容</button>
              </div>
            )}
          </div>
        </section>
      )}
      <Modal open={modal === "models"} onClose={() => setModal(null)} title="模型设置">
        {settings.data?.providers.map(p => (
          <button type="button" key={p.id} className="sag-row sag-choice" aria-pressed={p.id === provider}
            disabled={!p.configured} onClick={() => {
              setPreferred(p.id);
              try { localStorage.setItem(preferenceKey, p.id); } catch { /* session only */ }
              setModal(null);
            }}>
            <span className="sag-row-copy"><strong>{providerNames[p.id]}</strong>
              <span>{p.id === "local" ? "本机检索并展示原文片段" : p.model}</span>
            </span>
            {p.id === provider && <Check size={16} />}
            {!p.configured && <span className="sag-note">未配置</span>}
          </button>
        ))}
        <p className="sag-note">
          在服务器的 .env 中配置 DEEPSEEK_API_KEY 或 OPENAI_API_KEY 后重启服务。选择云端模型会将提问、近期对话及检索片段发送给对应服务商。
        </p>
      </Modal>
      <Modal open={modal === "history"} onClose={() => setModal(null)} title="本机历史对话">
        {!recent.length && <EmptyState title="暂无对话" />}
        {recent.map(item => (
          <div className="sag-row" key={item.id}>
            <button type="button" className="sag-row-copy sag-open" onClick={() => openThread(item)}>
              <strong>{item.turns[0].question}</strong>
              <span>{formatDateTime(item.updated)} · {item.turns.length} 轮问答</span>
            </button>
            <button type="button" className="sag-icon" aria-label="删除对话" onClick={() => deleteThread(item)}>
              <Trash2 size={15} />
            </button>
          </div>
        ))}
      </Modal>
    </div>
  );
}
