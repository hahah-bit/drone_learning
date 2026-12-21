# drone_learning · 学习书架

读者可以按主题选书、逐章阅读教程、查找实践笔记和问题解答。同一本书可以出现在多个主题下。
管理端可导入并发布内容、维护五状态项目看板，资源栏目自动采集无人机相关视频、论文与
GitHub 项目元数据并外跳来源。规格见 `docs/SPEC.md`（脱敏版），决策与偏差见
`docs/DECISIONS.md`，验收报告见 `docs/ACCEPTANCE.md`。

## 架构
- `apps/web` Next.js 16 展示端（:3000）· `apps/admin` Vite+React 管理端（:5173，生产由 Nginx 托管于 `/admin/`）
- `backend` FastAPI + SQLAlchemy 2 + Alembic（:8000），采集 worker 与 API 共用代码
- `packages/ui` 共享设计变量/组件 · `packages/content-renderer` 安全 Markdown 渲染 · `packages/api-client` 契约类型
- 数据库：生产 PostgreSQL 17；本地/测试默认 SQLite。`contracts/openapi.json` 为接口契约快照。

## 本地启动
```bash
make setup          # 建 .venv、装前后端依赖、生成 .env
# 编辑 .env，设置随机的 SESSION_SECRET
make migrate        # Alembic 迁移
make seed-dev       # 幂等初始化共享管理身份、默认课程和章节、看板、采集配置与演示内容
make seed-demo      # 单独幂等写入演示教程内容（5 篇流程 + 1 篇实践过程 + 2 篇问题排查，不覆盖已有修改）
make dev-api        # 终端1：API :8000
make dev-web        # 终端2：展示端 :3000
make dev-admin      # 终端3：管理端 http://localhost:5173/admin/
make dev-worker     # 可选：采集调度 worker
make collect SOURCE=github   # 手动采集单源（github/hackertube/pmlr/openreview）
make test           # 后端 pytest
npm run build       # 双端生产构建
```
Windows 推荐 WSL2。端口为 web 3000、admin 5173 和 api 8000。管理端默认可从本机的
`http://127.0.0.1:5173/admin/` 直接进入。

## 发布问题、回答与笔记

- 在「内容 → 导入 MD / ZIP」选择「问题」或「详细过程 / 笔记」和所属章节，导入草稿后打开编辑页发布。
- 在已有问题的编辑页选择「追加解决回答」，填写或上传 UTF-8 Markdown。确认解决后可勾选「将问题标记为已解决」，再发布新版。回答显示在原问题页面。
- 读者可以从顶部的「问题」和「笔记」直接查看，也可以从某本书的目录筛选。笔记可独立发布，也可关联一篇最终流程。

## 展示与教学内容

管理端从 `/admin/chapters` 创建书籍，填写书名、简介和多个主题标签。进入书籍后可以新建章节、子章节和文章，也可以将章节连同下级内容移至另一本书。只有空书可以删除。
已有数据库先备份，再运行 `alembic upgrade head`。迁移 `0004_books` 将默认示例课程的五个顶级章节转成「从 0 到 1 无人机」主题下的五本书，保留文章链接及发布版本。自定义过顶层结构的课程保留为整本书。回退迁移不会合并书籍。

