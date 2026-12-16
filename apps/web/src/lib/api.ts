import type { PublicDocument, ResourceItem } from "@drone/api-client";
import type { HardwareItem, PublicFlow } from "@drone/ui";

const API_BASE = (process.env.INTERNAL_API_URL || "http://localhost:8000").replace(/\/+$/, "");

export interface NavDocumentItem {
  summary?: string;
  reading_minutes?: number;
  tags?: string[];
  cover_asset_id?: string | null;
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

export interface Book {
  id: string;
  name: string;
  slug: string;
  description: string;
  tags: string[];
  chapters: NavChapter[];
  template: "hardware" | "standard";
  hardware_count: number;
}

export interface NavigationResponse {
  books: Book[];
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
  featured_tutorial?: string;
  featured_issue?: string;
  show_updates?: boolean;
  show_issues?: boolean;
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

export function getFlows() {
  return fetchPublic<{ items: PublicFlow[] }>("/api/v1/public/flows");
}

export function getHardware(id: string) {
  return fetchPublic<{ items: HardwareItem[] }>("/api/v1/public/books/" + encodeURIComponent(id) + "/hardware");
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

interface RawNavCourse extends Partial<Omit<Book, "chapters">> {
  sort_order?: number;
  chapters?: RawNavChapter[];
}

interface RawNavChapter extends Omit<NavChapter, "children" | "documents"> {
  sort_order?: number;
  children?: RawNavChapter[];
  documents?: NavDocumentItem[];
}

interface RawNavigationResponse {
  courses?: RawNavCourse[];
  course?: RawNavCourse | null;
  chapters?: RawNavChapter[];
}

interface RawDocumentDetail extends DocumentDetail {
  related_workflow?: RelatedDocumentItem | null;
}

function normalizeStringList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((item): item is string => typeof item === "string" && item.trim() !== ""))];
}

function normalizeChapters(chapters?: RawNavChapter[] | null): NavChapter[] {
  if (!Array.isArray(chapters)) return [];
  return [...chapters]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((ch) => ({
      id: ch.id,
      title: ch.title,
      documents: Array.isArray(ch.documents)
        ? ch.documents.filter((doc): doc is NavDocumentItem => Boolean(doc && doc.slug))
            .map(doc => ({ ...doc, type: doc.type || "workflow", tags: normalizeStringList(doc.tags) }))
        : [],
      children: normalizeChapters(ch.children),
    }));
}

function normalizeDocumentItem<T extends DocumentListItem>(doc: T): T {
  return {
    ...doc,
    tags: normalizeStringList(doc.tags),
  };
}

function inferResourceSource(rawUrl?: string | null): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
    if (!host) return undefined;
    if (host === "github.com" || host.endsWith(".github.com")) return "github";
    if (host === "youtube.com" || host === "youtu.be" || host.endsWith(".youtube.com")) return "youtube";
    if (host === "bilibili.com" || host.endsWith(".bilibili.com")) return "bilibili";
    if (host === "arxiv.org" || host.endsWith(".arxiv.org")) return "arxiv";
    if (host === "openreview.net" || host.endsWith(".openreview.net")) return "openreview";
    if (host === "proceedings.mlr.press") return "pmlr";
    if (host.includes("hackertube")) return "hackertube";
    return host;
  } catch {
    return undefined;
  }
}

function normalizeResource(item: PublicResource): PublicResource {
  const url = item.url || item.canonical_url || undefined;
  const year =
    typeof item.year === "number"
      ? item.year
      : typeof item.published_year === "number"
        ? item.published_year
        : undefined;
  return {
    ...item,
    url,
    canonical_url: item.canonical_url || url,
    year,
    published_year: year,
    source: item.source?.trim() || inferResourceSource(url),
    tags: normalizeStringList(item.tags),
    authors: normalizeStringList(item.authors),
  };
}

