"""比较几个更大的预训练音频模型做电音曲风分类，是否比现在用的 Discogs-EffNet 特征更准（纯实验，不改 App）。
在 WSL 里运行（项目目录下）：
   ~/.venvs/genre-probe/bin/python training/scripts/compare_backbones.py check mert muq maest clap   # 先确认模型能加载、权重没漏、同一输入两次结果一样
   ~/.venvs/genre-probe/bin/python training/scripts/compare_backbones.py extract maest              # 抽特征：16 kHz
   ~/.venvs/genre-probe/bin/python training/scripts/compare_backbones.py extract mert5s mert muq    # 24 kHz，共用一次解码
   ~/.venvs/genre-probe/bin/python training/scripts/compare_backbones.py extract clap clap_unfused  # 48 kHz
   ~/.venvs/genre-probe/bin/python training/scripts/compare_backbones.py speed                      # 测速度（不含解码；默认全部模型 + EffNet）
   ~/.venvs/genre-probe/bin/python training/scripts/compare_backbones.py eval                       # 打分、出对比表

用到的两个测试集（都已经用 EffNet 抽过特征，EffNet 这一行直接读原来的 embeddings.npz）：
  training/data/housex：HouseX-v2，8 类 House 子风格，1035 个片段；
  training/data/beatport：Beatport EDM Key Dataset 片段，取 eval_testset.py 的 EXPECT 里有大类的曲风、去掉只有 1 首的 Big Room，共 15 类。
做法：每首按模型要求的采样率解码，切成固定长度的窗口（MAEST 30 秒；MERT 5 秒 = mert5s，模型卡写的预训练长度，mert 是 10 秒对照；
MuQ / CLAP 10 秒。最后不足半个窗口的尾巴丢掉，够半个窗口就取最后一整窗），每个窗口取各层输出在时间上的平均，
整首再对窗口求平均（另存标准差）。
存到 training/data/<数据集>/emb_<模型>.npz（files、mean[首, 层, 维]、std、dur），再跑会跳过已经存过的；中途断了会从 .partial.npz 接着跑。
打分方式和 train_house_head.py、学习曲线脚本一样：按第一个艺人分组的 5 折（StratifiedGroupKFold，random_state=0），
StandardScaler + 逻辑回归，C 在 0.003/0.01/0.03/0.1/0.3 里挑；HouseX 另算“每类只用 40 首训练”（3 个随机种子）。
Beatport 还算“大类对”：预测曲风和真实曲风在 EXPECT 里的大类有交集就算对。
结果（含速度）存到 training/results/backbone_compare.json。
模型权重下载到 Hugging Face 默认缓存（~/.cache/huggingface），不放 models/。
MAEST 用的是 Hugging Face 上的 PyTorch 版 mtg-upf/discogs-maest-30s-pw-129e-519l（按名字应对应 Essentia 的 discogs-maest-30s-pw-519l，没逐个比对过权重），
因为 Essentia 的 TensorFlow 在这台机器上只能用 CPU，而且 essentia.upf.edu 从 WSL 连不上。
MuQ 的 pip 包会顺带装 torchaudio / x_clip，这里只装了 muq 本身（--no-deps），缺的 torchaudio 两个变换在本脚本里用 torch 自己实现。
注意：CLAP（laion/larger_clap_music）在这套环境（transformers 5.27）里输出是塌的——不同歌、甚至白噪声和正弦波的向量
余弦都在 0.95–0.999，文字端也一样；权重逐个比对和文件完全一致，换 eager 注意力也一样。同样的代码跑 laion/clap-htsat-unfused
就完全正常（正弦波、白噪声、底鼓、静音都能对上文字），看来问题出在 larger_clap_music 这份权重或它的配置（它的 logit_scale_a
只有 0.027，正常的是 2.9 左右），它的分数不能当真；表里另放 clap_unfused 当 CLAP 这一类模型的参考。"""
import argparse, csv, importlib.machinery, importlib.util, json, math, os, sys, time, types
from collections import deque
from pathlib import Path

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import _paths  # noqa: E402

T = _paths.DATA
OUT_JSON = _paths.RESULTS / "backbone_compare.json"
C_GRID = (0.003, 0.01, 0.03, 0.1, 0.3)

# 名字: (Hugging Face 仓库, 采样率, 窗口秒数)
MODELS = {
    "maest": ("mtg-upf/discogs-maest-30s-pw-129e-519l", 16000, 30.0),
    "mert5s": ("m-a-p/MERT-v1-330M", 24000, 5.0),  # 模型卡写的预训练长度是 5 秒
    "mert": ("m-a-p/MERT-v1-330M", 24000, 10.0),  # 同一个模型用 10 秒窗口，对照用
    "muq": ("OpenMuQ/MuQ-large-msd-iter", 24000, 10.0),
    "clap": ("laion/larger_clap_music", 48000, 10.0),
    "clap_unfused": ("laion/clap-htsat-unfused", 48000, 10.0),  # 通用音频 CLAP，用来确认 CLAP 代码本身没问题
}


