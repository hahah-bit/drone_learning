export const BOARD_STATUSES = [
  { value: "todo", label: "待执行" },
  { value: "pending_approval", label: "待审批" },
  { value: "in_progress", label: "进行中" },
  { value: "done", label: "已完成" },
  { value: "pending_verification", label: "待验证" },
] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number]["value"];
export const DOC_TYPES = [
  { value: "workflow", label: "最终流程" },
  { value: "process", label: "详细过程" },
  { value: "issue", label: "问题与解决" },
] as const;
export type DocType = (typeof DOC_TYPES)[number]["value"];
export const docTypeLabel = (t: string) => DOC_TYPES.find((d) => d.value === t)?.label ?? t;
export const boardStatusLabel = (s: string) => BOARD_STATUSES.find((b) => b.value === s)?.label ?? s;
