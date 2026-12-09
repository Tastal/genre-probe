"""看最近一首歌里，每个 16 拍窗口各轨的音量，以及服务器挑的循环段。

用法（WSL）：python tests/stem_windows.py [track_id]
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

CACHE = Path.home() / ".cache" / "genre-probe" / "tracks"
dirs = [d for d in CACHE.iterdir() if (d / "stems.json").is_file()]
d = CACHE / sys.argv[1] if len(sys.argv) > 1 else max(dirs, key=lambda p: (p / "stems.json").stat().st_mtime)
info = json.loads((d / "stems.json").read_text(encoding="utf-8"))
beats = np.asarray(json.loads((d / "analysis.json").read_text(encoding="utf-8"))["_beats"])
L = info["loop"]
print(d.name, "时长", info["duration_sec"], "循环段", L)
for s in info["stems"]:
    print(f"  {s['name']:7s} loop_level {s['loop_level']:.3f} active {s['active_in_loop']}")

names = ["drums", "bass", "other", "vocals"]
mono = {}
for n in names:
    a, sr = sf.read(d / "stems" / f"{n}.flac", dtype="float32")
    mono[n] = a.mean(axis=1)
sb = L.get("start_beat") or 0
k0 = -(sb // 16)
rows = []
k = k0
while sb + 16 * (k + 1) < len(beats):
    t0, t1 = beats[sb + 16 * k], beats[sb + 16 * (k + 1)]
    a, b = int(t0 * sr), int(t1 * sr)
    rows.append((k, t0, [float(np.sqrt(np.mean(mono[n][a:b] ** 2))) for n in names]))
    k += 1
mx = np.max([r[2] for r in rows], axis=0)
print("\n窗口  起点    " + "  ".join(f"{n:>6s}" for n in names) + "   （各轨相对自己最响窗口的比例）")
for k, t0, v in rows:
    mark = " ← 循环段" if k == 0 else ""
    print(f"{k:4d} {t0:6.1f}s  " + "  ".join(f"{x / m:6.2f}" for x, m in zip(v, mx)) + mark)
print("\n各轨最响窗口的绝对音量：", {n: round(float(m), 4) for n, m in zip(names, mx)})
