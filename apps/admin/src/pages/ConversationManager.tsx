import { useEffect, useState } from "react";
import { Archive, ArchiveRestore, Check, Download, Pencil, Pin, PinOff, Search, Trash2, X } from "lucide-react";
import { createStore, del, entries, set } from "idb-keyval";
import { getCsrfToken } from "@drone/api-client";
import { EmptyState, ExpandableField, LoadingState, Modal } from "../components";
import { formatDateTime } from "../lib/utils";
import { sagApi } from "./AssistantSources";
import type { Answer, Thread } from "./AssistantPage";

const store = createStore("learning-assistant", "threads");
export function threadName(t: Thread) {
  return t.title || t.turns[0]?.question.slice(0, 62) || "新对话";
}

// Keep history local to this browser. A gateway login can represent multiple different people.
async function readThreads(prefix: string) {
  const items = new Map<string, Thread>();
  try {
    for (const [key, thread] of await entries<string, Thread>(store)) {
      if (key.startsWith(prefix) && key === prefix + thread.id) items.set(thread.id, thread);
    }
  } catch { /* Use the legacy store in browsers without IndexedDB. */ }
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix) || key === prefix + "provider") continue;
      try {
        const item = JSON.parse(localStorage.getItem(key) || "null");
        if (item?.id && key === prefix + item.id && Array.isArray(item.turns) && item.turns.length &&
            (!items.has(item.id) || items.get(item.id)!.updated < item.updated)) items.set(item.id, item);
      } catch { /* A broken entry should not hide other sessions. */ }
    }
  } catch { /* Private storage can be disabled. */ }
  return Array.from(items.values());
}

export async function saveThread(prefix: string, item: Thread) {
  const key = prefix + item.id;
  try {
    await set(key, item, store);
  } catch {
    localStorage.setItem(key, JSON.stringify(item));
    return;
  }
  try { localStorage.removeItem(key); } catch { /* Already saved. */ }
}

export async function askAssistant(body: object, signal: AbortSignal, onStep: (step: string) => void): Promise<Answer> {
  const response = await fetch(sagApi + "/chat/stream", {
    method: "POST", signal, credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": getCsrfToken() },
    body: JSON.stringify(body),
  });
  if (!response.ok || !response.body) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.message || "助手服务暂时不可用");
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("连接已中断，可重新发送问题");
      const lines = (pending + value).split("\n");
      pending = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const { type, data } = JSON.parse(line);
        if (type === "error") throw new Error(data);
        if (type === "step") onStep(data);
        if (type === "answer") return data;
      }
    }
  } finally { reader.releaseLock(); }
}

export function Progress({ steps }: { steps: string[] }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const id = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return <div className="sag-activity">
    <p className="sag-wait" role="status"><span className="sag-indicator" />{steps.at(-1) || "连接助手…"} <span>{seconds} 秒</span></p>
    {steps.length > 1 && <small>{steps.slice(0, -1).join(" · ")}</small>}
  </div>;
}

