"""在存好的特征（embed_testset.py 的输出）上试一个新的分类头，看能不能比现在的“细分风格第一名”分得更准。
在 WSL 里运行：~/.venvs/genre-probe/bin/python training/scripts/probe_testset.py 测试集目录
做法：逻辑回归，5 折交叉验证，同一个艺人的歌只会出现在同一折里（防止靠认艺人得分）。"""
import csv, sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

root = Path(sys.argv[1])
z = np.load(root / "embeddings.npz", allow_pickle=False)
rows = {r["file"]: r for r in csv.DictReader(open(root / "tracks.csv", encoding="utf-8-sig"))}
files = [f for f in z["files"]]
y_all = np.array([rows[f]["genre"] for f in files])
groups_all = np.array([rows[f]["artist"].split(",")[0].strip().lower() for f in files])
keep = np.array([Counter(y_all)[g] >= 20 for g in y_all])
y, groups = y_all[keep], groups_all[keep]
FEATS = {"特征平均": z["emb"][keep], "特征平均+波动": np.hstack([z["emb"], z["emb_std"]])[keep],
         "400 个风格分数": np.log(z["scores"][keep] + 1e-4)}
print(f"{keep.sum()} 首，{len(set(y))} 个曲风，{len(set(groups))} 个艺人")

best = None
for name, X in FEATS.items():
    for C in (0.01, 0.1, 1.0):
        pred = np.empty(len(y), dtype=object)
        for tr, te in StratifiedGroupKFold(5, shuffle=True, random_state=0).split(X, y, groups):
            clf = make_pipeline(StandardScaler(), LogisticRegression(C=C, max_iter=2000))
            pred[te] = clf.fit(X[tr], y[tr]).predict(X[te])
        acc = float((pred == y).mean())
        print(f"  {name:14s} C={C:<5} 准确率 {acc:.1%}")
        if best is None or acc > best[0]:
            best = (acc, name, C, pred.copy())

acc, name, C, pred = best
print(f"\n最好：{name} C={C}，{acc:.1%}。各曲风：")
conf = defaultdict(Counter)
for a, b in zip(y, pred):
    conf[a][b] += 1
for g in sorted(conf, key=lambda g: -conf[g][g] / sum(conf[g].values())):
    n = sum(conf[g].values())
    wrong = [f"{k} {v}" for k, v in conf[g].most_common(4) if k != g][:3]
    print(f"  {g:32s} {conf[g][g] / n:4.0%} ({conf[g][g]}/{n})  错成: {', '.join(wrong)}")
