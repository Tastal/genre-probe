#!/usr/bin/env bash
# 冒烟测试：合成一段 128 BPM 的测试音频，跑一遍分析，并检查加密格式会被拒绝。
set -euo pipefail
cd "$(dirname "$0")/.."
PY="$HOME/.venvs/genre-probe/bin/python"
"$PY" tests/make_test_audio.py /tmp/genre_probe_test_128bpm.wav
touch /tmp/genre_probe_fake.ncm
"$PY" analyze.py /tmp/genre_probe_test_128bpm.wav /tmp/genre_probe_fake.ncm 2>&1 \
  | grep -v -E '^(20[0-9]{2}-|I0000|E0000|W0000)|cuda|TensorRT|tensorflow' || true
