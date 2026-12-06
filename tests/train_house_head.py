"""训练“House 子风格”分类头（实验性）。在 WSL 里运行：
   ~/.venvs/genre-probe/bin/python tests/train_house_head.py HouseX数据集目录
数据集：Hugging Face 的 Gariscat/HouseX（8 类 House 子风格的 drop 片段，作者说明仅限非商用学术用途）。
做法：每个片段过一遍 Discogs-EffNet 取特征平均，训练逻辑回归；用作者划好的验证集和 5 折交叉验证（同一艺人的歌只在同一折）两种方式打分；
最后用全部数据训练，存成 models/house_sub_head.npz（analyze.py 用 numpy 直接算，不需要 scikit-learn）。
特征会存到 数据集目录/embeddings.npz，再跑就不用重新过音频。"""
import json, sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import numpy as np

root = Path(sys.argv[1])
OUT = Path(__file__).resolve().parent.parent / "models" / "house_sub_head.npz"
cache = root / "embeddings.npz"

if not cache.is_file():
    import analyze as A
    m = A._get_models()
    files, split, label, emb, dur = [], [], [], [], []
    paths = sorted(root.glob("*/*/*.ogg"))
    for i, p in enumerate(paths):
        try:
            a = A._load(str(p), 16000)
            e = np.asarray(m.embedder(a))
        except Exception as ex:  # noqa: BLE001
            print("跳过", p.name, ex, flush=True)
            continue
        files.append(p.name); split.append(p.parts[-3]); label.append(p.parts[-2])
        emb.append(e.mean(axis=0)); dur.append(len(a) / 16000)
        if i % 100 == 0:
            print(i, len(paths), flush=True)
    np.savez_compressed(cache, files=np.array(files), split=np.array(split), label=np.array(label),
                        emb=np.array(emb, dtype=np.float32), dur=np.array(dur, dtype=np.float32))

from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.preprocessing import StandardScaler

z = np.load(cache)
X, y, split, dur = z["emb"], z["label"], z["split"], z["dur"]
print(f"{len(y)} 个片段，时长中位数 {np.median(dur):.1f} 秒（{dur.min():.1f}–{dur.max():.1f}），各类：{dict(Counter(y))}")
tr, va = split == "train", split == "validation"
# 文件名形如 part-1-5_157_b85b3557-Arno_Cost___Norman_Doray_-_One_Night.ogg：取第一个艺人，同一艺人的歌只进同一折
groups = np.array([f.split("-", 3)[-1].split("_-_")[0].split("___")[0].split(",")[0].lower() for f in z["files"]])
print(f"{len(set(groups))} 个艺人")


def fit(Xa, ya, C):
    sc = StandardScaler().fit(Xa)
    return sc, LogisticRegression(C=C, max_iter=3000).fit(sc.transform(Xa), ya)


best = None
for C in (0.003, 0.01, 0.03, 0.1, 0.3):
    sc, clf = fit(X[tr], y[tr], C)
    acc_val = float((clf.predict(sc.transform(X[va])) == y[va]).mean())
    pred = np.empty(len(y), dtype=object); proba = np.zeros((len(y), len(set(y))))
    for a, b in StratifiedGroupKFold(5, shuffle=True, random_state=0).split(X, y, groups):
        s2, c2 = fit(X[a], y[a], C)
        pred[b] = c2.predict(s2.transform(X[b])); proba[b] = c2.predict_proba(s2.transform(X[b]))
    acc_cv = float((pred == y).mean())
    print(f"  C={C:<6} 验证集 {acc_val:.1%}   5 折 {acc_cv:.1%}")
    if best is None or acc_cv > best["cv"]:
        best = {"C": C, "val": acc_val, "cv": acc_cv, "pred": pred.copy(), "proba": proba.copy()}

print(f"\n选 C={best['C']}：验证集 {best['val']:.1%}，5 折 {best['cv']:.1%}。各类（5 折）：")
conf = defaultdict(Counter)
for a, b in zip(y, best["pred"]):
    conf[a][b] += 1
per_class = {}
for g in sorted(conf, key=lambda g: -conf[g][g] / sum(conf[g].values())):
    n = sum(conf[g].values()); per_class[g] = round(conf[g][g] / n, 3)
    print(f"  {g:18s} {conf[g][g] / n:4.0%} ({conf[g][g]}/{n})  错成: " + ", ".join(f"{k} {v}" for k, v in conf[g].most_common(4) if k != g))
# 最高概率多大时才值得相信
top = best["proba"].max(axis=1); ok = best["pred"] == y
for t in (0.4, 0.5, 0.6, 0.7):
    k = top >= t
    print(f"  最高概率 ≥ {t:.0%}：占 {k.mean():.0%}，其中对的 {ok[k].mean():.0%}")

sc, clf = fit(X, y, best["C"])
np.savez(OUT, classes=clf.classes_, W=clf.coef_.astype(np.float32), b=clf.intercept_.astype(np.float32),
         mean=sc.mean_.astype(np.float32), scale=sc.scale_.astype(np.float32),
         meta=json.dumps({"C": best["C"], "val_acc": best["val"], "cv_acc": best["cv"], "per_class": per_class,
                          "n": int(len(y)), "data": "Gariscat/HouseX (HouseX-v2)"}, ensure_ascii=False))
print("已保存", OUT)
