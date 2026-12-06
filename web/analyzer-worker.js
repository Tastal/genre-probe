/* 曲风探针 网页版：曲风分析线程（Web Worker，歌不会上传）。BPM 和调性在另一个线程（rhythm-worker.js）里
   同时算，两边的结果由页面这一侧（analyzer.js）拼起来。和本地版 analyze.py 用同一套模型和算法：
   - 曲风：MTG Discogs-EffNet（官方 ONNX 版，onnxruntime-web 运行）。输入的 mel 频谱用 JS 计算，
     和 Essentia 的 TensorflowInputMusiCNN 相同；分帧、切片方式与 TensorflowPredictEffnetDiscogs 相同
     （帧以 0 为中心开始，每片 128 帧、片与片相隔 62 帧，最后不满一片的丢掉）。
     这个模型自己输出的 400 个风格分数，与本地用的 genre_discogs400 分类头算出来的相同。
   - House 子风格：自己训练的线性分类头（models/house_sub_head.json）
   输入是 16 kHz 单声道（页面那边降好采样、转移过来）。 */
"use strict";

importScripts(asset("vendor/ort/ort.wasm.min.js"));

// 版本号跟着 worker 自己的网址走（?v=…），换版本时浏览器会重新下载这些文件
function asset(path) {
  return new URL(path, self.location.href).href.split("?")[0] + self.location.search;
}

const MODEL_URL = asset("models/discogs-effnet.onnx");
const LABELS_URL = asset("models/discogs400-labels.json");
const HOUSE_URL = asset("models/house_sub_head.json");
const MEL_URL = asset("models/musicnn-mel.json");
const ORT_WASM_URL = asset("vendor/ort/ort-wasm-simd-threaded.wasm");

// ---------- 与 analyze.py 相同的常量 ----------
const ANALYSIS_VERSION = 2;
const HOUSE_SUB_MIN_PROB = 0.5;
const HOUSE_SUB_NAMES = {
  bass_house: "Bass House", bigroom: "Big Room", deep_house: "Deep House", future_house: "Future House",
  future_rave: "Future Rave", progressive_house: "Progressive House", slap_house: "Slap House", techno: "Tech House",
};
const EXTRA_EDM = { "Hip Hop---Trap": "Trap", "Hip Hop---Bass Music": "Bass Music" };
const GROUPS = [
  ["house", "House", ["House", "Deep House", "Tech House", "Progressive House", "Electro House", "Acid House",
    "Garage House", "Ghetto House", "Hip-House", "Italo House", "Tribal House", "Tropical House"]],
  ["techno", "Techno", ["Techno", "Hard Techno", "Minimal Techno", "Minimal", "Deep Techno", "Dub Techno", "Acid",
    "Schranz", "Bleep"]],
  ["trance", "Trance", ["Trance", "Progressive Trance", "Psy-Trance", "Goa Trance", "Hard Trance", "Tech Trance"]],
  ["bass", "Bass（Dubstep / Trap）", ["Dubstep", "Halftime", "Trap", "Bass Music"]],
  ["dnb", "Drum & Bass / Breaks", ["Drum n Bass", "Jungle", "Breakbeat", "Breaks", "Progressive Breaks", "Big Beat",
    "Broken Beat", "Breakcore", "Juke"]],
  ["hard", "Hard Dance（Hardstyle / Hardcore）", ["Hardstyle", "Hardcore", "Gabber", "Happy Hardcore", "Jumpstyle",
    "Speedcore", "Makina", "Donk", "Hard House"]],
  ["ukg", "UK Garage / Bassline", ["UK Garage", "Speed Garage", "Bassline", "Grime"]],
  ["dance", "流行舞曲 / Disco", ["Dance-pop", "Eurodance", "Euro House", "Hands Up", "Italodance", "Eurobeat", "Hi NRG",
    "Euro-Disco", "Italo-Disco", "Disco", "Nu-Disco", "Disco Polo", "Freestyle", "Latin"]],
  ["synth", "Electro / Synth", ["Electro", "Electroclash", "Synth-pop", "Synthwave", "Darkwave", "New Wave", "EBM",
    "New Beat", "Chiptune", "Vaporwave", "Industrial"]],
  ["chill", "氛围 / 慢板", ["Ambient", "Dark Ambient", "Downtempo", "Chillwave", "Trip Hop", "Future Jazz", "Acid Jazz",
    "New Age", "Berlin-School", "Dub", "Illbient", "Modern Classical", "Dungeon Synth"]],
  ["other", "实验 / 其他", []],
];
const NOISE_FLOOR = 0.02;

