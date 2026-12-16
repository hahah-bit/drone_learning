import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUp, ArrowUpRight, Bot, MessageSquarePlus, Sparkles } from "lucide-react";
import { api, apiJson } from "@drone/api-client";
import { useAuth } from "../auth";
import { getErrorMessage } from "../lib/utils";
import { ExpandableField } from "../components";
import { assemblyApi, type Design, type Module } from "./assembly";

type Provider = "local" | "deepseek" | "openai";
type ProviderOption = { id: Provider; model: string; configured: boolean };
type Turn = {
  question: string; answer: string; model: string; provider: Provider; context: string; warning?: string;
  citations: { number: number; title: string; section: string | null; url: string | null; excerpt: string }[];
};
const labels = { local: "本地核对", deepseek: "DeepSeek", openai: "OpenAI" };
function loadTurns(key?: string): Turn[] {
  if (!key) return [];
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(rows) ? rows.slice(-20) : [];
  } catch { return []; }
}

export default function AssemblyAdvisor({ project, projectId, selected, selectedRef, candidate, invalid }: {
  project: Design; projectId?: string; selected?: Module; selectedRef?: string; candidate?: Module; invalid: boolean;
}) {
  const { user } = useAuth();
  const memoryKey = user && projectId ? "drone.assembly." + user.id + "." + projectId : undefined;
  const [turns, setTurns] = useState<Turn[]>(() => loadTurns(memoryKey));
  const [typing, setTyping] = useState("");
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [preference, setPreference] = useState<Provider>();
  const [noStorage, setNoStorage] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const settings = useQuery({
    queryKey: ["admin", "sag2", "settings"],
    queryFn: () => api<{ providers: ProviderOption[] }>("/api/v1/admin/sag2/settings"),
  });
  const providers = settings.data?.providers ?? [{ id: "local" as const, model: "", configured: true }];
  const provider = preference ?? providers.find(p => p.configured && p.id !== "local")?.id ?? "local";
  const context = [selected?.name, selectedRef, candidate && "→ " + candidate.name].filter(Boolean).join(" ") || "全部清单";
  useEffect(() => {
    if (!memoryKey) return;
    try {
      if (turns.length) localStorage.setItem(memoryKey, JSON.stringify(turns));
      else localStorage.removeItem(memoryKey);
    } catch { setNoStorage(true); }
  }, [memoryKey, turns]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, pending, error]);

  async function ask(input: string) {
    const question = input.trim();
    if (!question || pending || invalid) return;
    setPending(question);
    setError("");
    if (input === typing) setTyping("");
    try {
      const result = await apiJson<Turn>(assemblyApi + "/chat", "POST", {
        project: { ...project, name: project.name.trim() || "未命名方案" }, question, provider,
        selected_id: selected?.id, selected_ref: selectedRef, candidate_id: candidate?.id,
        history: turns.slice(-5).flatMap(t => [
          { role: "user", content: "[" + t.context + "] " + t.question },
          { role: "assistant", content: t.answer.slice(0, 4000) },
        ]),
      });
      setTurns(prev => [...prev, { ...result, question, context }].slice(-20));
    } catch (e) {
      setTyping(prev => prev || question);
      setError(getErrorMessage(e));
    } finally { setPending(""); }
  }

  const prompts = candidate ? ["这款能直接替换吗？", "比较接口和安装尺寸"] :
    [selectedRef ? "解释这个位号的参数" : "清单里还缺哪些信息？", selected ? "查看选中件的参数" : "统计清单重量"];
  return <section id="assembly-advisor" className="asm-card asm-advisor" aria-label="组装助手">
    <header className="asm-row">
      <span className="asm-glyph"><Sparkles size={17} /></span>
      <h2>组装助手</h2>
      <button className="asm-icon" aria-label="清空对话" title="清空此方案的对话" disabled={!turns.length || !!pending}
        onClick={() => { if (confirm("清空这份方案在本机的对话记录？")) setTurns([]); }}><MessageSquarePlus size={17} /></button>
    </header>
    <div className="asm-chat-log" ref={log} role="log">
      {!turns.length && !pending && <div className="asm-chat-start">
        <Bot size={26} strokeWidth={1.6} />
        <h3>无所不知得范爸爸</h3>
        <p>我能读取当前清单和设计备注。点「换件」选好候选件，我会结合原件参数解释差异。</p>
        <small>{memoryKey ? "本机按方案保留最近 20 轮对话。" : "保存方案后，对话会保留在本机。"}</small>
      </div>}
      {turns.map((t, i) => <article key={i}>
        <small>{t.context}</small>
        <div className="asm-bubble">{t.question}</div>
        <small className="asm-model">{labels[t.provider]}{t.provider !== "local" && " · " + t.model}</small>
        <div className="asm-answer">{t.answer.split(/\*\*([^*]+)\*\*/).map((s, j) => j % 2 ? <strong key={j}>{s}</strong> : s)}</div>
        {t.warning && <p className="asm-warning">{t.warning}</p>}
        {!!t.citations.length && <details><summary>查看依据 · {t.citations.length}</summary>
          {t.citations.map(c => <div className="asm-source" key={c.number}>
            <b>[{c.number}] {c.title} {c.section}</b>
            {c.url?.startsWith("/admin/chapters?") && <a href={c.url} target="_blank" rel="noreferrer" aria-label="打开来源"><ArrowUpRight size={15} /></a>}
            <p>{c.excerpt}</p></div>)}</details>}
      </article>)}
      {pending && <><div className="asm-bubble">{pending}</div><small role="status">正在核对清单和硬件参数…</small></>}
      {error && <p role="alert" className="asm-warning">{error}</p>}
    </div>
    <div className="asm-prompts">{prompts.map(prompt =>
      <button key={prompt} disabled={!!pending || invalid} onClick={() => ask(prompt)}>{prompt}</button>)}</div>
    <div className="asm-chat-box">
      <small className="asm-context" title={context}>{context}</small>
      <ExpandableField className="input" aria-label="询问组装助手" rows={2} placeholder="问清单、参数或换件…" value={typing} maxLength={2000}
        onChange={e => setTyping(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            void ask(typing);
          }
        }} />
      <div className="asm-row">
        <select className="input" aria-label="组装助手模型" value={provider} onChange={e => setPreference(e.target.value as Provider)} disabled={!!pending}>
          {providers.map(p => <option key={p.id} value={p.id} disabled={!p.configured}>{labels[p.id]}{!p.configured && " · 未配置"}</option>)}
        </select>
        <button className="btn btn-primary" disabled={!typing.trim() || !!pending || invalid} onClick={() => ask(typing)} aria-label="发送问题"><ArrowUp size={16} /></button>
      </div>
    </div>
    <small>{noStorage ? "浏览器不允许保存，对话只在本次页面有效。" : invalid ? "请先处理失效的清单项。" :
      provider === "local" ? "本地仅做参数核对，不调用模型。" : "发送时，模型会读取清单、备注和最近 5 轮对话。"}</small>
  </section>;
}
