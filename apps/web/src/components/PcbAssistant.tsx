"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronRight, Sparkles, Zap } from "lucide-react";
import type { PcbCloud, PcbProvider, PcbTurn } from "@drone/api-client";
import { drawingProviders } from "@/lib/pcbCloud";
import { reason, type usePcbStudio } from "./usePcbStudio";

type Studio = ReturnType<typeof usePcbStudio>;
type Draft = ReturnType<Studio["preview"]>;
export type Preview = Draft & {
  revision:number; turn?:PcbTurn; replace?:boolean;
};
type Model = PcbCloud | "local";
const labels = {deepseek:"DeepSeek",openai:"OpenAI",local:"本地指令"};
const localExamples = [
  ["在 J1 和 R1 之间放电阻", "在 J1 和 R1 之间放一个电阻"],
  ["在 24,18 放一个电容", "在 24,18 放一个电容"],
  ["移动 R1 到 22,12", "移动 R1 到 22,12"],
  ["生成 LED 练习板", "画一个 LED 指示灯练习板"],
  ["放芯片并套用手册", "在 24,18 放置 AP2112K，套用 AP2112K 的数据手册"],
];
const cloudExamples = [
  ["串入限流电阻", "在电源入口和原来的限流电阻之间再串一个 330 Ω 的电阻，其余走线保持不变"],
  ["调整选中元件", "把选中的元件往右挪 2 毫米，再顺时针转 90 度，带着已接的线一起移动"],
  ["按模板画板", "按左边选中的硬件模板新建练习板，板名加上「练习版」，并把主要参数填进手册"],
  ["分析当前画板", "这块板上有哪些元件？结合已有走线解释它们的作用，先不要改图"],
];

