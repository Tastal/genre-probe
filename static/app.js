/* 夜棱镜：共用引擎（上传、分析结果、拆轨、音频播放、给舞台提供每帧数据）。
   外观由 skin-*.css 决定，舞台画面由 stage-*.js 里的类决定，三套方案共用这一份逻辑。 */
(() => {
  "use strict";
  const GP = (window.GP = window.GP || { stages: {} });
  const root = document.documentElement;
  const ENCRYPTED = new Set(["ncm", "kgm", "kgma", "vpr", "qmc0", "qmc3", "qmcflac", "qmcogg", "mflac", "mgg", "kwm", "uc"]);
  const STEM_NAMES = { drums: "鼓", bass: "贝斯", other: "其他", vocals: "人声" };
  const STEM_SUBS = { drums: "Drums", bass: "Bass", other: "合成器、和声、音效", vocals: "Vocals" };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  // 网页版（data-mode="web"）：分析在访客的浏览器里做（web/analyzer.js），分轨按钮只收集“想用”的点击
  const WEB = root.dataset.mode === "web";

  const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;
  const fmtTime = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const nowSec = () => performance.now() / 1000;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(cls, text) {
    const b = el("button", cls, text);
    b.type = "button";
    return b;
  }
  // 进度条：样式表用 --p（0–1）画出已经走过的那一段
  function setRange(input, v) {
    input.value = v;
    const max = Number(input.max) || 0;
    input.style.setProperty("--p", max > 0 ? Math.min(1, Number(input.value) / max).toFixed(4) : "0");
  }
  document.addEventListener("input", e => { if (e.target.type === "range") setRange(e.target, e.target.value); });
  const announcer = document.getElementById("announcer");
  function announce(msg) {
    announcer.textContent = "";
    requestAnimationFrame(() => { announcer.textContent = msg; });
  }

  // ---------- 方案切换 ----------
  const SKINS = ["a", "c"];
  let skin = SKINS.includes(root.dataset.skin) ? root.dataset.skin : "a";
  root.dataset.skin = skin;
  const hosts = new Set();
  function setSkin(id) {
    if (!SKINS.includes(id) || id === skin) return;
    skin = id;
    root.dataset.skin = id;
    try { localStorage.setItem("gpSkin", id); } catch { /* 无痕模式下存不了，不影响使用 */ }
    for (const input of document.querySelectorAll('input[name="skin"]')) input.checked = input.value === id;
    for (const h of hosts) h.remount();
    if (activePlayer) activePlayer.drawOverview();
  }
  for (const input of document.querySelectorAll('input[name="skin"]')) {
    input.checked = input.value === skin;
    input.addEventListener("change", () => { if (input.checked) setSkin(input.value); });
  }

  // 方案 C 的三种画面
  try { GP.cStyle = localStorage.getItem("gpCStyle") || "2"; } catch { GP.cStyle = "2"; }
  if (root.dataset.cstyle) GP.cStyle = root.dataset.cstyle;   // 网页版可以在 <html data-cstyle> 里定死画面
  if (!["2", "b", "s", "r", "q", "g"].includes(GP.cStyle)) GP.cStyle = "2";
  for (const input of document.querySelectorAll('input[name="cstyle"]')) {
    input.checked = input.value === GP.cStyle;
    input.addEventListener("change", () => {
      if (!input.checked) return;
      GP.cStyle = input.value;
      try { localStorage.setItem("gpCStyle", input.value); } catch { /* 存不了不影响使用 */ }
      if (skin === "c") for (const h of hosts) h.remount();
    });
  }

  // ---------- 舞台宿主：管画布尺寸、换方案时换画布 ----------
  class StageHost {
    constructor(box, getFrame, seed) {
      this.box = box;
      this.getFrame = getFrame;
      this.seed = seed;
      this.mount();
      this.ro = new ResizeObserver(() => this.render());
      this.ro.observe(box);
      hosts.add(this);
    }
    mount() {
      if (this.stage && this.stage.dispose) this.stage.dispose();
      if (this.canvas) this.canvas.remove();
      const cv = document.createElement("canvas");
      cv.setAttribute("aria-hidden", "true");
      this.box.prepend(cv);
      this.canvas = cv;
      this.stage = new GP.stages[skin](cv, this.seed);
      this.stage.requestRender = () => this.render();  // 舞台自己需要重画时用（比如没播放时拖动视角）
    }
    remount() { this.mount(); this.render(); }
    // 换一个数据来源（演示数据 ↔ 真实的歌），画面按新的种子重新生成
    setSource(getFrame, seed) { this.getFrame = getFrame; this.seed = seed; this.remount(); }
    render() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(this.box.clientWidth * dpr), h = Math.round(this.box.clientHeight * dpr);
      if (!w || !h) return;
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
      const f = this.getFrame();
      f.w = w; f.h = h; f.dpr = dpr;
      this.stage.draw(f);
    }
    dispose() {
      this.ro.disconnect();
      hosts.delete(this);
      this.canvas.remove();
    }
  }
  if (document.fonts) document.fonts.addEventListener("loadingdone", () => { for (const h of hosts) h.render(); });

  // 第 beat 拍（0–16，可带小数）时某个频段的包络：每个十六分音符一格，带一点衰减
  function envAt(steps, beat) {
    const p = beat * 4, i = Math.floor(p), frac = p - i;
    const cur = steps[((i % 64) + 64) % 64] * Math.exp(-frac * 2.2);
    const prev = steps[(((i - 1) % 64) + 64) % 64] * Math.exp(-(frac + 1) * 2.2);
    return Math.max(cur, prev);
  }
  GP.envAt = envAt;

  // ---------- 首屏的演示数据（没有声音，只是让画面有内容） ----------
  const DEMO = (() => {
    const mk = () => ({ low: new Float32Array(64), mid: new Float32Array(64), high: new Float32Array(64) });
    const d = mk(), b = mk(), o = mk(), v = mk();
    for (let i = 0; i < 64; i++) {
      if (i % 4 === 0) d.low[i] = 1;
      if (i % 8 === 4) d.mid[i] = 0.9;
      if (i % 4 === 2) d.high[i] = 0.8; else if (i % 2 === 1) d.high[i] = 0.3;
      if (i % 4 === 2) b.low[i] = 1; else if (i % 4 === 3) b.low[i] = 0.6;
      if ([0, 3, 6, 10, 12, 14].includes(i % 16)) { o.mid[i] = 0.9; o.high[i] = 0.5; }
      const ph = i % 32;
      if (ph >= 8 && ph < 28) v.mid[i] = 0.45 + 0.5 * Math.abs(Math.sin(ph * 0.7));
    }
    const ringOf = s => {
      const r = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const st = i >> 2, f = (i & 3) / 4;
        r[i] = Math.max(s.low[st], s.mid[st], s.high[st]) * (1 - f * 0.55);
      }
      return r;
    };
    return ["drums", "bass", "other", "vocals"].map((name, i) => {
      const steps = [d, b, o, v][i];
      return { name, steps, ring: ringOf(steps), wave: new Float32Array(2048), freq: new Uint8Array(1024) };
    });
  })();

  const hero = { playing: false, start: 0, raf: 0 };
  function demoFrame() {
    const t = nowSec();
    if (!hero.playing) {
      return {
        t, playing: false, mode: "build", phase: null, beat: null, pass: -1, reduced: reducedMotion.matches,
        dropAge: null, idle: !reducedMotion.matches, winDur: 16 * 60 / 126,
        stems: DEMO.map(s => ({ name: s.name, on: true, joinAge: Infinity, level: 0, wave: null, freq: null, ring: s.ring, steps: s.steps })),
      };
    }
    const e = t - hero.start, total = e * (126 / 60);
    const pass = Math.floor(total / 16) % 6, beat = total % 16;
    const stems = DEMO.map((s, i) => {
      const on = i <= pass;
      const env = Math.max(envAt(s.steps.low, beat), envAt(s.steps.mid, beat), envAt(s.steps.high, beat) * 0.7);
      for (let j = 0; j < 2048; j++) {
        const x = j / 2048;
        s.wave[j] = env * (i === 0 ? (Math.sin(j * 12.9898 + t * 50) * 43758.5453 % 1) * 0.6
          : i === 1 ? Math.sin(x * 19 + t * 9) * 0.8
          : i === 2 ? (Math.sin(x * 60 + t * 5) + Math.sin(x * 97 + t * 3)) * 0.35
          : Math.sin(x * 40 + Math.sin(t * 5 + x * 6) * 2) * 0.6);
      }
      for (let k = 0; k < 1024; k++) {
        s.freq[k] = Math.max(0, Math.min(255, 255 * env * Math.exp(-k / (i === 1 ? 30 : 260)) * (0.65 + 0.35 * Math.sin(k * 0.13 + t * 3 + i))));
      }
      const joinAge = on ? (pass === i ? (beat / 16) * (16 * 60 / 126) : Infinity) : 0;
      return { name: s.name, on, joinAge, level: on ? env : 0, wave: s.wave, freq: s.freq, ring: s.ring, steps: s.steps };
    });
    const dropAge = pass >= 3 ? ((pass - 3) * 16 + beat) * (60 / 126) : null;
    return { t, playing: true, mode: "build", phase: beat / 16, beat, pass, dropAge, stems, reduced: reducedMotion.matches, winDur: 16 * 60 / 126 };
  }
  const DEMO_SEED = 20261129;
  const heroSection = document.querySelector(".hero");
  const playerUi = document.getElementById("player-ui");
  const heroHost = new StageHost(document.getElementById("hero-stage"), demoFrame, DEMO_SEED);
  const demoBtn = document.getElementById("demo-btn");
  function setDemo(on) {
    hero.playing = on;
    cancelAnimationFrame(hero.raf);
    demoBtn.textContent = on ? "停止演示" : "演示";
    if (on) {
      hero.start = nowSec();
      const loop = () => { heroHost.render(); hero.raf = requestAnimationFrame(loop); };
      loop();
    } else {
      heroHost.render();
    }
  }
  demoBtn.addEventListener("click", () => setDemo(!hero.playing));

  // 待机动画：还没放歌、也没在看演示时，画面缓慢地动（页面不可见或系统要求减少动效时不动）
  requestAnimationFrame(function idleLoop() {
    const mixDrawing = mixPlayer && mixPlayer.vis && mixPlayer.playing();  // 原曲在放时由它自己每帧画
    if (!activePlayer && !hero.playing && !mixDrawing && !reducedMotion.matches && !document.hidden) heroHost.render();
    requestAnimationFrame(idleLoop);
  });

  // ---------- 分析结果 ----------
  const resultsEl = document.getElementById("results");
  const tpl = document.getElementById("sheet-tpl");

  function rows(items, valueOf, labelOf, noteOf) {
    const wrap = el("div", "rows");
    items.forEach((it, i) => {
      const v = Math.max(0, Math.min(1, valueOf(it)));
      const row = el("div", "row");
      row.style.setProperty("--v", v.toFixed(4));
      row.style.setProperty("--i", i);
      const name = el("span", "name", labelOf(it));
      const note = noteOf ? noteOf(it) : null;
      if (note) name.append(el("em", null, note));
      const track = el("span", "track");
      track.setAttribute("aria-hidden", "true");
      track.append(el("span", "fill"));
      row.append(name, track, el("span", "pct", pct(valueOf(it), valueOf(it) < 0.1 ? 1 : 0)));
      wrap.append(row);
    });
    return wrap;
  }

  function spec(label, value, sub) {
    const s = el("div", "spec");
    s.append(el("div", "value", value), el("div", "label", label));
    if (sub) s.append(el("div", "sub", sub));
    return s;
  }

  function renderResult(card, r) {
    const body = card.querySelector(".body");
    body.replaceChildren();
    card.querySelector(".meta").textContent = fmtTime(r.duration_sec);

    const colMain = el("div", "col-main"), colSide = el("div", "col-side");
    const hs = r.house_sub;
    const mainName = r.verdict ? r.verdict.group.split("（")[0].trim() : "";
    if (r.verdict) {
      // 大标题 = 大类；下面一行：有把握的细分风格，否则是大类的说明（如 Hardstyle / Hardcore）
      const v = el("div", "verdict");
      const rest = r.verdict.group.split("（")[1];
      v.append(el("p", "genre", mainName));
      if (hs && hs.confident) v.append(el("p", "genre-sub pick", hs.items[0].name));
      else if (rest) v.append(el("p", "genre-sub", rest.replace("）", "")));
      colMain.append(v);
    }
    if (r.electronic_share < 0.5) {
      const others = r.parents.filter(p => p.name !== "Electronic").map(p => `${p.name} ${pct(p.share)}`).join("、");
      colMain.append(el("p", "warn", `电子乐占比仅 ${pct(r.electronic_share)}，结果仅供参考`));
    }

    const specs = el("div", "specs");
    const b = r.bpm, k = r.key;
    specs.append(
      spec("BPM", String(Math.round(b.value)), b.confidence === "低" ? `或 ${Math.round(b.half)} / ${Math.round(b.double)}` : null),
      spec("调性", `${k.key} ${k.scale === "minor" ? "小调" : "大调"}`)
    );
    colMain.append(specs);

    if (r.groups.length) {
      const sec = el("section", "block groups");
      sec.append(el("h3", null, "曲风"));
      const strip = el("div", "strip");
      strip.setAttribute("aria-hidden", "true");
      r.groups.slice(0, 6).forEach((g, i) => {
        const seg = el("i");
        seg.style.flexGrow = Math.max(0.004, g.share).toFixed(4);
        seg.style.setProperty("--i", i);
        strip.append(seg);
      });
      sec.append(strip, rows(r.groups.slice(0, 3), g => g.share, g => g.name.split("（")[0]));
      colSide.append(sec);
    }
    // 细分风格只有一栏：House 用自己训练的子风格分类头（8 类新派 House），其他大类用 Discogs 的风格分数，
    // 去掉和大类同名的那一项（大类是 House 时再列一个“House”没有信息量）
    const fine = hs
      ? hs.items.map(s => ({ name: s.name, v: s.prob }))
      : r.styles.filter(s => s.name !== mainName).slice(0, 3).map(s => ({ name: s.name, v: s.score }));
    if (fine.length) {
      const sec = el("section", "block styles");
      sec.append(el("h3", null, "细分风格"), rows(fine, s => s.v, s => s.name));
      colSide.append(sec);
    }
    if (r.track_id) addSplitSection(colMain, r);
    body.append(colMain, colSide);
    body.hidden = false;
  }

  function showError(card, msg) {
    const body = card.querySelector(".body");
    body.replaceChildren(el("p", "error", msg));
    body.hidden = false;
  }

  function addCard(file) {
    const card = tpl.content.firstElementChild.cloneNode(true);
    card.querySelector(".title").textContent = file.name.replace(/\.[a-z0-9]{2,5}$/i, "");
    resultsEl.prepend(card);
    return card;
  }

  // ---------- 拆轨 ----------
  let activePlayer = null;

  // “拆成四层”按钮放在“把歌拖到这里”旁边
  const splitSlot = document.getElementById("split-slot");
  let splitToken = 0;

  function addSplitSection(_body, r) {
    const btn = button("btn primary split-btn", "分轨");
    if (WEB) {
      // 网页版还没有分轨：点了弹出提示框说明，按钮保持原样；并记一次“想用”（每首歌只记一次）
      let counted = false;
      btn.addEventListener("click", () => {
        showSplitSoon();
        if (!counted) { counted = true; GP.track?.("split_click"); }
      });
    } else {
      btn.addEventListener("click", () => startSeparation(r, btn));
    }
    splitSlot.replaceChildren(btn);
  }

  // 网页版的“分轨即将上线”提示框：第一次用到时才建。Esc、“知道了”、点框外的暗处都能关，关了焦点回到分轨按钮
  let splitSoon = null;
  function showSplitSoon() {
    if (!splitSoon) {
      splitSoon = el("dialog", "soon-dialog");
      splitSoon.setAttribute("aria-labelledby", "soon-title");
      // 内容包一层：点到这层以外（也就是框外的暗处）时，事件目标才是 dialog 本身
      const body = el("div", "soon-body");
      const h = el("h2", null, "分轨即将上线");
      h.id = "soon-title";
      const p = el("p", null, "把这首歌拆成鼓、贝斯、人声和其他乐器四层，每一层都能单独听。");
      const ok = button("btn primary", "知道了");
      ok.addEventListener("click", () => splitSoon.close());
      body.append(h, p, ok);
      splitSoon.append(body);
      splitSoon.addEventListener("click", e => { if (e.target === splitSoon) splitSoon.close(); });
      document.body.append(splitSoon);
    }
    splitSoon.showModal();
  }

  async function startSeparation(r, btn) {
    const token = ++splitToken;
    const ctx = new AudioContext();  // 在点击时创建，浏览器才允许发声
    btn.disabled = true;
    btn.textContent = "分轨中…";
    splitSlot.querySelector(".error")?.remove();
    try {
      const res = await fetch("/api/separate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ track_id: r.track_id }),
      });
      const info = await res.json().catch(() => ({ error: `服务返回了无法识别的结果（${res.status}）` }));
      if (!res.ok || info.error) throw new Error(info.error || `拆轨失败（${res.status}）`);
      btn.textContent = "载入中…";
      const buffers = await Promise.all(info.stems.map(async s => {
        const resp = await fetch(s.url);
        if (!resp.ok) throw new Error("音轨载入失败");
        return ctx.decodeAudioData(await resp.arrayBuffer());
      }));
      if (token !== splitToken || !btn.isConnected) { ctx.close(); return; }  // 等待期间已经换了另一首歌
      // 原曲正在放的话，分轨后从同一个位置接着放（自由混音）；没在放就照旧从头逐层叠加
      const resumeAt = mixPlayer && !mixPlayer.audio.paused ? mixPlayer.audio.currentTime : null;
      disposeMix();
      if (activePlayer) activePlayer.dispose();
      setDemo(false);
      activePlayer = new LayerPlayer(playerUi, ctx, info, buffers, () => { demoBtn.hidden = false; });
      demoBtn.hidden = true;
      splitSlot.replaceChildren();
      // 整页只有最上面那一个图：回到那里
      heroSection.scrollIntoView({ block: "start", behavior: reducedMotion.matches ? "auto" : "smooth" });
      if (resumeAt != null) {
        activePlayer.setMode("free");
        activePlayer.offset = Math.min(resumeAt, activePlayer.duration - 0.05);
      }
      activePlayer.play();
      announce(`${r.filename} 分轨完成，开始播放`);
    } catch (e) {
      ctx.close();
      if (token !== splitToken) return;
      btn.disabled = false;
      btn.textContent = "重试"; 
      splitSlot.append(el("p", "error", e.message || "分轨失败"));
      announce(e.message || "分轨失败");
    }
  }

  // ---------- 原曲播放：拖进来就能听、能拖进度条，不用等分轨（MixPlayer 在 LayerPlayer 后面） ----------
  let mixPlayer = null;

  function createMixPlayer(file) {
    disposeMix();
    mixPlayer = new MixPlayer(file);
    demoBtn.hidden = true;
  }

  function disposeMix() {
    if (!mixPlayer) return;
    const m = mixPlayer;
    mixPlayer = null;
    m.dispose();
    if (!activePlayer) demoBtn.hidden = false;
  }

  // 把一段音频（16 拍）算成画面要用的数据：256 点的音量轮廓 + 64 个十六分音符格子的低 / 中 / 高频能量。
  // bands 为真时另外给出低 / 中 / 高三个频段各自的音量轮廓（分轨前用原曲画画面时，拿频段代替四轨）。
  function analyzeWindow(buffer, t0, t1, bands = false) {
    const sr = buffer.sampleRate, len = buffer.length;
    const a = Math.floor(t0 * sr), n = Math.max(1, Math.floor(t1 * sr) - a);
    const c0 = buffer.getChannelData(0), c1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : c0;
    const ring = new Float32Array(256), low = new Float32Array(64), mid = new Float32Array(64), high = new Float32Array(64);
    const rLo = bands ? new Float32Array(256) : null, rMi = bands ? new Float32Array(256) : null, rHi = bands ? new Float32Array(256) : null;
    const kL = 1 - Math.exp(-2 * Math.PI * 160 / sr), kH = 1 - Math.exp(-2 * Math.PI * 4000 / sr);
    let l1 = 0, l2 = 0;
    for (let j = 0; j < n; j++) {
      const idx = a + j;
      const x = idx >= 0 && idx < len ? (c0[idx] + c1[idx]) * 0.5 : 0;
      l1 += kL * (x - l1);
      l2 += kH * (x - l2);
      const lo = Math.abs(l1), mi = Math.abs(l2 - l1), hi = Math.abs(x - l2), ax = Math.abs(x);
      const ri = (j * 256 / n) | 0, si = (j * 64 / n) | 0;
      if (ax > ring[ri]) ring[ri] = ax;
      if (bands) {
        if (lo > rLo[ri]) rLo[ri] = lo;
        if (mi > rMi[ri]) rMi[ri] = mi;
        if (hi > rHi[ri]) rHi[ri] = hi;
      }
      if (lo > low[si]) low[si] = lo;
      if (mi > mid[si]) mid[si] = mi;
      if (hi > high[si]) high[si] = hi;
    }
    // 只留“新敲下去”的部分：减掉上一格拖下来的余音，持续音就不会把每一格都点亮
    const onsets = arr => {
      const out = new Float32Array(64);
      for (let i = 0; i < 64; i++) out[i] = Math.max(0, arr[i] - 0.6 * arr[(i + 63) % 64]);
      return out;
    };
    const out = { ring, steps: { low: onsets(low), mid: onsets(mid), high: onsets(high) } };
    if (bands) out.bandRings = { low: rLo, mid: rMi, high: rHi };
    return out;
  }
  const maxOf = arr => { let m = 0; for (const v of arr) if (v > m) m = v; return m; };
  const scale = (arr, k) => { for (let i = 0; i < arr.length; i++) arr[i] = Math.min(1.5, arr[i] * k); };

  // 以某个 16 拍窗口（各层各一份）为基准定下参考音量，之后每个窗口都按它归一化
  function refsOf(base) {
    const globalRing = Math.max(1e-6, ...base.map(w => maxOf(w.ring)));
    return base.map(w => {
      const bandMax = Math.max(maxOf(w.steps.low), maxOf(w.steps.mid), maxOf(w.steps.high), 1e-6);
      return {
        ring: Math.max(maxOf(w.ring), globalRing * 0.35),
        low: Math.max(maxOf(w.steps.low), bandMax * 0.3),
        mid: Math.max(maxOf(w.steps.mid), bandMax * 0.3),
        high: Math.max(maxOf(w.steps.high), bandMax * 0.3),
      };
    });
  }
  function normalizeWin(w, r) {
    scale(w.ring, 1 / r.ring);
    scale(w.steps.low, 1 / r.low);
    scale(w.steps.mid, 1 / r.mid);
    scale(w.steps.high, 1 / r.high);
    return w;
  }

  // 让整页跟着音乐动：把底鼓、贝斯、整体音量写成 CSS 变量，各套样式自己决定怎么用。f = 正在播放时的一帧，没在播放传 null
  let pageDropped = false;
  function pulsePage(f) {
    let kick = 0, bass = 0, sum = 0, n = 0;
    if (f && f.beat != null && !f.reduced) {
      for (const st of f.stems) {
        if (!st.on) continue;
        sum += st.level; n++;
        if (st.name === "drums") kick = Math.min(1, envAt(st.steps.low, f.beat));
        if (st.name === "bass") bass = st.level;
      }
    }
    root.style.setProperty("--kick", kick.toFixed(3));
    root.style.setProperty("--bass", bass.toFixed(3));
    root.style.setProperty("--level", (n ? sum / n : 0).toFixed(3));
    root.style.setProperty("--layers", f ? n : 0);
    const dropped = !!(f && f.dropAge != null && f.dropAge >= 0);
    if (dropped !== pageDropped) { pageDropped = dropped; root.toggleAttribute("data-drop", dropped); }
  }

  // 一轨的实时电平：按这一轨自己最近的最大音量来换算，安静的轨也能看出在“动”
  function readTap(s) {
    s.analyser.getFloatTimeDomainData(s.waveBuf);
    s.analyser.getByteFrequencyData(s.freqBuf);
    let sum = 0;
    for (let i = 0; i < s.waveBuf.length; i += 2) sum += s.waveBuf[i] * s.waveBuf[i];
    const rms = Math.sqrt(sum / (s.waveBuf.length / 2));
    s.levelPeak = Math.max(rms, (s.levelPeak || 0.02) * 0.997, 0.02);
    s.level = Math.min(1, rms / s.levelPeak);
  }

  class LayerPlayer {
    constructor(rootEl, ctx, info, buffers, onDispose) {
      this.root = rootEl;
      this.ctx = ctx;
      this.info = info;
      this.onDispose = onDispose;
      this.loop = info.loop;
      this.loopDur = this.loop.end - this.loop.start;
      this.beats = info.beats || [];
      this.mode = "build";
      this.offset = 0;
      this.muted = new Set();
      this.solo = new Set();
      this.sources = [];
      this.timers = [];
      this.playing = false;
      this.raf = 0;
      this.windows = new Map();

      this.stems = info.stems.map((s, i) => ({ ...s, buffer: buffers[i] }));
      // 细分层（底鼓、镲片、超低频……）：只在自由混音里用，点“细分”时才载入，收起就释放
      for (const s of this.stems) {
        s.kids = (s.children || []).map(c => ({ ...c, parent: s, buffer: null, off: false }));
        s.open = false;
      }
      this.duration = Math.max(...buffers.map(b => b.duration));
      // 逐层叠加的顺序：循环段里有声音的轨，按 鼓 → 贝斯 → 其他 → 人声

      // 以循环段为基准定下各轨、各频段的参考音量，之后每个 16 拍窗口都按它归一化
      const base = this.stems.map(s => analyzeWindow(s.buffer, this.loop.start, this.loop.end));
      this.refs = refsOf(base);
      this.windows.set(0, base.map((w, i) => this.normalize(w, i)));
      this.planBuild();

      this.master = ctx.createGain();
      this.master.connect(ctx.destination);
      for (const s of this.stems) {
        s.gain = ctx.createGain();
        s.analyser = ctx.createAnalyser();
        s.analyser.fftSize = 2048;
        s.analyser.smoothingTimeConstant = 0.6;
        s.waveBuf = new Float32Array(s.analyser.fftSize);
        s.freqBuf = new Uint8Array(s.analyser.frequencyBinCount);
        s.level = 0;
        s.gain.connect(s.analyser);
        s.analyser.connect(this.master);
        // 细分层的声音先汇到所属那一轨的音量节点，画面和电平照旧只看四轨
        for (const k of s.kids) { k.gain = ctx.createGain(); k.gain.connect(s.gain); }
      }
      this.buildUI();
      this.renderFrame();
    }

    normalize(w, i) { return normalizeWin(w, this.refs[i]); }

    // ---- 逐层叠加的安排 ----
    // 不循环同一段：从 drop 往前倒推几个 4 小节连着放，每过 4 小节加一层，最后一层进来时正好是 drop，然后一路往下播。
    // 如果 drop 前面那几段里对应的轨没声音（比如 drop 前是一段没有鼓的铺垫），就把终点往 drop 里面挪几个 4 小节。
    planBuild() {
      // 第一步：整首歌里有哪些层。用整首的音量轮廓（每轨 1200 个点）按 16 拍窗口取平均。
      const dur = this.info.duration_sec || this.duration;
      const lvl = (k, st) => {
        const [t0, t1] = this.windowBounds(k), n = st.peaks.length;
        const a = Math.max(0, Math.floor((t0 / dur) * n)), b = Math.min(n, Math.ceil((t1 / dur) * n));
        let sum = 0;
        for (let x = a; x < b; x++) sum += st.peaks[x];
        return b > a ? sum / (b - a) : 0;
      };
      let kMin = 0, kMax = 0;
      while (this.windowBounds(kMin - 1)[0] >= 0) kMin--;
      while (this.windowBounds(kMax + 1)[1] <= this.duration) kMax++;
      const ks = [];
      for (let k = kMin; k <= kMax; k++) ks.push(k);
      const table = new Map(this.stems.map(st => [st, new Map(ks.map(k => [k, lvl(k, st)]))]));
      // 每轨“正常响”的音量：取它各个窗口里第 90 百分位，不被个别特别响的窗口带偏
      const top = new Map(this.stems.map(st => {
        const v = [...table.get(st).values()].sort((a, b) => a - b);
        return [st, v[Math.floor((v.length - 1) * 0.9)] || 1e-6];
      }));
      const loudest = Math.max(...top.values(), 1e-6);
      const rel = (k, st) => Math.min(1, (table.get(st).get(k) || 0) / top.get(st) / 0.45);  // 1 = 这一段里它确实在
      for (const st of this.stems) {
        const share = ks.filter(k => rel(k, st) >= 1).length / ks.length;
        st.inSong = top.get(st) >= loudest * 0.12 && share >= 0.12;  // 够响，而且不是只出现一两下
      }
      // 只让听得清的层单独亮相；“其他”里合成器、铺底、音效混在一起，等最后“全部”时再进来
      this.order = this.stems.filter(st => st.inSong && st.name !== "other");
      if (!this.order.length) this.order = this.stems.filter(st => st.inSong);
      if (!this.order.length) { this.order = [...this.stems]; for (const st of this.stems) st.inSong = true; }
      const N = this.order.length, present = this.stems.filter(st => st.inSong);

      // 第二步：找“全部”落在哪个窗口。要求前面 N 段里，轮到谁亮相谁就确实有声音；
      // 在满足这一条的位置里，再挑已加入的层没有中途消失、最后一段最响最像 drop 的。
      const peakOf = new Map(this.stems.map(st => [st, Math.max(...table.get(st).values(), 1e-6)]));
      const mix = k => { let m = 0; for (const st of this.stems) m += table.get(st).get(k) || 0; return m; };
      const maxMix = Math.max(...ks.map(mix), 1e-6);
      let best = null;
      for (const k of ks) {
        if (k - N < kMin) continue;
        let own = 1, stay = 0, pairs = 0;
        this.order.forEach((st, j) => {
          own = Math.min(own, rel(k - N + j, st));
          for (let q = j + 1; q < N; q++) { stay += rel(k - N + q, st); pairs++; }
        });
        // “全部”这一段新进来的是“其他”（主旋律、合成器），所以它在这一段要够响，才像 drop
        const rest = present.filter(st => !this.order.includes(st));
        const pool = rest.length ? rest : present;
        const full = pool.reduce((a, st) => a + (table.get(st).get(k) || 0) / peakOf.get(st), 0) / pool.length;  // 相对它自己最响的那一段
        const rise = Math.max(0, Math.min(1, (mix(k) - mix(k - 1)) / maxMix));
        // “全部”这一段里鼓和贝斯也得在（否则是铺垫段，不是 drop）；分数接近时取靠前的那个
        let core = 1;
        for (const st of this.order) if (st.name !== "vocals") core = Math.min(core, rel(k, st));
        const early = 0.05 * ((k - kMin) / Math.max(1, kMax - kMin));
        const score = own * core * (0.15 + 0.2 * (pairs ? stay / pairs : 1) + 0.4 * full + 0.25 * (mix(k) / maxMix)) + 0.06 * rise - early;
        if (!best || score > best.score) best = { k, lead: N, score, own };
      }
      if (!best) {  // 歌太短，前面排不下这么多段
        let lead = N;
        while (lead > 0 && kMin > -lead) lead--;
        best = { k: 0, lead };
      }
      this.dropK = best.k;        // “全部”那一段所在的窗口（0 = 服务器挑的那段）
      this.lead = best.lead;      // 它之前有几段
      this.skip = N - best.lead;  // 前面不够长时，开头就一起出现的层数
      for (const st of this.stems) {
        const idx = this.order.indexOf(st);
        st.joinSeg = idx >= 0 ? Math.max(0, idx - this.skip) : this.lead;
      }
      this.buildStart = this.segBounds(0)[0];
    }
    segBounds(p) { return this.windowBounds(this.dropK - this.lead + p); }

    // ---- 16 拍窗口：第 0 个窗口就是服务器挑的那段，前后按节拍往外推 ----
    beatTime(i) {
      const b = this.beats, n = b.length, avg = this.loopDur / 16;
      if (i < 0) return b[0] + i * avg;
      if (i >= n) return b[n - 1] + (i - (n - 1)) * avg;
      return b[i];
    }
    hasGrid() { return this.loop.start_beat != null && this.beats.length > 16; }
    windowBounds(k) {
      if (!this.hasGrid()) return [this.loop.start + k * this.loopDur, this.loop.start + (k + 1) * this.loopDur];
      const i0 = this.loop.start_beat + 16 * k;
      return [this.beatTime(i0), this.beatTime(i0 + 16)];
    }
    locate(pos) {
      if (!this.hasGrid()) {
        const rel = (pos - this.loop.start) / this.loopDur, k = Math.floor(rel);
        return { k, phase: rel - k };
      }
      const b = this.beats, n = b.length, avg = this.loopDur / 16;
      let bf;
      if (pos < b[0]) bf = (pos - b[0]) / avg;
      else if (pos >= b[n - 1]) bf = n - 1 + (pos - b[n - 1]) / avg;
      else {
        let lo = 0, hi = n - 1;
        while (lo < hi) { const m = (lo + hi + 1) >> 1; b[m] <= pos ? (lo = m) : (hi = m - 1); }
        bf = lo + (pos - b[lo]) / Math.max(1e-6, b[lo + 1] - b[lo]);
      }
      const rel = bf - this.loop.start_beat, k = Math.floor(rel / 16);
      return { k, phase: (rel - 16 * k) / 16 };
    }
    windowData(k) {
      let w = this.windows.get(k);
      if (!w) {
        const [t0, t1] = this.windowBounds(k);
        w = this.stems.map((s, i) => this.normalize(analyzeWindow(s.buffer, t0, t1), i));
        if (this.windows.size > 20) {
          for (const key of this.windows.keys()) if (key !== 0) { this.windows.delete(key); break; }
        }
        this.windows.set(k, w);
      }
      return w;
    }

    buildUI() {
      const wrap = el("div", "player");
      const head = el("div", "transport");
      const modes = el("div", "modes");
      modes.setAttribute("role", "group");
      modes.setAttribute("aria-label", "播放方式");
      this.modeBtns = {};
      for (const [m, label] of [["build", "逐层叠加"], ["free", "自由混音"]]) {
        const b = button("mode", label);
        b.addEventListener("click", () => this.setMode(m));
        this.modeBtns[m] = b;
        modes.append(b);
      }
      this.playBtn = button("play", "播放");
      this.playBtn.addEventListener("click", () => (this.playing ? this.stop() : this.play()));
      head.append(modes, this.playBtn);

      this.caption = document.getElementById("caption");
      this.capNum = this.caption.querySelector(".cap-num");
      this.capName = this.caption.querySelector(".cap-name");
      this.caption.hidden = false;

      this.passList = el("ol", "passes");
      this.passList.setAttribute("aria-label", "叠加顺序");
      const addPass = (names, label) => {
        const li = el("li", "pass");
        const dots = el("span", "dots");
        dots.setAttribute("aria-hidden", "true");
        for (const n of names) { const d = el("i"); d.dataset.stem = n; dots.append(d); }
        li.append(dots, el("span", "lbl", label));
        this.passList.append(li);
      };
      if (this.lead > 0) {
        const firstGroup = this.order.slice(0, this.skip + 1);
        addPass(firstGroup.map(s => s.name), firstGroup.map(s => STEM_NAMES[s.name]).join(" + "));
        for (const s of this.order.slice(this.skip + 1)) addPass([s.name], STEM_NAMES[s.name]);
      }
      addPass(this.stems.filter(s => s.inSong).map(s => s.name), "全部");

      this.chips = el("div", "chips");
      for (const s of this.stems) {
        const chip = el("div", "chip");
        chip.dataset.stem = s.name;
        const tg = button("chip-toggle");
        tg.append(el("span", "chip-name", STEM_NAMES[s.name] || s.name));
        tg.setAttribute("aria-label", `${STEM_NAMES[s.name]}开关`);
        tg.addEventListener("click", () => this.toggle(s, "mute"));
        const solo = button("solo", "独奏");
        solo.setAttribute("aria-label", `${STEM_NAMES[s.name]}独奏`);
        solo.addEventListener("click", () => this.toggle(s, "solo"));
        chip.append(tg, solo);
        Object.assign(s, { chip, toggleBtn: tg, soloBtn: solo });
        this.chips.append(chip);
        if (s.kids.length) {
          const more = button("expand", "细分");
          more.setAttribute("aria-expanded", "false");
          more.setAttribute("aria-label", `${STEM_NAMES[s.name]}细分`);
          more.addEventListener("click", () => this.toggleKids(s));
          chip.append(more);
          const row = el("div", "kids");
          row.dataset.stem = s.name;
          row.setAttribute("role", "group");
          row.setAttribute("aria-label", `${STEM_NAMES[s.name]}的细分层`);
          row.hidden = true;
          for (const k of s.kids) {
            k.btn = button("kid", k.label);
            k.btn.setAttribute("aria-pressed", "true");
            k.btn.addEventListener("click", () => this.toggleKid(k));
            row.append(k.btn);
          }
          Object.assign(s, { expandBtn: more, kidsRow: row });
          this.chips.append(row);
        }
      }

      this.seekWrap = el("div", "seek");
      this.overview = document.createElement("canvas");
      this.overview.className = "overview";
      this.overview.setAttribute("aria-hidden", "true");
      this.seek = document.createElement("input");
      Object.assign(this.seek, { type: "range", min: 0, max: this.duration, step: 0.1, value: 0 });
      this.seek.setAttribute("aria-label", "播放位置");
      this.timeText = el("span", "time", "");
      const seekTo = t => {
        this.offset = Math.max(0, Math.min(this.duration - 0.05, t));
        if (this.playing) { this.stopSources(); this.startFree(this.offset); }
        this.renderFrame();
      };
      this.seek.addEventListener("input", () => seekTo(Number(this.seek.value)));
      this.overview.addEventListener("pointerdown", e => {
        const r = this.overview.getBoundingClientRect();
        seekTo(((e.clientX - r.left) / r.width) * this.duration);
      });
      this.seekWrap.append(this.overview, this.seek, this.timeText);

      this.hint = el("p", "hint", "");
      wrap.append(head, this.passList, this.chips, this.seekWrap, this.hint);
      this.wrap = wrap;
      this.root.replaceChildren(wrap);
      this.host = heroHost;  // 用页面最上面那一个舞台
      heroHost.setSource(() => this.frame(), parseInt(String(this.info.track_id || "0").slice(0, 8), 16) || 1);
      this.ro = new ResizeObserver(() => this.drawOverview());
      this.ro.observe(this.overview);
      this.updateModeUI();
    }

    setCaption(num, name, stem) {
      if (this.capNum.textContent !== num) this.capNum.textContent = num;
      if (this.capName.textContent !== name) this.capName.textContent = name;
      if (stem) this.caption.dataset.stem = stem; else delete this.caption.dataset.stem;
    }

    updateModeUI() {
      const build = this.mode === "build";
      this.wrap.dataset.mode = this.mode;
      for (const [m, b] of Object.entries(this.modeBtns)) b.setAttribute("aria-pressed", String(m === this.mode));
      this.passList.hidden = !build;
      this.chips.hidden = build;
      this.seekWrap.hidden = build;
      for (const s of this.stems) {
        s.toggleBtn.setAttribute("aria-pressed", String(!this.muted.has(s)));
        s.soloBtn.setAttribute("aria-pressed", String(this.solo.has(s)));
        s.chip.dataset.on = this.gainFor(s) > 0 ? "1" : "0";
      }
      if (build) {
        const skipped = this.stems.filter(s => !s.inSong).map(s => STEM_NAMES[s.name]);
        this.hint.textContent = skipped.length ? `本曲无${skipped.join("、")}` : "";
        if (!this.playing) this.setCaption("", "逐层叠加");
      } else {
        this.hint.textContent = this.info.note || "";
        if (!this.playing) this.setCaption("", "自由混音");
      }
      this.hint.hidden = !this.hint.textContent;
      this.drawOverview();
    }

    setMode(m) {
      if (m === this.mode) return;
      this.stop();
      this.mode = m;
      this.updateModeUI();
      this.renderFrame();
    }

    gainFor(s) {
      if (this.solo.size) return this.solo.has(s) ? 1 : 0;
      return this.muted.has(s) ? 0 : 1;
    }

    toggle(s, kind) {
      if (this.mode !== "free") return;
      const set = kind === "solo" ? this.solo : this.muted;
      set.has(s) ? set.delete(s) : set.add(s);
      const now = this.ctx.currentTime;
      for (const x of this.stems) {
        x.gain.gain.cancelScheduledValues(now);
        x.gain.gain.setTargetAtTime(this.gainFor(x), now, 0.01);
      }
      this.updateModeUI();
      this.renderFrame();
    }

    // 展开 / 收起一轨的细分层。展开后这一轨改由几个细分层一起播放（加起来和原来一样），可以单独开关。
    async toggleKids(s) {
      if (s.loadingKids) return;
      if (!s.open) {
        s.loadingKids = true;
        s.expandBtn.disabled = true;
        s.expandBtn.textContent = "载入中…";
        try {
          const bufs = await Promise.all(s.kids.map(async k => {
            const resp = await fetch(k.url);
            if (!resp.ok) throw new Error("细分层载入失败");
            return this.ctx.decodeAudioData(await resp.arrayBuffer());
          }));
          if (this.disposed) return;
          s.kids.forEach((k, i) => { k.buffer = bufs[i]; });
          s.open = true;
        } catch (e) {
          if (this.disposed) return;
          announce(e.message || "细分层载入失败");
          this.hint.textContent = "细分层载入失败，请重新分轨";
          this.hint.hidden = false;
        } finally {
          s.loadingKids = false;
          if (!this.disposed) s.expandBtn.disabled = false;
        }
      } else {
        s.open = false;
      }
      s.expandBtn.textContent = s.open ? "收起" : "细分";
      s.expandBtn.setAttribute("aria-expanded", String(s.open));
      s.kidsRow.hidden = !s.open;
      // 换一批音源：从当前位置接着放
      if (this.playing && this.mode === "free") {
        const p = Math.min(this.position() ?? 0, this.duration - 0.05);
        this.stopSources();
        this.startFree(p);
      }
      if (!s.open) for (const k of s.kids) k.buffer = null;
    }

    toggleKid(k) {
      k.off = !k.off;
      k.btn.setAttribute("aria-pressed", String(!k.off));
      const now = this.ctx.currentTime;
      k.gain.gain.cancelScheduledValues(now);
      k.gain.gain.setTargetAtTime(k.off ? 0 : 1, now, 0.01);
    }

    async play() {
      if (this.ctx.state === "suspended") await this.ctx.resume();
      for (const s of this.stems) { s.wasOn = false; s.onAt = null; }
      if (this.mode === "build") this.startBuild();
      else this.startFree(this.offset >= this.duration - 0.05 ? 0 : this.offset);
      this.playing = true;
      this.playBtn.textContent = "停止";
      this.wrap.dataset.playing = "1";
      this.tick();
    }

    makeSource(s, loop) {
      const src = this.ctx.createBufferSource();
      src.buffer = s.buffer;
      if (loop) {
        src.loop = true;
        src.loopStart = this.loop.start;
        src.loopEnd = this.loop.end;
      }
      src.connect(s.gain);
      this.sources.push(src);
      return src;
    }

    startBuild() {
      const ctx = this.ctx;
      const t0 = ctx.currentTime + 0.08;
      this.t0 = t0;
      // 每一层在它进来之前的一小节里慢慢变响，到点时正好是全音量
      const fade = Math.min(2.6, (this.loopDur / 16) * 4);
      const curve = new Float32Array(48);
      for (let i = 0; i < curve.length; i++) curve[i] = Math.pow(i / (curve.length - 1), 2);
      for (const s of this.stems) {
        const g = s.gain.gain;
        g.cancelScheduledValues(0);
        g.setValueAtTime(0, ctx.currentTime);
        if (s.joinSeg === 0) {
          g.setValueAtTime(0, t0);
          g.linearRampToValueAtTime(1, t0 + 0.6);
        } else {
          const at = t0 + (this.segBounds(s.joinSeg)[0] - this.buildStart);
          g.setValueCurveAtTime(curve, at - fade, fade);
        }
        this.makeSource(s, false).start(t0, this.buildStart);
      }
      this.sources[0].onended = () => this.stop();
    }

    startFree(offset) {
      const ctx = this.ctx;
      this.t0 = ctx.currentTime + 0.05;
      this.freeOffset = offset;
      for (const s of this.stems) {
        s.gain.gain.cancelScheduledValues(0);
        s.gain.gain.setValueAtTime(this.gainFor(s), ctx.currentTime);
        if (s.open) for (const k of s.kids) this.makeSource(k, false).start(this.t0, offset);
        else this.makeSource(s, false).start(this.t0, offset);
      }
      this.sources[0].onended = () => { this.offset = 0; this.stop(); };
    }

    stopSources() {
      for (const src of this.sources) {
        src.onended = null;
        try { src.stop(); } catch { /* 已经停了 */ }
        src.disconnect();
      }
      this.sources = [];
    }

    stop() {
      if (this.playing && this.mode === "free") {
        const p = this.position();
        if (p != null) this.offset = Math.min(p, this.duration);
      }
      this.stopSources();
      for (const t of this.timers) clearTimeout(t);
      this.timers = [];
      cancelAnimationFrame(this.raf);
      this.playing = false;
      this.playBtn.textContent = "播放";
      delete this.wrap.dataset.playing;
      for (const s of this.stems) { s.level = 0; s.chip.style.setProperty("--level", 0); }
      this.updateModeUI();
      this.renderFrame();
    }

    elapsed() { return this.ctx.currentTime - this.t0; }

    // 当前播放到原曲的第几秒
    position() {
      if (!this.playing) return null;
      const e = Math.max(0, this.elapsed());
      return (this.mode === "free" ? this.freeOffset : this.buildStart) + e;
    }

    // 逐层叠加时现在是第几段（0 起；超过 this.lead 表示 drop 已经放完，在接着往下播）
    currentPass() {
      if (!this.playing || this.mode !== "build") return -1;
      const pos = this.position();
      for (let p = 0; p <= this.lead; p++) if (pos < this.segBounds(p)[1]) return p;
      return this.lead + 1;
    }

    isOn(s) {
      if (this.mode === "build") {
        const p = this.currentPass();
        return p < 0 ? s.inSong : s.joinSeg <= p;
      }
      return this.gainFor(s) > 0;
    }

    tick() {
      if (!this.playing) return;
      for (const s of this.stems) {
        readTap(s);
        s.chip.style.setProperty("--level", s.level.toFixed(3));
      }
      this.renderFrame();
      this.raf = requestAnimationFrame(() => this.tick());
    }

    // 给舞台的一帧数据
    frame() {
      const t = nowSec();
      const pos = this.position();
      const loc = pos == null ? { k: this.dropK, phase: null } : this.locate(pos);
      const win = this.windowData(loc.k);
      const prev = pos == null ? win : this.windowData(loc.k - 1), next = pos == null ? win : this.windowData(loc.k + 1);
      let dropAge = null;
      if (this.playing && this.mode === "build") dropAge = pos - this.segBounds(this.lead)[0];
      const past = [2, 3].map(j => this.windowData(loc.k - j));   // 再往前两个窗口（山脊画面用）
      const bounds = this.windowBounds(loc.k), build = this.playing && this.mode === "build";
      const stems = this.stems.map((s, i) => {
        const on = this.isOn(s);
        if (this.playing) {
          if (on && !s.wasOn) s.onAt = t;
          s.wasOn = on;
        }
        return {
          name: s.name, on,
          joinAge: this.playing && on && s.onAt != null ? t - s.onAt : (on ? Infinity : 0),
          level: this.playing ? s.level : 0,
          wave: this.playing ? s.waveBuf : null,
          freq: this.playing ? s.freqBuf : null,
          ring: win[i].ring, steps: win[i].steps,
          ringPrev: prev[i].ring, ringNext: next[i].ring, stepsPrev: prev[i].steps, stepsNext: next[i].steps,
          hist: [prev[i].ring, past[0][i].ring, past[1][i].ring],
          // 逐层叠加时，还没加入的轨离加入还有多远（单位：16 拍窗口）
          joinIn: build && !on && s.joinSeg != null ? (this.dropK - this.lead + s.joinSeg) - (loc.k + loc.phase) : null,
        };
      });
      return this.lastFrame = {
        t, playing: this.playing, mode: this.mode,
        phase: loc.phase, beat: loc.phase == null ? null : loc.phase * 16,
        pass: this.currentPass(), dropAge, stems, reduced: reducedMotion.matches, winDur: bounds[1] - bounds[0],
      };
    }

    renderFrame() {
      const build = this.mode === "build";
      const pos = this.position();

      if (this.playing && build) {
        const p = Math.min(this.currentPass(), this.lead + 1);
        let prog = 1;
        if (p <= this.lead) {
          const [a, b] = this.segBounds(p);
          prog = Math.max(0, Math.min(1, (pos - a) / (b - a)));
        }
        if (p >= this.lead) {
          this.setCaption("", "全部");
        } else if (p === 0) {
          const first = this.order.slice(0, this.skip + 1);
          this.setCaption("1", first.map(x => STEM_NAMES[x.name]).join(" + "), first[first.length - 1].name);
        } else {
          const st = this.order[p + this.skip];
          this.setCaption(String(p + this.skip + 1), STEM_NAMES[st.name], st.name);
        }
        [...this.passList.children].forEach((li, i) => {
          const cur = Math.min(p, this.lead);
          li.dataset.state = i === cur ? "now" : i < cur ? "done" : "todo";
          li.style.setProperty("--p", i === cur ? prog.toFixed(4) : i < cur ? 1 : 0);
        });
      } else if (build) {
        [...this.passList.children].forEach(li => { delete li.dataset.state; li.style.setProperty("--p", 0); });
      }

      if (!build) {
        const shown = pos ?? this.offset;
        if (document.activeElement !== this.seek) setRange(this.seek, shown);
        this.timeText.textContent = `${fmtTime(shown)} / ${fmtTime(this.duration)}`;
        if (this.playing) this.setCaption("", "自由混音");
        this.drawOverview(shown);
      }
      this.host.render();
      pulsePage(this.playing ? this.lastFrame : null);
    }

    // 整首歌的四轨缩略波形，自由混音时用来看位置和跳转
    drawOverview(pos) {
      const cv = this.overview;
      if (!cv || this.mode !== "free") return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
      if (!w || !h) return;
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      const g = cv.getContext("2d"), css = getComputedStyle(cv);
      g.clearRect(0, 0, w, h);
      const lane = h / this.stems.length, barW = Math.max(1, Math.round(dpr)), gap = barW + Math.max(1, Math.round(dpr));
      this.stems.forEach((s, i) => {
        g.fillStyle = css.getPropertyValue(`--s-${s.name}`).trim() || "#888";
        g.globalAlpha = this.gainFor(s) > 0 ? 0.95 : 0.22;
        const mid = lane * (i + 0.5);
        for (let x = 0; x < w; x += gap) {
          const v = s.peaks[Math.min(s.peaks.length - 1, Math.floor((x / w) * s.peaks.length))];
          const bh = Math.max(dpr, v * lane * 0.9);
          g.fillRect(x, mid - bh / 2, barW, bh);
        }
      });
      g.globalAlpha = 1;
      g.fillStyle = css.color;
      const shown = pos ?? this.position() ?? this.offset;
      g.fillRect(Math.round((shown / this.duration) * w), 0, Math.max(1, Math.round(1.5 * dpr)), h);
      g.globalAlpha = 0.5;
      g.fillRect((this.loop.start / this.duration) * w, h - 2 * dpr, (this.loopDur / this.duration) * w, 2 * dpr);
      g.globalAlpha = 1;
    }

    dispose() {
      this.disposed = true;
      this.stop();
      this.ro.disconnect();
      this.ctx.close();
      this.setCaption("", "");
      this.caption.hidden = true;
      this.root.replaceChildren();
      heroHost.setSource(demoFrame, DEMO_SEED);
      if (this.onDispose) this.onDispose();
    }
  }

  // ---------- 分轨前的原曲播放器 ----------
  // 声音直接放拖进来的文件。画面要四层，分轨前没有，就把原曲按频段当四层用：
  // 鼓的位置放整首（底鼓、镲片的起落都在里面），贝斯 = 160 Hz 以下，其他 = 160–4000 Hz，人声 = 4000 Hz 以上。
  const MIX_SLOTS = ["drums", "bass", "other", "vocals"];

  class MixPlayer {
    constructor(file) {
      this.file = file;
      this.url = URL.createObjectURL(file);
      this.audio = new Audio();
      this.audio.preload = "auto";
      this.audio.src = this.url;
      this.ctx = null;
      this.taps = null;
      this.raf = 0;
      this.vis = false;
      this.windows = new Map();
      this.buildUI();
      // 画面用的数据：单声道 22 kHz 的一份（省内存），等分析给出节拍后再算。
      // 网页版和分析共用同一次解码；本地版由浏览器自己再解一份
      (GP.decodeAudio
        ? GP.decodeAudio(file).then(d => d.visual)
        : file.arrayBuffer().then(ab => new OfflineAudioContext(1, 1, 22050).decodeAudioData(ab)))
        .then(buf => { this.buffer = buf; this.tryVisual(); })
        .catch(() => { /* 解不了就只放声音，画面保持待机 */ });
    }

    buildUI() {
      const a = this.audio;
      const wrap = (this.wrap = el("div", "player mix"));
      const head = el("div", "transport");
      const playBtn = button("play", "播放");
      const seekWrap = el("div", "seek");
      const seek = document.createElement("input");
      Object.assign(seek, { type: "range", min: 0, max: 0, step: 0.1, value: 0 });
      seek.setAttribute("aria-label", "播放位置");
      const time = el("span", "time", "");
      seekWrap.append(seek, time);
      head.append(playBtn, seekWrap);
      wrap.append(head);
      playerUi.replaceChildren(wrap);

      const show = () => {
        setRange(seek, a.currentTime);
        time.textContent = `${fmtTime(a.currentTime)} / ${fmtTime(Number.isFinite(a.duration) ? a.duration : 0)}`;
      };
      a.addEventListener("loadedmetadata", () => { seek.max = a.duration; show(); });
      a.addEventListener("timeupdate", show);
      a.addEventListener("play", () => { playBtn.textContent = "暂停"; wrap.dataset.playing = "1"; this.tick(); });
      a.addEventListener("pause", () => { playBtn.textContent = "播放"; delete wrap.dataset.playing; this.halt(); });
      // 浏览器放不了这种格式：去掉播放器，分轨后照样能听
      a.addEventListener("error", () => { if (mixPlayer === this) disposeMix(); });
      playBtn.addEventListener("click", () => {
        if (!a.paused) { a.pause(); return; }
        this.initAudio();
        this.ctx.resume();
        a.play().catch(() => {});
      });
      seek.addEventListener("input", () => { a.currentTime = Number(seek.value); show(); });
    }

    // 第一次点播放时才接上 Web Audio（浏览器要求先有点击）：原曲照常输出，另外分出四路只用来看电平和波形
    initAudio() {
      if (this.ctx) return;
      const ctx = (this.ctx = new AudioContext());
      const src = ctx.createMediaElementSource(this.audio);
      src.connect(ctx.destination);
      const sink = ctx.createGain();
      sink.gain.value = 0;
      sink.connect(ctx.destination);
      const bq = (type, hz) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = hz; return n; };
      const chains = [[], [bq("lowpass", 160)], [bq("highpass", 160), bq("lowpass", 4000)], [bq("highpass", 4000)]];
      this.taps = chains.map(chain => {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.6;
        let node = src;
        for (const c of chain) { node.connect(c); node = c; }
        node.connect(analyser);
        analyser.connect(sink);
        return { analyser, waveBuf: new Float32Array(2048), freqBuf: new Uint8Array(1024), level: 0 };
      });
    }

    setAnalysis(r) { this.analysis = r; this.tryVisual(); }

    // 解码和节拍都到了才接管画面
    tryVisual() {
      if (this.disposed || this.vis || !this.buffer || !this.analysis) return;
      const r = this.analysis, beats = r.beats || [];
      this.beats = beats;
      this.duration = this.buffer.duration;
      if (beats.length > 16) this.loop = { start: beats[0], end: beats[16], start_beat: 0 };
      else this.loop = { start: 0, end: (16 * 60) / Math.max(40, (r.bpm && r.bpm.value) || 120), start_beat: null };
      this.loopDur = this.loop.end - this.loop.start;
      // 以全曲最响的那 16 拍为基准定参考音量；还没开始放时画面也停在这一段
      const ch = this.buffer.getChannelData(0), sr = this.buffer.sampleRate;
      let best = 0, bestV = -1;
      for (let k = this.locate(0).k; k <= this.locate(this.duration).k; k++) {
        const [t0, t1] = this.windowBounds(k);
        const a = Math.max(0, Math.floor(t0 * sr)), b = Math.min(ch.length, Math.floor(t1 * sr));
        let s = 0, n = 0;
        for (let i = a; i < b; i += 32) { s += Math.abs(ch[i]); n++; }
        if (n && s / n > bestV) { bestV = s / n; best = k; }
      }
      this.restK = best;
      const base = this.slots(best);
      this.refs = refsOf(base);
      this.windows.set(best, base.map((w, i) => normalizeWin(w, this.refs[i])));
      this.vis = true;
      heroHost.setSource(() => this.frame(), parseInt(String(r.track_id || "0").slice(0, 8), 16) || 1);
    }

    // 一个 16 拍窗口里四层（用频段代替）的数据
    slots(k) {
      const [t0, t1] = this.windowBounds(k);
      const w = analyzeWindow(this.buffer, t0, t1, true), s = w.steps, b = w.bandRings, z = () => new Float32Array(64);
      return [
        { ring: w.ring, steps: { low: s.low.slice(), mid: s.mid.slice(), high: s.high.slice() } },
        { ring: b.low, steps: { low: s.low, mid: z(), high: z() } },
        { ring: b.mid, steps: { low: z(), mid: s.mid, high: z() } },
        { ring: b.high, steps: { low: z(), mid: z(), high: s.high } },
      ];
    }

    windowData(k) {
      let w = this.windows.get(k);
      if (!w) {
        w = this.slots(k).map((x, i) => normalizeWin(x, this.refs[i]));
        if (this.windows.size > 20) {
          for (const key of this.windows.keys()) if (key !== this.restK) { this.windows.delete(key); break; }
        }
        this.windows.set(k, w);
      }
      return w;
    }

    playing() { return !!this.ctx && !this.audio.paused; }

    // 给舞台的一帧数据（和分轨后的自由混音同一种格式）
    frame() {
      const t = nowSec(), playing = this.playing(), reduced = reducedMotion.matches;
      const pos = this.audio.currentTime;
      const loc = playing || pos > 0 ? this.locate(pos) : { k: this.restK, phase: null };
      const win = this.windowData(loc.k);
      const prev = playing ? this.windowData(loc.k - 1) : win, next = playing ? this.windowData(loc.k + 1) : win;
      const past = [2, 3].map(j => this.windowData(loc.k - j));
      const bounds = this.windowBounds(loc.k);
      const stems = MIX_SLOTS.map((name, i) => {
        const tap = playing ? this.taps[i] : null;
        return {
          name, on: true, joinAge: Infinity,
          level: tap ? tap.level : 0, wave: tap ? tap.waveBuf : null, freq: tap ? tap.freqBuf : null,
          ring: win[i].ring, steps: win[i].steps,
          ringPrev: prev[i].ring, ringNext: next[i].ring, stepsPrev: prev[i].steps, stepsNext: next[i].steps,
          hist: [prev[i].ring, past[0][i].ring, past[1][i].ring], joinIn: null,
        };
      });
      return (this.lastFrame = {
        t, playing, mode: "free", phase: playing ? loc.phase : null, beat: playing ? loc.phase * 16 : null,
        pass: -1, dropAge: null, stems, reduced, idle: !playing && !reduced, winDur: bounds[1] - bounds[0],
      });
    }

    tick() {
      cancelAnimationFrame(this.raf);
      if (this.disposed || !this.playing()) return;
      for (const s of this.taps) readTap(s);
      if (this.vis) { heroHost.render(); pulsePage(this.lastFrame); }
      this.raf = requestAnimationFrame(() => this.tick());
    }

    halt() {
      cancelAnimationFrame(this.raf);
      if (this.disposed) return;
      if (this.taps) for (const s of this.taps) s.level = 0;
      pulsePage(null);
      if (this.vis) heroHost.render();
    }

    dispose() {
      this.disposed = true;
      cancelAnimationFrame(this.raf);
      const a = this.audio;
      a.pause();
      a.removeAttribute("src");
      a.load();
      URL.revokeObjectURL(this.url);
      if (this.ctx) this.ctx.close();
      this.wrap.remove();
      pulsePage(null);
      if (this.vis) heroHost.setSource(demoFrame, DEMO_SEED);
    }
  }
  // 16 拍窗口的划分和分轨后一样
  for (const m of ["beatTime", "hasGrid", "windowBounds", "locate"]) MixPlayer.prototype[m] = LayerPlayer.prototype[m];

  // ---------- 上传与排队 ----------
  const queue = [];
  let busy = false;

  // 网页版：在浏览器里分析，进度条显示到哪一步了（第一次用时先下载模型）
  const STAGE_SPAN = { decode: [0, 0.05], analyze: [0.05, 1] };
  async function analyzeInBrowser({ file, card }) {
    const statusEl = card.querySelector(".status");
    const text = statusEl.querySelector(".status-text"), bar = statusEl.querySelector("progress");
    text.textContent = "分析中";
    const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
    let loading = false;
    const onProgress = p => {
      if (!statusEl.isConnected) return;
      if (p.stage === "load") {
        loading = p.done < p.total;
        if (loading) {
          text.textContent = `正在加载分析模型 ${mb(p.done)} / ${mb(p.total)} MB`;
          bar.max = p.total;
          bar.value = p.done;
        }
        return;
      }
      if (loading) return;
      const [a, b] = STAGE_SPAN[p.stage] || [0, 1];
      const x = a + (b - a) * (p.frac || 0);
      text.textContent = `分析中 ${Math.round(x * 100)}%`;
      bar.max = 1;
      bar.value = x;
    };
    try {
      const data = await GP.analyzeFile(file, onProgress);
      statusEl.remove();
      if (!card.isConnected) return;
      GP.track?.("analyze_ok");
      renderResult(card, data);
      if (mixPlayer && mixPlayer.file === file) mixPlayer.setAnalysis(data);
      announce(`${file.name} 分析完成：${data.verdict ? data.verdict.group : ""}`);
    } catch (e) {
      statusEl.remove();
      const msg = e instanceof GP.AnalyzerUserError ? e.message : "分析失败，请刷新页面再试一次";
      if (!(e instanceof GP.AnalyzerUserError)) console.error(e);
      showError(card, msg);
      announce(`${file.name} 分析失败`);
    }
  }

  async function analyzeOne(job) {
    if (WEB) return analyzeInBrowser(job);
    const { file, card } = job;
    const statusEl = card.querySelector(".status");
    statusEl.querySelector(".status-text").textContent = "分析中";
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
        body: file,
      });
      let data;
      try { data = await res.json(); } catch { data = { error: `服务返回了无法识别的结果（${res.status}）` }; }
      statusEl.remove();
      if (!res.ok || data.error) {
        showError(card, data.error || `分析失败（${res.status}）`);
        announce(`${file.name} 分析失败`);
      } else {
        renderResult(card, data);
        if (mixPlayer && mixPlayer.file === file) mixPlayer.setAnalysis(data);
        announce(`${file.name} 分析完成：${data.verdict ? data.verdict.group : ""}`);
      }
    } catch {
      statusEl.remove();
      showError(card, "无法连接本地服务");
      announce(`${file.name} 分析失败`);
    }
  }

  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length) await analyzeOne(queue.shift());
    busy = false;
  }

  // 页面上只保留一首歌：新拖进来的替换掉旧的（一次拖多首时只取第一首）
  function clearResults() {
    queue.length = 0;
    splitToken++;
    splitSlot.replaceChildren();
    disposeMix();
    if (activePlayer) { const p = activePlayer; activePlayer = null; p.dispose(); }
    resultsEl.replaceChildren();
  }

  function handleFiles(files) {
    const file = files[0];
    if (!file) return;
    clearResults();
    setDemo(false);
    const card = addCard(file);
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (ENCRYPTED.has(ext)) {
      card.querySelector(".status").remove();
      showError(card, `不支持加密格式 .${ext}`);
    } else {
      createMixPlayer(file);
      queue.push({ file, card });
      pump();
    }
    // 滚到播放条（能整页滚动的布局才会动）：播放键、按钮和下面的结果都在眼前
    document.getElementById("player-ui").scrollIntoView({ block: "start", behavior: reducedMotion.matches ? "auto" : "smooth" });
  }

  const input = document.getElementById("file");
  input.addEventListener("change", () => { handleFiles([...input.files]); input.value = ""; });

  // 网页版：访客把文件拖进窗口、或者指向“拖入音频”时，就开始在后台下载分析模型，等真正放下时少等几秒
  if (WEB) {
    const warm = () => GP.warmAnalyzer?.();
    const drop = document.getElementById("drop");
    drop.addEventListener("pointerenter", warm, { once: true });
    drop.addEventListener("focusin", warm, { once: true });
  }

  let dragDepth = 0;
  window.addEventListener("dragenter", e => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    if (WEB && !dragDepth) GP.warmAnalyzer?.();
    dragDepth++;
    document.body.classList.add("dragging");
  });
  window.addEventListener("dragover", e => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove("dragging");
  });
  window.addEventListener("drop", e => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("dragging");
    if (e.dataTransfer.files.length) handleFiles([...e.dataTransfer.files]);
  });

  // 供调试用：在控制台里 window.__renderDemo(结果对象) 可直接渲染一张结果
  window.__renderDemo = (r) => {
    clearResults();
    const card = addCard({ name: r.filename || "demo" });
    card.querySelector(".status").remove();
    renderResult(card, r);
  };
  GP.setSkin = setSkin;
  GP.player = () => activePlayer;  // 调试用
})();