# ---------------------------------------------------------------- 数据集
def housex_meta() -> dict:
    z = np.load(T / "housex" / "embeddings.npz")
    files, split, label = z["files"], z["split"], z["label"]
    # 和 train_house_head.py 完全一样：取文件名里的第一个艺人
    groups = np.array([f.split("-", 3)[-1].split("_-_")[0].split("___")[0].split(",")[0].lower() for f in files])
    paths = [T / "housex" / s / l / f for f, s, l in zip(files, split, label)]
    return {"files": np.asarray(files), "y": np.asarray(label), "groups": groups, "paths": paths, "effnet": z["emb"]}


def beatport_meta() -> dict:
    sys.path.insert(0, str(HERE))
    import eval_testset as E
    root = T / "beatport"
    zb = np.load(root / "embeddings.npz")
    rows = {r["file"]: r for r in csv.DictReader(open(root / "tracks.csv", encoding="utf-8-sig"))}
    files = np.asarray(zb["files"])
    g = np.array([rows[f]["genre"] for f in files])
    art = np.array([rows[f]["artist"].split(",")[0].strip().lower() for f in files])
    keep = np.array([E.EXPECT.get(x) is not None and x != "Big Room" for x in g])
    expect = {k: v for k, v in E.EXPECT.items() if v}
    return {"files": files[keep], "y": g[keep], "groups": art[keep], "paths": [root / "audio" / f for f in files[keep]],
            "effnet": zb["emb"][keep], "expect": expect}


META = {"housex": housex_meta, "beatport": beatport_meta}


# ---------------------------------------------------------------- 模型
def windows(x: np.ndarray, sr: int, win: float) -> np.ndarray:
    n = int(round(win * sr))
    if len(x) < n:
        return np.pad(x, (0, n - len(x)))[None].astype(np.float32)
    k = len(x) // n
    w = [x[i * n:(i + 1) * n] for i in range(k)]
    if len(x) - k * n >= n // 2:
        w.append(x[-n:])
    return np.stack(w).astype(np.float32)


def _report_loading(name: str, info: dict, ignore=()) -> None:
    miss = [k for k in info.get("missing_keys", []) if not any(s in k for s in ignore)]
    unexp = [k for k in info.get("unexpected_keys", []) if not any(s in k for s in ignore)]
    mism = info.get("mismatched_keys", [])
    print(f"[{name}] 权重加载：缺 {len(miss)} {miss[:6]}，多余 {len(unexp)} {unexp[:6]}，形状不符 {len(mism)}", flush=True)
    if miss or mism:
        raise RuntimeError(f"{name} 有权重没加载上")


class Backbone:
    name = ""
    bs = 8

    def __init__(self) -> None:
        self.repo, self.sr, self.win = MODELS[self.name]

    def prep(self, x: np.ndarray) -> np.ndarray:  # CPU 部分，在解码进程里跑
        return windows(x, self.sr, self.win)

    def load(self, dev: str) -> None:
        raise NotImplementedError

    def run(self, b: np.ndarray):  # GPU：返回 [窗口, 层, 维] 的 torch 张量
        raise NotImplementedError

    def clip(self, prepped: np.ndarray):
        import torch
        outs = []
        with torch.inference_mode():
            for i in range(0, len(prepped), self.bs):
                outs.append(self.run(prepped[i:i + self.bs]).float().cpu().numpy())
        e = np.concatenate(outs)
        return e.mean(0), e.std(0)


class MAEST(Backbone):
    name = "maest"

    def __init__(self) -> None:
        super().__init__()
        from transformers import AutoFeatureExtractor
        self.fe = AutoFeatureExtractor.from_pretrained(self.repo, trust_remote_code=True)

    def prep(self, x):
        w = windows(x, self.sr, self.win)
        return np.asarray(self.fe(list(w), sampling_rate=self.sr, return_tensors="np")["input_values"], dtype=np.float32)

    def load(self, dev):
        from transformers import ASTForAudioClassification
        m, info = ASTForAudioClassification.from_pretrained(self.repo, output_loading_info=True)
        _report_loading(self.name, info)
        self.m, self.dev = m.audio_spectrogram_transformer.to(dev).eval(), dev

    def run(self, b):
        import torch
        hs = self.m(torch.from_numpy(b).to(self.dev), output_hidden_states=True).hidden_states
        # 每层存 [CLS, DIST, 其余 patch 的平均]，共 3×768
        return torch.stack([torch.cat([h[:, 0], h[:, 1], h[:, 2:].mean(1)], -1) for h in hs], 1)


