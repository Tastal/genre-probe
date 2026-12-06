// Cinematic synthwave backdrop for breakdown videos (WebGL2). Second renderer, next to buildup_gl.js (the flat
// vector look of 粗剪 v4). Same contract: SynthGL.create(W, H, preset).render(o) is a pure function of o.
//
// Passes: sky (once per frame, with mips, so the ground can mirror it) -> scene (N sub-frames spread over the
// shutter, added up: motion blur and anti-aliasing) -> composite (soft scrim behind the lanes, UI glow sprites)
// -> bloom -> grade. The car is a ray-marched solid lit by the sky; the road is wet asphalt that mirrors the sky,
// the sun and the car. One pattern unit = the camera height; the lens is long (KL), so depth is stretched.
(function () {
"use strict";

const PRESETS = {
  sunset: {
    skyTop: "#060316", skyMid: "#2A0C52", skyHor: "#74195E", haze: "#FF5C98",
    sunTop: "#FFB648", sunMid: "#FF6A3C", sunBot: "#FF2A78", grid: "#D83CC4", edge: "#4FE3F5",
    mtn: "#0E041C", mtnFar: "#3B1054", rim: "#FF6FCF", ground: "#06010D", palm: "#07010F", palmRim: "#FF7FB0",
    cloudLit: "#FF7A8E", cloudDark: "#2A0E44", paint: "#C9C2D6",
    stars: 0.6, exposure: 1.12, bloom: 0.38,
  },
};

const VS = `#version 300 es
in vec2 a; out vec2 v;
void main() { v = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }`;

const COMMON = `
float h11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 h22(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
float n11(float x) { float i = floor(x), f = fract(x); return mix(h11(i), h11(i + 1.0), f * f * (3.0 - 2.0 * f)); }
float n21(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * n21(p); p = p * 2.03 + vec2(17.1, 9.3); a *= 0.5; } return s; }
float ridge(float x) { float s = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { s += a * (1.0 - abs(n11(x) * 2.0 - 1.0)); x = x * 2.03 + 1.7; a *= 0.5; } return s; }
vec3 lin(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
float ss(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
uniform vec3 cSkyTop, cSkyMid, cSkyHor;
vec3 skyGrad(float h) {                      // h: 0 at the horizon, 1 at the top of the frame and beyond
  vec3 c = mix(cSkyHor, cSkyMid, ss(0.0, 0.42, h));
  return mix(c, cSkyTop, ss(0.32, 1.0, h));
}
`;

// ---------- sky: gradient, stars, sun, thin clouds, three mountain ranges, haze ----------
const SKY_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform vec2 uRes;
uniform float uT, uHZ, uSunY, uSunR, uEnergy, uStars, uSkyH, uSkyB, uDrift;
uniform vec3 cHaze, cSunTop, cSunMid, cSunBot, cMtn, cMtnFar, cRim, cCloudLit, cCloudDark;
${COMMON}
vec4 sunDisc(vec2 p) {
  vec2 c = vec2(uRes.x * 0.5, uSunY);
  float R = uSunR, d = length(p - c);
  float a = ss(R + 1.5, R - 1.5, d);
  float k = clamp((p.y - (c.y - R)) / (2.0 * R), 0.0, 1.0);
  vec3 col = mix(lin(cSunTop) * 1.25, lin(cSunMid) * 1.12, ss(0.0, 0.55, k));
  col = mix(col, lin(cSunBot) * 1.0, ss(0.45, 1.0, k));
  col *= 0.9 + 0.2 * (1.0 - d / R);
  float yy = (p.y - c.y) / R;
  if (yy > -0.25) {                          // horizontal cuts that widen toward the bottom and drift down
    float u = (yy + 0.25) * 6.5 - uT * 0.18;
    float gw = mix(0.05, 0.62, ss(-0.25, 0.85, yy));
    float f = fract(u), aa = 0.035;
    float cut = ss(gw + aa, gw - aa, f) * ss(0.0, aa, f);
    a *= 1.0 - cut * ss(-0.25, -0.12, yy);
  }
  return vec4(col, a);
}
float mtnTop(float x, float seed, float amp, float freq) {
  float u = x / uRes.x;
  float side = ss(0.04, 0.42, abs(u - 0.5));
  return amp * (0.12 + 0.88 * side) * (0.25 + 0.75 * ridge(u * freq + seed));
}
void main() {
  vec2 p = vec2(v.x * uRes.x, uHZ + uSkyB - v.y * uSkyH);
  p.y = min(p.y, uHZ - 0.01);
  float e = uHZ - p.y;                        // px above the horizon
  float h = e / uHZ;
  vec3 c = lin(skyGrad(clamp(h, 0.0, 1.0)));
  // stars: few, small, only high up
  vec2 cell = floor(p / 24.0), r = h22(cell);
  float b = h21(cell + 7.0), sd = length(p - (cell + 0.15 + 0.7 * r) * 24.0);
  c += step(0.90, b) * ss(1.5, 0.2, sd) * (0.6 + 0.4 * sin(uT * 1.3 + b * 50.0)) * ss(0.45, 1.0, h) * uStars * 1.4;
  vec2 sc = vec2(uRes.x * 0.5, uSunY);
  float d = max(length(p - sc) - uSunR, 0.0);
  // glow around the sun: three falloffs, the widest one warms the whole lower sky
  c += lin(cSunBot) * (exp(-d / 40.0) * 0.16 + exp(-d / 200.0) * 0.13) + lin(cSunMid) * exp(-d / 480.0) * 0.07;
  vec4 s = sunDisc(p);
  c = mix(c, s.rgb, s.a);
  // thin cloud streaks lit from behind: bright where they are thin, dark in the core; a few cross the sun
  float persp = 240.0 / (e + 80.0);
  vec2 cu = vec2((p.x - uRes.x * 0.5) * persp * 0.0032, persp * 2.4 + uDrift);
  float dn = fbm(cu * vec2(1.0, 3.4) + vec2(4.2, 0.0));
  float cov = ss(0.56, 0.82, dn) * ss(8.0, 70.0, e) * (1.0 - ss(300.0, 560.0, e));
  float near = exp(-length(p - sc) / 420.0);
  vec3 cc = mix(lin(cCloudLit) * (0.35 + 1.2 * near), lin(cCloudDark) * (0.6 + 0.5 * near), ss(0.64, 0.88, dn));
  c = mix(c, cc, cov * 0.55);
  // mountains, far to near, each sunk a little deeper into the haze
  float yF = uHZ - mtnTop(p.x, 3.1, 150.0, 3.6);
  vec3 far = mix(lin(cMtnFar), lin(cHaze), 0.34 + 0.4 * ss(uHZ - 150.0, uHZ, p.y));
  far += lin(cRim) * exp(-max(p.y - yF, 0.0) / 3.0) * 0.22;
  c = mix(c, far, ss(yF - 0.8, yF + 0.8, p.y));
  float yM = uHZ - mtnTop(p.x + 611.0, 7.9, 112.0, 4.6);
  vec3 mid = mix(lin(cMtnFar) * 0.45, lin(cHaze), 0.10 + 0.32 * ss(uHZ - 110.0, uHZ, p.y));
  mid += lin(cRim) * exp(-max(p.y - yM, 0.0) / 2.6) * 0.42;
  c = mix(c, mid, ss(yM - 0.8, yM + 0.8, p.y));
  float yN = uHZ - mtnTop(p.x + 377.0, 11.7, 74.0, 5.4);
  float bN = max(p.y - yN, 0.0);
  vec3 nearM = lin(cMtn) + lin(cRim) * (exp(-bN / 2.2) * 0.9 + exp(-bN / 16.0) * 0.10) + lin(cHaze) * 0.10 * ss(uHZ - 60.0, uHZ, p.y);
  c = mix(c, nearM, ss(yN - 0.8, yN + 0.8, p.y));
  c += lin(cHaze) * (exp(-e / 14.0) * 0.32 + exp(-e / 85.0) * 0.045) * (0.8 + 0.4 * uEnergy);
  o = vec4(max(c, 0.0), 1.0);
}`;

// ---------- scene: sky copy, wet road, grid floor, palms, the car ----------
const SCENE_FS = `#version 300 es
precision highp float;
#define DEBUG_NAN vec3(0.0, 40.0, 0.0)
in vec2 v; out vec4 o;
uniform vec2 uRes, uJit;
uniform float uT, uCamZ, uCamX, uKick, uEnergy, uHZ, uF, uSunY, uSunR, uSeed, uWgt, uSkyH, uSkyB, uDashCut, uScrimF, uBand;
uniform vec4 uScrim;
uniform vec3 uCar;                          // lateral offset (m), distance to the rear bumper (m), taillight gain
uniform vec3 cHaze, cSunMid, cSunBot, cGrid, cEdge, cGround, cPalm, cPalmRim, cPaint;
uniform sampler2D uSky, uPalm;
${COMMON}
const float KL = 2.5;       // lens factor: metres of depth per pattern unit = KL * HM
const float HM = 4.14;      // camera height in metres (= one pattern unit sideways)
const float RW = 1.087;     // road half-width: three 3 m lanes
const float LANE = 0.3623;  // lane lines at +-1.5 m
const float PX = 2.1;       // palm crowns stand this far from the road centre
const float PW = 0.9;       // palm sprite half-width (sprite aspect 2:3)
const float PH = 2.7;       // palm height

vec3 skyTex(vec2 q, float lod) {            // q in screen pixels; rows above the frame are in the texture too
  vec2 uv = vec2(q.x / uRes.x, clamp((uHZ + uSkyB - q.y) / uSkyH, 0.002, 0.998));
  return textureLod(uSky, uv, lod).rgb;
}
float lineMask(float w, float fw, float period, float px) {
  float d = abs(fract(w / period + 0.5) - 0.5) * period / max(fw, 1e-6);
  float core = 1.0 - ss(px * 0.5 - 0.6, px * 0.5 + 0.6, d);
  float glow = exp(-d / 5.0) * 0.22;
  return (core + glow) * (1.0 - ss(0.08, 0.35, fw / period));
}
float sdRBox(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r; }
float sdBox2(vec2 p, vec2 b) { vec2 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }
float smin(float a, float b, float k) { float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0); return mix(b, a, h) - k * h * (1.0 - h); }

// ---- the car: metres, origin on the road under its centre, +z is the direction of travel ----
float smax(float a, float b, float k) { return -smin(-a, -b, k); }
// cabin planes (shared by the shape and by the glass areas)
float cabRear(vec3 p) { return (p.z + 1.05) * -0.523 + (p.y - 0.70) * 0.852; }
float cabFront(vec3 p) { return (p.z - 1.15) * 0.451 + (p.y - 0.70) * 0.892; }
float cabSide(vec3 p) { return (abs(p.x) - 0.76) * 0.907 + (p.y - 0.70) * 0.422; }
float carBot(float z) { return 0.17 + 0.10 * ss(-1.7, -2.2, z); }
float carDist(vec3 p, out float id) {
  float ax = abs(p.x);
  float nose = ss(0.6, 2.2, p.z);
  float top = 0.75 - 0.24 * nose * sqrt(nose) + 0.035 * ss(-1.95, -2.2, p.z);     // the bonnet falls away, the tail has a lip
  float bot = carBot(p.z);
  float wid = 0.94 + 0.04 * exp(-pow((p.z + 1.36) / 0.55, 2.0)) - 0.10 * nose * nose - 0.035 * ss(-1.9, -2.2, p.z)
            - 0.07 * ss(0.42, 0.75, p.y);
  float d = sdRBox(vec3(p.x, p.y - (top + bot) * 0.5, p.z), vec3(wid, (top - bot) * 0.5, 2.2), 0.075);
  float dc = smax(smax(cabRear(p), cabFront(p), 0.07), smax(p.y - 1.13 + 0.10 * ax * ax, cabSide(p), 0.08), 0.06);
  dc = max(dc, 0.60 - p.y);
  d = smin(d, dc, 0.04);
  float well = length(vec2(abs(p.z) - 1.36, p.y - 0.34)) - 0.42;
  d = max(d, -max(well, 0.62 - ax));
  d = max(d, -sdRBox(p - vec3(0.0, 0.59, -2.225), vec3(0.86, 0.085, 0.035), 0.012));  // recessed rear panel
  d = min(d, sdRBox(vec3(ax - 0.875, p.y - 0.795, p.z - 0.80), vec3(0.085, 0.042, 0.055), 0.03));   // mirrors
  id = 1.0;
  vec3 q = vec3(ax - 0.80, p.y - 0.33, abs(p.z) - 1.36);
  vec2 w = vec2(length(q.yz) - 0.30, abs(q.x) - 0.11);
  float dw = min(max(w.x, w.y), 0.0) + length(max(w, 0.0)) - 0.03;
  if (dw < d) { d = dw; id = 2.0; }
  return d;
}
float marchCar(vec3 ro, vec3 rd, float tmax, out float id) {
  id = 0.0;
  vec3 inv = 1.0 / (rd + vec3(1e-6));
  vec3 t0 = (vec3(-1.08, 0.0, -2.30) - ro) * inv, t1 = (vec3(1.08, 1.18, 2.30) - ro) * inv;
  vec3 tn = min(t0, t1), tf = max(t0, t1);
  float ta = max(max(tn.x, tn.y), max(tn.z, 0.0)), tb = min(min(tf.x, tf.y), min(tf.z, tmax));
  if (ta >= tb) return -1.0;
  float t = ta;
  for (int i = 0; i < 110; i++) {
    float d = carDist(ro + rd * t, id);
    if (d < 0.0012) return t;
    t += d * 0.7;
    if (t > tb) break;
  }
  return -1.0;
}
vec3 carNormal(vec3 p) {
  float id; vec2 e = vec2(0.0025, -0.0025);
  return normalize(e.xyy * carDist(p + e.xyy, id) + e.yyx * carDist(p + e.yyx, id) + e.yxy * carDist(p + e.yxy, id) + e.xxx * carDist(p + e.xxx, id));
}
// what a surface on the car sees in direction d: the sky ahead from the sky texture, an even twilight elsewhere
vec3 envDir(vec3 d, float lod) {
  float FP = KL * uF;
  if (d.y < 0.0) {
    float g = exp(d.y * 7.0);
    return mix(vec3(0.010, 0.007, 0.016), lin(cHaze) * 0.30, g * g);
  }
  float el = d.y / max(length(d.xz), 1e-3);
  vec3 an = lin(skyGrad(clamp(el * FP / uHZ, 0.0, 1.0)));
  an += vec3(0.030, 0.022, 0.085) * ss(0.2, 1.4, el);                  // the zenith is deep blue, not black
  an += lin(cHaze) * exp(-el * FP / 110.0) * 0.30 * (0.35 + 0.65 * max(d.z, 0.0));
  if (d.z > 0.05) {
    vec2 q = vec2(uRes.x * 0.5 + FP * d.x / d.z, uHZ - FP * d.y / d.z);
    float w = (1.0 - ss(uRes.x * 0.42, uRes.x * 1.1, abs(q.x - uRes.x * 0.5))) * ss(0.05, 0.3, d.z)
            * (1.0 - ss(uSkyH * 0.70, uSkyH * 0.92, uHZ - q.y));
    an = mix(an, skyTex(q, lod), w);
  }
  return an;
}
vec3 shadeCar(vec3 p, vec3 rd, float id) {
  vec3 n = carNormal(p);
  float ndv = max(dot(n, -rd), 0.0), fr = pow(1.0 - ndv, 5.0);
  vec3 R = reflect(rd, n);
  vec3 sunD = normalize(vec3(0.0, 0.09, 1.0)), sunC = lin(cSunMid) * 2.2;
  float up = n.y * 0.5 + 0.5, ax = abs(p.x);
  // ambient: twilight from above, warm light from the horizon ahead, a dim bounce from the road
  vec3 amb = mix(vec3(0.010, 0.007, 0.018), lin(cSkyMid) * 1.3 + vec3(0.02, 0.02, 0.07), up)
           + lin(cHaze) * 0.40 * max(n.z * 0.8 + 0.2, 0.0) * (0.4 + 0.6 * up);
  float ao = clamp(0.25 + 1.3 * (p.y - carBot(p.z) + 0.12), 0.0, 1.0)
           * (0.35 + 0.65 * ss(0.42, 0.60, length(vec2(abs(p.z) - 1.36, p.y - 0.34))));
  vec3 tlC = vec3(1.0, 0.045, 0.085) * uCar.z;
  if (id > 1.5) {                                                      // tyres: rubber with a faint sheen, tread grooves
    float groove = 0.7 + 0.3 * ss(0.2, 0.4, abs(fract(ax * 22.0) - 0.5) * 2.0);
    vec3 c = vec3(0.020, 0.019, 0.024) * (amb * 4.0 + vec3(0.02)) * groove * clamp(0.3 + 2.0 * p.y, 0.0, 1.0);
    return c + envDir(R, 5.0) * (0.015 + 0.2 * fr) * 0.6;
  }
  vec3 env = envDir(R, 1.0);
  // rear panel: black gloss with a full-width light bar
  if (p.z < -2.175 && abs(p.y - 0.59) < 0.086 && ax < 0.861) {
    float wv = (p.y - 0.60) / 0.034, u = ax / 0.82;
    if (abs(wv) < 1.0 && u < 1.0) {
      float seg = mix(0.50, 1.0, ss(0.34, 0.37, u)) * (0.82 + 0.18 * ss(0.25, 0.5, abs(fract(ax * 30.0) - 0.5) * 2.0));
      float core = exp(-wv * wv * 5.0);
      return (vec3(1.0, 0.045, 0.085) * (0.9 + 3.2 * core) + vec3(1.0, 0.40, 0.34) * exp(-wv * wv * 60.0) * 2.4) * seg * uCar.z;
    }
    return vec3(0.004) + env * (0.05 + 0.5 * fr) + tlC * 0.10 * exp(-abs(abs(wv) - 1.0) * 1.6);
  }
  float ty = (p.y - 0.70) / 0.43, hw = 0.76 - 0.20 * ty;
  bool glass = false;
  if (p.y > 0.775 && p.y < 1.085) {
    if (n.z < -0.25 && cabRear(p) > -0.05) glass = ax < hw - 0.075;
    else if (n.z > 0.25 && cabFront(p) > -0.05) glass = ax < hw - 0.075;
    else if (abs(n.x) > 0.6) glass = p.z > mix(-1.05, -0.35, ty) + 0.20 && p.z < mix(1.15, 0.30, ty) - 0.24 && abs(p.z - 0.02) > 0.035;
  }
  if (glass) {
    vec3 c = vec3(0.004, 0.003, 0.009) + env * (0.14 + 0.86 * fr);
    c += lin(cSkyMid) * 0.35 * ss(0.78, 1.08, p.y) * (1.0 - 0.6 * ss(0.0, 0.5, ax));       // the sky behind the camera, faint
    return c + sunC * pow(max(dot(R, sunD), 0.0), 400.0) * 1.2;
  }
  float bot = carBot(p.z);
  if (p.y < bot + 0.115 || (p.z < -2.1 && p.y < 0.365)) {              // sills and rear valance: matt black
    vec3 c = vec3(0.022, 0.020, 0.028) * amb * 4.0 * ao;
    if (p.z < -2.1) {                                                  // two tailpipes
      float tp = length(vec2(ax - 0.44, p.y - 0.315));
      c = mix(c, vec3(0.20, 0.19, 0.24) * (amb * 2.5 + env * 0.6), ss(0.058, 0.050, tp) * ss(0.036, 0.044, tp));
      c *= 1.0 - 0.95 * ss(0.042, 0.036, tp);
      c += tlC * 0.012 * ss(0.5, 0.36, p.y);
    }
    return c + env * 0.03 * fr;
  }
  // paint: lit by the sky, clear coat on top
  vec3 base = lin(cPaint);
  float coat = 1.0;
  if (n.y > 0.75 && p.z > -1.93 && p.z < -1.16 && ax < 0.58) {         // louvres over the engine
    float sl = ss(0.42, 0.50, fract(p.z * 9.0)) * ss(0.98, 0.90, fract(p.z * 9.0));
    base *= mix(0.05, 1.0, sl); coat = mix(0.25, 1.0, sl);
  }
  float seam = 1.0;
  seam *= 1.0 - 0.7 * exp(-pow((p.y - 0.495) / 0.005, 2.0)) * step(p.z, -2.15);                        // bumper line
  if (p.z < -2.15 && ax < 0.27 && abs(p.y - 0.425) < 0.052) { base *= 0.10; coat = 0.4; }              // plate recess
  seam *= 1.0 - 0.6 * exp(-pow((abs(p.z + 0.25) - 0.52) / 0.006, 2.0)) * step(0.5, abs(n.x)) * step(p.y, 0.76);   // door
  float sunL = max(dot(n, sunD), 0.0);
  vec3 c = base * (amb * ao + sunC * sunL * 0.5) * seam;
  c += base * tlC * 0.05 * step(p.z, -2.1) * exp(-abs(p.y - 0.60) / 0.12);     // the bar lights the bumper under it
  float F = (0.045 + 0.955 * fr) * coat;
  c = c * (1.0 - F) + env * F * (0.45 + 0.55 * ao);
  c += sunC * pow(max(dot(R, sunD), 0.0), 320.0) * 1.1 * coat;
  return c;
}

void main() {
  vec2 p = vec2(v.x * uRes.x, (1.0 - v.y) * uRes.y) + uJit;
  float cx = uRes.x * 0.5, FP = KL * uF;
  vec3 ro = vec3(uCamX * HM, HM, 0.0);
  vec3 rd = normalize(vec3(p.x - cx, uHZ - p.y, FP));
  vec3 co = vec3(uCar.x, 0.0, uCar.y + 2.25);
  vec2 scC = (uScrim.xy + uScrim.zw) * 0.5, hs = (uScrim.zw - uScrim.xy) * 0.5;
  vec2 sq = abs(p - scC) - hs + 40.0;
  float sdfS = uBand > 0.5 ? abs(p.y - scC.y) - hs.y : length(max(sq, 0.0)) + min(max(sq.x, sq.y), 0.0) - 40.0;
  float sMask = 1.0 - ss(-uScrimF, uScrimF * 0.25, sdfS);
  vec3 c, reflT = vec3(0.0);
  float depthFog = 0.0;
  if (p.y < uHZ) {
    c = skyTex(p, 0.0);
  } else {
    float dy = max(p.y - uHZ, 0.35);
    float depth = uF / dy;
    float X = (p.x - cx) / dy + uCamX, Z = uCamZ + depth;
    float fx = fwidth(X), fz = fwidth(Z);
    vec2 gm = vec2(X * HM, Z * KL * HM);                                // metres on the ground, scrolling
    vec3 gp = vec3(X * HM, 0.0, depth * KL * HM) - co;                  // the same point seen from the car
    float sinT = HM / length(vec3(X * HM - ro.x, HM, depth * KL * HM));
    float fres = 0.02 + 0.98 * pow(1.0 - sinT, 5.0);
    float aX = abs(X);
    float road = ss(RW + fx, RW - fx, aX);
    // --- asphalt ---
    float stain = fbm(gm * vec2(0.22, 0.07));
    float grainK = clamp(1.0 - fz * KL * HM * 14.0, 0.0, 1.0);
    float grain = n21(gm * vec2(21.0, 8.0));
    float xl = (fract(X / (2.0 * LANE) + 0.5) - 0.5) * 2.0 * LANE * HM;   // metres from the lane centre
    float track = exp(-pow((abs(xl) - 0.78) / 0.30, 2.0));
    float puddle = ss(0.55, 0.69, fbm(gm * vec2(0.30, 0.085) + 3.7) + 0.09 * track);
    puddle = mix(puddle, 0.5, ss(18.0, 46.0, depth * KL * HM));         // far away the film reads as one even sheen
    float sig = mix(0.030, 0.0035, puddle) * (1.0 - 0.3 * track);       // slope spread of the water film
    float alb = 0.034 * (0.82 + 0.36 * stain) * (1.0 + (grain - 0.5) * 0.8 * grainK) * mix(1.0, 0.45, puddle);
    // paint: dashed lane lines (one dash per beat), solid edge lines
    float lw = 0.075 / HM;
    float lineA = clamp((lw - abs(aX - LANE)) / fx + 0.5, 0.0, 1.0);
    float fq = fract(Z);
    float dashA = clamp(fq / max(fz, 1e-4), 0.0, 1.0) * clamp((0.30 - fq) / max(fz, 1e-4) + 0.5, 0.0, 1.0);
    float edgeL = clamp((lw - abs(aX - (RW - 0.07))) / fx + 0.5, 0.0, 1.0);
    float wear = 0.70 + 0.30 * n21(gm * vec2(5.0, 2.2));
    float paint = max(lineA * dashA * (1.0 - ss(0.20, 0.55, fz)), edgeL) * wear * (1.0 - uDashCut * sMask);
    alb = mix(alb, 0.40, paint);
    sig = mix(sig, 0.05, paint);
    // --- the sky mirrored in the water film: stretched toward the viewer, as wet roads do ---
    float spreadY = 2.0 * sig * FP, spreadX = 2.0 * sig * FP * sinT;
    float lod = log2(max(spreadX * 0.7, 1.0));
    float jit = h21(p + uSeed * 7.13);
    vec3 refl = vec3(0.0); float wsum = 0.0;
    for (int i = 0; i < 5; i++) {
      float off = ((float(i) + jit) / 5.0 * 2.0 - 1.0) * 1.8;
      float wgt = exp(-0.5 * off * off);
      vec2 q = vec2(p.x + (h21(p + float(i) * 3.1 + uSeed) - 0.5) * 2.0 * spreadX, 2.0 * uHZ - p.y + off * spreadY);
      q.y = min(q.y, uHZ - 1.0);
      refl += skyTex(q, lod) * wgt; wsum += wgt;
    }
    refl /= wsum;
    // the car mirrored in the road (two rough samples per sub-frame)
    float carHit = 0.0; vec3 carCol = vec3(0.0);
    if (abs(gp.x) < 2.3 && gp.z < 2.6 && gp.z > -16.0) {
      for (int i = 0; i < 4; i++) {
        vec2 hsh = h22(p + uSeed * 3.3 + float(i) * 17.0) * 2.0 - 1.0;
        float jy = hsh.y * abs(hsh.y) * mix(0.15, 0.02, puddle);          // most rays near the mirror direction, a long tail
        vec3 r2 = normalize(vec3(rd.x + hsh.x * 0.012, -rd.y + jy, rd.z));
        if (r2.y < 0.01) continue;
        float id2; float t2 = marchCar(gp + vec3(0.0, 0.002, 0.0), r2, 18.0, id2);
        if (t2 > 0.0) { carCol += shadeCar(gp + r2 * t2, r2, id2); carHit += 0.25; }
      }
      carCol /= max(carHit * 4.0, 1.0);
    }
    refl = mix(refl, carCol, carHit);
    // the sun's long path on the film; the car's shadow cuts it
    float a = (p.x - cx) / (2.0 * dy), b = (dy - (uHZ - uSunY)) / (2.0 * FP);
    float path = exp(-0.5 * (a * a / 0.0022 + b * b / 0.0200));
    float shadow = ss(1.10, 0.82, abs(gp.x)) * ss(2.6, 1.6, gp.z);
    float shimmer = 0.62 + 0.76 * n21(vec2(gm.x * 0.8, gm.y * 1.9)) * clamp(1.0 - fz * KL * HM * 1.9 * 1.5, 0.0, 1.0);
    vec3 glit = lin(cSunMid) * 0.75 * path * (0.05 + fres) * shimmer * (1.0 - 0.35 * puddle) * (1.0 - shadow);
    // light on the road: sky, contact shadow, taillights, headlights
    vec3 amb = lin(cSkyMid) * 0.9 + lin(cHaze) * 0.18;
    float ao = 1.0 - 0.92 * exp(-max(sdBox2(gp.xz, vec2(0.80, 2.10)), 0.0) / 0.38);
    vec3 roadC = vec3(alb) * amb * ao;
    vec3 tl = vec3(0.0);
    for (int i = -1; i <= 1; i++) {
      vec3 L = vec3(float(i) * 0.62, 0.645, -2.27) - gp;
      float d2 = dot(L, L);
      tl += vec3(1.0, 0.05, 0.09) * 0.60 / (d2 * sqrt(d2) + 0.3);
    }
    roadC += tl * ss(-1.9, -2.5, gp.z) * alb * 2.2 * uCar.z;
    float ahead = gp.z - 2.3;
    if (ahead > 0.0) {
      float beam = exp(-pow((abs(gp.x) - 0.55) / (0.45 + 0.10 * ahead), 2.0)) * ss(0.0, 2.5, ahead) * exp(-ahead / 16.0);
      roadC += vec3(1.0, 0.80, 0.58) * beam * 0.034 * 1.3;
    }
    reflT = refl * fres * mix(0.5, 1.0, puddle) * mix(1.0, 0.35, paint) * (0.5 + 0.5 * ao) * road;
    roadC += glit;
    // --- the floor beside the road: dark gloss with the neon grid ---
    vec3 floorC = lin(cGround) * (1.0 + 2.0 * exp(-depth * 0.08));
    float gi = mix(0.5, 1.0, uEnergy) * (1.0 + 0.12 * uKick);
    floorC += lin(cGrid) * 1.25 * gi * (lineMask(Z, fz, 1.0, 1.4) + lineMask(X, fx, 0.5, 1.2) * 0.8);
    reflT += skyTex(vec2(p.x, 2.0 * uHZ - p.y), 3.2) * (0.04 + 0.96 * pow(1.0 - sinT, 5.0)) * 0.85 * (1.0 - road);
    c = mix(floorC, roadC, road);
    // neon strip along the road edge
    float eD = abs(aX - (RW + 0.035)) / fx, ew = max(1.6, 0.011 / fx);
    c += lin(cEdge) * 1.9 * ((1.0 - ss(ew * 0.5 - 0.6, ew * 0.5 + 0.6, eD)) + exp(-eD / 6.0) * 0.30) * (1.0 - ss(0.25, 0.6, fx * 8.0));
    depthFog = depth;
  }
  // palms, far to near, one pair per bar; their mirror images dim the reflections under them
  vec3 palmC = vec3(0.0); float palmT = 1.0, occ = 1.0;
  float base = floor(uCamZ / 4.0) * 4.0;
  vec2 sunP = vec2(cx, uSunY);
  for (int k = 11; k >= 0; k--) {
    float zk = base + 4.0 * float(k) + 2.6;
    float d = zk - uCamZ;
    if (d < 1.0) continue;
    float s = d / uF;
    float Yw = 1.0 + (uHZ - p.y) * s;
    float vv = 1.0 - abs(Yw) / PH;
    if (vv < 0.0 || vv > 1.0) continue;
    float fade = ss(48.0, 36.0, d);
    for (int sd = 0; sd < 2; sd++) {
      float sg = sd == 0 ? -1.0 : 1.0;
      float Xw = (p.x - cx) * s + uCamX;
      float sway = sin(uT * 0.7 + zk * 1.7 + sg) * 0.012 * (1.0 - vv) * (1.0 - vv);
      float lx = -sg * (Xw - sg * PX) + sway;
      float uu = 0.5 + lx / (2.0 * PW);
      if (uu < 0.0 || uu > 1.0) continue;
      vec4 tx = textureGrad(uPalm, vec2(uu, vv), vec2(s / (2.0 * PW), 0.0), vec2(0.0, s / PH));
      if (tx.a < 0.003) continue;
      if (Yw < 0.0) { occ *= 1.0 - tx.a * fade * 0.7 * ss(RW, RW + 0.2, abs(Xw)); continue; }
      float thin = tx.r / max(tx.a, 1e-3);
      float back = 0.22 + 0.78 * exp(-length(p - sunP) / 380.0);          // leaves glow where the sun is behind them
      vec3 pc = lin(cPalm) + lin(cPalmRim) * thin * back * 0.10;
      pc = mix(pc, lin(cHaze) * 0.30, 1.0 - exp(-d * 0.026));
      float al = clamp(tx.a * 1.7, 0.0, 1.0) * fade;
      palmC = palmC * (1.0 - al) + pc * al; palmT *= 1.0 - al;
    }
  }
  if (p.y >= uHZ) {
    c += reflT * occ;
    c = mix(c, lin(cHaze) * 0.30, 1.0 - exp(-depthFog * 0.035));
    float dy = max(p.y - uHZ, 0.35);
    c += lin(cHaze) * (exp(-dy / 14.0) * 0.40 + exp(-dy / 70.0) * 0.06) * (0.8 + 0.4 * uEnergy);
  }
  c = c * palmT + palmC;
  float hid; float th = marchCar(ro - co, rd, 80.0, hid);
  if (th > 0.0) c = shadeCar(ro - co + rd * th, rd, hid);
  c = max(c, 0.0);
  if (any(isnan(c)) || any(isinf(c))) c = DEBUG_NAN;
  o = vec4(c * uWgt, uWgt);
}`;

// ---------- composite: soft scrim behind the lanes (the scene goes out of focus and dark there), UI glows ----------
const COMP_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform vec2 uRes;
uniform sampler2D uScene, uBlur, uSprite;
uniform vec4 uScrim; uniform float uScrimA, uScrimF, uDim, uBgK, uBgSat, uGlowK, uBand, uBlurK;
float ss(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
vec3 lin(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
void main() {
  vec2 p = vec2(v.x * uRes.x, (1.0 - v.y) * uRes.y);
  vec2 sc = (uScrim.xy + uScrim.zw) * 0.5, hs = (uScrim.zw - uScrim.xy) * 0.5;
  vec2 q = abs(p - sc) - hs + 40.0;
  float sdf = uBand > 0.5 ? abs(p.y - sc.y) - hs.y : length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 40.0;
  float sMask = 1.0 - ss(-uScrimF, uScrimF * 0.25, sdf);
  float soft = 1.0 - ss(-uScrimF, uScrimF * 0.3, sdf);
  vec3 c = mix(texture(uScene, v).rgb, texture(uBlur, v).rgb, soft * min(uScrimA * 1.4, 1.0) * uBlurK);
  c = mix(c, c / (1.0 + c), sMask);                                    // squash highlights or the sun shines through
  c *= 1.0 - uScrimA * sMask;
  c *= 1.0 - 0.38 * ss(470.0, 230.0, p.y) * ss(0.0, 120.0, p.y);       // a darker band behind the title
  c *= uDim;
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, uBgSat) * uBgK;
  vec4 sp = texture(uSprite, vec2(v.x, v.y));
  if (sp.a > 0.0) {
    vec3 s_ = sp.rgb / sp.a;
    float m = max(s_.r, max(s_.g, s_.b));
    vec3 sl = lin(s_) * (1.0 + uGlowK * ss(0.82, 1.0, m));
    c = c * (1.0 - sp.a) + sl * sp.a;
  }
  o = vec4(max(c, 0.0), 1.0);
}`;

const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform sampler2D t; uniform float th;
void main() { vec3 c = min(texture(t, v).rgb, vec3(24.0)); float l = max(c.r, max(c.g, c.b)); o = vec4(c * smoothstep(th, th + 0.9, l), 1.0); }`;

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

// ---------- grade: bloom, slight lens colour fringe, filmic curve, split tone, vignette, fine grain ----------
const FINAL_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform sampler2D scene, bloom; uniform float bk, ex, seed;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  vec2 d = v - 0.5; float r2 = dot(d, d);
  vec2 off = d * r2 * 0.006;
  vec3 c = vec3(texture(scene, v + off).r, texture(scene, v).g, texture(scene, v - off).b);
  c += texture(bloom, v).rgb * bk;
  c = aces(c * ex);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c += vec3(0.0042, 0.0017, 0.0095) * (1.0 - l) * (1.0 - l);              // shadows lean indigo instead of dead black
  vec2 q = d * vec2(1.0, 1.25);
  c *= mix(0.60, 1.0, 1.0 - smoothstep(0.25, 0.80, length(q)));
  c = pow(c, vec3(1.0 / 2.2));
  float g = h21(gl_FragCoord.xy + seed) + h21(gl_FragCoord.xy * 1.31 + seed * 2.0) - 1.0;
  c += g * (2.2 / 255.0) * (1.0 - 0.5 * l);
  o = vec4(c, 1.0);
}`;

function hexRGB(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(x => x / 255); }

// palm sprite: alpha = coverage, red = how much light passes (leaflets glow against the sun, the trunk does not)
function palmCanvas() {
  const w = 768, h = 1152;
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const g = cv.getContext("2d");
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tx = 404, ty = 300, bx = 300, by = h;
  // trunk: slender, leaning toward the road, a little thicker at the foot and under the crown
  const P = s => {                                  // cubic bezier along the trunk
    const a = [bx, by], b = [bx + 6, by - 400], c = [tx - 70, ty + 330], d = [tx, ty];
    const m = 1 - s;
    return [m * m * m * a[0] + 3 * m * m * s * b[0] + 3 * m * s * s * c[0] + s * s * s * d[0],
            m * m * m * a[1] + 3 * m * m * s * b[1] + 3 * m * s * s * c[1] + s * s * s * d[1]];
  };
  const NT = 60, left = [], right = [];
  for (let i = 0; i <= NT; i++) {
    const s = i / NT, [x, y] = P(s), [x2, y2] = P(Math.min(1, s + 0.01)), [x1, y1] = P(Math.max(0, s - 0.01));
    let nx = -(y2 - y1), ny = x2 - x1; const L = Math.hypot(nx, ny) || 1; nx /= L; ny /= L;
    const wd = 13 - 6.5 * Math.pow(s, 0.7) + 3.5 * Math.exp(-Math.pow((1 - s) / 0.05, 2)) + (i % 3 === 0 ? 0.9 : 0);
    left.push([x + nx * wd, y + ny * wd]); right.push([x - nx * wd, y - ny * wd]);
  }
  g.fillStyle = "rgb(30,0,0)";
  g.beginPath(); g.moveTo(left[0][0], left[0][1]);
  for (const q of left) g.lineTo(q[0], q[1]);
  for (let i = right.length - 1; i >= 0; i--) g.lineTo(right[i][0], right[i][1]);
  g.closePath(); g.fill();
  // fronds: a curved rib with fine hanging leaflets on both sides
  const fronds = [];
  const N = 12;
  for (let i = 0; i < N; i++) {
    const ang = -Math.PI * (1.10 - 1.20 * (i / (N - 1))) + (rnd() - 0.5) * 0.14;   // from lower-left, over the top, to lower-right
    const up = Math.sin(-ang);                                                       // 1 = pointing straight up
    fronds.push({ ang, len: 300 + 50 * rnd() + 20 * up, droop: 0.50 + 0.35 * rnd() + 0.45 * (1 - up), order: rnd() });
  }
  fronds.sort((a, b) => a.order - b.order);
  for (const f of fronds) {
    const pt = s => [tx + Math.cos(f.ang) * f.len * s, ty + Math.sin(f.ang) * f.len * s + f.droop * f.len * 0.55 * s * s];
    g.lineCap = "round";
    for (let i = 0; i < 46; i++) {
      const s0 = i / 46, s1 = (i + 1) / 46, a = pt(s0), b = pt(s1);
      g.strokeStyle = "rgb(60,0,0)"; g.lineWidth = 5.0 * (1 - s0) + 1.4;
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
    }
    for (let s = 0.05; s < 0.995; s += 0.0155) {
      const a = pt(s), b = pt(s + 0.01);
      const tAng = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const ll = (10 + 40 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.62)), 0.8)) * (0.9 + 0.2 * rnd());
      for (const side of [-1, 1]) {
        const la = tAng + side * (1.12 + 0.12 * rnd());                                       // swept toward the tip
        const ex = a[0] + Math.cos(la) * ll, ey = a[1] + Math.sin(la) * ll + ll * 0.30;       // leaflets hang a little
        const mx = a[0] + Math.cos(la) * ll * 0.55, my = a[1] + Math.sin(la) * ll * 0.55 + ll * 0.04;
        g.strokeStyle = `rgb(${150 + Math.round(105 * rnd())},0,0)`;
        g.lineWidth = 3.4 * (1 - 0.45 * s);
        g.beginPath(); g.moveTo(a[0], a[1]); g.quadraticCurveTo(mx, my, ex, ey); g.stroke();
      }
    }
  }
  g.fillStyle = "rgb(34,0,0)"; g.beginPath(); g.ellipse(tx, ty + 8, 17, 22, 0, 0, Math.PI * 2); g.fill();
  return cv;
}

