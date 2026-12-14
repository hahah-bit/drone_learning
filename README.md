# drone_learning — 无人机从 0 到 1 教程网站

两名管理员共同维护的无人机教程站：展示端阅读「最终流程 / 详细过程 / 问题与解决」，
管理端编写发布教程、维护五状态项目看板，资源栏目自动采集无人机相关视频、论文与
GitHub 项目元数据并外跳来源。规格见 `docs/SPEC.md`（脱敏版），决策与偏差见
`docs/DECISIONS.md`，验收报告见 `docs/ACCEPTANCE.md`。

## 架构
- `apps/web` Next.js 16 展示端（:3000）· `apps/admin` Vite+React 管理端（:5173，生产由 Nginx 托管于 `/admin/`）
- `backend` FastAPI + SQLAlchemy 2 + Alembic（:8000），采集 worker 与 API 共用代码
- `packages/ui` 共享设计变量/组件 · `packages/content-renderer` 安全 Markdown 渲染 · `packages/api-client` 契约类型
- 数据库：生产 PostgreSQL 17；本地/测试默认 SQLite。`contracts/openapi.json` 为接口契约快照。

## 本地启动
```bash
make setup          # 建 .venv、装前后端依赖、生成 .env（需填写管理员初始密码与 SESSION_SECRET）
# 编辑 .env：BOOTSTRAP_ADMIN_1_PASSWORD / BOOTSTRAP_ADMIN_2_PASSWORD（首次建号用，勿提交）
make migrate        # Alembic 迁移
make seed-dev       # 幂等初始化两名管理员、默认课程/章节、共享看板、采集配置与演示内容
make seed-demo      # 单独幂等写入演示教程内容（5 篇流程 + 1 篇实践过程 + 2 篇问题排查，不覆盖已有修改）
make dev-api        # 终端1：API :8000
make dev-web        # 终端2：展示端 :3000
make dev-admin      # 终端3：管理端 http://localhost:5173/admin/
make dev-worker     # 可选：采集调度 worker
make collect SOURCE=github   # 手动采集单源（github/hackertube/pmlr/openreview）
make test           # 后端 pytest
npm run build       # 双端生产构建
```
Windows 推荐 WSL2。端口：web 3000 / admin 5173 / api 8000 / db 5432（生产）。

## 云端部署（单机 Docker Compose）
1. 服务器装 Docker + Compose，克隆仓库，复制 `.env.example` 为 `.env` 并填写
   `POSTGRES_PASSWORD`、`SESSION_SECRET`、`PUBLIC_BASE_URL=https://你的域名`、
   两名管理员首次密码；TLS 证书放入 `infra/certs/`（fullchain.pem/privkey.pem），
   按 `infra/nginx.conf` 注释启用 443。
2. `docker compose -f infra/docker-compose.yml build`
3. `docker compose -f infra/docker-compose.yml run --rm api alembic upgrade head`
4. `docker compose -f infra/docker-compose.yml run --rm api python -m app.seed`
5. `docker compose -f infra/docker-compose.yml run --rm admin-build`（管理端静态产物入卷）
6. `docker compose -f infra/docker-compose.yml up -d`，只对外暴露 80/443。
更新：备份 → build → migrate → `up -d` → 健康检查。**不要**用 `down -v`（删数据卷）做普通更新；
`down` 停服务、`down -v` 销毁全部数据，二者区别务必分清。

## 备份与恢复
`BACKUP_DIR=/path/to/offsite ./infra/backup.sh`（保留最近 7 份；未设异机目标时会警告）。
恢复：`BACKUP_FILE=backups/db-*.sql.gz ./infra/restore.sh`，先在新库/新目录验证再切换。

## 安全约定
仓库公开：管理员初始密码与任何 token 只经 `.env` 注入，绝不提交。密码 Argon2id 哈希，
会话 HttpOnly Cookie + CSRF 校验，草稿与私有媒体对匿名返回 404/401。