class MERT(Backbone):
    name = "mert"

    def __init__(self) -> None:
        super().__init__()
        from transformers import Wav2Vec2FeatureExtractor
        self.fe = Wav2Vec2FeatureExtractor.from_pretrained(self.repo, trust_remote_code=True)

    def prep(self, x):
        w = windows(x, self.sr, self.win)
        return np.asarray(self.fe(list(w), sampling_rate=self.sr, return_tensors="np")["input_values"], dtype=np.float32)

    def load(self, dev):
        from transformers import AutoModel
        m, info = AutoModel.from_pretrained(self.repo, trust_remote_code=True, output_loading_info=True)
        _report_loading(self.name, info)
        self.m, self.dev = m.to(dev).eval(), dev
        # 新版 transformers 的 Hubert 编码器不再返回 hidden_states，用 hook 按旧版的定义取：
        # 第 0 个 = 进第 1 层之前，第 i 个 = 第 i 层输出，最后一个 = 最后一层输出再过 encoder.layer_norm
        enc, self._hs = m.encoder, []
        first = lambda x: x[0] if isinstance(x, tuple) else x
        enc.layers[0].register_forward_pre_hook(lambda mod, args: self._hs.append(args[0].mean(1)))
        for layer in enc.layers[:-1]:
            layer.register_forward_hook(lambda mod, args, out: self._hs.append(first(out).mean(1)))
        enc.layer_norm.register_forward_hook(lambda mod, args, out: self._hs.append(out.mean(1)))

    def run(self, b):
        import torch
        self._hs = []
        self.m(torch.from_numpy(b).to(self.dev))
        assert len(self._hs) == self.m.config.num_hidden_layers + 1, len(self._hs)
        return torch.stack(self._hs, 1)


class MERT5s(MERT):
    name = "mert5s"
    bs = 16


