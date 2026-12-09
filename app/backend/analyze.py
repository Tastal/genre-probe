"""曲风探针 第一版：曲风概率（Discogs-400 里的电子类风格）+ BPM + 调性。

模型：MTG Essentia Discogs-EffNet + genre_discogs400 分类头。
许可：CC BY-NC-SA 4.0，仅限非商用（商用需向 MTG-UPF 申请授权）。

命令行用法：python analyze.py 歌曲.mp3 [更多文件...]
"""
from __future__ import annotations

import os

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

import json
import sys
import threading
import time
from pathlib import Path

import numpy as np
import essentia
import essentia.standard as es

essentia.log.infoActive = False
essentia.log.warningActive = False

HERE = Path(__file__).resolve().parent
MODELS = HERE / "models"
EMBEDDING_PB = MODELS / "discogs-effnet-bs64-1.pb"
HEAD_PB = MODELS / "genre_discogs400-discogs-effnet-1.pb"
HEAD_JSON = MODELS / "genre_discogs400-discogs-effnet-1.json"
HOUSE_HEAD = MODELS / "house_sub_head.npz"   # 自己训练的 House 子风格分类头（training/scripts/train_house_head.py），没有这个文件就不出这一项

# analysis.json 的版本。分析逻辑改了就加一，服务会把旧缓存重新分析一遍。2：加了 House 子风格
ANALYSIS_VERSION = 2

# House 子风格（实验性）：只在大类判为 House 时给出；最高一项低于这个概率就标“拿不准”
HOUSE_SUB_MIN_PROB = 0.5
HOUSE_SUB_NAMES = {"bass_house": "Bass House", "bigroom": "Big Room", "deep_house": "Deep House",
                   "future_house": "Future House", "future_rave": "Future Rave",
                   "progressive_house": "Progressive House", "slap_house": "Slap House",
                   "techno": "Tech House"}   # 数据集里这个文件夹叫 techno，论文和曲目本身都是 Tech House

# Discogs 把这两个电音相关风格归在 Hip Hop 下，这里也算进电音
EXTRA_EDM = {"Hip Hop---Trap": "Trap", "Hip Hop---Bass Music": "Bass Music"}

# 电子类风格 → 大类。没列到的电子类风格自动归入「实验 / 其他」。
GROUPS: list[tuple[str, str, list[str]]] = [
    ("house", "House", [
        "House", "Deep House", "Tech House", "Progressive House", "Electro House",
        "Acid House", "Garage House", "Ghetto House", "Hip-House", "Italo House",
        "Tribal House", "Tropical House"]),
    ("techno", "Techno", [
        "Techno", "Hard Techno", "Minimal Techno", "Minimal", "Deep Techno",
        "Dub Techno", "Acid", "Schranz", "Bleep"]),
    ("trance", "Trance", [
        "Trance", "Progressive Trance", "Psy-Trance", "Goa Trance", "Hard Trance",
        "Tech Trance"]),
    ("bass", "Bass（Dubstep / Trap）", ["Dubstep", "Halftime", "Trap", "Bass Music"]),
    ("dnb", "Drum & Bass / Breaks", [
        "Drum n Bass", "Jungle", "Breakbeat", "Breaks", "Progressive Breaks",
        "Big Beat", "Broken Beat", "Breakcore", "Juke"]),
    ("hard", "Hard Dance（Hardstyle / Hardcore）", [
        "Hardstyle", "Hardcore", "Gabber", "Happy Hardcore", "Jumpstyle",
        "Speedcore", "Makina", "Donk", "Hard House"]),
    ("ukg", "UK Garage / Bassline", ["UK Garage", "Speed Garage", "Bassline", "Grime"]),
    ("dance", "流行舞曲 / Disco", [
        "Dance-pop", "Eurodance", "Euro House", "Hands Up", "Italodance", "Eurobeat",
        "Hi NRG", "Euro-Disco", "Italo-Disco", "Disco", "Nu-Disco", "Disco Polo",
        "Freestyle", "Latin"]),
    ("synth", "Electro / Synth", [
        "Electro", "Electroclash", "Synth-pop", "Synthwave", "Darkwave", "New Wave",
        "EBM", "New Beat", "Chiptune", "Vaporwave", "Industrial"]),
    ("chill", "氛围 / 慢板", [
        "Ambient", "Dark Ambient", "Downtempo", "Chillwave", "Trip Hop", "Future Jazz",
        "Acid Jazz", "New Age", "Berlin-School", "Dub", "Illbient", "Modern Classical",
        "Dungeon Synth"]),
    ("other", "实验 / 其他", []),
]

NOISE_FLOOR = 0.02  # 低于这个分数的风格当作噪声，不计入大类占比

