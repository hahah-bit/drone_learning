import type { PublicDocument, ResourceItem } from "@drone/api-client";

const API_BASE = (process.env.INTERNAL_API_URL || "http://localhost:8000").replace(/\/+$/, "");

export interface NavDocumentItem {
  slug: string;
  title: string;
  type?: string;
}

export interface NavChapter {
  id: string;
  title: string;
  children?: NavChapter[];
  documents?: NavDocumentItem[];
}

export interface NavigationCourse {
  name?: string;
  slug?: string;
  description?: string;
}

export interface NavigationResponse {
  course?: NavigationCourse | null;
  chapters?: NavChapter[];
}

export interface DocumentListItem extends Omit<PublicDocument, "tags"> {
  tags?: string[];
}

export interface DocumentListResponse {
  items: DocumentListItem[];
  page?: number;
  page_size?: number;
  total?: number;
}

export interface RelatedDocumentItem {
  slug: string;
  title: string;
  type?: string;
}

export interface AdjacentDocumentItem {
  slug: string;
  title: string;
  type?: string;
}

export interface DocumentDetail extends Omit<PublicDocument, "tags"> {
  tags?: string[];
  related?: RelatedDocumentItem[];
  prev?: AdjacentDocumentItem | null;
  next?: AdjacentDocumentItem | null;
}

export interface PublicResource extends Omit<ResourceItem, "tags" | "type" | "url" | "source"> {
  type?: "video" | "paper" | "project" | string;
  url?: string;
  canonical_url?: string;
  source?: string;
  published_year?: number;
  channel?: string;
  tags?: string[];
  attribution?: string;
  last_collected_at?: string;
}

export interface ResourceListResponse {
  items: PublicResource[];
  page?: number;
  page_size?: number;
  total?: number;
}

export interface SearchResponse {
  documents?: DocumentListItem[];
  resources?: PublicResource[];
}

export interface PublicSettings {
  site_name?: string;
  site_description?: string;
  display_settings?: Record<string, unknown>;
}

export interface DocumentsParams {
  type?: string;
  chapter_id?: string;
  q?: string;
  status?: string;
  issue_status?: string;
  page?: number;
  page_size?: number;
}

export interface ResourcesParams {
  type?: string;
  q?: string;
  sort?: string;
  source?: string;
  page?: number;
  page_size?: number;
}

async function fetchPublic<T>(path: string): Promise<T | null> {
  try {
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(8000)
        : undefined;
    const res = await fetch(`${API_BASE}${path}`, {
      cache: "no-store",
      headers: {
        Accept: "application/json",
      },
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as T;
    return data ?? null;
  } catch {
    return null;
  }
}

function buildQuery(entries: Array<[string, string | number | undefined | null]>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of entries) {
    if (v === undefined || v === null) continue;
    const str = String(v).trim();
    if (str !== "") sp.set(k, str);
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

export async function getNavigation(): Promise<NavigationResponse | null> {
  return fetchPublic<NavigationResponse>("/api/v1/public/navigation");
}

export async function getDocuments(params: DocumentsParams = {}): Promise<DocumentListResponse | null> {
  const issueStatus = params.issue_status || params.status;
  const qs = buildQuery([
    ["type", params.type],
    ["chapter_id", params.chapter_id],
    ["q", params.q],
    ["issue_status", issueStatus],
    ["status", params.status],
    ["page", params.page],
    ["page_size", params.page_size],
  ]);
  return fetchPublic<DocumentListResponse>(`/api/v1/public/documents${qs}`);
}

export async function getDocument(slug: string): Promise<DocumentDetail | null> {
  if (!slug) return null;
  return fetchPublic<DocumentDetail>(`/api/v1/public/documents/${encodeURIComponent(slug)}`);
}

export async function getResources(params: ResourcesParams = {}): Promise<ResourceListResponse | null> {
  const qs = buildQuery([
    ["type", params.type],
    ["q", params.q],
    ["sort", params.sort],
    ["source", params.source],
    ["page", params.page],
    ["page_size", params.page_size],
  ]);
  return fetchPublic<ResourceListResponse>(`/api/v1/public/resources${qs}`);
}

export async function search(q: string): Promise<SearchResponse | null> {
  const trimmed = (q || "").trim();
  if (!trimmed) return { documents: [], resources: [] };
  const qs = buildQuery([["q", trimmed]]);
  return fetchPublic<SearchResponse>(`/api/v1/public/search${qs}`);
}

export async function getSettings(): Promise<PublicSettings | null> {
  return fetchPublic<PublicSettings>("/api/v1/public/settings");
}

export function docHref(doc: { slug: string; type?: string | null }): string {
  const slug = encodeURIComponent(doc.slug);
  if (doc.type === "process") return `/process/${slug}`;
  if (doc.type === "issue") return `/issues/${slug}`;
  return `/tutorials/${slug}`;
}

export function safeExternalUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

export function formatDate(iso?: string | null): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return "";
  }
}

export function truncateText(text?: string | null, maxLen = 160): string {
  if (!text) return "";
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen).trimEnd()}…`;
}

export function issueStatusMeta(status?: string | null): { label: string; tone: "open" | "investigating" | "resolved" | "default" } {
  switch (status) {
    case "open":
      return { label: "待处理", tone: "open" };
    case "investigating":
      return { label: "排查中", tone: "investigating" };
    case "resolved":
      return { label: "已解决", tone: "resolved" };
    default:
      return { label: status || "未标注", tone: "default" };
  }
}

export function resourceSourceLabel(source?: string | null): string {
  switch ((source || "").toLowerCase()) {
    case "hackertube":
      return "HackerTube";
    case "github":
      return "GitHub";
    case "pmlr":
      return "PMLR";
    case "openreview":
      return "OpenReview";
    default:
      return source || "外部来源";
  }
}

export function resourceTypeLabel(type?: string | null): string {
  switch (type) {
    case "video":
      return "视频";
    case "paper":
      return "论文";
    case "project":
      return "项目";
    default:
      return "资源";
  }
}

export function resourceActionLabel(type?: string | null): string {
  switch (type) {
    case "video":
      return "前往观看";
    case "paper":
      return "查看论文";
    case "project":
      return "访问项目";
    default:
      return "前往查看";
  }
}

export function countChapterDocs(chapter: NavChapter, onlyType?: string): number {
  const docs = (chapter.documents ?? []).filter((d) => !onlyType || !d.type || d.type === onlyType);
  const childrenCount = (chapter.children ?? []).reduce((sum, ch) => sum + countChapterDocs(ch, onlyType), 0);
  return docs.length + childrenCount;
}
