#!/usr/bin/env bash
# 用 media/songs 目录里的歌跑命令行拆轨，只打印每首歌分出了哪些层。用法（在 app/backend 目录）：
#   bash tests/split_songs.sh 关键字1 关键字2 ...     关键字是文件名开头的几个字母
S="$(cd "$(dirname "$0")/../../.." && pwd)/media/songs"
for k in "$@"; do
  for f in "$S"/"$k"*; do
    [ -f "$f" ] || continue
    echo "=== $(basename "$f")"
    ~/.venvs/genre-probe/bin/python separate.py "$f" ~/.cache/genre-probe/cli/"$k" 2>&1 \
      | ~/.venvs/genre-probe/bin/python -c '
import json, sys
t = sys.stdin.read()
i = t.find("{\n")
if i < 0:
    print(t[-2000:]); sys.exit()
d = json.loads(t[i:])
m, ts, te, dur = d["model"], d["separate_sec"], d["elapsed_sec"], d["duration_sec"]
print(f"  {m}，拆轨 {ts} 秒，共 {te} 秒，时长 {dur:.0f} 秒")
for s in d["stems"]:
    print("  " + s["label"] + ": " + ("；".join(s["children"]) or "（不细分）"))
'
  done
done
