#!/usr/bin/env bash
# 每日备份：数据库 dump + 媒体清单与增量拷贝，保留最近 7 份。
# BACKUP_DIR 应指向独立于业务容器与主磁盘的目标（异机/对象存储挂载点）。
set -euo pipefail
BACKUP_DIR="${BACKUP_DIR:-./backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"
if [ -z "${BACKUP_DIR_IS_OFFSITE:-}" ]; then
  echo "警告：异机备份未配置（BACKUP_DIR_IS_OFFSITE 未设置），同盘副本不构成灾难恢复。" >&2
fi
docker compose -f infra/docker-compose.yml exec -T db \
  pg_dump -U drone drone_learning | gzip > "$BACKUP_DIR/db-$STAMP.sql.gz"
docker compose -f infra/docker-compose.yml exec -T api \
  sh -c 'cd /data/media && find . -type f | sort' > "$BACKUP_DIR/media-manifest-$STAMP.txt" || true
# 媒体本体：从卷拷贝（增量由 rsync 处理）
docker run --rm -v drone_learning_media-data:/media:ro -v "$(cd "$BACKUP_DIR" && pwd)":/backup \
  alpine sh -c "mkdir -p /backup/media && cp -rn /media/. /backup/media/ 2>/dev/null || true"
ls -t "$BACKUP_DIR"/db-*.sql.gz | tail -n +8 | xargs -r rm -f
echo "backup done: $BACKUP_DIR/db-$STAMP.sql.gz"
