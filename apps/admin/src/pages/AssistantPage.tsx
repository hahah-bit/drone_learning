import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft, ArrowUp, BookOpen, Check, ChevronDown, Copy, Database,
  History, Library, Paperclip, Plus, Square, Globe2, GitBranch, Brain, Sparkles,
} from "lucide-react";
import { api } from "@drone/api-client";
import { renderMarkdown } from "@drone/content-renderer";
import { useAuth } from "../auth";
import { AlertBanner, ErrorState, LoadingState, Modal, PageHeader } from "../components";
import { getErrorMessage, safeUuid } from "../lib/utils";
import { ConversationManager, Progress, askAssistant, saveThread, threadName } from "./ConversationManager";
import { AssistantSources, SourceLink, sagApi, useSources, type LibraryTab } from "./AssistantSources";
import "./assistant.css";

const providerNames = { local: "本地检索", deepseek: "DeepSeek", openai: "OpenAI" };
type Provider = keyof typeof providerNames;
const modes = { hybrid: "资料 + 模型", strict: "仅据资料", model: "纯模型" };
type Mode = keyof typeof modes;
const levels = { fast: "快速", deep: "深度思考", continuous: "持续思考" };
type Level = keyof typeof levels;
const skills = { auto: "自动选择", research: "资料研究", tutor: "学习指导", diagnose: "问题排查", compare: "对比选型" };
type Skill = keyof typeof skills;
const engines = { exa: "Exa MCP", deepseek: "DeepSeek Search" };
type Engine = keyof typeof engines;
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
export interface Answer {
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
  thinking?: Level;
  skill?: Skill;
  steps?: string[];
  reviewed?: boolean;
  web_count?: number;
  model_calls?: number;
  search_engine?: Engine;
}
interface Turn extends Answer {
  question: string;
  scope?: string;
  mode?: Mode;
}
export interface Thread {
  id: string;
  updated: string;
  turns: Turn[];
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  thinking?: Level;
  skill?: Skill;
  provider?: Provider;
  scope?: string;
  mode?: Mode;
}

