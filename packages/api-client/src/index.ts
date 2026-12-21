// API 契约类型（与后端 Pydantic 模型及 contracts/openapi.json 对应）与请求封装。
export interface ApiErrorBody { code: string; message: string; details?: Record<string, unknown>; request_id?: string }
export class ApiError extends Error {
  code: string; status: number; details?: Record<string, unknown>;
  constructor(status: number, body: ApiErrorBody) {
    super(body.message || `HTTP ${status}`); this.code = body.code; this.status = status; this.details = body.details;
  }
}
let csrfToken = "";
export const setCsrfToken = (t: string) => { csrfToken = t; };
export const getCsrfToken = () => csrfToken;

export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  if (init.body && typeof init.body === "string") headers["Content-Type"] = "application/json";
  if (init.method && init.method !== "GET" && csrfToken) headers["X-CSRF-Token"] = csrfToken;
  const res = await fetch(path, { ...init, headers, credentials: "same-origin" });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new ApiError(res.status, data?.code ? data : { code: "HTTP_ERROR", message: String(data ?? res.status) });
  return data as T;
}
export const apiJson = <T = any>(path: string, method: string, body?: unknown, extraHeaders?: Record<string, string>) =>
  api<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: extraHeaders });

export type PcbCloud = "deepseek" | "openai";
export type PcbProvider = { id:PcbCloud; model:string; configured:boolean };
export type PcbPoint = { x:number; y:number };
export type PcbPad = PcbPoint & { num:string; name:string };
export type PcbPart = PcbPoint & { ref:string; value:string; rotation:number; pads:PcbPad[] };
export type PcbTrack = { id:string; layer:"top"|"bottom"; width:number; points:PcbPoint[]; net:string };
export type PcbBoard = { width:number; height:number; parts:PcbPart[]; tracks:PcbTrack[] };
export type SheetData = { params:string[][]; pins:string[][]; electrical:string[][] };
export type PcbProject = { name:string; board:PcbBoard; sheet:SheetData; source:string };
export type PcbTemplate = { id:string; name:string; specs?:{label:string; value:string}[];
  parts?:(PcbPoint & {name:string; icon:string})[]; layout?:PcbBoard };
export type PcbTurn = { question:string; summary:string; changes:string[] };
export interface PcbRequest {
  provider:PcbCloud; revision:number; question:string; project:PcbProject; hardware:string;
  templates:PcbTemplate[]; selected:{part?:string; track?:string};
  connections?:{track:string; start:string[]; end:string[]}[];
  samples:{part:string; name:string; pins:string[][]}[]; history:PcbTurn[]; feedback?:string;
}
export type PcbAction =
  | { op:"new"|"resize"; width:number; height:number; name?:string }
  | { op:"template"|"unroute"; id:string }
  | { op:"rename"; name:string }
  | { op:"place"; kind:"resistor"|"capacitor"|"led"|"header"|"chip"|"pad";
      ref?:string; value?:string; pins?:string[]; x?:number; y?:number; anchor?:string;
      side?:"left"|"right"|"above"|"below"; distance?:number; between?:[string,string]; wiring?:"auto"|"none"|"series" }
  | { op:"move"; ref:string; x:number; y:number }
  | { op:"rotate"; ref:string; degrees:number }
  | { op:"value"; ref:string; value:string }
  | { op:"remove"; ref:string }
  | (({ op:"connect"; from:string; to:string } | { op:"trace"; points:PcbPoint[] }) &
      { layer?:"top"|"bottom"; width?:number; net?:string })
  | { op:"sample"; part:string }
  | { op:"sheet"; sheet:SheetData }
  | { op:"row"; section:keyof SheetData; cells:string[] };
export interface PcbResponse {
  provider:PcbCloud; model:string; revision:number; summary:string; actions:PcbAction[];
}

export interface PublicDocument {
  slug: string; type: string; title: string; summary?: string; body_md?: string;
  tags: string[]; chapter_id?: string; cover_asset_id?: string;
  published_at?: string; updated_at?: string; issue_status?: string; environment?: string;
}
export interface ResourceItem {
  id: string; type: "video" | "paper" | "project"; title: string; description?: string;
  url: string; source: string; year?: number; stars?: number; language?: string;
  authors?: string[]; venue?: string; tags: string[]; admin_hidden?: boolean;
  matched_terms?: string[]; first_seen_at?: string;
}
export interface TaskItem {
  id: string; board_id: string; title: string; body_md: string; assignee_id: string | null;
  assignee_name?: string; start_date: string | null; due_date: string | null; status: string;
  priority: "urgent" | "high" | "normal" | "low";
  require_ack: boolean;
  acknowledged_by: string[];
  sort_order: number; version: number; overdue: boolean; completed_at?: string | null;
  created_at?: string; updated_at?: string;
}
