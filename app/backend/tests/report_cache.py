"""汇总缓存里每首歌的分析结果和循环段质量。

循环段检查：16 拍的实际时长 vs 按 BPM 推算的时长，以及循环段内节拍间隔的离散程度。
用法（WSL）：python tests/report_cache.py
"""
import json
from pathlib import Path

import numpy as np

CACHE = Path.home() / ".cache" / "genre-probe" / "tracks"

for d in sorted(CACHE.iterdir(), key=lambda p: p.stat().st_mtime):
    a_path, s_path = d / "analysis.json", d / "stems.json"
    if not a_path.is_file():
        continue
    a = json.loads(a_path.read_text(encoding="utf-8"))
    src = next(d.glob("source*"), None)
    v = a.get("verdict") or {}
    line = (f"{d.name}  {v.get('group', '-')}（{v.get('level', '-')}）  电子乐 {a['electronic_share']:.0%}  "
            f"BPM {a['bpm']['value']}（{a['bpm']['confidence']}）")
    if s_path.is_file():
        s = json.loads(s_path.read_text(encoding="utf-8"))
        L = s["loop"]
        beats = np.asarray(a["_beats"])
        if L.get("start_beat") is not None:
            seg = beats[L["start_beat"]:L["start_beat"] + 17]
            iv = np.diff(seg)
            expect = 16 * 60 / a["bpm"]["value"]
            line += (f"\n    循环 {L['start']:.1f}–{L['end']:.1f}s 长 {L['end'] - L['start']:.2f}s"
                     f"（按 BPM 应为 {expect:.2f}s），拍间隔 {iv.mean() * 1000:.0f}±{iv.std() * 1000:.0f}ms")
        else:
            line += f"\n    循环（退回固定 8 秒）{L['start']:.1f}–{L['end']:.1f}s"
    print(line)

print()