function citationUrl(c: Citation) {
  const page = c.section?.match(/第\s*(\d+)\s*页/);
  return page && c.url && /\.pdf([?#]|$)/i.test(c.url) ? c.url.split("#")[0] + "#page=" + page[1] : c.url;
}

function Reply({ turn, retry, fork }: { turn: Turn; retry?: () => void; fork?: () => void }) {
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
        {cloud && <span className="sag-origin">{turn.reviewed ? "已复核" : turn.citations.length ? "有资料引用" : "无资料引用"}</span>}
        {cloud && turn.skill && turn.skill !== "auto" && <span>{skills[turn.skill]}</span>}
        {turn.elapsed_ms != null && <span>{(turn.elapsed_ms / 1000).toFixed(1)} 秒</span>}
        {!!turn.total_tokens && <span>{turn.total_tokens.toLocaleString()} tokens</span>}
        <button type="button" className="sag-icon" onClick={copy} title="复制回答与来源" aria-label="复制回答与来源">
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
        {fork && <button type="button" className="sag-icon" onClick={fork} title="从这轮新建分支" aria-label="从这轮新建分支">
          <GitBranch size={14} />
        </button>}
        {copyError && <span role="alert">复制失败，请手动选择文本</span>}
      </div>
      {!!turn.steps?.length && <details className="sag-trace">
        <summary>{cloud && turn.thinking ? levels[turn.thinking] : "处理记录"}
          {turn.search_engine && " · " + engines[turn.search_engine] + " " + turn.web_count + " 条"}
          {!!turn.model_calls && turn.model_calls > 1 && " · " + turn.model_calls + " 次模型请求"}
        </summary>
        <ol>{turn.steps.map((step,i) => <li key={i}>{step}</li>)}</ol>
      </details>}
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
  const [thinking, setThinking] = useState<Level>("fast");
  const [skill, setSkill] = useState<Skill>("auto");
  const [engine, setEngine] = useState<Engine>("exa");
  const [web, setWeb] = useState(false);
  const [keywords, setKeywords] = useState("");
  const [steps, setSteps] = useState<string[]>([]);
  const online = web && effectiveMode === "hybrid";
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
  const examples = scoped
    ? ["这份资料主要讲了什么？", "请梳理重点和学习顺序"]
    : [...new Set(enabled.map(item => item.title.trim()).filter(Boolean))].slice(0, 2)
        .map((title, i) => i ? `怎么学《${title}》？` : `《${title}》有哪些要点？`);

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
    setMode(next?.mode ?? "hybrid");
    if (next?.provider) setPreferred(next.provider);
    setThinking(next?.thinking ?? "fast");
    setSkill(next?.skill ?? "auto");
    setWeb(false);
    setKeywords("");
    setError("");
    field.current?.focus();
  }

  async function remember(item: Thread) {
    try {
      await saveThread(historyPrefix, item);
    } catch {
      setError("本机存储不可用，本次对话仅在当前页面保留");
    }
  }

  function branch(from: Thread, index: number) {
    const turn = from.turns[index];
    const copy: Thread = {
      id: safeUuid(), title: ("分支 · " + threadName(from)).slice(0, 100),
      turns: from.turns.slice(0, index + 1), updated: new Date().toISOString(),
      scope: turn.scope, mode: turn.mode, provider: turn.requested_provider || turn.provider,
      thinking: turn.thinking, skill: from.skill,
    };
    openThread(copy);
    void remember(copy);
  }

  async function send() {
    const prompt = question.trim();
    if (pending.current || !ready || !prompt) return;
    const request = new AbortController();
    pending.current = request;
    if (!active) previousTop.current = composer.current?.getBoundingClientRect().top;
    setSending(prompt);
    setSteps([]);
    setQuestion("");
    setError("");
    const turns = thread?.turns ?? [];
    const history = turns.slice(-6).flatMap(t => {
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
      const reply = await askAssistant({
        question: prompt, provider, mode: effectiveMode, history,
        source_ids: effectiveMode !== "model" && scope ? [scope] : undefined,
        prior_source_ids: [...new Set(previous.map(c => c.source_id).filter(id => !id.startsWith("web:")))].slice(0, 12),
        web_search: online, search_engine: engine, search_query: online ? keywords.trim() : "",
        thinking: provider === "local" ? "fast" : thinking, skill,
      }, request.signal, step => setSteps(prev => [...prev, step]));
      if (request.signal.aborted) return;
      const next: Thread = {
        ...thread, id: thread?.id ?? safeUuid(), updated: new Date().toISOString(), scope, mode,
        thinking, skill, provider, archived: false,
        turns: [...turns, { question: prompt, scope, mode: effectiveMode, ...reply }],
      };
      setThread(next);
      setKeywords("");
      setWeb(false);
      await remember(next);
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
      <PageHeader title={library ? "知识库" : "无所不知得范爸爸"} actions={library ? (
        <button type="button" className="btn" onClick={() => setLibrary(null)}><ArrowLeft size={16} /> 返回对话</button>
      ) : (
        <>
          <button type="button" className="sag-action" disabled={!!sending} onClick={() => setModal("history")}>
            <History size={16} /> 管理对话</button>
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
          setMode("strict");
          setWeb(false);
          setKeywords("");
          setThread(null);
          setQuestion("");
          setLibrary(null);
        }} />
      ) : (
        <section className={`sag-chat ${active ? "sag-active" : ""}`}>
          {thread && <button className="sag-thread-title" title="管理对话" disabled={!!sending} onClick={() => setModal("history")}>
            <span>{threadName(thread)}</span><ChevronDown size={13} />
          </button>}
          <div className="sag-log" ref={transcript} role="log" aria-label="问答记录">
            {active ? (
              <div className="sag-stream">
                {thread?.turns.map((turn, index) => (
                  <div key={thread.id + index} className="sag-turn">
                    <div className="sag-question">{turn.question}</div>
                    <Reply turn={turn} fork={!sending ? () => branch(thread, index) : undefined}
                      retry={!sending && !question && index === thread.turns.length - 1
                      ? () => { setQuestion(turn.question); field.current?.focus(); } : undefined} />
                  </div>
                ))}
                {sending && (
                  <div className="sag-turn">
                    <div className="sag-question">{sending}</div>
                    <Progress steps={steps} />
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
                  {examples.map(example =>
                    <button className="btn" type="button" key={example} title={example} onClick={() => {
                      setQuestion(example); field.current?.focus();
                    }}><span>{example}</span></button>)}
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
                aria-label="向无所不知得范爸爸提问" placeholder={thread ? "继续提问…" : "输入问题，Shift + Enter 换行"}
                onChange={e => setQuestion(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    void send();
                  }
                }} />
              {online && <div className="sag-search-config">
                <select disabled={!!sending} aria-label="搜索服务" value={engine} onChange={e => setEngine(e.target.value as Engine)}>
                  <option value="exa">Exa MCP</option>
                  <option value="deepseek" disabled={!settings.data?.providers.some(p => p.id === "deepseek" && p.configured)}>DeepSeek Search</option>
                </select>
                <input aria-label="公开检索词" type="search" maxLength={320} value={keywords} disabled={!!sending}
                  placeholder="可选，留空会提交本轮问题" onChange={e => setKeywords(e.target.value)} />
              </div>}
              {provider !== "local" && <div className="sag-tool-row">
                <div className="sag-segment sag-depth" role="group" aria-label="思考模式">
                  {Object.entries(levels).map(([level, label]) =>
                    <button key={level} type="button" disabled={!!sending} aria-pressed={thinking === level}
                      onClick={() => setThinking(level as Level)}>
                      {level === "continuous" && <Brain size={13} />}{label}
                    </button>)}
                </div>
                <label className="sag-skill">
                  <Sparkles size={13} />
                  <select aria-label="回答技能" value={skill} disabled={!!sending} onChange={e => setSkill(e.target.value as Skill)}>
                    {Object.entries(skills).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
                {effectiveMode === "hybrid" && <button type="button" className="sag-action sag-network"
                  aria-pressed={online} disabled={!!sending} onClick={() => setWeb(on => !on)}>
                  <Globe2 size={14} />联网搜索
                </button>}
              </div>}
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
                  onChange={e => { setMode(e.target.value as Mode); setWeb(false); }}>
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
              {online && (keywords.trim() ? "检索词" : "本轮问题") + "会发给 " + engines[engine] + "，仅本轮有效。"}
              {thinking === "continuous" && "持续思考会额外请求模型复核，耗时与用量会增加。"}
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
              setWeb(false);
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
      {modal === "history" && <ConversationManager prefix={historyPrefix} current={thread}
        open={openThread} sync={setThread} close={() => setModal(null)} />}
    </div>
  );
}
