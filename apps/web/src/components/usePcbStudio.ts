"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PcbCloud } from "@drone/api-client";
import { draw, type DrawingRequest } from "@/lib/pcbCloud";
import { columns, practice, readProject, type Project, type Template } from "@/lib/pcb";
import { guide, plan } from "@/lib/pcbCommands";
import { pcbSamples } from "@/lib/pcbSamples";
import { registerPcbAgent } from "@/lib/siteAgent";
import { loadDraft, saveDraft } from "@/lib/pcbFiles";
import type { Selection } from "./PcbCanvas";

function snapshot({ pdf, ...project }: Project) {
  return { ...project, pdfAttached: !!pdf };
}
type History = { project: Project; revision: number; past: Project[]; future: Project[] };
type Store = { saved?: number; queue: Promise<void>; blocked: boolean; dirty: boolean };
type Request = Record<string, unknown>;
export function reason(error: unknown) { return error instanceof Error ? error.message : "操作未完成。"; }

export function usePcbStudio(templates: Template[], hardware: string) {
  const [selection, select] = useState<Selection>({});
  const [conversation,setConversation] = useState(0);
  function newConversation() { setConversation(n=>n+1); }
  const [history, render] = useState<History>(()=>({project:practice(),revision:0,past:[],future:[]}));
  const current = useRef(history);
  const [message, notify] = useState("");
  const [status, setStatus] = useState("读取草稿…");
  const storage = useRef<Store>({queue:Promise.resolve(),blocked:false,dirty:false});
  const contextVersion = useRef(0);
  // Selection is part of the Agent's input but not of the PCB undo history.
  function choose(next:Selection) {
    if (next.part !== selection.part || next.track !== selection.track) contextVersion.current++;
    select(next);
  }
  useLayoutEffect(()=>{contextVersion.current++;},[hardware,templates]);
  useEffect(()=>{
    let active = true;
    async function open() {
      try {
        const draft = await loadDraft();
        if (!active) return;
        if (draft) {
          current.current = { ...current.current, project:readProject(draft.project) };
          storage.current.saved = draft.id;
        }
        setStatus(draft ? "已存本机" : "本机自动保存");
      } catch {
        if (!active) return;
        storage.current.blocked = true;
        setStatus("无法保存，请导出");
        notify("未能打开本机草稿，当前修改只在本页保留，请导出工程。");
      }
      if (active) {
        current.current = {...current.current, revision:Date.now()*1000+Math.floor(Math.random()*1000)};
        render(current.current);
      }
    }
    void open();
    return ()=>{active=false;};
  },[]);

  function publish(next: History, label: string) {
    const previous = current.current;
    if (!previous.revision) throw Error("请稍候，正在读取本机草稿。");
    current.current = next;
    render(next);
    notify(label);
    const store = storage.current;
    store.dirty = true;
    if (store.blocked) return;
    setStatus("正在保存…");
    store.queue = store.queue.then(async ()=>{
      if (store.blocked || current.current !== next) return;
      await saveDraft(store.saved, {id:next.revision,project:next.project});
      store.saved = next.revision;
      if (current.current === next) {
        store.dirty = false;
        setStatus("已存本机");
      }
    }).catch(()=>{
      store.blocked = true;
      setStatus("未保存，请导出");
      notify("本机存储不足或其他标签页已更新草稿。请先导出工程，再刷新页面。");
    });
  }
  function change(project: Project, label: string) {
    const state = current.current;
    const cap = project.board.parts.length>100 || project.board.tracks.length>500 ? 8 : 40;
    publish({project, revision:state.revision+1, past:[...state.past,state.project].slice(-cap),future:[]},label);
  }
  function commit(project: Project, label: string) {
    try {
      if (history.revision !== current.current.revision) throw Error("工程已更新，请重新修改。");
      const { pdf, ...body } = project;
      const clean = readProject(body);
      if (pdf) clean.pdf = pdf;
      change(clean,label);
      return true;
    } catch(e) { notify(reason(e)); return false; }
  }
  function travel(undo: boolean) {
    const {project,revision,past,future} = current.current;
    const target = (undo ? past : future).at(-1);
    if (!target) throw Error(undo ? "没有可撤销的操作。" : "没有可重做的操作。");
    publish({ project:target, revision:revision+1, past:undo ? past.slice(0,-1) : [...past,project],
      future:undo ? [...future,project] : future.slice(0,-1) }, undo ? "已撤销" : "已重做");
    select({});
    newConversation();
  }

  function preview(input: Request) {
    return plan(current.current.project,input,{templates,samples:pcbSamples,selected:selection.part,hardware});
  }
  function version() { return current.current.revision + contextVersion.current; }
  async function previewCloud(input:DrawingRequest) {
    const revision = version();
    const result = await draw({project:current.current.project, selected:selection, hardware, templates, revision},input);
    if (revision!==version()) throw Error("画板或选择已变化，请重新预览。");
    return result;
  }
  function run(action: Request) {
    try {
      const result = preview({actions:[action]});
      change(result.doc, result.changes.join(" · "));
      if (action.op==="place") select({part:result.doc.board.parts.at(-1)?.ref});
      if (action.op==="trace") select({track:result.doc.board.tracks.at(-1)?.id});
      if (["unroute","remove","new","template"].includes(String(action.op))) select({});
      if (action.op==="new" || action.op==="template") newConversation();
      return true;
    } catch (e) { notify(reason(e)); return false; }
  }

  useLayoutEffect(()=>{
    if (!history.revision) return;
    const store = storage.current;
    const persisted = () => store.dirty ? (store.blocked ? "unsaved" : "saving") : "clean";
    const controller = new AbortController();
    const unbind = registerPcbAgent(async (name,input,signal)=>{
      const {project,past,future} = current.current;
      const revision = version();
      if (name === "pcb_state") return {
        revision, storage:persisted(), project:snapshot(project), guide, columns, selected:selection, hardware,
        templates:[{id:"led",name:"LED 指示灯练习板"},...templates],
        samples:pcbSamples.map(({name,part,sheet})=>({name,part,pins:sheet.pins})),
        canUndo:!!past.length, canRedo:!!future.length,
      };
      if (name!=="pcb_plan" && input.revision!==revision) throw Error("工程已更新，请重新读取 pcb_state 并预览。");
      if (name==="pcb_ai_plan") {
        const {draft,...answer} = await previewCloud({
          provider:input.provider as PcbCloud,question:String(input.text),history:[],
          signal:AbortSignal.any([signal,controller.signal]),
        });
        return {...answer,changes:draft?.changes ?? [],project:snapshot(draft?.doc ?? project)};
      }
      if (name==="pcb_undo" || name==="pcb_redo") travel(name==="pcb_undo");
      else if (name==="pcb_plan" || name==="pcb_apply") {
        const {doc,changes} = preview(input);
        if (name==="pcb_plan") return {revision,changes,project:snapshot(doc)};
        change(doc,"Agent · "+changes.join("，"));
        newConversation();
        select({});
      } else throw Error("未知编辑操作。");
      const result = {revision:current.current.revision + contextVersion.current, project:snapshot(current.current.project)};
      await store.queue;
      return {...result, storage:persisted()};
    },async ()=>{
      await store.queue;
      if (store.dirty) throw Error("草稿尚未保存，不能自动离开。请检查保存状态并导出工程。");
    });
    return ()=>{controller.abort();unbind();};
  },[history.revision,selection,templates,hardware]);

  return { doc:history.project, revision:history.revision, commit, run, preview, previewCloud, travel, conversation, newConversation,
    canUndo:!!history.past.length, canRedo:!!history.future.length, selection, select:choose, message, notify, status };
}
