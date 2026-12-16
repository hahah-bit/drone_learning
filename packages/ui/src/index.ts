import boards from "./hardware.json";

export const BOARD_STATUSES = [
  { value: "todo", label: "待执行" },
  { value: "pending_approval", label: "待审批" },
  { value: "in_progress", label: "进行中" },
  { value: "done", label: "已完成" },
  { value: "pending_verification", label: "待验证" },
] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number]["value"];

export type HardwareLink = { label: string; url: string };
export interface HardwarePart {
  name: string;
  summary: string;
  detail: string;
  x: number;
  y: number;
  icon: "usb" | "button" | "led" | "chip" | "antenna" | "pins" | "power" | "clock" | "sensor" | "other"
    | "rotor" | "motor" | "frame" | "battery" | "shell" | "camera";
  links: HardwareLink[];
}
export type BoardKind = "esp32" | "pico" | "uno" | "quadcopter";
export interface HardwareComponent {
  ref: string;
  name: string;
  shape: "chip" | "passive" | "connector" | "sensor" | "led" | "capacitor";
  /** The component centre in percent from the board's top left. */
  x: number;
  y: number;
  width_mm: number;
  length_mm: number;
  height_mm: number;
  rotation: number;
  value: string;
}
export const componentShapes = {
  chip: "芯片", passive: "贴片阻容", connector: "连接器", sensor: "传感器", led: "指示灯", capacitor: "圆柱电容",
} satisfies Record<HardwareComponent["shape"], string>;
export interface HardwareDesign {
  kind: "board" | "motor" | "camera" | "component" | "other";
  role: string;
  voltage_min?: number | null;
  voltage_max?: number | null;
  current_a?: number | null;
  weight_g?: number | null;
  width_mm?: number | null;
  length_mm?: number | null;
  height_mm?: number | null;
  mount_mm?: number | null;
  interfaces: string[];
  components: HardwareComponent[];
}
export interface HardwareData {
  name: string;
  subtitle: string;
  description: string;
  visual: BoardKind | "image" | "glb";
  asset_id: string | null;
  sort_order: number;
  parts: HardwarePart[];
  design?: HardwareDesign | null;
  specs: { label: string; value: string }[];
  links: HardwareLink[];
}
export interface HardwareItem extends HardwareData {
  id: string;
  book_id: string;
  version: number;
  status: "draft" | "published";
  has_changes: boolean;
}
export const boardPresets = boards as Record<BoardKind, Omit<HardwareData, "asset_id" | "sort_order" | "visual">>;
export const DOC_TYPES = [
  { value: "workflow", label: "最终流程" },
  { value: "process", label: "详细过程" },
  { value: "issue", label: "问题与解决" },
] as const;
export type DocType = (typeof DOC_TYPES)[number]["value"];
export const docTypeLabel = (t: string) => DOC_TYPES.find((d) => d.value === t)?.label ?? t;
export const boardStatusLabel = (s: string) => BOARD_STATUSES.find((b) => b.value === s)?.label ?? s;

export interface FlowSection {
  title: string;
  depth: 1 | 2 | 3;
  body: string;
  image: string;
  caption: string;
  model: string;
  parameters: { name: string; value: string; unit: string }[];
  formula: string;
  code: string;
  language: string;
  checklist: string[];
}

export interface FlowContent {
  title: string;
  summary: string;
  sort_order: number;
  cover: string;
  sections: FlowSection[];
  references: { title: string; url: string }[];
}
export interface PublicFlow extends FlowContent {
  id: string;
  updated_at: string;
}
export interface AdminFlow extends PublicFlow {
  version: number;
  published: boolean;
  has_unpublished_changes: boolean;
}

// Both the editor and the reader derive the section numbers from the same ordered outline.
export function flowNumbers(sections: FlowSection[]): string[] {
  const parts = [0, 0, 0];
  return sections.map(({ depth }) => {
    parts[depth - 1]++;
    parts.fill(0, depth);
    if (depth === 1 && parts[0] <= 20) return String.fromCodePoint(0x2460 + parts[0] - 1);
    return parts.slice(0, depth).join(".");
  });
}