// Discogs-EffNet 的输入：16 kHz，512 点一帧、帧移 256，每片 128 帧 × 96 个 mel 频带，片移 62 帧
const SR16 = 16000, FRAME = 512, HOP = 256, PATCH = 128, PATCH_HOP = 62, BANDS = 96;
const BATCH = 16;

class UserError extends Error {}

// ---------- 加载（第一次分析前，或页面让它提前预热） ----------
let loading = null;
let session = null, labels = null, house = null, edm = null;

function post(msg) { self.postMessage(msg); }

async function fetchBytes(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  const total = Number(res.headers.get("Content-Length")) || 0;
  if (!res.body || !res.body.getReader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onBytes(buf.length, total || buf.length);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onBytes(got, total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

function load() {
  if (loading) return loading;
  loading = (async () => {
    // 两个大文件一起下载，进度按字节合计。服务器没给大小时用预计大小，只影响进度条
    const expect = { model: 18027718, ort: 14848852 };
    const got = { model: 0, ort: 0 };
    const report = () => post({ type: "load", done: got.model + got.ort, total: expect.model + expect.ort });
    const track = key => (n, total) => { got[key] = n; if (total) expect[key] = Math.max(total, n); report(); };
    report();
    let modelBytes, ortWasm, labelList, houseHead, mel;
    try {
      [modelBytes, ortWasm, labelList, houseHead, mel] = await Promise.all([
        fetchBytes(MODEL_URL, track("model")),
        fetchBytes(ORT_WASM_URL, track("ort")),
        fetch(LABELS_URL).then(r => r.json()),
        fetch(HOUSE_URL).then(r => (r.ok ? r.json() : null)).catch(() => null),
        fetch(MEL_URL).then(r => r.json()),
      ]);
    } catch (err) {
      console.error(err);
      throw new UserError("分析模型下载失败，请检查网络后刷新页面再试。");
    }
    melFilters = mel.map(f => ({ start: f.start, w: Float64Array.from(f.w) }));

    ort.env.wasm.wasmBinary = ortWasm;
    // 这个文件在 onnxruntime-web 包里叫 ort-wasm-simd-threaded.mjs。改成 .js 是因为有的托管（EdgeOne）
    // 把 .mjs 当成 application/octet-stream 发出来，浏览器会拒绝把它当模块加载
    ort.env.wasm.wasmPaths = { mjs: asset("vendor/ort/ort-wasm-simd-threaded.module.js") };
    // 单线程：onnxruntime 在 worker 里开多线程会卡在建会话那一步（Chrome 实测）。
    // 反正总用时取决于同时在算的节拍（约是这边的 1.7 倍），这边再快也不会更早出结果
    ort.env.wasm.numThreads = 1;
    session = await ort.InferenceSession.create(modelBytes, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });

    labels = labelList;
    house = houseHead;
    const styleToGroup = new Map();
    for (const [gid, , styles] of GROUPS) for (const s of styles) styleToGroup.set(s, gid);
    edm = new Map();   // 风格下标 → [显示名, 大类 id]，只留电音相关的
    labels.forEach((label, i) => {
      let name = null;
      if (label.startsWith("Electronic---")) name = label.split("---").slice(1).join("---");
      else if (EXTRA_EDM[label]) name = EXTRA_EDM[label];
      if (name) edm.set(i, [name, styleToGroup.get(name) || "other"]);
    });
    post({ type: "ready", threads: ort.env.wasm.numThreads });
  })();
  loading.catch(() => { loading = null; });   // 失败了下次再试
  return loading;
}

// ---------- 分析 ----------
// 这边的进度（0–1）：频谱约占 5% 的时间，模型占其余
function progress(id, frac) { post({ type: "progress", id, frac }); }

// ---------- mel 频谱（模型的输入）----------
// 和 Essentia 的 TensorflowInputMusiCNN 算法相同，用 JS 直接算（逐帧调用 essentia.js 太慢，一首歌要 6 秒多）：
// 汉宁窗 → 512 点 FFT 的幅度谱 → 96 个 mel 频带（对幅度的平方加权求和，权重从 Essentia 导出）→ log10(1 + 10000·x)。
// 和 Essentia 的结果最大差 7e-6。
const FFT_LOG = 9;
const HANN = Float32Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));
const REV = Uint16Array.from({ length: FRAME }, (_, i) => {
  let r = 0;
  for (let b = 0; b < FFT_LOG; b++) r |= ((i >> b) & 1) << (FFT_LOG - 1 - b);
  return r;
});
const COS = Float64Array.from({ length: FRAME / 2 }, (_, k) => Math.cos((2 * Math.PI * k) / FRAME));
const SIN = Float64Array.from({ length: FRAME / 2 }, (_, k) => -Math.sin((2 * Math.PI * k) / FRAME));
let melFilters = null;   // [{ start, w: Float64Array }]，load() 里载入

