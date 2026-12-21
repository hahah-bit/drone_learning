import { blank, pdfLimit, readProject, readSheet, record, type Project } from "./pcb.ts";
import { importEasyEda } from "./pcbImport.ts";

const maxFile = 28 * 1024 * 1024;
export async function importDesign(file: File, current: Project) {
  if (!file.size || file.size > maxFile) throw Error("文件为空或超过 28 MB。");
  const fileName = file.name.replace(/\.[^.]+$/, "").slice(0, 160).trim() || "导入的电路板";
  if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
    if (file.size > pdfLimit) throw Error("PDF 最大为 12 MB。");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-" ||
      !new TextDecoder().decode(bytes.slice(-1024)).includes("%%EOF")) throw Error("无法识别 PDF 或文件不完整。");
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 24576) {
      chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
    }
    const data = "data:application/pdf;base64," + chunks.join("");
    return { doc: readProject({ ...current, pdf: { name: file.name, data } }), message: "已附上 PDF 原件，可在手册中对照填写。", sheet: true };
  }
  let raw;
  try { raw = record(JSON.parse((await file.text()).replace(/^\uFEFF/, ""))); }
  catch { throw Error("请导入练习工程、嘉立创标准版 PCB 源码 JSON 或手册 JSON。"); }
  if (raw.schema === 1) return { doc: readProject(raw), message: "已载入练习工程。", sheet: false };
  if ("pins" in raw && "params" in raw) return {
    doc: { ...current, sheet: readSheet(raw), source: fileName }, message: "已导入三张手册表格。", sheet: true,
  };
  const { board, warnings } = importEasyEda(raw);
  return { doc: { ...blank(fileName), board },
    message: ["已导入标准版 PCB，封装按焊盘示意。", ...warnings].join(" "), sheet: false };
}

export function exportDesign(doc: Project, sheetOnly = false) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(sheetOnly ? doc.sheet : doc)], { type: "application/json" }));
  a.download = doc.name.replace(/[\\/:*?"<>|]/g, "_") + (sheetOnly ? ".sheet.json" : ".pcb.json");
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

type Draft = { id: number; project: Project };
function openStore() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("drone-learning-pcb", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("drafts");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadDraft(): Promise<Draft | undefined> {
  const db = await openStore();
  try {
    return await new Promise<Draft | undefined>((resolve, reject) => {
      const req = db.transaction("drafts").objectStore("drafts").get("current");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally { db.close(); }
}

// The comparison and write run in a single transaction, including across tabs.
export async function saveDraft(expectedId: number | undefined, draft: Draft) {
  const db = await openStore();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("drafts", "readwrite");
      const store = tx.objectStore("drafts");
      const req = store.get("current");
      req.onsuccess = () => {
        if (req.result?.id !== expectedId) tx.abort();
        else store.put(draft, "current");
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? Error("其他页面已保存新的草稿。"));
    });
  } finally { db.close(); }
}
