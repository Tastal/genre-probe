/* 曲风探针 网页版：BPM、节拍和调性（Web Worker）。和曲风分析线程（analyzer-worker.js）同时运行，
   两边的结果由页面这一侧（analyzer.js）拼起来。和本地版 analyze.py 一样用 Essentia（这里是 essentia.js）：
   - BPM / 节拍：RhythmExtractor2013（multifeature，40–208 BPM）
   - 调性：KeyExtractor（braw）
   输入是 44.1 kHz 单声道（页面那边解码好、转移过来，不复制）。 */
"use strict";

// essentia.js 的“网页版”胶水代码默认运行在页面里，会读 document.currentScript；
// 在 worker 里给它一个空的 document，用完马上删掉
const fakeDocument = () => { self.document = { currentScript: null, title: "" }; };
fakeDocument();
importScripts(asset("vendor/essentia/essentia-wasm.web.js"), asset("vendor/essentia/essentia.js-core.min.js"));
delete self.document;

// 版本号跟着 worker 自己的网址走（?v=…），换版本时浏览器会重新下载这些文件
function asset(path) {
  return new URL(path, self.location.href).href.split("?")[0] + self.location.search;
}

const ESSENTIA_WASM_URL = asset("vendor/essentia/essentia-wasm.web.wasm");
const ESSENTIA_WASM_BYTES = 1987689;   // 预计大小，只用于进度条
const PITCH_CLASS = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8,
  A: 9, "A#": 10, Bb: 10, B: 11 };
const CAMELOT_MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"];
const CAMELOT_MINOR = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"];

class UserError extends Error {}

function post(msg) { self.postMessage(msg); }

let loading = null, essentia = null;

function load() {
  if (loading) return loading;
  loading = (async () => {
    post({ type: "load", done: 0, total: ESSENTIA_WASM_BYTES });
    let wasm;
    try {
      const res = await fetch(ESSENTIA_WASM_URL);
      if (!res.ok) throw new Error(String(res.status));
      wasm = new Uint8Array(await res.arrayBuffer());
    } catch {
      throw new UserError("分析模型下载失败，请检查网络后刷新页面再试。");
    }
    post({ type: "load", done: wasm.length, total: wasm.length });
    fakeDocument();
    let modReady;
    try { modReady = EssentiaWASM({ wasmBinary: wasm }); } finally { delete self.document; }
    essentia = new Essentia(await modReady);
    post({ type: "ready" });
  })();
  loading.catch(() => { loading = null; });   // 失败了下次再试
  return loading;
}

function round(x, d) { const m = 10 ** d; return Math.round(x * m) / m; }

function bpmConfidence(c) { return c >= 3.5 ? "高" : c >= 1.5 ? "中" : "低"; }

function camelot(key, scale) {
  const pc = PITCH_CLASS[key];
  if (pc == null) return null;
  return (scale === "minor" ? CAMELOT_MINOR : CAMELOT_MAJOR)[pc];
}

async function analyze(id, pcm, sampleRate) {
  await load();
  post({ type: "progress", id, stage: "rhythm" });   // 页面那边从这时开始估计节拍要算多久
  const ms = {};
  let t = performance.now();
  const v = essentia.arrayToVector(pcm);
  pcm = null;   // 已经拷进 essentia，这份不再需要
  try {
    const rh = essentia.RhythmExtractor2013(v, 208, "multifeature", 40);
    const beats = rh.ticks.size() ? Array.from(essentia.vectorToArray(rh.ticks), x => round(x, 3)) : [];
    const bpm = rh.bpm, bpmConf = rh.confidence;
    for (const k of ["ticks", "estimates", "bpmIntervals"]) rh[k]?.delete?.();
    ms.rhythm = performance.now() - t;

    t = performance.now();
    const ky = essentia.KeyExtractor(v, true, 4096, 4096, 12, 3500, 60, 25, 0.2, "braw", sampleRate, 0.0001, 440,
      "cosine", "hann");
    ms.key = performance.now() - t;
    return {
      bpm: {
        value: round(bpm, 1),
        confidence: bpmConfidence(bpmConf),
        confidence_raw: round(bpmConf, 2),
        half: round(bpm / 2, 1),
        double: round(bpm * 2, 1),
      },
      key: { key: ky.key, scale: ky.scale, camelot: camelot(ky.key, ky.scale), strength: round(ky.strength, 2) },
      beats,
      ms,
    };
  } finally {
    v.delete();
  }
}

self.onmessage = async e => {
  const m = e.data;
  if (m.type === "warm") {
    load().catch(() => {});
    return;
  }
  if (m.type === "analyze") {
    try {
      const result = await analyze(m.id, m.pcm, m.sampleRate);
      post({ type: "result", id: m.id, result });
    } catch (err) {
      const user = err instanceof UserError;
      post({ type: "error", id: m.id, user, message: user ? err.message : String(err && err.message || err) });
    }
  }
};
