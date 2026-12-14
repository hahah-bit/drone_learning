# 验收报告（2026-12-14，本地环境）

环境：Node 24.22.1 / Python 3.12.3 / SQLite 本地库（生产 PostgreSQL 经 Compose 提供，
本机无 Docker 未实测容器）。后端 pytest **38 passed**；管理端 `vite build` + `tsc --noEmit` 通过；
展示端 `next build` 通过（8 路由）。冒烟：登录→建草稿→保存→发布→公开可见→下架 404、
看板建任务→移动、展示端 /、/tutorials、/resources、/issues、/search 与管理端 /admin/ 均 200。

真实采集（2026-12-14 联网实测）：GitHub 扫描 302、命中入库 **184** 个真实仓库；
HackerTube 实取 JSONL（6454 条）确认字段 `vid/title/channel/summary/tags`，命中入库 **9** 个视频；
PMLR 首轮扫描 100 个详情（预算分段，游标续跑）暂 0 命中；OpenReview 返回 403 限流，
已按 rate_limited 记录并延后（非伪造成功）。

| 编号 | 结果 | 证据/说明 |
| --- | --- | --- |
| A01 干净启动 | 通过（本地） | README 步骤实测：venv+npm install、alembic upgrade、seed、双端+API 启动 200；Docker 路径未实测（本机无 Docker） |
| A02 初始化重启 | 通过 | seed 连跑两次：第二次 users_existing=2、其余 0 新建；测试覆盖不重置密码 |
| A03 草稿权限 | 通过 | pytest 匿名管理 API 401、草稿 slug 404、私有媒体 404 |
| A04 快照隔离 | 通过 | pytest 改草稿标题访客仍见旧快照 |
| A05 发布下架 | 通过 | pytest + 冒烟：发布可见、下架详情/搜索/独占媒体不可见 |
| A06 同时编辑 | 通过 | pytest 第二次保存 409 VERSION_CONFLICT；管理端保留本地文本 |
| A07 失败保存 | 通过（前端逻辑） | 编辑器 error 状态不标 saved；未做断网自动化 |
| A08 历史恢复 | 通过 | pytest 恢复为草稿、线上不变 |
| A09 MD 资料包 | 通过 | pytest ZIP 相对图片转 asset://、缺失引用报告 |
| A10 上传校验 | 通过 | pytest 超大 413、伪造类型/SVG/HTML 422、ZIP 路径穿越/符号链接/加密拒绝 |
| A11 媒体引用保护 | 通过 | pytest 草稿/历史引用删除 409 |
| A12 看板五状态 | 通过 | 枚举与显示顺序固定；拖拽+下拉共用 move 接口 |
| A13 日期规则 | 通过 | pytest 截止早于开始 422、Asia/Shanghai overdue |
| A14 看板冲突 | 通过 | pytest 移动版本冲突 409；前端乐观更新失败回滚刷新 |
| A15 看板解耦 | 通过 | 任务/文章独立表与接口，无联动代码路径 |
| A16 GitHub 真实采集 | 通过 | 实测入库 184，含来源与 matched_terms |
| A17 论文身份 | 部分 | PMLR 卷号白名单 235/267/306 与 OpenReview venueid 精确过滤有样本测试；真实论文入库未完成（PMLR 首轮 0 命中续跑中、OpenReview 403 限流延后） |
| A18 HackerTube 探测 | 通过 | 实取样本确认 schema 后启用，入库 9；异常时记 source_unavailable/schema_changed 有测试 |
| A19 采集幂等 | 通过 | pytest 同输入两次无重复；upsert 按 source+source_id/canonical_key |
| A20 人工覆盖 | 通过 | pytest 隐藏/改简介后再采集不被覆盖 |
| A21 来源故障 | 通过 | OpenReview 403 实测不影响其他源与资源页；旧数据不清空 |
| A22 任务恢复 | 通过（测试） | worker 启动遗留 running 标记 failed(interrupted) 有测试；PostgreSQL advisory lock 未实测 |
| A23 限流处理 | 通过 | 403/429 样本测试 + OpenReview 真实 403 记录 retry_after |
| A24 外部跳转 | 通过 | 资源卡主按钮外跳原站；无本地播放器/外部大文件下载 |
| A25 公开搜索 | 通过 | 只查已入库公开内容，冒烟 /search 200 |
| A26 三档屏幕 | 部分 | CSS 响应式与无整页横向滚动设计；未做 390/768/1440 截图人工核查 |
| A27 生产构建 | 通过 | 双端 build 通过、无 mock、产物与仓库 grep 无明文密码/token；不运行开发服务器（standalone/静态） |
| A28 数据持久化 | 部分 | SQLite 文件库重启后数据在（冒烟跨进程）；容器重建持久化未实测（无 Docker），Compose 用命名卷 |
| A29 备份恢复 | 部分 | 本地演练：拷贝 DB+媒体到新目录恢复，users/docs/tasks/resources 计数一致；Compose 备份/恢复脚本已交付未在容器实测 |
| A30 验证报告 | 通过 | 本文件逐项标注，未将受阻写成通过 |
| A31 保存期间输入 | 通过（前端逻辑） | editSeq/savedSeq 串行保存，旧响应不误标 saved |
| A32 发布幂等重试 | 通过 | pytest 同 Idempotency-Key 返回首次结果、不同请求 409 |
| A33 隐藏章节/删文件 | 通过 | pytest 隐藏章节独占媒体匿名 404、引用删除 409（PG 行锁路径未实测） |

## 已知限制
- 本机无 Docker：Compose/Nginx/PostgreSQL/advisory lock/容器持久化未实测，部署时按 README 验证。
- OpenReview 真实采集被 403 限流延后；PMLR 需多轮游标续跑才覆盖整卷。
- 编辑器为 textarea+预览（未用 CodeMirror）；未做代码复制按钮/图片灯箱/三档截图核查。
- 媒体经 FastAPI FileResponse 返回，未接 Nginx X-Accel-Redirect；无媒体总配额统计。
- GitHub 推送：连接器 push-files 首次推送返回 403（App 对该仓库无 contents 写权限），
  本地 commit 完整保留，待仓库授权后补推。
