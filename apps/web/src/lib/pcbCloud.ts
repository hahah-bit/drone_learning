import type { PcbCloud, PcbProvider, PcbRequest, PcbResponse, PcbTurn } from "@drone/api-client";
import { absolute, fromHardware, practice, same, type Point, type Project, type Template } from "./pcb.ts";
import { plan } from "./pcbCommands.ts";
import { pcbSamples } from "./pcbSamples.ts";

type Context = {
  project:Project; revision:number; selected:PcbRequest["selected"]; templates:Template[]; hardware:string;
};
export type DrawingRequest = {
  provider:PcbCloud; question:string; history:PcbTurn[]; signal:AbortSignal; onRepair?:()=>void;
};

async function request<T>(path:string, signal:AbortSignal, init?:RequestInit):Promise<T> {
  let response:Response;
  try {
    response = await fetch("/api/v1/"+path, {
      ...init, credentials:"same-origin", cache:"no-store", redirect:"error", signal,
    });
  } catch {
    if (signal.aborted && signal.reason?.name!=="TimeoutError") throw signal.reason;
    throw Error(signal.aborted ? "模型请求超时，请稍后重试。" : "无法连接绘图服务，请检查后台连接。");
  }
  const data = await response.json().catch(()=>null);
  if (response.status===401 || response.status===403) throw Error("没有绘图权限，请先在同一站点登录后台。");
  if (response.status===422) throw Error("绘图上下文不符合要求，请检查画板、模板和指令长度。");
  if (!response.ok || !data) {
    throw Error(data?.code?.startsWith("PCB_") ? data.message : "绘图服务不可用（HTTP "+response.status+"）。");
  }
  return data;
}

export async function drawingProviders(signal:AbortSignal) {
  const result = await request<{providers:PcbProvider[]}>("public/pcb/providers",
    AbortSignal.any([signal,AbortSignal.timeout(8000)]));
  return result.providers;
}

export function drawingContext(ctx:Context, input:Pick<DrawingRequest,"provider"|"question"|"history">):PcbRequest {
  // Send only the editable data, never the attachment, browser storage or session credentials.
  const {project:{name,board,sheet,source},selected,hardware,templates,revision} = ctx;
  if (JSON.stringify(board).length>96*1024) throw Error("画板超过 96 KiB，请拆分工程后再使用云端预览。");
  const pads = board.parts.flatMap(p=>p.pads.map(pin=>({id:p.ref+"."+pin.num,at:absolute(p,pin)})));
  const attached = (point:Point)=>pads.filter(p=>same(point,p.at)).map(p=>p.id);
  return {
    provider:input.provider, revision, question:input.question.trim(), project:{name,board,sheet,source},
    hardware, selected, history:input.history.slice(-4),
    connections:board.tracks.map(t=>({track:t.id,start:attached(t.points[0]),end:attached(t.points.at(-1)!)})),
    templates:[
      {id:"led",name:"LED 指示灯练习板",layout:hardware==="led" ? practice().board : undefined},
      ...templates.map(t=>t.id===hardware ?
        {id:t.id,name:t.name,specs:t.specs,parts:t.parts,layout:fromHardware(t).board} : {id:t.id,name:t.name}),
    ],
    samples:pcbSamples.map(({name,part,sheet})=>({name,part,pins:sheet.pins})),
  };
}

export async function draw(ctx:Context, input:DrawingRequest) {
  const payload = drawingContext(ctx,input);
  const body = JSON.stringify(payload);
  if (new TextEncoder().encode(body).length>96*1024) throw Error("画板和对话超过 96 KiB，请清空对话或拆分工程。");
  const signal = AbortSignal.any([input.signal,AbortSignal.timeout(90000)]);
  const {session} = await request<{session:{csrf_token:string}|null}>("auth/session",signal,{method:"POST"});
  if (!session?.csrf_token) throw Error("请先在同一站点登录后台，登录后即可使用云端绘图。");
  for (;;) {
    signal.throwIfAborted();
    const result = await request<PcbResponse>("admin/pcb/plan",signal,{
      method:"POST", headers:{"Content-Type":"application/json","X-CSRF-Token":session.csrf_token},
      body:payload.feedback ? JSON.stringify(payload) : body,
    });
    signal.throwIfAborted();
    if (result.revision!==ctx.revision || result.provider!==input.provider)
      throw Error("返回的方案与当前画板或模型不匹配，请重新预览。");
    if (!Array.isArray(result.actions) || !result.summary) throw Error("绘图方案不完整。");
    if (!result.actions.length) return {...result,draft:undefined};
    try {
      const draft = plan(ctx.project,{actions:result.actions},{
        templates:ctx.templates, hardware:ctx.hardware, samples:pcbSamples, selected:ctx.selected.part,
      });
      return {...result,draft};
    } catch(error) {
      // The editor knows the exact pad and routing constraints. Allow one corrected proposal.
      const reason = error instanceof Error ? error.message : "操作无法预览。";
      if (payload.feedback) throw Error("模型修正后仍无法预览。"+reason+" 画板未修改。");
      payload.feedback = (reason+" 上次操作 "+JSON.stringify(result.actions)).slice(0,4000);
      input.onRepair?.();
    }
  }
}
