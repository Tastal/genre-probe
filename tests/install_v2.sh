#!/usr/bin/env bash
# 第二版依赖：Demucs 4.1（自带 PyTorch）+ soundfile，并检查显卡能否被 PyTorch 使用。
set -euo pipefail
PIP="$HOME/.venvs/genre-probe/bin/pip"
PY="$HOME/.venvs/genre-probe/bin/python"
"$PIP" install -q "demucs==4.1.0" "soundfile==0.14.0" 2>&1 | tail -5
"$PIP" list 2>/dev/null | grep -i -E "^(torch|demucs|soundfile|sphn|numpy|essentia)"
"$PY" - <<'EOF'
import torch, demucs, pkgutil
print("torch", torch.__version__, "cuda", torch.cuda.is_available(),
      torch.cuda.get_device_name(0) if torch.cuda.is_available() else "-")
print("demucs", demucs.__version__, [m.name for m in pkgutil.iter_modules(demucs.__path__)])
EOF
