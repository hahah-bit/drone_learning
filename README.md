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
6. `docker compose -f infra/docker-compose.yml run --rm admin-build`（管理端静态产物入卷）
7. `docker compose -f infra/docker-compose.yml up -d`

更新时依次备份、构建、迁移、运行 `admin-build`、执行 `up -d` 和健康检查。`down -v` 会销毁数据卷。

## 备份与恢复
`BACKUP_DIR=/path/to/offsite ./infra/backup.sh`（保留最近 7 份；未设异机目标时会警告）。
恢复：`BACKUP_FILE=backups/db-*.sql.gz ./infra/restore.sh`，先在新库/新目录验证再切换。

## 安全约定
默认网关模式为每个浏览器建立 HttpOnly 会话，写操作校验同源和 CSRF，审计使用共享管理身份。
如需恢复应用内登录，设置 `ADMIN_AUTH_MODE=password`。仅首次创建密码账号时需要在 `.env`
填写 `BOOTSTRAP_ADMIN_1_PASSWORD` 和 `BOOTSTRAP_ADMIN_2_PASSWORD`。请将数据库密码、会话密钥和令牌保存在部署环境中。
