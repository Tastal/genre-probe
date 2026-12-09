"""把歌拆成 鼓 / 贝斯 / 其他 / 人声 四轨，并找出最适合“逐层叠加”演示的 4 小节循环段（通常是 drop）。

有显卡而且 models/stems/ 里有权重时用更细的拆法（finestems.py）：四轨照旧，每一轨下面再按这首歌的实际情况
分出几层（底鼓、军鼓、镲片、超低频、钢琴……），这首歌里没有的层不出现。每一轨下面的几层加起来严格等于这一轨。
否则退回 Demucs htdemucs，只有四轨。设环境变量 GENRE_PROBE_STEMS=demucs 可以强制只用 Demucs。

Demucs 代码是 MIT 许可；权重页面（Hugging Face adefossez/HTDemucs）没有单独写许可，商用前需确认。
命令行用法：python separate.py 歌曲.mp3 输出目录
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
import soundfile as sf
import torch
import essentia
import essentia.standard as es

essentia.log.infoActive = False
essentia.log.warningActive = False

STEM_ORDER = ["drums", "bass", "other", "vocals"]
STEM_LABELS = {"drums": "鼓", "bass": "贝斯", "other": "其他（合成器、和声等）", "vocals": "人声"}
PEAK_POINTS = 1200
LOOP_BEATS = 16          # 4 小节（4/4 拍）
ACTIVE_RATIO = 0.08      # 循环段里音量低于最响那轨 8% 的，当作“这段没有这一轨”
FINE_ENGINE = "fine2"    # 细分拆法的代号。算法改了就换一个，旧缓存会自动重拆（fine2：差值按各轨大小分回去）
INFO_VERSION = 2        # stems.json 的格式版本：2 起每一轨可以带 children

# 细分层的名字。模型标的“钢琴”也会收进电钢琴、类似钢琴的合成器音色，所以写成“钢琴 / 键盘”。
CHILD_LABELS = {
    "drums.kick": "底鼓", "drums.snare": "军鼓 / 拍手", "drums.toms": "通鼓 / 打击乐",
    "drums.cymbals": "镲片", "drums.rest": "其余鼓声",
    "bass.sub": "超低频", "bass.mid": "中频贝斯",
    "other.guitar": "吉他", "other.piano": "钢琴 / 键盘", "other.synth": "合成器及其他",
}
# 一层要不要单独列出来（数值来自 app/backend/tests/bench_stems.py 在 8 首歌上的实测）：
QUIET_DB = -40.0         # 半秒一段，比整首歌较响处低 40 dB 以内才算“这半秒有声音”
MIN_ACTIVE = 0.05        # 有声音的时间至少占全曲 5%……
MIN_ACTIVE_SEC = 12.0    # ……或者累计至少 12 秒（比如只在过门出现的通鼓）
MIN_PEAK_DB = -30.0      # 而且最响的半秒不能比整首歌较响处低 30 dB 以上
MIN_REST_PEAK_DB = -20.0 # “其余”这一层是模型没归类的边角料，要更响才值得单独列出来
MIN_BAND_SHARE = 0.10    # 贝斯按频率分两半时，较弱的一半至少占 10% 能量，否则不分

_fine_models = None

_separator = None
_lock = threading.Lock()


class SeparationError(Exception):
    """给用户看的错误。"""


def _get_separator():
    global _separator
    if _separator is None:
        from demucs.api import Separator
        device = "cuda" if torch.cuda.is_available() else "cpu"
        _separator = Separator(model="htdemucs", device=device, shifts=1, overlap=0.25)
    return _separator


def fine_ready() -> bool:
    """能不能用更细的拆法。"""
    if os.environ.get("GENRE_PROBE_STEMS", "").lower() == "demucs" or not torch.cuda.is_available():
        return False
    import finestems
    return finestems.available()


def _get_fine():
    global _fine_models
    if _fine_models is None:
        import finestems
        _fine_models = (finestems.Model("main", "cuda"), finestems.Model("drums", "cuda"))
    return _fine_models


def warm_up() -> None:
    """启动时在后台把要用的模型先载入。"""
    with _lock:
        if fine_ready():
            try:
                _get_fine()
                return
            except Exception as e:  # noqa: BLE001
                print(f"  ! 细分轨模型载入失败（{type(e).__name__}: {e}），改用 Demucs", flush=True)
        _get_separator()


def wanted_engine() -> str:
    """现在应该用哪种拆法：细分（FINE_ENGINE）或 demucs（只有四轨）。缓存是另一种拆法拆的就要重拆。"""
    return FINE_ENGINE if fine_ready() else "demucs"


def device_label() -> str:
    if torch.cuda.is_available():
        return f"GPU（{torch.cuda.get_device_name(0)}）"
    return "CPU"


def _load_stereo(path: Path) -> tuple[torch.Tensor, int]:
    try:
        audio, sr, *_ = es.AudioLoader(filename=str(path))()
    except RuntimeError as e:
        raise SeparationError("无法解码这个文件。") from e
    wav = torch.from_numpy(np.ascontiguousarray(audio.T, dtype=np.float32))  # (2, 样本数)
    return wav, int(sr)


def _peaks(x: np.ndarray, points: int = PEAK_POINTS) -> np.ndarray:
    """把单声道波形压缩成 points 个峰值，用来画波形。"""
    if len(x) < points:
        x = np.pad(x, (0, points - len(x)))
    edges = np.linspace(0, len(x), points + 1).astype(int)[:-1]
    return np.maximum.reduceat(np.abs(x), edges)


def _beat_rms(x: np.ndarray, sr: int, beats: np.ndarray) -> np.ndarray:
    idx = np.clip((beats * sr).astype(int), 0, len(x))
    return np.array([np.sqrt(np.mean(x[a:b] ** 2)) if b > a else 0.0
                     for a, b in zip(idx[:-1], idx[1:])])


# 挑循环段时各轨“在场”的权重：鼓、贝斯、其他最重要，人声有更好、没有也行
PRESENCE_WEIGHTS = {"drums": 1.0, "bass": 1.0, "other": 1.0, "vocals": 0.25}


def find_loop(stems_mono: dict[str, np.ndarray], sr: int, beats: list[float]) -> dict:
    """在节拍网格上挑 16 拍作为循环段：
    要足够响（≥ 全曲最响段的 70%），鼓 / 贝斯 / 其他尽量都在场，并且最好是从较安静处突然变响（drop）。"""
    mix = sum(stems_mono.values())
    b = np.asarray(beats, dtype=float)
    duration = len(mix) / sr
    if len(b) < LOOP_BEATS + 2:
        # 节拍太少（很短或节奏不明显），退回到中间 8 秒
        start = max(0.0, duration / 2 - 4)
        return {"start": round(start, 3), "end": round(min(duration, start + 8), 3),
                "beats": 0, "start_beat": None, "fallback": True}

    kernel = np.ones(LOOP_BEATS) / LOOP_BEATS
    e = _beat_rms(mix, sr, b)                 # 每拍的音量
    win = np.convolve(e, kernel, "valid")     # win[i] = 从第 i 拍起 16 拍的平均音量
    loudest = max(float(win.max()), 1e-9)
    prev = np.array([e[max(0, i - LOOP_BEATS):i].mean() if i > 0 else win[0]
                     for i in range(len(win))])
    rise = (win - prev) / loudest

    presence = np.zeros_like(win)
    for name, weight in PRESENCE_WEIGHTS.items():
        if name not in stems_mono:
            continue
        w = np.convolve(_beat_rms(stems_mono[name], sr, b), kernel, "valid")
        if w.max() < 0.05 * loudest:          # 整首都几乎没有这一轨（比如纯音乐没有人声）
            continue
        presence += weight * np.minimum(1.0, w / w.max() / 0.5)

    score = presence + 0.5 * rise
    candidates = np.flatnonzero(win >= 0.7 * loudest)
    i = int(candidates[np.argmax(score[candidates])])
    return {"start": round(float(b[i]), 3), "end": round(float(b[i + LOOP_BEATS]), 3),
            "beats": LOOP_BEATS, "start_beat": i, "fallback": False}


def _split_demucs(wav: torch.Tensor, sr_in: int):
    sep = _get_separator()
    with torch.inference_mode():
        _, stems_t = sep.separate_tensor(wav, sr_in)
    stems = {name: stems_t[name].float().cpu().numpy().T for name in STEM_ORDER}  # (样本数, 2)
    return stems, {}, sep.samplerate, "Demucs htdemucs"


def _present(x: np.ndarray, loud: float) -> tuple[bool, dict]:
    """这一层在这首歌里算不算“有”。loud 是整首歌较响处的音量。"""
    import finestems as F
    fr = F.frame_rms(x)
    on = fr > loud * 10 ** (QUIET_DB / 20)
    active, peak_db = float(on.mean()), 20 * np.log10(max(float(fr.max()), 1e-9) / max(loud, 1e-9))
    ok = (active >= MIN_ACTIVE or on.sum() * 0.5 >= MIN_ACTIVE_SEC) and peak_db >= MIN_PEAK_DB
    return ok, {"active": round(active, 3), "peak_db": round(float(peak_db), 1)}


def _pick_children(parent: np.ndarray, candidates: list[tuple[str, np.ndarray]], rest_name: str,
                   loud: float) -> list[tuple[str, np.ndarray, dict]]:
    """从候选层里留下这首歌真有的；没留下的和模型没分干净的部分合成“其余”这一层。
    “其余”要是也小到听不出，就并进最响的那一层。留下的各层加起来严格等于 parent。"""
    shown = []
    for name, x in candidates:
        ok, stats = _present(x, loud)
        if ok:
            shown.append([name, x, stats])
    if not shown:
        return []
    rest = parent - sum(x for _, x, _ in shown)
    ok, stats = _present(rest, loud)
    if ok and stats["peak_db"] >= MIN_REST_PEAK_DB:
        shown.append([rest_name, rest, stats])
    else:
        top = max(shown, key=lambda c: float(np.mean(np.square(c[1], dtype=np.float64))))
        top[1] = top[1] + rest
    return [tuple(c) for c in shown] if len(shown) >= 2 else []


def _split_fine(wav: torch.Tensor, sr_in: int):
    import finestems as F
    import julius
    if sr_in != F.SR:
        wav = julius.resample_frac(wav, sr_in, F.SR)
    main, drum_model = _get_fine()
    six = {k: v.numpy().T for k, v in main(wav).items()}       # bass drums other vocals guitar piano
    mix = wav.numpy().T
    # 模型的六轨加起来和原曲差一点点。这点差按各轨在当时当频率的大小分回去（没人认领的归“其他”），
    # 不能全塞给“其他”：它轻的时候（比如 drop 里），鼓和贝斯留下的低频残留会盖过它。
    other = six["other"] + six["guitar"] + six["piano"]
    left = mix - sum(six.values())
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    add = F.share_leftover(left, [six["drums"], six["bass"], six["vocals"], other], dev)
    stems = {"drums": six["drums"] + add[0], "bass": six["bass"] + add[1], "vocals": six["vocals"] + add[2]}
    stems["other"] = mix - stems["drums"] - stems["bass"] - stems["vocals"]   # 四轨加起来严格等于原曲
    del other, left, add
    loud = float(np.percentile(F.frame_rms(mix), 95))

    children: dict[str, list] = {}
    kit = {k: v.numpy().T for k, v in drum_model(torch.from_numpy(np.ascontiguousarray(stems["drums"].T))).items()}
    # 电音里踩镲、叮叮镲、吊镲分开意义不大，合成“镲片”一层
    cymbals = kit["hh"] + kit["ride"] + kit["crash"]
    children["drums"] = _pick_children(stems["drums"], [("kick", kit["kick"]), ("snare", kit["snare"]),
                                                        ("toms", kit["toms"]), ("cymbals", cymbals)], "rest", loud)
    del kit, cymbals

    low, high = F.split_low_high(stems["bass"])
    e_low, e_high = (float(np.mean(np.square(x, dtype=np.float64))) for x in (low, high))
    if min(e_low, e_high) / max(e_low + e_high, 1e-12) >= MIN_BAND_SHARE and _present(stems["bass"], loud)[0]:
        children["bass"] = [("sub", low, _present(low, loud)[1]), ("mid", high, _present(high, loud)[1])]

    children["other"] = _pick_children(stems["other"], [("guitar", six["guitar"]), ("piano", six["piano"])],
                                       "synth", loud)
    return stems, {k: v for k, v in children.items() if v}, F.SR, "BS-Roformer-SW + MDX23C DrumSep"


def separate(path: str | Path, out_dir: str | Path, beats: list[float]) -> dict:
    """拆轨并写出 out_dir/{drums,bass,other,vocals}.flac（以及细分层 drums.kick.flac 等），返回播放器需要的信息。"""
    out_dir = Path(out_dir)
    with _lock:
        t0 = time.perf_counter()
        wav, sr_in = _load_stereo(Path(path))
        if wav.shape[1] < sr_in * 5:
            raise SeparationError("音频太短（不到 5 秒）。")
        result, engine, note = None, "demucs", ""
        if fine_ready():
            try:
                result = _split_fine(wav, sr_in)
                engine = FINE_ENGINE
            except Exception as e:  # noqa: BLE001  显存不够、权重损坏等，都退回四轨
                print(f"  ! 细分轨失败（{type(e).__name__}: {e}），改用 Demucs", flush=True)
                note = "这次没能细分，只有四轨。原因记在 server.log，再点一次分轨会重试。"
                torch.cuda.empty_cache()
        if result is None:
            result = _split_demucs(wav, sr_in)
        stems, children, sr, model_name = result
        del wav
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        t_sep = time.perf_counter() - t0

        # 所有轨用同一个系数防削波，保持相对音量不变
        peak = max(float(np.abs(a).max()) for a in stems.values())
        scale = min(1.0, 0.999 / peak) if peak > 0 else 1.0
        out_dir.mkdir(parents=True, exist_ok=True)
        for old in out_dir.glob("*.flac"):
            old.unlink()
        for name, a in stems.items():
            sf.write(out_dir / f"{name}.flac", a * scale, sr, subtype="PCM_16")
        child_info: dict[str, list] = {}
        for parent, items in children.items():
            for short, a, stats in items:
                full = f"{parent}.{short}"
                sf.write(out_dir / f"{full}.flac", np.clip(a * scale, -1, 1), sr, subtype="PCM_16")
                child_info.setdefault(parent, []).append(
                    {"name": full, "label": CHILD_LABELS[full], "file": f"{full}.flac", **stats})
        del children

        mono = {name: a.mean(axis=1) * scale for name, a in stems.items()}
        mix = sum(mono.values())
        loop = find_loop(mono, sr, beats)

        a0, a1 = int(loop["start"] * sr), int(loop["end"] * sr)
        loop_rms = {n: float(np.sqrt(np.mean(m[a0:a1] ** 2))) if a1 > a0 else 0.0
                    for n, m in mono.items()}
        loudest = max(loop_rms.values()) or 1.0

        raw_peaks = {n: _peaks(m) for n, m in mono.items()}
        peak_max = max(float(p.max()) for p in raw_peaks.values()) or 1.0

        stems_info = [{
            "name": n,
            "label": STEM_LABELS[n],
            "file": f"{n}.flac",
            "peaks": np.round(raw_peaks[n] / peak_max, 3).tolist(),
            "loop_level": round(loop_rms[n] / loudest, 3),
            "active_in_loop": loop_rms[n] / loudest >= ACTIVE_RATIO,
            "children": child_info.get(n, []),
        } for n in STEM_ORDER]

        return {
            "samplerate": sr,
            "duration_sec": round(len(mix) / sr, 3),
            "stems": stems_info,
            "loop": loop,
            "beats": [round(float(x), 3) for x in beats],
            "device": device_label(),
            "separate_sec": round(t_sep, 1),
            "elapsed_sec": round(time.perf_counter() - t0, 1),
            "model": model_name,
            "engine": engine,
            "note": note,
            "version": INFO_VERSION,
        }


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(1)
    src, out = sys.argv[1], sys.argv[2]
    audio44 = es.MonoLoader(filename=src, sampleRate=44100)()
    bpm, beat_ticks, *_ = es.RhythmExtractor2013(method="multifeature")(audio44)
    info = separate(src, out, list(beat_ticks))
    for s in info["stems"]:
        s["peaks"] = f"<{len(s['peaks'])} 点>"
        s["children"] = [f"{c['label']}（有声 {c['active']:.0%}，最响 {c['peak_db']} dB）" for c in s["children"]]
    info["beats"] = f"<{len(info['beats'])} 拍>"
    print(json.dumps(info, ensure_ascii=False, indent=1))
