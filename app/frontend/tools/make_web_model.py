"""给网页版（浏览器里分析）准备模型文件，输出到 web/models/。

在 WSL 的 venv 里运行（需要 onnx、onnxruntime；验证那一步还要 essentia）：
    python tools/make_web_model.py            # 生成
    python tools/make_web_model.py --check 歌.mp3 [更多...]   # 生成后对比压缩前后的结果

做了什么：
1. discogs-effnet-bsdynamic-1.onnx（MTG 官方的 ONNX 版，和本地用的 .pb 是同一个模型，输出一致）
   复制成 web/models/discogs-effnet.onnx（18 MB）。
   这个模型自己就输出 400 个风格分数（activations），和本地用的 genre_discogs400 分类头算出来的一样
   （实测最大差 2e-7），所以网页版不需要单独的分类头。
   加 --f16 则把权重存成 16 位浮点（前面加 Cast 节点还原成 32 位），文件小一半（9 MB），
   但 5 首歌实测风格平均分最多差 0.011，相邻名次会互换，所以默认不用。
2. 400 个风格名 → discogs400-labels.json
3. House 子风格分类头（models/house_sub_head.npz）→ house_sub_head.json
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

HERE = Path(__file__).resolve().parent.parent
MODELS = HERE.parent / "backend" / "models"
OUT = HERE / "web" / "models"
SRC_ONNX = MODELS / "discogs-effnet-bsdynamic-1.onnx"
LABELS_JSON = MODELS / "genre_discogs400-discogs-effnet-1.json"
HOUSE_NPZ = MODELS / "house_sub_head.npz"
OUT_ONNX = OUT / "discogs-effnet.onnx"
MIN_ELEMS = 256   # 太小的权重（偏置之类）不值得转


def to_f16(src: Path, dst: Path) -> None:
    m = onnx.load(str(src))
    g = m.graph
    input_names = {i.name for i in g.input}
    keep, casts, converted = [], [], 0
    for init in g.initializer:
        arr = numpy_helper.to_array(init)
        if init.data_type != TensorProto.FLOAT or arr.size < MIN_ELEMS:
            keep.append(init)
            continue
        if init.name in input_names:
            raise SystemExit(f"权重 {init.name} 同时是图的输入，不能直接替换")
        f16 = arr.astype(np.float16)
        if not np.all(np.isfinite(f16)):
            raise SystemExit(f"权重 {init.name} 超出 16 位浮点范围")
        keep.append(numpy_helper.from_array(f16, init.name + "__f16"))
        casts.append(helper.make_node("Cast", [init.name + "__f16"], [init.name], to=TensorProto.FLOAT,
                                      name=init.name + "__cast"))
        converted += 1
    del g.initializer[:]
    g.initializer.extend(keep)
    nodes = list(g.node)
    del g.node[:]
    g.node.extend(casts + nodes)
    m.doc_string = ("MTG Discogs-EffNet (discogs-effnet-bsdynamic-1), weights stored as float16. "
                    "CC BY-NC-SA 4.0, https://essentia.upf.edu/models.html")
    onnx.checker.check_model(m)
    dst.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(m, str(dst))
    print(f"{dst.name}: 转了 {converted} 个权重，{src.stat().st_size / 1e6:.1f} MB → {dst.stat().st_size / 1e6:.1f} MB")


def export_json() -> None:
    meta = json.loads(LABELS_JSON.read_text(encoding="utf-8"))
    (OUT / "discogs400-labels.json").write_text(json.dumps(meta["classes"], ensure_ascii=False), encoding="utf-8")
    print(f"discogs400-labels.json: {len(meta['classes'])} 个风格")
    if HOUSE_NPZ.is_file():
        z = np.load(HOUSE_NPZ, allow_pickle=False)
        r = lambda a: [float(f"{x:.7g}") for x in np.asarray(a, dtype=np.float64).ravel()]
        W = np.asarray(z["W"])
        head = {"classes": [str(c) for c in z["classes"]], "dim": int(W.shape[1]),
                "W": r(W), "b": r(z["b"]), "mean": r(z["mean"]), "scale": r(z["scale"])}
        (OUT / "house_sub_head.json").write_text(json.dumps(head, separators=(",", ":")), encoding="utf-8")
        print(f"house_sub_head.json: {W.shape[0]} 类 × {W.shape[1]} 维")


def export_mel() -> None:
    """模型输入的 mel 滤波器组（TensorflowInputMusiCNN 里的 MelBands）。

    网页版用 JS 自己算 mel 频谱（比逐帧调用 essentia.js 快十几倍）：汉宁窗 → 512 点 FFT 幅度谱 →
    这组滤波器（对幅度的平方加权求和）→ log10(1 + 10000·x)。滤波器直接从 Essentia 里“探”出来：
    每次只给一个频点 1，输出就是这个频点在 96 个频带上的权重。和 Essentia 的结果最大差 7e-6。"""
    import essentia
    import essentia.standard as es
    essentia.log.infoActive = False
    mb = es.MelBands(inputSize=257, numberBands=96, sampleRate=16000, highFrequencyBound=8000,
                     warpingFormula="slaneyMel", weighting="linear", normalize="unit_tri")
    W = np.zeros((96, 257))
    for k in range(257):
        e = np.zeros(257, dtype=np.float32)
        e[k] = 1
        W[:, k] = mb(e)
    rows = []
    for b in range(96):
        idx = np.nonzero(W[b])[0]
        rows.append({"start": int(idx[0]), "w": [float(np.float32(x)) for x in W[b, idx[0]:idx[-1] + 1]]})
    (OUT / "musicnn-mel.json").write_text(json.dumps(rows, separators=(",", ":")), encoding="utf-8")
    print(f"musicnn-mel.json: 96 个频带，{sum(len(r['w']) for r in rows)} 个权重")


def check(paths: list[str]) -> None:
    """用 essentia 算出和本地完全一样的输入，对比原模型和网页版模型的输出。"""
    import os
    os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
    import essentia
    import essentia.standard as es
    import onnxruntime as ort
    essentia.log.infoActive = False
    essentia.log.warningActive = False

    a32 = ort.InferenceSession(str(SRC_ONNX), providers=["CPUExecutionProvider"])
    a16 = ort.InferenceSession(str(OUT_ONNX), providers=["CPUExecutionProvider"])
    labels = json.loads(LABELS_JSON.read_text(encoding="utf-8"))["classes"]
    mel = es.TensorflowInputMusiCNN()
    worst = 0.0
    for p in paths:
        audio = es.MonoLoader(filename=p, sampleRate=16000, resampleQuality=4)()
        # 和 TensorflowPredictEffnetDiscogs 内部一样：帧以 0 为中心开始（startFromZero=False）
        frames = np.array([mel(f) for f in es.FrameGenerator(audio, frameSize=512, hopSize=256,
                                                              startFromZero=False)], dtype=np.float32)
        n = 1 + (len(frames) - 128) // 62
        x = np.stack([frames[i * 62:i * 62 + 128] for i in range(n)])
        p32, e32 = a32.run(["activations", "embeddings"], {"melspectrogram": x})
        p16, e16 = a16.run(["activations", "embeddings"], {"melspectrogram": x})
        s32, s16 = p32.mean(0), p16.mean(0)
        d = float(np.abs(s32 - s16).max())
        worst = max(worst, d)
        top32 = [labels[i] for i in np.argsort(s32)[::-1][:8]]
        top16 = [labels[i] for i in np.argsort(s16)[::-1][:8]]
        print(f"{Path(p).name}: 片段 {n}，平均分最大差 {d:.5f}，单片段最大差 {float(np.abs(p32 - p16).max()):.4f}，"
              f"嵌入平均最大差 {float(np.abs(e32.mean(0) - e16.mean(0)).max()):.5f}，前 8 名{'相同' if top32 == top16 else '不同'}")
        if top32 != top16:
            print("   32:", top32, "\n   16:", top16)
    print(f"所有歌里平均分的最大差：{worst:.5f}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--f16", action="store_true", help="权重存成 16 位浮点（文件小一半，结果略有差别）")
    ap.add_argument("--check", nargs="*", default=None, help="生成后用这些歌对比和原模型的输出")
    args = ap.parse_args()
    if not SRC_ONNX.is_file():
        sys.exit(f"缺少 {SRC_ONNX}，从 https://essentia.upf.edu/models/feature-extractors/discogs-effnet/ 下载")
    if args.f16:
        to_f16(SRC_ONNX, OUT_ONNX)
    else:
        OUT.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(SRC_ONNX, OUT_ONNX)
        print(f"{OUT_ONNX.name}: 原样复制（{OUT_ONNX.stat().st_size / 1e6:.1f} MB）")
    export_json()
    export_mel()
    if args.check:
        check(args.check)


if __name__ == "__main__":
    main()