PITCH_CLASS = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5,
               "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10,
               "B": 11}
CAMELOT_MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"]
CAMELOT_MINOR = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"]

ENCRYPTED_SUFFIXES = {".ncm", ".kgm", ".kgma", ".vpr", ".qmc0", ".qmc3", ".qmcflac",
                      ".qmcogg", ".mflac", ".mgg", ".kwm", ".uc"}


class AnalysisError(Exception):
    """给用户看的错误。"""


class _Models:
    def __init__(self) -> None:
        meta = json.loads(HEAD_JSON.read_text(encoding="utf-8"))
        self.labels: list[str] = meta["classes"]
        self.embedder = es.TensorflowPredictEffnetDiscogs(
            graphFilename=str(EMBEDDING_PB), output="PartitionedCall:1")
        self.head = es.TensorflowPredict2D(
            graphFilename=str(HEAD_PB), input="serving_default_model_Placeholder",
            output="PartitionedCall:0")
        self.rhythm = es.RhythmExtractor2013(method="multifeature")
        # 原来是 edma。换成 braw 后「主音对、大小调判反」明显变少（training/scripts/key_profiles.py）：
        # GiantSteps+ 上 8.7% → 3.2%，Beatport EDM Key 上 24.7% → 13.5%；完全判对的比例基本持平或更高。
        # 想换回去把 braw 改成 edma 即可。
        self.key = es.KeyExtractor(profileType="braw")

        self.house = None
        if HOUSE_HEAD.is_file():
            z = np.load(HOUSE_HEAD, allow_pickle=False)
            self.house = {k: z[k] for k in ("classes", "W", "b", "mean", "scale")}

        style_to_group: dict[str, str] = {}
        for gid, _, styles in GROUPS:
            for s in styles:
                style_to_group[s] = gid
        # 每个标签下标 → (显示名, 大类 id)，只保留电音相关标签
        self.edm: dict[int, tuple[str, str]] = {}
        for i, label in enumerate(self.labels):
            if label.startswith("Electronic---"):
                name = label.split("---", 1)[1]
            elif label in EXTRA_EDM:
                name = EXTRA_EDM[label]
            else:
                continue
            self.edm[i] = (name, style_to_group.get(name, "other"))


_models: _Models | None = None
_lock = threading.Lock()


def _get_models() -> _Models:
    global _models
    if _models is None:
        _models = _Models()
    return _models


def _parent(label: str) -> str:
    return label.split("---", 1)[0]


def _load(path: str, sr: int) -> np.ndarray:
    try:
        return es.MonoLoader(filename=path, sampleRate=sr, resampleQuality=4)()
    except RuntimeError as e:
        raise AnalysisError("无法解码这个文件。请确认它是普通音频格式，而不是加密文件。") from e


def _camelot(key: str, scale: str) -> str | None:
    pc = PITCH_CLASS.get(key)
    if pc is None:
        return None
    return (CAMELOT_MINOR if scale == "minor" else CAMELOT_MAJOR)[pc]


def _bpm_confidence(conf: float) -> str:
    # RhythmExtractor2013 multifeature 的置信度范围 0–5.32，官方建议 >3.5 为很可靠
    if conf >= 3.5:
        return "高"
    if conf >= 1.5:
        return "中"
    return "低"


