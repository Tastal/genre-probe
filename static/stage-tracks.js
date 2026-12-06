/* 方案 C 的四个“只画音轨”的画面，都是 3D、可以拖动旋转，背景里不放任何装饰：
     cStack   叠片：每一层是一片悬空的薄片，上面印着它这四小节的波形；加一层落下一片，drop 时合成一片
     cRidge   山脊：每一轨最前面是现在这四小节，后面三条是之前的四小节，一条条往远处退
     cStrings 琴弦：四根弦，没声音时是直线，有声音时振动的形状就是这一轨此刻的波形
     cGrid    轨道格：每一层一条横轨，每一下敲击是一个色块，流过中间那条线时亮起来
   共用一套很小的 WebGL 底层：所有东西都是三角形，线条在着色器里按像素宽度展开（WebGL 自带的线只有 1 像素）。
   颜色是“预乘”的：solid=1 是普通的半透明遮盖，solid=0 是加亮。默认用遮盖，叠在一起不会发白。 */
(() => {
  "use strict";
  const GP = (window.GP = window.GP || { stages: {} });
  const hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
  const BG = hex("#070B18"), IVORY = hex("#EFE7D2");
  const COLORS = { drums: hex("#FF7A5C"), bass: hex("#7C8CFF"), other: hex("#52E0C4"), vocals: hex("#F7CB5E") };
  const ORDER = ["drums", "bass", "other", "vocals"];
  const N = 256, STRIDE = 11, VMAX = 170000, K = 160;
  const INTERACTIVE = "button, input, label, a, .sheet, .player, .switch, .hero-actions";
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const ease = x => x * x * (3 - 2 * x), easeOut = x => 1 - Math.pow(1 - x, 3);
  const fade = u => ss(0, 0.13, u) * ss(1, 0.87, u);   // 两头淡到没有，不留清楚的边界

  const VS = `attribute vec3 aPos; attribute vec3 aOther; attribute vec4 aCol; attribute float aSide;
    uniform mat4 uMVP; uniform vec2 uView; varying vec4 vCol; varying float vEdge;
    void main() {
      vec4 p = uMVP * vec4(aPos, 1.0);
      vEdge = 0.0;
      if (aSide != 0.0) {
        vec4 q = uMVP * vec4(aOther, 1.0);
        vec2 d = (q.xy / q.w - p.xy / p.w) * uView;
        float l = length(d);
        d = l > 0.00001 ? d / l : vec2(1.0, 0.0);
        p.xy += vec2(-d.y, d.x) * aSide * 2.0 / uView * p.w;
        vEdge = sign(aSide);
      }
      gl_Position = p; vCol = aCol;
    }`;
  const FS = `precision mediump float; varying vec4 vCol; varying float vEdge;
    void main() { gl_FragColor = vCol * (1.0 - smoothstep(0.45, 1.0, abs(vEdge))); }`;

  function program(gl, vs, fs) {
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    return p;
  }
  function viewProj(eye, target, fovY, aspect) {
    const f = 1 / Math.tan(fovY / 2), near = 0.1, far = 80;
    let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    const zl = Math.hypot(zx, zy, zz); zx /= zl; zy /= zl; zz /= zl;
    let xx = zz, xz = -zx;
    const xl = Math.hypot(xx, xz) || 1; xx /= xl; xz /= xl;
    const yx = zy * xz, yy = zz * xx - zx * xz, yz = -zy * xx;
    const tx = -(xx * eye[0] + xz * eye[2]);
    const ty = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    const tz = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    const a = f / aspect, c = (far + near) / (near - far), d = (2 * far * near) / (near - far);
    return new Float32Array([a * xx, f * yx, c * zx, -zx, 0, f * yy, c * zy, -zy, a * xz, f * yz, c * zz, -zz, a * tx, f * ty, c * tz + d, -tz]);
  }

  // 256 点的音量轮廓先抹平一点（不要锯齿），算一次存起来
  const SMOOTH = new WeakMap();
  function smooth(ring) {
    let s = SMOOTH.get(ring);
    if (!s) {
      s = new Float32Array(N);
      const r = i => ring[clamp(i, 0, N - 1)];
      for (let i = 0; i < N; i++) {
        const v = (r(i - 2) + 2 * r(i - 1) + 3 * r(i) + 2 * r(i + 1) + r(i + 2)) / 9;
        s[i] = 1.12 * v / Math.sqrt(1 + 0.4 * v * v);   // 特别响的地方压一压，不要顶成一条平线
      }
      SMOOTH.set(ring, s);
    }
    return s;
  }
  const at = (arr, u) => { const x = clamp(u, 0, 1) * (N - 1), i = Math.floor(x); return arr[i] + (arr[Math.min(N - 1, i + 1)] - arr[i]) * (x - i); };

  class Scene {
    constructor(canvas, seed) {
      const gl = canvas.getContext("webgl", { alpha: false, antialias: true, preserveDrawingBuffer: true });
      if (!gl) return new GP.stages.c2d(canvas, seed);
      this.gl = gl;
      this.prog = program(gl, VS, FS);
      this.buf = gl.createBuffer();
      this.data = new Float32Array(VMAX * STRIDE);
      this.n = 0;
      this.sp = new Float32Array(14); this.sOn = false;
      this.lp = new Float32Array(7); this.lOn = false; this.lw = 1;
      this.dpr = 1;
      this.yaw = 0; this.pitch = 0.4; this.dist = 4; this.sway = 0.2; this.ty = 0;
      this.yawMax = Infinity; this.pitchMin = -0.7; this.pitchMax = 1.5;
      this.swayT = 0; this.userT = -10; this.lastT = 0; this.frame = null;
      this.init(seed);

      // 鼠标拖动旋转、滚轮缩放（浮窗和按钮上的操作不算）
      this.drag = null;
      this.onDown = e => {
        if (e.pointerType === "touch" || e.button !== 0 || e.target.closest(INTERACTIVE)) return;
        this.drag = { x: e.clientX, y: e.clientY };
        document.documentElement.style.cursor = "grabbing";
      };
      this.onMove = e => {
        if (!this.drag) return;
        // 平的画面转到侧面就什么都看不见了，所以各个画面有自己能转的范围
        this.yaw = clamp(this.yaw - (e.clientX - this.drag.x) * 0.006, -this.yawMax, this.yawMax);
        this.pitch = clamp(this.pitch + (e.clientY - this.drag.y) * 0.005, this.pitchMin, this.pitchMax);
        this.drag = { x: e.clientX, y: e.clientY };
        this.userT = performance.now() / 1000;
        this.poke();
      };
      this.onUp = () => { this.drag = null; document.documentElement.style.cursor = ""; };
      this.onWheel = e => {
        if (e.target.closest(INTERACTIVE) || document.documentElement.scrollHeight > window.innerHeight + 4) return;
        this.dist = clamp(this.dist * (1 + Math.sign(e.deltaY) * 0.08), 1.8, 8);
        this.poke();
      };
      window.addEventListener("pointerdown", this.onDown);
      window.addEventListener("pointermove", this.onMove);
      window.addEventListener("pointerup", this.onUp);
      window.addEventListener("pointercancel", this.onUp);
      window.addEventListener("wheel", this.onWheel, { passive: true });
    }
    init() {}
    poke() {
      if ((this.frame && (this.frame.playing || this.frame.idle)) || this.pending) return;
      this.pending = requestAnimationFrame(() => { this.pending = 0; if (this.requestRender) this.requestRender(); });
    }
    dispose() {
      window.removeEventListener("pointerdown", this.onDown);
      window.removeEventListener("pointermove", this.onMove);
      window.removeEventListener("pointerup", this.onUp);
      window.removeEventListener("pointercancel", this.onUp);
      window.removeEventListener("wheel", this.onWheel);
      cancelAnimationFrame(this.pending);
      document.documentElement.style.cursor = "";
      const lose = this.gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    }

    // ---- 加顶点 ----
    v(x, y, z, ox, oy, oz, r, g, b, a, side) {
      if (this.n >= VMAX) return;
      const o = this.n++ * STRIDE, d = this.data;
      d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = ox; d[o + 4] = oy; d[o + 5] = oz;
      d[o + 6] = r; d[o + 7] = g; d[o + 8] = b; d[o + 9] = a; d[o + 10] = side;
    }
    // 一条面：每一步给两个边上的点，自动接起来。颜色直接给预乘好的 r g b a
    strip2(x0, y0, z0, r0, g0, b0, a0, x1, y1, z1, r1, g1, b1, a1) {
      const p = this.sp;
      if (this.sOn) {
        this.v(p[0], p[1], p[2], 0, 0, 0, p[3], p[4], p[5], p[6], 0);
        this.v(p[7], p[8], p[9], 0, 0, 0, p[10], p[11], p[12], p[13], 0);
        this.v(x0, y0, z0, 0, 0, 0, r0, g0, b0, a0, 0);
        this.v(p[7], p[8], p[9], 0, 0, 0, p[10], p[11], p[12], p[13], 0);
        this.v(x1, y1, z1, 0, 0, 0, r1, g1, b1, a1, 0);
        this.v(x0, y0, z0, 0, 0, 0, r0, g0, b0, a0, 0);
      }
      p[0] = x0; p[1] = y0; p[2] = z0; p[3] = r0; p[4] = g0; p[5] = b0; p[6] = a0;
      p[7] = x1; p[8] = y1; p[9] = z1; p[10] = r1; p[11] = g1; p[12] = b1; p[13] = a1;
      this.sOn = true;
    }
    // 同一种颜色的面：两边各自的透明度
    strip(c, x0, y0, z0, a0, x1, y1, z1, a1, wh = 0, solid = 1) {
      const r = c[0] + (1 - c[0]) * wh, g = c[1] + (1 - c[1]) * wh, b = c[2] + (1 - c[2]) * wh;
      this.strip2(x0, y0, z0, r * a0, g * a0, b * a0, a0 * solid, x1, y1, z1, r * a1, g * a1, b * a1, a1 * solid);
    }
    // 一条有宽度的线：line(px) 开始，之后每个 lineTo 接一段
    line(px) { this.lOn = false; this.lw = px * 0.5 * this.dpr + 0.8; }
    lineTo(c, x, y, z, a, wh = 0, solid = 1) {
      const r = (c[0] + (1 - c[0]) * wh) * a, g = (c[1] + (1 - c[1]) * wh) * a, b = (c[2] + (1 - c[2]) * wh) * a, al = a * solid;
      const p = this.lp, w = this.lw;
      if (this.lOn && (p[6] > 0.003 || a > 0.003)) {
        const ex = 2 * x - p[0], ey = 2 * y - p[1], ez = 2 * z - p[2];   // 终点沿原方向再往前一点，两头的法线方向才一致
        this.v(p[0], p[1], p[2], x, y, z, p[3], p[4], p[5], p[6] * solid, w);
        this.v(p[0], p[1], p[2], x, y, z, p[3], p[4], p[5], p[6] * solid, -w);
        this.v(x, y, z, ex, ey, ez, r, g, b, al, w);
        this.v(p[0], p[1], p[2], x, y, z, p[3], p[4], p[5], p[6] * solid, -w);
        this.v(x, y, z, ex, ey, ez, r, g, b, al, -w);
        this.v(x, y, z, ex, ey, ez, r, g, b, al, w);
      }
      p[0] = x; p[1] = y; p[2] = z; p[3] = r; p[4] = g; p[5] = b; p[6] = a;
      this.lOn = true;
    }

    draw(f) {
      const gl = this.gl, { w, h } = f;
      this.frame = f;
      this.dpr = f.dpr || 1;
      const t = f.t, dt = clamp(t - this.lastT, 0, 0.1);
      this.lastT = t;
      const playing = !!(f.playing && f.phase != null), calm = !!f.reduced, idle = !!f.idle && !playing;
      const by = Object.fromEntries(f.stems.map(s => [s.name, s]));
      const d = by.drums;
      const e = {
        t, dt, playing, calm, idle, by, phase: playing ? f.phase : null,
        kick: playing && d && d.on && !calm ? Math.min(1, GP.envAt(d.steps.low, f.beat)) : 0,
        flash: playing && !calm && f.dropAge != null && f.dropAge >= 0 && f.dropAge < 5 ? Math.exp(-f.dropAge * 1.6) : 0,
        winDur: f.winDur || 7.6,
      };

      // 镜头：不绕圈，只在原地左右轻轻摆；拖动之后先停一会儿
      if ((playing || idle) && !calm && !this.drag && t - this.userT > 2.5) this.swayT += dt;
      const aspect = w / h, yaw = this.yaw + this.sway * Math.sin(this.swayT * (idle ? 0.22 : 0.32));
      const dist = this.dist / clamp(aspect / 1.45, 0.5, 1) - 0.3 * e.flash;
      const cp = Math.cos(this.pitch);
      e.eye = [dist * cp * Math.sin(yaw), this.ty + dist * Math.sin(this.pitch), dist * cp * Math.cos(yaw)];
      const mvp = viewProj(e.eye, [0, this.ty, 0], 0.74, aspect);

      this.n = 0;
      this.build(f, e);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.DEPTH_TEST);
      gl.clearColor(BG[0], BG[1], BG[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!this.n) return;
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const p = this.prog;
      gl.useProgram(p);
      gl.uniformMatrix4fv(gl.getUniformLocation(p, "uMVP"), false, mvp);
      gl.uniform2f(gl.getUniformLocation(p, "uView"), w, h);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
      gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, this.n * STRIDE), gl.DYNAMIC_DRAW);
      const attrs = [["aPos", 3, 0], ["aOther", 3, 12], ["aCol", 4, 24], ["aSide", 1, 40]];
      for (const [name, size, off] of attrs) {
        const a = gl.getAttribLocation(p, name);
        gl.enableVertexAttribArray(a);
        gl.vertexAttribPointer(a, size, gl.FLOAT, false, STRIDE * 4, off);
      }
      gl.drawArrays(gl.TRIANGLES, 0, this.n);
    }
  }

  // ======================================================================
  // 叠片
  // ======================================================================
  GP.stages.cStack = class extends Scene {
    init() {
      this.yaw = -0.5; this.pitch = 0.6; this.dist = 4.3; this.sway = 0.2; this.ty = 0;
      this.sy = {}; this.gap = null; this.rank = null; this.merged = false;
    }
    build(f, e) {
      const { t, playing, idle, by, calm } = e, W = 2.6, D = 0.95, X0 = -W / 2;
      // 先加入的在下面，后加入的落在最上面
      let live = ORDER.filter(n => by[n] && by[n].on);
      if (playing) {
        live.sort((a, b) => (by[a].joinAge === by[b].joinAge ? 0 : by[a].joinAge > by[b].joinAge ? -1 : 1));
        this.rank = live.slice();
        this.merged = f.dropAge != null && f.dropAge >= 0;
      } else if (this.rank) {
        live.sort((a, b) => (this.rank.indexOf(a) + 9) % 9 - (this.rank.indexOf(b) + 9) % 9);
      }
      for (const n of ORDER) if (!live.includes(n)) delete this.sy[n];
      const k = 1 - Math.exp(-e.dt * 9), gapT = this.merged ? 0.07 : 0.38;
      this.gap = this.gap == null ? gapT : this.gap + (gapT - this.gap) * k;

      const sheets = live.map((name, r) => {
        const s = by[name];
        const yT = (r - (live.length - 1) / 2) * this.gap;
        const y0 = (this.sy[name] = this.sy[name] == null ? yT : this.sy[name] + (yT - this.sy[name]) * k);
        const g = playing ? clamp(s.joinAge / 0.9, 0, 1) : 1;
        const bob = calm ? 0 : idle ? 0.012 * Math.sin(t * 0.6 + r * 1.3) : name === "drums" ? -0.03 * e.kick : 0;
        return { name, s, r, a0: ease(g), y: y0 + (1 - easeOut(g)) * 0.9 + bob };
      });
      if (this.pitch < 0) sheets.reverse();

      const px = e.phase == null ? null : X0 + e.phase * W;
      const apart = ss(0.1, 0.3, this.gap), topY = Math.max(...sheets.map(s => s.y), -9);   // 合成一片之后，边线和指针只留最上面那一份
      for (const { name, s, a0, y } of sheets) {
        const solo = y >= topY - 1e-6 ? 1 : apart;
        const col = COLORS[name], lvl = playing ? s.level || 0 : 0, wh = 0.6 * e.flash;
        const cur = smooth(s.ring), prev = s.ringPrev ? smooth(s.ringPrev) : cur;
        const morph = playing ? ease(clamp(e.phase / 0.05, 0, 1)) : 1;   // 换到下四小节时，波形在最开始的一小会儿变过去
        const zb = D / 2 - 0.13, depth = D - 0.27;

        // 片身：很淡的一片，两头淡出
        this.sOn = false;
        for (let i = 0; i <= 40; i++) {
          const u = i / 40, x = X0 + u * W, a = (0.05 + 0.05 * lvl) * fade(u) * a0;
          this.strip(col, x, y, -D / 2, a * 0.7, x, y, D / 2, a);
        }
        for (const [z, al] of [[-D / 2, 0.16], [D / 2, 0.42]]) {
          this.line(1);
          for (let i = 0; i <= 40; i++) { const u = i / 40; this.lineTo(col, X0 + u * W, y, z, al * fade(u) * a0 * (0.3 + 0.7 * solo), wh); }
        }

        // 印在片上的波形：一条不动的主线，下面一层淡淡的底色；指针走过的部分更亮
        for (const part of [0, 1]) {
          this.sOn = false;
          this.line(2);
          for (let i = 0; i <= K; i++) {
            const u = i / K, x = X0 + u * W;
            const val = at(prev, u) + (at(cur, u) - at(prev, u)) * morph;
            const played = e.phase == null ? 0.75 : ss(e.phase + 0.004, e.phase - 0.012, u);
            const ef = fade(u) * a0, z = zb - val * depth;
            if (part === 0) this.strip(col, x, y, zb, (0.05 + 0.1 * played) * ef, x, y, z, (0.1 + 0.26 * played) * ef);
            else this.lineTo(col, x, y, z, (0.45 + 0.55 * played) * ef, 0.2 * played + wh);
          }
        }

        if (px != null) {
          // 指针：片上一条横线；主线上跟着它走的一小片立起来的“鳍”，高度是这一轨现在的音量
          this.line(1.4);
          this.lineTo(IVORY, px, y, -D / 2, 0); this.lineTo(IVORY, px, y, -D / 2 + 0.1, 0.75 * a0 * solo);
          this.lineTo(IVORY, px, y, D / 2 - 0.05, 0.75 * a0 * solo); this.lineTo(IVORY, px, y, D / 2 + 0.04, 0);
          this.sOn = false;
          for (let i = 0; i <= 24; i++) {
            const q = i / 24, u = e.phase - 0.085 * (1 - q);
            if (u < 0) { this.sOn = false; continue; }
            const val = at(prev, u) + (at(cur, u) - at(prev, u)) * morph, z = zb - val * depth, x = X0 + u * W;
            const hgt = (0.02 + 0.2 * lvl) * q * q * a0;
            this.strip(col, x, y, z, 0.55 * q * a0, x, y + hgt, z, 0, 0.3);
          }
        }
      }
      // 把各片上的指针连起来的一根很淡的竖线
      if (px != null && sheets.length > 1) {
        const ys = sheets.map(s => s.y), lo = Math.min(...ys), hi = Math.max(...ys);
        this.line(1);
        this.lineTo(IVORY, px, lo, D / 2, 0.3 * apart); this.lineTo(IVORY, px, hi, D / 2, 0.3 * apart);
      }
    }
  };

  // ======================================================================
  // 山脊
  // ======================================================================
  const SLOT_A = [0, 1, 0.45, 0.2, 0, 0];   // 第 -1、0、1、2、3 个位置的亮度
  GP.stages.cRidge = class extends Scene {
    init() {
      this.yaw = -0.3; this.pitch = 0.5; this.dist = 4.5; this.sway = 0.16; this.ty = 0.05;
      this.yawMax = 1.1; this.lv = ORDER.map(() => new Float32Array(64)); this.li = 0;
    }
    build(f, e) {
      const { t, playing, idle, by, calm } = e, W = 2.7, X0 = -W / 2, H = 0.38, DZ = 0.15, GROUP = 0.58;
      // 记下最近一秒的音量：后面的线会晚一点跟着抬一下，像回声往远处传
      this.li = (this.li + 1) % 64;
      ORDER.forEach((n, i) => { this.lv[i][this.li] = playing && by[n] && by[n].on ? by[n].level || 0 : 0; });
      const shift = playing && !calm ? 1 - ease(clamp(e.phase / 0.07, 0, 1)) : 0;   // 换到下四小节：所有线往后退一格

      const lines = [];
      ORDER.forEach((name, i) => {
        const s = by[name];
        if (!s) return;
        const zf = 0.9 - i * GROUP, col = COLORS[name];
        if (!s.on) { lines.push({ z: zf, col, flat: true }); return; }
        const g = playing ? ease(clamp(s.joinAge / 1.1, 0, 1)) : 1;
        const hist = s.hist || [s.ring, s.ring];
        [s.ring, ...hist].forEach((ring, j) => {
          if (!ring) return;
          if (j && playing && s.joinAge < j * e.winDur - 0.3) return;   // 这一层加入之前的四小节没放过，不画
          const pos = j - shift, lo = Math.floor(pos), fr = pos - lo;
          const a = SLOT_A[lo + 1] + (SLOT_A[lo + 2] - SLOT_A[lo + 1]) * fr;
          if (a < 0.01) return;
          const echo = j && playing && !calm ? 0.05 * this.lv[i][(this.li - j * 7 + 128) % 64] : 0;
          const drift = idle && !calm ? 0.012 * Math.sin(t * 0.7 - j * 0.8 - i * 0.5) : 0;
          lines.push({
            z: zf - pos * DZ, col, arr: smooth(ring), a, main: j === 0, g: j ? 1 : g,
            lift: echo + drift, amp: s.hist ? 1 : Math.pow(0.78, j), skew: 0, lvl: playing ? s.level || 0 : 0,
          });
        });
      });
      // 远的先画，近的后画：近处的山会把后面的线挡住，画面才不乱
      const front = e.eye[2] >= 0 ? 1 : -1;
      lines.sort((p, q) => (p.z - q.z) * front);

      const wh = 0.5 * e.flash;
      for (const L of lines) {
        if (L.flat) {
          this.line(1);
          for (let i = 0; i <= 32; i++) { const u = i / 32; this.lineTo(IVORY, X0 + u * W, 0, L.z, 0.13 * fade(u)); }
          continue;
        }
        const yOf = u => L.lift + at(L.arr, clamp(u + L.skew, 0, 1)) * H * L.amp * L.g;
        this.sOn = false;
        for (let i = 0; i <= K; i++) {
          const u = i / K, x = X0 + u * W, y = yOf(u), ef = fade(u) * Math.min(1, L.a * 2.2), tint = 0.2 * L.a * ef;
          const r = BG[0] + (L.col[0] - BG[0]) * tint, g = BG[1] + (L.col[1] - BG[1]) * tint, b = BG[2] + (L.col[2] - BG[2]) * tint;
          this.strip2(x, 0, L.z, BG[0] * ef, BG[1] * ef, BG[2] * ef, ef, x, y, L.z, r * ef, g * ef, b * ef, ef);
        }
        this.line(L.main ? 2 : 1.2);
        for (let i = 0; i <= K; i++) {
          const u = i / K, y = yOf(u);
          const played = !L.main || e.phase == null ? 1 : 0.5 + 0.5 * ss(e.phase + 0.004, e.phase - 0.012, u);
          this.lineTo(L.col, X0 + u * W, y, L.z, L.a * played * fade(u) * (L.main ? 1 : 0.9), (L.main ? 0.2 : 0) + wh * L.a);
        }
        if (L.main && e.phase != null) {   // 指针：主线上一根跟着音量长短的小竖线
          const x = X0 + e.phase * W, y = yOf(e.phase), a = fade(e.phase) * L.g;
          this.line(1.6);
          this.lineTo(IVORY, x, y, L.z, 0.9 * a, 1); this.lineTo(L.col, x, y + 0.04 + 0.16 * L.lvl, L.z, 0, 0.3);
        }
      }
    }
  };

  // ======================================================================
  // 琴弦
  // ======================================================================
  const P = 180, WIDTH = { drums: 2.4, bass: 3.2, other: 2, vocals: 1.6 };
  GP.stages.cStrings = class extends Scene {
    init() {
      this.yaw = 0.1; this.pitch = 0.16; this.dist = 4; this.sway = 0.12; this.ty = 0;
      this.yawMax = 0.9; this.pitchMin = -0.9; this.pitchMax = 0.9;
      this.st = ORDER.map(() => ({ d: new Float32Array(P), hi: new Float32Array(P), lo: new Float32Array(P) }));
      this.tmp = new Float32Array(P); this.raw = new Float32Array(P);
    }
    // 这一轨此刻的波形 → 弦的形状。从一个“由负转正”的位置开始取，低音才不会每帧乱跳
    shape(wave, level) {
      const out = this.tmp, raw = this.raw, half = wave.length >> 1;
      let start = 0;
      for (let j = 1; j < half; j++) {
        if (wave[j - 1] < 0 && wave[j] >= 0 && wave[Math.min(wave.length - 1, j + 24)] > 0) { start = j; break; }
      }
      const span = half / P;
      let peak = 1e-4;
      for (let i = 0; i < P; i++) {
        const a = Math.floor(start + i * span), b = Math.max(a + 1, Math.floor(start + (i + 1) * span));
        let sum = 0;
        for (let j = a; j < b; j++) sum += wave[j];
        raw[i] = sum / (b - a);
      }
      for (let i = 0; i < P; i++) {   // 再抹平一次：弦是连续的东西，不该有毛刺
        const r = j => raw[clamp(i + j, 0, P - 1)];
        out[i] = (r(-2) + 2 * r(-1) + 3 * r(0) + 2 * r(1) + r(2)) / 9;
        peak = Math.max(peak, Math.abs(out[i]));
      }
      const k = Math.pow(level, 0.6) / peak;
      for (let i = 0; i < P; i++) out[i] *= k;
      return out;
    }
    build(f, e) {
      const { t, playing, idle, by, calm } = e, L = 2.7, AMP = 0.22;
      ORDER.forEach((name, i) => {
        const s = by[name];
        if (!s) return;
        const st = this.st[i], col = COLORS[name], y0 = (i - 1.5) * 0.46, z0 = (1.5 - i) * 0.16;
        const live = playing && s.on && s.wave;
        const tgt = live ? this.shape(s.wave, s.level || 0) : null;
        const kf = live ? 0.45 : 0.14;
        for (let p = 0; p < P; p++) {
          const u = p / (P - 1), pin = Math.pow(Math.sin(Math.PI * u), 0.5);
          let target = 0;
          if (tgt) target = tgt[p] * AMP * pin;
          else if (idle && !calm) target = 0.016 * Math.sin(Math.PI * u * (i + 1)) * Math.sin(t * (0.55 + 0.13 * i) + i);
          st.d[p] += (target - st.d[p]) * kf;
          st.hi[p] = Math.max(st.d[p], st.hi[p] + (st.d[p] - st.hi[p]) * 0.07);
          st.lo[p] = Math.min(st.d[p], st.lo[p] + (st.d[p] - st.lo[p]) * 0.07);
        }
        const g = !s.on ? 0 : playing ? ease(clamp(s.joinAge / 1.2, 0, 1)) : 1, wh = 0.5 * e.flash;
        const X = p => (p / (P - 1) * 2 - 1) * L;

        // 不动的那条直线：弦停下来的位置
        this.line(1);
        for (let p = 0; p <= 32; p++) { const u = p / 32; this.lineTo(IVORY, (u * 2 - 1) * L, y0, z0, (s.on ? 0.2 : 0.11) * fade(u)); }
        if (!g) return;
        // 振动的范围：一层很淡的影子，像长时间曝光拍到的弦
        this.sOn = false;
        for (let p = 0; p < P; p++) {
          const a = 0.13 * fade(p / (P - 1)) * g;
          this.strip(col, X(p), y0 + st.lo[p], z0, a, X(p), y0 + st.hi[p], z0, a);
        }
        // 弦本身
        this.line(WIDTH[name]);
        for (let p = 0; p < P; p++) this.lineTo(col, X(p), y0 + st.d[p], z0, fade(p / (P - 1)) * g, 0.25 + wh);
      });
    }
  };

  // ======================================================================
  // 轨道格
  // ======================================================================
  const NOTES = new WeakMap(), THR = 0.22;
  const HOLD = 0.28;   // 多响才算“还在响”
  // 一个 16 拍窗口里的“音符”：鼓分成低 / 中 / 高三行（底鼓、军鼓、镲）；其他轨一下一个块，持续的音会拉长
  function notesOf(steps, ring, split) {
    let out = NOTES.get(steps);
    if (out) return out;
    out = [];
    const { low, mid, high } = steps;
    if (split) {
      [low, mid, high].forEach((arr, row) => {
        for (let i = 0; i < 64; i++) if (arr[i] >= THR) out.push({ s: i, len: 1, v: Math.min(1, arr[i]), row });
      });
    } else {
      // 只看音量：按“还在不在响”切成一段一段，中间音量明显重新冲上来的地方断开
      const loud = i => Math.max(ring[4 * i], ring[4 * i + 1], ring[4 * i + 2], ring[4 * i + 3]);
      const attack = i => i > 0 && loud(i) >= 0.45 && loud(i) >= 1.5 * loud(i - 1);
      for (let i = 0; i < 64; ) {
        if (loud(i) < HOLD) { i++; continue; }
        let len = 1, peak = loud(i);
        while (i + len < 64 && len < 16 && loud(i + len) >= HOLD * 0.85 && !attack(i + len)) { peak = Math.max(peak, loud(i + len)); len++; }
        out.push({ s: i, len, v: Math.min(1, peak), row: -1 });
        i += len;
      }
    }
    NOTES.set(steps, out);
    return out;
  }
  GP.stages.cGrid = class extends Scene {
    init() { this.yaw = 0.22; this.pitch = 0.14; this.dist = 4; this.sway = 0.12; this.ty = 0; this.yawMax = 0.9; this.pitchMin = -0.9; this.pitchMax = 0.9; }
    build(f, e) {
      const { t, playing, idle, by, calm } = e;
      const S = 2.7, PX = -0.25, LANE = 0.42, LH = 0.27;       // 一个窗口的长度、指针的位置、轨距、轨高
      const U0 = (-1.3 - PX) / S, U1 = (1.5 - PX) / S;          // 能看到的范围（单位：窗口）
      const phase = playing ? e.phase : idle && !calm ? (t * 0.012) % 1 : f.phase || 0;
      const edge = u => ss(U0, U0 + 0.11, u) * ss(U1, U1 - 0.13, u);
      const wh = 0.5 * e.flash;

      // 最下面一排节拍刻度，跟着一起流动
      const yTick = -1.5 * LANE - LH / 2 - 0.09;
      for (let b = Math.ceil((U0 + phase) * 16); b <= (U1 + phase) * 16; b++) {
        const u = b / 16 - phase, x = PX + u * S, bar = ((b % 4) + 4) % 4 === 0;
        this.line(1);
        this.lineTo(IVORY, x, yTick, 0, (bar ? 0.4 : 0.2) * edge(u)); this.lineTo(IVORY, x, yTick - (bar ? 0.06 : 0.03), 0, (bar ? 0.4 : 0.2) * edge(u));
      }

      ORDER.forEach((name, i) => {
        const s = by[name];
        if (!s) return;
        const col = COLORS[name], yc = (i - 1.5) * LANE, split = name === "drums";
        // 轨道本身：一条很淡的带子，两头淡出
        this.sOn = false;
        for (let k = 0; k <= 32; k++) {
          const u = U0 + (U1 - U0) * (k / 32), x = PX + u * S, a = (s.on ? 0.05 : 0.025) * edge(u);
          this.strip(col, x, yc - LH / 2, 0, a, x, yc + LH / 2, 0, a);
        }
        const wins = [[-1, s.stepsPrev || s.steps, s.ringPrev || s.ring], [0, s.steps, s.ring], [1, s.stepsNext || s.steps, s.ringNext || s.ring]];
        const since = playing && s.on && isFinite(s.joinAge) ? -s.joinAge / e.winDur : -Infinity;   // 这一层是从哪里开始响的
        for (const [wk, steps, ring] of wins) {
          for (const nt of notesOf(steps, ring, split)) {
            const uA = wk + nt.s / 64 - phase, uB = uA + (nt.len - 0.2) / 64;
            if (uB < U0 || uA > U1) continue;
            let dim = 1;
            if (!s.on) {
              if (s.joinIn != null) { if (uA < s.joinIn - 1e-3) continue; }   // 还没加入：只画加入之后会响的
              else dim = playing ? 0.22 : 0.5;                                  // 被静音的轨
            } else if (uA < since - 0.01) continue;
            const hit = playing && uA <= 0 && dim === 1 ? Math.exp(uA * 16 * 1.5) : 0, sounding = playing && uA <= 0 && uB > 0 && dim === 1;
            const a = (uA > 0 || !playing ? 0.5 : 0.22 + 0.78 * Math.max(hit, sounding ? 0.55 : 0)) * dim * edge((uA + uB) / 2);
            let y, hgt;
            if (split) { hgt = (LH / 3) * 0.72 * (0.55 + 0.45 * nt.v); y = yc + (nt.row - 1) * (LH / 3); }
            else { hgt = LH * (0.22 + 0.5 * nt.v); y = yc; }
            hgt *= 1 + 0.4 * hit;
            const xA = PX + Math.max(uA, U0) * S, xB = PX + Math.min(uB, U1) * S, z = calm ? 0 : 0.16 * hit, w = 0.6 * hit + wh * (uA <= 0 ? 0 : 0.3);
            this.sOn = false;
            this.strip(col, xA, y - hgt / 2, z, a * 0.72, xA, y + hgt / 2, z, a, w);
            this.strip(col, xB, y - hgt / 2, z, a * 0.72, xB, y + hgt / 2, z, a, w);
          }
        }
        // 指针上这一轨的那一小段：音量越大越亮
        if (playing && s.on) {
          this.line(3);
          this.lineTo(col, PX, yc - LH / 2, 0.01, 0.15 + 0.85 * (s.level || 0), 0.4); this.lineTo(col, PX, yc + LH / 2, 0.01, 0.15 + 0.85 * (s.level || 0), 0.4);
        }
      });

      // 指针：一条竖线，上下两头淡出
      const top = 1.5 * LANE + LH / 2, a = playing ? 0.85 : 0.35;
      this.line(1.5);
      this.lineTo(IVORY, PX, -top - 0.16, 0.01, 0); this.lineTo(IVORY, PX, -top - 0.02, 0.01, a, wh);
      this.lineTo(IVORY, PX, top + 0.02, 0.01, a, wh); this.lineTo(IVORY, PX, top + 0.16, 0.01, 0);
    }
  };
})();
