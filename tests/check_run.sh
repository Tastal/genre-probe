#!/usr/bin/env bash
# 检查 run.sh 能正常启动服务：在 8799 端口起服务、请求健康检查、然后关掉。
set -uo pipefail
cd "$(dirname "$0")/.."
pkill -f "server.py" 2>/dev/null
sleep 1
GENRE_PROBE_NO_OPEN=1 timeout 60 bash run.sh --port 8799 > /tmp/gp_run.log 2>&1 &
ok=0
for _ in $(seq 1 40); do
  if curl -s -m 2 http://127.0.0.1:8799/api/health; then ok=1; break; fi
  sleep 1
done
echo
pkill -f "server.py --port 8799" 2>/dev/null
sleep 1
echo "--- 启动日志："
cat /tmp/gp_run.log
[ "$ok" = 1 ] && echo "--- run.sh 正常" || { echo "--- run.sh 启动失败"; exit 1; }
