#!/usr/bin/env bash
# 给试听准备短片段。用法（在 app/backend 目录）：bash tests/make_listen_clips.sh [秒数]
R="$(cd "$(dirname "$0")/../../.." && pwd)/archive/stems-compare"
~/.venvs/genre-probe/bin/python tests/make_listen_clips.py "$R" "$R/gemini-clips" "${1:-25}"
