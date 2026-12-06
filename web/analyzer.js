/* 曲风探针 网页版：页面这一侧。解码音频（浏览器自带的解码器），交给两个后台线程同时分析：
     analyzer-worker.js  曲风（mel 频谱 + Discogs-EffNet 模型）
     rhythm-worker.js    BPM、节拍、调性（essentia.js）
   两边算完后在这里拼成一份结果。给 app.js 用的接口：
     GP.decodeAudio(file)   → Promise<{ visual: AudioBuffer }>   画面用的单声道 22 kHz 版本
     GP.analyzeFile(file, onProgress) → Promise<分析结果>          结果格式与本地服务 /api/analyze 一样
     GP.warmAnalyzer()      提前开始下载模型（访客把文件拖进窗口时就调用，省几秒） */
(() => {
  "use strict";
  const GP = (window.GP = window.GP || { stages: {} });
  const here = document.currentScript.src;
  const version = new URL(here).search;   // ?v=…，worker 和它加载的文件都带上
  const WORKER_URL = {
    genre: new URL("analyzer-worker.js", here).href.split("?")[0] + version,
    rhythm: new URL("rhythm-worker.js", here).href.split("?")[0] + version,
  };
  const ROLES = ["genre", "rhythm"];
  // 每个线程第一次要下载的字节数（模型 + onnxruntime；essentia），线程报告真实大小之前先用它算进度
  const LOAD_EXPECT = { genre: 32876570, rhythm: 1987689 };

  const MAX_BYTES = 200 * 1024 * 1024;
  const MAX_SECONDS = 30 * 60;
  const SR = 44100, SR16 = 16000;
  // 节拍那边一次算完，没法报告进度，按曲风那边的速度估计：实测“节拍 + 调性”用时约是“频谱 + 模型”的 1.7–1.75 倍
  const RHYTHM_PACE = 1.75;

  class UserError extends Error {}

  // ---------- 后台分析线程 ----------
  const workers = { genre: null, rhythm: null };
  const loads = { genre: null, rhythm: null };   // 下载进度 { done, total, ready }
  let nextId = 1;
  const jobs = new Map();

  // 两个线程合起来的下载进度；都准备好了返回 null。
  // 下载完到能用之间还要编译、建模型，所以没准备好之前 done 不会等于 total（页面靠 done < total 判断还在加载）
  function loadProgress() {
    const s = ROLES.map(r => loads[r] || { done: 0, total: LOAD_EXPECT[r] });
    if (s.every(x => x.ready)) return null;
    const total = s.reduce((a, x) => a + x.total, 0);
    return { stage: "load", done: Math.min(s.reduce((a, x) => a + x.done, 0), total - 1), total };
  }

  function onLoadChange() {
    // 都准备好时发一次“加载完”，让页面从“正在加载分析模型”切到分析进度
    const msg = loadProgress() || { stage: "load", done: 1, total: 1 };
    for (const j of jobs.values()) j.onProgress(msg);
  }

  function getWorker(role) {
    if (workers[role]) return workers[role];
    const w = new Worker(WORKER_URL[role]);
    workers[role] = w;
    w.onmessage = e => {
      const m = e.data;
      if (m.type === "load") {
        loads[role] = { done: m.done, total: Math.max(m.total, m.done) };
        onLoadChange();
        return;
      }
      if (m.type === "ready") {
        const t = loads[role]?.total || LOAD_EXPECT[role];
        loads[role] = { done: t, total: t, ready: true };
        onLoadChange();
        return;
      }
      const job = jobs.get(m.id);
      if (!job || !job.reject) return;   // 已经失败或被放弃的分析，迟到的消息不管
      if (m.type === "progress") {
        if (role === "genre") {
          if (!job.gStart) job.gStart = performance.now();
          job.gFrac = m.frac;
        } else if (!job.rStart) job.rStart = performance.now();
        tick(job);
      } else if (m.type === "result") {
        job.parts[role] = m.result;
        if (role === "genre") job.gEnd = performance.now();
        if (job.parts.genre && job.parts.rhythm) job.resolve(job.parts);
        else tick(job);
      } else if (m.type === "error") {
        job.reject(m.user ? new UserError(m.message) : new Error(m.message));
      }
    };
    w.onerror = e => {
      // 线程整个挂了（比如内存不够）：进行中的分析都失败，下次重新建一个
      const err = new Error(e.message || "分析线程出错");
      for (const j of jobs.values()) j.reject?.(err);
      w.terminate();
      workers[role] = null;
      loads[role] = null;
    };
    return w;
  }

  function warm() {
    for (const r of ROLES) getWorker(r).postMessage({ type: "warm" });
  }
  GP.warmAnalyzer = warm;

  // 分析进度（0–1），只增不减，两边都算完之前最多到 99%
  function tick(job) {
    if (!job.gStart) return;   // 模型还没开始算（第一次用时可能还在下载）
    const now = performance.now();
    let frac = job.parts.genre ? 1 : job.gFrac;
    if (!job.parts.rhythm) {
      const gTime = job.parts.genre ? job.gEnd - job.gStart : job.gFrac > 0.02 ? (now - job.gStart) / job.gFrac : 0;
      const rFrac = gTime && job.rStart ? Math.min(0.97, (now - job.rStart) / (RHYTHM_PACE * gTime)) : 0;
      frac = Math.min(frac, rFrac);
    }
    job.frac = Math.max(job.frac, Math.min(0.99, frac));
    job.onProgress({ stage: "analyze", frac: job.frac });
  }

  // ---------- 解码：同一个文件只解一次，分析和画面共用 ----------
  const decoded = new WeakMap();

  function decodeOnce(file) {
    let p = decoded.get(file);
    if (!p) {
      p = decode(file);
      decoded.set(file, p);
    }
    return p;
  }

  async function decode(file) {
    if (file.size > MAX_BYTES) throw new UserError("文件太大（超过 200MB）。网页版只分析单曲。");
    const bytes = await file.arrayBuffer();
    const id = await trackId(bytes, file);
    let buf;
    try {
      // 解码成 44.1 kHz（和本地版分析节奏、调性用的采样率一样）
      buf = await new OfflineAudioContext(1, 1, SR).decodeAudioData(bytes);
    } catch {
      throw new UserError("浏览器解不了这个文件。请换成 MP3、FLAC、WAV 或 M4A 再试。");
    }
    if (buf.duration > MAX_SECONDS) throw new UserError("这段音频超过 30 分钟。网页版只分析单曲。");
    // 和 Essentia 的 MonoLoader 一样：各声道取平均
    const n = buf.length, ch = buf.numberOfChannels;
    const mono = new Float32Array(n);
    for (let c = 0; c < ch; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < n; i++) mono[i] += d[i];
    }
    if (ch > 1) for (let i = 0; i < n; i++) mono[i] /= ch;
    // 画面用的版本：两点取平均降到 22.05 kHz，省一半内存
    const half = n >> 1;
    const visual = new AudioBuffer({ numberOfChannels: 1, length: Math.max(1, half), sampleRate: SR / 2 });
    const v = visual.getChannelData(0);
    for (let i = 0; i < half; i++) v[i] = (mono[2 * i] + mono[2 * i + 1]) * 0.5;
    return { mono, visual, id };
  }

  // 画面要一个稳定的数字当随机种子：文件内容的 SHA-1 前 16 位（不支持时退回用文件名和大小）
  async function trackId(bytes, file) {
    try {
      if (crypto.subtle) {
        const h = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
        return Array.from(h.slice(0, 8), b => b.toString(16).padStart(2, "0")).join("");
      }
    } catch { /* 下面退回简单的哈希 */ }
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (const ch of `${file.name}|${file.size}|${file.lastModified}`) {
      h1 = Math.imul(h1 ^ ch.charCodeAt(0), 16777619) >>> 0;
      h2 = Math.imul(h2 ^ ch.charCodeAt(0), 2246822519) >>> 0;
    }
    return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
  }

  GP.decodeAudio = file => decodeOnce(file).then(d => ({ visual: d.visual }));

  // 降采样：libsamplerate 的线性插值（SRC_LINEAR）。本地版 MonoLoader(resampleQuality=4) 用的就是它，
  // essentia.js 没有编译进 libsamplerate，所以在这里照它的代码重写一遍（Python 里对比过，逐个采样点完全相同）
  function resampleLinear(x, inRate, outRate) {
    const f = Math.fround;
    const ratio = f(outRate / inRate);   // Essentia 用 32 位浮点存这个比例
    const step = 1 / ratio, n = x.length;
    const out = new Float32Array(Math.ceil(n * ratio) + 4);
    let o = 0, idx = 0;
    // 刚开始时“上一个采样”就是第一个采样
    while (idx < 1 && 1 + idx < n) { out[o++] = x[0]; idx += step; }
    let rem = idx - Math.floor(idx);
    let used = Math.round(idx - rem);
    idx = rem;
    while (used + idx < n) {
      const a = x[used - 1];
      out[o++] = a + idx * f(x[used] - a);   // 两个 32 位数相减先按 32 位取整，和 C 代码一样
      idx += step;
      rem = idx - Math.floor(idx);
      used += Math.round(idx - rem);
      idx = rem;
    }
    return out.slice(0, o);
  }

  function round(x, d) { const m = 10 ** d; return Math.round(x * m) / m; }

  // ---------- 分析一首歌 ----------
  // onProgress 收到 { stage: "decode" }、第一次下载模型时的 { stage: "load", done, total }，
  // 和 { stage: "analyze", frac }（0–1）
  GP.analyzeFile = async (file, onProgress = () => {}) => {
    const id = nextId++;
    // 先登记，解码期间模型下载的进度也能收到
    const job = { onProgress, parts: {}, frac: 0, gFrac: 0, gStart: 0, gEnd: 0, rStart: 0, resolve: null, reject: null };
    jobs.set(id, job);
    let timer = 0;
    try {
      onProgress({ stage: "decode", frac: 0 });
      warm();   // 解码的同时就开始下载模型
      const lp = loadProgress();
      if (lp) onProgress(lp);
      const d = await decodeOnce(file);
      if (!d.mono) throw new UserError("这个文件已经分析过了，请重新拖入");
      const pcm = d.mono;
      d.mono = null;   // 交给节拍线程（转移，不复制），这边不再留
      if (pcm.length / SR < 5) throw new UserError("音频太短（不到 5 秒），无法判断曲风。");

      const t0 = performance.now();
      const pcm16 = resampleLinear(pcm, SR, SR16);
      const resampleMs = performance.now() - t0;
      const parts = await new Promise((resolve, reject) => {
        job.resolve = resolve;
        job.reject = reject;
        getWorker("genre").postMessage({ type: "analyze", id, pcm16 }, [pcm16.buffer]);
        getWorker("rhythm").postMessage({ type: "analyze", id, pcm, sampleRate: SR }, [pcm.buffer]);
        timer = setInterval(() => tick(job), 250);
      });

      const g = parts.genre, r = parts.rhythm;
      return {
        ...g,
        bpm: r.bpm,
        key: r.key,
        beats: r.beats,
        elapsed_sec: round((performance.now() - t0) / 1000, 1),
        filename: file.name,
        track_id: d.id,
        debug: { ...g.debug, ms: { resample: resampleMs, ...g.debug.ms, ...r.ms } },
      };
    } finally {
      clearInterval(timer);
      job.reject = null;   // 之后再来的消息（比如另一边的结果）不再处理
      jobs.delete(id);
    }
  };
  GP.AnalyzerUserError = UserError;
})();
