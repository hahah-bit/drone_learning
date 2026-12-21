import assert from "node:assert/strict";
import test from "node:test";
import { installSiteAgent, registerPcbAgent } from "../apps/web/src/lib/siteAgent.ts";

function setup(t, modelContext) {
  const opened = [];
  globalThis.window = { location: new URL("https://reader.example/process?stage=abc") };
  globalThis.document = {
    title: "实践流程",
    querySelector: () => ({ innerText: "焊接".repeat(5000) }),
    querySelectorAll: () => ["#step-1", "/tutorials", "/admin/", "/tutorials", "https://elsewhere.test/"]
      .map(href => ({ innerText: href, getAttribute: key => key === "href" ? href : null })),
    modelContext,
  };
  const dispose = installSiteAgent(href => opened.push(href));
  t.after(() => {
    dispose();
    delete globalThis.document;
    delete globalThis.window;
  });
  return { ...window.droneAgent, opened, dispose };
}

test("页面摘要仅返回允许导航的链接，导航保留硬件与流程上下文", async t => {
  const { call, opened } = setup(t);
  const state = await call("site_context");
  assert.equal(state.pcbReady, false);
  assert.equal(state.truncated, true);
  assert.equal(state.text.length, 8000);
  assert.deepEqual(state.links.map(l => l.href), ["/process?stage=abc#step-1", "/tutorials"]);
  await call("site_open", { href: state.links[0].href });
  await call("site_open", { href: "/tutorials?book=hardware-atlas&hardware=hw-1" });
  await call("pcb_open", { hardware: "hw-1" });
  assert.deepEqual(opened, [
    "/process?stage=abc#step-1", "/tutorials?book=hardware-atlas&hardware=hw-1", "/?view=design&hardware=hw-1",
  ]);
  for (const href of [
    "/admin/", "/api/v1/admin/users", "//outside.test", "javascript:alert(1)", "/process/../admin",
    "/tutorials/%2e%2e/admin", "/\\outside.test", "/?view=design&view=list", "/issues?returnTo=//other",
  ]) await assert.rejects(call("site_open", { href }));
  await assert.rejects(call("pcb_open", { hardware: "x&view=other" }));
  assert.equal(opened.length, 3);
});

test("工具只读取已知的公开数据接口，查询项会被编码", async t => {
  const { call } = setup(t);
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.mode, "same-origin");
    return Response.json({ url });
  });
  for (const [name, input, path] of [
    ["site_search", { q: "A&B", page: 2 }, "search?q=A%26B&page=2"],
    ["site_books", {}, "navigation"],
    ["site_hardware", { bookId: "abc-1" }, "books/abc-1/hardware"],
    ["site_flows", {}, "flows"],
    ["site_document", { slug: "intro-pcb" }, "documents/intro-pcb"],
    ["site_resources", { type: "paper" }, "resources?type=paper"],
  ]) {
    assert.deepEqual(await call(name, input), { url: "/api/v1/public/" + path });
  }
  for (const [name, input] of [
    ["site_search", { q: "" }], ["site_search", { q: "pcb", page: -1 }],
    ["site_document", { slug: "../admin" }], ["site_hardware", { bookId: "x/../../admin" }],
    ["site_resources", { type: "draft" }], ["site_books", { url: "/api/v1/admin" }],
    ["constructor", {}], ["site_flows", ["a"]], ["site_hardware", null],
  ]) await assert.rejects(call(name, input));
  assert.equal(fetch.mock.callCount(), 6);
  fetch.mock.mockImplementation(async () => Response.json({}, { status: 404 }));
  await assert.rejects(call("site_document", { slug: "private" }), /404/);
});

test("设计工具校验参数、传递版本，并隔离编辑器引用和失效注册", async t => {
  const { list, call, dispose } = setup(t);
  await assert.rejects(call("pcb_state"), /pcb_open/);
  const stale = registerPcbAgent(() => assert.fail("不应使用旧编辑器"));
  const state = { revision: 3, parts: ["R1"] };
  const calls = [];
  const cleanup = registerPcbAgent((name, input) => {
    calls.push([name, input]);
    return state;
  });
  t.after(cleanup);
  stale();
  assert.equal((await call("site_context")).pcbReady, true);
  const snapshot = await call("pcb_state");
  snapshot.parts.length = 0;
  assert.deepEqual(state.parts, ["R1"]);
  const command = { actions: [{ op: "move", ref: "R1", x: 10, y: 10 }] };
  await call("pcb_plan", { text: "移动 R1 到 10,10" });
  await call("pcb_apply", { ...command, revision: snapshot.revision });
  command.actions[0].ref = "R2";
  assert.equal(calls[2][1].actions[0].ref, "R1");
  assert.equal(calls[2][1].revision, 3);
  await call("pcb_undo", { revision: 4 });
  await call("pcb_redo", { revision: 5 });
  const ai = {text:"请调整选中元件",provider:"deepseek",revision:3};
  await call("pcb_ai_plan",ai);
  assert.deepEqual(calls[5],["pcb_ai_plan",ai]);
  list().find(t => t.name === "pcb_apply").inputSchema.required.length = 0;
  for (const [name, input] of [
    ["pcb_apply", command], ["pcb_plan", { ...command, text: "重复指定" }],
    ["pcb_plan", { actions: Array(41).fill({}) }], ["pcb_plan", { text: "A".repeat(1601) }],
    ["pcb_plan", { actions: [] }], ["pcb_plan", { actions: [1] }], ["pcb_plan", {}],
    ["pcb_undo", { revision: "4" }], ["pcb_redo", { revision: -1 }], ["pcb_script", {}],
    ["pcb_ai_plan",{...ai,provider:"local"}],["pcb_ai_plan",{...ai,revision:undefined}],
    ["pcb_ai_plan",{...ai,apiKey:"no"}],["pcb_ai_plan",{...ai,...command}],
  ]) await assert.rejects(call(name, input));
  assert.equal(calls.length, 6);
  cleanup();
  await assert.rejects(call("pcb_state"), /pcb_open/);
  dispose();
  assert.equal(window.droneAgent, undefined);
  await assert.rejects(call("pcb_open"), { name: "AbortError" });
});

test("WebMCP 和站内接口共享执行逻辑，取消执行或卸载时中止请求", async t => {
  const native = new Map();
  const { list, opened, dispose } = setup(t, {
    async registerTool(tool, { signal }) {
      native.set(tool.name, tool);
      signal.addEventListener("abort", () => native.delete(tool.name));
    },
  });
  assert.equal(native.size, list().length);
  assert.equal(native.get("pcb_apply").annotations.readOnlyHint, false);
  assert.equal(native.get("pcb_plan").annotations.readOnlyHint, true);
  assert.equal(native.get("pcb_ai_plan").annotations.readOnlyHint, false);
  assert.match((await native.get("pcb_state").execute({})).error, /pcb_open/);
  await native.get("pcb_open").execute({});
  assert.deepEqual(opened, ["/?view=design"]);
  t.mock.method(globalThis, "fetch", (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  const controller = new AbortController();
  const read = native.get("site_books").execute({}, { signal: controller.signal });
  controller.abort(new Error("取消"));
  assert.equal((await read).error, "取消");
  const second = native.get("site_books").execute({});
  dispose();
  assert.ok((await second).error);
  assert.equal(native.size, 0);
});
