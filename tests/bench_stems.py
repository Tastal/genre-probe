"""实测更细的分轨：耗时、显存、每一层占多少、加回去差多少。在 WSL 里运行：
   ~/.venvs/genre-probe/bin/python tests/bench_stems.py 输出目录 歌曲1 歌曲2 ...
每首歌的各层写成 FLAC 放到 输出目录/歌名/，可以直接听：old_ 开头是原来的 Demucs 四轨，new_ 开头是新模型。
new_ 四轨和程序里一样：模型六轨加起来和原曲差的那一点先按各轨大小分回去，new_other 包含吉他和钢琴。
注意鼓组各层（new_drums_*）是在分回去之前拆的，和程序里差一点点。"""
import json, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import numpy as np
import soundfile as sf
import torch
import julius
import essentia
import essentia.standard as es

essentia.log.infoActive = False
essentia.log.warningActive = False

import finestems as F


def load(path: str) -> torch.Tensor:
    audio, sr, *_ = es.AudioLoader(filename=path)()
    wav = torch.from_numpy(np.ascontiguousarray(audio.T, dtype=np.float32))
    if wav.shape[0] == 1:
        wav = wav.repeat(2, 1)
    if int(sr) != F.SR:
        wav = julius.resample_frac(wav, int(sr), F.SR)
    return wav


def describe(name: str, x: np.ndarray, mix_rms: float, loud: float) -> dict:
    fr = F.frame_rms(x)
    return {"name": name, "db": round(F.rms_db(x, mix_rms), 1),
            "active": round(float(np.mean(fr > loud * 10 ** (-40 / 20))), 2),
            "peak_db": round(20 * np.log10(max(float(fr.max()), 1e-9) / loud), 1)}


def main() -> None:
    out_root = Path(sys.argv[1])
    t0 = time.perf_counter()
    main_model, drum_model = F.Model("main", "cuda"), F.Model("drums", "cuda")
    print(f"载入两个模型 {time.perf_counter() - t0:.1f}s，显存 {torch.cuda.memory_allocated() / 2**30:.2f} GB", flush=True)
    from demucs.api import Separator
    demucs = Separator(model="htdemucs", device="cuda", shifts=1, overlap=0.25)

    for path in sys.argv[2:]:
        name = Path(path).stem[:40]
        out = out_root / name
        out.mkdir(parents=True, exist_ok=True)
        wav = load(path)
        dur = wav.shape[1] / F.SR
        mix = wav.numpy().T
        mix_rms = float(np.sqrt(np.mean(mix.astype(np.float64) ** 2)))
        loud = float(np.percentile(F.frame_rms(mix), 95))
        print(f"\n=== {name}（{dur:.0f}s）", flush=True)

        torch.cuda.reset_peak_memory_stats(); t = time.perf_counter()
        with torch.inference_mode():
            _, d = demucs.separate_tensor(wav, F.SR)
        t_demucs = time.perf_counter() - t
        d = {k: v.float().cpu().numpy().T for k, v in d.items()}
        print(f"htdemucs {t_demucs:.1f}s  " + "  ".join(f"{k} {F.rms_db(v, mix_rms):.1f}dB" for k, v in d.items()))

        torch.cuda.reset_peak_memory_stats(); t = time.perf_counter()
        stems = {k: v.numpy().T for k, v in main_model(wav).items()}
        t_main = time.perf_counter() - t
        vram_main = torch.cuda.max_memory_allocated() / 2**30
        resid = mix - sum(stems.values())
        print(f"主模型 {t_main:.1f}s，显存峰值 {vram_main:.1f} GB，加回去的差 {F.rms_db(resid, mix_rms):.1f}dB")
        rows = [describe(k, v, mix_rms, loud) for k, v in stems.items()]

        torch.cuda.reset_peak_memory_stats(); t = time.perf_counter()
        kit = {k: v.numpy().T for k, v in drum_model(torch.from_numpy(stems["drums"].T.copy())).items()}
        t_drums = time.perf_counter() - t
        vram_drums = torch.cuda.max_memory_allocated() / 2**30
        dr = float(np.sqrt(np.mean(stems["drums"].astype(np.float64) ** 2)))
        kit_resid = stems["drums"] - sum(kit.values())
        print(f"鼓组模型 {t_drums:.1f}s，显存峰值 {vram_drums:.1f} GB，鼓组各层加回去和鼓轨的差 {F.rms_db(kit_resid, dr):.1f}dB（相对鼓轨）")
        rows += [describe("drums/" + k, v, mix_rms, loud) for k, v in kit.items()]
        rows.append(describe("drums/(剩余)", kit_resid, mix_rms, loud))

        low, high = F.split_low_high(stems["bass"])
        rows += [describe("bass/sub", low, mix_rms, loud), describe("bass/mid", high, mix_rms, loud)]

        print("  层                  相对整首  有声比例  最响处")
        for r in rows:
            print(f"  {r['name']:18s} {r['db']:7.1f}dB {r['active']:7.0%} {r['peak_db']:7.1f}dB")

        peak = max(float(np.abs(v).max()) for v in [*stems.values(), *d.values()])
        scale = min(1.0, 0.999 / peak)
        add = F.share_leftover(resid, [stems["drums"], stems["bass"], stems["vocals"],
                                       stems["other"] + stems["guitar"] + stems["piano"]], "cuda")
        for k, a in zip(["drums", "bass", "vocals"], add):
            stems[k] = stems[k] + a
        stems["other"] = mix - stems["drums"] - stems["bass"] - stems["vocals"]
        for k, v in stems.items():
            sf.write(out / f"new_{k}.flac", v * scale, F.SR, subtype="PCM_16")
        for k, v in kit.items():
            sf.write(out / f"new_drums_{k}.flac", v * scale, F.SR, subtype="PCM_16")
        sf.write(out / "new_bass_sub.flac", low * scale, F.SR, subtype="PCM_16")
        sf.write(out / "new_bass_mid.flac", high * scale, F.SR, subtype="PCM_16")
        for k, v in d.items():
            sf.write(out / f"old_{k}.flac", v * scale, F.SR, subtype="PCM_16")
        (out / "bench.json").write_text(json.dumps({
            "duration": dur, "t_demucs": t_demucs, "t_main": t_main, "t_drums": t_drums,
            "vram_main": vram_main, "vram_drums": vram_drums, "layers": rows}, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
