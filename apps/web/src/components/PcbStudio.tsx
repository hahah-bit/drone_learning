"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronRight, CircuitBoard, CircleDot, Cpu, Download, FileText, FileUp,
  Lightbulb, Minus, Plus, Redo2, Rows2, Sparkles, Unplug, Undo2, X, Zap } from "lucide-react";
import { library, type Project, type Template } from "@/lib/pcb";
import { pcbSamples } from "@/lib/pcbSamples";
import { exportDesign, importDesign } from "@/lib/pcbFiles";
import { PcbCanvas, type Tool } from "./PcbCanvas";
import { Field, PcbInspector } from "./PcbInspector";
import { PcbSheet } from "./PcbSheet";
import { reason, usePcbStudio } from "./usePcbStudio";
import "./pcb.css";

const icons = [Minus, Rows2, Lightbulb, Unplug, Cpu, CircleDot];
type Preview = { doc:Project; changes:string[]; revision:number; alternative?:Record<string,unknown>; loose?:boolean };
export function PcbStudio({ templates, initial }: { templates:Template[]; initial:string }) {
  const [hardware,setHardware] = useState(initial || templates[0]?.id || "led");
  const studio = usePcbStudio(templates,hardware);
  const {doc, commit, run, preview, travel, canUndo, canRedo, select, notify, revision} = studio;
  const [sheet, setSheet] = useState(false);
  const [tool, setTool] = useState<Tool>("select");
  const [command,setCommand] = useState("");
  const [planned,setPlanned] = useState<Preview>();
  const [commandError,setCommandError] = useState("");
  const [busy,setBusy] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const pdf = useRef<HTMLInputElement>(null);
  const template = templates.find(i=>i.id===hardware);
  const draft = planned?.doc;
  const added = draft?.board.parts.find(p=>!doc.board.parts.some(old=>old.ref===p.ref));
  const shown = draft ? {...studio,doc:draft,selection:{part:added?.ref}} : studio;
  const examples = [
    ["在 J1 和 R1 之间放电阻", "在 J1 和 R1 之间放一个电阻"],
    ["在 24,18 放一个电容", "在 24,18 放一个电容"],
    ["移动 R1 到 22,12", "移动 R1 到 22,12"],
    ["生成 LED 练习板", "画一个 LED 指示灯练习板"],
    ["放芯片并套用手册", "在 24,18 放置 AP2112K，套用 AP2112K 的数据手册"],
  ];
  useEffect(()=>{ setHardware(initial || templates[0]?.id || "led"); },[initial,templates]);
  useEffect(()=>{
    function key(e:KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.target as Element)?.closest("input,textarea,select,[contenteditable]")) return;
      const undo = e.key.toLowerCase()==="z" && !e.shiftKey;
      if (!undo && !["z","y"].includes(e.key.toLowerCase())) return;
      e.preventDefault();
      if (undo ? canUndo : canRedo) travel(undo);
    }
    window.addEventListener("keydown",key);
    return ()=>window.removeEventListener("keydown",key);
  });
  useEffect(()=>{setPlanned(undefined);setCommandError("");},[revision,sheet,hardware]);
  useEffect(()=>{
    function focus() { setSheet(false); requestAnimationFrame(()=>document.getElementById("pcb-command")?.focus()); }
    window.addEventListener("pcb-assistant",focus);
    return ()=>window.removeEventListener("pcb-assistant",focus);
  },[]);
  function resetEditor() {
    setTool("select");
    select({});
    setPlanned(undefined);
    setCommandError("");
  }
  function prepare(input:Record<string,unknown>, loose=false) {
    try {
      setPlanned({...preview(input),revision,loose});
      setCommandError("");
      notify("");
    } catch(e) {
      if (!loose) setPlanned(undefined);
      setCommandError(reason(e));
    }
  }
  async function load(list: File[]) {
    if (!list.length) return;
    setBusy(true);
    try {
      const isPdf = (f:File)=>/\.pdf$/i.test(f.name) || f.type==="application/pdf";
      if (list.length>2 || (list.length===2 && isPdf(list[0])===isPdf(list[1])))
        throw Error("一次可选一份 JSON 和一份 PDF。");
      list.sort((a,b)=>Number(isPdf(a))-Number(isPdf(b)));
      let next = doc, showSheet = false;
      const info:string[] = [];
      for (const file of list) {
        const result = await importDesign(file,next);
        next = result.doc;
        info.push(result.message);
        showSheet ||= result.sheet;
      }
      if (commit(next,info.join(" "))) { resetEditor(); setSheet(showSheet); }
    } catch(e) { notify(reason(e)); }
    finally { setBusy(false); }
  }
  return <section className="pcb-studio" aria-label="在线设计" aria-busy={!revision||busy} inert={!revision||busy}>
    <header className="pcb-head">
      <div className="pcb-title">
        <span><CircuitBoard size={22}/></span>
        <div><h1>在线设计 <small> / PCB</small></h1>
          <Field label="工程名" value={doc.name} limit={160} save={name=>commit({...doc,name},"已更新工程名")}/>
        </div>
      </div>
      <div className="pcb-switch">
        <button aria-pressed={!sheet} onClick={()=>setSheet(false)}><CircuitBoard size={16}/>PCB 画板</button>
        <button aria-pressed={sheet} onClick={()=>setSheet(true)}><FileText size={16}/>数据手册{doc.pdf && " · PDF"}</button>
      </div>
      <div className="pcb-filebar">
        <button aria-label="撤销" title="撤销 (Ctrl+Z)" onClick={()=>travel(true)} disabled={!canUndo}><Undo2 size={16}/></button>
        <button aria-label="重做" title="重做 (Ctrl+Y)" onClick={()=>travel(false)} disabled={!canRedo}><Redo2 size={16}/></button>
        <i/>
        <button onClick={()=>{resetEditor();setSheet(false);run({op:"new",width:50,height:32});}}><Plus size={15}/>新建</button>
        <button title="选择 PCB 工程、嘉立创标准版 JSON 或手册，可同时选 PDF" onClick={()=>files.current?.click()}><FileUp size={15}/>导入</button>
        <button className="pcb-primary" onClick={()=>exportDesign(doc)}><Download size={15}/>导出工程</button>
        <input type="file" aria-label="导入工程或手册" hidden ref={files} multiple accept=".json,.pdf,application/json,application/pdf"
          onChange={e=>{void load(Array.from(e.target.files??[]));e.target.value="";}}/>
        <input type="file" aria-label="附加 PDF" hidden ref={pdf} accept=".pdf,application/pdf"
          onChange={e=>{void load(Array.from(e.target.files??[]));e.target.value="";}}/>
      </div>
    </header>
    <div className="pcb-status" role="status">
      <span>{busy?"导入中…":planned?"预览中":studio.status}</span>
      <div>{planned ? "画板显示预览效果，点击「应用修改」后才会保存。" : studio.message || (initial && template ? "已选中图鉴模板 "+template.name+"，点「生成布局」开始练习。" :
        "支持嘉立创 EDA 标准版 PCB 源码、练习工程和手册 JSON，可同时导入 PDF。")}</div>
      {studio.message && <button aria-label="关闭提示" onClick={()=>notify("")}><X size={14}/></button>}
    </div>
    {sheet ? <PcbSheet doc={doc} commit={commit} notify={notify} importPdf={()=>pdf.current?.click()}/> :
    <>
      <div className="pcb-work" inert={!!planned}>
        <aside className="pcb-side pcb-library">
          <div className="pcb-templates">
            <h3>硬件模板</h3>
            <select aria-label="硬件模板" value={hardware} onChange={e=>setHardware(e.target.value)}>
              <option value="led">LED 指示灯练习板</option>
              {templates.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <button onClick={()=>{resetEditor();run({op:"template",id:hardware});}} title="替换当前工程，可撤销">
              生成布局<ArrowRight size={14}/></button>
          </div>
          <div>
            <h3>元件库<small>点选放置</small></h3>
            <div className="pcb-parts">{library.map(({kind,title},i)=>{
              const Icon = icons[i];
              const active = typeof tool==="object" && tool.kind===kind && !tool.value;
              return <button key={kind} aria-pressed={active} onClick={()=>setTool(active?"select":{kind,title})}>
                <Icon size={19} strokeWidth={1.65}/>{title}
              </button>;
            })}</div>
          </div>
          <div className="pcb-models">
            <h3>常用芯片<small>按手册引脚</small></h3>
            {pcbSamples.map(s=><button key={s.part} aria-pressed={typeof tool==="object" && tool.value===s.name}
              onClick={()=>setTool({kind:"chip",title:s.name,value:s.name,pins:s.sheet.pins.map(row=>row[1])})} title={s.name}>
              <Cpu size={15}/><span>{s.name.split("-")[0]}</span><small>{s.sheet.pins.length}P</small>
            </button>)}
          </div>
        </aside>
        <PcbCanvas board={shown.doc.board} revision={revision} tool={tool} setTool={setTool} select={select}
          selection={shown.selection} run={run} previewing={!!planned} cancelPreview={()=>setPlanned(undefined)}/>
        <PcbInspector studio={shown}/>
      </div>
      <div className="pcb-command">
        <form onSubmit={e=>{e.preventDefault();prepare({text:command});}}>
          <Sparkles size={18}/><strong>绘图助手</strong>
          <input id="pcb-command" aria-label="中文绘图指令" value={command} maxLength={1600} autoComplete="off"
            onChange={e=>{setCommand(e.target.value);setPlanned(undefined);setCommandError("");}}
            placeholder="试试「在 J1 和 R1 之间放一个电阻」或「在 R1 下方放一个电容」"/>
          <button type="submit" className="pcb-primary" disabled={!command.trim()}>预览<ChevronRight size={15}/></button>
        </form>
        {commandError && <div role="alert" className="pcb-command-error">{commandError}</div>}
        {planned ? <div className="pcb-plan">
          <span role="status">{planned.changes.join(" → ")}</span>
          {planned.alternative && <button onClick={()=>prepare({actions:[planned.alternative]},true)}>仅放置</button>}
          {planned.loose && <button onClick={()=>prepare({text:command})}>改为串联</button>}
          <button onClick={()=>setPlanned(undefined)}>取消</button>
          <button className="pcb-primary" onClick={()=>{
            if (planned.revision!==revision) return notify("工程已变化，请重新预览。");
            if (commit(planned.doc,planned.changes.join(" · "))) {resetEditor();setCommand("");}
          }}><Check size={15}/>应用修改</button>
        </div> : <div className="pcb-examples">
          <span><Zap size={13}/>本地指令</span>
          {examples.map(([label,text])=><button key={text} title={text} onClick={()=>{setCommand(text);prepare({text});}}>
            {label}</button>)}
          {template && <button onClick={()=>{setCommand("根据当前硬件画图");prepare({text:"根据当前硬件画图"});}}>按图鉴画板</button>}
        </div>}
      </div>
      <p className="pcb-note">仅供布局与连线练习。图鉴位置和封装尺寸为示意，未检查短路、间距或载流能力，请勿直接用于制板。</p>
    </>}
  </section>;
}
