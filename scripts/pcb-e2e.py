"""Headless smoke test against a running web app and its public API. Uses an isolated browser context."""
import argparse
import copy
import json
import math
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright, Error

base = os.environ.get("PCB_WEB_URL", "http://localhost:3000").rstrip("/")
url = base + "/?view=design"
pdf = Path(__file__).resolve().parents[1] / "media" / "C51118.pdf"
ready = 'window.droneAgent && document.querySelector(".pcb-studio[aria-busy=false]")'


def check_openai(page):
    """Opt-in live run. No request mocks, manual routing or selection hints."""
    page.set_default_timeout(90000)
    page.goto(url)
    page.wait_for_function(ready)
    models = page.get_by_label("绘图模型", exact=True)
    expect(models.locator("option[value=openai]")).to_be_enabled(timeout=10000)
    models.select_option("openai")

    def project():
        return page.evaluate("async () => (await droneAgent.call('pcb_state')).project")

    def submit(question):
        before = project()
        page.locator("#pcb-command").fill(question)
        with page.expect_response("**/api/v1/admin/pcb/plan") as pending:
            page.get_by_role("button", name="预览", exact=True).click()
        response = pending.value
        sent, result = response.request.post_data_json, response.json()
        assert response.ok, (response.status, result.get("code"))
        assert sent["provider"] == result["provider"] == "openai"
        assert sent["question"] == question and sent["project"]["board"] == before["board"]
        assert not sent["selected"].get("part") and not sent["selected"].get("track")
        assert result["actions"], result["summary"]
        apply = page.get_by_role("button", name="应用修改", exact=True)
        expect(apply).to_be_visible(timeout=90000)
        assert project() == before
        apply.click()
        expect(page.locator(".pcb-status")).to_contain_text("已存本机")
        print(result["model"], question, result["actions"])
        return project(), sent["history"]

    initial = project()["board"]
    assert {p["ref"] for p in initial["parts"]} == {"J1", "R1", "D1"}
    first = "在j1和r1之间放一个电阻"
    inserted, history = submit(first)
    board = inserted["board"]
    assert not history and len(board["parts"]) == 4 and len(board["tracks"]) == 4
    assert all(p in board["parts"] for p in initial["parts"])
    assert all(t in board["tracks"] for t in initial["tracks"][1:])
    added = next(p for p in board["parts"] if p not in initial["parts"])
    assert added["ref"].startswith("R") and len(added["pads"]) == 2
    angle = math.radians(added["rotation"])
    pads = {(round(added["x"] + p["x"]*math.cos(angle) - p["y"]*math.sin(angle), 5),
             round(added["y"] + p["x"]*math.sin(angle) + p["y"]*math.cos(angle), 5)) for p in added["pads"]}
    original = initial["tracks"][0]["points"]
    ends = {(p["x"], p["y"]) for p in (original[0], original[-1])}
    split = [t for t in board["tracks"] if t not in initial["tracks"][1:]]
    assert split[0]["net"] != split[1]["net"]
    for line in split:
        points = line["points"]
        pair = {(p["x"], p["y"]) for p in (points[0], points[-1])}
        assert len(pair & ends) == len(pair & pads) == 1
        ends -= pair
        pads -= pair
    assert not ends and not pads

    revised, history = submit("把刚才那颗改成330欧")
    assert history[-1]["question"] == first and added["ref"] in str(history[-1]["changes"])
    expected = copy.deepcopy(inserted)
    resistor = next(p for p in expected["board"]["parts"] if p["ref"] == added["ref"])
    value = next(p["value"] for p in revised["board"]["parts"] if p["ref"] == added["ref"])
    assert value != resistor["value"] and value.replace(" ", "") in {"330Ω", "330欧", "330欧姆", "330R"}
    resistor["value"] = value
    assert revised == expected, "The follow-up must change only the new resistor's value"
    print("OpenAI series insertion, pad connections and contextual edit OK")


