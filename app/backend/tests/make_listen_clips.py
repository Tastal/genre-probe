"""给“请别的模型试听”准备短片段。在 WSL 里运行：
   ~/.venvs/genre-probe/bin/python tests/make_listen_clips.py 分轨对比目录 输出目录 [秒数]
分轨对比目录是 bench_stems.py 的输出（每首歌一个文件夹，里面是 old_*.flac / new_*.flac）。
每首歌取鼓加贝斯最响的一段，所有层切同一段，写成名字随机的 MP3，对照表在 输出目录/key.json。
很轻的层会放大到正常音量（所以不要拿这些片段问“响不响”）；几乎没声音的层保持原样，用来检查对方是不是真的在听。"""
import json, random, sys
from pathlib import Path

import numpy as np
import soundfile as sf

src, out = Path(sys.argv[1]), Path(sys.argv[2])
sec = float(sys.argv[3]) if len(sys.argv) > 3 else 25.0
out.mkdir(parents=True, exist_ok=True)
rng = random.Random(20261203)
key = {}

for song in sorted(p for p in src.iterdir() if (p / "new_drums.flac").exists()):
    d, sr = sf.read(song / "new_drums.flac", dtype="float32")
    b, _ = sf.read(song / "new_bass.flac", dtype="float32")
    e = ((d + b) ** 2).mean(axis=1)
    hop = sr
    frames = e[: len(e) // hop * hop].reshape(-1, hop).mean(axis=1)
    n = int(sec)
    win = np.convolve(frames, np.ones(n), "valid")
    start = int(np.argmax(win)) * hop
    stop = start + int(sec * sr)
    for f in sorted(song.glob("*.flac")):
        x, _ = sf.read(f, dtype="float32", start=start, stop=stop)
        peak = float(np.abs(x).max())
        peak_db = 20 * np.log10(max(peak, 1e-9))
        gain = 0.89 / peak if peak_db > -40 else 1.0
        name = f"clip_{rng.randrange(1000, 9999)}"
        while name in key:
            name = f"clip_{rng.randrange(1000, 9999)}"
        sf.write(out / (name + ".mp3"), x * gain, sr, format="MP3")
        key[name] = {"song": song.name, "layer": f.stem, "start_sec": start / sr,
                     "peak_db_before": round(peak_db, 1), "gain_db": round(20 * np.log10(gain), 1)}
        print(name, song.name[:12], f.stem, f"{peak_db:.1f}dB", flush=True)

(out / "key.json").write_text(json.dumps(key, ensure_ascii=False, indent=1), encoding="utf-8")
