#!/usr/bin/env bash
# 给试听准备短片段。用法（在 genre-probe 目录）：bash tests/make_listen_clips.sh [秒数]
R="/mnt/d/Tag Music Player/stems-compare"
~/.venvs/genre-probe/bin/python tests/make_listen_clips.py "$R" "$R/gemini-clips" "${1:-25}"