function download(t: Thread) {
  const content = t.turns.map(turn => [
    "## " + turn.question, turn.answer,
    ...turn.citations.map(c => "[" + c.number + "] " + [c.title, c.section, c.url].filter(Boolean).join(" · ")),
  ].join("\n\n")).join("\n\n---\n\n");
  const title = threadName(t);
  const link = document.createElement("a");
  link.download = title.replace(/[\\/:*?"<>|\s]/g, "-").slice(0, 75) + ".md";
  link.href = URL.createObjectURL(new Blob(["# " + title + "\n\n" + content], { type: "text/markdown;charset=utf-8" }));
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}

interface Props {
  prefix: string;
  current: Thread | null;
  open: (item: Thread | null) => void;
  sync: (item: Thread | null) => void;
  close: () => void;
}

export function ConversationManager({ prefix, current, open, sync, close }: Props) {
  const [items, setItems] = useState<Thread[]>();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState("");
  const [name, setName] = useState("");
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void readThreads(prefix).then(data => { if (active) setItems(data); });
    return () => { active = false; };
  }, [prefix]);

  const needle = query.trim().toLocaleLowerCase();
  const shown = (items ?? []).filter(item => !!item.archived === archived &&
    (!needle || threadName(item).toLocaleLowerCase().includes(needle) ||
      item.turns.some(t => (t.question + " " + t.answer).toLocaleLowerCase().includes(needle))))
    .sort((a,b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updated.localeCompare(a.updated));

  async function update(item: Thread) {
    try {
      await saveThread(prefix, item);
      setItems(prev => prev?.map(t => t.id === item.id ? item : t));
      if (current?.id === item.id) sync(item);
      setEditing("");
      setError("");
    } catch { setError("本机存储不可用，未能保存对话。"); }
  }
  async function remove(item: Thread) {
    if (!window.confirm("从这台设备删除「" + threadName(item) + "」？删除后无法恢复。")) return;
    try {
      const key = prefix + item.id;
      const legacy = localStorage.getItem(key);
      try { await del(key, store); } catch (error) { if (!legacy) throw error; }
      localStorage.removeItem(key);
      setItems(prev => prev?.filter(t => t.id !== item.id));
      if (current?.id === item.id) open(null);
    } catch { setError("未能删除对话，请检查浏览器存储设置。"); }
  }

  return <Modal open title="管理对话" maxWidth={730} onClose={close}>
    <div className="sag-filters sag-thread-filters">
      <label className="sag-search"><Search size={15} />
        <input type="search" aria-label="搜索对话" value={query} placeholder="查找标题、问题或回答" onChange={e => setQuery(e.target.value)} />
      </label>
      <div className="sag-segment">
        <button aria-pressed={!archived} onClick={() => setArchived(false)}>最近</button>
        <button aria-pressed={archived} onClick={() => setArchived(true)}>已归档</button>
      </div>
    </div>
    {error && <p role="alert" className="sag-warning">{error}</p>}
    <div className="sag-thread-list">
      {!items ? <LoadingState /> : !shown.length && <EmptyState title={needle ? "未找到相关对话" : archived ? "暂无归档" : "暂无对话"} />}
      {shown.map(t => <div className="sag-row" key={t.id}>
        {editing === t.id ? <form className="sag-rename" onSubmit={e => {
          e.preventDefault(); if (name.trim()) void update({ ...t, title: name.trim() });
        }}>
          <ExpandableField aria-label="对话名称" maxLength={100} required autoFocus value={name} onChange={e => setName(e.target.value)} />
          <button type="submit" aria-label="保存名称" className="sag-icon" disabled={!name.trim()}><Check size={16} /></button>
          <button type="button" aria-label="取消改名" className="sag-icon" onClick={() => setEditing("")}><X size={16} /></button>
        </form> : <>
          <button type="button" className="sag-row-copy sag-open" onClick={() => open(t)}>
            <strong>{threadName(t)}</strong>
            <span>{t.pinned && "已置顶 · "}{formatDateTime(t.updated)} · {t.turns.length} 轮问答</span>
          </button>
          <div className="sag-actions">
            <button className="sag-icon" aria-label={t.pinned ? "取消置顶" : "置顶"} title={t.pinned ? "取消置顶" : "置顶"}
              onClick={() => update({ ...t, pinned: !t.pinned })}>{t.pinned ? <PinOff size={15} /> : <Pin size={15} />}</button>
            <button className="sag-icon" aria-label="重命名" title="重命名" onClick={() => { setName(threadName(t)); setEditing(t.id); }}><Pencil size={15} /></button>
            <button className="sag-icon" aria-label="导出 Markdown" title="导出 Markdown" onClick={() => download(t)}><Download size={15} /></button>
            <button className="sag-icon" aria-label={archived ? "取消归档" : "归档"} title={archived ? "取消归档" : "归档"}
              onClick={() => update({ ...t, archived: !t.archived })}>{archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}</button>
            <button className="sag-icon" aria-label="删除对话" title="删除对话" onClick={() => remove(t)}><Trash2 size={15} /></button>
          </div>
        </>}
      </div>)}
    </div>
    <div className="modal-footer sag-thread-footer">
      <small className="sag-note">历史记录保存在此浏览器中</small>
      <button type="button" className="btn btn-primary" onClick={() => open(null)}>新对话</button>
    </div>
  </Modal>;
}
