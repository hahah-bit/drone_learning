"use client";

import { useState } from "react";
import { ChevronRight, LocateFixed, RotateCw, Trash2, X } from "lucide-react";
import { absolute, type Board } from "@/lib/pcb";
import type { usePcbStudio } from "./usePcbStudio";

export function Field({label, value, limit, save}:{
  label:string; value:string|number; limit?:number; save:(text:string)=>void;
}) {
  return <label className="pcb-field"><span>{label}</span>
    <input key={value} aria-label={label} type={typeof value==="number"?"number":"text"} step="any"
      defaultValue={value} maxLength={limit} onKeyDown={e=>{
        if (e.nativeEvent.isComposing) return;
        if (e.key==="Escape") e.currentTarget.value = String(value);
        if (e.key==="Enter" || e.key==="Escape") e.currentTarget.blur();
      }} onBlur={e=>{
        const text = e.currentTarget.value.trim();
        if (text !== String(value) && (text || typeof value==="string")) save(text);
        e.currentTarget.value = String(value);
      }} /></label>;
}
export function PcbInspector({ studio }: { studio:ReturnType<typeof usePcbStudio> }) {
  const {doc, selection, select, run, commit} = studio;
  const b = doc.board;
  const p = b.parts.find(part=>part.ref===selection.part);
  const t = b.tracks.find(track=>track.id===selection.track);
  const [tracks,setTracks] = useState(false);
  function update(board: Board) { return commit({...doc,board},"已更新属性"); }
  return <aside className="pcb-side pcb-inspector" aria-label="属性面板">
    <h3>{p ? "元件属性" : t ? "走线属性" : "板框尺寸"}{p||t ?
      <button aria-label="退出属性" onClick={()=>select({})}><X size={15}/></button> : <small>mm</small>}</h3>
    {p ? <>
      <div className="pcb-pair">
        <Field label="位号" value={p.ref} limit={32} save={ref=>{
          if (update({...b,parts:b.parts.map(i=>i===p ? {...p,ref} : i)})) select({part:ref});
        }}/>
        <Field label="值 / 型号" value={p.value} limit={160} save={value=>update({...b,parts:b.parts.map(i=>i===p ? {...p,value} : i)})}/>
        {(["x","y"] as const).map(axis=><Field key={axis} label={axis.toUpperCase()+" (mm)"} value={p[axis]}
          save={n=>run({op:"move",ref:p.ref,x:p.x,y:p.y,[axis]:+n})}/>)}
      </div>
      <div className="pcb-pair">
        <button onClick={()=>run({op:"rotate",ref:p.ref,degrees:90})} title="顺时针旋转 90°"><RotateCw size={14}/>{p.rotation}°</button>
        <button className="pcb-danger" onClick={()=>run({op:"remove",ref:p.ref})}><Trash2 size={14}/>删除</button>
      </div>
      <h3>焊盘名称<small>{p.pads.length}</small></h3>
      <div className="pcb-list">
        {p.pads.map(pad=>{
          const pos = absolute(p,pad);
          return <div key={pad.num} title={pos.x+", "+pos.y+" mm"}>
            <Field label={p.ref+"."+pad.num} value={pad.name} limit={100}
              save={name=>update({...b,parts:b.parts.map(i=>i===p ? {...p,pads:p.pads.map(j=>j===pad ? {...j,name}:j)} : i)})}/>
          </div>;
        })}
      </div>
    </> : t ? <>
      <Field label="网络名" value={t.net} limit={100} save={net=>update({...b,tracks:b.tracks.map(i=>i===t ? {...t,net}:i)})}/>
      <div className="pcb-pair">
        <Field label="线宽 (mm)" value={t.width} save={n=>update({...b,tracks:b.tracks.map(i=>i===t ? {...t,width:+n}:i)})}/>
        <button onClick={()=>update({...b,tracks:b.tracks.map(i=>i===t ? {...t,layer:t.layer==="top"?"bottom":"top"}:i)})}
          title="切换布线层">{t.layer==="top"?"顶层":"底层"} ⇄</button>
      </div>
      <button className="pcb-danger" onClick={()=>run({op:"unroute",id:t.id})}><Trash2 size={14}/>删除走线</button>
      <h3>路径坐标<small>mm</small></h3>
      <div className="pcb-list">{t.points.map((point,i)=><div className="pcb-pair" key={i}>
        {(["x","y"] as const).map(axis=><Field label={i+1+" · "+axis.toUpperCase()} value={point[axis]} key={axis}
          save={n=>update({...b,tracks:b.tracks.map(line=>line!==t ? line : {...t,
            points:t.points.map((pt,j)=>i===j?{...pt,[axis]:+n}:pt)})})}/>)}
      </div>)}</div>
    </> : <>
      <div className="pcb-pair">
        <Field label="宽度" value={b.width} save={v=>run({op:"resize",width:+v,height:b.height})}/>
        <Field label="高度" value={b.height} save={v=>run({op:"resize",width:b.width,height:+v})}/>
      </div>
      <div className="pcb-switch">
        <button aria-pressed={!tracks} onClick={()=>setTracks(false)}>元件 {b.parts.length}</button>
        <button aria-pressed={tracks} onClick={()=>setTracks(true)}>走线 {b.tracks.length}</button>
      </div>
      <div className="pcb-list">
        {tracks ? b.tracks.map(i=><button key={i.id} onClick={()=>select({track:i.id})}>
          <b className={i.layer}/><strong>{i.id}</strong><span>{i.net || i.width+" mm"}</span><ChevronRight size={14}/>
        </button>) : b.parts.map(i=><button key={i.ref} onClick={()=>select({part:i.ref})}>
          <strong>{i.ref}</strong><span>{i.value}</span><ChevronRight size={14}/>
        </button>)}
        {!(tracks ? b.tracks : b.parts).length && <p>暂无{tracks?"走线":"元件"}</p>}
      </div>
      <div className="pcb-hint"><LocateFixed size={15}/>点选对象可编辑属性</div>
    </>}
  </aside>;
}
