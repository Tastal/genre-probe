#!/usr/bin/env bash
# 在 WSL 里启动曲风探针网页服务（由 start.bat 调用）
set -euo pipefail
cd "$(dirname "$0")"
PY="$HOME/.venvs/genre-probe/bin/python"
if [ ! -x "$PY" ]; then
  echo "还没有安装运行环境。请先在 WSL 里运行：bash setup_wsl.sh"
  exit 1
fi
export TF_CPP_MIN_LOG_LEVEL=3
# 只想要原来的四轨（Demucs，更快）就把下面这行开头的 # 去掉，然后停止再启动
# export GENRE_PROBE_STEMS=demucs
OPEN="--open"
[ "${GENRE_PROBE_NO_OPEN:-}" = 1 ] && OPEN=""
exec "$PY" server.py $OPEN "$@" 2> >(grep --line-buffered -v -E 'MusicExtractorSVM|^20[0-9]{2}-|^[IWE]0000|cuda|TensorRT|HF_TOKEN' >&2)
