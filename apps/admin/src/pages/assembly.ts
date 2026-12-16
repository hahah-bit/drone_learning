import type { HardwareDesign, HardwareItem } from "@drone/ui";

export const assemblyApi = "/api/v1/admin/assemblies";
export const catalogKey = ["admin", "assemblies", "catalog"] as const;
export const catalogChannel = "drone.hardware.saved";
export const showAdvisor = () => document.getElementById("assembly-advisor")?.scrollIntoView({ block: "start" });
export const projectsKey = ["admin", "assemblies", "projects"] as const;
export const kindLabels = { board: "板卡", motor: "电机", camera: "摄像头" };
export type Kind = keyof typeof kindLabels;
export type Module = HardwareItem & { design: HardwareDesign & { kind: Kind } };
export type Catalog = { books: { id: string; name: string }[]; items: Module[] };
export type Line = { hardware_id: string; quantity: number; x: number; y: number; z: number; rotation: number };
export type Design = { name: string; notes: string; lines: Line[] };
export type Project = Design & { id: string; version: number; updated_at: string };
export type Comparison = {
  status: "match" | "unknown" | "conflict";
  checks: { label: string; before: string; after: string; status: Comparison["status"] | "info"; detail: string }[];
};
export const verdict = { match: "登记参数匹配", unknown: "仍需核对", conflict: "存在冲突" };
export const blank = (): Design => ({ name: "未命名方案", notes: "", lines: [] });
export const line = (hardware_id: string, quantity = 1): Line => ({ hardware_id, quantity, x: 0, y: 0, z: 0, rotation: 0 });
export const editLink = (item: Module) => "/chapters?book=" + item.book_id + "&hardware=" + item.id + "&tab=design";
export const dimensions = (d: Pick<HardwareDesign, "width_mm" | "length_mm" | "height_mm">) =>
  [d.width_mm, d.length_mm, d.height_mm].map(n => n ?? "—").join(" × ") + " mm";
export const volts = (d: HardwareDesign) => d.voltage_min == null && d.voltage_max == null ? "电压未填" :
  (d.voltage_min ?? "?") + " – " + (d.voltage_max ?? "?") + " V";
export const status = (item: Module) => item.status === "draft" ? "草稿" : item.has_changes ? "有改动" : "已发布";

// Project the actual package rectangles, not the enlarged click targets of the editor.
export function footprintWarnings(design: HardwareDesign): string[] {
  const { width_mm: width, length_mm: length, components } = design;
  if (!width || !length || design.kind !== "board") return [];
  const issues: string[] = [];
  if (design.mount_mm && design.mount_mm >= Math.min(width, length)) {
    issues.push("正方形孔位超出板面或落在板边");
  }
  type Axis2 = [number, number];
  const footprints = components.map(c => {
    const angle = c.rotation * Math.PI / 180;
    const axes: Axis2[] = [[Math.cos(angle), Math.sin(angle)], [-Math.sin(angle), Math.cos(angle)]];
    const radius = ([u, v]: Axis2) => (
      c.width_mm * Math.abs(axes[0][0] * u + axes[0][1] * v) +
      c.length_mm * Math.abs(axes[1][0] * u + axes[1][1] * v)
    ) / 2;
    return { x: width * c.x / 100, y: length * c.y / 100, ref: c.ref, axes, radius };
  });
  for (const [i, a] of footprints.entries()) {
    if (a.radius([1, 0]) > Math.min(a.x, width - a.x) + 1e-6 ||
        a.radius([0, 1]) > Math.min(a.y, length - a.y) + 1e-6) issues.push(a.ref + " 伸出板边");
    for (let j = 0; j < i; j++) {
      const b = footprints[j];
      const overlap = [...a.axes, ...b.axes].every(axis =>
        Math.abs((a.x - b.x) * axis[0] + (a.y - b.y) * axis[1]) < a.radius(axis) + b.radius(axis) - 1e-6);
      if (overlap) issues.push(b.ref + " 与 " + a.ref + " 外形重叠");
    }
  }
  return issues.length > 4 ? [...issues.slice(0, 4), "共 " + issues.length + " 处"] : issues;
}

// Only reference stable seed IDs. A removed example must never reappear as an invented part.
export function demo(items: Module[]): Design | null {
  const lines = [
    line("21aefde5-bdb9-5213-a0d0-69132485289c"),
    line("1120d46d-01f5-5a08-a748-6ced7af2e6fc", 4),
    line("dd64ccf3-c2ab-583a-bfc0-ce46436dd71f"),
  ];
  return lines.every(l => items.some(item => l.hardware_id === item.id && item.subtitle === "组装示例 · 虚拟参数"))
    ? { name: "四旋翼 · 教学示例", notes: "本方案使用虚拟型号。对比候选件时，优先核对接口和安装尺寸。", lines }
    : null;
}
