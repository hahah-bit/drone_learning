.PHONY: setup db-up migrate seed-dev seed-demo dev collect test build smoke
setup:
	python3 -m venv .venv && .venv/bin/pip install -r backend/requirements-dev.txt
	npm install
	@test -f .env || cp .env.example .env && echo "已生成 .env，请填写 BOOTSTRAP_ADMIN_*_PASSWORD 与 SESSION_SECRET"
db-up:
	docker compose -f infra/docker-compose.yml up -d db
migrate:
	cd backend && ../.venv/bin/alembic upgrade head
seed-dev:
	cd backend && ../.venv/bin/python -m app.seed
seed-demo:
	cd backend && ../.venv/bin/python -m app.seed_demo
dev:
	@echo "分别在三个终端运行：make dev-api / make dev-web / make dev-admin（worker: make dev-worker）"
dev-api:
	cd backend && ../.venv/bin/uvicorn app.main:app --reload --port 8000
dev-web:
	npm run dev -w apps/web
dev-admin:
	npm run dev -w apps/admin
dev-worker:
	cd backend && ../.venv/bin/python -m app.worker
collect:
	cd backend && ../.venv/bin/python -m app.collectors.cli $(SOURCE)
test:
	cd backend && ../.venv/bin/python -m pytest tests -q
build:
	npm run build
smoke:
	./scripts/smoke.sh
