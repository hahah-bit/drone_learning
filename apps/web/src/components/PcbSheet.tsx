"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, Download, Eye, FileText, Paperclip, Pencil, Plus, Printer, Trash2, X } from "lucide-react";
import { columns, sectionNames, sections, type PcbSample, type Project, type Sheet } from "@/lib/pcb";
import { exportDesign } from "@/lib/pcbFiles";
import { pcbSamples } from "@/lib/pcbSamples";
import styles from "./PcbSheet.module.css";

type Props = {
  doc: Project;
  commit: (doc: Project, label: string) => void;
  notify: (message: string) => void;
  importPdf: () => void;
};

// 同一格的连续输入只产生一次撤销记录。镜像文字也用于自适应行高和直接打印。
function Cell({ value, label, save }: { value: string; label: string; save: (text: string) => void }) {
  const [text, setText] = useState(value);
  return <div className={styles.cell}>
    <span aria-hidden="true">{text || "—"}</span>
    <textarea aria-label={label} rows={1} maxLength={600} value={text} placeholder="—"
      onChange={e => setText(e.target.value)}
      onBlur={() => { if (text !== value) save(text); }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") setText(value);
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }} />
  </div>;
}

function References({ sample }: { sample: PcbSample }) {
  return <div className={styles.links}>
    <a href={sample.productUrl} target="_blank" rel="noreferrer">立创商城 <ArrowUpRight size={13} /></a>
    <a href={sample.pdfUrl} target="_blank" rel="noreferrer">原厂手册 <ArrowUpRight size={13} /></a>
  </div>;
}

function PdfView({ data }: { data: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let objectUrl = "";
    try {
      const prefix = "data:application/pdf;base64,";
      if (!data.startsWith(prefix)) throw Error();
      const raw = atob(data.slice(prefix.length));
      if (!raw.startsWith("%PDF-") || !raw.slice(-1024).includes("%%EOF")) throw Error();
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    } catch {
      setUrl("");
      return;
    }
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [data]);
  if (url === undefined) return <p>正在读取本地 PDF…</p>;
  if (!url) return <p>无法预览，请检查 PDF 是否完整。</p>;
  return <>
    <a className={styles.pdfLink} href={url} target="_blank" rel="noreferrer">单独查看 PDF <ArrowUpRight size={13} /></a>
    <object className={styles.pdf} data={url} type="application/pdf" aria-label="本地 PDF 原件">
      浏览器不支持内嵌 PDF，请点上方链接查看。
    </object>
  </>;
}

