"""更细的分轨用到的两个模型和几个小工具。

- 主模型 BS-Roformer-SW：一次分出 贝斯 / 鼓 / 其他 / 人声 / 吉他 / 钢琴 六轨。
  权重是社区模型，原作者没有写许可（Hugging Face 上标的是 unknown），只适合自己用。
- 鼓组模型 MDX23C DrumSep（aufr33 & jarredou）：把鼓轨再分成 底鼓 / 军鼓 / 通鼓 / 踩镲 / 叮叮镲 / 吊镲。
  Intel 的镜像页写的许可是 CC BY-NC-SA 4.0（非商用）。
- 模型定义来自 ZFTurbo/Music-Source-Separation-Training（MIT），放在 vendor/msst/。

权重文件放在 models/stems/，由 setup_wsl.sh 下载。
"""
from __future__ import annotations

import hashlib
from pathlib import Path

import numpy as np
import torch
import yaml

MODELS_DIR = Path(__file__).resolve().parent / "models" / "stems"
SR = 44100

MAIN = {
    "ckpt": "BS-Rofo-SW-Fixed.ckpt", "cfg": "BS-Rofo-SW-Fixed.yaml",
    "sha256": "24e7d35ee9c64415673d3fd33e06a67cac2c103c5df6267ba1576459c775916e",
}
DRUMS = {
    "ckpt": "MDX23C-DrumSep-aufr33-jarredou.ckpt", "cfg": "config_drumsep_mdx23c.yaml",
    "sha256": "d2a4aa53eb584d21eead358a4e66d1882ad182911be018f052b5da73be9096d0",
}


class _Cfg(dict):
    """让 cfg.model.dim 这样的写法能用（模型定义文件是这么读配置的）。"""
    __getattr__ = dict.get


def _wrap(x):
    if isinstance(x, dict):
        return _Cfg({k: _wrap(v) for k, v in x.items()})
    if isinstance(x, list):
        return [_wrap(v) for v in x]
    return x


class _Loader(yaml.SafeLoader):
    """安全加载器，只额外认识配置里用到的 !!python/tuple。"""


_Loader.add_constructor("tag:yaml.org,2002:python/tuple",
                        lambda loader, node: tuple(loader.construct_sequence(node)))


def load_cfg(name: str) -> _Cfg:
    return _wrap(yaml.load((MODELS_DIR / name).read_text(encoding="utf-8"), Loader=_Loader))


def available() -> bool:
    return all((MODELS_DIR / m[k]).is_file() for m in (MAIN, DRUMS) for k in ("ckpt", "cfg"))


def _check(spec: dict) -> None:
    """权重是从镜像下载的，第一次用之前核对一次校验值，结果记在旁边的 .ok 文件里。"""
    ckpt = MODELS_DIR / spec["ckpt"]
    mark = ckpt.with_suffix(".ok")
    if mark.is_file() and mark.read_text() == spec["sha256"]:
        return
    h = hashlib.sha256()
    with open(ckpt, "rb") as f:
        for block in iter(lambda: f.read(1 << 22), b""):
            h.update(block)
    if h.hexdigest() != spec["sha256"]:
        raise RuntimeError(f"{ckpt.name} 的校验值不对，文件可能没下载完整，请删掉后重新运行 setup_wsl.sh。")
    mark.write_text(spec["sha256"])


def _load_state(spec: dict) -> dict:
    _check(spec)
    state = torch.load(MODELS_DIR / spec["ckpt"], map_location="cpu", weights_only=True)
    for key in ("state_dict", "state", "model"):
        if isinstance(state, dict) and key in state and isinstance(state[key], dict):
            state = state[key]
    return state


