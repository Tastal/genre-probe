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
  // episode 2 (Nu-Disco): a lit dance floor, a curtain under two soft washes, a mirror ball. Its own scene shader.
  disco: {
    shader: "disco",
    wall: "#6A1232", wash1: "#FF3F9A", wash2: "#FFA63C", tileA: "#FF5747", tileB: "#FFB03A", tileC: "#E2338F", tileD: "#8A1F45",
    haze: "#FF6F9E", ground: "#06010D",
    ball: 1, ballY: 286, ballR: 132, floorK: 0.72, wallK: 1, exposure: 1.05, bloom: 0.26,
  },
  // episode 3 (Drum & Bass): three backdrops in one shader. style 0 = an underpass the camera travels through,
  // 1 = a wall of light tubes in a warehouse, 2 = a dish array at dusk.
  dnbTunnel: {
    shader: "dnb", style: 0,
    wall: "#7E949C", lamp: "#C9F3FF", accent: "#FFB04A", haze: "#1E4A56", ground: "#070C0F",
    exposure: 1.0, bloom: 0.16, vig: 0.62,
  },
  // second round of the underpass (styles 3-6): same colours, different structure
  dnbTunnel2: { shader: "dnb", style: 3, wall: "#7E949C", lamp: "#C9F3FF", accent: "#FFB04A", haze: "#1E4A56", ground: "#070C0F", exposure: 1.0, bloom: 0.16, vig: 0.62 },
  dnbCove: { shader: "dnb", style: 4, wall: "#7E949C", lamp: "#C9F3FF", accent: "#FFB04A", haze: "#1E4A56", ground: "#070C0F", exposure: 1.0, bloom: 0.16, vig: 0.62 },
  dnbTube: { shader: "dnb", style: 5, wall: "#7E949C", lamp: "#C9F3FF", accent: "#FFB04A", haze: "#1E4A56", ground: "#070C0F", exposure: 1.0, bloom: 0.16, vig: 0.62 },
  dnbHall: { shader: "dnb", style: 6, wall: "#7E949C", lamp: "#C9F3FF", accent: "#FFB04A", haze: "#1E4A56", ground: "#070C0F", exposure: 1.0, bloom: 0.16, vig: 0.62 },
  dnbWall: {
    shader: "dnb", style: 1,
    wall: "#8A9096", lamp: "#C8FF5A", accent: "#F2FFE0", haze: "#5A7A3A", ground: "#0A0C0C",
    exposure: 1.0, bloom: 0.18, vig: 0.60,
  },
  dnbDish: {
    shader: "dnb", style: 2,
    skyTop: "#0B1030", skyMid: "#2B3C7A", skyHor: "#F0A25E", wall: "#0A0C16", lamp: "#FFD3A0", accent: "#7FE0FF", haze: "#C98A6A", ground: "#06070C",
    exposure: 1.0, bloom: 0.14, vig: 0.55,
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


// ---------- disco scene (episode 2): dance floor of lit tiles, curtain, mirror ball. No sky pass, no sprites ----------
// Units on the floor are camera heights. uCamZ is the beat position: tiles change colour on beats, each tile on its
// own 4- or 8-beat cycle, and the camera glides one tile per bar.
const DISCO_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform vec2 uRes, uJit;
uniform float uT, uCamZ, uCamX, uKick, uEnergy, uHZ, uF, uSeed, uWgt, uBall, uBallY, uBallR, uFloorK, uWallK, uWallStyle, uCeil, uArchY, uWallVar;
uniform vec3 cWall, cWash1, cWash2, cTileA, cTileB, cTileC, cTileD, cHaze, cGround, cArc1, cArc2, cArc3, cArc4, cTrim;
${COMMON}
const float TS = 0.235;      // tile size
const float WALLZ = 7.5;     // the back wall stands this far away
const float PI = 3.14159265;

float fine0(float aa) { return 1.0 - ss(0.10, 0.30, aa); }
vec3 tilePal(float h) { return h < 0.28 ? lin(cTileA) : h < 0.54 ? lin(cTileB) : h < 0.80 ? lin(cTileC) : lin(cTileD); }
float baseY() { return uHZ + uF / WALLZ; }

// the two washes on the curtain, as light colour at a wall pixel
vec3 washAt(vec2 q) {
  float cx = uRes.x * 0.5;
  vec2 a = q - vec2(cx - 330.0 + 30.0 * sin(uT * 0.21), 300.0);
  vec2 b = q - vec2(cx + 340.0 + 30.0 * sin(uT * 0.17 + 2.0), 380.0);
  float wa = exp(-(a.x * a.x / (2.0 * 190.0 * 190.0) + a.y * a.y / (2.0 * 330.0 * 330.0)));
  float wb = exp(-(b.x * b.x / (2.0 * 200.0 * 200.0) + b.y * b.y / (2.0 * 350.0 * 350.0)));
  float k = (0.75 + 0.25 * uEnergy) * uWallK;
  return lin(cWash1) * wa * 1.0 * k + lin(cWash2) * wb * 0.85 * k;
}
vec3 wallCurtain(vec2 q) {
  // curtain: pleats of uneven width; ridges catch the light, folds fall into shadow
  // the folds lean and breathe a little with height, so they are not ruled lines
  float u = (q.x + 5.0 * sin(q.y / 230.0 + q.x / 190.0) + 3.0 * sin(uT * 0.4 + q.x / 140.0) * ss(200.0, 900.0, q.y)) / 58.0;
  float ph = u * 2.0 * PI + 2.4 * sin(u * 0.83 + 0.7) + 3.4 * n11(u * 0.55 + 3.0);
  float pleat = 0.5 + 0.5 * sin(ph);
  float deep = 0.5 + 0.5 * sin(ph * 0.5 + 1.3);                   // every other fold is deeper
  float shade = mix(0.10, 1.0, pow(pleat, 1.6)) * mix(0.62, 1.0, deep);
  shade *= 0.90 + 0.20 * n21(vec2(q.x * 0.9, q.y * 0.035));       // the weave: fine vertical grain
  vec3 light = vec3(0.016, 0.010, 0.026) * uWallK + washAt(q);
  vec3 c = lin(cWall) * shade * light * 3.0;
  c += washAt(q) * pow(pleat, 9.0) * deep * 0.045;                // a soft sheen along the ridges
  c *= mix(uCeil, 1.0, ss(-60.0, 380.0, q.y));                    // darker toward the ceiling
  float e = baseY() - q.y;
  c += lin(cHaze) * exp(-max(e, 0.0) / 90.0) * 0.050 * (0.7 + 0.5 * uEnergy);   // haze where wall meets floor
  return c;
}
// the same finish for every painted or panelled wall: ceiling falloff and the haze at the foot
vec3 wallFinish(vec3 c, vec2 q) {
  c *= mix(uCeil, 1.0, ss(-60.0, 380.0, q.y));
  c += lin(cHaze) * exp(-max(baseY() - q.y, 0.0) / 90.0) * 0.050 * (0.7 + 0.5 * uEnergy);
  return c;
}
// style 1: a painted arch of four inlaid bands around the ball, legs running down to the floor (matte plaster)
vec3 wallArch(vec2 q) {
  vec2 d = q - vec2(uRes.x * 0.5, uArchY);
  float r = d.y < 0.0 ? length(d) : abs(d.x);
  const float R0 = 214.0, BW = 66.0;
  float s = (r - R0) / BW, bi = floor(s), f = s - bi;
  vec3 paint = lin(cWall);
  float band = step(0.0, s) * step(s, 4.0);
  if (band > 0.5) paint = bi < 1.0 ? lin(cArc1) : bi < 2.0 ? lin(cArc2) : bi < 3.0 ? lin(cArc3) : lin(cArc4);
  if (s < 0.0) paint = lin(cWall) * 0.50;                              // the niche inside the arch sits back
  float ed = min(f, 1.0 - f) * BW;                                     // px to the nearest joint
  float inJ = step(-0.5, s) * step(s, 4.5);
  paint *= 1.0 - 0.62 * ss(1.7, 0.5, ed) * inJ;                        // a fine dark joint between bands
  float up = d.y < 0.0 ? max(-d.y / max(r, 1.0), 0.0) : 0.0;           // the top of each band catches the room light
  paint *= 1.0 + 0.22 * ss(7.0, 2.0, (1.0 - f) * BW) * ss(1.2, 2.2, (1.0 - f) * BW) * up * band;
  float niche = ss(0.0, -26.0, r - R0);                                // soft shadow just inside the arch
  paint *= 1.0 - 0.35 * (1.0 - niche) * step(s, 0.0) * ss(-60.0, 0.0, r - R0);
  float plaster = 0.90 + 0.12 * n21(q * 0.035) + 0.07 * n21(q * 0.55);
  vec3 light = vec3(0.24, 0.23, 0.25) * uWallK + washAt(q) * 0.85;
  return wallFinish(paint * plaster * light, q);
}
// style 2: fluted panels under a vertical gradient of light (an airy, lighter room)
vec3 wallFlute(vec2 q) {
  float t = clamp(q.y / baseY(), 0.0, 1.0);
  vec3 g = mix(lin(cWash1), lin(cWall), ss(0.05, 0.55, t));
  g = mix(g, lin(cWash2), ss(0.50, 1.0, t));
  float u = q.x / 45.0, id = floor(u), f = u - id;
  float prof = sin(f * PI);                                            // half-round rib
  float shade = 0.50 + 0.50 * pow(prof, 0.75);
  shade *= 0.35 + 0.65 * ss(0.0, 0.07, f) * ss(1.0, 0.93, f);          // the groove between ribs
  float hl = pow(max(sin((f - 0.16) * PI), 0.0), 18.0) * 0.16;         // a narrow sheen, light from the left
  float rib = 0.95 + 0.10 * h11(id + 2.0);
  float grain = 0.96 + 0.08 * n21(vec2(q.x * 0.7, q.y * 0.02));
  float k = (0.62 + 0.14 * uEnergy) * uWallK;
  vec3 c = g * (shade * rib * grain + hl) * k + washAt(q) * 0.10 * shade;
  return wallFinish(c, q);
}
// one run of half-round ribs: x across the run, returns the shade; hl = the narrow sheen
float fluteS(vec2 q, float x, float pitch, out float hl) {
  float u = x / pitch, id = floor(u), f = u - id;
  float shade = 0.50 + 0.50 * pow(sin(f * PI), 0.75);
  shade *= 0.35 + 0.65 * ss(0.0, 0.07, f) * ss(1.0, 0.93, f);
  hl = pow(max(sin((f - 0.16) * PI), 0.0), 18.0) * 0.16;
  return shade * (0.95 + 0.10 * h11(id + 2.0)) * (0.96 + 0.08 * n21(vec2(q.x * 0.7, q.y * 0.02)));
}
// style 2 with joinery (wallVar): 1 bays between flat pilasters under a cornice, 2 three arched niches,
// 3 a rayed medallion behind the ball, 4 light slots between bays, 5 = 1 + 3
vec3 wallFluteX(vec2 q) {
  float cx = uRes.x * 0.5, x = q.x - cx;
  float t = clamp(q.y / baseY(), 0.0, 1.0);
  vec3 g = mix(lin(cWash1), lin(cWall), ss(0.05, 0.55, t));
  g = mix(g, lin(cWash2), ss(0.50, 1.0, t));
  float k = (0.62 + 0.14 * uEnergy) * uWallK;
  float hl, s = fluteS(q, q.x, 45.0, hl);
  float lum = 1.0, brass = 0.0, slot = 0.0;
  bool bays = abs(uWallVar - 1.0) < 0.5 || uWallVar > 4.5, medal = abs(uWallVar - 3.0) < 0.5 || uWallVar > 4.5;
  if (bays) {
    const float BW = 270.0, PW = 54.0;
    float u = (x + BW * 0.5) / (BW + PW), f = (u - floor(u)) * (BW + PW);
    if (f < BW) {
      s = fluteS(q, f, 45.0, hl);
      s *= 1.0 - 0.30 * ss(16.0, 0.0, f) - 0.12 * ss(12.0, 0.0, BW - f);          // the pilaster stands proud and shades the first rib
    } else {
      float pf = f - BW, e = min(pf, PW - pf);
      s = 0.92 + 0.07 * n21(vec2(q.x * 0.03, q.y * 0.004));
      hl = 0.07 * pow(max(1.0 - abs(pf / PW - 0.34) * 3.2, 0.0), 2.0);
      s *= 1.0 - 0.55 * ss(2.4, 0.6, e);
      brass = ss(1.7, 0.6, abs(e - 10.0));
    }
  }
  if (abs(uWallVar - 2.0) < 0.5) {
    float ax = abs(x);
    bool mid = ax < 205.0;
    float hw = mid ? 184.0 : 112.0, sy = mid ? 318.0 : 396.0;
    vec2 d = vec2(mid ? x : (ax - 338.0) * sign(x), q.y - sy);
    float dd = (d.y < 0.0 ? length(d) : abs(d.x)) - hw;                           // < 0 inside the niche
    if (dd < 0.0) {
      s = fluteS(q, q.x, 22.5, hl); hl *= 0.6;
      float head = d.y < 0.0 ? 1.0 : exp(-d.y / 300.0);
      lum = 0.82 + 0.80 * exp(dd / 72.0) * head;                                  // a cove in the reveal lights the niche from its edge
      s *= 1.0 - 0.50 * ss(-9.0, -1.0, dd) * ss(0.2, -0.6, d.x / hw);            // the reveal throws a shadow on the lit side
    } else if (dd < 15.0) {                                                         // a flat moulding frames the niche
      s = 0.90 + 0.05 * n21(q * 0.03); hl = 0.05 * ss(0.5, -0.9, d.x / hw) * ss(15.0, 4.0, dd);
      s *= 1.0 - 0.40 * ss(13.0, 15.0, dd);
    } else s *= 1.0 - 0.26 * exp(-(dd - 15.0) / 18.0) * (0.55 + 0.45 * ss(-0.6, 0.6, d.x / hw));
    brass = ss(2.3, 0.9, abs(dd - 1.5));
  }
  if (medal) {
    vec2 d = q - vec2(cx, uBallY); float r = length(d);
    float R1 = uBallR + 30.0, R2 = uBallR + 150.0;
    if (r < R2) {
      const float N = 60.0;
      float u = atan(d.y, d.x) / (2.0 * PI) * N, id = floor(u), f = u - id;
      float lon = step(0.5, fract(id * 0.5));                                     // every other ray stops short
      float re = lon > 0.5 ? R2 : R2 - 34.0;
      if (r > R1 && r < re) {
        s = (0.46 + 0.54 * pow(sin(f * PI), 0.8)) * (0.30 + 0.70 * ss(0.0, 0.10, f) * ss(1.0, 0.90, f));
        s *= 0.90 + 0.16 * (-d.y / r) + 0.06 * h11(id + 9.0);                     // rays facing up take more light
        hl = pow(max(sin((f - 0.2) * PI), 0.0), 14.0) * 0.14 * ss(0.2, 0.9, -d.y / r + 0.5);
        s *= 1.0 - 0.25 * ss(R1 + 26.0, R1, r);                                   // the ball's shadow at the hub
      } else if (r <= R1) { s = 0.40; hl = 0.0; }
      else { s = 0.62 + 0.05 * n21(q * 0.03); hl = 0.0; }
      brass = 0.0;
    } else {
      float sh = exp(-(r - R2) / 20.0) * (0.55 + 0.45 * d.y / r);                 // the medallion stands proud of the wall
      s *= 1.0 - 0.34 * sh; brass *= ss(R2 + 2.0, R2 + 4.0, r);
    }
    brass = max(brass, max(ss(2.6, 1.0, abs(r - R2)), ss(1.8, 0.7, abs(r - R1))));
  }
  if (abs(uWallVar - 4.0) < 0.5) {
    const float BW = 270.0;
    float u = (x + BW * 0.5) / BW, f = (u - floor(u)) * BW, e = min(f, BW - f);
    slot = ss(4.2, 2.6, e);
    lum = 0.90 + 0.75 * exp(-e / 22.0) + 0.16 * exp(-e / 85.0);
  }
  if (bays || abs(uWallVar - 2.0) < 0.5) {
    const float CY = 84.0;                                                       // cornice: soffit, cove, fascia, a brass bead
    if (q.y < CY) {
      float m = q.y < 30.0 ? 0.50 : q.y < 60.0 ? mix(0.62, 0.98, (q.y - 30.0) / 30.0) : 0.86;
      s = m * (0.97 + 0.05 * n21(vec2(q.x * 0.02, q.y * 0.3))); hl = 0.0; lum = 1.0;
      s *= 1.0 - 0.45 * ss(1.6, 0.4, abs(q.y - 60.0));
      brass = ss(1.8, 0.7, abs(q.y - (CY - 5.0)));
    } else { s *= 1.0 - 0.42 * exp(-(q.y - CY) / 24.0); brass *= ss(CY, CY + 2.0, q.y); }
  }
  vec3 c = g * (s * lum + hl) * k + washAt(q) * 0.10 * s;
  vec3 br = lin(cTrim) * (0.16 + 1.25 * dot(g, vec3(0.33))) * k * (0.85 + 0.30 * n21(vec2(q.x * 0.05, q.y * 0.012)));
  c = mix(c, br, brass);
  c = mix(c, lin(cWash1) * k * 1.25, slot);
  return wallFinish(c, q);
}
// style 3: lacquered panels with an arched brass inlay; warm light in the coves between panels
vec3 wallPanel(vec2 q) {
  const float PW = 216.0;
  float u = (q.x - uRes.x * 0.5) / PW + 0.5, id = floor(u), f = u - id;
  float x = (f - 0.5) * PW, ex = PW * 0.5 - abs(x);                    // px from the cove
  float slot = ss(5.5, 3.5, ex);
  float spill = exp(-ex / 22.0) * 0.60 + exp(-ex / 80.0) * 0.16;
  float lac = 0.82 + 0.22 * n21(vec2(q.x * 0.012 + id * 7.3, q.y * 0.0035)) + 0.05 * n21(q * 0.6);
  float sheen = pow(max(1.0 - abs(f - 0.36) * 3.0, 0.0), 3.0);
  float ri = PW * 0.5 - 30.0;                                          // the inlay: a frame with a round head
  float dd = q.y < uArchY ? length(vec2(x, q.y - uArchY)) - ri : abs(x) - ri;
  float brass = ss(1.9, 0.7, abs(dd));
  float field = ss(0.0, -3.0, dd);                                     // inside the inlay the lacquer is a shade lighter
  float k = (0.78 + 0.22 * uEnergy) * uWallK;
  vec3 cove = lin(cWash1) * k;
  vec3 amb = vec3(0.050, 0.052, 0.058) * uWallK + washAt(q) * 0.55;
  vec3 c = lin(cWall) * lac * (1.0 + 0.22 * field) * (amb * 3.0 + cove * spill * 1.5);
  c += lin(cWall) * sheen * 0.05 * uWallK + cove * sheen * 0.012;
  c = mix(c, lin(cTrim) * (0.10 * uWallK + dot(cove, vec3(0.33)) * (0.35 + spill * 1.6) + washAt(q) * 0.5), brass);
  c = mix(c, cove * 0.82, slot);
  return wallFinish(c, q);
}
vec3 wallCol(vec2 q) {
  if (uWallStyle > 2.5) return wallPanel(q);
  if (uWallStyle > 1.5) return uWallVar > 0.5 ? wallFluteX(q) : wallFlute(q);
  if (uWallStyle > 0.5) return wallArch(q);
  return wallCurtain(q);
}
// what a mirror facet sees: a dark room, the two washes, a warm key, the lit floor below
vec3 envBall(vec3 r) {
  vec3 c = mix(vec3(0.012, 0.008, 0.018), lin(cWall) * 0.16, ss(-0.2, 0.9, r.z));
  c += vec3(0.030, 0.022, 0.045) * ss(-0.1, 0.9, r.y);                             // the dim ceiling
  c += (lin(cTileA) + lin(cTileB) + lin(cTileC)) * 0.035 * ss(0.05, -0.8, r.y);
  c += lin(cWash1) * 2.6 * pow(max(dot(r, normalize(vec3(-0.62, 0.34, 0.70))), 0.0), 26.0);
  c += lin(cWash2) * 2.4 * pow(max(dot(r, normalize(vec3(0.66, 0.22, 0.72))), 0.0), 26.0);
  c += vec3(1.0, 0.86, 0.70) * 1.5 * pow(max(dot(r, normalize(vec3(0.10, 0.82, 0.56))), 0.0), 34.0);
  return c;
}
vec4 ballCol(vec2 q) {
  vec2 bc = vec2(uRes.x * 0.5, uBallY);
  vec2 d = (q - bc) / uBallR; float r2 = dot(d, d);
  if (r2 >= 1.0) return vec4(0.0);
  vec3 n = vec3(d.x, -d.y, sqrt(1.0 - r2));
  float ang = uT * 0.30, ca = cos(ang), sa = sin(ang);
  vec3 nr = vec3(ca * n.x + sa * n.z, n.y, -sa * n.x + ca * n.z);        // into the ball's own frame
  const float NB = 17.0;
  float lat = asin(clamp(nr.y, -1.0, 1.0)), dl = PI / NB;
  float bi = floor(lat / dl + 0.5), latc = bi * dl;
  float cnt = max(floor(2.0 * NB * cos(latc) + 0.5), 5.0), dn = 2.0 * PI / cnt;
  float lon = atan(nr.x, nr.z), li = floor(lon / dn + 0.5), lonc = li * dn;
  float fu = (lat - latc) / dl, fv = (lon - lonc) / dn;
  float px = 1.6 / (uBallR * max(n.z, 0.12) * dl);                       // one pixel in facet units
  float tile = ss(0.5, 0.5 - 0.07 - px, abs(fu)) * ss(0.5, 0.5 - 0.07 - px, abs(fv));
  vec2 hh = h22(vec2(bi, li) + 3.1) - 0.5;
  vec3 fn = normalize(vec3(cos(latc) * sin(lonc), sin(latc), cos(latc) * cos(lonc)) + vec3(hh.x, hh.y, 0.0) * 0.09);
  vec3 fw = vec3(ca * fn.x - sa * fn.z, fn.y, sa * fn.x + ca * fn.z);    // back to view space
  vec3 env = envBall(reflect(vec3(0.0, 0.0, -1.0), fw));
  vec3 c = env * tile * (0.85 + 0.15 * h21(vec2(bi, li))) + vec3(0.0035, 0.0025, 0.0045);
  c *= 0.45 + 0.55 * ss(0.0, 0.75, n.z);                                 // the rim turns away
  return vec4(c, ss(1.0, 1.0 - 3.0 / uBallR, sqrt(r2)));
}

void main() {
  vec2 p = vec2(v.x * uRes.x, (1.0 - v.y) * uRes.y) + uJit;
  float cx = uRes.x * 0.5, by = baseY();
  vec3 c;
  if (p.y < by) {
    c = wallCol(p);
    if (uBall > 0.5) {
      float rod = ss(2.6, 1.4, abs(p.x - cx)) * step(p.y, uBallY - uBallR + 6.0);
      c = mix(c, vec3(0.012, 0.010, 0.016) + washAt(p) * 0.02, rod);
      vec4 b = ballCol(p);
      c = mix(c, b.rgb, b.a);
    }
  } else {
    float dy = max(p.y - uHZ, 0.35);
    float depth = uF / dy;
    float X = (p.x - cx) / dy + uCamX;
    vec2 T = vec2(X, depth + uCamZ * 0.25 * TS) / TS;
    vec2 id = floor(T), f = fract(T), fw = fwidth(T);
    float e = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
    float aa = max(fw.x, fw.y);
    float glass = ss(0.030 - aa, 0.030 + aa, e);                         // 0 on the metal frame between tiles
    // each tile runs its own 4- or 8-beat cycle, so about one tile in six changes on a beat; a change fades in over a third of a beat
    float per = h21(id + 1.3) < 0.55 ? 4.0 : 8.0;
    float bt = uCamZ + floor(h21(id + 7.7) * per);
    float seq = floor(bt / per), since = (bt / per - seq) * per;
    float k = ss(0.0, 0.34, since);
    vec3 col = mix(tilePal(h21(id + (seq - 1.0) * 0.371 + 11.0)), tilePal(h21(id + seq * 0.371 + 11.0)), k);
    float bri = mix(pow(h21(id + (seq - 1.0) * 1.7 + 5.0), 2.2), pow(h21(id + seq * 1.7 + 5.0), 2.2), k);
    bri = 0.05 + 0.95 * bri;
    float inner = 0.42 + 0.58 * ss(0.0, 0.40, e);                        // frosted glass: brighter over the lamp
    inner += 0.22 * ss(0.075 + aa, 0.060, e) * ss(0.030, 0.045 + aa, e) * fine0(aa);   // a bevel catches the light at the rim
    float tex = 0.93 + 0.14 * n21(T * 7.0) * clamp(1.0 - aa * 6.0, 0.0, 1.0);
    vec3 emis = col * bri * inner * tex * (0.55 + 0.45 * uEnergy) * (1.0 + 0.16 * uKick);
    float fine = 1.0 - ss(0.22, 0.55, aa);                               // far away the tiles blend into an even glow
    vec3 avg = (lin(cTileA) + lin(cTileB) + lin(cTileC) + lin(cTileD)) * 0.25 * 0.30 * (0.55 + 0.45 * uEnergy);
    emis = mix(avg, emis * mix(1.0, glass, fine), fine);
    float sinT = 1.0 / length(vec3(X - uCamX, 1.0, depth));
    float fres = 0.03 + 0.97 * pow(1.0 - sinT, 5.0);
    vec3 refl = wallCol(vec2(p.x, 2.0 * by - p.y));                      // the curtain mirrored in the gloss
    c = lin(cGround) + emis * 0.62 * uFloorK + refl * fres * 0.75;
    c *= mix(0.42, 1.0, ss(1.0, 2.4, depth));                            // the tiles right under the camera sit back
    c = mix(c, lin(cHaze) * 0.10, 1.0 - exp(-depth * 0.085));
    c += lin(cHaze) * exp(-(p.y - by) / 70.0) * 0.050 * (0.7 + 0.5 * uEnergy);
  }
  c = max(c, 0.0);
  if (any(isnan(c)) || any(isinf(c))) c = vec3(0.0, 40.0, 0.0);
  o = vec4(c * uWgt, uWgt);
}`;

// ---------- episode 3 scene: Drum & Bass. Flat 2D/ray-plane drawing, no textures. ----------
const DNB_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform vec2 uRes, uJit;
uniform float uT, uCamZ, uCamX, uKick, uEnergy, uHZ, uF, uWgt, uStyle;
uniform vec3 cWall, cLamp, cAccent, cHaze, cGround;
${COMMON}
const float PI = 3.14159265;

// ---- style 0: underpass. Camera at the origin, floor y=-1, ceiling y=CE, walls x=+-WX; lamps run across the ceiling every LS.
const float CE = 1.30, WX = 1.60, LS = 2.0;
float lampGlow(float z, float h) {            // light a point gets from the row of lamps, h = its distance below the ceiling
  float d = abs(fract(z / LS + 0.5) - 0.5) * LS;
  float a = h * h / (d * d + h * h);          // nearest lamp
  float d2 = LS - d;
  return a * a + 0.5 * pow(h * h / (d2 * d2 + h * h), 2.0);
}
float lampBar(float z, float x, float w) {    // the lamp itself seen on the ceiling: a strip across, w = half-width in z
  float d = abs(fract(z / LS + 0.5) - 0.5) * LS;
  return ss(w, w * 0.45, d) * ss(1.18, 1.10, abs(x));
}
vec3 tunnel(vec2 p, float fx) {            // fx = 1: the corrected floor (soft mirror, no centre line) and a low accent strip
  float cx = uRes.x * 0.5;
  vec3 rd = vec3((p.x - cx) / uF, (uHZ - p.y) / uF, 1.0);
  float travel = uCamZ * 1.0;
  float k = 0.78 + 0.22 * uEnergy;
  vec3 lamp = lin(cLamp) * k, acc = lin(cAccent) * k, base = lin(cWall);
  float tc = rd.y > 1e-4 ? CE / rd.y : 1e5, tf = rd.y < -1e-4 ? -1.0 / rd.y : 1e5;
  float tw = abs(rd.x) > 1e-4 ? (WX - sign(rd.x) * uCamX) / abs(rd.x) : 1e5;
  float t = min(min(tc, tf), tw);
  vec3 q = rd * t; float z = q.z + travel;
  float aw = fwidth(z) + 1e-4;
  vec3 c;
  if (t == tc) {                                                         // ceiling: board-marked concrete, lamps, a service duct each side
    float board = 0.88 + 0.12 * n21(vec2(q.x * 7.0, z * 0.6));
    c = base * board * (0.045 + 1.10 * lampGlow(z, 0.30) * lamp);
    float bar = lampBar(z, q.x, 0.055 + aw);
    c = mix(c, lamp * 1.9, bar);
    float duct = ss(0.07, 0.05, abs(abs(q.x) - 1.36));
    c = mix(c, base * 0.05 + lamp * 0.03 * lampGlow(z, 0.3), duct);
  } else if (t == tf) {                                                  // floor: wet asphalt, mirrors the lamps, a worn centre line
    float rough = 0.55 + 0.45 * n21(vec2(q.x * 5.0, z * 1.5));
    c = lin(cGround) + base * 0.16 * (0.25 + lampGlow(z, CE + 1.0)) * lamp * rough;
    vec3 r = vec3(rd.x, -rd.y, rd.z);                                    // the mirror ray, up to the ceiling
    float t2 = (CE + 1.0) / r.y; vec3 q2 = q + r * t2;
    float fres = 0.04 + 0.96 * pow(1.0 - min(-rd.y / length(rd), 1.0), 5.0);
    float bar = lampBar(q2.z + travel, q2.x * 0.92, 0.13 + aw * 2.0);
    float pool = (0.35 + 0.65 * pow(0.5 + 0.5 * cos((q2.z + travel) * 2.0 * PI / LS), 2.0)) * ss(1.45, 0.50, abs(q2.x));
    c += lamp * mix(bar * 1.3, pool * 0.40, fx) * fres * rough;
    float line = ss(0.030 + fwidth(q.x), 0.018, abs(q.x)) * step(0.35, fract(z * 0.25)) * (1.0 - fx);
    c += base * 0.30 * line * lampGlow(z, CE + 1.0);
    float wr = ss(0.02 + fwidth(q.x), 0.0, abs(abs(q2.x) - WX)) ;        // the wall strip mirrored at the kerb
    c += acc * 0.10 * fres * wr;
  } else {                                                               // walls: cast panels with joints, a dado, one thin strip of light
    float y = q.y;
    float joint = ss(0.012 + aw, 0.004, abs(fract(z / 1.0 + 0.5) - 0.5));
    float panel = 0.86 + 0.14 * n21(vec2(floor(z), floor(y * 1.2) + 3.0)) ;
    float lit = lampGlow(z, CE - y + 0.05);
    c = base * panel * (0.040 + 0.95 * lit * lamp);
    c *= 1.0 - 0.6 * joint;
    float dado = ss(-0.38, -0.42, y);
    c = mix(c, c * 0.45, dado);
    float sy = fwidth(y) + 1e-4, y0 = mix(0.02, -0.55, fx);
    float strip = ss(0.022 + sy, 0.010, abs(y - y0));
    c += acc * (0.10 * exp(-abs(y - y0) * 9.0));                       // its spill on the concrete
    c = mix(c, acc * 1.5, strip);
  }
  float fog = 1.0 - exp(-t * 0.050);
  vec3 far = lin(cHaze) * (0.34 + 0.10 * uEnergy);
  c = mix(c, far, fog);
  return c;
}

// ---- style 1: light wall. A steel back wall WALLZ away, a truss frame with upright tubes, a polished floor.
const float WALLZ = 7.5;
float baseY() { return uHZ + uF / WALLZ; }
float tubeLevel(float i) {                     // how bright tube i is: two slow waves crossing, never fully dark
  float a = 0.5 + 0.5 * sin(i * 0.42 - uT * 0.55), b = 0.5 + 0.5 * sin(i * 0.17 + uT * 0.31 + 1.7);
  return 0.16 + 0.84 * pow(a * 0.6 + b * 0.4, 1.6);
}
vec3 lightWall(vec2 q, float soft) {           // soft > 0: the floor's blurred mirror of it
  float cx = uRes.x * 0.5, by = baseY();
  float k = 0.75 + 0.25 * uEnergy;
  vec3 lamp = lin(cLamp) * k, base = lin(cWall);
  const float SP = 90.0;
  float u = (q.x - cx) / SP, i = floor(u + 0.5), fx = (u - i) * SP;
  float top = 96.0, bot = by - 54.0;
  float inY = ss(top - 2.0 - soft, top + 2.0 + soft, q.y) * ss(bot + 2.0 + soft, bot - 2.0 - soft, q.y);
  // glow on the steel: the three nearest tubes
  float glow = 0.0;
  for (int j = -2; j <= 2; j++) { float dx = fx - float(j) * SP; glow += tubeLevel(i + float(j)) * exp(-dx * dx / (2.0 * 34.0 * 34.0)); }
  float flute = 0.80 + 0.20 * cos(q.x * 2.0 * PI / 15.0);                // corrugated sheet
  float seam = 1.0 - 0.35 * ss(2.5, 0.8, abs(fract(q.y / 236.0 + 0.2) - 0.5) * 236.0);
  vec3 c = base * flute * seam * (0.040 + 0.55 * glow * inY * lamp + 0.10 * glow * lamp);
  // truss: two rails and uprights between every fourth tube, dark against the glow
  float rail = max(ss(7.0 + soft, 5.0, abs(q.y - (top - 26.0))), ss(7.0 + soft, 5.0, abs(q.y - (bot + 26.0))));
  float post = ss(5.0 + soft, 3.5, abs((fract(u / 4.0 + 0.125) - 0.5) * 4.0 * SP)) * ss(top - 34.0, top - 30.0, q.y) * ss(bot + 34.0, bot + 30.0, q.y);
  c = mix(c, vec3(0.006, 0.007, 0.008) + lamp * 0.012 * glow, max(rail, post));
  float tube = ss(5.0 + soft, 2.6, abs(fx)) * inY;
  c = mix(c, mix(lin(cAccent), lamp, 0.35) * (0.25 + 1.75 * tubeLevel(i)) * k, tube);
  c += lin(cHaze) * 0.030 * glow * ss(by, by - 420.0, q.y) * ss(0.0, 300.0, q.y);
  return c;
}
vec3 warehouse(vec2 p) {
  float cx = uRes.x * 0.5, by = baseY();
  if (p.y < by) return lightWall(p, 0.0);
  float dy = max(p.y - uHZ, 0.35), depth = uF / dy, X = (p.x - cx) / dy + uCamX;
  vec2 T = vec2(X, depth) / 0.9; vec2 f = fract(T), fw = fwidth(T);
  float joint = max(ss(0.012 + fw.x, 0.004, min(f.x, 1.0 - f.x)), ss(0.012 + fw.y, 0.004, min(f.y, 1.0 - f.y))) * (1.0 - ss(0.15, 0.5, max(fw.x, fw.y)));
  float sinT = 1.0 / length(vec3(X - uCamX, 1.0, depth));
  float fres = 0.05 + 0.95 * pow(1.0 - sinT, 5.0);
  float my = 2.0 * by - p.y;
  vec3 refl = (lightWall(vec2(p.x, my), 3.0) + lightWall(vec2(p.x - 7.0, my - 9.0), 6.0) + lightWall(vec2(p.x + 7.0, my + 9.0), 6.0)) / 3.0;
  float wear = 0.75 + 0.25 * n21(vec2(X * 3.0, depth * 3.0));
  vec3 c = lin(cGround) + refl * fres * 0.85 * wear;
  c *= 1.0 - 0.5 * joint;
  c = mix(c, lin(cHaze) * 0.06, 1.0 - exp(-depth * 0.07));
  return c;
}

// ---- style 2: dish array at dusk. Sky gradient, thin cloud bands, a far ridge, three dishes in silhouette, a wet flat.
float sdSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)); }
// one dish, foot at b, size s (pixels per unit), bowl turned by ang. x: silhouette cover, y: rim light
vec2 dish(vec2 q, vec2 b, float s, float ang) {
  vec2 d = (q - b) / s; d.y = -d.y;                                      // y up, foot at the origin
  float px = 1.2 / s;
  float ped = ss(px, 0.0, max(abs(d.x) - mix(0.085, 0.045, clamp(d.y / 0.62, 0.0, 1.0)), max(-d.y, d.y - 0.62)));
  float foot = ss(px, 0.0, max(abs(d.x) - 0.16, abs(d.y - 0.012) - 0.012));
  vec2 c0 = vec2(0.0, 0.66);
  float ca = cos(ang), sa = sin(ang);
  vec2 e = d - c0; vec2 uvw = vec2(ca * e.x - sa * e.y, sa * e.x + ca * e.y);   // u across the bowl, w along its axis
  const float R = 0.50, K = 0.62;
  float par = K * uvw.x * uvw.x;
  float bowl = ss(px, 0.0, max(par - uvw.y - 0.02, max(uvw.y - K * R * R, abs(uvw.x) - R)));
  float fz = K * R * R + 0.30;                                            // the feed, held by two struts from the rim
  float strut = ss(0.010 + px, 0.010, min(sdSeg(uvw, vec2(-R, K * R * R), vec2(0.0, fz)), sdSeg(uvw, vec2(R, K * R * R), vec2(0.0, fz))));
  float feed = ss(0.035 + px, 0.035, length(uvw - vec2(0.0, fz)));
  float yoke = ss(px, 0.0, max(abs(uvw.x) - 0.10, abs(uvw.y + 0.05) - 0.07));
  float cover = max(max(ped, foot), max(max(bowl, yoke), max(strut, feed)));
  float back = ss(0.016 + px, 0.004, abs(par - uvw.y - 0.02)) * step(abs(uvw.x), R) ;   // the bowl's back edge catches the horizon
  float rim = back * ss(-0.6, 0.6, -uvw.x * sa + 0.2) + 0.35 * ss(0.012 + px, 0.0, abs(abs(d.x) - mix(0.085, 0.045, clamp(d.y / 0.62, 0.0, 1.0)))) * step(0.0, d.y) * step(d.y, 0.62) * step(0.0, d.x);
  return vec2(cover, rim * cover);
}
vec3 duskSky(vec2 p) {
  float h = clamp((uHZ - p.y) / uHZ, -0.2, 1.2);
  vec3 c = skyGrad(max(h, 0.0));
  float glow = exp(-max(h, 0.0) * 9.0);
  c += lin(cLamp) * 0.20 * glow * (1.0 + 0.05 * uKick);
  // thin cloud bands, lit from below near the horizon
  float n = fbm(vec2(p.x * 0.0016 + uT * 0.004, p.y * 0.011 + 3.0));
  float band = ss(0.50, 0.72, n) * ss(0.02, 0.22, h) * ss(0.95, 0.45, h);
  c = mix(c, mix(lin(cHaze) * 0.75, lin(cSkyTop) * 0.5, ss(0.10, 0.60, h)), band * 0.55);
  return c;
}
vec3 dusk(vec2 p) {
  float cx = uRes.x * 0.5;
  vec3 dark = lin(cWall);
  if (p.y < uHZ) {
    vec3 c = duskSky(p);
    float h = uHZ - p.y;
    float r1 = 20.0 + 46.0 * ridge(p.x / 520.0 + 4.0);                   // far ridge, hazed
    c = mix(c, mix(dark, lin(cHaze) * 0.55, 0.55), ss(r1 + 1.5, r1 - 1.5, h));
    vec2 d3 = dish(p, vec2(cx - 372.0, uHZ + 2.0), 230.0, 0.55);         // far, small
    vec2 d2 = dish(p, vec2(cx - 40.0, uHZ + 4.0), 360.0, 0.55);
    vec2 d1 = dish(p, vec2(cx + 310.0, uHZ + 10.0), 640.0, 0.55);        // near, tall: its bowl stands above the lanes
    c = mix(c, mix(dark, lin(cHaze) * 0.5, 0.30), d3.x); c += lin(cLamp) * 0.25 * d3.y;
    c = mix(c, mix(dark, lin(cHaze) * 0.5, 0.14), d2.x); c += lin(cLamp) * 0.40 * d2.y;
    c = mix(c, dark, d1.x); c += lin(cLamp) * 0.60 * d1.y;
    float bl = step(0.5, fract(uT * 0.5)) ;                              // one warning light on the near feed, slow
    return c;
  }
  float dy = max(p.y - uHZ, 0.35), depth = uF / dy, X = (p.x - cx) / dy + uCamX;
  float sinT = 1.0 / length(vec3(X - uCamX, 1.0, depth));
  float fres = 0.05 + 0.95 * pow(1.0 - sinT, 5.0);
  vec2 m = vec2(p.x + 5.0 * sin(depth * 9.0 + X * 4.0) * ss(6.0, 1.0, depth), 2.0 * uHZ - p.y);
  vec3 refl = duskSky(m);
  vec2 dd = dish(m, vec2(cx + 310.0, uHZ + 10.0), 640.0, 0.55);
  refl = mix(refl, lin(cWall), dd.x);
  float wet = 0.45 + 0.55 * ss(0.42, 0.62, n21(vec2(X * 1.3, depth * 0.9)));   // standing water in patches
  vec3 c = lin(cGround) * (1.0 + 2.0 * exp(-depth * 0.12)) + refl * fres * 0.9 * wet;
  // a service track to the array: two rails catching the sky
  float aa = fwidth(X) + 1e-4;
  float rail = ss(0.012 + aa, 0.004, abs(abs(X) - 0.20));
  c += lin(cAccent) * 0.10 * rail * ss(40.0, 3.0, depth);
  float tie = ss(0.06 + fwidth(depth), 0.02, abs(fract(depth * 2.0) - 0.5)) * step(abs(X), 0.27) * ss(8.0, 2.0, depth);
  c = mix(c, c * 0.55, tie);
  c = mix(c, lin(cHaze) * 0.30, (1.0 - exp(-depth * 0.045)) * 0.8);
  return c;
}

// ---- styles 4-6: second round of the underpass. One family of lines per surface, nothing bright on the centre axis,
// the accent strip below eye level so it runs to the vanishing point as a diagonal.
const float KX = 1.22, KH = 0.13;             // where the raised walkway starts, and its height
vec3 hazeMix(vec3 c, float t) { return mix(c, lin(cHaze) * (0.34 + 0.10 * uEnergy), 1.0 - exp(-t * 0.050)); }
float seg(float z, float per, float on) {     // 1 inside the lit part of a row of fixtures: per = spacing, on = lit fraction
  float f = fract(z / per), a = fwidth(z) / per + 1e-3;
  return ss(0.0, a, f) * ss(on + a, on, f);
}
float band(float x, float c, float w, float a) { return ss(w + a, w, abs(x - c)); }
float boards(float x, float z) { return 0.82 + 0.10 * n21(vec2(x * 6.0, z * 0.5)) + 0.16 * (fbm(vec2(x * 1.3, z * 0.45)) - 0.5); }
float asphalt(float x, float z) { return 0.62 + 0.30 * fbm(vec2(x * 2.2, z * 1.1)) + 0.14 * n21(vec2(x * 9.0, z * 4.0)); }
float fresnel(vec3 rd) { return 0.04 + 0.96 * pow(1.0 - min(-rd.y / length(rd), 1.0), 5.0); }

// style 4: box section, a recessed light channel in each top corner, ceiling beams, a wet road that mirrors the two channels
vec3 cove(vec2 p) {
  vec3 rd = vec3((p.x - uRes.x * 0.5) / uF, (uHZ - p.y) / uF, 1.0);
  float travel = uCamZ, k = 0.78 + 0.22 * uEnergy;
  vec3 lamp = lin(cLamp) * k, acc = lin(cAccent) * k, base = lin(cWall);
  float sx = rd.x < 0.0 ? -1.0 : 1.0, ax = max(abs(rd.x), 1e-5);
  float tw = (WX - sx * uCamX) / ax, tk = (KX - sx * uCamX) / ax;
  float t; int id;                                                       // 0 ceiling, 1 wall, 2 road, 3 kerb face, 4 walkway
  if (rd.y > 0.0) { float tc = CE / max(rd.y, 1e-5); if (tc < tw) { t = tc; id = 0; } else { t = tw; id = 1; } }
  else {
    float ry = max(-rd.y, 1e-5), tf = 1.0 / ry, tp = (1.0 - KH) / ry;
    if (tf <= tk) { t = tf; id = 2; }
    else if (tk * ry > 1.0 - KH) { t = tk; id = 3; }
    else if (tp < tw) { t = tp; id = 4; }
    else { t = tw; id = 1; }
  }
  vec3 q = vec3(uCamX, 0.0, 0.0) + rd * t; float z = q.z + travel, X = abs(q.x);
  float az = fwidth(z) + 1e-4, axw = fwidth(q.x) + 1e-4;
  float dz = abs(fract(z / 2.0 + 0.5) - 0.5) * 2.0;                      // distance to the nearest beam (one every 2)
  float lit = seg(z - 0.17, 2.0, 0.83);                                  // fixtures run between the beams
  float gz = 0.78 + 0.22 * ss(0.15, 0.9, dz);
  vec3 c;
  if (id == 0) {
    float d = max(1.28 - X, 0.0), il = 1.0 / (1.0 + d * d * 7.0);
    c = base * boards(q.x, z) * (0.035 + 0.85 * il * gz) * lamp;
    // fair-faced concrete: formwork sheets 0.64 wide (no seam on the centre axis), two rows of tie holes per sheet
    float sxm = abs(fract(q.x / 0.64) - 0.5) * 0.64;
    c *= 1.0 - 0.22 * ss(0.007 + axw, 0.002, sxm);
    float hole = ss(0.024 + axw, 0.013, length(vec2(abs(sxm - 0.16), abs(fract(z / 0.5) - 0.5) * 0.5)));
    c *= 1.0 - 0.42 * hole * ss(0.30, 0.36, dz);
    // beams with depth: the face towards the camera catches the channels' light, the soffit is dark, a soft shadow behind
    float sz = (fract(z / 2.0 + 0.5) - 0.5) * 2.0;
    float soffit = ss(0.15 + az, 0.14, abs(sz));
    float face = ss(-0.25 - az, -0.24, sz) * ss(-0.14, -0.15 - az, sz);
    c = mix(c, base * lamp * (0.05 + 0.50 * il), face);
    c = mix(c, base * lamp * (0.012 + 0.10 * il), soffit);
    c *= 1.0 - 0.35 * ss(0.34, 0.15, sz) * step(0.15, sz);
    float ch = ss(1.28 - axw, 1.30, X) * ss(1.50 + axw, 1.48, X);
    c = mix(c, lamp * (0.12 + 1.78 * lit), ch);
    c = mix(c, base * 0.015, band(X, 1.265, 0.012, axw));
  } else if (id == 1) {
    float y = q.y, ay = fwidth(y) + 1e-4;
    float il = 1.0 / (1.0 + pow((CE - y) / 0.85, 2.0));
    float clad = ss(0.80 + ay, 0.78, y);                                 // enamel panels below, bare concrete above
    float pj = max(ss(0.012 + az, 0.004, abs(fract(z + 0.5) - 0.5)), ss(0.010 + ay, 0.003, abs(y - 0.14)));
    float tone = 0.88 + 0.12 * h21(vec2(floor(z), step(0.14, y)));
    vec3 raw = base * boards(y * 2.0, z) * 0.55;
    vec3 pan = base * tone * (0.92 + 0.08 * n21(vec2(z * 0.7, y * 3.0)));
    c = mix(raw, pan, clad) * (0.035 + 0.90 * il * gz) * lamp;
    c *= 1.0 - 0.55 * pj * clad;
    c += lamp * 0.035 * gz * clad * ss(-0.2, 0.78, y);
    float fixd = ss(0.016 + az, 0.008, length(vec2(abs(abs(fract(z + 0.5) - 0.5) - 0.07), abs(abs(y - 0.14) - 0.07))));
    c *= 1.0 - 0.5 * fixd;
    c = mix(c, c * 0.3, band(y, 0.80, 0.014, ay));
    c *= 0.50 + 0.50 * ss(-0.87, -0.66, y);
    c += acc * 0.09 * exp(-abs(y + 0.55) * 8.0);
    c = mix(c, acc * 1.5, band(y, -0.55, 0.012, ay));
  } else if (id == 2) {
    float rough = asphalt(q.x, z);
    float il = 0.30 + 0.70 * ss(0.1, 1.2, X);
    c = lin(cGround) + base * 0.15 * il * gz * rough * lamp;
    float track = band(X, 0.55, 0.16, 0.14);                             // wheel paths, worn smoother
    vec3 r = vec3(rd.x, -rd.y, rd.z); vec3 q2 = q + r * ((CE + 1.0) / r.y);
    float xr = abs(q2.x);
    float m = ss(0.55, 1.40, xr) * ss(2.60, 1.40, xr) * (0.80 + 0.20 * cos((q2.z + travel) * PI));
    c += lamp * m * fresnel(rd) * 0.34 * rough * (0.75 + 0.5 * track);
    c *= 0.55 + 0.45 * ss(KX, KX - 0.16, X);
  } else if (id == 3) {
    c = base * lamp * 0.07 * gz;
    c += base * lamp * 0.10 * gz * band(q.y, -(1.0 - KH), 0.014, fwidth(q.y) + 1e-4);
  } else {
    c = base * boards(q.x * 2.0, z) * lamp * 0.15 * gz * (0.55 + 0.45 * ss(KX, WX, X));
    c += acc * 0.05 * exp(-(WX - X) * 7.0);
  }
  return hazeMix(c, t);
}

// style 5: bored tube. Precast lining rings with staggered segments and bolt pockets, two rows of fixtures up in the arch, a dry road
const float TR = 1.85, TY = -0.10, RING = 1.2, SEGA = 0.62832;
vec3 tube(vec2 p) {
  vec3 rd = vec3((p.x - uRes.x * 0.5) / uF, (uHZ - p.y) / uF, 1.0);
  float travel = uCamZ, k = 0.78 + 0.22 * uEnergy;
  vec3 lamp = lin(cLamp) * k, acc = lin(cAccent) * k, base = lin(cWall);
  float sx = rd.x < 0.0 ? -1.0 : 1.0, ax = max(abs(rd.x), 1e-5);
  float qa = dot(rd.xy, rd.xy), qb = 2.0 * (uCamX * rd.x - TY * rd.y), qc = uCamX * uCamX + TY * TY - TR * TR;
  float ta = qa > 1e-9 ? (-qb + sqrt(max(qb * qb - 4.0 * qa * qc, 0.0))) / (2.0 * qa) : 1e5;
  float tk = (KX - sx * uCamX) / ax;
  float t = ta; int id = 1;                                              // 1 lining, 2 road, 3 kerb face, 4 walkway
  if (rd.y < 0.0) {
    float ry = max(-rd.y, 1e-5), tf = 1.0 / ry, tp = (1.0 - KH) / ry;
    if (tf <= tk) { t = tf; id = 2; }
    else if (tk < ta && tk * ry > 1.0 - KH) { t = tk; id = 3; }
    else if (tp < ta) { t = tp; id = 4; }
  }
  vec3 q = vec3(uCamX, 0.0, 0.0) + rd * t; float z = q.z + travel, X = abs(q.x);
  float az = fwidth(z) + 1e-4;
  float lit = seg(z - 0.36, 2.4, 0.70);
  float dz = abs(fract((z - 0.36) / 2.4 - 0.35 + 0.5) - 0.5) * 2.4;       // distance from the middle of the nearest fixture
  float gz = 0.74 + 0.26 * ss(1.2, 0.3, dz);
  vec3 c;
  if (id == 1) {
    float th = atan(q.x, q.y - TY), ath = abs(th), ah = fwidth(th) + 1e-4;
    float ri = floor(z / RING), u = fract(z / RING);
    float sv = th / SEGA + 0.5 * mod(ri, 2.0), si = floor(sv), w = fract(sv);
    float pu = min(u, 1.0 - u), pw = min(w, 1.0 - w);
    float tone = 0.86 + 0.14 * h21(vec2(ri, si));
    float jr = ss(0.010 + az / RING, 0.003, pu), js = ss(0.012 + ah / SEGA, 0.004, pw);
    float pocket = ss(0.050, 0.036, abs(pu - 0.11)) * ss(0.060, 0.045, abs(pw - 0.17));
    float il = 1.0 / (1.0 + pow((ath - 0.62) / 0.46, 2.0));
    float stain = 0.86 + 0.34 * (fbm(vec2(th * 2.0, z * 0.35)) - 0.5);
    float paint = ss(1.16 - ah, 1.18, ath);                              // the lower lining is painted lighter
    c = base * tone * stain * (0.035 + 0.92 * il * gz) * lamp * (0.80 + 0.75 * paint);
    c *= 1.0 - 0.60 * max(jr, js);
    c *= 1.0 - 0.60 * pocket * (1.0 - paint * 0.5);
    float cab = max(band(ath, 1.10, 0.010, ah), band(ath, 1.05, 0.007, ah));   // cables above the paint line
    c = mix(c, c * 0.22, cab);
    float brk = ss(0.03 + az / RING, 0.015, pu) * ss(1.02 - ah, 1.03, ath) * ss(1.13 + ah, 1.12, ath);
    c = mix(c, c * 0.25, brk);
    float house = band(ath, 0.62, 0.052, ah), fx = band(ath, 0.62, 0.034, ah);
    c = mix(c, base * 0.012, house);
    c = mix(c, lamp * (0.10 + 1.80 * lit), fx);
    c += acc * 0.09 * exp(-abs(ath - 1.80) * 9.0);
    c = mix(c, acc * 1.5, band(ath, 1.80, 0.007, ah));
  } else if (id == 2) {
    float rough = asphalt(q.x, z);
    float il = 0.55 + 0.45 * ss(0.0, 1.1, X);
    float track = band(X, 0.55, 0.16, 0.16);
    c = lin(cGround) + base * 0.20 * il * gz * rough * (1.0 - 0.25 * track) * lamp;
    float edge = band(X, 1.06, 0.028, fwidth(q.x) + 1e-4);
    c += base * 0.20 * edge * il * gz * lamp * (0.5 + 0.5 * rough);
    c += lamp * fresnel(rd) * 0.10 * rough * ss(1.1, 0.3, abs(X - 0.55));
  } else if (id == 3) {
    c = base * lamp * 0.07 * gz;
    c += base * lamp * 0.10 * gz * band(q.y, -(1.0 - KH), 0.014, fwidth(q.y) + 1e-4);
  } else {
    c = base * boards(q.x * 2.0, z) * lamp * 0.17 * gz;
    c += acc * 0.05 * exp(-(1.68 - X) * 7.0);
  }
  return hazeMix(c, t);
}

// style 6: a columned hall. The camera runs down the nave; square light panels in two rows overhead, a lit aisle behind each row of columns
const float CX0 = 1.45, CX1 = 1.85, CD = 0.20, BAY = 2.0, BW = 3.60, SOF = 1.08;
vec3 hall(vec2 p) {
  vec3 rd = vec3((p.x - uRes.x * 0.5) / uF, (uHZ - p.y) / uF, 1.0);
  float travel = uCamZ, k = 0.78 + 0.22 * uEnergy;
  vec3 lamp = lin(cLamp) * k, acc = lin(cAccent) * k, base = lin(cWall);
  float sx = rd.x < 0.0 ? -1.0 : 1.0, ax = max(abs(rd.x), 1e-5);
  float tbw = (BW - sx * uCamX) / ax;
  float t; int id;                                                       // 0 nave ceiling, 1 back wall, 2 floor, 5 beam soffit, 6 beam face, 7 aisle ceiling, 8 column
  if (rd.y > 0.0) {
    float ry = max(rd.y, 1e-5), tc = CE / ry, ts = SOF / ry;
    float xs = abs(uCamX + rd.x * ts), xc = abs(uCamX + rd.x * tc);
    if (xs >= 1.40 && xs <= 1.90) { t = ts; id = 5; }
    else if (xs < 1.40 && xc < 1.40) { t = tc; id = 0; }
    else if (xs < 1.40) { t = (1.40 - sx * uCamX) / ax; id = 6; }
    else if (tc < tbw) { t = tc; id = 7; }
    else { t = tbw; id = 1; }
  } else {
    float tf = 1.0 / max(-rd.y, 1e-5);
    if (tf < tbw) { t = tf; id = 2; } else { t = tbw; id = 1; }
  }
  float tx0 = (CX0 - sx * uCamX) / ax, tx1 = (CX1 - sx * uCamX) / ax, front = 0.0;
  float z0 = floor(travel / BAY) * BAY - travel;
  for (int j = 0; j < 20; j++) {
    float zc = z0 + float(j) * BAY;
    float tn = max(tx0, zc - CD), tfar = min(tx1, zc + CD);
    if (tn < tfar && tn > 0.0 && tn < t) { t = tn; id = 8; front = tx0 > zc - CD ? 0.0 : 1.0; }
  }
  vec3 q = vec3(uCamX, 0.0, 0.0) + rd * t; float z = q.z + travel, X = abs(q.x);
  float az = fwidth(z) + 1e-4, axw = fwidth(q.x) + 1e-4;
  float dz = abs(fract(z / BAY + 0.5) - 0.5) * BAY;                      // distance to the nearest column line
  float gz = 0.70 + 0.30 * ss(0.2, 0.9, dz);
  vec3 c;
  if (id == 0) {
    float il = 0.55 + 0.45 * ss(1.4, 0.4, abs(X - 0.75));
    c = base * boards(q.x, z) * (0.035 + 0.55 * il * gz) * lamp;
    float beam = ss(0.22 + az, 0.20, dz);                                // cross beams on the column lines
    c = mix(c, c * 0.30, beam);
    float spine = ss(0.21 + axw, 0.19, X);                               // a duct down the middle
    c = mix(c, c * 0.35, spine);
    c = mix(c, c * 2.0, band(X, 0.19, 0.010, axw) * 0.6);
    float pan = ss(0.40 - axw, 0.42, X) * ss(1.12 + axw, 1.10, X) * ss(0.42 - az, 0.44, dz);   // light panels, one each side per bay
    float frame = ss(0.36 - axw, 0.38, X) * ss(1.16 + axw, 1.14, X) * ss(0.38 - az, 0.40, dz);
    c = mix(c, base * 0.012, frame);
    float grid = 1.0 - 0.10 * max(ss(0.012 + axw, 0.004, abs(X - 0.76)), ss(0.012 + az, 0.004, abs(dz - 0.72)));
    c = mix(c, lamp * 0.50 * grid, pan);
  } else if (id == 5 || id == 6) {
    c = base * lamp * (id == 5 ? 0.030 : 0.055) * (0.8 + 0.2 * n21(vec2(z * 0.6, q.y * 5.0)));
  } else if (id == 7) {
    float d = abs(X - 2.75), il = 1.0 / (1.0 + d * d * 6.0);
    c = base * boards(q.x, z) * (0.03 + 0.60 * il) * lamp;
    c = mix(c, lamp * 1.5, band(X, 2.75, 0.035, axw));
  } else if (id == 1) {
    float y = q.y, ay = fwidth(y) + 1e-4;
    float il = 1.0 / (1.0 + pow((CE - y) / 1.1, 2.0));
    float pj = max(ss(0.014 + az, 0.005, abs(fract(z + 0.5) - 0.5)), ss(0.012 + ay, 0.004, abs(y - 0.30)));
    float tone = 0.86 + 0.14 * h21(vec2(floor(z), step(0.30, y)));
    c = base * tone * (0.04 + 0.75 * il) * lamp * (1.0 - 0.5 * pj);
    c += acc * 0.12 * exp(-abs(y + 0.55) * 6.0);
    c = mix(c, acc * 1.5, band(y, -0.55, 0.016, ay));
  } else if (id == 2) {
    float rough = 0.70 + 0.30 * fbm(vec2(q.x * 1.6, z * 0.8));           // sealed concrete: soft sheen, no markings
    float nave = ss(1.9, 1.3, X);
    float il = mix(0.55 + 0.45 / (1.0 + pow((X - 2.75) * 1.2, 2.0)), 0.30 + 0.40 * gz, nave);
    c = lin(cGround) + base * 0.20 * il * rough * lamp;
    vec3 r = vec3(rd.x, -rd.y, rd.z); vec3 q2 = q + r * ((CE + 1.0) / r.y);
    float x2 = abs(q2.x + (n21(vec2(q.x * 3.0, z * 0.7)) - 0.5) * 0.5), d2 = abs(fract((q2.z + travel) / BAY + 0.5) - 0.5) * BAY;
    float m = ss(0.0, 0.75, x2) * ss(1.90, 0.75, x2) * (0.70 + 0.30 * ss(0.15, 0.80, d2));
    c += lamp * m * fresnel(rd) * 0.30 * rough * nave;
    float shadow = ss(0.34, 0.20, dz) * ss(1.2, 1.9, X) * ss(2.6, 1.9, X);   // the columns' feet
    c *= 1.0 - 0.45 * shadow;
  } else {
    float y = q.y, ay = fwidth(y) + 1e-4;
    float il = front > 0.5 ? 0.16 + 0.10 * ss(-1.0, 1.0, y) : 0.26 + 0.30 * ss(-1.0, 1.1, y);
    float u = front > 0.5 ? X : z;
    c = base * (0.86 + 0.14 * n21(vec2(u * 5.0, y * 1.2))) * il * lamp;
    float paintb = ss(-0.38 + ay, -0.40, y);                             // a painted band round the foot
    c = mix(c, c * 0.40, paintb);
    c = mix(c, c * 0.25, band(y, -0.39, 0.012, ay));
    if (front < 0.5) c *= 0.85 + 0.15 * ss(0.0, 0.06, min(fract(z / BAY + 0.5) * BAY - (BAY * 0.5 - CD), (BAY * 0.5 + CD) - fract(z / BAY + 0.5) * BAY));
  }
  return hazeMix(c, t);
}

void main() {
  vec2 p = vec2(v.x * uRes.x, (1.0 - v.y) * uRes.y) + uJit;
  vec3 c = uStyle > 5.5 ? hall(p) : uStyle > 4.5 ? tube(p) : uStyle > 3.5 ? cove(p) : uStyle > 2.5 ? tunnel(p, 1.0) : uStyle > 1.5 ? dusk(p) : uStyle > 0.5 ? warehouse(p) : tunnel(p, 0.0);
  c = max(c, 0.0);
  if (any(isnan(c)) || any(isinf(c))) c = vec3(0.0, 40.0, 0.0);
  o = vec4(c * uWgt, uWgt);
}`;

// ---------- composite: soft scrim behind the lanes (the scene goes out of focus and dark there), UI glows ----------
const COMP_FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform vec2 uRes;
uniform sampler2D uScene, uBlur, uSprite;
uniform vec4 uScrim; uniform float uScrimA, uScrimF, uDim, uBgK, uBgSat, uGlowK, uBand, uBlurK, uTitleBand;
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
  c *= 1.0 - 0.38 * uTitleBand * ss(470.0, 230.0, p.y) * ss(0.0, 120.0, p.y);       // a darker band behind the title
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
uniform sampler2D scene, bloom; uniform float bk, ex, seed, vg;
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
  c *= mix(vg, 1.0, 1.0 - smoothstep(0.25, 0.80, length(q)));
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
  const DISCO = P.shader === "disco", DNB = P.shader === "dnb";
  const sky = prog(SKY_FS), scene = prog(DNB ? DNB_FS : DISCO ? DISCO_FS : SCENE_FS), comp = prog(COMP_FS), bright = prog(BRIGHT_FS), down = prog(DOWN_FS), up = prog(UP_FS), fin = prog(FINAL_FS);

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
    if (!DISCO && !DNB) pass(sky, skyRT, [], u => {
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
        if (DNB) gl.uniform1f(u.uStyle, P.style || 0);
        if (DISCO) { gl.uniform1f(u.uBall, P.ball ? 1 : 0); gl.uniform1f(u.uBallY, P.ballY); gl.uniform1f(u.uBallR, P.ballR); gl.uniform1f(u.uFloorK, P.floorK); gl.uniform1f(u.uWallK, P.wallK == null ? 1 : P.wallK); gl.uniform1f(u.uWallStyle, P.wallStyle || 0); gl.uniform1f(u.uCeil, P.ceil == null ? 0.22 : P.ceil); gl.uniform1f(u.uArchY, P.archY || 470); gl.uniform1f(u.uWallVar, P.wallVar || 0); }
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
      gl.uniform1f(u.uTitleBand, o.titleBand == null ? 1 : o.titleBand);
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
      gl.uniform1f(u.bk, P.bloom * (o.bloomK == null ? 1 : o.bloomK)); gl.uniform1f(u.ex, P.exposure); gl.uniform1f(u.seed, (o.t * 997) % 113); gl.uniform1f(u.vg, P.vig == null ? 0.6 : P.vig);
    });
    return cv;
  }
  return { canvas: cv, render, preset: P };
}

window.SynthGL = { create, PRESETS };
})();
