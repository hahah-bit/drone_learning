# 工程决策与规格偏差记录

规格：Drone_Tutorial_Development_Spec_v1.0（脱敏副本见 docs/SPEC.md，初始密码已移除）。

## 环境驱动的偏差（理由：构建环境实测无 pnpm/uv/Docker）
- 包管理：npm workspaces + package-lock.json 代替 pnpm；pip + backend/requirements.txt + pyproject.toml 代替 uv。生产镜像内仍锁定依赖版本。
- 数据库：生产 PostgreSQL 17（infra Compose 提供）；本地开发与自动化测试默认 SQLite（DATABASE_URL 可切换），模型与迁移保持双兼容（UUID 存字符串、JSON 通用类型）。
- Tailwind CSS 4：未启用。用 packages/ui 共享 CSS 变量 + 语义类实现规格 13.1 视觉变量（淡色/毛玻璃/圆角/阅读宽度），减少构建耦合，双端一致。
- 编辑器：未引入 CodeMirror 6，用原生 textarea + 实时预览（自动保存/冲突/IndexedDB 恢复齐全）；后续可替换编辑器组件而不改接口。
- TanStack Query：管理端已用；展示端为服务端组件直读 API。
- OpenReview 适配器用官方 API v2 的 REST 接口（httpx）代替 openreview-py 客户端，减少依赖；过滤逻辑一致（content.venueid 等于配置 venue）。
- HackerTube：首次实现时实取样本验证；不可用则记录 source_unavailable 并保留 JSONL 快照导入入口，不猜 schema。

## 安全
- 管理端默认由部署网关校验访问口令。浏览器自动建立会话，审计使用共享管理身份。
- 保留可选的应用内密码模式，首次创建账号时从环境读取初始密码并用 Argon2id 哈希存储。两种模式都使用 HttpOnly Cookie，会话只存令牌哈希，写请求校验 CSRF 令牌与来源。

## 状态枚举（契约，M0 固定）
- 文档类型：workflow / process / issue；文档状态：draft / published / offline（软删除 deleted_at）
- 实践笔记沿用 process，允许独立发布或关联 workflow。解决回答作为 issue 正文的 Markdown 章节，随该问题发布新版。
- 问题状态：open / investigating / resolved
- 看板状态（显示顺序）：todo 待执行、pending_approval 待审批、in_progress 进行中、done 已完成、pending_verification 待验证
- 资源类型：video / paper / project；采集来源：hackertube / github / pmlr / openreview
- 运行状态：queued / running / succeeded / partial / failed；健康：ready / disabled / source_unavailable / schema_changed / rate_limited
- asset 状态：uploading / ready / failed / deleting / deleted