class Model:
    """包一层：模型本体 + 它的轨道名 + 切块参数。"""

    def __init__(self, kind: str, device: str):
        spec = MAIN if kind == "main" else DRUMS
        cfg = load_cfg(spec["cfg"])
        if kind == "main":
            from vendor.msst.bs_roformer import BSRoformer
            net = BSRoformer(**dict(cfg.model))
        else:
            from vendor.msst.mdx23c_tfc_tdf_v3 import TFC_TDF_net
            net = TFC_TDF_net(cfg)
        net.load_state_dict(_load_state(spec))
        self.net = net.eval().to(device)
        self.device = device
        self.names: list[str] = list(cfg.training.instruments)
        self.chunk: int = int(cfg.audio.chunk_size)
        self.overlap: int = int(cfg.inference.num_overlap)
        self.batch = 1 if kind == "main" else 4

    @torch.inference_mode()
    def __call__(self, mix: torch.Tensor) -> dict[str, torch.Tensor]:
        """mix: (2, 样本数)，44.1 kHz。返回 {轨道名: (2, 样本数)}，都在 CPU 上。
        做法和原仓库的 demix 一样：切成有重叠的块，逐块过模型，块的两头淡入淡出后叠回去。"""
        C, step = self.chunk, self.chunk // self.overlap
        fade, border = C // 10, C - step
        n = mix.shape[1]
        x = mix.to(self.device)
        padded = n > 2 * border and border > 0
        if padded:
            x = torch.nn.functional.pad(x[None], (border, border), mode="reflect")[0]
        total = x.shape[1]
        win = torch.ones(C, device=self.device)
        win[:fade] = torch.linspace(0, 1, fade, device=self.device)
        win[-fade:] = torch.linspace(1, 0, fade, device=self.device)
        out = torch.zeros(len(self.names), 2, total, device=self.device)
        weight = torch.zeros(total, device=self.device)

        starts = list(range(0, total, step))
        for b0 in range(0, len(starts), self.batch):
            group = starts[b0:b0 + self.batch]
            parts, lens = [], []
            for i in group:
                part = x[:, i:i + C]
                lens.append(part.shape[1])
                if part.shape[1] < C:
                    mode = "reflect" if part.shape[1] > C // 2 + 1 else "constant"
                    part = torch.nn.functional.pad(part[None], (0, C - part.shape[1]), mode=mode)[0]
                parts.append(part)
            with torch.autocast("cuda", enabled=self.device == "cuda"):
                y = self.net(torch.stack(parts)).float()        # (批, 轨, 2, C)
            for i, length, yi in zip(group, lens, y):
                w = win.clone()
                if i == 0:
                    w[:fade] = 1
                if i + C >= total:
                    w[-fade:] = 1
                out[..., i:i + length] += yi[..., :length] * w[:length]
                weight[i:i + length] += w[:length]
        out = torch.nan_to_num(out / weight.clamp_min(1e-8))
        if padded:
            out = out[..., border:border + n]
        return {name: out[k].cpu() for k, name in enumerate(self.names)}


def split_low_high(x: np.ndarray, lo: float = 80.0, hi: float = 140.0) -> tuple[np.ndarray, np.ndarray]:
    """按频率把一轨分成低频和其余两部分（lo–hi Hz 之间平滑过渡）。两部分相加严格等于原来的。
    x: (样本数, 2)。"""
    X = np.fft.rfft(x, axis=0)
    f = np.fft.rfftfreq(x.shape[0], 1 / SR)
    t = np.clip((np.log(np.maximum(f, 1e-6)) - np.log(lo)) / (np.log(hi) - np.log(lo)), 0, 1)
    keep_low = (0.5 + 0.5 * np.cos(np.pi * t))[:, None]
    low = np.fft.irfft(X * keep_low, n=x.shape[0], axis=0).astype(np.float32)
    return low, x - low


def share_leftover(left: np.ndarray, stems: list[np.ndarray], device: str = "cpu") -> list[np.ndarray]:
    """模型分出的几轨加起来和原曲差一点点（left）。把这点差按“这个时刻、这个频率上哪一轨更响”分给各轨，
    返回每一轨该加上的那一份（顺序同 stems）。最后一轨拿剩下的全部，所以几份加起来严格等于 left。
    left 和每个 stem 都是 (样本数, 2)。"""
    n_fft, hop = 2048, 512
    win = torch.hann_window(n_fft, device=device)

    def stft(x: np.ndarray, ch: int) -> torch.Tensor:
        return torch.stft(torch.from_numpy(np.ascontiguousarray(x[:, ch])).to(device), n_fft, hop, window=win,
                          return_complex=True)

    parts = [np.zeros_like(left) for _ in stems]
    for ch in range(left.shape[1]):
        power = [stft(s, ch).abs().square() for s in stems]
        total = sum(power) + 1e-10
        L = stft(left, ch)
        for k in range(len(stems) - 1):
            y = torch.istft(L * (power[k] / total), n_fft, hop, window=win, length=left.shape[0])
            parts[k][:, ch] = y.cpu().numpy()
        del power, total, L
    parts[-1] = left - sum(parts[:-1])
    return parts


def rms_db(x: np.ndarray, ref: float) -> float:
    r = float(np.sqrt(np.mean(np.square(x, dtype=np.float64))))
    return 20 * np.log10(max(r, 1e-9) / max(ref, 1e-9))


def frame_rms(x: np.ndarray, frame: int = SR // 2) -> np.ndarray:
    """每半秒一段的音量。x: (样本数, 2) 或 (样本数,)。"""
    m = x.mean(axis=1) if x.ndim == 2 else x
    n = len(m) // frame
    if n == 0:
        return np.array([float(np.sqrt(np.mean(m ** 2)))])
    return np.sqrt(np.mean(m[:n * frame].reshape(n, frame).astype(np.float64) ** 2, axis=1))
