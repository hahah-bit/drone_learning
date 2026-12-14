#!/usr/bin/env bash
# 冒烟：API 健康 + 展示端首页/资源页 + 管理端入口（服务需已启动）
set -euo pipefail
for u in http://127.0.0.1:8000/health/ready http://127.0.0.1:3000/ http://127.0.0.1:3000/resources http://127.0.0.1:5173/admin/; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 20 "$u"); echo "$code $u"; [ "$code" = 200 ]
done
echo "smoke ok"