def check(browser):
    context = browser.new_context(viewport={"width": 1366, "height": 900}, service_workers="block")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.set_default_timeout(15000)

    # Intercept the authenticated API on every tab, including retries. Never spend real model credits.
    providers = [{"id": key, "model": "demo-" + key, "configured": True} for key in ("deepseek", "openai")]
    question = "让电源入口到限流元件的路上多经过一颗电阻，保留指示灯和回流路径。"
    follow_up = "刚才多出来的那颗，阻值帮我换成 330 Ω，其他都别动。"
    clarify = "你想调整哪条走线？"
    requests = []

    def mock_plan(route):
        payload = route.request.post_data_json
        requests.append((route.request.headers.get("x-csrf-token"), payload))
        summary, actions = clarify, []
        if payload["question"] == question:
            summary = "在 J1 和 R1 之间串入 R2。"
            actions = [{"op": "place", "kind": "resistor", "ref": "R2", "between": ["J1", "R1"], "wiring": "series"}]
        elif payload["question"] == follow_up:
            summary = "只修改 R2 的阻值。"
            actions = [{"op": "value", "ref": "R2", "value": "330 Ω"}]
        route.fulfill(json={"provider": payload["provider"], "model": "demo-" + payload["provider"],
                            "revision": payload["revision"], "summary": summary, "actions": actions})

    context.route("**/api/v1/admin/**", lambda route: route.abort())
    context.route("**/api/v1/public/pcb/providers", lambda route: route.fulfill(json={"providers": providers}))
    context.route("**/api/v1/auth/session", lambda route: route.fulfill(
        json={"mode": "gateway", "session": {"csrf_token": "pcb-test"}}))
    context.route("**/api/v1/admin/pcb/plan", mock_plan)

    def call(name, **args):
        return page.evaluate("([n,v])=>window.droneAgent.call(n,v)", [name, args])

    def state():
        return call("pcb_state")

    def board():
        return state()["project"]["board"]

    def click(label):
        page.get_by_role("button", name=label, exact=True).click()

    def point(x, y):
        return page.locator(".pcb-drawing > svg").evaluate(
            """(svg,[x,y])=>{const p=new DOMPoint(x,y).matrixTransform(svg.getScreenCTM());return [p.x,p.y]}""",
            [x, y])

    page.goto(base)
    page.wait_for_function("!!window.droneAgent")
    assert any(link["href"] == "/?view=design" for link in call("site_context")["links"])
    assert "documents" in call("site_search", q="飞控")
    assert "items" in call("site_flows")
    assert "items" in call("site_resources")
    atlas = next((i for i in call("site_books")["courses"] if i["template"] == "hardware"), None)
    items = call("site_hardware", bookId=atlas["id"])["items"] if atlas else []
    target = next((i for i in items if i["visual"] != "quadcopter"), None)
    call("pcb_open", **({"hardware": target["id"]} if target else {}))
    page.wait_for_function(ready)

    original = board()
    model = page.get_by_label("绘图模型", exact=True)
    expect(model).to_have_value("deepseek")
    page.locator('[data-part="R1"]').click()
    page.locator("#pcb-command").fill(question)
    click("预览")
    expect(page.locator('[data-part="R2"]')).to_be_visible()
    assert board() == original
    token, first = requests[0]
    assert token == "pcb-test" and first["provider"] == "deepseek" and first["question"] == question
    assert first["project"]["board"] == original and first["selected"]["part"] == "R1"
    assert first["connections"][0] == {"track": "T1", "start": ["J1.1"], "end": ["R1.1"]}
    if target:
        assert first["hardware"] == target["id"]
        template = next(item for item in first["templates"] if item["id"] == target["id"])
        assert template["name"] == target["name"] and template["parts"]
        assert template["layout"]["parts"] and template["layout"]["width"] == 64
    click("应用修改")
    applied = board()
    assert applied["parts"][-1]["ref"] == "R2" and len(applied["tracks"]) == 4
    page.locator("#pcb-command").fill(follow_up)
    click("预览")
    expect(page.get_by_role("button", name="应用修改", exact=True)).to_be_visible()
    _, second = requests[1]
    assert second["provider"] == "deepseek" and second["project"]["board"] == applied
    assert second["question"] == follow_up and second["history"][-1]["question"] == question
    click("取消")
    assert board() == applied
    click("撤销")
    assert board() == original

    # Hold actual browser requests until the editor has invalidated their context.
    held = []
    def hold(route):
        held.append(route)

    endpoint = "**/api/v1/admin/pcb/plan"
    page.route(endpoint, hold)
    for cancel in ("change selection", "stop"):
        page.locator("#pcb-command").fill(question)
        with page.expect_request(endpoint):
            click("预览")
        expect(page.get_by_role("button", name="停止等待", exact=True)).to_be_visible()
        if cancel == "change selection":
            page.locator('[data-part="D1"]').click()
        else:
            click("停止等待")
        expect(page.get_by_role("button", name="停止等待", exact=True)).to_have_count(0)
        route = held.pop()
        body = route.request.post_data_json
        assert not body["history"], "Undo should reset model history"
        route.fulfill(json={"provider": "deepseek", "model": "demo-deepseek", "revision": body["revision"],
                            "summary": "过期响应", "actions": [{"op": "remove", "ref": "J1"}]})
    page.unroute(endpoint, hold)
    assert board() == original
    expect(page.get_by_role("button", name="应用修改", exact=True)).to_have_count(0)
    expect(page.locator("[data-part='J1']")).to_be_visible()
    print("cancel and selection change invalidate pending model previews OK")
    model.select_option("local")
    print("mock DeepSeek context, CSRF, preview, follow-up, cancel and undo OK")

    # Reproduce a moved LED board and lowercase reference designators via the UI.
    page.mouse.move(*point(24, 9))
    page.mouse.down()
    page.mouse.move(*point(26, 8), steps=6)
    page.mouse.up()
    expect(page.locator(".pcb-status")).to_contain_text("已存本机")
    before = state()
    moved = before["project"]["board"]
    r1 = next(p for p in moved["parts"] if p["ref"] == "R1")
    assert (r1["x"], r1["y"]) == (26, 8)
    page.locator("#pcb-command").fill("在j1和r1之间放一个电阻")
    click("预览")
    expect(page.get_by_role("button", name="应用修改", exact=True)).to_be_visible()
    expect(page.locator('[data-part="R2"]')).to_be_visible()
    expect(page.locator('[data-track]')).to_have_count(4)
    click("仅放置")
    expect(page.locator('[data-track]')).to_have_count(3)
    click("改为串联")
    expect(page.locator('[data-track]')).to_have_count(4)
    assert state() == before
    click("应用修改")
    inserted = board()
    parts = {p["ref"]: p for p in inserted["parts"]}
    assert len(inserted["parts"]) == 4 and set(parts) == {"J1", "R1", "D1", "R2"}
    assert parts["J1"]["x"] < parts["R2"]["x"] < r1["x"]
    assert r1["y"] <= parts["R2"]["y"] <= parts["J1"]["y"]

    def pin(ref, num):
        part = parts[ref]
        pad = next(p for p in part["pads"] if p["num"] == num)
        angle = math.radians(part["rotation"])
        x = part["x"] + pad["x"] * math.cos(angle) - pad["y"] * math.sin(angle)
        y = part["y"] + pad["x"] * math.sin(angle) + pad["y"] * math.cos(angle)
        return round(x, 5), round(y, 5)

    unchanged = [line for line in moved["tracks"] if line["id"] != "T1"]
    assert all(line in inserted["tracks"] for line in unchanged)
    split = [line["points"] for line in inserted["tracks"] if line not in unchanged]
    assert len(split) == 2
    assert {frozenset((round(p["x"], 5), round(p["y"], 5)) for p in (line[0], line[-1])) for line in split} == {
        frozenset((pin("J1", "1"), pin("R2", "1"))), frozenset((pin("R2", "2"), pin("R1", "1")))}
    click("撤销")
    assert board() == moved
    loose = call("pcb_plan", text="在J1和R1之间只放一个电阻，不连线")["project"]["board"]
    assert len(loose["parts"]) == 4 and loose["tracks"] == moved["tracks"]
    click("撤销")
    assert board() == original
    print("relative placement, series insertion, unchanged preview and undo OK")

    if target:
        assert state()["hardware"] == target["id"]
        click("生成布局")
        assert state()["project"]["name"] == target["name"]
        click("撤销")

    if page.evaluate("!!document.modelContext?.getTools"):
        native = page.evaluate("""async()=> {
          const tools = await document.modelContext.getTools();
          const result = await document.modelContext.executeTool(tools.find(t=>t.name==='pcb_plan'), {text:'旋转 R1'});
          return [tools.map(t=>t.name),typeof result==='string' ? JSON.parse(result) : result];
        }""")
        assert "site_books" in native[0] and native[1]["project"]["board"]["parts"][1]["rotation"] == 90
        print("WebMCP tools", len(native[0]))
    page.locator('[data-part="R1"]').click()
    old = call("pcb_plan", text="删除当前选中元件")
    page.locator('[data-part="D1"]').click()
    try:
        call("pcb_apply", text="删除当前选中元件", revision=old["revision"])
        raise AssertionError("selection changed without invalidating preview")
    except Error as error:
        assert "pcb_state" in str(error)
    cmd = "放置电阻 R2 在 20,19；底层连接 R2.2 和 D1.K"
    plan = call("pcb_plan", text=cmd)
    assert len(board()["parts"]) == 3 and len(plan["project"]["board"]["parts"]) == 4
    changed = call("pcb_apply", text=cmd, revision=plan["revision"])
    assert changed["project"] == plan["project"] and changed["storage"] == "clean"
    try:
        call("pcb_apply", text="删除 R1", revision=plan["revision"])
        raise AssertionError("stale edit accepted")
    except Error as error:
        assert "pcb_state" in str(error)
    undone = call("pcb_undo", revision=changed["revision"])
    assert call("pcb_redo", revision=undone["revision"])["project"] == changed["project"]
    print("public API, navigation, preview, apply, stale revision, undo and redo OK")

    click("新建")
    for label, x, y in [("电阻", 12, 12), ("指示灯", 34, 18)]:
        click(label)
        page.mouse.click(*point(x, y))
    click("布线")
    page.locator('[data-part="R1"] [data-pin="2"]').click()
    page.mouse.click(*point(25, 12))
    page.locator('[data-part="D1"] [data-pin="1"]').click()
    assert board()["tracks"][0]["points"] == [{"x": 15, "y": 12}, {"x": 25, "y": 12}, {"x": 31, "y": 18}]
    click("选择")
    page.mouse.move(*point(12, 12))
    page.mouse.down()
    page.mouse.move(*point(16, 17), steps=6)
    page.mouse.up()
    assert board()["tracks"][0]["points"][0] == {"x": 19, "y": 17}
    page.keyboard.press("r")
    assert board()["tracks"][0]["points"][0] == {"x": 16, "y": 20}
    page.get_by_label("值 / 型号", exact=True).fill("470 Ω")
    page.keyboard.press("Enter")
    assert board()["parts"][0]["value"] == "470 Ω"
    page.locator("#pcb-command").fill("放一个电容在 20,22")
    click("预览")
    assert len(board()["parts"]) == 2
    click("应用修改")
    assert len(board()["parts"]) == 3
    expect(page.locator(".pcb-status")).to_contain_text("已存本机")
    page.reload()
    page.wait_for_function(ready)
    assert board()["parts"][-1]["ref"] == "C1"
    print("placement, routing, drag, rotation, editing, Chinese assistant and reload OK")

    click("数据手册")
    click("从焊盘补齐")
    assert len(state()["project"]["sheet"]["pins"]) == 6
    for sample in state()["samples"]:
        page.get_by_label("器件手册模板", exact=True).select_option(sample["part"])
        click("套用模板")
        assert state()["project"]["sheet"]["pins"] == sample["pins"]
    click("参数添加一行")
    value = page.locator('table[aria-label="参数"] tbody tr').last.locator("textarea").first
    value.fill("演示参数")
    value.press("Enter")
    assert state()["project"]["sheet"]["params"][-1][0] == "演示参数"
    with page.expect_download() as sheet_download:
        click("手册 JSON")
    assert json.loads(sheet_download.value.path().read_text("utf-8")) == state()["project"]["sheet"]
    click("预览")
    expect(page.get_by_text("演示参数", exact=True)).to_be_visible()
    output = page.pdf(format="A4", print_background=True)
    assert output.startswith(b"%PDF") and len(output) > 10000
    print("pin list, three sample sheets, edit, JSON, PDF layout OK")
    data = {"head": {"docType": "3"}, "shape": [
        "TRACK~1~10~~4000 3100 4100 3100 4100 3150 4000 3150 4000 3100~gge1~0",
        "TRACK~1~1~3V3~4010 3110 4030 3110 4050 3130~gge2~0"]}
    payload = {"name": "test.json", "mimeType": "application/json", "buffer": json.dumps(data).encode()}
    attachment = {"name": "spec.pdf", "mimeType": "application/pdf", "buffer": pdf.read_bytes() if pdf.exists() else output}
    upload = page.locator('input[type=file][multiple]')
    upload.set_input_files([attachment, payload])
    expect(page.locator(".pcb-status")).to_contain_text("已附上 PDF")
    assert board()["tracks"][0]["net"] == "3V3"
    doc = state()["project"]
    assert doc["pdfAttached"] and "pdf" not in doc
    click("编辑")
    click("对照查看")
    expect(page.locator("object[type='application/pdf']")).to_have_count(1)
    with page.expect_download() as download:
        click("导出工程")
    path = download.value.path()
    assert json.loads(path.read_text("utf-8"))["pdf"]["name"] == "spec.pdf"
    click("新建")
    upload.set_input_files({"name": "project.json", "mimeType": "application/json", "buffer": path.read_bytes()})
    expect(page.locator(".pcb-status")).to_contain_text("已载入练习工程")
    assert state()["project"] == doc
    print("joint EasyEDA and PDF import, private attachment and project round trip OK")
    assert len(requests) == 2, "local mode should not invoke a cloud model"
    model.select_option("openai")
    page.locator("#pcb-command").fill("有根线看着不舒服，你能帮我挪挪吗？")
    click("预览")
    expect(page.get_by_text(clarify, exact=False).first).to_be_visible()
    expect(page.get_by_role("button", name="应用修改", exact=True)).to_have_count(0)
    token, third = requests[2]
    assert len(requests) == 3 and token == "pcb-test" and third["provider"] == "openai"
    assert third["project"]["board"] == doc["board"] and "pdf" not in third["project"]
    serialized = json.dumps(third)
    assert "spec.pdf" not in serialized and "JVBERi0" not in serialized
    assert state()["project"] == doc
    model.select_option("local")
    expect(page.locator(".pcb-dialog, .pcb-reply")).to_have_count(0)
    print("mock OpenAI clarification, private PDF exclusion and explicit local mode OK")
    for width in (320, 390, 768, 1024, 1366):
        page.set_viewport_size({"width": width, "height": 830})
        assert page.evaluate("""()=>['.pcb-tools','.pcb-head','.reader-links','.pcb-work','.pcb-command','.pcb-provider'].every(c=>{
            const el=document.querySelector(c);return el.scrollWidth<=el.clientWidth+1;
        })"""), width
    expect(page.locator(".pcb-status")).to_contain_text("已存本机")
    other = page.context.new_page()
    other.goto(url)
    other.wait_for_function(ready)
    other.evaluate("""async()=>{const a=window.droneAgent; const {revision}=await a.call('pcb_state');
        await a.call('pcb_apply',{revision,text:'命名为另一页'})}""")
    result = call("pcb_apply", text="命名为本页", revision=state()["revision"])
    assert result["storage"] == "unsaved"
    try:
        call("site_open", href="/")
        raise AssertionError("navigated with unsaved edits")
    except Error as error:
        assert "导出" in str(error)
    other.reload()
    other.wait_for_function(ready)
    assert other.evaluate("async()=>(await droneAgent.call('pcb_state')).project.name") == "另一页"
    assert len(requests) == 3
    assert not errors, errors
    print("responsive layout OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--live-openai", action="store_true", help="仅运行真实 OpenAI 两轮绘图测试，会产生 API 费用")
    args = parser.parse_args()
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(channel="chrome", headless=True, args=["--enable-experimental-web-platform-features"])
        try:
            if args.live_openai:
                check_openai(chrome.new_page(service_workers="block"))
            else:
                check(chrome)
        finally:
            chrome.close()
