/* 方案 C「轨道」3D 版：可以用鼠标拖动旋转。全部用平滑的面和线来画，不用颗粒。
   四条音轨是四条同心的环（里到外：鼓、贝斯、其他、人声），起伏就是这一轨的音量；
   指针扫过的地方最亮，过去的部分慢慢淡出，前面的部分提前淡入，看起来是连续流动的。
   三种画面（GP.cStyle）：
     1 光带：每条音轨是一片立着的半透明薄片，绕成一圈
     2 涟漪：只用细线，每条音轨是几圈同心线隆起的山脊
     3 丝带：每条音轨是一条倾斜的环形丝带，四个轨道面互相交错
   每多一层就多一样东西：鼓 = 核心和冲击波，贝斯 = 地面的光晕，人声 = 外圈的大光环，
   其他 = 最外面的极光幕；到 drop 时整体抬高、镜头推近。 */
(() => {
  "use strict";
  const GP = (window.GP = window.GP || { stages: {} });
  const TAU = Math.PI * 2, TOP = -Math.PI / 2;
  const hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
  const BG = hex("#070B18"), IVORY = hex("#EFE7D2");
  const COLORS = { drums: hex("#FF7A5C"), bass: hex("#7C8CFF"), other: hex("#52E0C4"), vocals: hex("#F7CB5E") };
  const ORDER = ["drums", "bass", "other", "vocals"];
  const PAST = 0.5, FUT = 0.42;   // 指针后面留半圈慢慢淡出，前面提前 0.42 圈淡入
  const N = 256, TRI_MAX = 90000, LINE_MAX = 40000, PT_MAX = 700;
  const TILT_X = [0, 0.5, -0.45, 0.85], TILT_Z = [0, 0.25, 0.4, -0.3];
  const rng = seed => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const phase0 = f => (f.phase == null ? 0 : f.phase);
  const INTERACTIVE = "button, input, label, a, dialog, .sheet, .player, .switch, .hero-actions";

  const VS = `attribute vec3 aPos; attribute vec3 aCol; uniform mat4 uMVP; varying vec3 vCol;
    void main() { gl_Position = uMVP * vec4(aPos, 1.0); vCol = aCol; }`;
  const FS = `precision mediump float; varying vec3 vCol; void main() { gl_FragColor = vec4(vCol, 1.0); }`;
  const PVS = `attribute vec3 aPos; attribute vec4 aCol; attribute float aSize; uniform mat4 uMVP; uniform float uPx; varying vec4 vCol;
    void main() { vec4 p = uMVP * vec4(aPos, 1.0); gl_Position = p; gl_PointSize = clamp(aSize * uPx / max(p.w, 0.05), 1.0, 480.0); vCol = aCol; }`;
  const PFS = `precision mediump float; varying vec4 vCol;
    void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - d), 2.6); gl_FragColor = vec4(vCol.rgb * vCol.a * a, 1.0); }`;
  const QVS = `attribute vec2 aP; void main() { gl_Position = vec4(aP, 0.0, 1.0); }`;
  const QFS = `precision mediump float; uniform vec4 uC; void main() { gl_FragColor = uC; }`;
  // 后期处理：提取亮部 → 两级模糊 → 和原图合成（再加一点色散、暗角）
  const POST_VS = `attribute vec2 aP; varying vec2 vUv; void main() { vUv = aP * 0.5 + 0.5; gl_Position = vec4(aP, 0.0, 1.0); }`;
  const BRIGHT_FS = `precision mediump float; varying vec2 vUv; uniform sampler2D uT;
    void main() { vec3 c = texture2D(uT, vUv).rgb; float l = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c * smoothstep(0.16, 0.6, l), 1.0); }`;
  const BLUR_FS = `precision mediump float; varying vec2 vUv; uniform sampler2D uT; uniform vec2 uDir;
    void main() {
      vec3 c = texture2D(uT, vUv).rgb * 0.227;
      c += (texture2D(uT, vUv + uDir * 1.385).rgb + texture2D(uT, vUv - uDir * 1.385).rgb) * 0.316;
      c += (texture2D(uT, vUv + uDir * 3.231).rgb + texture2D(uT, vUv - uDir * 3.231).rgb) * 0.070;
      gl_FragColor = vec4(c, 1.0);
    }`;
  const COMP_FS = `precision mediump float; varying vec2 vUv; uniform sampler2D uS; uniform sampler2D uB1; uniform sampler2D uB2; uniform float uCA; uniform float uGain;
    void main() {
      vec2 d = vUv - 0.5;
      vec3 s = vec3(texture2D(uS, vUv + d * uCA).r, texture2D(uS, vUv).g, texture2D(uS, vUv - d * uCA).b);
      vec3 c = s + texture2D(uB1, vUv).rgb * 0.9 * uGain + texture2D(uB2, vUv).rgb * 1.3 * uGain;
      c = 1.0 - exp(-c * 1.25);
      c *= 1.0 - dot(d, d) * 0.85;
      gl_FragColor = vec4(c, 1.0);
    }`;

  function program(gl, vs, fs) {
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    return p;
  }

  // 透视 × 观察矩阵（列主序）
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
    return new Float32Array([
      a * xx, f * yx, c * zx, -zx,
      0, f * yy, c * zy, -zy,
      a * xz, f * yz, c * zz, -zz,
      a * tx, f * ty, c * tz + d, -tz,
    ]);
  }

  GP.stages.c = class StageC {
    constructor(canvas, seed, force) {
      const style = String(force || GP.cStyle || "2");
      const other = { s: "cStack", r: "cRidge", q: "cStrings", g: "cGrid" }[style];   // 四个“只画音轨”的画面在 stage-tracks.js
      if (other && GP.stages[other]) return new GP.stages[other](canvas, seed);
      const gl = canvas.getContext("webgl", { alpha: false, antialias: true, preserveDrawingBuffer: true });
      if (!gl) return new GP.stages.c2d(canvas, seed);  // 没有 WebGL 就退回 2D 画面
      this.gl = gl;
      this.bloom = style === "b";                        // 辉光 = 涟漪 + 后期处理
      this.variant = style === "1" || style === "3" ? style : "2";
      this.prog = program(gl, VS, FS);
      this.pprog = program(gl, PVS, PFS);
      this.quad = program(gl, QVS, QFS);
      this.tb = gl.createBuffer(); this.lb = gl.createBuffer(); this.pb = gl.createBuffer(); this.qb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.qb);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      this.tri = new Float32Array(TRI_MAX * 6); this.tn = 0;
      this.line = new Float32Array(LINE_MAX * 6); this.ln = 0;
      this.pts = new Float32Array(PT_MAX * 8); this.pn = 0;
      this.sp = new Float32Array(10); this.spOn = false;
      this.lp = new Float32Array(4); this.lpOn = false;

      const r = rng(seed || 1);
      this.stars = Array.from({ length: 420 }, () => {
        const u = r() * 2 - 1, a = r() * TAU, s = Math.sqrt(1 - u * u), R = 7 + r() * 8;
        return { x: s * Math.cos(a) * R, y: u * R, z: s * Math.sin(a) * R, s: 0.03 + r() * 0.05, a: 0.15 + r() * 0.55 };
      });
      this.spec = new Float32Array(72);
      this.yaw = 0.4 + r() * 0.5;
      this.pitch = 0.5;
      this.dist = 3.6;
      this.userT = -10;
      this.intensity = 0;
      this.punch = 0;
      this.flash = 0;
      this.waves = [];
      this.lastStep = -1;
      this.lastT = 0;
      this.wasDropped = false;
      this.fresh = true;
      this.frame = null;
      this.canvas = canvas;
      // 星系放在页面的 .ring-box 方框里（见 GP.ringBox）。布局一变就平滑地挪过去；页面滚动、窗口变化时要重画
      this.fr = null;
      this.onLayout = () => this.poke();
      window.addEventListener("scroll", this.onLayout, { passive: true });
      window.addEventListener("resize", this.onLayout);
      // 方框自己变大变小（比如出了结果、星系让出下半屏）时窗口没变，也要重画
      const box = document.querySelector(".ring-box");
      if (box) { this.boxRO = new ResizeObserver(this.onLayout); this.boxRO.observe(box); }

      // 鼠标拖动旋转、滚轮缩放（浮窗和按钮上的操作不算）
      this.drag = null;
      this.onDown = e => {
        if (e.pointerType === "touch" || e.button !== 0 || e.target.closest(INTERACTIVE)) return;
        this.drag = { x: e.clientX, y: e.clientY };
        document.documentElement.style.cursor = "grabbing";
      };
      this.onMove = e => {
        if (!this.drag) return;
        this.yaw -= (e.clientX - this.drag.x) * 0.006;
        this.pitch = clamp(this.pitch + (e.clientY - this.drag.y) * 0.005, -0.4, 1.5);
        this.drag = { x: e.clientX, y: e.clientY };
        this.userT = performance.now() / 1000;
        this.tilted = true;   // 拖过以后，镜头的俯仰角听用户的，不再跟着布局变
        this.poke();
      };
      this.onUp = () => { this.drag = null; document.documentElement.style.cursor = ""; };
      this.onWheel = e => {
        if (e.target.closest(INTERACTIVE) || document.documentElement.scrollHeight > window.innerHeight + 4) return;
        this.dist = clamp(this.dist * (1 + Math.sign(e.deltaY) * 0.08), 1.8, 7);
        this.poke();
      };
      window.addEventListener("pointerdown", this.onDown);
      window.addEventListener("pointermove", this.onMove);
      window.addEventListener("pointerup", this.onUp);
      window.addEventListener("pointercancel", this.onUp);
      window.addEventListener("wheel", this.onWheel, { passive: true });
    }

    // 把最外圈的环放进 .ring-box 方框：算出镜头要退多远（k，乘在默认距离上）、画面要平移多少（sx、sy，裁剪空间单位）、
    // 镜头俯仰角（竖长的方框从更上方看，环显得更圆，能把方框填满）。没有方框返回 null
    framing(w, h, dt, calm) {
      const bx = GP.ringBox(this.canvas, w, h);
      if (!bx) { this.fr = null; return null; }
      // 扁的方框保持原来的低角度（更有纵深）；方框比 0.7 更高时才慢慢抬高镜头
      const pitch = 0.5 + 0.38 * clamp((bx.h / bx.w - 0.7) / 0.6, 0, 1);
      const key = [Math.round(bx.w), Math.round(bx.h), w, h, pitch.toFixed(3), this.variant].join();
      if (key !== this.fitKey) { this.fitKey = key; this.fit = this.fitFor(bx, w, h, pitch); }
      const cx = ((bx.x + bx.w / 2) / w) * 2 - 1, cy = 1 - ((bx.y + bx.h / 2) / h) * 2;
      const goal = { k: this.fit.k, sx: cx - this.fit.ox, sy: cy - this.fit.oy, pitch };
      const fr = this.fr;
      if (!fr || calm) { this.fr = goal; return goal; }
      const a = 1 - Math.exp(-Math.max(dt, 1 / 60) * 5);
      let moving = false;
      for (const k of ["k", "sx", "sy", "pitch"]) {
        fr[k] += (goal[k] - fr[k]) * a;
        if (Math.abs(goal[k] - fr[k]) > 0.002) moving = true; else fr[k] = goal[k];
      }
      if (moving) this.poke();   // 没在播放时也要接着画，直到挪到位
      return fr;
    }
    fitFor(bx, w, h, pitch) {
      const R = this.variant === "3" ? 1.35 : 1.1;   // 最外圈环的半径约 1，加上起伏留点余量
      const bw = (bx.w / w) * 2, bh = (bx.h / h) * 2;
      let k = 1, ox = 0, oy = 0;
      for (let it = 0; it < 6; it++) {
        const d = 3.6 * k;
        const m = viewProj([0, d * Math.sin(pitch), d * Math.cos(pitch)], [0, 0.06, 0], 0.74, w / h);
        let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
        for (let i = 0; i < 48; i++) {
          const th = (i / 48) * TAU, x = Math.cos(th) * R, z = Math.sin(th) * R;
          for (const y of [-0.12, 0.18]) {
            const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
            const px = (m[0] * x + m[4] * y + m[8] * z + m[12]) / cw, py = (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw;
            x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
          }
        }
        ox = (x0 + x1) / 2; oy = (y0 + y1) / 2;
        const ratio = Math.max((x1 - x0) / bw, (y1 - y0) / bh);
        if (Math.abs(ratio - 1) < 0.005) break;
        k *= ratio;
      }
      return { k, ox, oy };
    }

    // 没在播放时改了视角，需要自己重画一帧
    poke() {
      if ((this.frame && this.frame.playing) || this.pending) return;
      this.pending = requestAnimationFrame(() => { this.pending = 0; if (this.requestRender) this.requestRender(); });
    }

    dispose() {
      window.removeEventListener("pointerdown", this.onDown);
      window.removeEventListener("pointermove", this.onMove);
      window.removeEventListener("pointerup", this.onUp);
      window.removeEventListener("pointercancel", this.onUp);
      window.removeEventListener("wheel", this.onWheel);
      window.removeEventListener("scroll", this.onLayout);
      window.removeEventListener("resize", this.onLayout);
      if (this.boxRO) this.boxRO.disconnect();
      cancelAnimationFrame(this.pending);
      document.documentElement.style.cursor = "";
      const lose = this.gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    }

    // ---- 辉光用的离屏画布 ----
    target(w, h) {
      const gl = this.gl, tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fbo, w, h };
    }
    beginScene(w, h) {
      const gl = this.gl;
      if (!this.rt || this.rt.w !== w || this.rt.h !== h) {
        if (this.rt) for (const k of ["scene", "a1", "b1", "a2", "b2"]) { gl.deleteTexture(this.rt[k].tex); gl.deleteFramebuffer(this.rt[k].fbo); }
        const hw = Math.max(2, w >> 1), hh = Math.max(2, h >> 1), qw = Math.max(2, w >> 3), qh = Math.max(2, h >> 3);
        this.rt = { w, h, scene: this.target(w, h), a1: this.target(hw, hh), b1: this.target(hw, hh), a2: this.target(qw, qh), b2: this.target(qw, qh) };
        this.fresh = true;
      }
      if (!this.pp) this.pp = { bright: program(gl, POST_VS, BRIGHT_FS), blur: program(gl, POST_VS, BLUR_FS), comp: program(gl, POST_VS, COMP_FS) };
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.rt.scene.fbo);
    }
    pass(prog, dst, w, h, setup) {
      const gl = this.gl;
      gl.useProgram(prog);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fbo : null);
      gl.viewport(0, 0, dst ? dst.w : w, dst ? dst.h : h);
      setup(name => gl.getUniformLocation(prog, name));
      gl.bindBuffer(gl.ARRAY_BUFFER, this.qb);
      const a = gl.getAttribLocation(prog, "aP");
      gl.enableVertexAttribArray(a);
      gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(a);
    }
    post(w, h, kick, flash) {
      const gl = this.gl, rt = this.rt, pp = this.pp;
      const bind = (unit, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t.tex); };
      gl.disable(gl.BLEND);
      this.pass(pp.bright, rt.a1, w, h, u => { bind(0, rt.scene); gl.uniform1i(u("uT"), 0); });
      const blur = (src, dst, dx, dy) => this.pass(pp.blur, dst, w, h, u => { bind(0, src); gl.uniform1i(u("uT"), 0); gl.uniform2f(u("uDir"), dx, dy); });
      blur(rt.a1, rt.b1, 1.3 / rt.a1.w, 0); blur(rt.b1, rt.a1, 0, 1.3 / rt.a1.h);
      blur(rt.a1, rt.b2, 1.2 / rt.a2.w, 0); blur(rt.b2, rt.a2, 0, 1.2 / rt.a2.h);
      blur(rt.a2, rt.b2, 2.2 / rt.a2.w, 0); blur(rt.b2, rt.a2, 0, 2.2 / rt.a2.h);
      this.pass(pp.comp, null, w, h, u => {
        bind(0, rt.scene); bind(1, rt.a1); bind(2, rt.a2);
        gl.uniform1i(u("uS"), 0); gl.uniform1i(u("uB1"), 1); gl.uniform1i(u("uB2"), 2);
        gl.uniform1f(u("uCA"), 0.003 + 0.006 * kick + 0.012 * flash);
        gl.uniform1f(u("uGain"), 1 + 0.35 * kick + 0.8 * flash);
      });
      gl.activeTexture(gl.TEXTURE0);
    }

    // ---- 往缓冲里加顶点。颜色已经乘好透明度（加色混合） ----
    tv(x, y, z, c, a, wh) {
      if (this.tn >= TRI_MAX) return;
      const o = this.tn++ * 6, d = this.tri;
      d[o] = x; d[o + 1] = y; d[o + 2] = z;
      d[o + 3] = (c[0] + (1 - c[0]) * wh) * a; d[o + 4] = (c[1] + (1 - c[1]) * wh) * a; d[o + 5] = (c[2] + (1 - c[2]) * wh) * a;
    }
    // 一条带子：每一步给两个边上的点（各自的透明度和偏白程度），自动接成面
    strip(c, x0, y0, z0, a0, w0, x1, y1, z1, a1, w1) {
      const p = this.sp;
      if (this.spOn) {
        this.tv(p[0], p[1], p[2], c, p[3], p[4]); this.tv(p[5], p[6], p[7], c, p[8], p[9]); this.tv(x0, y0, z0, c, a0, w0);
        this.tv(p[5], p[6], p[7], c, p[8], p[9]); this.tv(x1, y1, z1, c, a1, w1); this.tv(x0, y0, z0, c, a0, w0);
      }
      p[0] = x0; p[1] = y0; p[2] = z0; p[3] = a0; p[4] = w0; p[5] = x1; p[6] = y1; p[7] = z1; p[8] = a1; p[9] = w1;
      this.spOn = true;
    }
    // 一条细线
    lineTo(c, x, y, z, a, wh = 0) {
      const p = this.lp;
      if (this.lpOn && this.ln < LINE_MAX - 2) {
        const d = this.line;
        let o = this.ln++ * 6;
        d[o] = p[0]; d[o + 1] = p[1]; d[o + 2] = p[2]; d[o + 3] = (c[0] + (1 - c[0]) * wh) * p[3]; d[o + 4] = (c[1] + (1 - c[1]) * wh) * p[3]; d[o + 5] = (c[2] + (1 - c[2]) * wh) * p[3];
        o = this.ln++ * 6;
        d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = (c[0] + (1 - c[0]) * wh) * a; d[o + 4] = (c[1] + (1 - c[1]) * wh) * a; d[o + 5] = (c[2] + (1 - c[2]) * wh) * a;
      }
      p[0] = x; p[1] = y; p[2] = z; p[3] = a;
      this.lpOn = true;
    }
    glow(x, y, z, c, a, size, wh = 0) {
      if (this.pn >= PT_MAX) return;
      const o = this.pn++ * 8, d = this.pts;
      d[o] = x; d[o + 1] = y; d[o + 2] = z;
      d[o + 3] = c[0] + (1 - c[0]) * wh; d[o + 4] = c[1] + (1 - c[1]) * wh; d[o + 5] = c[2] + (1 - c[2]) * wh;
      d[o + 6] = a; d[o + 7] = size;
    }

    // 环上第 k 格现在该显示什么：结果放在 this.sv（音量）、this.sa（透明度）、this.sb（指针刚扫过时的加强）
    sample(s, k, phase, playing) {
      const p = (k % N) / N;
      let arr = s.ring, a = 0.75, b = 1;
      if (playing) {
        const dd = (phase - p + 1) % 1;                       // 指针已经扫过它多远（单位：圈）
        if (dd < PAST) {
          arr = p <= phase ? s.ring : s.ringPrev || s.ring;
          a = Math.pow(1 - dd / PAST, 1.5);
          if (dd < 0.08) b = 1 + 0.45 * (1 - dd / 0.08);
        } else {
          const ahead = 1 - dd;
          arr = p > phase ? s.ring : s.ringNext || s.ring;
          a = 0.3 * clamp((FUT - ahead) / 0.14, 0, 1);
        }
      }
      const i = k % N;
      const v = (arr[(i + N - 2) % N] + 2 * arr[(i + N - 1) % N] + 3 * arr[i] + 2 * arr[(i + 1) % N] + arr[(i + 2) % N]) / 9;
      // 待机时波形压得很低，只有一点点缓慢的起伏；真正放歌时才大幅度动起来
      const breathe = this.idleT == null ? 1 : 0.3 * (1 + 0.1 * Math.sin(this.idleT * 0.5 + (i / N) * TAU * 2 + this.idleI * 1.7));
      this.sv = Math.min(1.25, v * breathe); this.sa = a; this.sb = b;
    }

    draw(f) {
      const gl = this.gl, { w, h } = f;
      this.frame = f;
      const t = f.t, dt = clamp(t - this.lastT, 0, 0.1);
      this.lastT = t;
      const playing = f.playing && f.phase != null, calm = f.reduced, V = this.variant;
      const idle = !!f.idle && !playing;   // 没放歌时的待机动画：缓慢转动、起伏
      this.idleT = idle ? t : null;
      const by = Object.fromEntries(f.stems.map(s => [s.name, s]));
      const on = n => !!(by[n] && by[n].on);
      const lv = n => (on(n) ? by[n].level || 0 : 0);
      const fadeIn = (n, sec) => (playing ? clamp(by[n].joinAge / sec, 0, 1) : 1);
      const ease = x => x * x * (3 - 2 * x);

      let layers = 0;
      for (const s of f.stems) if (s.on) layers++;
      const dropped = f.dropAge != null && f.dropAge >= 0;
      if (dropped && !this.wasDropped && playing && !calm) { this.punch = 1; this.flash = 1; this.waves.push({ t0: t, big: true }); }
      this.wasDropped = dropped;
      this.intensity += (layers / 4 + (dropped ? 0.3 : 0) - this.intensity) * (playing ? 0.04 : 1);
      const I = this.intensity;
      this.punch *= Math.exp(-dt * 2.2);
      this.flash *= Math.exp(-dt * 1.4);

      const d = by.drums;
      const kick = playing && on("drums") ? Math.min(1, GP.envAt(d.steps.low, f.beat)) : 0;
      if (playing && on("drums") && !calm) {
        const step = Math.floor(f.beat * 4);
        if (step !== this.lastStep) {
          this.lastStep = step;
          if (d.steps.low[((step % 64) + 64) % 64] > 0.5) this.waves.push({ t0: t, big: false });
        }
      }
      this.waves = this.waves.filter(wv => t - wv.t0 < (wv.big ? 2.6 : 1.5));

      // 镜头：播放时自己慢慢转，层数越多转得越快；拖动之后先停一会儿
      if ((playing || idle) && !calm && !this.drag && t - this.userT > 2.5) this.yaw += dt * (idle ? 0.05 : 0.04 + 0.1 * I);
      // 镜头：有 .ring-box 方框就把环放进方框；没有的话（本地版的旧页面）竖屏时往后退，让最外圈的环左右都能放下
      const fr = this.framing(w, h, dt, calm);
      if (fr && !this.tilted) this.pitch = fr.pitch;
      const fit = fr ? fr.k : Math.max(1, 0.85 / (w / h));
      const dist = this.dist * fit - (calm ? 0 : 0.55 * this.punch + 0.04 * kick * I);
      const cp = Math.cos(this.pitch), eye = [dist * cp * Math.sin(this.yaw), dist * Math.sin(this.pitch), dist * cp * Math.cos(this.yaw)];
      const fov = 0.74, mvp = viewProj(eye, [0, 0.06, 0], fov, w / h);
      if (fr) {
        for (let c = 0; c < 4; c++) { mvp[c * 4] += fr.sx * mvp[c * 4 + 3]; mvp[c * 4 + 1] += fr.sy * mvp[c * 4 + 3]; }
      } else {
        // 竖屏时把整幅画面往上挪，下面留给播放和结果
        const raise = 0.28 * Math.min(1, Math.max(0, (0.85 - w / h) / 0.4));
        if (raise) for (let c = 0; c < 4; c++) mvp[c * 4 + 1] += raise * mvp[c * 4 + 3];
      }

      this.tn = 0; this.ln = 0; this.pn = 0;
      const radius = i => (V === "3" ? 0.46 + 0.25 * i : 0.34 + 0.22 * i);
      // 丝带画面里每条轨道面都是斜的：先在平面里算好，再绕 X、Z 轴转
      const place = (i, th, rad, up) => {
        const x = Math.cos(th) * rad, z = Math.sin(th) * rad;
        if (V !== "3") return [x, up, z];
        const cx = Math.cos(TILT_X[i]), sx = Math.sin(TILT_X[i]), cz = Math.cos(TILT_Z[i]), sz = Math.sin(TILT_Z[i]);
        const y1 = up * cx - z * sx, z1 = up * sx + z * cx;
        return [x * cz - y1 * sz, x * sz + y1 * cz, z1];
      };

      // 稀疏的星空（层数越多越亮）
      for (const st of this.stars) this.glow(st.x, st.y, st.z, IVORY, st.a * (0.35 + 0.65 * Math.min(1, I)), st.s);

      // 贝斯：地面一片跟着呼吸的光晕
      if (on("bass") && V !== "3") {
        const b = lv("bass"), g0 = ease(fadeIn("bass", 2)), R = 2.1 + 0.3 * b, a0 = (0.02 + 0.07 * b) * g0;
        this.spOn = false;
        for (let k = 0; k <= 64; k++) {
          const th = (k / 64) * TAU;
          this.strip(COLORS.bass, 0, -0.03, 0, a0, 0, Math.cos(th) * R, -0.03, Math.sin(th) * R, 0, 0);
        }
      }

      // 底鼓的波：一道真的往外传的波。它经过哪条环，哪条环就被顶起来、亮一下（见 surge），
      // 地面上只留三道很细的同心波纹，不铺大片的光。
      const waves = playing ? this.waves.map(wv => {
        const life = wv.big ? 2.6 : 1.5, a = (t - wv.t0) / life;
        return { rad: 0.1 + a * (wv.big ? 4.6 : 3.0), power: (wv.big ? 1.7 : 1) * (1 - a) ** 1.6, big: wv.big, a };
      }) : [];
      const surge = rr => {
        let sum = 0;
        for (const wv of waves) { const x = (rr - wv.rad) / 0.14; sum += wv.power * Math.exp(-x * x); }
        return Math.min(1.6, sum);
      };
      for (const wv of waves) {
        const c = wv.big ? IVORY : COLORS.drums, al = (wv.big ? 0.75 : 0.5) * wv.power * (0.55 + 0.45 * Math.min(1, I));
        [0, 0.07, 0.15].forEach((back, q) => {
          const rr = wv.rad - back;
          if (rr <= 0.05) return;
          this.lpOn = false;
          for (let k = 0; k <= 128; k++) { const th = (k / 128) * TAU; this.lineTo(c, Math.cos(th) * rr, 0, Math.sin(th) * rr, al * [1, 0.45, 0.2][q], q ? 0 : 0.35); }
        });
        if (wv.big) {  // drop：从中心放出稀疏的几道细光，长短不一，不排成整齐的格子
          for (let k = 0; k < 14; k++) {
            const th = (k / 14) * TAU + 0.3 + Math.sin(k * 7.3) * 0.18, reach = 0.55 + 0.45 * Math.abs(Math.sin(k * 3.7));
            const r0 = Math.max(0.14, wv.rad * 0.3), r1 = wv.rad * reach;
            if (r1 <= r0) continue;
            this.lpOn = false;
            this.lineTo(IVORY, Math.cos(th) * r0, 0.01, Math.sin(th) * r0, 0);
            this.lineTo(IVORY, Math.cos(th) * (r0 + r1) / 2, 0.01, Math.sin(th) * (r0 + r1) / 2, al * 0.6, 0.5);
            this.lineTo(IVORY, Math.cos(th) * r1, 0.01, Math.sin(th) * r1, 0);
          }
        }
      }

      // 节拍刻度：环外面 16 个小刻度，当前这一拍的刻度亮起来
      if (V !== "3") {
        const RB = 1.2, cur = playing ? Math.floor(phase0(f) * 16) : -1;
        for (let b = 0; b < 16; b++) {
          const th = TOP + (b / 16) * TAU, hot = b === cur, len = (b % 4 ? 0.03 : 0.06) * (hot ? 1.7 : 1);
          this.lpOn = false;
          this.lineTo(IVORY, Math.cos(th) * RB, 0, Math.sin(th) * RB, hot ? 1 : 0.3, hot ? 1 : 0);
          this.lineTo(IVORY, Math.cos(th) * (RB + len), 0, Math.sin(th) * (RB + len), hot ? 1 : 0.3, hot ? 1 : 0);
        }
      }

      // 四条音轨
      const phase = f.phase, lift = 1 + 0.35 * this.flash;
      ORDER.forEach((name, i) => {
        const s = by[name], r = radius(i), col = COLORS[name], isOn = on(name);
        this.idleI = i;
        // 轨道本身的细线（没加入的轨只有这条线）
        this.lpOn = false;
        for (let k = 0; k <= 128; k++) {
          const q = place(i, TOP + (k / 128) * TAU, r, 0);
          this.lineTo(IVORY, q[0], q[1], q[2], isOn ? 0.2 : 0.09);
        }
        if (!isOn) return;
        const grow = ease(fadeIn(name, 1.2)), live = 0.85 + 0.35 * (s.level || 0);
        const push = surge(r);  // 底鼓的波正经过这条环
        const H = (V === "2" ? 0.42 : 0.36) * grow * lift * (playing ? live : 1) * (1 + 0.35 * push);

        if (V === "2") {
          // 涟漪：每条环有一条不动的主线，它就是这一轨的波形，高度固定，不随音量或底鼓缩放。
          // 会动的是别的东西：两侧的伴线跟着音量起落、摇摆，主线上的柔光跟着底鼓的波亮起来。
          const H0 = 0.42 * grow, lvl = playing ? s.level || 0 : 0, bright = 1 + 0.9 * push;
          for (const j of [-1, 0, 1]) {
            this.lpOn = false;
            for (let k = 0; k <= N; k++) {
              this.sample(s, k, phase, playing);
              const th = TOP + (k / N) * TAU;
              if (j === 0) {
                this.lineTo(col, Math.cos(th) * r, this.sv * H0, Math.sin(th) * r, Math.min(1, this.sa * grow * 0.95), 0.45);
              } else {
                const sway = calm || !playing ? 0 : Math.sin(th * 5 + t * 2.6 + i * 1.3 + j);
                const rr = r + j * (0.035 + 0.03 * lvl + 0.03 * push) + sway * 0.012 * (0.3 + lvl);
                const y = this.sv * H0 * (0.3 + 0.6 * lvl + 0.35 * push) + sway * 0.02 * lvl;
                this.lineTo(col, Math.cos(th) * rr, y, Math.sin(th) * rr, Math.min(1, this.sa * grow * (0.16 + 0.3 * lvl) * bright), 0);
              }
            }
          }
          for (const part of [0, 1, 2]) {
            this.spOn = false;
            this.lpOn = false;
            for (let k = 0; k <= N; k++) {
              this.sample(s, k, phase, playing);
              const th = TOP + (k / N) * TAU, cx = Math.cos(th), sz = Math.sin(th), y = this.sv * H0, a = this.sa * grow;
              if (part === 0) this.strip(col, cx * r, y, sz * r, a * (0.45 + 0.45 * lvl) * bright, 0.5, cx * r, y + 0.012 + 0.02 * push, sz * r, 0, 0.5);  // 主线上的柔光
              else if (part === 1) this.strip(col, cx * r, y, sz * r, a * 0.13, 0, cx * (r + 0.06), 0, sz * (r + 0.06), 0, 0);   // 很淡的坡面
              else this.lineTo(col, cx * r, -y * 0.4, sz * r, a * 0.14);                                                             // 倒影
            }
          }
        } else if (V === "3") {
          // 丝带：轨道面是斜的，带子外沿跟着音量翘起来
          for (const part of [0, 1]) {
            this.spOn = false;
            for (let k = 0; k <= N; k++) {
              this.sample(s, k, phase, playing);
              const th = TOP + (k / N) * TAU, up = this.sv * H * this.sb, a = this.sa * grow;
              if (part === 0) {
                const p0 = place(i, th, r - 0.07, -up * 0.3), p1 = place(i, th, r + 0.07, up * 0.7);
                this.strip(col, p0[0], p0[1], p0[2], a * 0.07, 0, p1[0], p1[1], p1[2], a * 0.55, 0.15);
              } else {
                const p0 = place(i, th, r + 0.07, up * 0.7), p1 = place(i, th, r + 0.085, up * 0.7 + 0.004);
                this.strip(col, p0[0], p0[1], p0[2], a * 0.95, 0.6, p1[0], p1[1], p1[2], 0, 0.6);
              }
            }
          }
        } else {
          // 光带：立着的薄片（下淡上亮）+ 上沿一条亮边 + 地面下的倒影
          for (const part of [0, 1, 2]) {
            this.spOn = false;
            for (let k = 0; k <= N; k++) {
              this.sample(s, k, phase, playing);
              const th = TOP + (k / N) * TAU, cx = Math.cos(th), sz = Math.sin(th), y = this.sv * H * this.sb, a = this.sa * grow, rt = r + y * 0.07;
              if (part === 0) this.strip(col, cx * r, 0, sz * r, a * 0.08, 0, cx * rt, y, sz * rt, a * 0.5, 0.1);
              else if (part === 1) this.strip(col, cx * rt, y, sz * rt, a, 0.65, cx * rt, y + 0.014, sz * rt, 0, 0.65);
              else this.strip(col, cx * r, 0, sz * r, a * 0.13, 0, cx * r, -y * 0.5, sz * r, 0, 0);
            }
          }
        }
      });

      // 人声：外面几道缓慢转动的大光环
      if (on("vocals")) {
        const v = lv("vocals"), g0 = ease(fadeIn("vocals", 2)), spin = calm ? 0 : t * 0.07;
        [[1.8, 0.35, 0.2], [2.25, -0.5, 0.45]].forEach(([R, tx, tz], j) => {
          const cx0 = Math.cos(tx), sx0 = Math.sin(tx), cz0 = Math.cos(tz + spin * (j % 2 ? -1 : 1)), sz0 = Math.sin(tz + spin * (j % 2 ? -1 : 1));
          const al = (0.05 + 0.15 * v) * g0 * (1 + 0.8 * surge(R)), wd = 0.006 + 0.008 * v;
          this.spOn = false;
          for (let k = 0; k <= 160; k++) {
            if (k / 160 > g0) break;
            const th = (k / 160) * TAU;
            const pt = rad => { const x = Math.cos(th) * rad, z = Math.sin(th) * rad, y1 = -z * sx0, z1 = z * cx0; return [x * cz0 - y1 * sz0, x * sz0 + y1 * cz0, z1]; };
            const p0 = pt(R - wd), p1 = pt(R + wd);
            const arc = al * Math.pow(0.5 + 0.5 * Math.sin(th + j * 2.1 + (calm ? 0 : t * 0.2)), 2);  // 只亮一段弧，不画成完整的圆
            this.strip(COLORS.vocals, p0[0], p0[1], p0[2], 0, 0.3, p1[0], p1[1], p1[2], arc, 0.3);
          }
        });
      }

      // 其他（合成器等）：最外面一圈极光幕，高度跟着频谱
      if (on("other")) {
        const s = by.other, g0 = ease(fadeIn("other", 1.6)), n = this.spec.length;
        for (let b = 0; b < n; b++) {
          let target;
          if (s.freq) target = Math.pow(s.freq[Math.min(s.freq.length - 1, Math.floor(4 * Math.pow(420 / 4, b / (n - 1))))] / 255, 1.4);
          else target = s.ring[Math.floor((b / n) * 256)] * 0.55;
          this.spec[b] += (target - this.spec[b]) * (playing ? 0.25 : 1);
        }
        const R = V === "3" ? 1.5 : 1.42, spin = calm ? 0 : t * 0.05, hit = 1 + 0.7 * surge(R);
        // 不要有清楚的几何边界：幕的脚下和顶上都淡到没有（中间最亮），半径也不是正圆，会缓慢地飘
        for (const part of [0, 1]) {
          this.spOn = false;
          for (let k = 0; k <= 288; k++) {
            const u = ((k % 288) / 288) * n, b0 = Math.floor(u) % n, b1 = (b0 + 1) % n, fr = u - Math.floor(u);
            const sway = idle ? 0.3 * (1 + 0.1 * Math.sin(t * 0.4 + (k / 288) * TAU * 3)) : 1;
            const val = (this.spec[b0] * (1 - fr) + this.spec[b1] * fr) * sway, ang = (k / 288) * TAU, th = ang + spin;
            const drift = calm ? 0 : t * 0.12;
            const rr = R + 0.1 * Math.sin(ang * 3 + drift) + 0.06 * Math.sin(ang * 5 - drift * 1.7);
            const cx = Math.cos(th), sz = Math.sin(th), y = (0.1 + val * 1.2) * g0 * lift, al = (0.04 + 0.22 * val) * g0 * hit;
            const ym = y * 0.3, rm = rr + 0.02, rt = rr + 0.07;
            if (part === 0) this.strip(COLORS.other, cx * rr, -0.02, sz * rr, 0, 0, cx * rm, ym, sz * rm, al, 0.15);
            else this.strip(COLORS.other, cx * rm, ym, sz * rm, al, 0.15, cx * rt, y, sz * rt, 0, 0.5);
          }
        }
      }

      // 核心：底鼓让它鼓一下
      const coreC = on("drums") ? COLORS.drums : IVORY, pulse = idle ? 0.15 + 0.06 * Math.sin(t * 0.9) : kick;
      this.glow(0, 0.02, 0, coreC, on("drums") ? 0.45 + 0.55 * pulse : 0.15, 0.26 + 0.28 * pulse + 0.6 * this.flash);
      this.glow(0, 0.02, 0, IVORY, on("drums") ? 0.9 : 0.3, 0.09 + 0.05 * kick, 1);

      // 指针和每条轨道上的光点
      if (playing) {
        const th = TOP + phase * TAU;
        if (V !== "3") {
          const cx = Math.cos(th), sz = Math.sin(th);
          this.lpOn = false;
          this.lineTo(IVORY, cx * 0.12, 0, sz * 0.12, 0.5);
          this.lineTo(IVORY, cx * 1.16, 0, sz * 1.16, 0.5);
        }
        ORDER.forEach((name, i) => {
          if (!on(name)) return;
          const q = place(i, th, radius(i), 0.01), l = lv(name);
          this.glow(q[0], q[1], q[2], COLORS[name], 0.9, 0.1 + 0.2 * l, 0.15);
          this.glow(q[0], q[1], q[2], IVORY, 1, 0.035, 1);
        });
      }

      // ---- 画 ----
      if (this.bloom) this.beginScene(w, h);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      if (playing && !calm && !this.fresh) {
        // 不完全清屏：盖一层半透明的底色，上一帧的光会留下一点拖尾
        gl.useProgram(this.quad);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.qb);
        const qa = gl.getAttribLocation(this.quad, "aP");
        gl.enableVertexAttribArray(qa);
        gl.vertexAttribPointer(qa, 2, gl.FLOAT, false, 0, 0);
        gl.uniform4f(gl.getUniformLocation(this.quad, "uC"), BG[0], BG[1], BG[2], 0.5);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.disableVertexAttribArray(qa);
      } else {
        gl.clearColor(BG[0], BG[1], BG[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      this.fresh = false;
      gl.blendFunc(gl.ONE, gl.ONE);

      gl.useProgram(this.prog);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.prog, "uMVP"), false, mvp);
      const aPos = gl.getAttribLocation(this.prog, "aPos"), aCol = gl.getAttribLocation(this.prog, "aCol");
      gl.enableVertexAttribArray(aPos);
      gl.enableVertexAttribArray(aCol);
      for (const [buf, data, count, mode] of [[this.tb, this.tri, this.tn, gl.TRIANGLES], [this.lb, this.line, this.ln, gl.LINES]]) {
        if (!count) continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * 6), gl.DYNAMIC_DRAW);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 24, 0);
        gl.vertexAttribPointer(aCol, 3, gl.FLOAT, false, 24, 12);
        gl.drawArrays(mode, 0, count);
      }
      gl.disableVertexAttribArray(aPos);
      gl.disableVertexAttribArray(aCol);

      gl.useProgram(this.pprog);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.pb);
      gl.bufferData(gl.ARRAY_BUFFER, this.pts.subarray(0, this.pn * 8), gl.DYNAMIC_DRAW);
      const pPos = gl.getAttribLocation(this.pprog, "aPos"), pCol = gl.getAttribLocation(this.pprog, "aCol"), pSize = gl.getAttribLocation(this.pprog, "aSize");
      gl.enableVertexAttribArray(pPos); gl.vertexAttribPointer(pPos, 3, gl.FLOAT, false, 32, 0);
      gl.enableVertexAttribArray(pCol); gl.vertexAttribPointer(pCol, 4, gl.FLOAT, false, 32, 12);
      gl.enableVertexAttribArray(pSize); gl.vertexAttribPointer(pSize, 1, gl.FLOAT, false, 32, 28);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.pprog, "uMVP"), false, mvp);
      gl.uniform1f(gl.getUniformLocation(this.pprog, "uPx"), h / (2 * Math.tan(fov / 2)));
      gl.drawArrays(gl.POINTS, 0, this.pn);
      gl.disableVertexAttribArray(pPos); gl.disableVertexAttribArray(pCol); gl.disableVertexAttribArray(pSize);
      if (this.bloom) this.post(w, h, kick, this.flash);
    }
  };
})();