export function PcbAssistant({studio,hardware,hidden,planned,setPlanned,afterApply}:{
  studio:Studio; hardware:string; hidden:boolean; planned?:Preview;
  setPlanned:(p:Preview|undefined)=>void; afterApply:()=>void;
}) {
  const {revision,selection,preview,previewCloud,commit,notify,conversation} = studio;
  const [providers,setProviders] = useState<PcbProvider[]>([]);
  const [model,setModel] = useState<Model>();
  const [reload,setReload] = useState(0);
  const [offline,setOffline] = useState("");
  const [command,setCommand] = useState("");
  const [error,setError] = useState("");
  const [turns,setTurns] = useState<PcbTurn[]>([]);
  const [reply,setReply] = useState("");
  const [pending,setPending] = useState("");
  const active = useRef<AbortController|null>(null);
  const cloud = model && model!=="local";
  const current = providers.find(p=>p.id===model);
  const examples = cloud ? cloudExamples : localExamples;
  const previous = reply ? turns.slice(0,-1) : turns;
  useEffect(()=>{
    const controller = new AbortController();
    setOffline("");
    drawingProviders(controller.signal).then(list=>{
      if (controller.signal.aborted) return;
      setProviders(list);
      const available = list.find(p=>p.configured);
      setModel(available?.id ?? "local");
      if (!available) setOffline("后台尚未配置云端模型。");
    }).catch(e=>{
      if (!controller.signal.aborted) {setModel("local");setOffline(reason(e));}
    });
    return ()=>controller.abort();
  },[reload]);

  function cancel() {
    active.current?.abort();
    active.current = null;
    setPending("");
    setError("");
    setReply("");
    setPlanned(undefined);
  }
  useLayoutEffect(()=>{
    cancel();
    return ()=>{active.current?.abort();};
  },[revision,selection.part,selection.track,hardware,hidden,model]);
  useLayoutEffect(()=>{setTurns([]);},[conversation,hardware,model]);

  function remember(turn:PcbTurn, replace=false) {
    setTurns(old=>[...(replace ? [] : old),turn].slice(-4));
  }
  async function prepare(text:string) {
    if (!model || active.current || !text.trim()) return;
    cancel();
    notify("");
    if (model==="local") {
      try { setPlanned({...preview({text}),revision}); }
      catch(e) { setError(reason(e)); }
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(labels[model]+" 正在分析画板和模板…");
    try {
      const result = await previewCloud({
        question:text,provider:model,history:turns,signal:controller.signal,
        onRepair:()=>setPending("初稿未通过画板校验，正在请模型修正…"),
      });
      if (controller.signal.aborted) return;
      const {draft,summary,actions} = result;
      const turn = {question:text.trim(),summary:draft?.alternative ? draft.changes[0] : summary,changes:draft?.changes ?? []};
      if (draft) setPlanned({...draft,revision,turn,replace:["new","template"].includes(actions[0].op)});
      else { remember(turn);setReply(summary);setCommand(""); }
    } catch(e) {
      if (!controller.signal.aborted) setError(reason(e));
    } finally {
      if (active.current===controller) {active.current=null;setPending("");}
    }
  }
  function fill(text:string) {
    cancel();
    setCommand(text);
    if (model==="local") void prepare(text);
    else document.getElementById("pcb-command")?.focus();
  }
  function toggleWiring(p:Preview) {
    setError("");
    try {
      const other = preview({actions:[p.alternative]});
      const turn = p.turn && {...p.turn,summary:other.changes[0],changes:other.changes};
      setPlanned({...other,revision,turn});
    } catch(e) { setError(reason(e)); }
  }
  function apply(p:Preview) {
    if (p.revision!==revision) return setError("工程已变化，请重新预览。");
    if (!commit(p.doc,p.changes.join(" · "))) return;
    if (p.turn) remember(p.turn,p.replace);
    cancel();
    setCommand("");
    afterApply();
  }
  return <div className="pcb-command" hidden={hidden}>
    <div className="pcb-provider">
      <Sparkles size={16}/><strong>绘图助手</strong>
      <select aria-label="绘图模型" disabled={!model} value={model ?? ""}
        onChange={e=>setModel(e.target.value as Model)}>
        {!model && <option value="">正在读取配置…</option>}
        {providers.map(p=><option key={p.id} value={p.id} disabled={!p.configured}>
          {labels[p.id]} · {p.model}{!p.configured && "（未配置）"}
        </option>)}
        <option value="local">本地指令 · 离线</option>
      </select>
      <span>{offline || (current ? "预览时发送画板、手册表格、模板和近期对话，不发送 PDF。" :
        model ? "仅支持固定格式的指令，内容留在本机。" : "")}</span>
      {offline && <button onClick={()=>{setModel(undefined);setReload(n=>n+1);}}>重新检测</button>}
      {turns.length>0 && <button onClick={()=>{cancel();setTurns([]);}}>清空对话（{turns.length}）</button>}
    </div>
    {previous.length>0 && <details className="pcb-dialog">
      <summary>最近对话 · {previous.at(-1)?.question}</summary>
      {previous.map(({question,summary,changes},i)=><div key={i}>
        <b>{question}</b>{summary!==changes[0] && <div>{summary}</div>}
        {changes.length>0 && <small>已应用 · {changes.join(" → ")}</small>}
      </div>)}
    </details>}
    {reply && <div className="pcb-reply" role="status"><b>{turns.at(-1)?.question}</b><div>{reply}</div></div>}
    <form onSubmit={e=>{e.preventDefault();if(!planned) void prepare(command);}}>
      <input id="pcb-command" aria-label="中文绘图指令" value={command} maxLength={1600} autoComplete="off"
        onChange={e=>{setCommand(e.target.value);if(!reply) cancel();else setError("");}}
        placeholder={cloud ? turns.length ? "继续描述下一步，例如「把刚才那颗往下挪 2 毫米」" :
          "描述你的想法，例如「把限流电阻改成 2.2 kΩ，再向下挪 2 毫米」" :
          "试试「在 J1 和 R1 之间放一个电阻」或「在 R1 下方放一个电容」"}/>
      {pending ? <button key="stop" type="button" onClick={e=>{e.preventDefault();cancel();}}>停止等待</button> :
        <button key="submit" type="submit" className="pcb-primary" disabled={!model || !command.trim() || !!planned}>
          预览<ChevronRight size={15}/>
        </button>}
    </form>
    {error && <div role="alert" className="pcb-command-error">{error}</div>}
    {pending ? <div className="pcb-reply" role="status">{pending}</div> : planned ? <div className="pcb-plan">
      <span role="status">
        {planned.turn && !planned.alternative && <b>{planned.turn.summary}</b>}
        {planned.changes.join(" → ")}
      </span>
      {planned.alternative && <button onClick={()=>toggleWiring(planned)}>
        {planned.alternative.wiring==="series" ? "改为串联" : "仅放置"}</button>}
      <button onClick={cancel}>取消</button>
      <button className="pcb-primary" onClick={()=>apply(planned)}><Check size={15}/>应用修改</button>
    </div> : <div className="pcb-examples">
      <span><Zap size={13}/>{cloud ? "试试这样说" : "本地指令"}</span>
      {examples.map(([label,text])=><button key={text} disabled={!model} title={text} onClick={()=>fill(text)}>
        {label}</button>)}
      {model==="local" && hardware!=="led" && <button onClick={()=>fill("根据当前硬件画图")}>按图鉴画板</button>}
    </div>}
  </div>;
}
