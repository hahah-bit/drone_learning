import { test } from "node:test";
import assert from "node:assert/strict";
import { importDesign } from "../apps/web/src/lib/pcbFiles.ts";
import { practice, blank } from "../apps/web/src/lib/pcb.ts";

test("大于编码分段的 PDF 可随工程往返，导入三表不丢附件", async () => {
  const raw = "%PDF-1.4\n" + "x".repeat(50000) + "\n%%EOF";
  const file = new File([raw], "例子.pdf");
  const { doc } = await importDesign(file, blank());
  assert.equal(atob(doc.pdf.data.split(",")[1]), raw);
  const next = await importDesign(new File([JSON.stringify(practice().sheet)], "手册.json"), doc);
  assert.equal(next.doc.pdf.name, "例子.pdf");
  assert.deepEqual(next.doc.sheet, practice().sheet);
  const result = await importDesign(new File([JSON.stringify(next.doc)], "板.json"), practice());
  assert.deepEqual(result.doc, next.doc);
});
test("拒绝截断、伪装和超限文件", async () => {
  for (const file of [new File(["%PDF-1.4"], "bad.pdf"), new File(["Hello%%EOF"], "bad.pdf"),
    new File(["[]"], "bad.json"), new File(["{}"], "bad.json"), { size:32*1024*1024 }]) {
    await assert.rejects(importDesign(file, practice()));
  }
});
