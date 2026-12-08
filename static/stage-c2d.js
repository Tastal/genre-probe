/* 方案 C 的 2D 备用画面：浏览器不支持 WebGL 时使用。
   四条音轨是四条同心的环，一圈就是这 4 小节（16 拍）；指针像钟表一样转，扫到哪里哪里亮。
   从里到外：鼓、贝斯、其他、人声。 */
(() => {
  "use strict";
  const GP = (window.GP = window.GP || { stages: {} });
  const IVORY = "#EFE7D2";
  const COLORS = { drums: "#FF7A5C", bass: "#7C8CFF", other: "#52E0C4", vocals: "#F7CB5E" };
  const NAMES = { drums: "鼓", bass: "贝斯", other: "其他", vocals: "人声" };
  const ORDER = ["drums", "bass", "other", "vocals"];
  const TAU = Math.PI * 2, TOP = -Math.PI / 2;
  const rng = seed => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // 页面上的 .ring-box 是一个看不见的方框，CSS 决定它在哪、多大，方案 C 的星系就画进这个方框（2D、3D 两种画面共用）。
  // 返回方框在画布里的位置（画布像素），没有方框就返回 null（画面铺满整个画布）。
  // 方框是 fixed / sticky 时画面跟着它走；普通方框则按页面滚到最顶时的位置算，页面滚动时星系留在原处不动。
  // 顺便算出分析结果盖住了星系多少（0–1），写到 --ring-cover 上，CSS 可以用它把星系调暗
  GP.ringBox = (canvas, w, h) => {
    const box = document.querySelector(".ring-box");
    if (!box) return null;
    const b = box.getBoundingClientRect();
    if (b.width < 8 || b.height < 8) return null;
    const c = canvas.getBoundingClientRect();
    if (!c.width || !c.height) return null;
    const pos = getComputedStyle(box).position, stick = pos === "fixed" || pos === "sticky";
    const top = stick ? b.top : b.top + window.scrollY;
    const res = document.getElementById("results");
    let cover = 0;
    if (res && res.firstElementChild) {
      const ringBottom = top + b.height * 0.85;   // 画面固定在窗口里，所以页面坐标的 top 也就是它在窗口里的位置
      cover = Math.min(1, Math.max(0, (ringBottom - res.getBoundingClientRect().top) / (b.height * 0.7)));
    }
    const root = document.documentElement, prev = +root.style.getPropertyValue("--ring-cover") || 0;
    if (Math.abs(prev - cover) > 0.01 || (cover === 0 && prev !== 0)) root.style.setProperty("--ring-cover", cover.toFixed(3));
    const sx = w / c.width, sy = h / c.height;
    return { x: (b.left - c.left) * sx, y: (top - c.top) * sy, w: b.width * sx, h: b.height * sy };
  };

  GP.stages.c2d = class StageC2D {
    constructor(canvas, seed) {
      this.g = canvas.getContext("2d");
      this.canvas = canvas;
      const r = rng(seed || 1);
      this.ripples = [];
      this.lastStep = -1;
      this.stars = Array.from({ length: 320 }, () => ({ x: r(), y: r(), s: 0.4 + r() * 1.1, a: 0.12 + r() * 0.45 }));
    }

    draw(f) {
      const g = this.g, { w, h, dpr } = f;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.shadowBlur = 0;
      g.clearRect(0, 0, w, h);
      const by = Object.fromEntries(f.stems.map(s => [s.name, s]));
      const bx = GP.ringBox(this.canvas, w, h);
      const cx = bx ? bx.x + bx.w / 2 : w / 2, cy = bx ? bx.y + bx.h / 2 : h / 2;
      const RM = bx ? Math.min(bx.w, bx.h) / 2 / 1.2 : Math.min(w, h) * 0.41;
      const phase = f.phase, playing = f.playing && phase != null;

      // 星点
      g.fillStyle = IVORY;
      for (const st of this.stars) {
        g.globalAlpha = st.a;
        g.beginPath();
        g.arc(st.x * w, st.y * h, st.s * dpr, 0, TAU);
        g.fill();
      }
      g.globalAlpha = 1;

      // 外圈刻度：16 拍，每 4 拍一条长线并标上第几小节
      g.strokeStyle = IVORY;
      g.fillStyle = IVORY;
      g.lineWidth = dpr;
      g.globalAlpha = 0.5;
      g.beginPath();
      g.arc(cx, cy, RM * 1.07, 0, TAU);
      g.stroke();
      g.font = `italic 600 ${Math.max(12 * dpr, RM * 0.07)}px "Cormorant Garamond", "Noto Serif SC", serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      const curBeat = playing ? Math.floor(phase * 16) : -1;
      for (let i = 0; i < 64; i++) {
        const a = TOP + (i / 64) * TAU, beat = i % 4 === 0, bar = i % 16 === 0;
        const len = RM * (bar ? 0.055 : beat ? 0.035 : 0.014);
        g.globalAlpha = beat && i / 4 === curBeat ? 1 : bar ? 0.85 : beat ? 0.55 : 0.3;
        g.lineWidth = (beat && i / 4 === curBeat ? 2.5 : 1) * dpr;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * RM * 1.07, cy + Math.sin(a) * RM * 1.07);
        g.lineTo(cx + Math.cos(a) * (RM * 1.07 - len), cy + Math.sin(a) * (RM * 1.07 - len));
        g.stroke();
        if (bar) {
          g.globalAlpha = 0.8;
          g.fillText(String(i / 16 + 1), cx + Math.cos(a) * RM * 1.15, cy + Math.sin(a) * RM * 1.15);
        }
      }
      g.globalAlpha = 1;

      // 底鼓的涟漪：从外圈一路扩散到画面两边
      const dr = by.drums;
      if (playing && dr && dr.on && !f.reduced) {
        const step = Math.floor(f.beat * 4);
        if (step !== this.lastStep) {
          this.lastStep = step;
          if (dr.steps.low[((step % 64) + 64) % 64] > 0.5) this.ripples.push(f.t);
        }
      }
      this.ripples = this.ripples.filter(t0 => f.t - t0 < 1.6);
      const far = Math.hypot(w, h) / 2;
      g.strokeStyle = "#FF7A5C";
      for (const t0 of playing ? this.ripples : []) {
        const a = (f.t - t0) / 1.6;
        g.globalAlpha = 0.34 * (1 - a) ** 2;
        g.lineWidth = (1 + 3 * (1 - a)) * dpr;
        g.beginPath();
        g.arc(cx, cy, RM * 1.07 + a * (far - RM), 0, TAU);
        g.stroke();
      }
      // 画面宽的时候，外面再画几条很淡的远轨道
      g.strokeStyle = IVORY;
      g.lineWidth = dpr;
      for (let r = RM * 1.45; r < far; r += RM * 0.42) {
        g.globalAlpha = 0.07;
        g.beginPath();
        g.arc(cx, cy, r, 0, TAU);
        g.stroke();
      }
      g.globalAlpha = 1;

      const thick = RM * 0.15;
      const radius = i => RM * (0.3 + 0.215 * i);

      ORDER.forEach((name, i) => {
        const s = by[name], r = radius(i), color = COLORS[name];
        // 轨道本身：一条细线，没加入的轨只有这条线
        g.strokeStyle = IVORY;
        g.globalAlpha = s && s.on ? 0.22 : 0.13;
        g.lineWidth = dpr;
        g.setLineDash(s && s.on ? [] : [2 * dpr, 6 * dpr]);
        g.beginPath();
        g.arc(cx, cy, r, 0, TAU);
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 1;
        // 轨道名，写在九点钟方向
        g.fillStyle = s && s.on ? color : IVORY;
        g.globalAlpha = s && s.on ? 0.95 : 0.4;
        g.font = `700 ${Math.max(11 * dpr, RM * 0.05)}px "Noto Serif SC", "Songti SC", serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.save();
        g.shadowColor = "#0A0F1E";
        g.shadowBlur = 6 * dpr;
        g.fillText(NAMES[name], cx - r, cy - thick * 0.62);
        g.restore();
        g.globalAlpha = 1;
        if (!s || !s.on) return;

        // 这一轨在这 16 拍里的音量：256 根径向的短线。刚加入时顺时针画出来。
        const sweep = f.reduced ? 1 : Math.min(1, s.joinAge / 0.7);
        g.strokeStyle = color;
        g.lineCap = "round";
        const lw = Math.max(dpr, (TAU * r) / 256 * 0.55);
        for (let k = 0; k < 256; k++) {
          const p = k / 256;
          if (p > sweep) break;
          const v = s.ring[k];
          if (v < 0.02) continue;
          let alpha = playing ? 0.34 : 0.8, boost = 1;
          if (playing) {
            const d = (phase - p + 1) % 1;  // 指针已经扫过它多久（0–1 圈）
            if (d < 0.16) { const e = (1 - d / 0.16) ** 2; alpha += 0.66 * e; boost += 0.4 * e; }
          }
          const a = TOP + p * TAU, len = Math.min(1.25, v) * thick * boost;
          g.globalAlpha = alpha;
          g.lineWidth = lw;
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * (r - len / 2), cy + Math.sin(a) * (r - len / 2));
          g.lineTo(cx + Math.cos(a) * (r + len / 2), cy + Math.sin(a) * (r + len / 2));
          g.stroke();
        }
        g.globalAlpha = 1;

        // 鼓的落点：底鼓是内侧的大点，镲是外侧的小点
        if (name === "drums") {
          g.fillStyle = color;
          for (let k = 0; k < 64; k++) {
            const p = k / 64;
            if (p > sweep) break;
            const a = TOP + p * TAU, hitNow = playing && Math.floor(phase * 64) === k;
            if (s.steps.low[k] > 0.5) {
              g.globalAlpha = hitNow ? 1 : 0.75;
              g.beginPath();
              g.arc(cx + Math.cos(a) * (r - thick * 0.72), cy + Math.sin(a) * (r - thick * 0.72), (hitNow ? 4.2 : 2.8) * dpr * Math.min(1.2, RM / (220 * dpr)), 0, TAU);
              g.fill();
            }
            if (s.steps.high[k] > 0.5) {
              g.globalAlpha = hitNow ? 1 : 0.6;
              g.beginPath();
              g.arc(cx + Math.cos(a) * (r + thick * 0.72), cy + Math.sin(a) * (r + thick * 0.72), 1.5 * dpr, 0, TAU);
              g.fill();
            }
          }
          g.globalAlpha = 1;
        }
      });

      // 中心：底鼓让它跳一下
      const d = by.drums;
      const kick = playing && d && d.on ? GP.envAt(d.steps.low, f.beat) : 0;
      const coreR = RM * 0.07 * (1 + (f.reduced ? 0.15 : 0.55) * kick);
      g.save();
      if (d && d.on) {
        g.fillStyle = COLORS.drums;
        g.shadowColor = COLORS.drums;
        g.shadowBlur = (10 + 30 * kick) * dpr;
        g.beginPath();
        g.arc(cx, cy, coreR, 0, TAU);
        g.fill();
      } else {
        g.strokeStyle = IVORY;
        g.globalAlpha = 0.5;
        g.lineWidth = dpr;
        g.beginPath();
        g.arc(cx, cy, coreR, 0, TAU);
        g.stroke();
      }
      g.restore();

      // 指针 + 每条轨道上的“行星”：大小跟着这一轨此刻的音量
      if (playing) {
        const a = TOP + phase * TAU;
        g.strokeStyle = IVORY;
        g.globalAlpha = 0.85;
        g.lineWidth = 1.2 * dpr;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * RM * 0.13, cy + Math.sin(a) * RM * 0.13);
        g.lineTo(cx + Math.cos(a) * RM * 1.07, cy + Math.sin(a) * RM * 1.07);
        g.stroke();
        g.globalAlpha = 1;
        ORDER.forEach((name, i) => {
          const s = by[name];
          if (!s || !s.on) return;
          const r = radius(i), lv = s.level || 0;
          g.save();
          g.fillStyle = COLORS[name];
          g.shadowColor = COLORS[name];
          g.shadowBlur = (8 + 26 * lv) * dpr;
          g.beginPath();
          g.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, (3 + 7 * lv) * dpr, 0, TAU);
          g.fill();
          g.restore();
          g.fillStyle = "#FFFDF6";
          g.beginPath();
          g.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 1.6 * dpr, 0, TAU);
          g.fill();
        });
      }
    }
  };
})();