管理端「设置」可以修改站名、介绍、优先导览的教程、置顶问题，以及最近更新和近期问题的显示开关。
书架支持按主题筛选、封面和列表视图。下架文章或隐藏书籍、章节后，相应内容从目录和推荐中移除。
教程目录参考 [Claude Academy](https://academy.claude.com/tutorials) 的分组浏览，问题列表参考
[GitHub Issues](https://github.com/vercel/next.js/issues) 的状态筛选和搜索。问题和回答均由管理员发布。

首页使用 [GSAP React](https://github.com/greensock/react) 管理入场和视差。课程导览在可见时每 7.5 秒切换一节，鼠标悬停或键盘聚焦会暂停，也支持滑动、方向键和手动暂停。系统开启减少动态效果时默认暂停。
无人机主题使用 [Three.js](https://github.com/mrdoob/three.js) 绘制四旋翼，不支持 WebGL 2 时显示静态图。

## 《认识硬件》与自定义图鉴

在管理端「书架」新建书籍时，选择「硬件图鉴」。普通书籍继续使用章节模板。图鉴里可以复制一款硬件，也可以选择内置开发板或上传自己的 JPG、PNG、WebP 图片和静态 GLB 2.0 模型。每款可编辑 1 至 6 个部件，填写说明、参数、资料和关联的教程、笔记、问题。内置模型按编号对应部件，自定义素材可在预览中点选位置。上传的 GLB 使用正视图标注，优先将标记附着在点击命中的网格表面。

保存草稿只更新后台，发布后才更新读者看到的版本。硬件按发布时的排序值排列。整本隐藏或最后一款下架后，书架也会隐藏对应图鉴。书籍模板在创建时选定。

已有数据库在 `backend` 运行 `alembic upgrade head`，再运行 `python -m app.seed_hardware` 安装示例。完整初始化 `python -m app.seed` 已包含这一步。重复运行不会覆盖或恢复已经修改、下架或删除的示例。

打开 `/tutorials?book=hardware-atlas`，在模型外横向滑动切换硬件。拖动模型旋转，双指缩放，点编号或说明查看部件。全屏时按 Esc 可退出。四款示例模型支持拆开和合拢。四旋翼无人机提供慢速转桨演示，点选部件时会一同高亮同组的桨叶或电机。对已有的默认图鉴再次运行上述示例脚本，可单独补入四旋翼，保留原有编辑。自定义 GLB 需要包含多个可独立移动的网格才能拆开。模型使用 WebGL 2，外观与布线仅作教学示意。三款开发板的参数和布局参考 [乐鑫 ESP32-S3-DevKitC-1 v1.1](https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html)、[Raspberry Pi Pico](https://www.raspberrypi.com/documentation/microcontrollers/pico-series.html) 与 [Arduino UNO R3](https://docs.arduino.cc/hardware/uno-rev3/) 原厂文档。

## 在线设计与 PCB 练习

从展示端顶部进入[在线设计](http://localhost:3000/?view=design)，或在硬件图鉴中选择「用这款硬件练习画板」。图鉴入口会预选模板，点击「生成布局」后才替换当前工程。布局根据已发布的部件标记生成，手册带入公开规格。图鉴没有提供真实封装和引脚定义，示意焊盘需自行校对。

1. 初次打开可直接编辑 LED 练习板。「新建」清空画板与手册。在属性栏调整板框，点选元件再点板内放置。选择元件后可拖动、按 R 旋转、改位号、数值和焊盘名称。
2. 按 W 布线，点焊盘起线，点空白处转弯，再点焊盘或按 Enter 结束。Esc 取消，V 返回选择，T 和 B 在起线前选顶层和底层。点选走线可改网络、层、宽度和节点。移动元件会带动与焊盘中心重合的走线端点。删除元件会保留走线。Ctrl+Z 撤销，Ctrl+Y 重做。
3. 「导入」可同时选择一份[嘉立创 EDA 标准版单板源码](docs/PCB_IMPORT.md)和一份 PDF。也可以分别导入工程 JSON、手册 JSON 和参考 PDF。先导入板子，再添加附件。「数据手册」里可对照查看 PDF、从焊盘补充引脚、手填三张表，或套用[三份商城器件模板](docs/PCB_SOURCES.md)。PDF 用于对照阅读，表格不自动识别。预览后可打印另存 PDF 或导出手册 JSON。
4. 绘图助手默认使用后台已配置的 DeepSeek 或 OpenAI。可以选中元件后说「把它往右挪 2 毫米，再转 90 度」，也可以说「按左边选中的模板新建练习板，把双 USB 接口往右挪 2 毫米」。先检查预览，再点「应用修改」。模型可以追问或解释电路，空操作不会更改工程。外部 Agent 可通过[展示端工具接口](docs/SITE_AGENT.md)调用 `pcb_ai_plan` 生成方案。

在 LED 练习板上试试「在j1和r1之间放一个电阻」。两端只有一条可识别的无分支直连时，自动接线会串入 R2。单步预览可以在「仅放置」和「改为串联」之间切换，核对实际走线后再应用。接着试试「把刚才那颗改成两千二百欧，再往下挪两毫米」。一次应用只需撤销一次。

云端预览复用后台会话与密钥。在密码登录模式下，请先在同站点登录管理端。点击预览后会发送当前板子、选中对象、手册三表、模板和最多四轮近期对话给所选模型，PDF 附件留在本机。切换模型、模板、新建、导入、撤销、重做或刷新会清空对话。方案未通过画板校验时，助手最多再请求一次修正。服务异常会显示原因。选择「本地指令」可离线使用固定格式，例如「在 24,18 放一个电容」。

浏览器按站点保存一份本机草稿，自动保存状态显示在画板上方。替换工程前可先「导出工程」，得到包含手册和原始 PDF 的 JSON。清除站点数据会删除本机草稿，撤销历史在刷新后清空。独立手册 JSON 和 Agent 工具返回值不含 PDF 文件内容。PDF 限 12 MB，导入文件每份限 28 MB。练习板不执行制造规则或电气安全检查，不导出生产文件。

在项目根目录用 Node.js 24 运行 `node --test scripts/pcb*.test.mjs scripts/site-agent.test.mjs`。启动公开 API 和展示端后，可在装有 Python Playwright 和 Chrome 的环境运行 `python scripts/pcb-e2e.py`。该脚本使用隔离的无头浏览器，默认连接 `http://localhost:3000`，可用 `PCB_WEB_URL` 指定测试站点。

默认浏览器测试模拟云端响应。显式运行 `python scripts/pcb-e2e.py --live-openai` 会通过后台调用真实 OpenAI，产生 API 费用。测试在全新的 LED 练习板上连续输入两轮指令，核对串联走线的焊盘端点，再检查第二轮是否只修改新电阻的阻值。运行环境需能在新浏览器会话中取得绘图权限。

## 管理端的无人机组装

进入 `/admin/assembly`。组装方案在管理员之间共享，保存的是硬件书条目 ID、数量、整组位置、旋转角和设计备注。可新建、切换、保存和删除方案。不同管理员同时改同一方案时，后保存的一方可重新载入，或把当前修改另存为新方案。页面和接口沿用现有管理端访问控制。网关模式下需同时保护 `/admin/`、`/api/v1/admin/` 和 `/api/v1/auth/`。

1. 在「书架」打开一本硬件图鉴，新增电路板、电机、摄像头或元器件。在「装配设计」中填用途、电压范围、峰值需求电流、重量、宽长高、孔距和接口。保存草稿后即可选用。装配专用参数不会进入公开发布快照。
2. 电路板支持最多 64 个板载位号，可拖动布局、输入位置、配置外形和尺寸，或从同一本书复制元件。复制后随板独立编辑。俯视布局按板面左上角为原点，中心用百分比，旋转用顺时针角度。编辑器按旋转后的矩形外形提示重叠和越界。
3. 组装页只能直接添加板卡、电机和摄像头。每种最多 16 件，合计最多 32 件。多个同款共用一组偏移，X 向右、Y 向上、Z 向前，单位为毫米。点「单看」「展开」查看结构。已有元件清单的板按清单建模，其余优先使用已上传的 GLB 或内置板模型。缺少尺寸时仅显示示意比例。
4. 同一浏览器的硬件书保存后会通知组装页刷新，其他设备的修改在返回页面或前台每 15 秒同步。引用失效时保留原行并停止渲染该项，修复后才能继续保存。
5. 在原件行点「换件」并选择同类候选件，查看逐项对照与整行重量变化。明确冲突时禁用直接替换，有待核对项时需再次确认。对比以硬件书登记数据为准，不能替代接线、固件、实际安装或整机验证。

助手可用本地规则，或复用服务器配置的 DeepSeek、OpenAI。只有发起云端提问时，服务器才会把本轮清单、设计备注摘要、相关硬件参数、候选件对照和最近 5 轮对话发给所选模型。已保存方案的最近 20 轮对话按管理员和方案保存在当前浏览器中，可在助手面板清空。模型只读，不能代替管理员改动清单。

老数据库在 `backend` 中执行 `alembic upgrade head`。如果需要教学数据，先运行 `python -m app.seed_hardware`，再运行 `python -m app.seed_assembly`。后者只向默认《认识硬件》添加五款虚拟草稿，重复执行不会覆盖编辑或恢复已删除条目。完整初始化 `python -m app.seed` 已包含两步。

## 实践流程

在管理端 `/admin/flows` 新建或编辑一个阶段，填写简介、排序和封面。在「步骤概览」可以直接关联已发布的教程、问题和笔记。小节支持三级自动编号、整组移动、Markdown、插图、模型、参数、LaTeX、代码和清单。先保存草稿再预览，发布后读者才能在 `/process` 看到修改。下架保留草稿，删除需先下架。旧笔记路径 `/process/<slug>` 继续有效。

展示端按排序列出阶段，默认打开首个有详细记录的阶段。通过左侧节点跳转，移动端点吸顶目录展开。小节链接形如 `/process?stage=<id>#step-4`，末尾数字对应当前排列位置。代码只显示和复制，服务器不执行上传内容。

图片支持 JPG、PNG、WebP，默认上限 10 MiB。三维查看器接受 20 MiB 以内的自包含 GLB 2.0 静态网格，可内嵌 PNG 或 JPEG，导出时关闭压缩、骨骼和动画。查看器支持拖动、方向键、缩放和复位。内置 PCB 另有分层视图。仿真曲线是独立的可调 RC 教学模型，上传 GLB 只展示几何外观。

已有实例先运行 `alembic upgrade head` 升级到 `0005_flows`，按需在 backend 运行 `python -m app.seed_flows` 导入示例。新实例运行 `python -m app.seed` 会一并导入。初始化不会覆盖已改动或已删除的步骤。

示例使用 [SokilFPV 拍摄的 MATEKSys F405-WSE 照片](https://commons.wikimedia.org/wiki/File:MATEKSys_F405-WSE_FC.jpg)，文件 `packages/ui/src/pcb-photo.jpg` 保留原图，依 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 授权。板卡外观模型和电路插图为教学示意。频响按 [Analog Devices《Basic Linear Design》第 8 章图 8.66](https://www.analog.com/media/en/training-seminars/design-handbooks/basic-linear-design/chapter8.pdf#page=92) 的一阶低通公式计算。示例包含可复算的仿真结果，尚未做实物验证。

## TB 看板

1. 在右上角「看板身份」选择或登记自己的名字。免密模式下浏览器记住选择，姓名由本人声明，无法验证操作者身份。
2. 任务可拖入其他状态列、同列的目标位置或上方的其他看板标签。点击卡片可以查看目标、修改任务或删除。在卡片和任务详情中点优先级标签可直接调整并保存，每个看板可在「配色」里调整四种优先级的颜色。
3. 新任务默认要求全员知情，已有任务可在编辑时开启。任务标题或目标修改后，成员需要重新确认。右上角的站内通知每 30 秒更新，详情里可查看待确认名单。这里不发送站外消息。

## 无所不知得范爸爸

打开管理端 `/admin/assistant`，在「知识库」可以批量添加 Markdown、UTF-8 文本或带文字层的 PDF（每份最多 10 MiB），也可以粘贴正文并附上原文网址。
在「站内内容」勾选要使用的教程、问题或笔记。检索只使用已选且可见的发布版本，重新发布时同步，隐藏或下架时停止引用。
在「查看片段」按章节、页码或关键词核对入库文本。「只问这份资料」会限定检索范围。停用资料后仍可由管理员核对内容。
在「管理对话」搜索、改名、置顶、归档、恢复、导出 Markdown 或删除对话。在任意回答旁点分支按钮，可保留此前上下文另开对话。
历史保存在当前浏览器的 IndexedDB，兼容旧版 localStorage。使用同一浏览器和同一管理身份的人可以看到这份历史，不跨设备同步。移除知识库资料不会清空已有对话。展示端助手目前只提供站内搜索入口。

### 按需导入公开网页

1. 在「添加资料 → 网站」输入公开的 HTTPS 文档网址，可先试用 [PX4 中文文档](https://docs.px4.io/main/zh/)。
2. 点击「预览网页」只读取当前页并列出最多 100 个同站链接。筛选并勾选有权使用的页面，一次最多选 10 页。可直接粘贴未列出的文章地址。
3. 点击「导入所选页面」，按顺序读取，出错时暂停。停止后续导入会保留已完成的页面。同一网址刷新已有资料，保留启用状态。可在知识库内核对来源和实际正文。

导入器使用 [Protego](https://github.com/scrapy/protego) 解析 robots.txt，遵守页面禁止索引、存档和摘录的标记。同一 API 进程内每个站点串行访问，间隔至少 2 秒，尊重更长的站点延时和限流冷却时间。遇到拒绝、要求登录或无法核实规则时停止。不会递归抓取、执行网页脚本或跨站跳转。部署多个 API 进程时，建议将导入请求统一路由到一个进程以共用限速状态。

默认允许 docs.px4.io、docs.qgroundcontrol.com、ardupilot.org、docs.espressif.com、www.bitcraze.io、mavlink.io 和 mavsdk.mavlink.io。可在服务端 `SAG_WEB_HOSTS` 追加可信的公开文档域名，以英文逗号分隔，无通配符、协议或路径，重启 API 后生效。请自行核对站点许可，保留出处。PX4 文档遵循[项目授权](https://github.com/PX4/PX4-Autopilot/blob/main/docs/LICENSE)。

### 初始资料

在 backend 目录用已安装项目依赖的 Python 执行下列命令。无需重置已有数据库。

```bash
alembic upgrade head
python -m app.seed_sag2
```

第二条命令可选，需要联网。脚本按网址跳过已存在的资料，导入 6 篇教程和博客，包括
[乐鑫 ESP-Drone 教程](https://docs.espressif.com/projects/espressif-esp-drone/zh-cn/latest/gettingstarted.html)、
[Bitcraze 教程](https://www.bitcraze.io/documentation/tutorials/getting-started-with-crazyflie-2-x/)
和[开发博客](https://www.bitcraze.io/2024/05/the-crazyflie-2-1-brushless-is-getting-optional-propeller-guards/)。
另有 5 份公开 PDF 选读，涵盖[教育无人机](https://doi.org/10.3390/drones9110797)、[四旋翼原理](https://www.nasa.gov/wp-content/uploads/2020/05/aam-science-behind-quadcopters-student-guide_1.pdf)、[开源飞控与仿真](https://doi.org/10.3390/electronics13234785)、[野外记录](https://doi.org/10.3390/f12070957)和[检查单示例](https://www.faa.gov/documentlibrary/media/advisory_circular/ac_107-2a.pdf)。脚本核对文件摘要后，只保存中文导读、选读文字、页码、出处及许可信息。原书更新时会停止导入该份资料，待重新核对。上传的扫描件需先做 OCR。

### 选择回答方式

- 本地检索按章节或页码分段，融合 BM25、标题和章节匹配，摘录命中的原文。问答流程参考 [RAG 问答技能](https://github.com/ericrisco/rsc-harness/blob/main/skills/rag/SKILL.md)。当前适用于小型资料库，查询时扫描选定范围的文本片段。
- 可在服务端私有 `.env` 中设置 `DEEPSEEK_API_KEY` / `DEEPSEEK_MODEL` 或 `OPENAI_API_KEY` / `OPENAI_MODEL`，重启 API 进程。Compose 使用 `docker compose -f infra/docker-compose.yml up -d --force-recreate api`。前端只读取配置状态和模型名称。首次使用优先选择已配置的 DeepSeek、OpenAI，其次为本地检索。手动选择会保存在当前浏览器。直接请求 API 省略 provider 时仍使用本地检索。
- 「资料 + 模型」将模型补充与有出处的内容分开。「仅据资料」缺少匹配片段时不会请求模型。「纯模型」跳过资料检索。云端模式会发送本轮问题和近期同范围对话，使用资料时还会发送命中片段。敏感内容请切换至本地检索。
- 点击答案中的编号可核对章节、原文和页码。服务端按段检查出处编号和数字，遇到格式或引用错误最多请求一次重写。回答栏显示实际模型、耗时和服务商返回的 token 用量。若调用失败，有资料时改用本地摘录并提示原因。引用校验不能保证每条推断正确。
- 「深度思考」提高推理预算。「持续思考」会再调用一次模型，对照本次证据复核初稿。复核失败会注明并保留首轮答案。两种模式可能增加耗时和费用，需要模型支持对应参数。参见 [DeepSeek 思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)。
- 可手选资料研究、学习指导、问题排查、对比选型，默认按问题自动选择。服务端把 RAG 流程和 [Exa 搜索技能](https://github.com/exa-labs/exa-mcp-server/tree/main/skills/search) 的检索目标整理成固定指令，工具仅开放只读搜索。
- 「资料 + 模型」中可以按次开启「联网搜索」，通过 [Exa MCP](https://github.com/exa-labs/exa-mcp-server) 或 [DeepSeek Search](https://api-docs.deepseek.com/guides/search/) 查找公开资料。后者复用服务端的 DeepSeek 密钥，可能另行计费。搜索服务只收到公开检索词，留空时发送本轮问题。资料片段和近期对话只发送给所选回答模型。搜索结果不会自动入库，引用随本地对话保留。
- `POST /api/v1/admin/sag2/chat` 返回完整答案。`POST /api/v1/admin/sag2/chat/stream` 按行返回 JSON 进度、答案或错误事件。前端显示检索、模型请求和引用核对进度，不保存模型内部推理。停止回答会中断客户端接收并阻止后续阶段，已经发出的模型请求仍可能产生费用。

## 云端部署（单机 Docker Compose）
1. 服务器装 Docker 和 Compose，复制 `.env.example` 为 `.env`，设置
   `POSTGRES_PASSWORD`、`SESSION_SECRET` 及实际浏览器访问的 `PUBLIC_BASE_URL=https://你的域名`。
   默认 `ADMIN_AUTH_MODE=gateway`，管理端沿用服务器网关的口令。将 `/admin`、`/admin/`、
   `/api/v1/auth/` 和 `/api/v1/admin/` 都纳入现有口令保护，并按前缀覆盖目录下的所有请求。
   网关的请求体上限应至少为 120 MiB，以支持管理端上传。
2. Compose 的入口默认绑定在回环地址。若外层网关已占用 80/443，可配置
   `NGINX_HTTP_PORT=8080`、`NGINX_HTTPS_PORT=8443`，将外层网关转发至 `http://127.0.0.1:8080`。
   如由内层 Nginx 终止 TLS，将证书放入 `infra/certs/`，并按 `infra/nginx.conf` 启用 443。
3. `docker compose -f infra/docker-compose.yml build`
4. `docker compose -f infra/docker-compose.yml run --rm api alembic upgrade head`
5. `docker compose -f infra/docker-compose.yml run --rm api python -m app.seed`
6. 可选执行 `docker compose -f infra/docker-compose.yml run --rm api python -m app.seed_sag2` 导入起始资料。
7. `docker compose -f infra/docker-compose.yml run --rm admin-build`（管理端静态产物入卷）
8. `docker compose -f infra/docker-compose.yml up -d`

更新时依次备份、构建、迁移、运行 `admin-build`、执行 `up -d` 和健康检查。`down -v` 会销毁数据卷。

## 备份与恢复
`BACKUP_DIR=/path/to/offsite ./infra/backup.sh`（保留最近 7 份；未设异机目标时会警告）。
恢复：`BACKUP_FILE=backups/db-*.sql.gz ./infra/restore.sh`，先在新库/新目录验证再切换。

## 安全约定
默认网关模式为每个浏览器建立 HttpOnly 会话，写操作校验同源和 CSRF，审计使用共享管理身份。
如需恢复应用内登录，设置 `ADMIN_AUTH_MODE=password`。仅首次创建密码账号时需要在 `.env`
填写 `BOOTSTRAP_ADMIN_1_PASSWORD` 和 `BOOTSTRAP_ADMIN_2_PASSWORD`。请将数据库密码、会话密钥和令牌保存在部署环境中。
