#!/usr/bin/env bash
# 用 media/songs 目录里的几首歌跑 bench_stems.py。用法（在 app/backend 目录）：bash tests/bench_stems.sh 关键字1 关键字2 ...
# 关键字是文件名开头的几个字母，比如 Maddix、Jessie。
# 输出默认在 WSL 的缓存里；想在 Windows 里直接听，先 export OUT="/mnt/d/某个文件夹"
S="$(cd "$(dirname "$0")/../../.." && pwd)/media/songs"
files=()
for k in "$@"; do
  for f in "$S"/"$k"*; do [ -f "$f" ] && files+=("$f"); done
done
~/.venvs/genre-probe/bin/python tests/bench_stems.py "${OUT:-$HOME/.cache/genre-probe/bench}" "${files[@]}" 2>&1 \
  | grep -v -E "tensorflow|TF_|I0000|W0000|cuda|rebuild|NUMA|pciBusID|coreClock|numa_node|dlerror|Skipping registering|INFO|HF_TOKEN"
