"""用缓存里已拆好的音轨重新挑循环段，打印每首歌循环段里各轨的相对音量。

用法（WSL）：python tests/check_loops.py
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import separate as S  # noqa: E402

CACHE = Path.home() / ".cache" / "genre-probe" / "tracks"

for d in sorted(CACHE.iterdir()):
    stems_dir = d / "stems"
    if not (d / "analysis.json").is_file() or not (stems_dir / "drums.flac").is_file():
        continue
    beats = json.loads((d / "analysis.json").read_text(encoding="utf-8"))["_beats"]
    mono, sr = {}, 44100
    for n in S.STEM_ORDER:
        a, sr = sf.read(stems_dir / f"{n}.flac", dtype="float32")
        mono[n] = a.mean(axis=1)
    loop = S.find_loop(mono, sr, beats)
    a0, a1 = int(loop["start"] * sr), int(loop["end"] * sr)
    rms = {n: float(np.sqrt(np.mean(m[a0:a1] ** 2))) for n, m in mono.items()}
    top = max(rms.values())
    src = next(d.glob("source*")).name
    levels = "  ".join(f"{n} {v / top:4.2f}" for n, v in rms.items())
    print(f"{d.name}  {loop['start']:7.1f}–{loop['end']:6.1f}s  {levels}")
