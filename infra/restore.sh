#!/usr/bin/env bash
# 恢复演练/灾难恢复：在新数据库与媒体目录中验证后再切换。
# 用法：BACKUP_FILE=backups/db-YYYYMMDD-HHMMSS.sql.gz ./infra/restore.sh
set -euo pipefail
: "${BACKUP_FILE:?set BACKUP_FILE to a db-*.sql.gz}"
docker compose -f infra/docker-compose.yml up -d db
sleep 3
gunzip -c "$BACKUP_FILE" | docker compose -f infra/docker-compose.yml exec -T db \
  psql -U drone -d drone_learning -v ON_ERROR_STOP=1
echo "database restored from $BACKUP_FILE"
echo "媒体：将备份目录 media/ 内容拷回 media-data 卷后重启 api/worker。"
