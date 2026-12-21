// The reader and the PCB editor share this registry. Keep it independent of the
// router so WebMCP and agents running in the tab use exactly the same actions.
type Input = Record<string, unknown>;
type PcbHandler = (name: string, input: Input, signal:AbortSignal) => unknown;
let editor: { handle:PcbHandler; beforeLeave?:()=>Promise<void> } | undefined;

export function registerPcbAgent(handle: PcbHandler, beforeLeave?:()=>Promise<void>) {
  const binding = { handle, beforeLeave };
  editor = binding;
  return () => { if (editor === binding) editor = undefined; };
}

const queryKeys = new Map([
  ["/", ["view", "topic", "hardware"]],
  ["/tutorials", ["book", "hardware", "chapter", "topic", "type"]],
  ["/process", ["stage"]],
  ["/issues", ["status", "chapter", "q", "page"]],
  ["/resources", ["type", "q", "sort", "page"]],
  ["/search", ["q"]],
]);

// Check the raw route first. Never let URL normalization turn an untrusted
// scheme, encoded separator or traversal into a router destination.
function readerHref(raw: string) {
  const path = raw.split(/[?#]/, 1)[0];
  const keys = queryKeys.get(path) ??
    (/^\/(?:tutorials|issues|process)\/[a-z0-9-]{1,180}$/.test(path) ? [] : null);
  if (!keys || raw.length > 2048 || /[\x00-\x1f\\]/.test(raw)) return null;
  const { searchParams, hash } = new URL(raw, window.location.origin);
  if (hash && !/^#[\w-]{1,100}$/.test(hash)) return null;
  for (const [key, value] of searchParams) {
    if (!keys.includes(key) || value.length > 200 || searchParams.getAll(key).length > 1) return null;
  }
  return path + (searchParams.size ? "?" + searchParams : "") + hash;
}

function context() {
  const { pathname, search, hash } = window.location;
  const href = readerHref(pathname + search + hash) ?? readerHref(pathname);
  if (!href) throw new Error("当前不在展示端。");
  const links = new Map<string, string>();
  for (const a of document.querySelectorAll<HTMLAnchorElement>(".reader-header a[href], main a[href]")) {
    const raw = a.getAttribute("href") || "";
    const target = readerHref(raw.startsWith("#") ? pathname + search + raw :
      raw.startsWith("?") ? pathname + raw : raw);
    const label = (a.getAttribute("aria-label") || a.innerText || "").trim();
    if (target && label && !links.has(target)) links.set(target, label.slice(0, 120));
    if (links.size >= 100) break;
  }
  const text = document.querySelector("main")?.innerText || "";
  return {
    href, title: document.title, pcbReady: !!editor,
    text: text.slice(0, 8000), truncated: text.length > 8000,
    links: Array.from(links, ([href, label]) => ({ href, label })),
  };
}

type Field = {
  type: string; description?: string;
  minLength?: number; maxLength?: number; pattern?: string; enum?: string[];
  minimum?: number; maximum?: number; minItems?: number; maxItems?: number; items?: { type: string };
};
const id = { type: "string", pattern: "^[a-zA-Z0-9_-]{1,100}$" };
const q = { type: "string", minLength: 1, maxLength: 200 };
const page = { type: "integer", minimum: 1, maximum: 100000 };
const revision = { type: "integer", minimum: 0, description: "从 pcb_state 读取的当前版本号" };
const command = {
  text: { type: "string", minLength: 1, maxLength: 1600, description: "中文绘图指令，例如“放置电阻在 10,10”" },
  actions: { type: "array", minItems: 1, maxItems: 40, items: { type: "object" }, description: "按 pcb_state 的 guide 指定每一步的 op 和参数" },
};

function tool(name: string, description: string, properties: Record<string, Field> = {}, required: string[] = [], readOnly = true) {
  return {
    name, description,
    inputSchema: {
      type: "object", properties, required, additionalProperties: false,
      ...(properties.actions ? { oneOf: [{ required: ["text"] }, { required: ["actions"] }] } : {}),
    },
    annotations: { readOnlyHint: readOnly, untrustedContentHint: true },
  };
}

const tools = [
  tool("site_context", "查看展示端当前页面的标题、正文摘要、可访问链接与 PCB 编辑器就绪状态。"),
  tool("site_open", "打开展示端相对路径，例如 /tutorials?book=书的slug&hardware=硬件ID 或 /process?stage=流程ID。",
    { href: { type: "string", maxLength: 2048 } }, ["href"], false),
  tool("site_search", "按关键词搜索已发布的文章和公开资源。", { q, page }, ["q"]),
  tool("site_books", "读取公开书架 courses、章节目录与文章索引。图鉴的 template 为 hardware。"),
  tool("site_hardware", "用 site_books 中的图鉴 id 读取已发布硬件、部件和参数。", { bookId: id }, ["bookId"]),
  tool("site_document", "按文章 slug 读取已发布的教程、笔记或问题正文。",
    { slug: { type: "string", pattern: "^[a-z0-9-]{1,180}$" } }, ["slug"]),
  tool("site_flows", "读取公开实践流程、各步骤与参考资料。"),
  tool("site_resources", "列出公开资源。支持关键词、类型和分页。", {
    q, type: { type: "string", enum: ["video", "paper", "project"] }, page,
  }),
  tool("pcb_open", "打开在线设计，可指定 site_hardware 返回的硬件 id。等待 site_context 的 pcbReady 为 true。",
    { hardware: id }, [], false),
  tool("pcb_state", "在设计页读取当前电路板、revision 与可用的绘图操作。"),
  tool("pcb_plan", "在当前板上预览修改。传入 text 或 actions 二选一。", command),
  tool("pcb_ai_plan", "经用户同意后，将当前画板、手册表格和硬件模板送给指定云端模型生成预览，可能计费。核对结果后用返回的 actions 和 revision 调用 pcb_apply，空操作表示答疑。",
    { text:command.text, provider:{type:"string",enum:["deepseek","openai"]}, revision }, ["text","provider","revision"], false),
  tool("pcb_apply", "应用已核对的修改。传入 text 或 actions 二选一，以及预览时的 revision。",
    { ...command, revision }, ["revision"], false),
  tool("pcb_undo", "撤销当前电路板上一步修改。", { revision }, ["revision"], false),
  tool("pcb_redo", "重做当前电路板上一步修改。", { revision }, ["revision"], false),
];

function validField(rule: Field, value: unknown) {
  switch (rule.type) {
    case "string": return typeof value === "string" && !!value.trim() && (!rule.maxLength || value.length <= rule.maxLength)
      && (!rule.pattern || new RegExp(rule.pattern).test(value)) && (!rule.enum || rule.enum.includes(value));
    case "integer": return typeof value === "number" && Number.isSafeInteger(value)
      && value >= (rule.minimum ?? 0) && (!rule.maximum || value <= rule.maximum);
    case "array": return Array.isArray(value) && value.length >= (rule.minItems ?? 0) && (!rule.maxItems || value.length <= rule.maxItems)
      && value.every(v => v && typeof v === "object" && !Array.isArray(v));
    default: return false;
  }
}

function validate(name: string, input: Input) {
  const schema = tools.find(t => t.name === name)?.inputSchema;
  if (!schema) throw new Error("没有这项工具。请调用 list() 查询。");
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    schema.required.some(key => !Object.hasOwn(input, key)) ||
    (schema.oneOf && Object.hasOwn(input, "text") === Object.hasOwn(input, "actions"))) {
    throw new Error("请按工具声明传参。绘图指令须在 text 与 actions 中二选一。");
  }
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error("工具不支持参数 " + key);
    if (!validField(schema.properties[key], value)) throw new Error("请检查参数 " + key);
  }
}

async function readPublic(path: string, input: Input, signal: AbortSignal) {
  const query = new URLSearchParams();
  for (const key of ["q", "page", "type"]) {
    if (Object.hasOwn(input, key)) query.set(key, String(input[key]).trim());
  }
  const response = await fetch("/api/v1/public/" + path + (query.size ? "?" + query : ""), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    credentials: "omit", mode: "same-origin", redirect: "error", cache: "no-store",
  });
  if (!response.ok) throw new Error(`无法读取公开资料（${response.status}）。`);
  return response.json();
}

