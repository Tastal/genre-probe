"""给已经拆过轨的一首歌，从“其他”层里再分出一件乐器（默认萨克斯），做视频用，一次性跑。

用的是 ZFTurbo 发布的 MVSep Mega 53 轨模型（BS-Roformer，Music-Source-Separation-Training v1.0.21），
权重放在 app/backend/models/stems/mega53/。这个模型要 16 GB 以上显存，所以没接进网站，只在这里手动跑。

做法：
1. 用 53 轨模型对原曲跑一遍，只留下要用的几轨（萨克斯、合成器、键盘……）。
2. 网站之前拆好的“其他”层不动，按“这个时刻、这个频率上萨克斯和其余乐器谁更响”把它分成两份：
   萨克斯 / 合成器及其他。两份加起来严格等于原来的“其他”，所以整首歌的各层加起来仍然等于原曲。
3. 两份写回这首歌的缓存，当作“其他”层的细分层（网站里点“细分”就能单独听），
   同时另存一份到 video/projects/ 方便用别的播放器听或拿去剪视频。

用法（在 WSL 里，项目根目录下）：
    ~/.venvs/genre-probe/bin/python video/tools/extra_stems.py <track_id> [乐器名，默认 saxophone] [显示名，默认 萨克斯] [另存文件夹名]
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

ROOT = Path(__file__).resolve().parents[2]      # 项目根目录
sys.path.insert(0, str(ROOT / "app" / "backend"))

import finestems as F  # noqa: E402
import separate as S  # noqa: E402

MEGA = {
    "ckpt": "mega53/mvsep_mega_model_bs_roformer_53_stems_v1.ckpt",
    "cfg": "mega53/mvsep_mega_model_bs_roformer_53_stems.yaml",
    "sha256": "c62820893bbf86d4e734f966bd142d9157cfc8bb8e79e9d8f9ea553f3ff3519f",
}
# 和“其他”层有关的旋律乐器。目标乐器以外的这些合起来当“其余乐器”，用来和目标比谁更响。
# 53 轨模型的轨道有重叠（比如 wind / woodwind 都包含萨克斯），所以这两轨只用来看数，不参与比较。
MELODIC = ["saxophone", "synth", "keys", "piano", "digital-piano", "organ", "electric-guitar", "guitar",
           "acoustic-guitar", "strings", "brass", "trumpet", "flute", "wind", "woodwind"]
OVERLAPS_SAX = {"wind", "woodwind"}
REPORT_ALSO = ["vocal", "drums", "bass"]
CACHE = Path.home() / ".cache" / "genre-probe" / "tracks"
OUT_ROOT = ROOT / "video" / "projects"


@torch.inference_mode()
def demix(net, names: list[str], keep: list[str], mix: torch.Tensor, chunk: int, overlap: int) -> dict:
    """和 finestems.Model.__call__ 一样的切块叠加，只是只保留 keep 里的轨道，省显存。"""
    idx = [names.index(k) for k in keep]
    C, step = chunk, chunk // overlap
    fade, border = C // 10, C - step
    n = mix.shape[1]
    x = torch.nn.functional.pad(mix.cuda()[None], (border, border), mode="reflect")[0]
    total = x.shape[1]
    win = torch.ones(C, device="cuda")
    win[:fade] = torch.linspace(0, 1, fade, device="cuda")
    win[-fade:] = torch.linspace(1, 0, fade, device="cuda")
    out = torch.zeros(len(idx), 2, total, device="cuda")
    weight = torch.zeros(total, device="cuda")
    starts = list(range(0, total, step))
    t0 = time.time()
    for j, i in enumerate(starts):
        part = x[:, i:i + C]
        length = part.shape[1]
        if length < C:
            mode = "reflect" if length > C // 2 + 1 else "constant"
            part = torch.nn.functional.pad(part[None], (0, C - length), mode=mode)[0]
        with torch.autocast("cuda"):
            y = net(part[None]).float()[0][idx]          # (保留的轨, 2, C)
        w = win.clone()
        if i == 0:
            w[:fade] = 1
        if i + C >= total:
            w[-fade:] = 1
        out[..., i:i + length] += y[..., :length] * w[:length]
        weight[i:i + length] += w[:length]
        if j % 10 == 0:
            print(f"  块 {j + 1}/{len(starts)}，{time.time() - t0:.0f} 秒", flush=True)
    out = torch.nan_to_num(out / weight.clamp_min(1e-8))[..., border:border + n]
    return {k: out[m].cpu().numpy().T for m, k in enumerate(keep)}   # 每轨 (样本数, 2)


def spans(on: np.ndarray, frame_sec: float = 0.5, min_gap: float = 2.0, min_len: float = 2.0) -> list[str]:
    """把逐帧的“有/没有”变成几段时间，比如 1:02–1:30。"""
    out, start, last = [], None, None
    for k, v in enumerate(on):
        t = k * frame_sec
        if v:
            if start is None:
                start = t
            elif t - last > min_gap:
                if last - start >= min_len:
                    out.append((start, last))
                start = t
            last = t
    if start is not None and last - start >= min_len:
        out.append((start, last))
    fmt = lambda s: f"{int(s // 60)}:{int(s % 60):02d}"
    return [f"{fmt(a)}–{fmt(b + frame_sec)}" for a, b in out]


def main() -> None:
    track_id = sys.argv[1]
    target = sys.argv[2] if len(sys.argv) > 2 else "saxophone"
    label = sys.argv[3] if len(sys.argv) > 3 else "萨克斯"
    track_dir = CACHE / track_id
    info_path = track_dir / "stems.json"
    info = json.loads(info_path.read_text(encoding="utf-8"))
    source = next(p for p in track_dir.iterdir() if p.name.startswith("source."))

    wav, sr = S._load_stereo(source)
    if sr != F.SR:
        import julius
        wav = julius.resample_frac(wav, sr, F.SR)
    mix = wav.numpy().T
    other, other_sr = sf.read(track_dir / "stems" / "other.flac", dtype="float32", always_2d=True)
    assert other_sr == F.SR, other_sr
    n = min(len(mix), len(other))
    mix, other, wav = mix[:n], other[:n], wav[:, :n]

    print("载入 53 轨模型……", flush=True)
    from vendor.msst.bs_roformer import BSRoformer
    cfg = F.load_cfg(MEGA["cfg"])
    net = BSRoformer(**dict(cfg.model))
    net.load_state_dict(F._load_state(MEGA))
    net = net.eval().cuda()
    names = list(cfg.training.instruments)
    keep = [k for k in MELODIC + REPORT_ALSO if k in names]
    if target not in keep:
        keep.insert(0, target)

    t0 = time.time()
    est = demix(net, names, keep, wav, int(cfg.audio.chunk_size), int(cfg.inference.num_overlap))
    del net
    torch.cuda.empty_cache()
    print(f"分离用时 {time.time() - t0:.0f} 秒", flush=True)

    loud = float(np.percentile(F.frame_rms(mix), 95))
    print("\n53 轨模型各轨（相对全曲较响处的音量）：")
    for k in keep:
        ok, st = S._present(est[k], loud)
        print(f"  {k:16s} 有声 {st['active']:.0%}  最响 {st['peak_db']:6.1f} dB  {'有' if ok else '—'}")

    rest = sum(est[k] for k in MELODIC if k in est and k != target and not (target == "saxophone" and k in OVERLAPS_SAX))
    tgt_part, rest_part = F.share_leftover(other, [est[target], rest], "cuda")

    children = []
    out_dir = OUT_ROOT / (sys.argv[4] if len(sys.argv) > 4 else track_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, lab, x in ((f"other.{target}", label, tgt_part), ("other.synth", "合成器及其他", rest_part)):
        ok, st = S._present(x, loud)
        sf.write(track_dir / "stems" / f"{name}.flac", x, F.SR, subtype="PCM_24")
        sf.write(out_dir / f"{lab.replace(' / ', '、')}（从“其他”里分出）.flac", x, F.SR, subtype="PCM_24")
        children.append({"name": name, "label": lab, "file": f"{name}.flac", **st})
        print(f"\n{lab}：有声 {st['active']:.0%}，最响 {st['peak_db']} dB")
    sf.write(out_dir / f"{label}（53轨模型直出）.flac", est[target], F.SR, subtype="PCM_24")

    on = F.frame_rms(tgt_part) > loud * 10 ** (S.QUIET_DB / 20)
    print(f"{label}出现的时间段：{'，'.join(spans(on)) or '（几乎没有）'}")

    for s in info["stems"]:
        if s["name"] == "other":
            s["children"] = children
    info_path.write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
    print(f"\n已写回缓存（网站里“其他”层点“细分”可单独听），另存一份在：{out_dir}")


if __name__ == "__main__":
    main()