def analyze(path: str, top_styles: int = 8) -> dict:
    suffix = Path(path).suffix.lower()
    if suffix in ENCRYPTED_SUFFIXES:
        raise AnalysisError(f"{suffix} 是音乐平台的加密格式，无法分析。请用 MP3 / FLAC / WAV / M4A 等普通格式。")

    with _lock:
        m = _get_models()
        t0 = time.perf_counter()

        audio16 = _load(path, 16000)
        duration = len(audio16) / 16000.0
        if duration < 5:
            raise AnalysisError("音频太短（不到 5 秒），无法判断曲风。")

        embeddings = m.embedder(audio16)
        embeddings = np.asarray(embeddings)
        preds = np.asarray(m.head(embeddings))  # (片段数, 400)
        scores = preds.mean(axis=0)
        emb_mean = embeddings.mean(axis=0)

        audio44 = _load(path, 44100)
        bpm, beat_ticks, bpm_conf, _, _ = m.rhythm(audio44)
        key, scale, key_strength = m.key(audio44)
        elapsed = time.perf_counter() - t0

    # 1) 是不是电子乐：看全部风格里分数最高的 20 个，各大类（Discogs 一级分类）占多少
    top_all = np.argsort(scores)[::-1][:20]
    parent_mass: dict[str, float] = {}
    for i in top_all:
        label = m.labels[i]
        parent = "Electronic" if i in m.edm else _parent(label)
        parent_mass[parent] = parent_mass.get(parent, 0.0) + float(scores[i])
    total_top = sum(parent_mass.values()) or 1.0
    parents = sorted(({"name": k, "share": v / total_top} for k, v in parent_mass.items()),
                     key=lambda d: d["share"], reverse=True)
    electronic_share = parent_mass.get("Electronic", 0.0) / total_top

    # 2) 电音大类占比：成员风格分数相加（去掉噪声），再在大类之间归一化
    group_names = {gid: name for gid, name, _ in GROUPS}
    group_mass = {gid: 0.0 for gid, _, _ in GROUPS}
    for i, (_name, gid) in m.edm.items():
        s = float(scores[i])
        if s >= NOISE_FLOOR:
            group_mass[gid] += s
    total_group = sum(group_mass.values())
    groups = []
    if total_group > 0:
        groups = sorted(({"id": gid, "name": group_names[gid], "share": v / total_group}
                         for gid, v in group_mass.items() if v > 0),
                        key=lambda d: d["share"], reverse=True)

    # 3) 细分风格：模型对每个风格单独打的分（0–1，多标签，加起来不等于 1）
    edm_sorted = sorted(m.edm.items(), key=lambda kv: scores[kv[0]], reverse=True)
    styles = [{"name": name, "group": gid, "group_name": group_names[gid],
               "score": float(scores[i])}
              for i, (name, gid) in edm_sorted[:top_styles]]

    verdict = None
    if groups:
        top = groups[0]
        if top["share"] >= 0.6:
            level = "明确"
        elif top["share"] >= 0.35:
            level = "偏向"
        else:
            level = "混合"
        verdict = {"group": top["name"], "level": level}

    house_sub = None
    if m.house is not None and groups and groups[0]["id"] == "house":
        h = m.house
        logits = h["W"] @ ((emb_mean - h["mean"]) / h["scale"]) + h["b"]
        p = np.exp(logits - logits.max())
        p /= p.sum()
        order = np.argsort(p)[::-1][:3]
        house_sub = {"items": [{"name": HOUSE_SUB_NAMES.get(str(h["classes"][i]), str(h["classes"][i])),
                                "prob": float(p[i])} for i in order],
                     "confident": bool(p[order[0]] >= HOUSE_SUB_MIN_PROB)}

    return {
        "version": ANALYSIS_VERSION,
        "house_sub": house_sub,
        "duration_sec": round(duration, 1),
        "electronic_share": electronic_share,
        "parents": parents[:4],
        "verdict": verdict,
        "groups": groups,
        "styles": styles,
        "bpm": {
            "value": round(float(bpm), 1),
            "confidence": _bpm_confidence(float(bpm_conf)),
            "confidence_raw": round(float(bpm_conf), 2),
            "half": round(float(bpm) / 2, 1),
            "double": round(float(bpm) * 2, 1),
        },
        "key": {
            "key": key,
            "scale": scale,
            "camelot": _camelot(key, scale),
            "strength": round(float(key_strength), 2),
        },
        "elapsed_sec": round(elapsed, 1),
        "model": "Essentia Discogs-EffNet / genre_discogs400（CC BY-NC-SA 4.0）",
        "_beats": [round(float(x), 3) for x in beat_ticks],  # 内部用：拆轨时找循环段
    }


def _print_report(path: str, r: dict) -> None:
    print(f"\n== {Path(path).name}  ({r['duration_sec']} 秒，分析用时 {r['elapsed_sec']} 秒)")
    print(f"电子乐占比：{r['electronic_share']:.0%}   " +
          "  ".join(f"{p['name']} {p['share']:.0%}" for p in r["parents"]))
    if r["verdict"]:
        print(f"判断：{r['verdict']['level']} → {r['verdict']['group']}")
    for g in r["groups"][:5]:
        print(f"  大类 {g['name']:<34} {g['share']:6.1%}")
    for s in r["styles"]:
        print(f"  风格 {s['name']:<24} {s['score']:6.1%}   [{s['group_name']}]")
    if r.get("house_sub"):
        hs = r["house_sub"]
        print("  House 子风格（实验性" + ("" if hs["confident"] else "，拿不准") + "）：" +
              "  ".join(f"{x['name']} {x['prob']:.0%}" for x in hs["items"]))
    b, k = r["bpm"], r["key"]
    print(f"BPM {b['value']}（可信度{b['confidence']}，半速 {b['half']} / 倍速 {b['double']}）")
    print(f"调性 {k['key']} {k['scale']}  Camelot {k['camelot']}  强度 {k['strength']}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    for p in sys.argv[1:]:
        try:
            _print_report(p, analyze(p))
        except AnalysisError as e:
            print(f"\n== {Path(p).name}\n错误：{e}")
