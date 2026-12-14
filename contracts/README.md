# 接口契约
- `openapi.json`：由 FastAPI Pydantic 模型生成的 OpenAPI 快照（重新生成：`cd backend && ../.venv/bin/python -c "import json;from app.main import app;open('../contracts/openapi.json','w').write(json.dumps(app.openapi(),ensure_ascii=False,indent=1))"`）。
- 前端类型：`packages/api-client/src/index.ts` 与后端字段对应；字段变更须同时更新后端模型、本快照与前端类型。
- 状态枚举见 `docs/DECISIONS.md`。