type Agent = {
  list(): typeof tools;
  call(name: string, input?: Input): Promise<unknown>;
};
declare global {
  interface Window { droneAgent?: Agent }
}

type ModelContext = {
  registerTool(
    definition: typeof tools[number] & {
      execute(input: Input, options?: { signal?: AbortSignal }): Promise<unknown>;
    },
    options: { signal: AbortSignal },
  ): Promise<void> | void;
};

export function installSiteAgent(navigate: (href: string) => void) {
  const lifecycle = new AbortController();
  async function call(name: string, args: Input = {}, cancellation?: AbortSignal) {
    const signal = cancellation ? AbortSignal.any([lifecycle.signal, cancellation]) : lifecycle.signal;
    signal.throwIfAborted();
    const input = structuredClone(args);
    validate(name, input);
    switch (name) {
      case "site_context": return context();
      case "site_search": return readPublic("search", input, signal);
      case "site_books": return readPublic("navigation", input, signal);
      case "site_hardware": return readPublic(`books/${input.bookId}/hardware`, input, signal);
      case "site_document": return readPublic(`documents/${input.slug}`, input, signal);
      case "site_flows": return readPublic("flows", input, signal);
      case "site_resources": return readPublic("resources", input, signal);
      case "pcb_open":
      case "site_open": {
        const href = name === "pcb_open"
          ? "/?view=design" + (input.hardware ? "&hardware=" + input.hardware : "")
          : readerHref(String(input.href));
        if (!href) throw new Error("只允许导航到展示端公开页面，请从 site_context 选择站内链接。");
        await editor?.beforeLeave?.();
        signal.throwIfAborted();
        navigate(href);
        return { requested: href };
      }
      default:
        if (!editor) throw new Error("请先用 pcb_open 打开在线设计，等待编辑器就绪。");
        // A caller must never get a live reference to the editor's undo history.
        return structuredClone(await editor.handle(name, input, signal));
    }
  }

  const agent = Object.freeze({ list: () => structuredClone(tools), call });
  window.droneAgent = agent;
  const native = (document as Document & { modelContext?: ModelContext }).modelContext;
  if (native?.registerTool) {
    for (const spec of tools) {
      const register = async () => native.registerTool({
        ...structuredClone(spec),
        async execute(input, options) {
          try { return await call(spec.name, input, options?.signal); }
          catch (error) { return { error: error instanceof Error ? error.message : "工具执行失败。" }; }
        },
      }, { signal: lifecycle.signal });
      register().catch(error => {
        if (!lifecycle.signal.aborted) console.warn("WebMCP 未注册", spec.name, error);
      });
    }
  }
  return () => {
    lifecycle.abort();
    if (window.droneAgent === agent) delete window.droneAgent;
  };
}
