import assert from "node:assert/strict";
import test from "node:test";
import { practice } from "../apps/web/src/lib/pcb.ts";
import { draw, drawingContext } from "../apps/web/src/lib/pcbCloud.ts";

const project = { ...practice(),pdf:{name:"local.pdf",data:"private"} };
const ctx = {project,revision:25,selected:{part:"R1"},hardware:"demo",
  templates:[{id:"demo",name:"示例板",specs:[{label:"名称",value:"板子"}],parts:[{name:"电源",icon:"power",x:5,y:6}]}]};
const request = {provider:"deepseek",question:"把那颗往下面挪一点",history:[],signal:new AbortController().signal};
const answer = {provider:"deepseek",model:"demo",revision:25,summary:"移动 R1",actions:[{op:"move",ref:"R1",x:25,y:15}]};

function mock(t,results) {
  const calls = [];
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    if (url==="/api/v1/auth/session") return Response.json({session:{csrf_token:"session-secret"}});
    assert.equal(url,"/api/v1/admin/pcb/plan");
    assert.equal(init.headers["X-CSRF-Token"],"session-secret");
    assert.doesNotMatch(init.body,/local\.pdf|private|session-secret/);
    calls.push(JSON.parse(init.body));
    const result = results.shift();
    assert.ok(result,"意外重试");
    return result instanceof Response ? result : Response.json(result);
  });
  return calls;
}

test("仅打包当前板、模板示例和最近四轮对话，排除 PDF",()=>{
  const history = Array.from({length:6},(_,i)=>({question:String(i),summary:"",changes:[]}));
  const data = drawingContext(ctx,{...request,history});
  assert.deepEqual(data.history,history.slice(2));
  assert.equal(data.selected.part,"R1");
  assert.deepEqual(data.connections[0],{track:"T1",start:["J1.1"],end:["R1.1"]});
  assert.deepEqual(data.connections[1].end,["D1.1"]);
  assert.ok(!("pdf" in data.project));
  assert.equal(data.templates[1].layout.parts[0].value,"电源");
  assert.notEqual(data.templates[1].layout,data.project.board);
});

test("仅当操作未通过画板验证时，向原模型反馈一次，预览不会改原件",async t=>{
  const invalid = {...answer,actions:[{op:"move",ref:"R1",x:90,y:15}]};
  const calls = mock(t,[invalid,answer,invalid,invalid]);
  const result = await draw(ctx,request);
  assert.equal(result.draft.doc.board.parts.find(p=>p.ref==="R1").y,15);
  assert.deepEqual(project.board,practice().board);
  assert.equal(calls[0].feedback,undefined);
  assert.match(calls[1].feedback,/R1/);
  await assert.rejects(draw(ctx,request),/修正后/);
  assert.equal(calls.length,4);
});

test("只展示澄清，拒绝过期响应，模型不可用时不降级或重试",async t=>{
  const calls = mock(t,[{...answer,actions:[]},{...answer,revision:1},
    Response.json({code:"PCB_MODEL_FAILED",message:"服务商账户余额不足"},{status:502})]);
  assert.equal((await draw(ctx,request)).draft,undefined);
  await assert.rejects(draw(ctx,request),/不匹配/);
  await assert.rejects(draw(ctx,request),/余额不足/);
  assert.equal(calls.length,3);
});

test("未登录时不提交工程，取消后不使用返回的方案",async t=>{
  const controller = new AbortController();
  const send = t.mock.method(globalThis,"fetch",async ()=>Response.json({session:null}));
  await assert.rejects(draw(ctx,request),/登录/);
  assert.equal(send.mock.callCount(),1);
  send.mock.mockImplementation(async url=>{
    if (url.endsWith("session")) return Response.json({session:{csrf_token:"session-secret"}});
    controller.abort();
    return Response.json(answer);
  });
  await assert.rejects(draw(ctx,{...request,signal:controller.signal}),{name:"AbortError"});
});