const HALTON = [[0.5, 0.3333], [0.25, 0.6667], [0.75, 0.1111], [0.125, 0.4444], [0.625, 0.7778], [0.375, 0.2222], [0.875, 0.5556], [0.0625, 0.8889],
                [0.5625, 0.037], [0.3125, 0.3704], [0.8125, 0.7037], [0.1875, 0.1481], [0.6875, 0.4815], [0.4375, 0.8148], [0.9375, 0.2593], [0.0313, 0.5926]];

function create(W, H, presetName, opts) {
  opts = opts || {};
  const P = Object.assign({}, PRESETS[presetName] || PRESETS.sunset, opts.colors || {});
  const SUB = Math.max(1, Math.min(16, opts.sub || 8));
  const SKH = 1408, SKB = 24;                       // the sky texture reaches 616 px above the frame: the road mirrors it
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
  const sky = prog(SKY_FS), scene = prog(SCENE_FS), comp = prog(COMP_FS), bright = prog(BRIGHT_FS), down = prog(DOWN_FS), up = prog(UP_FS), fin = prog(FINAL_FS);

  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const tex = (w, h, fmt, filt, wrapS) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    if (fmt) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt || gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS || gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const target = (w, h, filt, wrapS) => {
    const t = tex(w, h, true, filt, wrapS), f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f, w, h };
  };
  const chain = n => { const a = []; for (let i = 1, w = W >> 1, h = H >> 1; i <= n; i++, w >>= 1, h >>= 1) a.push(target(Math.max(w, 1), Math.max(h, 1))); return a; };
  const skyRT = target(W, SKH, gl.LINEAR_MIPMAP_LINEAR, gl.MIRRORED_REPEAT);
  gl.bindTexture(gl.TEXTURE_2D, skyRT.t); gl.generateMipmap(gl.TEXTURE_2D);
  const accRT = target(W, H), compRT = target(W, H);
  const blurM = chain(4), mips = chain(6);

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
  const COLORS = Object.keys(P).filter(k => typeof P[k] === "string");
  const colors = u => { for (const k of COLORS) { const loc = u["c" + k[0].toUpperCase() + k.slice(1)]; if (loc) gl.uniform3f(loc, ...hexRGB(P[k])); } };

  // o: { t, camZ, camZ1 (end of the shutter), camX, kick, energy, dim, hz, f, sunY, sunR, scrim:[x0,y0,x1,y1], scrimA, scrimF,
  //      dashCut, sprite (canvas), bgK, bgSat, bloomK, car: {x, z, tl} }
  function render(o) {
    gl.bindTexture(gl.TEXTURE_2D, sprT);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, o.sprite);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.disable(gl.BLEND);
    pass(sky, skyRT, [], u => {
      gl.uniform2f(u.uRes, W, H); gl.uniform1f(u.uT, o.t); gl.uniform1f(u.uHZ, o.hz);
      gl.uniform1f(u.uSunY, o.sunY); gl.uniform1f(u.uSunR, o.sunR); gl.uniform1f(u.uEnergy, o.energy);
      gl.uniform1f(u.uStars, P.stars); gl.uniform1f(u.uSkyH, SKH); gl.uniform1f(u.uSkyB, SKB); gl.uniform1f(u.uDrift, o.t * 0.004);
      colors(u);
    });
    gl.bindTexture(gl.TEXTURE_2D, skyRT.t); gl.generateMipmap(gl.TEXTURE_2D);
    // scene: SUB sub-frames across the shutter, each with its own sub-pixel offset, added into accRT
    gl.bindFramebuffer(gl.FRAMEBUFFER, accRT.f); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    const car = o.car || { x: 0, z: 13.7, tl: 1 };
    const z1 = o.camZ1 == null ? o.camZ : o.camZ1;
    for (let i = 0; i < SUB; i++) {
      const k = SUB > 1 ? (i + 0.5) / SUB : 0;
      pass(scene, accRT, [["uSky", skyRT.t], ["uPalm", palmT]], u => {
        gl.uniform2f(u.uRes, W, H); gl.uniform2f(u.uJit, SUB > 1 ? HALTON[i][0] - 0.5 : 0, SUB > 1 ? HALTON[i][1] - 0.5 : 0);
        gl.uniform1f(u.uT, o.t); gl.uniform1f(u.uCamZ, o.camZ + (z1 - o.camZ) * k); gl.uniform1f(u.uCamX, o.camX);
        gl.uniform1f(u.uKick, o.kick); gl.uniform1f(u.uEnergy, o.energy);
        gl.uniform1f(u.uHZ, o.hz); gl.uniform1f(u.uF, o.f); gl.uniform1f(u.uSunY, o.sunY); gl.uniform1f(u.uSunR, o.sunR);
        gl.uniform1f(u.uSeed, ((o.t * 997) % 113) + i * 1.618); gl.uniform1f(u.uWgt, 1 / SUB);
        gl.uniform1f(u.uSkyH, SKH); gl.uniform1f(u.uSkyB, SKB);
        gl.uniform4f(u.uScrim, ...o.scrim); gl.uniform1f(u.uScrimF, o.scrimF); gl.uniform1f(u.uDashCut, o.dashCut || 0);
        gl.uniform1f(u.uBand, o.band ? 1 : 0);
        gl.uniform3f(u.uCar, car.x, car.z, car.tl);
        colors(u);
      });
    }
    gl.disable(gl.BLEND);
    // a blurred copy of the scene for the out-of-focus area behind the lanes
    for (let i = 0; i < blurM.length; i++) {
      const src = i ? blurM[i - 1] : accRT;
      pass(down, blurM[i], [["t", src.t]], u => gl.uniform2f(u.px, 1 / src.w, 1 / src.h));
    }
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ZERO);
    for (let i = blurM.length - 2; i >= 0; i--)
      pass(up, blurM[i], [["t", blurM[i + 1].t]], u => gl.uniform2f(u.px, 1 / blurM[i + 1].w, 1 / blurM[i + 1].h));
    gl.disable(gl.BLEND);
    pass(comp, compRT, [["uScene", accRT.t], ["uBlur", blurM[0].t], ["uSprite", sprT]], u => {
      gl.uniform2f(u.uRes, W, H);
      gl.uniform4f(u.uScrim, ...o.scrim); gl.uniform1f(u.uScrimA, o.scrimA); gl.uniform1f(u.uScrimF, o.scrimF);
      gl.uniform1f(u.uDim, o.dim); gl.uniform1f(u.uGlowK, 2.2);
      gl.uniform1f(u.uBand, o.band ? 1 : 0); gl.uniform1f(u.uBlurK, o.blurK == null ? 1 : o.blurK);
      gl.uniform1f(u.uBgK, o.bgK == null ? 1 : o.bgK); gl.uniform1f(u.uBgSat, o.bgSat == null ? 1 : o.bgSat);
    });
    pass(bright, mips[0], [["t", compRT.t]], u => gl.uniform1f(u.th, 1.0));
    for (let i = 1; i < mips.length; i++)
      pass(down, mips[i], [["t", mips[i - 1].t]], u => gl.uniform2f(u.px, 1 / mips[i - 1].w, 1 / mips[i - 1].h));
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = mips.length - 2; i >= 0; i--)
      pass(up, mips[i], [["t", mips[i + 1].t]], u => gl.uniform2f(u.px, 1 / mips[i + 1].w, 1 / mips[i + 1].h));
    gl.disable(gl.BLEND);
    pass(fin, null, [["scene", compRT.t], ["bloom", mips[0].t]], u => {
      gl.uniform1f(u.bk, P.bloom * (o.bloomK == null ? 1 : o.bloomK)); gl.uniform1f(u.ex, P.exposure); gl.uniform1f(u.seed, (o.t * 997) % 113);
    });
    return cv;
  }
  return { canvas: cv, render, preset: P };
}

window.SynthGL = { create, PRESETS };
})();
