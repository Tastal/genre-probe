// Synthwave backdrop for breakdown videos, rendered with WebGL2.
// Sky, sun, mountains or skyline, a wet road with a grid floor and palms, then a 2D sprite layer (car, glows)
// composited before a bloom pass. render() is a pure function of its arguments: no state carries between frames.
(function () {
"use strict";

const PRESETS = {
  // 落日: big striped sun over the mountains, warm sky, wet road mirrors the sun
  sunset: {
    skyTop: "#0B0328", skyMid: "#3A0E66", skyHor: "#8E1A6E", haze: "#FF5C98",
    sunTop: "#FFEA8C", sunBot: "#FF3F6A", grid: "#E536C8", edge: "#3DEBFF", dash: "#FFE6F2",
    mtn: "#10041F", mtnFar: "#3D0F55", rim: "#FF6FCF", ground: "#07010F", palm: "#0A0114", palmRim: "#FF64B8",
    sun: 1, city: 0, stars: 0.7, exposure: 1.3, bloom: 0.5, wet: 0.9,
  },
  // 午夜: no sun; a city glows where the road ends, rain-wet road, cooler light
  midnight: {
    skyTop: "#02030E", skyMid: "#0C0A2E", skyHor: "#5B2A86", haze: "#8A3CB0",
    sunTop: "#FFFFFF", sunBot: "#FFFFFF", grid: "#24B8E8", edge: "#FF3FA4", dash: "#DDEBFF",
    mtn: "#05040F", mtnFar: "#1A1238", rim: "#B35CFF", ground: "#02020A", palm: "#03020A", palmRim: "#7B6CFF",
    sun: 0, city: 1, stars: 1.0, exposure: 1.1, bloom: 0.6, wet: 1.0,
  },
  // 晨雾: pale low sun in haze, pastel, soft
  dawn: {
    skyTop: "#1B1440", skyMid: "#5E4290", skyHor: "#C77AA6", haze: "#FFC2B0",
    sunTop: "#FFF6D8", sunBot: "#FF8C7E", grid: "#FF8FC0", edge: "#9FF4FF", dash: "#FFFFFF",
    mtn: "#3A2560", mtnFar: "#8A64A8", rim: "#FFD0E0", ground: "#1A1030", palm: "#22143E", palmRim: "#FFC0D8",
    sun: 1, city: 0, stars: 0.15, exposure: 0.95, bloom: 0.42, wet: 0.7,
  },
};

const VS = `#version 300 es
in vec2 a; out vec2 v;
void main() { v = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }`;

const SCENE_FS = `#version 300 es
precision highp float;
#define DEBUG_NAN vec3(0.0, 40.0, 0.0)
in vec2 v; out vec4 o;
uniform vec2 uRes;
uniform float uT, uCamZ, uCamX, uKick, uEnergy, uDim, uHZ, uF, uSunY, uSunR, uSunOn, uCity, uStars, uWet, uGlowK;
uniform vec3 cSkyTop, cSkyMid, cSkyHor, cHaze, cSunTop, cSunBot, cGrid, cEdge, cDash, cMtn, cMtnFar, cRim, cGround, cPalm, cPalmRim;
uniform sampler2D uPalm, uSprite;
uniform vec4 uScrim; uniform float uScrimA, uScrimF, uDashCut, uBgK, uBgSat;

const float RW = 0.34;      // road half-width (camera height = 1)
const float PX = 2.1;       // palm crowns stand this far from the road centre
const float PW = 0.896;     // palm sprite half-width (sprite aspect 680:1024)
const float PH = 2.7;       // palm height

float h11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 h22(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
float n11(float x) { float i = floor(x), f = fract(x); return mix(h11(i), h11(i + 1.0), f * f * (3.0 - 2.0 * f)); }
float ridge(float x) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * (1.0 - abs(n11(x) * 2.0 - 1.0)); x = x * 2.03 + 1.7; a *= 0.5; } return s; }
vec3 lin(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
float ss(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }

vec3 skyCol(vec2 p) {
  float h = clamp((uHZ - p.y) / uHZ, 0.0, 1.0);
  vec3 c = mix(cSkyHor, cSkyMid, ss(0.0, 0.42, h));
  return mix(c, cSkyTop, ss(0.32, 1.0, h));
}

// sun disc with horizontal cuts that widen and drift down; returns colour and coverage
vec4 sunDisc(vec2 p, float soft) {
  vec2 c = vec2(uRes.x * 0.5, uSunY);
  float R = uSunR, d = length(p - c);
  float a = ss(R + 1.0 + soft, R - 1.0 - soft, d);
  float k = clamp((p.y - (c.y - R)) / (2.0 * R), 0.0, 1.0);
  vec3 col = mix(cSunTop, cSunBot, ss(0.12, 0.92, k));
  float yy = (p.y - c.y) / R;
  if (yy > -0.4) {
    float u = (yy + 0.4) * 7.0 - uT * 0.22;
    float gw = mix(0.03, 0.6, ss(-0.4, 0.75, yy));
    float f = fract(u), aa = max(fwidth(u), 0.02) + soft / R * 8.0;
    float cut = ss(gw + aa, gw - aa, f) * ss(0.0, aa, f);
    a *= 1.0 - cut * ss(-0.4, -0.3, yy);
  }
  return vec4(col, a);
}

float mtnTop(float x, float seed, float amp) {
  float u = x / uRes.x;
  float side = ss(0.05, 0.40, abs(u - 0.5));
  return amp * (0.16 + 0.84 * side) * (0.3 + 0.7 * ridge(u * 4.3 + seed));
}

// city skyline: buildings rising toward the vanishing point, lit windows
vec3 city(vec2 p, vec3 c, out float covered) {
  covered = 0.0;
  float u = p.x / uRes.x, centre = 1.0 - ss(0.0, 0.42, abs(u - 0.5));
  for (int layer = 0; layer < 2; layer++) {
    float fl = float(layer);
    float bw = mix(34.0, 22.0, fl), off = fl * 13.0;
    float i = floor((p.x + off) / bw);
    float hb = (14.0 + 150.0 * pow(h11(i * 1.73 + fl * 9.1), 1.8)) * (0.22 + 0.78 * centre) * mix(1.0, 0.7, fl);
    float top = uHZ - hb;
    if (p.y > top) {
      vec3 b = mix(lin(cMtnFar) * 0.55, lin(cMtn), fl);
      vec2 w = vec2(mod(p.x + off, bw), p.y - top);
      vec2 cell = floor(w / vec2(6.0, 9.0));
      vec2 in_ = mod(w, vec2(6.0, 9.0));
      float lit = step(0.74, h21(cell + i * 17.0 + fl * 101.0)) * step(1.0, in_.x) * step(in_.x, 3.5) * step(2.0, in_.y) * step(in_.y, 6.0);
      lit *= step(4.0, w.x) * step(w.x, bw - 4.0) * step(8.0, w.y);
      vec3 wc = mix(vec3(1.0, 0.72, 0.42), vec3(0.45, 0.85, 1.0), step(0.6, h21(cell + 3.0 + i)));
      c = b + lin(wc) * lit * (0.9 + 0.5 * h21(cell + i));
      c += lin(cRim) * exp(-max(p.y - top, 0.0) / 2.0) * 0.5;
      covered = 1.0;
    }
  }
  return c;
}

// everything above the horizon (also used for the road's reflection)
vec3 backdrop(vec2 p, float soft) {
  vec3 c = lin(skyCol(p));
  float h = clamp((uHZ - p.y) / uHZ, 0.0, 1.0);
  vec2 cell = floor(p / 26.0), r = h22(cell);
  float b = h21(cell + 7.0), sd = length(p - (cell + 0.15 + 0.7 * r) * 26.0);
  c += step(0.88, b) * ss(1.7, 0.2, sd) * (0.55 + 0.45 * sin(uT * 1.7 + b * 50.0)) * h * h * uStars * 1.6;
  if (uSunOn > 0.5) {
    vec4 s = sunDisc(p, soft);
    float d = length(p - vec2(uRes.x * 0.5, uSunY)) - uSunR;
    c += lin(cSunBot) * (exp(-max(d, 0.0) / 40.0) * 0.22 + exp(-max(d, 0.0) / 180.0) * 0.08) * (1.0 - s.a);
    c = mix(c, lin(s.rgb) * 1.05, s.a);
  }
  if (uCity > 0.5) {
    c += lin(cHaze) * exp(-abs(p.x - uRes.x * 0.5) / 260.0) * exp(-(uHZ - p.y) / 160.0) * 0.55;
    float cov; c = city(p, c, cov);
  } else {
    float yF = uHZ - mtnTop(p.x, 3.1, 135.0);
    float aF = ss(yF - 0.8, yF + 0.8, p.y);
    vec3 far = mix(lin(cMtnFar), lin(cHaze), 0.25 + 0.5 * ss(uHZ - 140.0, uHZ, p.y));
    far += lin(cRim) * exp(-max(p.y - yF, 0.0) / 3.0) * 0.35;
    c = mix(c, far, aF);
    float yN = uHZ - mtnTop(p.x + 377.0, 11.7, 82.0);
    float aN = ss(yN - 0.8, yN + 0.8, p.y);
    float bN = max(p.y - yN, 0.0);
    vec3 near = lin(cMtn) + lin(cRim) * (exp(-bN / 2.2) * 1.1 + exp(-bN / 14.0) * 0.12);
    c = mix(c, near, aN);
  }
  float above = uHZ - p.y;
  above = max(above, 0.0);
  c += lin(cHaze) * (exp(-above / 16.0) * 0.6 + exp(-above / 90.0) * 0.07) * (0.8 + 0.4 * uEnergy);
  return c;
}

float lineMask(float w, float fw, float period, float px) {
  float d = abs(fract(w / period + 0.5) - 0.5) * period / max(fw, 1e-6);
  float core = 1.0 - ss(px * 0.5 - 0.6, px * 0.5 + 0.6, d);
  float glow = exp(-d / 5.0) * 0.28;
  return (core + glow) * (1.0 - ss(0.08, 0.35, fw / period));
}

void main() {
  vec2 p = vec2(v.x * uRes.x, (1.0 - v.y) * uRes.y);
  vec3 c;
  // scrim mask (1 inside the feathered rounded rect behind lanes/captions/outro text)
  vec2 sc = (uScrim.xy + uScrim.zw) * 0.5, hs = (uScrim.zw - uScrim.xy) * 0.5;
  vec2 q = abs(p - sc) - hs + 40.0;
  float sdf = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 40.0;
  float sMask = 1.0 - ss(-uScrimF, uScrimF * 0.25, sdf);
  float cx = uRes.x * 0.5;
  if (p.y < uHZ) {
    c = backdrop(p, 0.0);
  } else {
    float dy = max(p.y - uHZ, 0.35);
    float depth = uF / dy;
    float X = (p.x - cx) / dy + uCamX;
    float Z = uCamZ + depth;
    float fx = fwidth(X), fz = fwidth(Z);
    c = lin(cGround) * (1.0 + 2.0 * exp(-depth * 0.08));
    float gi = mix(0.5, 1.0, uEnergy) * (1.0 + 0.25 * uKick);
    float side = ss(RW + 0.08, RW + 0.16, abs(X));
    c += lin(cGrid) * 0.85 * gi * (lineMask(Z, fz, 1.0, 1.6) + side * lineMask(X, fx, 0.5, 1.4) * 0.8);
    if (abs(X) < RW + 0.02) {
      float road = ss(RW + 0.02, RW - 0.005, abs(X));
      vec3 asphalt = vec3(0.004, 0.003, 0.008) * (0.8 + 0.4 * h21(floor(vec2(X * 260.0, Z * 70.0))));
      vec3 refl = vec3(0.0);
      for (int i = -1; i <= 1; i++) {
        float jx = (n11(Z * 2.1 + float(i) * 3.7) - 0.5) * 16.0 * ss(0.5, 6.0, depth);
        vec2 rp = vec2(p.x + jx, 2.0 * uHZ - p.y + float(i) * 5.0);
        refl += backdrop(rp, 6.0);
      }
      refl /= 3.0;
      float fres = mix(0.06, 0.5, ss(0.8, 16.0, depth)) * uWet;
      c = mix(c, asphalt + refl * fres, road);
      float eD = abs(abs(X) - RW) / fx;
      float ew = max(2.0, 0.008 / fx);
      c += lin(cEdge) * 1.4 * ((1.0 - ss(ew * 0.5 - 0.6, ew * 0.5 + 0.6, eD)) + exp(-eD / 4.0) * 0.25);
      float dash = step(fract(Z), 0.42);
      float dD = abs(X) / fx, dw = max(1.6, 0.016 / fx);
      c += lin(cDash) * 0.7 * dash * (1.0 - ss(dw * 0.5 - 0.6, dw * 0.5 + 0.6, dD)) * (1.0 - ss(0.1, 0.4, fz)) * (1.0 - uDashCut * sMask);
    }
    c = mix(c, lin(cHaze) * 0.42, 1.0 - exp(-depth * 0.035));
    c += lin(cHaze) * (exp(-dy / 14.0) * 0.8 + exp(-dy / 70.0) * 0.12) * (0.8 + 0.4 * uEnergy);
  }
  // palms, far to near; one pair per bar
  float base = floor(uCamZ / 4.0) * 4.0;
  for (int k = 11; k >= 0; k--) {
    float zk = base + 4.0 * float(k) + 2.6;
    float d = zk - uCamZ;
    if (d < 1.2) continue;
    float s = d / uF;
    float Yw = 1.0 + (uHZ - p.y) * s;
    float vv = 1.0 - Yw / PH;
    if (vv < 0.0 || vv > 1.0) continue;
    for (int sd = 0; sd < 2; sd++) {
      float sg = sd == 0 ? -1.0 : 1.0;
      float Xw = (p.x - cx) * s + uCamX;
      float lx = -sg * (Xw - sg * PX);
      float uu = 0.5 + lx / (2.0 * PW);
      if (uu < 0.0 || uu > 1.0) continue;
      vec4 tx = textureGrad(uPalm, vec2(uu, vv), vec2(s / (2.0 * PW), 0.0), vec2(0.0, s / PH));
      if (tx.a < 0.003) continue;
      vec3 rim = tx.r / max(tx.a, 1e-3) * lin(cPalmRim) * 1.6;
      vec3 pc = lin(cPalm) + rim;
      pc = mix(pc, lin(cHaze) * 0.42, 1.0 - exp(-d * 0.035));
      c = mix(c, pc, tx.a * ss(48.0, 36.0, d));
    }
  }
  // scrim behind the lanes and captions
  c = mix(c, c / (1.0 + c), sMask);          // squash the sun's highlights first, or they shine through the scrim
  c *= 1.0 - uScrimA * sMask;
  c *= 1.0 - 0.38 * ss(470.0, 230.0, p.y) * ss(0.0, 120.0, p.y);
  c *= uDim;
  // background tone: darker and less saturated so the lanes and captions carry the frame (sprites untouched)
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, uBgSat) * uBgK;
  // 2D sprite layer (car, glows): premultiplied canvas, brightest pixels pushed above 1 so they bloom
  vec4 sp = texture(uSprite, vec2(v.x, v.y));
  if (sp.a > 0.0) {
    vec3 sc_ = sp.rgb / sp.a;
    float m = max(sc_.r, max(sc_.g, sc_.b));
    vec3 sl = lin(sc_) * (1.0 + uGlowK * ss(0.82, 1.0, m));
    c = c * (1.0 - sp.a) + sl * sp.a;
  }
  c = max(c, 0.0);
  if (any(isnan(c)) || any(isinf(c))) c = DEBUG_NAN;
  o = vec4(c, 1.0);
}`;

const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform sampler2D t; uniform float th;
void main() { vec3 c = min(texture(t, v).rgb, vec3(32.0)); float l = max(c.r, max(c.g, c.b)); o = vec4(c * smoothstep(th, th + 0.8, l), 1.0); }`;

const DOWN_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform sampler2D t; uniform vec2 px;
void main() {
  vec2 h = px * 0.5;
  vec3 s = texture(t, v).rgb * 4.0 + texture(t, v - h).rgb + texture(t, v + h).rgb
         + texture(t, v + vec2(h.x, -h.y)).rgb + texture(t, v - vec2(h.x, -h.y)).rgb;
  o = vec4(s / 8.0, 1.0);
}`;

const UP_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform sampler2D t; uniform vec2 px;
void main() {
  vec2 h = px * 0.5;
  vec3 s = texture(t, v + vec2(-h.x * 2.0, 0.0)).rgb + texture(t, v + vec2(-h.x, h.y)).rgb * 2.0
         + texture(t, v + vec2(0.0, h.y * 2.0)).rgb + texture(t, v + vec2(h.x, h.y)).rgb * 2.0
         + texture(t, v + vec2(h.x * 2.0, 0.0)).rgb + texture(t, v + vec2(h.x, -h.y)).rgb * 2.0
         + texture(t, v + vec2(0.0, -h.y * 2.0)).rgb + texture(t, v + vec2(-h.x, -h.y)).rgb * 2.0;
  o = vec4(s / 12.0, 1.0);
}`;

const FINAL_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform sampler2D scene, bloom; uniform float bk, ex, seed;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  vec3 c = texture(scene, v).rgb + texture(bloom, v).rgb * bk;
  c = aces(c * ex);
  vec2 q = (v - 0.5) * vec2(1.0, 1.25);
  c *= mix(0.62, 1.0, 1.0 - smoothstep(0.25, 0.78, length(q)));
  c = pow(c, vec3(1.0 / 2.2));
  c += (h21(gl_FragCoord.xy + seed) - 0.5) / 255.0;
  o = vec4(c, 1.0);
}`;

function hexLin(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(x => Math.pow(x / 255, 1.0));   // shader applies lin()
}

// palm silhouette: alpha = shape, red = rim light on the side facing the road
function palmCanvas() {
  const w = 680, h = 1024;
  const shape = (g, dx, dy) => {
    g.save(); g.translate(dx, dy);
    // trunk: a tapered curve leaning toward the road
    const bx = 210, by = h, tx = 340, ty = 150;
    g.beginPath();
    g.moveTo(bx - 16, by);
    g.bezierCurveTo(bx - 10, by - 380, tx - 60, ty + 330, tx - 7, ty);
    g.lineTo(tx + 7, ty + 4);
    g.bezierCurveTo(tx - 44, ty + 340, bx + 12, by - 370, bx + 16, by);
    g.closePath(); g.fill();
    // fronds: drooping tapered leaves with serrated edges
    const fr = [[-2.9, 300, 0.55], [-2.45, 330, 0.75], [-1.95, 260, 0.9], [-1.35, 230, 0.7], [-0.85, 300, 0.85],
                [-0.35, 340, 0.8], [0.1, 300, 0.95], [-3.25, 240, 0.9], [-1.6, 190, 0.5]];
    for (const [ang, len, droop] of fr) {
      const N = 26, pts = [];
      for (let i = 0; i <= N; i++) {
        const s = i / N;
        const x = tx + Math.cos(ang) * len * s, y = ty + Math.sin(ang) * len * s + droop * len * 0.55 * s * s;
        pts.push([x, y]);
      }
      // leaf outline: width tapers, leaflets as a zigzag along both edges
      const up = [], dn = [];
      for (let i = 0; i < pts.length; i++) {
        const [x, y] = pts[i], [x2, y2] = pts[Math.min(i + 1, pts.length - 1)], [x1, y1] = pts[Math.max(i - 1, 0)];
        let nx = -(y2 - y1), ny = x2 - x1; const L = Math.hypot(nx, ny) || 1; nx /= L; ny /= L;
        const s = i / N, wdt = (1 - s) * 18 + 3, zig = i % 2 ? 1.9 : 1.0;
        up.push([x + nx * wdt * zig, y + ny * wdt * zig + (i % 2 ? 6 : 0)]);
        dn.push([x - nx * wdt * zig, y - ny * wdt * zig + (i % 2 ? 6 : 0)]);
      }
      g.beginPath(); g.moveTo(tx, ty);
      for (const [x, y] of up) g.lineTo(x, y);
      for (let i = dn.length - 1; i >= 0; i--) g.lineTo(dn[i][0], dn[i][1]);
      g.closePath(); g.fill();
    }
    g.beginPath(); g.arc(tx, ty + 6, 16, 0, Math.PI * 2); g.fill();
    g.restore();
  };
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const g = cv.getContext("2d");
  g.fillStyle = "#000"; shape(g, 0, 0);
  const rim = document.createElement("canvas"); rim.width = w; rim.height = h;
  const r = rim.getContext("2d");
  r.fillStyle = "#f00"; shape(r, 0, 0);
  r.globalCompositeOperation = "destination-out"; r.fillStyle = "#000"; shape(r, -5, 3);
  g.drawImage(rim, 0, 0);
  return cv;
}

function create(W, H, presetName) {
  const P = PRESETS[presetName] || PRESETS.sunset;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const gl = cv.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false, premultipliedAlpha: false });
  if (!gl) throw new Error("webgl2 unavailable");
  if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("EXT_color_buffer_float unavailable");

  const sh = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = fs => {
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, "a"); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  };
  const scene = prog(SCENE_FS), bright = prog(BRIGHT_FS), down = prog(DOWN_FS), up = prog(UP_FS), fin = prog(FINAL_FS);

  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const tex = (w, h, fmt, filt) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    if (fmt) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt || gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const target = (w, h) => {
    const t = tex(w, h, true), f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f, w, h };
  };
  const sceneRT = target(W, H);
  const mips = []; for (let i = 1, w = W >> 1, h = H >> 1; i <= 6; i++, w >>= 1, h >>= 1) mips.push(target(Math.max(w, 1), Math.max(h, 1)));

  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const palmT = tex(0, 0, false, gl.LINEAR_MIPMAP_LINEAR);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);     // palm uv already has v=0 at the crown
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, palmCanvas());
  gl.generateMipmap(gl.TEXTURE_2D);
  const sprT = tex(0, 0, false);

  const pass = (pr, rt, binds, set) => {
    gl.useProgram(pr.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt ? rt.f : null);
    gl.viewport(0, 0, rt ? rt.w : W, rt ? rt.h : H);
    binds.forEach(([name, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(pr.u[name], i); });
    if (set) set(pr.u);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const COLORS = ["skyTop", "skyMid", "skyHor", "haze", "sunTop", "sunBot", "grid", "edge", "dash", "mtn", "mtnFar", "rim", "ground", "palm", "palmRim"];

  // o: { t, camZ, camX, kick, energy, dim, hz, f, sunY, sunR, scrim:[x0,y0,x1,y1], scrimA, scrimF, sprite (canvas) }
  function render(o) {
    gl.bindTexture(gl.TEXTURE_2D, sprT);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, o.sprite);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.disable(gl.BLEND);
    pass(scene, sceneRT, [["uPalm", palmT], ["uSprite", sprT]], u => {
      gl.uniform2f(u.uRes, W, H);
      gl.uniform1f(u.uT, o.t); gl.uniform1f(u.uCamZ, o.camZ); gl.uniform1f(u.uCamX, o.camX);
      gl.uniform1f(u.uKick, o.kick); gl.uniform1f(u.uEnergy, o.energy); gl.uniform1f(u.uDim, o.dim);
      gl.uniform1f(u.uHZ, o.hz); gl.uniform1f(u.uF, o.f); gl.uniform1f(u.uSunY, o.sunY); gl.uniform1f(u.uSunR, o.sunR);
      gl.uniform1f(u.uSunOn, P.sun); gl.uniform1f(u.uCity, P.city); gl.uniform1f(u.uStars, P.stars); gl.uniform1f(u.uWet, P.wet);
      gl.uniform1f(u.uGlowK, 2.2);
      gl.uniform4f(u.uScrim, ...o.scrim); gl.uniform1f(u.uScrimA, o.scrimA); gl.uniform1f(u.uScrimF, o.scrimF);
      gl.uniform1f(u.uDashCut, o.dashCut || 0);   // 1 = centre dashes hidden inside the scrim (outro text)
      gl.uniform1f(u.uBgK, o.bgK == null ? 1 : o.bgK); gl.uniform1f(u.uBgSat, o.bgSat == null ? 1 : o.bgSat);
      for (const k of COLORS) { const loc = u["c" + k[0].toUpperCase() + k.slice(1)]; if (loc) gl.uniform3f(loc, ...hexLin(P[k])); }
    });
    pass(bright, mips[0], [["t", sceneRT.t]], u => gl.uniform1f(u.th, 1.0));
    for (let i = 1; i < mips.length; i++)
      pass(down, mips[i], [["t", mips[i - 1].t]], u => gl.uniform2f(u.px, 1 / mips[i - 1].w, 1 / mips[i - 1].h));
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = mips.length - 2; i >= 0; i--)
      pass(up, mips[i], [["t", mips[i + 1].t]], u => gl.uniform2f(u.px, 1 / mips[i + 1].w, 1 / mips[i + 1].h));
    gl.disable(gl.BLEND);
    pass(fin, null, [["scene", sceneRT.t], ["bloom", mips[0].t]], u => {
      gl.uniform1f(u.bk, P.bloom * (o.bloomK == null ? 1 : o.bloomK)); gl.uniform1f(u.ex, P.exposure); gl.uniform1f(u.seed, (o.t * 997) % 113);
    });
    return cv;
  }
  return { canvas: cv, render, preset: P };
}

window.SynthGL = { create, PRESETS };
})();