// 512 点实数信号的幅度谱（前 257 个频点），普通的基 2 FFT
function fftMag(x, re, im, mag) {
  for (let i = 0; i < FRAME; i++) { re[REV[i]] = x[i]; im[REV[i]] = 0; }
  for (let size = 2; size <= FRAME; size <<= 1) {
    const half = size >> 1, step = FRAME / size;
    for (let i = 0; i < FRAME; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half;
        const tr = re[b] * COS[k] - im[b] * SIN[k];
        const ti = re[b] * SIN[k] + im[b] * COS[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  for (let k = 0; k <= FRAME / 2; k++) mag[k] = Math.fround(Math.sqrt(re[k] * re[k] + im[k] * im[k]));
}

// 分帧和 Essentia 的 FrameCutter（startFromZero=false、validFrameThresholdRatio=0）一样：
// 第 i 帧从 i*256-256 开始，不够的地方补 0，只要起点还在音频里就算一帧
function melFrames(pcm16, id) {
  const N = pcm16.length;
  const nFrames = Math.ceil((N + HOP) / HOP);
  const out = new Float32Array(nFrames * BANDS);
  const frame = new Float32Array(FRAME);
  const re = new Float64Array(FRAME), im = new Float64Array(FRAME), mag = new Float64Array(FRAME / 2 + 1);
  const report = Math.max(1, Math.floor(nFrames / 20));
  for (let i = 0; i < nFrames; i++) {
    const start = i * HOP - FRAME / 2;
    for (let j = 0; j < FRAME; j++) {
      const s = start + j;
      frame[j] = s >= 0 && s < N ? pcm16[s] * HANN[j] : 0;   // 写进 Float32Array 时按 32 位取整，和 Essentia 一样
    }
    fftMag(frame, re, im, mag);
    const o = i * BANDS;
    for (let b = 0; b < BANDS; b++) {
      const { start: k0, w } = melFilters[b];
      let e = 0;
      for (let j = 0; j < w.length; j++) { const m = mag[k0 + j]; e += w[j] * m * m; }
      out[o + b] = Math.log10(1 + 10000 * e);
    }
    if (i % report === 0) progress(id, 0.05 * (i / nFrames));
  }
  return { mel: out, nFrames };
}

async function runModel(mel, nFrames, id) {
  const nPatches = nFrames >= PATCH ? 1 + Math.floor((nFrames - PATCH) / PATCH_HOP) : 0;
  if (!nPatches) throw new UserError("音频太短（不到 5 秒），无法判断曲风。");
  const sumAct = new Float64Array(400), sumEmb = new Float64Array(1280);
  const per = PATCH * BANDS;
  for (let p0 = 0; p0 < nPatches; p0 += BATCH) {
    const b = Math.min(BATCH, nPatches - p0);
    const x = new Float32Array(b * per);
    for (let j = 0; j < b; j++) {
      const f0 = (p0 + j) * PATCH_HOP;
      x.set(mel.subarray(f0 * BANDS, (f0 + PATCH) * BANDS), j * per);
    }
    const input = new ort.Tensor("float32", x, [b, PATCH, BANDS]);
    const out = await session.run({ melspectrogram: input });
    const act = out.activations.data, emb = out.embeddings.data;
    for (let k = 0; k < act.length; k++) sumAct[k % 400] += act[k];
    for (let k = 0; k < emb.length; k++) sumEmb[k % 1280] += emb[k];
    input.dispose?.();
    out.activations.dispose?.();
    out.embeddings.dispose?.();
    progress(id, 0.05 + 0.95 * Math.min(1, (p0 + b) / nPatches));
  }
  const scores = new Float64Array(400), embMean = new Float64Array(1280);
  for (let k = 0; k < 400; k++) scores[k] = sumAct[k] / nPatches;
  for (let k = 0; k < 1280; k++) embMean[k] = sumEmb[k] / nPatches;
  return { scores, embMean, nPatches };
}

function round(x, d) { const m = 10 ** d; return Math.round(x * m) / m; }

// 与 analyze.py 后半段一模一样的汇总
function summarize(scores, embMean) {
  const order = Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]);

  // 1) 是不是电子乐：分数最高的 20 个风格里，各个 Discogs 一级分类各占多少
  const parentMass = new Map();
  for (const i of order.slice(0, 20)) {
    const parent = edm.has(i) ? "Electronic" : labels[i].split("---")[0];
    parentMass.set(parent, (parentMass.get(parent) || 0) + scores[i]);
  }
  let totalTop = 0;
  for (const v of parentMass.values()) totalTop += v;
  totalTop = totalTop || 1;
  const parents = [...parentMass].map(([name, v]) => ({ name, share: v / totalTop }))
    .sort((a, b) => b.share - a.share);
  const electronicShare = (parentMass.get("Electronic") || 0) / totalTop;

  // 2) 电音大类占比：成员风格分数相加（低于噪声线的不算），再在大类之间归一化
  const groupName = Object.fromEntries(GROUPS.map(([gid, name]) => [gid, name]));
  const groupMass = Object.fromEntries(GROUPS.map(([gid]) => [gid, 0]));
  for (const [i, [, gid]] of edm) if (scores[i] >= NOISE_FLOOR) groupMass[gid] += scores[i];
  let totalGroup = 0;
  for (const gid in groupMass) totalGroup += groupMass[gid];
  let groups = [];
  if (totalGroup > 0) {
    groups = GROUPS.map(([gid]) => gid).filter(gid => groupMass[gid] > 0)
      .map(gid => ({ id: gid, name: groupName[gid], share: groupMass[gid] / totalGroup }))
      .sort((a, b) => b.share - a.share);
  }

  // 3) 细分风格：模型对每个风格单独打的分
  const edmSorted = [...edm].sort((a, b) => scores[b[0]] - scores[a[0]]);
  const styles = edmSorted.slice(0, 8).map(([i, [name, gid]]) =>
    ({ name, group: gid, group_name: groupName[gid], score: scores[i] }));

  let verdict = null;
  if (groups.length) {
    const s = groups[0].share;
    verdict = { group: groups[0].name, level: s >= 0.6 ? "明确" : s >= 0.35 ? "偏向" : "混合" };
  }

  let houseSub = null;
  if (house && groups.length && groups[0].id === "house") {
    const d = house.dim, nC = house.classes.length;
    const z = new Float64Array(d);
    for (let k = 0; k < d; k++) z[k] = (embMean[k] - house.mean[k]) / house.scale[k];
    const logits = new Float64Array(nC);
    for (let c = 0; c < nC; c++) {
      let s = house.b[c];
      for (let k = 0; k < d; k++) s += house.W[c * d + k] * z[k];
      logits[c] = s;
    }
    const mx = Math.max(...logits);
    const p = Array.from(logits, v => Math.exp(v - mx));
    const sum = p.reduce((a, b) => a + b, 0);
    for (let c = 0; c < nC; c++) p[c] /= sum;
    const top = Array.from(p.keys()).sort((a, b) => p[b] - p[a]).slice(0, 3);
    houseSub = {
      items: top.map(c => ({ name: HOUSE_SUB_NAMES[house.classes[c]] || house.classes[c], prob: p[c] })),
      confident: p[top[0]] >= HOUSE_SUB_MIN_PROB,
    };
  }
  return { house_sub: houseSub, electronic_share: electronicShare, parents: parents.slice(0, 4), verdict, groups, styles };
}

// 返回结果里除 BPM、节拍、调性以外的部分（那几项来自 rhythm-worker.js）
async function analyze(id, pcm16) {
  await load();
  progress(id, 0);
  const ms = {};
  let t = performance.now();
  const { mel, nFrames } = melFrames(pcm16, id);
  ms.features = performance.now() - t;

  t = performance.now();
  const { scores, embMean, nPatches } = await runModel(mel, nFrames, id);
  ms.model = performance.now() - t;

  const sum = summarize(scores, embMean);
  return {
    version: ANALYSIS_VERSION,
    house_sub: sum.house_sub,
    duration_sec: round(pcm16.length / SR16, 1),
    electronic_share: sum.electronic_share,
    parents: sum.parents,
    verdict: sum.verdict,
    groups: sum.groups,
    styles: sum.styles,
    model: "Essentia Discogs-EffNet / genre_discogs400（CC BY-NC-SA 4.0）",
    engine: "browser",
    debug: { patches: nPatches, frames: nFrames, threads: ort.env.wasm.numThreads, ms },
  };
}

self.onmessage = async e => {
  const m = e.data;
  if (m.type === "warm") {
    load().catch(() => {});
    return;
  }
  if (m.type === "analyze") {
    try {
      const result = await analyze(m.id, m.pcm16);
      post({ type: "result", id: m.id, result });
    } catch (err) {
      const user = err instanceof UserError;
      post({ type: "error", id: m.id, user, message: user ? err.message : String(err && err.message || err) });
    }
  }
};