export async function getNavigation(): Promise<NavigationResponse | null> {
  const raw = await fetchPublic<RawNavigationResponse>("/api/v1/public/navigation");
  if (!raw) return null;

  const courses = raw.courses ?? [{ ...raw.course, chapters: raw.chapters }];
  const books = [...courses]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((course): Book => ({
      id: course.id || course.slug || "default",
      slug: course.slug || course.id || "default",
      name: course.name || "未命名书籍",
      description: course.description || "",
      tags: normalizeStringList(course.tags),
      template: course.template ?? "standard",
      hardware_count: course.hardware_count ?? 0,
      chapters: normalizeChapters(course.chapters),
    }))
    .filter(book => book.template === "hardware" ? book.hardware_count > 0
      : book.chapters.some(ch => countChapterDocs(ch) > 0));
  return { books };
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
  const raw = await fetchPublic<DocumentListResponse>(`/api/v1/public/documents${qs}`);
  if (!raw) return null;
  const items = Array.isArray(raw.items) ? raw.items.map((item) => normalizeDocumentItem(item)) : [];
  return {
    ...raw,
    items,
  };
}

export async function getDocument(slug: string): Promise<DocumentDetail | null> {
  if (!slug) return null;
  const raw = await fetchPublic<RawDocumentDetail>(`/api/v1/public/documents/${encodeURIComponent(slug)}`);
  if (!raw) return null;

  const relatedMap = new Map<string, RelatedDocumentItem>();
  if (raw.related_workflow?.slug) {
    relatedMap.set(raw.related_workflow.slug, raw.related_workflow);
  }
  if (Array.isArray(raw.related)) {
    for (const item of raw.related) {
      if (item?.slug && !relatedMap.has(item.slug)) {
        relatedMap.set(item.slug, item);
      }
    }
  }

  return {
    ...normalizeDocumentItem(raw),
    related: Array.from(relatedMap.values()),
  };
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
  const raw = await fetchPublic<ResourceListResponse>(`/api/v1/public/resources${qs}`);
  if (!raw) return null;
  const items = Array.isArray(raw.items) ? raw.items.map((item) => normalizeResource(item)) : [];
  return {
    ...raw,
    items,
  };
}

export async function search(q: string): Promise<SearchResponse | null> {
  const trimmed = (q || "").trim();
  if (!trimmed) return { documents: [], resources: [] };
  const qs = buildQuery([["q", trimmed]]);
  const raw = await fetchPublic<SearchResponse>(`/api/v1/public/search${qs}`);
  if (!raw) return null;
  return {
    documents: Array.isArray(raw.documents)
      ? raw.documents.map((doc) => normalizeDocumentItem(doc))
      : [],
    resources: Array.isArray(raw.resources)
      ? raw.resources.map((res) => normalizeResource(res))
      : [],
  };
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

export function docTypeLabel(type?: string): string {
  if (type === "issue") return "问题与解决";
  if (type === "process") return "实践笔记";
  return "图文教程";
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
    case "youtube":
      return "YouTube";
    case "bilibili":
      return "Bilibili";
    case "arxiv":
      return "arXiv";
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

export function chapterDocs(chapter: NavChapter, type?: string): NavDocumentItem[] {
  const docs = (chapter.documents ?? []).filter(item => !type || (item.type ?? "workflow") === type);
  return docs.concat((chapter.children ?? []).flatMap(child => chapterDocs(child, type)));
}

export function bookHref(book: Book, chapter?: string, topic?: string): string {
  const params = new URLSearchParams({ book: book.slug });
  if (chapter) params.set("chapter", chapter);
  if (topic) params.set("topic", topic);
  return "/tutorials?" + params;
}

export function shelfHref(topic?: string, list = false): string {
  const params = new URLSearchParams();
  if (topic) params.set("topic", topic);
  if (list) params.set("view", "list");
  return params.size ? "/?" + params : "/";
}

export function bookDocs(book: Book, type?: string): NavDocumentItem[] {
  return book.chapters.flatMap(ch => chapterDocs(ch, type));
}

export function chapterPath(chapters: NavChapter[], id: string): NavChapter[] {
  for (const chapter of chapters) {
    if (chapter.id === id) return [chapter];
    const descendants = chapterPath(chapter.children ?? [], id);
    if (descendants.length) return [chapter, ...descendants];
  }
  return [];
}

export function countChapterDocs(chapter: NavChapter, onlyType?: string): number {
  const docs = (chapter.documents ?? []).filter((d) => !onlyType || (d.type ?? "workflow") === onlyType);
  const childrenCount = (chapter.children ?? []).reduce((sum, ch) => sum + countChapterDocs(ch, onlyType), 0);
  return docs.length + childrenCount;
}
