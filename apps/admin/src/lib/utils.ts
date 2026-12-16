import { ApiError } from "@drone/api-client";
import { docTypeLabel } from "@drone/ui";

export function adminDocTypeLabel(type: string): string {
  return type === "process" ? "详细过程 / 笔记" : docTypeLabel(type);
}

export function extractItems<T = any>(res: any): T[] {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (Array.isArray(res.items)) return res.items;
  return [];
}

export function extractTotal(res: any, fallbackLen = 0): number {
  if (res && typeof res.total === "number") return res.total;
  return fallbackLen;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  } catch {
    return d.toLocaleString("zh-CN");
  }
}

export function formatBytes(bytes?: number | null): string {
  if (bytes == null || Number.isNaN(bytes)) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function getShanghaiToday(): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === "year")?.value ?? "";
    const m = parts.find((p) => p.type === "month")?.value ?? "";
    const d = parts.find((p) => p.type === "day")?.value ?? "";
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback below
  }
  return new Date().toISOString().slice(0, 10);
}

export function isTaskOverdue(
  dueDate?: string | null,
  status?: string,
  serverOverdue?: boolean,
): boolean {
  if (status === "done") return false;
  if (typeof serverOverdue === "boolean") return serverOverdue;
  if (!dueDate) return false;
  return getShanghaiToday() > dueDate.slice(0, 10);
}

const ERROR_MESSAGES_ZH: Record<string, string> = {
  INVALID_CREDENTIALS: "用户名或密码不正确，请检查后重试",
  ACCOUNT_LOCKED: "登录失败次数过多，账号已临时锁定，请稍后再试",
  UNAUTHORIZED: "登录状态已失效，请重新登录",
  FORBIDDEN: "没有权限执行这个操作",
  NOT_FOUND: "要找的内容不存在",
  VERSION_CONFLICT: "内容已被另一位管理员修改，请刷新后重试",
  VALIDATION_ERROR: "填写内容不符合要求，请检查后重试",
};

export function getErrorMessage(err: unknown, fallback = "操作失败，请稍后重试"): string {
  if (!err) return fallback;
  if (err instanceof ApiError) {
    if (err.code && ERROR_MESSAGES_ZH[err.code]) {
      return ERROR_MESSAGES_ZH[err.code];
    }
    if (err.status === 401) return ERROR_MESSAGES_ZH.UNAUTHORIZED;
    const msg = err.message || fallback;
    // 后端英文原样透传对用户不友好；纯英文信息时退回中文兜底文案
    if (/^[\x00-\x7F]+$/.test(msg)) return fallback;
    return msg;
  }
  if (err instanceof Error) {
    if (/failed to fetch|network/i.test(err.message)) {
      return "连不上服务器，请确认后端服务已启动";
    }
    return err.message || fallback;
  }
  return String(err);
}

export function docStatusLabel(status?: string): string {
  switch (status) {
    case "draft":
      return "草稿";
    case "published":
      return "已发布";
    case "offline":
      return "已下架";
    default:
      return status || "-";
  }
}

export function docStatusTone(status?: string): "neutral" | "ok" | "warn" {
  if (status === "published") return "ok";
  if (status === "offline") return "warn";
  return "neutral";
}

export function issueStatusLabel(status?: string | null): string {
  switch (status) {
    case "open":
      return "待处理";
    case "investigating":
      return "排查中";
    case "resolved":
      return "已解决";
    default:
      return status || "未设置";
  }
}

export function resourceTypeLabel(type?: string): string {
  switch (type) {
    case "video":
      return "视频";
    case "paper":
      return "论文";
    case "project":
      return "GitHub 项目";
    default:
      return type || "-";
  }
}

export function collectorHealthLabel(health?: string): string {
  switch (health) {
    case "ready":
      return "正常";
    case "disabled":
      return "已停用";
    case "source_unavailable":
      return "来源不可用";
    case "schema_changed":
      return "结构变更";
    case "rate_limited":
      return "限流中";
    default:
      return health || "未知";
  }
}

export function collectorHealthTone(
  health?: string,
): "ok" | "neutral" | "warn" | "danger" {
  switch (health) {
    case "ready":
      return "ok";
    case "disabled":
      return "neutral";
    case "rate_limited":
      return "warn";
    case "source_unavailable":
    case "schema_changed":
      return "danger";
    default:
      return "neutral";
  }
}

export function runStatusLabel(status?: string): string {
  switch (status) {
    case "queued":
      return "排队中";
    case "running":
      return "运行中";
    case "succeeded":
      return "成功";
    case "partial":
      return "部分完成";
    case "failed":
      return "失败";
    default:
      return status || "-";
  }
}

export function runStatusTone(
  status?: string,
): "ok" | "neutral" | "accent" | "warn" | "danger" {
  switch (status) {
    case "succeeded":
      return "ok";
    case "running":
      return "accent";
    case "queued":
      return "neutral";
    case "partial":
      return "warn";
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}

export function assetStatusLabel(status?: string): string {
  switch (status) {
    case "uploading":
      return "上传中";
    case "ready":
      return "可用";
    case "failed":
      return "失败";
    case "deleting":
      return "删除中";
    case "deleted":
      return "已删除";
    default:
      return status || "-";
  }
}

export function safeUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function parseTagsInput(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);
}
