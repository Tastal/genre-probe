#!/usr/bin/env bash
# 用命令行试拆一首歌：bash tests/try_separate.sh 歌曲路径
set -uo pipefail
cd "$(dirname "$0")/.."
export TF_CPP_MIN_LOG_LEVEL=3
OUT=/tmp/genre_probe_sep_test
rm -rf "$OUT"
/usr/bin/time -f "总耗时 %e 秒，峰值内存 %M KB" "$HOME/.venvs/genre-probe/bin/python" separate.py "$1" "$OUT" 2>&1 \
  | grep -v -E 'MusicExtractorSVM|^20[0-9]{2}-|^[IWE]0000|TensorRT|cuda_|tensorflow/'
ls -la "$OUT"
