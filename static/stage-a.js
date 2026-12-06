/* 方案 A「套印」：四条音轨 = 四块印版，在纸上叠印成一张海报。
   鼓 = 洋红的圆（太阳），其他 = 黄色的光芒，贝斯 = 蓝色的水面，人声 = 黑色的地平线。
   油墨用正片叠底混色：红 + 黄出橙，蓝 + 黄出绿。 */
(() => {
  "use strict";
  const GP = (window.GP = window.GP || { stages: {} });
  const PAPER = "#F1F1EA", M = "#FF3EA5", C = "#1FA2F2", Y = "#FFD800", K = "#17181A";
  const rng = seed => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const envAt = (steps, beat) => GP.envAt(steps, beat);

  GP.stages.a = class StageA {
    constructor(canvas, seed) {
      this.g = canvas.getContext("2d");
      const r = rng(seed || 1);
      this.cx = 0.34 + 0.32 * r();
      this.rot = r() * Math.PI * 2;
      this.rayN = 48 + ((r() * 4) | 0) * 8;
      this.ph = [r() * 6.28, r() * 6.28, r() * 6.28];
      this.off = [0, 1, 2, 3].map(() => [(r() - 0.5) * 2, (r() - 0.5) * 2]);  // 每块版固定的套印偏差
      this.rays = new Float32Array(this.rayN);
      this.rings = [];
      this.lastStep = -1;
    }

    draw(f) {
      const g = this.g, { w, h, dpr } = f;
      const u = Math.min(w, h), horizon = h * 0.6, cx = w * this.cx, cy = horizon - u * 0.03, R = u * 0.2;
      const by = Object.fromEntries(f.stems.map(s => [s.name, s]));
      const calm = f.reduced ? 0.25 : 1;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.fillStyle = PAPER;
      g.fillRect(0, 0, w, h);

      const d = by.drums;
      const kick = f.playing && d.on ? envAt(d.steps.low, f.beat) : 0;
      const hat = f.playing && d.on ? envAt(d.steps.high, f.beat) : 0;
      const Rk = R * (1 + 0.13 * kick * calm + (f.idle && !f.playing ? 0.025 * Math.sin(f.t * 0.9) : 0));

      // 每块版：正片叠底 + 套印偏差 + 刚加入时“盖章”一下
      const plate = (s, idx, color, fn) => {
        if (!s || !s.on) return;
        const a = Math.min(1, s.joinAge / 0.12), pop = s.joinAge < 0.4 && !f.reduced ? 1 + 0.07 * (1 - s.joinAge / 0.4) ** 2 : 1;
        const shake = idx === 1 ? kick * u * 0.004 * calm : 0;
        g.save();
        g.globalCompositeOperation = "multiply";
        g.globalAlpha = a;
        g.translate(cx + this.off[idx][0] * u * 0.004 + shake, cy + this.off[idx][1] * u * 0.004);
        g.scale(pop, pop);
        g.translate(-cx, -cy);
        g.fillStyle = color;
        g.strokeStyle = color;
        fn(s);
        g.restore();
      };

      // 黄版：其他（合成器）= 光芒，长短跟着频谱走
      plate(by.other, 0, Y, s => {
        const n = this.rayN, rot = this.rot + (f.reduced ? 0 : f.t * 0.035);
        for (let i = 0; i < n; i++) {
          let target;
          if (s.freq) {
            const bin = Math.min(s.freq.length - 1, Math.floor(4 * Math.pow(420 / 4, i / (n - 1))));
            target = Math.pow(s.freq[bin] / 255, 1.5);
          } else {
            target = s.ring[Math.floor((i / n) * 256)] * 0.8;
          }
          this.rays[i] += (target - this.rays[i]) * (f.playing ? 0.3 : 1);
          const a = rot + (i / n) * Math.PI * 2, half = (Math.PI / n) * 0.56;
          const r0 = R * 1.16, r1 = r0 + u * 0.05 + this.rays[i] * u * 0.62;
          g.beginPath();
          g.moveTo(cx + Math.cos(a - half * 0.35) * r0, cy + Math.sin(a - half * 0.35) * r0);
          g.lineTo(cx + Math.cos(a - half) * r1, cy + Math.sin(a - half) * r1);
          g.lineTo(cx + Math.cos(a + half) * r1, cy + Math.sin(a + half) * r1);
          g.lineTo(cx + Math.cos(a + half * 0.35) * r0, cy + Math.sin(a + half * 0.35) * r0);
          g.closePath();
          g.fill();
        }
      });

      // 洋红版：鼓 = 圆，底鼓让它鼓一下并放出一圈圈波纹，镲是圆周上的短线
      plate(d, 1, M, s => {
        if (f.playing && !f.reduced) {
          const step = Math.floor(f.beat * 4);
          if (step !== this.lastStep) {
            this.lastStep = step;
            const v = s.steps.low[((step % 64) + 64) % 64];
            if (v > 0.5) this.rings.push({ t0: f.t, s: Math.min(1, v) });
          }
        }
        g.beginPath();
        g.arc(cx, cy, Rk, 0, Math.PI * 2);
        g.fill();
        this.rings = this.rings.filter(r => f.t - r.t0 < 0.7);
        const rings = f.playing ? this.rings.map(r => ({ a: (f.t - r.t0) / 0.7, s: r.s })) : [{ a: 0.3, s: 0.8 }, { a: 0.62, s: 0.8 }];
        for (const r of rings) {
          g.lineWidth = Math.max(dpr, (1 - r.a) * u * 0.034 * r.s);
          g.beginPath();
          g.arc(cx, cy, Rk + u * 0.03 + r.a * u * 0.3, 0, Math.PI * 2);
          g.stroke();
        }
        const ticks = 48, stepI = f.playing ? Math.floor(f.beat * 2) : 0;
        g.lineWidth = Math.max(dpr, u * 0.007);
        g.lineCap = "butt";
        for (let i = 0; i < ticks; i++) {
          const m = ((i * 7 + stepI * 5) % 6) < 2 ? 1 : 0.35;
          const len = u * (0.012 + (f.playing ? hat : 0.45) * 0.06 * m);
          const a = (i / ticks) * Math.PI * 2 - Math.PI / 2;
          const r0 = Rk + u * 0.012;
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
          g.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
          g.stroke();
        }
      });

      // 蓝版：贝斯 = 三层水面，波形是贝斯真实的波形
      plate(by.bass, 2, C, s => {
        const sea = h - horizon, N = 72, a0 = g.globalAlpha;
        for (let r = 0; r < 3; r++) {
          const baseY = horizon + sea * (0.1 + 0.3 * r), amp = sea * 0.2 * (0.35 + s.level * 0.9);
          g.globalAlpha = a0 * [0.5, 0.75, 1][r];
          g.beginPath();
          g.moveTo(-u * 0.02, h + 2);
          for (let i = 0; i <= N; i++) {
            const x = (i / N) * w * 1.04 - w * 0.02;
            let y = baseY + Math.sin((i / N) * (5 + r * 2) + this.ph[r] + (f.reduced ? 0 : f.t * (0.5 + r * 0.2))) * sea * 0.03;
            if (s.wave) {
              const j = (i * 14 + r * 331) % (s.wave.length - 8);
              let v = 0;
              for (let k = 0; k < 8; k++) v += s.wave[j + k];
              y += (v / 8) * amp * 2.4;
            } else {
              y -= (s.ring[(i * 3 + r * 53) % 256] - 0.25) * sea * 0.12;
            }
            i === 0 ? g.lineTo(x, y) : g.lineTo(x, y);
          }
          g.lineTo(w * 1.02, h + 2);
          g.closePath();
          g.fill();
        }
      });

      // 黑版：人声 = 地平线，有人唱的时候它会动起来
      plate(by.vocals, 3, K, s => {
        const N = 140;
        g.lineWidth = Math.max(1.5 * dpr, u * 0.006 * (1 + 1.6 * s.level));
        g.lineJoin = "round";
        g.lineCap = "round";
        g.beginPath();
        for (let i = 0; i <= N; i++) {
          const x = (i / N) * w, edge = Math.sin((i / N) * Math.PI);
          let dy;
          if (s.wave) {
            const j = Math.floor((i / N) * (s.wave.length - 6));
            dy = ((s.wave[j] + s.wave[j + 2] + s.wave[j + 4]) / 3) * u * 0.42 * (0.25 + s.level);
          } else {
            dy = s.ring[Math.floor((i / N) * 255)] * Math.sin(i * 0.9) * u * 0.035;
          }
          i === 0 ? g.moveTo(x, horizon + dy * edge) : g.lineTo(x, horizon + dy * edge);
        }
        g.stroke();
      });

      // 裁切线、色标（哪块版已经印上）、16 拍的步进格：这些是黑色的信息层
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      const pad = u * 0.04, mark = u * 0.035;
      g.strokeStyle = K;
      g.lineWidth = Math.max(1, dpr);
      g.beginPath();
      for (const [x, y, sx, sy] of [[pad, pad, 1, 1], [w - pad, pad, -1, 1], [pad, h - pad, 1, -1], [w - pad, h - pad, -1, -1]]) {
        g.moveTo(x, y + sy * mark); g.lineTo(x, y); g.lineTo(x + sx * mark, y);
      }
      g.stroke();

      const sw = u * 0.028, names = ["other", "drums", "bass", "vocals"], inks = [Y, M, C, K];
      names.forEach((n, i) => {
        const x = w - pad * 1.7 - (3 - i) * sw * 1.5, y = pad * 1.7;
        g.beginPath();
        g.arc(x, y, sw / 2, 0, Math.PI * 2);
        if (by[n] && by[n].on) { g.fillStyle = inks[i]; g.fill(); }
        g.strokeStyle = K;
        g.stroke();
      });

      const cell = Math.min(u * 0.026, (w - pad * 3.4) / 22), y0 = h - pad * 1.7 - cell, x0 = w - pad * 1.7 - (16 * cell + 3 * cell * 0.8) - 15 * cell * 0.25;
      const cur = f.beat == null ? -1 : Math.floor(f.beat) % 16;
      for (let i = 0; i < 16; i++) {
        const x = x0 + i * cell * 1.25 + Math.floor(i / 4) * cell * 0.8;
        if (i === cur) { g.fillStyle = K; g.fillRect(x, y0, cell, cell); }
        g.strokeRect(x + 0.5, y0 + 0.5, cell - 1, cell - 1);
      }
    }
  };
})();
