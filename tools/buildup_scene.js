// Synthwave backdrop for breakdown videos: neon sky, striped sun, perspective grid, a road with palms
// passing one pair per bar, and a car seen from behind. drawScene(g, t, s) is a pure function of its
// inputs: s.beat (continuous beat count), s.energy (0..1, how full the arrangement is), s.kick (0..1,
// current kick level), s.fade (0..1, overall level for the ending).
(function () {
  const W = 1080, H = 1920, HZ = 905, VX = 540, F = H - HZ;   // horizon y, vanishing x, ground scale
  const rnd = i => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const STARS = Array.from({ length: 150 }, (_, i) => ({
    x: rnd(i) * W, y: rnd(i + 500) * HZ * 0.8, r: 0.7 + rnd(i + 900) * 1.5, p: rnd(i + 1300) * 6.283,
  }));
  // a ridge line along the horizon, lower in the middle so the sun shows
  const RIDGE = Array.from({ length: 56 }, (_, i) => {
    const x = -20 + i * 20.4, c = Math.abs(x - VX) / VX;
    const h = (18 + 70 * Math.pow(c, 1.4)) * (0.55 + 0.45 * rnd(i + 77)) * (i % 2 ? 1 : 0.62);
    return [x, HZ - h];
  });

  let skyGrad = null;
  function sky(g) {
    if (!skyGrad) {
      skyGrad = g.createLinearGradient(0, 0, 0, HZ);
      skyGrad.addColorStop(0, "#05021A"); skyGrad.addColorStop(0.42, "#160733");
      skyGrad.addColorStop(0.72, "#3E0C55"); skyGrad.addColorStop(0.9, "#9A1F6A"); skyGrad.addColorStop(1, "#E8476E");
    }
    return skyGrad;
  }

  function drawSky(g, t, s) {
    g.fillStyle = sky(g); g.fillRect(0, 0, W, HZ);
    for (const st of STARS) {
      const a = (0.25 + 0.35 * (0.5 + 0.5 * Math.sin(t * 1.3 + st.p))) * (1 - st.y / HZ);
      g.fillStyle = `rgba(255,240,255,${a})`;
      g.fillRect(st.x, st.y, st.r, st.r);
    }
  }

  function drawSun(g, t, s) {
    const R = 270, cy = HZ - 70;
    const glow = g.createRadialGradient(VX, cy, R * 0.6, VX, cy, R * 2.4);
    const ga = (0.22 + 0.28 * s.energy + 0.08 * s.kick);
    glow.addColorStop(0, `rgba(255,90,150,${ga})`); glow.addColorStop(1, "rgba(255,60,140,0)");
    g.fillStyle = glow; g.fillRect(0, 0, W, HZ);
    g.save();
    g.beginPath(); g.rect(0, 0, W, HZ); g.clip();
    const sg = g.createLinearGradient(0, cy - R, 0, cy + R);
    sg.addColorStop(0, "#FFF0A0"); sg.addColorStop(0.45, "#FFB04A"); sg.addColorStop(0.75, "#FF4F7E"); sg.addColorStop(1, "#E0247F");
    g.fillStyle = sg; g.beginPath(); g.arc(VX, cy, R, 0, Math.PI * 2); g.fill();
    // stripes cut with the sky colour, drifting down slowly
    g.fillStyle = sky(g);
    const sp = 30, off = (t * 9) % sp;
    for (let y = cy - R * 0.08 + off - sp; y < HZ; y += sp) {
      const k = (y - (cy - R * 0.08)) / (R * 1.08);
      if (k < 0) continue;
      g.fillRect(VX - R - 2, y, 2 * R + 4, 2 + 15 * k);
    }
    g.restore();
  }

  function drawRidge(g) {
    g.beginPath(); g.moveTo(-20, HZ);
    for (const [x, y] of RIDGE) g.lineTo(x, y);
    g.lineTo(W + 20, HZ); g.closePath();
    g.fillStyle = "#13042B"; g.fill();
    g.beginPath();
    for (let i = 0; i < RIDGE.length; i++) (i ? g.lineTo : g.moveTo).call(g, RIDGE[i][0], RIDGE[i][1]);
    g.strokeStyle = "rgba(255,80,200,0.55)"; g.lineWidth = 2; g.stroke();
  }

  // ground point: lateral X, depth z -> screen
  const sx = (X, z) => VX + X * F / z, sy = z => HZ + F / z;

  function drawGround(g, t, s) {
    const gg = g.createLinearGradient(0, HZ, 0, H);
    gg.addColorStop(0, "#2A0A45"); gg.addColorStop(0.25, "#12052A"); gg.addColorStop(1, "#060213");
    g.fillStyle = gg; g.fillRect(0, HZ, W, H - HZ);
    const lum = 0.45 + 0.4 * s.energy + 0.25 * s.kick;
    // longitudinal lines
    const lg = g.createLinearGradient(0, HZ, 0, H);
    lg.addColorStop(0, `rgba(255,70,200,${0.05 * lum})`); lg.addColorStop(1, `rgba(255,70,200,${0.75 * lum})`);
    g.strokeStyle = lg; g.lineWidth = 2;
    for (let X = -3; X <= 3.001; X += 0.25) {
      g.beginPath(); g.moveTo(VX, HZ); g.lineTo(sx(X, 1), H); g.stroke();
    }
    // cross lines: one passes the camera per beat
    const f = s.beat - Math.floor(s.beat);
    for (let k = 1; k < 40; k++) {
      const z = k - f;
      if (z < 0.55) continue;
      const y = sy(z), a = Math.min(1, (y - HZ) / (H - HZ) * 1.6) * 0.75 * lum;
      g.fillStyle = `rgba(255,90,210,${a})`;
      g.fillRect(0, Math.round(y) - 1, W, z < 2 ? 3 : 2);
    }
    // horizon glow
    const hg = g.createLinearGradient(0, HZ - 18, 0, HZ + 26);
    hg.addColorStop(0, "rgba(255,120,200,0)"); hg.addColorStop(0.45, `rgba(255,140,210,${0.55 + 0.3 * s.energy})`); hg.addColorStop(1, "rgba(255,120,200,0)");
    g.fillStyle = hg; g.fillRect(0, HZ - 18, W, 44);
  }

  const ROAD = 0.27;
  function drawRoad(g, t, s) {
    g.beginPath(); g.moveTo(VX, HZ); g.lineTo(sx(ROAD, 1), H); g.lineTo(sx(-ROAD, 1), H); g.closePath();
    const rg = g.createLinearGradient(0, HZ, 0, H);
    rg.addColorStop(0, "#1C0736"); rg.addColorStop(1, "#08030F");
    g.fillStyle = rg; g.fill();
    for (const side of [-1, 1]) {
      g.beginPath(); g.moveTo(VX, HZ); g.lineTo(sx(side * ROAD, 1), H);
      g.strokeStyle = "rgba(80,240,255,0.25)"; g.lineWidth = 10; g.stroke();
      g.strokeStyle = "rgba(120,250,255,0.95)"; g.lineWidth = 3; g.stroke();
    }
    // centre dashes, one per beat
    const f = s.beat - Math.floor(s.beat);
    for (let k = 1; k < 30; k++) {
      const z0 = k - f, z1 = z0 + 0.45;
      if (z0 < 0.6) continue;
      const w0 = 0.012 * F / z0, w1 = 0.012 * F / z1;
      g.beginPath();
      g.moveTo(VX - w0, sy(z0)); g.lineTo(VX + w0, sy(z0)); g.lineTo(VX + w1, sy(z1)); g.lineTo(VX - w1, sy(z1)); g.closePath();
      g.fillStyle = `rgba(255,225,245,${Math.min(1, 2.2 / z0) * 0.9})`; g.fill();
    }
  }

  function palm(g, x, yb, h, side, alpha) {
    g.save(); g.globalAlpha = alpha;
    g.fillStyle = "#14062A"; g.strokeStyle = "rgba(255,90,210,0.55)"; g.lineWidth = Math.max(1.5, h * 0.004);
    const lean = -side * h * 0.16, tx = x + lean, ty = yb - h;
    // tapered, slightly curved trunk
    const wb = h * 0.04, wt = h * 0.018;
    g.beginPath();
    g.moveTo(x - wb, yb);
    g.quadraticCurveTo(x + lean * 0.2 - wb, yb - h * 0.55, tx - wt, ty);
    g.lineTo(tx + wt, ty);
    g.quadraticCurveTo(x + lean * 0.2 + wb, yb - h * 0.55, x + wb, yb);
    g.closePath(); g.fill(); g.stroke();
    // fronds: drooping crescents
    const fr = h * 0.42;
    for (let i = 0; i < 8; i++) {
      const ang = -Math.PI / 2 + (i - 3.5) * 0.42 + (i % 2 ? 0.08 : -0.05);
      const len = fr * (0.8 + 0.25 * ((i * 37) % 5) / 4);
      const ex = tx + Math.cos(ang) * len, ey = ty + Math.sin(ang) * len * 0.55 + len * 0.42;
      const mx = tx + Math.cos(ang) * len * 0.55, my = ty + Math.sin(ang) * len * 0.75 - len * 0.12;
      const th = len * 0.11;
      g.beginPath();
      g.moveTo(tx, ty);
      g.quadraticCurveTo(mx, my - th, ex, ey);
      g.quadraticCurveTo(mx, my + th, tx, ty + th * 0.4);
      g.fill(); g.stroke();
    }
    g.beginPath(); g.arc(tx, ty, h * 0.03, 0, Math.PI * 2); g.fill();
    g.restore();
  }

  function drawPalms(g, t, s) {
    const items = [];
    const per = 4;                                   // one pair per bar
    const b = s.beat;
    for (let k = Math.floor(b / per) - 1; k < Math.floor(b / per) + 8; k++) {
      const z = (k * per - b) + 1.15;
      if (z < 0.75 || z > 26) continue;
      items.push(z);
    }
    items.sort((a, c) => c - a);
    for (const z of items) {
      const alpha = Math.min(1, (26 - z) / 8);
      for (const side of [-1, 1]) palm(g, sx(side * 0.95, z), sy(z), 1.55 * F / z, side, alpha);
    }
  }

  function drawCar(g, t, s) {
    const cx = VX + 6 * Math.sin(t * 2 * Math.PI / 20), base = 1712 - 3 * s.kick, w = 380;
    // shadow
    g.fillStyle = "rgba(0,0,0,0.55)";
    g.beginPath(); g.ellipse(cx, base + 4, w * 0.56, 16, 0, 0, Math.PI * 2); g.fill();
    const ug = g.createRadialGradient(cx, base + 2, 10, cx, base + 2, w * 0.62);
    ug.addColorStop(0, `rgba(80,240,255,${0.35 + 0.25 * s.kick})`); ug.addColorStop(1, "rgba(80,240,255,0)");
    g.save(); g.scale(1, 0.18); g.fillStyle = ug; g.beginPath(); g.arc(cx, (base + 2) / 0.18, w * 0.62, 0, Math.PI * 2); g.fill(); g.restore();
    // tyres
    g.fillStyle = "#040208";
    for (const sd of [-1, 1]) { g.beginPath(); g.roundRect(cx + sd * w * 0.36 - 30, base - 44, 60, 46, 8); g.fill(); }
    // body
    const bg = g.createLinearGradient(0, base - 118, 0, base - 26);
    bg.addColorStop(0, "#2A1046"); bg.addColorStop(1, "#0A0414");
    g.fillStyle = bg;
    g.beginPath();
    g.moveTo(cx - w / 2, base - 34); g.lineTo(cx - w / 2 + 4, base - 92);
    g.quadraticCurveTo(cx - w / 2 + 10, base - 118, cx - w / 2 + 40, base - 120);
    g.lineTo(cx + w / 2 - 40, base - 120);
    g.quadraticCurveTo(cx + w / 2 - 10, base - 118, cx + w / 2 - 4, base - 92);
    g.lineTo(cx + w / 2, base - 34); g.closePath(); g.fill();
    g.strokeStyle = "rgba(255,110,210,0.75)"; g.lineWidth = 2;
    g.beginPath(); g.moveTo(cx - w / 2 + 40, base - 120); g.lineTo(cx + w / 2 - 40, base - 120); g.stroke();
    // cabin and rear window with the sunset in it
    g.fillStyle = "#12061F";
    g.beginPath();
    g.moveTo(cx - w * 0.36, base - 120); g.lineTo(cx - w * 0.25, base - 182);
    g.lineTo(cx + w * 0.25, base - 182); g.lineTo(cx + w * 0.36, base - 120); g.closePath(); g.fill();
    const wg = g.createLinearGradient(0, base - 176, 0, base - 126);
    wg.addColorStop(0, "#3A1460"); wg.addColorStop(1, "#B23A7A");
    g.fillStyle = wg;
    g.beginPath();
    g.moveTo(cx - w * 0.315, base - 126); g.lineTo(cx - w * 0.225, base - 176);
    g.lineTo(cx + w * 0.225, base - 176); g.lineTo(cx + w * 0.315, base - 126); g.closePath(); g.fill();
    g.strokeStyle = "rgba(255,200,240,0.18)"; g.lineWidth = 6;
    g.beginPath(); g.moveTo(cx - w * 0.12, base - 130); g.lineTo(cx - w * 0.02, base - 172); g.stroke();
    // tail-light bar, brighter on the kick
    const tl = 0.55 + 0.45 * s.kick;
    g.save();
    g.shadowColor = `rgba(255,40,80,${0.9 * tl})`; g.shadowBlur = 30 * tl;
    g.fillStyle = `rgba(255,${40 + 60 * tl},${90 + 40 * tl},1)`;
    g.beginPath(); g.roundRect(cx - w * 0.45, base - 98, w * 0.9, 13, 6); g.fill();
    g.restore();
    // rear wing
    g.fillStyle = "#1B0A30";
    for (const sd of [-1, 1]) g.fillRect(cx + sd * w * 0.3 - 4, base - 140, 8, 22);
    g.beginPath(); g.roundRect(cx - w * 0.43, base - 150, w * 0.86, 12, 4); g.fill();
    g.strokeStyle = "rgba(255,110,210,0.7)"; g.lineWidth = 2;
    g.beginPath(); g.moveTo(cx - w * 0.43 + 4, base - 150); g.lineTo(cx + w * 0.43 - 4, base - 150); g.stroke();
    // plate and bumper
    g.fillStyle = "#1B0F2C"; g.fillRect(cx - 46, base - 72, 92, 24);
    g.strokeStyle = "rgba(255,255,255,0.18)"; g.lineWidth = 2; g.strokeRect(cx - 46, base - 72, 92, 24);
    g.fillStyle = "#07030C"; g.fillRect(cx - w / 2 + 6, base - 36, w - 12, 10);
  }

  function vignette(g, s) {
    const v = g.createRadialGradient(VX, H * 0.48, H * 0.25, VX, H * 0.48, H * 0.75);
    v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,0.55)");
    g.fillStyle = v; g.fillRect(0, 0, W, H);
    const dim = (1 - (0.6 + 0.4 * s.energy) * s.fade);
    if (dim > 0) { g.fillStyle = `rgba(3,1,10,${dim})`; g.fillRect(0, 0, W, H); }
  }

  window.drawScene = function (g, t, s) {
    drawSky(g, t, s);
    drawSun(g, t, s);
    drawRidge(g);
    drawGround(g, t, s);
    drawRoad(g, t, s);
    drawPalms(g, t, s);
    drawCar(g, t, s);
    vignette(g, s);
  };
})();