export function PcbSheet({ doc, commit, notify, importPdf }: Props) {
  const [preview, setPreview] = useState(false);
  const [showPdf, setShowPdf] = useState(false);
  const [ref, setRef] = useState("");
  const source = pcbSamples.find(item => doc.source.includes(item.part) && doc.source.includes(item.name));
  const [choice, setChoice] = useState(source?.part ?? pcbSamples[0].part);
  const sample = pcbSamples.find(item => item.part === choice)!;
  const { board, sheet, pdf } = doc;
  const selected = board.parts.find(item => item.ref === ref);
  const comparing = !preview && showPdf && pdf;

  function update(key: keyof Sheet, rows: string[][], label: string) {
    if (rows.length > 512) return notify("每张表最多 512 行，请缩小填入范围或删除多余行。");
    commit({ ...doc, sheet: { ...sheet, [key]: rows } }, label);
  }

  function editCell(key: keyof Sheet, row: number, col: number, value: string) {
    const rows = [...sheet[key]];
    rows[row] = [...rows[row]];
    rows[row][col] = value;
    update(key, rows, "编辑" + sectionNames[key]);
  }

  function addPins() {
    const used = new Set(sheet.pins.map(row => row[0].trim()));
    const rows = [...sheet.pins];
    for (const part of selected ? [selected] : board.parts) {
      for (const pad of part.pads) {
        const id = part.ref + "." + pad.num;
        if (used.has(id)) continue;
        rows.push([id, pad.name, "", ""]);
        used.add(id);
      }
    }
    if (rows.length === sheet.pins.length) return notify("这些焊盘已在引脚表中。");
    update("pins", rows, "从焊盘补入 " + (rows.length - sheet.pins.length) + " 个引脚");
  }

  return <div className={styles.sheet}>
    <div className={styles.tools}>
      <div className={styles.switch}>
        <button aria-pressed={!preview} onClick={() => setPreview(false)}><Pencil size={15} />编辑</button>
        <button aria-pressed={preview} onClick={() => setPreview(true)}><Eye size={16} />预览</button>
      </div>
      <div className={styles.actions}>
        <button onClick={() => exportDesign(doc, true)}><Download size={15} />手册 JSON</button>
        <button className={styles.primary} onClick={() => window.print()}><Printer size={16} />打印 / 另存 PDF</button>
      </div>
    </div>
    <div className={preview ? styles.preview : comparing ? styles.compare : styles.layout}>
      <article className={styles.paper} aria-label="数据手册">
        <header>
          <div className={styles.meta}>
            <strong>PCB 数据手册</strong>
            <span>{board.width} × {board.height} mm</span>
          </div>
          <h2>{doc.name}</h2>
          <div className={styles.source}>
            <span>{doc.source ? "参考 · " + doc.source : "自主设计"}</span>
            {source && <References sample={source} />}
          </div>
        </header>
        {sections.map((key, index) => {
          const rows = sheet[key], title = sectionNames[key];
          return <section key={key} className={styles.section}>
            <div className={styles.heading}>
              <h3><span>0{index + 1}</span>{title}</h3>
              {!preview && <div className={styles.actions}>
                {key === "pins" && board.parts.length > 0 && <>
                  <select aria-label="焊盘范围" value={selected?.ref ?? ""} onChange={e => setRef(e.target.value)}>
                    <option value="">全板</option>
                    {board.parts.map(part => <option key={part.ref} value={part.ref}>{part.ref}</option>)}
                  </select>
                  <button onClick={addPins}>从焊盘补齐</button>
                </>}
                <button aria-label={title + "添加一行"} disabled={rows.length >= 512}
                  onClick={e => {
                    const section = e.currentTarget.closest("section");
                    update(key, [...rows, columns[key].map(() => "")], title + "新增一行");
                    requestAnimationFrame(() => section?.querySelector<HTMLTextAreaElement>("tbody tr:last-child textarea")?.focus());
                  }}>
                  <Plus size={15} />添加行
                </button>
              </div>}
            </div>
            <table aria-label={title} className={styles[key]}>
              <thead><tr>
                {columns[key].map(name => <th scope="col" key={name}>{name}</th>)}
                {!preview && <th className={styles.remove} aria-label="操作" />}
              </tr></thead>
              <tbody>
                {!rows.length && <tr><td className={styles.empty} colSpan={columns[key].length + Number(!preview)}>暂无记录</td></tr>}
                {rows.map((row, i) => <tr key={i}>
                  {row.map((value, j) => <td key={j} data-label={columns[key][j]}>
                    {preview ? value || "—" : <Cell key={value} value={value}
                      label={title + "第 " + (i + 1) + " 行" + columns[key][j]}
                      save={text => editCell(key, i, j, text)} />}
                  </td>)}
                  {!preview && <td className={styles.remove}>
                    <button aria-label={"删除" + title + "第 " + (i + 1) + " 行"} title="删除此行"
                      onClick={() => update(key, rows.filter((_, k) => k !== i), title + "删除一行")}><Trash2 size={15} /></button>
                  </td>}
                </tr>)}
              </tbody>
            </table>
          </section>;
        })}
      </article>
      {!preview && <aside className={styles.side}>
        {!comparing && <section>
          <h3><FileText size={17} />器件手册模板</h3>
          <select aria-label="器件手册模板" value={choice} onChange={e => setChoice(e.target.value)}>
            {pcbSamples.map(item => <option value={item.part} key={item.part}>{item.name}</option>)}
          </select>
          <strong>{sample.sheet.params[0][2]}</strong>
          <p>{sample.vendor} · {sample.part} · {sample.sheet.pins.length} 脚</p>
          <References sample={sample} />
          <button className={styles.apply} onClick={() => commit({
            ...doc, sheet: sample.sheet, source: [sample.name, sample.part, sample.pages].join(" · "),
          }, "套用手册 " + sample.name)}>套用模板</button>
          <p>替换当前三张表，可撤销。</p>
        </section>}
        <section>
          <h3><Paperclip size={17} />参考 PDF</h3>
          {pdf ? <>
            <p>{pdf.name}</p>
            <div className={styles.actions}>
              <button onClick={() => setShowPdf(!showPdf)}>{showPdf ? "收起 PDF" : "对照查看"}</button>
              <button onClick={() => { setShowPdf(false); commit({ ...doc, pdf: undefined }, "移除参考 PDF"); }}>
                <X size={14} />移除
              </button>
            </div>
            {showPdf && <PdfView data={pdf.data} />}
          </> : <>
            <button onClick={importPdf}><Plus size={15} />导入 PDF</button>
            <p>仅在本机查看和保存。</p>
          </>}
        </section>
      </aside>}
    </div>
  </div>;
}
