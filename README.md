# drone_learning — 无人机从 0 到 1 教程网站

无人机教程站的展示端提供最终流程、实践笔记和问题解答。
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
- 公开端在「问题与解决」查看问题和回答，在「教程目录 → 实践笔记」查看笔记。笔记可独立发布，也可关联一篇最终流程。

## 展示与教学内容

管理端「设置」可以修改站名、介绍、首页开始阅读的教程、置顶问题，以及最近更新和近期问题的显示开关。
首页学习路线取各章首篇已发布教程。下架文章或隐藏章节后，推荐入口自动回到当前可见的内容。
教程目录参考 [Claude Academy](https://academy.claude.com/tutorials) 的分组浏览，问题列表参考
[GitHub Issues](https://github.com/vercel/next.js/issues) 的状态筛选和搜索。问题和回答均由管理员发布。

首页使用 [Three.js](https://github.com/mrdoob/three.js) 绘制四旋翼，使用
[GSAP React](https://github.com/greensock/react) 管理入场、视差和横向课程导览。
不支持 WebGL 2 时展示同一模型的静态图。系统设置为减少动态效果时可手动滚动导览。

## TB 看板

1. 在右上角「看板身份」选择或登记自己的名字。免密模式下浏览器记住选择，姓名由本人声明，无法验证操作者身份。
2. 任务可拖入其他状态列、同列的目标位置或上方的其他看板标签。点击卡片可以查看目标、修改任务或删除。每个看板可在「配色」里调整四种优先级的颜色。
3. 新任务默认要求全员知情，已有任务可在编辑时开启。任务标题或目标修改后，成员需要重新确认。右上角的站内通知每 30 秒更新，详情里可查看待确认名单。这里不发送站外消息。

## SAG2 管理端助手

「SAG2 助手 → 知识库」可以批量添加 Markdown、UTF-8 文本或带文字层的 PDF（每份最多 10 MiB），也可以粘贴正文并附上原文网址。
在「站内内容」勾选要使用的教程、问题或笔记。检索只使用已选且可见的发布版本，重新发布时同步，隐藏或下架时停止引用。
在「查看片段」按章节、页码或关键词核对入库文本。「只问这份资料」会限定检索范围。停用资料后仍可由管理员核对内容。
对话历史保存在当前浏览器，移除知识库资料不会清空已有对话。展示端助手目前只提供站内搜索入口。

### 按需导入公开网页

1. 在「添加资料 → 网站」输入公开的 HTTPS 文档网址，可先试用 [PX4 中文文档](https://docs.px4.io/main/zh/)。
2. 点击「预览网页」只读取当前页并列出最多 100 个同站链接。筛选并勾选有权使用的页面，一次最多选 10 页。可直接粘贴未列出的文章地址。
3. 点击「导入所选页面」，按顺序读取，出错时暂停。停止后续导入会保留已完成的页面。同一网址刷新已有资料，保留启用状态。可在知识库内核对来源和实际正文。

导入器使用 [Protego](https://github.com/scrapy/protego) 解析 robots.txt，遵守页面禁止索引、存档和摘录的标记。同一 API 进程内每个站点串行访问，间隔至少 2 秒，尊重更长的站点延时和限流冷却时间。遇到拒绝、要求登录或无法核实规则时停止。不会递归抓取、执行网页脚本或跨站跳转。部署多个 API 进程时，建议将导入请求统一路由到一个进程以共用限速状态。

默认允许 docs.px4.io、docs.qgroundcontrol.com、ardupilot.org、docs.espressif.com、www.bitcraze.io、mavlink.io 和 mavsdk.mavlink.io。可在服务端 `SAG_WEB_HOSTS` 追加可信的公开文档域名，以英文逗号分隔，无通配符、协议或路径，重启 API 后生效。请自行核对站点许可，保留出处。PX4 文档遵循[项目授权](https://github.com/PX4/PX4-Autopilot/blob/main/docs/LICENSE)。

### 初始资料

在 backend 目录用已安装项目依赖的 Python 执行下列命令。已有数据库升级到 `0003_sag2` 即可，无需重置。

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
- 对话接口 `POST /api/v1/admin/sag2/chat` 预留 `web_search`。目前传入 `true` 返回 501，正常问答不会搜索互联网。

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
