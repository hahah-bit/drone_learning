import { marked } from "marked";

// 安全 Markdown 渲染：原始 HTML 一律转义（不执行脚本/iframe），
// asset://<uuid> 引用转换为受控媒体 URL。服务端与浏览器端均可运行。
export function renderMarkdown(md: string, assetBase = "/api/v1/public/assets"): string {
  const withAssets = (md || "").replace(
    /asset:\/\/([0-9a-fA-F-]{36})/g,
    (_m, id) => `${assetBase}/${id}`,
  );
  const renderer = new marked.Renderer();
  // 原始 HTML token 转义显示
  renderer.html = ({ text }: { text: string }) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  renderer.link = function ({ href, title, tokens }: any) {
    const text = this.parser.parseInline(tokens);
    const safe = /^(https?:|mailto:|\/|#)/i.test(href || "") ? href : "#";
    const ext = /^https?:/i.test(safe) ? ' target="_blank" rel="noopener noreferrer"' : "";
    return `<a href="${safe}"${title ? ` title="${title}"` : ""}${ext}>${text}</a>`;
  };
  renderer.heading = function ({ tokens, depth }: any) {
    const text = this.parser.parseInline(tokens);
    const plain = text.replace(/<[^>]+>/g, "");
    const id = plain.trim().toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, "-");
    return `<h${depth} id="${id}">${text}</h${depth}>\n`;
  };
  return marked.parse(withAssets, { renderer, async: false }) as string;
}

export interface TocItem { level: number; text: string; id: string }
export function extractToc(md: string): TocItem[] {
  const items: TocItem[] = [];
  let inCode = false;
  for (const line of (md || "").split("\n")) {
    if (line.trimStart().startsWith("```")) inCode = !inCode;
    if (inCode) continue;
    const m = line.match(/^(#{1,3})\s+(.+)$/);
    if (m) {
      const text = m[2].replace(/[*_`]/g, "").trim();
      items.push({ level: m[1].length, text, id: text.toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, "-") });
    }
  }
  return items;
}
