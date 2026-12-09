"""把测试集每个片段的 Discogs-EffNet 特征和 400 个风格分数存下来，后面试分类头就不用再过一遍音频。
在 WSL 里运行：~/.venvs/genre-probe/bin/python training/scripts/embed_testset.py 测试集目录
输出：测试集目录/embeddings.npz（files、emb = 每段特征的平均、emb_std、scores = 400 个风格分数的平均）。"""
import csv, sys
from pathlib import Path

import _paths
sys.path.insert(0, str(_paths.BACKEND))
import numpy as np
import analyze as A

root = Path(sys.argv[1])
rows = list(csv.DictReader(open(root / "tracks.csv", encoding="utf-8-sig")))
m = A._get_models()
files, emb, emb_std, scores = [], [], [], []
for i, r in enumerate(rows):
    p = root / "audio" / r["file"]
    try:
        e = np.asarray(m.embedder(A._load(str(p), 16000)))
    except Exception as ex:  # noqa: BLE001
        print("跳过", r["file"], ex, flush=True)
        continue
    files.append(r["file"]); emb.append(e.mean(axis=0)); emb_std.append(e.std(axis=0))
    scores.append(np.asarray(m.head(e)).mean(axis=0))
    if i % 50 == 0:
        print(i, len(rows), flush=True)
np.savez_compressed(root / "embeddings.npz", files=np.array(files), emb=np.array(emb, dtype=np.float32),
                    emb_std=np.array(emb_std, dtype=np.float32), scores=np.array(scores, dtype=np.float32),
                    labels=np.array(m.labels))
print("完成", len(files))