def _torchaudio_stub() -> None:
    """muq 只用到 torchaudio 的 MelSpectrogram 和 AmplitudeToDB；按 torchaudio 的默认参数（htk 梅尔、不归一化、功率谱）用 torch 实现。"""
    import torch
    from torch import nn

    def hz2mel(f):
        return 2595.0 * math.log10(1.0 + f / 700.0)

    class MelSpectrogram(nn.Module):
        def __init__(self, sample_rate=16000, n_fft=400, win_length=None, hop_length=None, f_min=0.0, f_max=None, pad=0,
                     n_mels=128, window_fn=torch.hann_window, power=2.0, normalized=False, wkwargs=None, center=True,
                     pad_mode="reflect", onesided=None, norm=None, mel_scale="htk"):
            super().__init__()
            assert norm is None and mel_scale == "htk" and pad == 0 and not normalized and power == 2.0 and wkwargs is None
            self.n_fft, self.win_length = n_fft, win_length or n_fft
            self.hop_length = hop_length or self.win_length // 2
            self.center, self.pad_mode = center, pad_mode
            self.register_buffer("window", window_fn(self.win_length))
            f_max = float(sample_rate // 2) if f_max is None else f_max
            all_freqs = torch.linspace(0, sample_rate // 2, n_fft // 2 + 1)
            m_pts = torch.linspace(hz2mel(f_min), hz2mel(f_max), n_mels + 2)
            f_pts = 700.0 * (10.0 ** (m_pts / 2595.0) - 1.0)
            f_diff = f_pts[1:] - f_pts[:-1]
            slopes = f_pts.unsqueeze(0) - all_freqs.unsqueeze(1)
            down, up = (-1.0 * slopes[:, :-2]) / f_diff[:-1], slopes[:, 2:] / f_diff[1:]
            self.register_buffer("fb", torch.clamp(torch.min(down, up), min=0.0))

        def forward(self, x):
            shape = x.shape
            x = x.reshape(-1, shape[-1])
            spec = torch.stft(x, self.n_fft, self.hop_length, self.win_length, self.window, center=self.center,
                              pad_mode=self.pad_mode, normalized=False, onesided=True, return_complex=True).abs().pow(2.0)
            mel = torch.matmul(spec.transpose(-1, -2), self.fb).transpose(-1, -2)
            return mel.reshape(shape[:-1] + mel.shape[-2:])

    class AmplitudeToDB(nn.Module):
        def __init__(self, stype="power", top_db=None):
            super().__init__()
            assert top_db is None
            self.mult = 10.0 if stype == "power" else 20.0

        def forward(self, x):
            return self.mult * torch.log10(torch.clamp(x, min=1e-10))

    ta = types.ModuleType("torchaudio")
    ta.__spec__ = importlib.machinery.ModuleSpec("torchaudio", None)
    tr = types.ModuleType("torchaudio.transforms")
    tr.MelSpectrogram, tr.AmplitudeToDB = MelSpectrogram, AmplitudeToDB
    ta.transforms = tr
    sys.modules["torchaudio"], sys.modules["torchaudio.transforms"] = ta, tr


def _import_muq():
    """只导入 muq.muq（MuQ 本体），绕开顶层 __init__ 里 MuQ-MuLan 需要的 x_clip / torchaudio；都只改本进程的 sys.modules。"""
    if "muq" not in sys.modules:
        spec = importlib.util.find_spec("muq")
        pkg = types.ModuleType("muq")
        pkg.__path__ = list(spec.submodule_search_locations)
        sys.modules["muq"] = pkg
    try:
        import transformers.deepspeed  # noqa: F401
    except ImportError:
        import transformers.integrations.deepspeed as ds
        sys.modules["transformers.deepspeed"] = ds
    try:
        import torchaudio  # noqa: F401
    except ImportError:
        _torchaudio_stub()
    import transformers.utils as tu
    for nm in ("add_code_sample_docstrings", "add_start_docstrings", "add_start_docstrings_to_model_forward",
               "replace_return_docstrings"):
        if not hasattr(tu, nm):
            setattr(tu, nm, lambda *a, **k: (lambda f: f))
    from muq.muq import MuQ as _MuQ
    return _MuQ


class MuQ(Backbone):
    name = "muq"

    def load(self, dev):
        import torch
        from huggingface_hub import hf_hub_download
        from safetensors.torch import load_file
        m = _import_muq().from_pretrained(self.repo)
        sd = load_file(hf_hub_download(self.repo, "model.safetensors"))
        own = m.state_dict()
        miss = [k for k in own if k not in sd]
        unexp = [k for k in sd if k not in own]
        bad = [k for k in own if k in sd and not torch.equal(own[k].cpu(), sd[k].to(own[k].dtype))]
        _report_loading(self.name, {"missing_keys": miss, "unexpected_keys": unexp, "mismatched_keys": bad})
        self.m, self.dev = m.to(dev).eval(), dev
        # muq 用的是 transformers 自带的 Wav2Vec2ConformerEncoder，配置是 EasyDict。新版 transformers 要求配置里有
        # _attn_implementation，而且编码器不再返回 hidden_states；这里补上配置，并用 hook 按旧版定义收集各层输出
        # （第 0 个 = 进第 1 层之前，中间 = 各层输出，最后 = 最后一层输出再过 layer_norm），muq 自己的代码不动。
        from transformers.modeling_outputs import BaseModelOutput
        enc, store = m.model.conformer, []
        if getattr(enc.config, "_attn_implementation", None) is None:
            enc.config._attn_implementation = "eager"
        first = lambda x: x[0] if isinstance(x, tuple) else x
        enc.layers[0].register_forward_pre_hook(lambda mod, args: store.append(args[0]))
        for layer in enc.layers[:-1]:
            layer.register_forward_hook(lambda mod, args, out: store.append(first(out)))
        enc.layer_norm.register_forward_hook(lambda mod, args, out: store.append(out))
        orig = enc.forward

        def fwd(hidden_states, attention_mask=None, output_hidden_states=False, **kw):
            store.clear()
            out = orig(hidden_states, attention_mask=attention_mask)
            assert len(store) == len(enc.layers) + 1, len(store)
            return BaseModelOutput(last_hidden_state=out.last_hidden_state, hidden_states=tuple(store))

        enc.forward = fwd

    def run(self, b):
        import torch
        out = self.m(torch.from_numpy(b).to(self.dev), output_hidden_states=True)
        return torch.stack([h.mean(1) for h in out.hidden_states], 1)


class CLAP(Backbone):
    name = "clap"
    bs = 16

    def __init__(self) -> None:
        super().__init__()
        from transformers import ClapFeatureExtractor
        self.fe = ClapFeatureExtractor.from_pretrained(self.repo)

    def prep(self, x):
        w = windows(x, self.sr, self.win)  # 正好 10 秒，特征提取器不会随机截取
        return np.asarray(self.fe(list(w), sampling_rate=self.sr, return_tensors="np")["input_features"], dtype=np.float32)

    def load(self, dev):
        from transformers import ClapModel
        m, info = ClapModel.from_pretrained(self.repo, output_loading_info=True)
        _report_loading(self.name, info)
        self.m, self.dev = m.to(dev).eval(), dev

    def run(self, b):
        import torch
        x = torch.from_numpy(b).to(self.dev)
        e = self.m.get_audio_features(input_features=x, is_longer=torch.zeros(len(b), 1, dtype=torch.bool, device=self.dev))
        if not torch.is_tensor(e):
            e = e.pooler_output
        return e[:, None]


class CLAPUnfused(CLAP):
    name = "clap_unfused"


BACKBONES = {c.name: c for c in (MAEST, MERT5s, MERT, MuQ, CLAP, CLAPUnfused)}


# ---------------------------------------------------------------- 解码进程
_W: dict = {}


def _winit(names):
    import essentia
    essentia.log.warningActive = False
    import essentia.standard as es
    _W["es"], _W["bbs"] = es, [BACKBONES[n]() for n in names]


def _wjob(job):
    path, sr = job
    x = _W["es"].MonoLoader(filename=str(path), sampleRate=sr, resampleQuality=4)()
    if len(x) == 0:
        raise RuntimeError(f"解码为空：{path}")
    return len(x) / sr, [bb.prep(x) for bb in _W["bbs"]]


def _setup_torch():
    import torch
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True
    return "cuda" if torch.cuda.is_available() else "cpu"


def cmd_extract(names, datasets, workers):
    import multiprocessing as mp
    srs = {MODELS[n][1] for n in names}
    assert len(srs) == 1, "一次只能抽同一采样率的模型"
    sr = srs.pop()
    dev = _setup_torch()
    bbs = [BACKBONES[n]() for n in names]
    for bb in bbs:
        bb.load(dev)
    ctx = mp.get_context("spawn")
    for v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):  # 解码进程各用 1 个线程，免得互相抢 CPU
        os.environ[v] = "1"
    with ctx.Pool(workers, initializer=_winit, initargs=(names,)) as pool:
        for ds in datasets:
            meta = META[ds]()
            outs = {bb.name: T / ds / f"emb_{bb.name}.npz" for bb in bbs}
            todo = [i for i, bb in enumerate(bbs) if not outs[bb.name].exists()]
            if not todo:
                print(ds, "已经有了，跳过", flush=True)
                continue
            part = {bb.name: T / ds / f"emb_{bb.name}.partial.npz" for bb in bbs}
            acc = {bbs[i].name: {"mean": [], "std": [], "dur": []} for i in todo}
            start = 0
            if all(part[bbs[i].name].exists() for i in todo):
                ps = [np.load(part[bbs[i].name]) for i in todo]
                start = min(len(p["mean"]) for p in ps)
                for i, p in zip(todo, ps):
                    a = acc[bbs[i].name]
                    a["mean"], a["std"], a["dur"] = list(p["mean"][:start]), list(p["std"][:start]), list(p["dur"][:start])
                print(ds, "从第", start, "首接着跑", flush=True)
            paths = meta["paths"]
            jobs = iter([(p, sr) for p in paths[start:]])
            q: deque = deque()

            def fill():
                while len(q) < workers * 2:
                    j = next(jobs, None)
                    if j is None:
                        return
                    q.append(pool.apply_async(_wjob, (j,)))

            fill()
            t0, k = time.time(), start
            while q:
                dur, preps = q.popleft().get()
                fill()
                for i in todo:
                    mu, sd = bbs[i].clip(preps[i])
                    a = acc[bbs[i].name]
                    a["mean"].append(mu.astype(np.float32)); a["std"].append(sd.astype(np.float16)); a["dur"].append(dur)
                k += 1
                if k % 50 == 0 or k == len(paths):
                    el = time.time() - t0
                    print(f"{ds} {k}/{len(paths)}  {el / 60:.1f} 分钟", flush=True)
                if k % 200 == 0 and k < len(paths):
                    for i in todo:
                        a = acc[bbs[i].name]
                        np.savez(part[bbs[i].name], mean=np.stack(a["mean"]), std=np.stack(a["std"]), dur=np.array(a["dur"]))
            for i in todo:
                bb, a = bbs[i], acc[bbs[i].name]
                assert len(a["mean"]) == len(paths)
                np.savez_compressed(outs[bb.name], files=meta["files"], mean=np.stack(a["mean"]), std=np.stack(a["std"]),
                                    dur=np.array(a["dur"], dtype=np.float32), model=bb.repo, sr=bb.sr, win=bb.win)
                part[bb.name].unlink(missing_ok=True)
                print("已保存", outs[bb.name], np.stack(a["mean"]).shape, flush=True)


def cmd_check(names):
    import essentia.standard as es
    import torch
    dev = _setup_torch()
    p = beatport_meta()["paths"][0]
    for n in names:
        bb = BACKBONES[n]()
        bb.load(dev)
        x = es.MonoLoader(filename=str(p), sampleRate=bb.sr, resampleQuality=4)()[: int(bb.sr * bb.win * 2)]
        pr = bb.prep(x)
        a, _ = bb.clip(pr)
        b, _ = bb.clip(pr)
        print(f"[{n}] 输入 {pr.shape}，输出 {a.shape}，两次最大差 {np.abs(a - b).max():.2e}，均值 {a.mean():.4f} 标准差 {a.std():.4f}，"
              f"有 NaN: {bool(np.isnan(a).any())}", flush=True)
        if n == "muq" and isinstance(sys.modules.get("torchaudio"), types.ModuleType) and not hasattr(sys.modules["torchaudio"], "__file__"):
            from transformers.audio_utils import mel_filter_bank
            fb = mel_filter_bank(num_frequency_bins=1025, num_mel_filters=128, min_frequency=0.0, max_frequency=12000.0,
                                 sampling_rate=24000, norm=None, mel_scale="htk")
            mine = sys.modules["torchaudio"].transforms.MelSpectrogram(sample_rate=24000, n_fft=2048, hop_length=240).fb.numpy()
            print(f"[muq] 自己实现的梅尔滤波器 vs transformers.mel_filter_bank：最大差 {np.abs(fb - mine).max():.2e}", flush=True)
        del bb
        torch.cuda.empty_cache()


def cmd_speed(names, n_clips=5):
    """用 Beatport 前几首（约 10 分钟音频）测：特征计算（CPU 部分）+ 模型前向；解码不算。"""
    import essentia.standard as es
    res = json.loads(OUT_JSON.read_text(encoding="utf-8")) if OUT_JSON.exists() else {}
    paths = beatport_meta()["paths"][:n_clips]
    for n in names:
        if n == "effnet":
            sys.path.insert(0, str(_paths.BACKEND))
            import analyze as A
            m = A._get_models()
            xs = [A._load(str(p), 16000) for p in paths]
            m.embedder(xs[0][:16000 * 10])
            t0 = time.perf_counter()
            for x in xs:
                np.asarray(m.embedder(x))
            tot = time.perf_counter() - t0
            gpu = None
            device = "CPU（essentia-tensorflow）"
        else:
            import torch
            dev = _setup_torch()
            bb = BACKBONES[n]()
            bb.load(dev)
            xs = [es.MonoLoader(filename=str(p), sampleRate=bb.sr, resampleQuality=4)() for p in paths]
            bb.clip(bb.prep(xs[0]))  # 预热
            torch.cuda.synchronize()
            t0 = time.perf_counter(); gpu = 0.0
            for x in xs:
                pr = bb.prep(x)
                torch.cuda.synchronize(); t1 = time.perf_counter()
                bb.clip(pr)
                torch.cuda.synchronize(); gpu += time.perf_counter() - t1
            tot = time.perf_counter() - t0
            device = torch.cuda.get_device_name(0) + "，fp32/TF32"
            del bb
            torch.cuda.empty_cache()
        minutes = sum(len(x) for x in xs) / (16000 if n == "effnet" else MODELS[n][1]) / 60
        res.setdefault("speed", {})[n] = {"sec_per_min": tot / minutes, "model_only_sec_per_min": None if gpu is None else gpu / minutes,
                                          "audio_min": minutes, "device": device}
        print(f"{n}: 每分钟音频 {tot / minutes:.2f} 秒" + ("" if gpu is None else f"（其中模型前向 {gpu / minutes:.2f} 秒）") +
              f"，{device}，测了 {minutes:.1f} 分钟音频", flush=True)
    OUT_JSON.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")


# ---------------------------------------------------------------- 打分
def _lr(Xa, ya, Xb, C):
    from sklearn.linear_model import LogisticRegression
    from sklearn.preprocessing import StandardScaler
    sc = StandardScaler().fit(Xa)
    return LogisticRegression(C=C, max_iter=3000).fit(sc.transform(Xa), ya).predict(sc.transform(Xb))


def _task(proto, X, y, folds, C, expect=None):
    from threadpoolctl import threadpool_limits
    with threadpool_limits(1):
        if proto == "pred":
            pred = np.empty(len(y), dtype=object)
            for a, b in folds:
                pred[b] = _lr(X[a], y[a], X[b], C)
            return pred
        if proto == "full":
            pred = np.empty(len(y), dtype=object)
            for a, b in folds:
                pred[b] = _lr(X[a], y[a], X[b], C)
            acc = float(np.mean(pred == y))
            if expect is None:
                return acc
            return acc, float(np.mean([len(expect[p] & expect[t]) > 0 for p, t in zip(pred, y)]))
        if proto == "n40":  # 照抄学习曲线脚本：每个种子新建 rng，按折、按类抽 40 首
            accs = []
            for seed in range(3):
                r = np.random.default_rng(seed)
                ok = tot = 0
                for a, b in folds:
                    sel = np.concatenate([r.permutation(a[y[a] == c])[:40] for c in np.unique(y)])
                    ok += (_lr(X[sel], y[sel], X[b], C) == y[b]).sum(); tot += len(b)
                accs.append(ok / tot)
            return float(np.mean(accs))
    raise ValueError(proto)


def _feature_sets(ds, meta):
    sets = {"effnet": meta["effnet"].astype(np.float32)}
    sweep = {}
    for name in MODELS:
        p = T / ds / f"emb_{name}.npz"
        if not p.exists():
            continue
        z = np.load(p)
        assert list(z["files"]) == list(meta["files"]), f"{p} 的顺序和 EffNet 不一致"
        M = z["mean"].astype(np.float32)
        if M.shape[1] == 1:
            sets[name] = M[:, 0]
            continue
        L = M.shape[1] - 1
        if name == "maest":  # 每层 [CLS, DIST, patch 平均]；Essentia 推荐第 7 层 CLS
            cls = M[:, :, :768]
            cand = sorted({round(L * k / 4) for k in (1, 2, 3, 4)} | {7})
            for l in cand:
                sets[f"maest@L{l}"] = cls[:, l]
            sets["maest@L7+dist+avg"] = M[:, 7]
            sets["maest@mean"] = cls.mean(1)
            sweep["maest"] = cls
        else:
            for l in sorted({round(L * k / 4) for k in (1, 2, 3, 4)}):
                sets[f"{name}@L{l}"] = M[:, l]
            sets[f"{name}@mean"] = M.mean(1)
            sweep[name] = M
    return sets, sweep


def cmd_eval(jobs):
    from joblib import Parallel, delayed
    from sklearn.model_selection import StratifiedGroupKFold
    res = json.loads(OUT_JSON.read_text(encoding="utf-8")) if OUT_JSON.exists() else {}
    data = {}
    for ds in ("housex", "beatport"):
        meta = META[ds]()
        sets, sweep = _feature_sets(ds, meta)
        folds = list(StratifiedGroupKFold(5, shuffle=True, random_state=0).split(meta["effnet"], meta["y"], meta["groups"]))
        data[ds] = (meta, sets, sweep, folds)
        print(f"{ds}: {len(meta['y'])} 首，{len(set(meta['y']))} 类，{len(set(meta['groups']))} 个艺人；特征：{list(sets)}", flush=True)

    def run_grid(specs):
        out = Parallel(n_jobs=jobs)(delayed(_task)(proto, X, data[ds][0]["y"], data[ds][3], C,
                                                    data[ds][0].get("expect") if ds == "beatport" else None)
                                    for ds, key, proto, C, X in specs)
        return {(ds, key, proto, C): v for (ds, key, proto, C, _), v in zip(specs, out)}

    specs = []
    for ds in data:
        sets = data[ds][1]
        for key, X in sets.items():
            for C in C_GRID:
                specs.append((ds, key, "full", C, X))
                if ds == "housex":
                    specs.append((ds, key, "n40", C, X))
    t0 = time.time()
    R = run_grid(specs)
    print(f"打分完成 {len(specs)} 组，{(time.time() - t0) / 60:.1f} 分钟", flush=True)

    def score(ds, key, proto, C):
        v = R[(ds, key, proto, C)]
        return v[0] if isinstance(v, tuple) else v

    def best(ds, key, proto):
        C = max(C_GRID, key=lambda c: score(ds, key, proto, c))
        return C, R[(ds, key, proto, C)]

    # 逐层扫一遍（C=0.03），看层的选择影响多大
    sweep_specs = []
    for ds in data:
        for name, M in data[ds][2].items():
            for l in range(M.shape[1]):
                sweep_specs.append((ds, f"{name}#{l}", "full", 0.03, M[:, l]))
    RS = run_grid(sweep_specs)
    print("\n逐层（C=0.03，5 折）：")
    for name in MODELS:
        for ds in data:
            ks = sorted([k for k in RS if k[0] == ds and k[1].startswith(name + "#")], key=lambda k: int(k[1].split("#")[1]))
            if ks:
                v = [RS[k][0] if isinstance(RS[k], tuple) else RS[k] for k in ks]
                print(f"  {name:6s} {ds:8s} " + " ".join(f"{x * 100:.0f}" for x in v) + f"   （最好第 {int(np.argmax(v))} 层 {max(v):.1%}）")

    # 每个模型选一个层：HouseX 5 折和 Beatport 15 类（各自取最好的 C）的平均最高
    keys_by_model = {}
    for key in data["housex"][1]:
        if key in data["beatport"][1]:
            keys_by_model.setdefault(key.split("@")[0], []).append(key)
    chosen = {}
    print("\n各候选（每格取最好的 C；括号里是 C=0.03 的结果）：")
    print(f"  {'特征':22s} {'HouseX 5折':>14s} {'HouseX 每类40':>14s} {'Beatport 15类':>14s} {'Beatport 大类':>14s}")
    for m, keys in keys_by_model.items():
        for key in keys:
            hx, h40, bp = best("housex", key, "full"), best("housex", key, "n40"), best("beatport", key, "full")
            print(f"  {key:22s} {hx[1]:7.1%} ({score('housex', key, 'full', 0.03):.1%}) {h40[1]:7.1%} "
                  f"({score('housex', key, 'n40', 0.03):.1%}) {bp[1][0]:7.1%} ({R[('beatport', key, 'full', 0.03)][0]:.1%}) "
                  f"{bp[1][1]:7.1%} ({R[('beatport', key, 'full', 0.03)][1]:.1%})")
        chosen[m] = max(keys, key=lambda k: best("housex", k, "full")[1] + best("beatport", k, "full")[1][0])

    # 拼接：EffNet + 表现最好的其他模型（用它选中的那一层）
    others = [m for m in chosen if m != "effnet"]
    if others:
        top = max(others, key=lambda m: best("housex", chosen[m], "full")[1] + best("beatport", chosen[m], "full")[1][0])
        ck = f"effnet+{chosen[top]}"
        specs2 = []
        for ds in data:
            X = np.hstack([data[ds][1]["effnet"], data[ds][1][chosen[top]]])
            data[ds][1][ck] = X
            for C in C_GRID:
                specs2.append((ds, ck, "full", C, X))
                if ds == "housex":
                    specs2.append((ds, ck, "n40", C, X))
        R.update(run_grid(specs2))
        chosen["effnet+" + top] = ck

    table = []
    print("\n对比表（每格取最好的 C，括号里是选中的 C；模型的层按 HouseX 5 折 + Beatport 15 类的平均来选）：")
    for m, key in chosen.items():
        hx, h40, bp = best("housex", key, "full"), best("housex", key, "n40"), best("beatport", key, "full")
        # 交叉选：层和 C 都只在另一个数据集上选
        cands = keys_by_model.get(m, [key])
        kx = max(cands, key=lambda k: best("beatport", k, "full")[1][0])
        kb = max(cands, key=lambda k: best("housex", k, "full")[1])
        cross_hx = score("housex", kx, "full", best("beatport", kx, "full")[0])
        cross_bp = R[("beatport", kb, "full", best("housex", kb, "full")[0])][0]
        row = {"model": m, "features": key, "housex_full": hx[1], "housex_full_C": hx[0], "housex_n40": h40[1],
               "housex_n40_C": h40[0], "housex_n40_C0.03": score("housex", key, "n40", 0.03),
               "beatport15": bp[1][0], "beatport_group": bp[1][1], "beatport_C": bp[0],
               "cross_housex": cross_hx, "cross_housex_features": kx, "cross_beatport": cross_bp, "cross_beatport_features": kb}
        table.append(row)
        print(f"  {m:18s} {key:22s} HouseX {hx[1]:.1%} (C={hx[0]})  每类40 {h40[1]:.1%} (C={h40[0]}; C=0.03 时 "
              f"{row['housex_n40_C0.03']:.1%})  Beatport {bp[1][0]:.1%} / 大类 {bp[1][1]:.1%} (C={bp[0]})  "
              f"| 交叉选：HouseX {cross_hx:.1%} [{kx}]  Beatport {cross_bp:.1%} [{kb}]")

    # 和 EffNet 逐首配对比较（McNemar 精确检验：只看两边一对一错的那些歌）
    from scipy.stats import binomtest
    pspecs = [(ds, row["features"], "pred", row["housex_full_C"] if ds == "housex" else row["beatport_C"],
               data[ds][1][row["features"]]) for row in table for ds in data]
    P = run_grid(pspecs)
    print("\n和 EffNet 逐首比（5 折，各自最好的 C）：只有它对 / 只有 EffNet 对 / p 值")
    for row in table:
        if row["model"] == "effnet":
            continue
        for ds, col in (("housex", "housex_full_C"), ("beatport", "beatport_C")):
            y = data[ds][0]["y"]
            ok_m = P[(ds, row["features"], "pred", row[col])] == y
            eff = table[0]
            ok_e = P[(ds, "effnet", "pred", eff[col])] == y
            b, c = int((ok_m & ~ok_e).sum()), int((~ok_m & ok_e).sum())
            p = binomtest(b, b + c, 0.5).pvalue if b + c else 1.0
            row[f"{ds}_vs_effnet"] = {"only_model": b, "only_effnet": c, "p": p}
            print(f"  {row['model']:18s} {ds:8s} {b:4d} / {c:4d}  p={p:.3g}")
    print("\nEffNet 复现检查（应为 78.9 / 75.9 / 62.8 / 81.2）：HouseX C=0.03 "
          f"{score('housex', 'effnet', 'full', 0.03):.1%}，每类40 C=0.03 {score('housex', 'effnet', 'n40', 0.03):.1%}，Beatport "
          + "，".join(f"C={c}: {R[('beatport', 'effnet', 'full', c)][0]:.1%}/{R[('beatport', 'effnet', 'full', c)][1]:.1%}"
                      for c in (0.003, 0.01, 0.03)))
    res["table"] = table
    res["grid"] = {"|".join(map(str, k)): v for k, v in R.items()}
    res["layer_sweep_C0.03"] = {"|".join(map(str, k)): v for k, v in RS.items()}
    OUT_JSON.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print("已写入", OUT_JSON)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["check", "extract", "speed", "eval"])
    ap.add_argument("models", nargs="*")
    ap.add_argument("--datasets", default="beatport,housex")
    ap.add_argument("--workers", type=int, default=10)
    ap.add_argument("--jobs", type=int, default=24)
    a = ap.parse_args()
    if a.cmd == "check":
        cmd_check(a.models or list(MODELS))
    elif a.cmd == "extract":
        cmd_extract(a.models, a.datasets.split(","), a.workers)
    elif a.cmd == "speed":
        cmd_speed(a.models or ["effnet", *MODELS])
    else:
        cmd_eval(a.jobs)
