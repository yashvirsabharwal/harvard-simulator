// Hand-modelled buildings — see README.md. Keys are exact OSM building names.
// Libraries and the Law School: Widener, Houghton, Langdell, Austin. Building-local axes: u along ctx.obb's long axis,
// v across it (ctx.P(u, v, y) -> world). Heights come from the measured eave (ctx.eave) and LiDAR top (ctx.top).

// ---------------------------------------------------------------- shared helpers
// measured eave above g. Older contexts shadowed `wall` with the helper; fall back to the label height (wall + rise)
function eaveOf(ctx, dflt) {
  if (typeof ctx.eave === 'number') return ctx.eave;
  if (typeof ctx.wall === 'number') return ctx.wall;
  const l = ctx.W && ctx.W.lb && ctx.W.lb.find(q => q[0] === ctx.name);
  return l ? Math.max(3, l[3] - (ctx.rise || 0)) : dflt;
}
function pip(x, z, r) {
  let ins = false;
  for (let i = 0, n = r.length / 2, j = n - 1; i < n; j = i++) {
    const xi = r[i * 2], zi = r[i * 2 + 1], xj = r[j * 2], zj = r[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins;
  }
  return ins;
}
// local frame tools on top of ctx
function kit(ctx) {
  const { P, S, obb: o } = ctx;
  const U = [o.ux, o.uz], V = [-o.uz, o.ux];
  const loc = (x, z) => { const dx = x - o.cx, dz = z - o.cz; return [dx * o.ux + dz * o.uz, -dx * o.uz + dz * o.ux]; };
  const xz = (u, v) => { const p = P(u, v); return [p[0], p[2]]; };
  // a frame on a wall: origin p (world xz), unit tangent t, outward normal n
  const frameLocal = (u, v, alongU, outSign) => ({ p: xz(u, v), t: alongU ? U : V, n: alongU ? [V[0] * outSign, V[1] * outSign] : [U[0] * outSign, U[1] * outSign] });
  // vertical quad in a frame: a0..a1 along t, y0..y1, `off` metres proud of the wall
  const fq = (F, a0, a1, y0, y1, off, col, mat = 0) => {
    const X = a => F.p[0] + F.t[0] * a + F.n[0] * off, Z = a => F.p[1] + F.t[1] * a + F.n[1] * off;
    S.quad([X(a0), y0, Z(a0)], [X(a1), y0, Z(a1)], [X(a1), y1, Z(a1)], [X(a0), y1, Z(a0)], col, mat);
  };
  // box against a wall in a frame: centred at a, half width w, from the wall face out to `depth`
  const fb = (F, a, w, y0, y1, depth, col, mat = 0, off = 0) => {
    const cx = F.p[0] + F.t[0] * a + F.n[0] * (off + depth / 2), cz = F.p[1] + F.t[1] * a + F.n[1] * (off + depth / 2);
    S.box(cx, cz, y0, y1, w, depth / 2, Math.atan2(-F.t[1], F.t[0]), col, mat);
  };
  // disc (oculus / medallion) in a frame
  const fdisc = (F, a, y, r, off, col, mat = 0, n = 12) => {
    const X = (q, s) => [F.p[0] + F.t[0] * (a + q) + F.n[0] * off, y + s, F.p[1] + F.t[1] * (a + q) + F.n[1] * off];
    for (let k = 0; k < n; k++) {
      const a0 = k / n * Math.PI * 2, a1 = (k + 1) / n * Math.PI * 2;
      S.tri(X(0, 0), X(Math.cos(a0) * r, Math.sin(a0) * r), X(Math.cos(a1) * r, Math.sin(a1) * r), col, mat);
    }
  };
  // outward frame for a world edge of ring 0
  const edgeFrame = (ax, az, bx, bz) => {
    const L = Math.hypot(bx - ax, bz - az) || 1, t = [(bx - ax) / L, (bz - az) / L];
    let n = [t[1], -t[0]];
    if (pip((ax + bx) / 2 + n[0] * 0.4, (az + bz) / 2 + n[1] * 0.4, ctx.rings[0])) n = [-n[0], -n[1]];
    return { p: [ax, az], t, n, L };
  };
  // wall in local coordinates (u0,v0)->(u1,v1)
  const lwall = (u0, v0, u1, v1, yb, yt, col, win = {}) => { const a = xz(u0, v0), b = xz(u1, v1); ctx.wall(a[0], a[1], b[0], b[1], yb, yt, col, win); };
  // horizontal rectangle in local coordinates
  const lflat = (u0, v0, u1, v1, y, col, mat = 0) => S.quad(P(u0, v0, y), P(u1, v0, y), P(u1, v1, y), P(u0, v1, y), col, mat);
  // ring (Float32Array) from local rectangle
  const lring = (u0, v0, u1, v1) => new Float32Array([...xz(u0, v0), ...xz(u1, v0), ...xz(u1, v1), ...xz(u0, v1)]);
  return { U, V, loc, xz, frameLocal, fq, fb, fdisc, edgeFrame, lwall, lflat, lring };
}
// a classical column standing at local (u, v): plinth, base, tapered shaft, Ionic or Corinthian capital
function column(ctx, u, v, yb, yt, r, order, col, alongU = true) {
  const dk = ctx.shade(col, 0.93);
  ctx.box(u, v, yb, yb + 0.32, r * 1.32, r * 1.32, dk);
  ctx.cyl(u, v, yb + 0.32, yb + 0.55, r * 1.2, r * 1.04, 12, col);
  if (order === 'corinthian') {
    const ch = r * 2.1;
    ctx.cyl(u, v, yb + 0.55, yt - ch, r, r * 0.86, 12, col, 0, false);
    ctx.cyl(u, v, yt - ch, yt - ch + 0.12, r * 0.95, r * 0.95, 12, dk, 0, false);     // astragal
    ctx.cyl(u, v, yt - ch + 0.12, yt - 0.22, r * 0.9, r * 1.28, 8, ctx.shade(col, 0.97), 0, false);   // acanthus bell
    ctx.box(u, v, yt - 0.22, yt, r * 1.38, r * 1.38, col);                                            // abacus
  } else {   // ionic: volutes either side along the facade
    const ch = r * 0.75;
    ctx.cyl(u, v, yb + 0.55, yt - ch, r, r * 0.86, 12, col, 0, false);
    ctx.box(u, v, yt - ch, yt - 0.16, alongU ? r * 1.5 : r * 0.95, alongU ? r * 0.95 : r * 1.5, col);
    ctx.box(u, v, yt - 0.16, yt, r * 1.2, r * 1.2, dk);
  }
}
// wall with explicit single-window bays: segments of one window each at the given distances along the edge
function bayWall(ctx, ax, az, bx, bz, yb, yt, col, win, centres) {
  const L = Math.hypot(bx - ax, bz - az); if (L < 0.05) return;
  const sp = ctx.SP[win.style] || 3.1, P = s => [ax + (bx - ax) * s / L, az + (bz - az) * s / L];
  let s0 = 0;
  for (const c of centres) {
    const a = Math.max(s0, c - sp / 2), b = Math.min(L, c + sp / 2);
    if (a > s0 + 0.02) { const p = P(s0), q = P(a); ctx.wall(p[0], p[1], q[0], q[1], yb, yt, col, { ...win, cols: 0 }); }
    if (b - a > sp * 0.95) { const p = P(a), q = P(b); ctx.wall(p[0], p[1], q[0], q[1], yb, yt, col, { ...win, cols: 1 }); }
    else if (b > a) { const p = P(a), q = P(b); ctx.wall(p[0], p[1], q[0], q[1], yb, yt, col, { ...win, cols: 0 }); }
    s0 = Math.max(s0, b);
  }
  if (L > s0 + 0.02) { const p = P(s0), q = P(L); ctx.wall(p[0], p[1], q[0], q[1], yb, yt, col, { ...win, cols: 0 }); }
}
function safe(fn) { return { build(ctx) { try { fn(ctx); } catch (e) { console.warn('libraries.js', ctx.name, e); try { ctx.walls(ctx.rings[0], ctx.y0, ctx.g + eaveOf(ctx, 12), ctx.wc, { style: ctx.style }); ctx.roofOver(ctx.rings, ctx.shape, ctx.rise, ctx.g + eaveOf(ctx, 12), ctx.rc); } catch (e2) { /* nothing more to do */ } } } }; }

// ---------------------------------------------------------------- Widener Library (1915, Horace Trumbauer)
function widener(ctx) {
  const { g, S, hex, shade, MAT } = ctx, K = kit(ctx);
  const yE = g + eaveOf(ctx, 23.5), yTop = g + Math.max(ctx.top || 0, eaveOf(ctx, 23.5));
  const brick = shade(ctx.wc, 0.97), stone = hex('#e2dccc'), stoneD = hex('#cfc7b5'), colStone = hex('#ebe5d6');
  const ring = ctx.rings[0];
  // the measured colonnade record (front line, step profile) — falls back to the footprint's north edge
  const lm = (ctx.W && ctx.W.lm || []).find(l => l[0] === 'colonnade');
  let uF = -1e9; for (let k = 0; k < ring.length; k += 2) uF = Math.max(uF, K.loc(ring[k], ring[k + 1])[0]);
  const half = lm ? lm[4] : 20.2;
  const prof = []; if (lm && lm[8]) for (let k = 0; k + 1 < lm[8].length; k += 2) prof.push([lm[8][k], lm[8][k + 1]]);
  const F = prof.length ? Math.max(...prof.slice(0, 4).map(p => p[1])) : g + 3.4;      // portico floor (LiDAR)
  const colTop = lm ? lm[7] : g + 18;
  const colH = Math.max(6, colTop - F - 1.8);
  const E0 = F + 0.8 + colH, E1 = E0 + 1.65;                                           // entablature bottom/top
  const uB = uF - 3.6;                                                                  // wall behind the colonnade
  const vL = -half - 0.7, vR = half + 1.1;                                              // portico ends (footprint jogs)
  const inPortico = (u, v) => u > uF - 2.4 && v > vL - 0.4 && v < vR + 0.4;
  const yBase = g + 2.5;
  const lowWin = { style: 1, base: yBase, fh: 4.7, floors: 3 }, attWin = { style: 1, base: E1 + 0.4, fh: 3.6, floors: 1 };

  // --- outer walls (all but the colonnade front)
  const m = ring.length / 2;
  for (let k = 0; k < m; k++) {
    const ax = ring[k * 2], az = ring[k * 2 + 1], bx = ring[((k + 1) % m) * 2], bz = ring[((k + 1) % m) * 2 + 1];
    const a = K.loc(ax, az), b = K.loc(bx, bz);
    if (inPortico(a[0], a[1]) && inPortico(b[0], b[1])) continue;
    const L = Math.hypot(bx - ax, bz - az), c = shade(brick, 0.97 + 0.05 * ((k * 7) % 3) / 2);
    if (L < 4) { ctx.wall(ax, az, bx, bz, ctx.y0, E0, c, { style: 1, cols: 0 }); ctx.wall(ax, az, bx, bz, E0, yE, c, { style: 1, cols: 0 }); continue; }
    // the end pavilions on the front carry a single column of windows
    const pav = Math.abs(a[0] - b[0]) < 0.6 && a[0] > uF - 3.5;
    if (pav) { bayWall(ctx, ax, az, bx, bz, ctx.y0, E0, c, lowWin, [L / 2]); bayWall(ctx, ax, az, bx, bz, E0, yE, c, attWin, [L / 2]); }
    else { ctx.wall(ax, az, bx, bz, ctx.y0, E0, c, lowWin); ctx.wall(ax, az, bx, bz, E0, yE, c, attWin); }
  }
  // --- portico: back wall with doors and windows, end walls (antae), floor, ceiling
  bayWall(ctx, ...K.xz(uB, vL), ...K.xz(uB, vR), ctx.y0, E0, brick, { style: 1, base: F + 0.2, fh: 6.4, floors: 2 },
    Array.from({ length: 12 }, (_, k) => (k + 0.5) * (vR - vL) / 12));
  for (const v of [vL, vR]) { K.lwall(uB, v, uF - 0.5, v, ctx.y0, yE, brick, { style: 1, cols: 0 }); ctx.box(uF - 0.9, v + (v < 0 ? 0.35 : -0.35), F, E0, 0.55, 0.4, stone); }
  K.lwall(uF - 0.5, vL, uF - 0.5, vR, E1, yE, brick, { style: 1, cols: 0 });         // attic over the colonnade
  K.lflat(uB, vL, uF, vR, E0, stoneD);                                                  // coffered ceiling (flat)
  ctx.box((uB + uF) / 2, (vL + vR) / 2, F - 3, F, (uF - uB) / 2 + 0.05, (vR - vL) / 2, stone);   // portico floor
  // stone door surrounds on the back wall (three central bronze doors)
  for (const k of [-1, 0, 1]) {
    const v = (vL + vR) / 2 + k * (vR - vL) / 12 * 2;
    const Fr = K.frameLocal(uB, v, false, 1);
    K.fq(Fr, -1.1, 1.1, F, F + 5.2, 0.05, stone); K.fq(Fr, -0.75, 0.75, F, F + 4.6, 0.08, hex('#2a2520'), MAT.GLASS);
  }
  // twelve Corinthian columns
  for (let k = 0; k < 12; k++) column(ctx, uF - 0.85, -half + (k + 0.5) * (2 * half / 12), F, E0, 0.66, 'corinthian', colStone, false);
  // entablature with the inscription frieze, and limestone pilaster strips on the attic above each column
  ctx.box(uF - 1.9, (vL + vR) / 2, E0, E1, 1.95, (vR - vL) / 2 + 0.1, stone);
  const Fi = K.frameLocal(uF + 0.05, 0, false, 1); Fi.n = K.U; Fi.t = K.V; Fi.p = K.xz(uF + 0.05, 0);
  K.fq(Fi, -half * 0.8, half * 0.8, E0 + 0.62, E0 + 0.92, 0.01, hex('#b9b09d'));         // HARRY ELKINS WIDENER MEMORIAL LIBRARY
  for (let k = 0; k <= 12; k++) ctx.box(uF - 0.42, -half + k * (2 * half / 12), E1, yE - 0.9, 0.12, 0.55, stone);
  // --- continuous stone courses: base, entablature cornice, top cornice and blocking course
  ctx.band(ctx.rings, ctx.y0, yBase, 0.12, stoneD);
  ctx.band(ctx.rings, E0 - 0.1, E0 + 0.9, 0.06, stone, false);
  ctx.band(ctx.rings, E0 + 1.15, E1, 0.5, stone, true, true);
  ctx.band(ctx.rings, yE - 1.05, yE - 0.55, 0.5, stone, true, true);
  ctx.band(ctx.rings, yE - 0.55, yE, 0.08, stone);
  // --- roof: flat behind the parapet with two light courts and the raised central stack/reading-room block
  const vc0 = 8, vc1 = Math.min(21, (ctx.obb.hw || 32) - 11.5), uc0 = -(ctx.obb.hl || 40) + 13, uc1 = uB - 12;
  const yR = yE - 0.45, yC = g + 9.5;
  const courtE = K.lring(uc0, vc0, uc1, vc1), courtW = K.lring(uc0, -vc1, uc1, -vc0);
  ctx.flat([ring, courtE, courtW], yR, ctx.rc);
  for (const c of [courtE, courtW]) {
    ctx.walls(c, yC, yR, brick, { style: 1, base: yC, fh: 4.4, floors: 3 });
    ctx.flat([c], yC, shade(ctx.rc, 0.8));
    // skylights over the infilled courts
    const a = K.loc(c[0], c[1]), b = K.loc(c[4], c[5]);
    const um = (a[0] + b[0]) / 2, vm = (a[1] + b[1]) / 2;
    ctx.gable(um, vm, Math.abs(b[0] - a[0]) / 2 - 3, 2.2, yC, 1.2, hex('#5d6a72'), stoneD);
  }
  // central block between the courts rises to the LiDAR top
  const yS = Math.max(yE + 1.5, yTop - 0.4);
  ctx.block((uc0 + uc1) / 2, 0, (uc1 - uc0) / 2, vc0 - 0.2, yR, yS, shade(brick, 0.95), { style: 6, base: yR + 0.6, fh: 3.4, floors: 1 });
  ctx.band([K.lring(uc0, -vc0 + 0.2, uc1, vc0 - 0.2)], yS - 0.45, yS, 0.3, stone, true, true);
  ctx.gable((uc0 + uc1) / 2, 0, (uc1 - uc0) / 2 - 2, vc0 - 2.5, yS, Math.min(0.9, yTop - yS + 0.4), hex('#6f7a80'), stone);
  // --- the front steps, following the measured LiDAR profile (16 cm risers), with stone cheek walls
  if (lm && prof.length > 1) {
    const [, x, z, yaw] = lm, s = Math.sin(yaw), c = Math.cos(yaw), PW = (a, d) => [x + a * c + d * s, z - a * s + d * c];
    const tread = hex('#cdc6b8'), wHalf = half + 1.2;
    let prevY = F, dEnd = prof[prof.length - 1][0];
    for (let k = 1; k < prof.length; k++) {
      const [d0, y0] = prof[k - 1], [d1, y1] = prof[k];
      if (y1 > prevY - 0.08) continue;
      const nSteps = Math.max(1, Math.round((prevY - y1) / 0.16));
      for (let q = 1; q <= nSteps; q++) {
        const yy = prevY - (prevY - y1) * q / nSteps, dd = d0 + (d1 - d0) * q / nSteps;
        const [sx, sz] = PW(0, dd); S.box(sx, sz, yy - 1.5, yy, wHalf, 0.28, yaw, q % 2 ? tread : shade(tread, 0.96));
        dEnd = dd;
      }
      prevY = y1;
    }
    // cheek walls and end pedestals (the big plinths either side of the flight)
    const dTop = 0, dPed = Math.max(4, dEnd - 2.8);
    for (const sg of [-1, 1]) {
      const a = sg * (wHalf + 1.1), [wx, wz] = PW(a, (dTop + dPed) / 2), [px, pz] = PW(a, dPed + 1.4);
      S.box(wx, wz, ctx.H(wx, wz) - 1, F + 0.7, 1.1, (dPed - dTop) / 2, yaw, stone);
      S.box(wx, wz, F + 0.7, F + 0.9, 1.2, (dPed - dTop) / 2, yaw, stoneD);
      S.box(px, pz, ctx.H(px, pz) - 1, F + 0.9, 1.45, 1.5, yaw, stone);
      S.box(px, pz, F + 0.9, F + 1.15, 1.6, 1.65, yaw, stoneD);
    }
    // walkable: the same record the generic colonnade pushes
    const q = [PW(-wHalf, -1.25), PW(wHalf, -1.25), PW(wHalf, prof[prof.length - 1][0]), PW(-wHalf, prof[prof.length - 1][0])];
    if (ctx.addStairs) ctx.addStairs(q, F, { ox: x, oz: z, sx: s, sz: c, pts: prof });
  }
  ctx.collisionTop = yE;
}

// ---------------------------------------------------------------- Langdell Hall (1906, Shepley Rutan & Coolidge)
function langdell(ctx) {
  const { g, S, hex, shade, MAT } = ctx, K = kit(ctx);
  const E = eaveOf(ctx, 19.4), yE = g + E, yTop = g + Math.max(ctx.top || 0, E);
  const lime = shade(ctx.wc, 1.0), limeD = shade(ctx.wc, 0.9), colStone = shade(ctx.wc, 1.04);
  const ring = ctx.rings[0], m = ring.length / 2;
  // which long side carries the colonnade: the one facing open ground (Holmes Field) — the side with the central bump
  let vMin = 1e9, vMax = -1e9;
  for (let k = 0; k < m; k++) { const q = K.loc(ring[k * 2], ring[k * 2 + 1]); if (Math.abs(q[0]) < 10) { vMin = Math.min(vMin, q[1]); vMax = Math.max(vMax, q[1]); } }
  const sgn = -vMin > vMax ? -1 : 1;                       // colonnade side: v = sgn * |v|
  const vFrontBump = sgn < 0 ? vMin : vMax;
  // recessed stretch between the pavilions: edges within 1.3 m outside the main front line
  let vLine = 0, uA = 0, uB = 0;
  { const vals = []; for (let k = 0; k < m; k++) { const q = K.loc(ring[k * 2], ring[k * 2 + 1]); if (q[1] * sgn > 0) vals.push(q); }
    const main = vals.filter(q => Math.abs(q[0]) < 33 && Math.abs(q[0]) > 8).map(q => Math.abs(q[1]));
    vLine = main.length ? Math.min(...main) : 11.6;
    const ends = vals.filter(q => Math.abs(Math.abs(q[1]) - vLine) < 0.4).map(q => q[0]);
    uA = ends.length ? Math.min(...ends) : -30; uB = ends.length ? Math.max(...ends) : 30; }
  const yP = g + 1.25, yC = g + 14.0, yEn = g + 16.5;     // podium, capitals, entablature top
  const inColo = (u, v) => v * sgn > vLine - 0.4 && v * sgn < Math.abs(vFrontBump) + 0.4 && u > uA - 0.3 && u < uB + 0.3;
  const win = { style: 1, base: yP + 0.3, fh: 4.25, floors: 3 }, att = { style: 1, base: yEn + 0.45, fh: 2.3, floors: 1 };
  for (let k = 0; k < m; k++) {
    const ax = ring[k * 2], az = ring[k * 2 + 1], bx = ring[((k + 1) % m) * 2], bz = ring[((k + 1) % m) * 2 + 1];
    const a = K.loc(ax, az), b = K.loc(bx, bz);
    if (inColo(a[0], a[1]) && inColo(b[0], b[1])) continue;
    const c = shade(lime, 0.98 + 0.03 * (k % 2));
    ctx.wall(ax, az, bx, bz, ctx.y0, yEn, c, win);
    ctx.wall(ax, az, bx, bz, yEn, yE, c, att);
  }
  // colonnade: glazed curtain between giant Ionic columns
  const vW = sgn * (vLine - 2.3), vCol = sgn * (vLine - 0.85);
  K.lwall(uA, vW, uB, vW, ctx.y0, yC, hex('#857a68'), { style: 2, base: yP + 0.4, fh: 3.1, floors: 4 });
  for (const u of [uA, uB]) K.lwall(u, vW, u, sgn * vLine, ctx.y0, yEn, lime, { style: 1, cols: 0 });
  K.lwall(uA, sgn * vLine, uB, sgn * vLine, yC, yE, lime, { style: 1, cols: 0 });
  K.lflat(uA, vW, uB, sgn * vLine, yC, limeD);
  ctx.box((uA + uB) / 2, sgn * (vLine - 0.75), ctx.y0, yP, (uB - uA) / 2, 0.75, limeD);   // stylobate
  const nC = Math.max(6, Math.round((uB - uA) / 4.5) & ~1), sp = (uB - uA) / nC;
  for (let k = 0; k <= nC; k++) {
    const u = uA + k * sp;
    if (k === 0 || k === nC) { ctx.box(u + (k ? -0.5 : 0.5), vCol, yP, yC, 0.55, 0.55, lime); continue; }   // end pilasters
    column(ctx, u, vCol, yP, yC, 0.8, 'ionic', colStone, true);
  }
  // entablature (frieze with the inscription), attic parapet
  ctx.box((uA + uB) / 2, sgn * (vLine - 0.55), yC, yEn, (uB - uA) / 2 + 0.2, 0.6, lime);
  const Fi = { p: K.xz(0, sgn * (vLine + 0.06)), t: K.U, n: [K.V[0] * sgn, K.V[1] * sgn] };
  K.fq(Fi, uA + 4, uB - 4, yC + 1.05, yC + 1.4, 0, hex('#a9a291'));
  // central entrance: platform in the footprint bump, steps down to the lawn, bronze doors, low pediment
  if (Math.abs(vFrontBump) > vLine + 0.4) {
    const vb = Math.abs(vFrontBump), uc = 0, hw = 6.5;
    ctx.box(uc, sgn * (vLine + vb) / 2, ctx.y0, yP, 8.3, (vb - vLine) / 2 + 0.01, limeD);
    const Fd = { p: K.xz(0, vW), t: K.U, n: [K.V[0] * sgn, K.V[1] * sgn] };
    K.fq(Fd, -1.6, 1.6, yP, yP + 4.6, 0.04, hex('#2b2a27'), MAT.GLASS);
    K.fq(Fd, -2.1, 2.1, yP + 4.6, yP + 5.2, 0.05, limeD);
    const gx = (u, v) => ctx.H(...K.xz(u, v));
    const yG = gx(0, sgn * (vb + 3.5)), n = Math.max(2, Math.round((yP - yG) / 0.17));
    for (let q = 0; q < n; q++) {
      const v0 = vb + q * 0.34, y = yP - (yP - yG) * (q + 1) / n;
      ctx.box(uc, sgn * (v0 + 0.17), y - 1.2, y, hw, 0.17, q % 2 ? limeD : shade(limeD, 0.96));
    }
    for (const s of [-1, 1]) ctx.box(s * (hw + 0.4), sgn * (vb + n * 0.17), yG - 0.5, yP + 0.3, 0.4, n * 0.17, limeD);   // cheek blocks
    if (ctx.addStairs) {
      const o = K.xz(0, sgn * vb), d = [K.V[0] * sgn, K.V[1] * sgn];
      ctx.addStairs([K.xz(-hw, sgn * vb), K.xz(hw, sgn * vb), K.xz(hw, sgn * (vb + n * 0.34)), K.xz(-hw, sgn * (vb + n * 0.34))], yP,
        { ox: o[0], oz: o[1], sx: d[0], sz: d[1], pts: [[0, yP], [n * 0.34, yG]] });
    }
    // low pediment over the central bays (rises to the LiDAR top)
    const pw = 3 * sp, yb = yE - 0.2, yt = Math.min(yTop, yE + 3.2);
    const a0 = K.xz(-pw, sgn * (vLine + 0.15)), a1 = K.xz(pw, sgn * (vLine + 0.15)), ap = K.xz(0, sgn * (vLine + 0.15));
    const b0 = K.xz(-pw, sgn * (vLine - 3)), b1 = K.xz(pw, sgn * (vLine - 3)), bp = K.xz(0, sgn * (vLine - 3));
    S.tri([a0[0], yb, a0[1]], [a1[0], yb, a1[1]], [ap[0], yt, ap[1]], lime);
    S.tri([b0[0], yb, b0[1]], [b1[0], yb, b1[1]], [bp[0], yt, bp[1]], lime);
    S.quad([a0[0], yb, a0[1]], [ap[0], yt, ap[1]], [bp[0], yt, bp[1]], [b0[0], yb, b0[1]], shade(ctx.rc, 0.9), MAT.ROOF);
    S.quad([a1[0], yb, a1[1]], [ap[0], yt, ap[1]], [bp[0], yt, bp[1]], [b1[0], yb, b1[1]], shade(ctx.rc, 0.9), MAT.ROOF);
  }
  // pavilions: two columns in antis on the colonnade side; giant pilasters on the corners
  for (let k = 0; k < m; k++) {
    const ax = ring[k * 2], az = ring[k * 2 + 1], bx = ring[((k + 1) % m) * 2], bz = ring[((k + 1) % m) * 2 + 1];
    const a = K.loc(ax, az), b = K.loc(bx, bz), L = Math.hypot(bx - ax, bz - az);
    if (L < 14 || Math.abs(a[1] - b[1]) > 0.5 || Math.abs(a[1]) < vLine + 1.6) continue;   // only the projecting pavilion fronts
    const F = K.edgeFrame(ax, az, bx, bz);
    K.fq(F, L / 2 - 3.6, L / 2 + 3.6, yP, yC, 0.02, hex('#3a3d40'), MAT.GLASS);
    for (const s of [-1, 1]) { K.fb(F, L / 2 + s * 1.6, 0.68, yP, yC, 1.4, colStone); K.fb(F, L / 2 + s * 1.6, 0.85, yC - 0.5, yC, 1.5, lime); }
    for (const e of [0.9, L - 0.9]) K.fb(F, e, 0.9, yP, yC, 0.25, lime);
  }
  // continuous courses: plinth, entablature, cornice, coping
  ctx.band(ctx.rings, ctx.y0, yP, 0.14, limeD);
  ctx.band(ctx.rings, yC, yC + 0.9, 0.08, lime, false);
  ctx.band(ctx.rings, yEn - 0.55, yEn, 0.55, lime, true, true);
  ctx.band(ctx.rings, yE - 0.3, yE, 0.1, lime);
  ctx.flat(ctx.rings, yE - 0.35, ctx.rc);
  // rooftop: skylight monitor over the reading room (LiDAR top)
  if (yTop > yE + 1.5) {
    ctx.block(0, 0, Math.min(36, ctx.obb.hl - 24), 4.5, yE - 0.35, yE + 0.6, limeD);
    ctx.gable(0, 0, Math.min(36, ctx.obb.hl - 24), 4.5, yE + 0.6, Math.min(2.6, yTop - yE - 0.6), hex('#55636b'), limeD);
  }
  ctx.collisionTop = yE;
}

// ---------------------------------------------------------------- Austin Hall (1883, H. H. Richardson)
function austin(ctx) {
  const { g, S, hex, shade, MAT } = ctx, K = kit(ctx);
  const ring = ctx.rings[0], m = ring.length / 2;
  const red = hex('#8e4a3b'), redD = hex('#7c3f33'), buff = hex('#c7ab86'), buffD = hex('#b39672'), slate = shade(ctx.rc, 0.72), copper = hex('#6f9e8a');
  const yTop = g + Math.max(ctx.top || 0, 14);
  const yW = g + Math.min(eaveOf(ctx, 9), 9.0);            // wing eave
  const yC = Math.min(yTop - 6, g + 13.6);                 // central block eave
  const yBase = g + 1.6, yMid = g + 5.2;
  // front = the long side the round stair tower bulges out of
  let vMax = -1e9, vMin = 1e9; for (let k = 0; k < m; k++) { const q = K.loc(ring[k * 2], ring[k * 2 + 1]); vMax = Math.max(vMax, q[1]); vMin = Math.min(vMin, q[1]); }
  let vFront = 0, tw = null;
  { const pts = []; for (let k = 0; k < m; k++) pts.push(K.loc(ring[k * 2], ring[k * 2 + 1]));
    const spanAt = (sg, ext) => { const us = pts.filter(q => Math.abs(q[1] - ext) < 0.6).map(q => q[0]); return us.length ? Math.max(...us) - Math.min(...us) : 99; };
    const sgnF = spanAt(1, vMax) < spanAt(-1, vMin) ? 1 : -1;
    // the main front line: most common |v| on that side
    const side = pts.filter(q => q[1] * sgnF > 0).map(q => Math.abs(q[1])).sort((a, b) => a - b);
    vFront = sgnF * (side.length ? side[Math.floor(side.length * 0.4)] : 14);
    const bump = pts.filter(q => q[1] * sgnF > Math.abs(vFront) + 0.6);
    if (bump.length) { const u = bump.reduce((s, q) => s + q[0], 0) / bump.length; tw = { u, r: Math.max(2.3, Math.max(...bump.map(q => Math.abs(q[1]))) - Math.abs(vFront) + 0.4) }; }
  }
  const sF = Math.sign(vFront) || 1, vF = vFront;
  // central block extent along u (wider than the rear wing, per the photos), rear block from the footprint
  let uLo = 1e9, uHi = -1e9; for (let k = 0; k < m; k++) { const q = K.loc(ring[k * 2], ring[k * 2 + 1]); uLo = Math.min(uLo, q[0]); uHi = Math.max(uHi, q[0]); }
  const uC0 = Math.max(uLo + 4, -20), uC1 = Math.min(uHi - 4, 17.5);
  let rear = { u0: -11.7, u1: 12.2, v: -16 };
  { const back = []; for (let k = 0; k < m; k++) { const q = K.loc(ring[k * 2], ring[k * 2 + 1]); if (q[1] * sF < -Math.abs(vFront) * 0.6) back.push(q); }
    if (back.length >= 2) rear = { u0: Math.min(...back.map(q => q[0])), u1: Math.max(...back.map(q => q[0])), v: back.reduce((s, q) => s + q[1], 0) / back.length }; }
  const isFront = (a, b) => Math.abs(a[1] - vF) < 0.5 && Math.abs(b[1] - vF) < 0.5;
  const isRear = (a, b) => a[1] * sF < rear.v * sF + 1 && b[1] * sF < rear.v * sF + 1 && a[0] > rear.u0 - 0.5 && b[0] < rear.u1 + 0.5 && b[0] > rear.u0 - 0.5;
  const yR = Math.min(yC - 1.5, g + 12);
  // --- outer walls from the footprint (front handled separately)
  const lowW = { style: 1, base: yBase + 0.3, fh: 3.3, floors: 1 }, upW = { style: 6, base: yMid + 0.5, fh: 3.0, floors: 1 };
  for (let k = 0; k < m; k++) {
    const ax = ring[k * 2], az = ring[k * 2 + 1], bx = ring[((k + 1) % m) * 2], bz = ring[((k + 1) % m) * 2 + 1];
    const a = K.loc(ax, az), b = K.loc(bx, bz);
    if (isFront(a, b) || (tw && Math.abs(a[0] - tw.u) < tw.r + 0.3 && Math.abs(b[0] - tw.u) < tw.r + 0.3 && a[1] * sF > Math.abs(vF) - 0.3 && b[1] * sF > Math.abs(vF) - 0.3)) continue;
    ctx.wall(ax, az, bx, bz, ctx.y0, yMid, red, lowW);
    const yt = isRear(a, b) ? yR : yW;
    ctx.wall(ax, az, bx, bz, yMid, yt, red, isRear(a, b) ? { style: 6, base: yMid + 1.2, fh: 4.5, floors: 1 } : upW);
  }
  // --- front, in local pieces: wings, central block, arcade
  const arc0 = -10.6, arc1 = 5.4;                          // triple-arched porch
  const tw0 = tw ? tw.u - tw.r : 7.6, tw1 = tw ? tw.u + tw.r : 12.1;
  const uMin = Math.min(...Array.from({ length: m }, (_, k) => K.loc(ring[k * 2], ring[k * 2 + 1])[0])), uMax = Math.max(...Array.from({ length: m }, (_, k) => K.loc(ring[k * 2], ring[k * 2 + 1])[0]));
  const front = (u0, u1, yb, yt, win) => { if (u1 > u0 + 0.05) K.lwall(u0, vF, u1, vF, yb, yt, red, win); };
  for (const [u0, u1] of [[uMin, uC0], [uC1, uMax]]) { front(u0, u1, ctx.y0, yMid, lowW); front(u0, u1, yMid, yW, upW); }
  const cW = { style: 1, base: yMid + 1.3, fh: 2.6, floors: 2 };
  for (const [u0, u1] of [[uC0, arc0], [arc1, tw0], [tw1, uC1]]) { front(u0, u1, ctx.y0, yMid, lowW); front(u0, u1, yMid, yC, cW); }
  front(arc0, arc1, yMid, yC, cW);
  front(tw0, tw1, yMid, yC, { style: 1, cols: 0 });
  // central block side walls above the wings, rear block above the footprint walls
  for (const u of [uC0, uC1]) K.lwall(u, vF, u, 0, yW, yC, red, { style: 1, base: yW + 0.6, fh: 3.2, floors: 1 });
  K.lwall(uC0, 0, uC1, 0, yW, yC, red, { style: 1, cols: 0 });
  for (const u of [rear.u0, rear.u1]) K.lwall(u, rear.v, u, 0, yW, yR, red, { style: 6, base: yW + 0.4, fh: 2.4, floors: 1 });
  // the arcade: three round arches on clustered colonnettes, a deep porch behind
  const Ff = { p: K.xz(0, vF), t: K.U, n: [K.V[0] * sF, K.V[1] * sF] };
  const nA = 3, aw = (arc1 - arc0) / nA, rA = aw * 0.36, ySpring = yBase + 2.6;
  K.fq(Ff, arc0, arc1, ctx.y0, yMid, 0.0, red);
  for (let i = 0; i < nA; i++) {
    const uc = arc0 + (i + 0.5) * aw;
    const N = 9, dark = hex('#3a2a24');
    K.fq(Ff, uc - rA, uc + rA, yBase, ySpring, 0.03, dark);
    for (let q = 0; q < N; q++) {
      const a0 = Math.PI * q / N, a1 = Math.PI * (q + 1) / N;
      const P = (r, a) => { const uu = uc + Math.cos(a) * r, y = ySpring + Math.sin(a) * r; return [Ff.p[0] + Ff.t[0] * uu + Ff.n[0] * 0.03, y, Ff.p[1] + Ff.t[1] * uu + Ff.n[1] * 0.03]; };
      const P2 = (r, a) => { const p = P(r, a); return [p[0] + Ff.n[0] * 0.12, p[1], p[2] + Ff.n[1] * 0.12]; };
      S.tri(P(0, 0), P(rA, a0), P(rA, a1), dark);
      S.quad(P2(rA, a0), P2(rA + 0.75, a0), P2(rA + 0.75, a1), P2(rA, a1), q % 2 ? buff : red);    // voussoirs
    }
    // dark porch depth: back wall inside the opening
    const Fb = { p: K.xz(0, vF - sF * 3.2), t: K.U, n: Ff.n };
    K.fq(Fb, uc - rA, uc + rA, yBase, ySpring + rA, 0, hex('#2a1e1a'));
  }
  for (let i = 0; i <= nA; i++) {     // clustered short columns on each pier
    const uc = arc0 + i * aw;
    for (const du of [-0.35, 0, 0.35]) {
      const p = K.xz(uc + du, vF + sF * 0.35);
      S.cyl(p[0], p[1], yBase, ySpring - 0.45, 0.17, 0.17, 6, buff);
    }
    const p = K.xz(uc, vF + sF * 0.3); S.box(p[0], p[1], ySpring - 0.45, ySpring, 0.75, 0.42, Math.atan2(-K.U[1], K.U[0]), buffD);
  }
  // red sandstone steps up to the porch
  {
    const yG = ctx.H(...K.xz((arc0 + arc1) / 2, vF + sF * 3)), n = Math.max(2, Math.round((yBase - yG) / 0.17)), run = 0.33;
    for (let q = 0; q < n; q++) {
      const y = yBase - (yBase - yG) * q / n;
      ctx.box((arc0 + arc1) / 2, vF + sF * (q * run + run / 2), y - 1, y, (arc1 - arc0) / 2 + 1 + q * 0.12, run / 2, q % 2 ? redD : shade(redD, 1.05));
    }
    if (ctx.addStairs) {
      const o = K.xz(0, vF), d = [K.V[0] * sF, K.V[1] * sF], hw = (arc1 - arc0) / 2 + 1, uc = (arc0 + arc1) / 2;
      ctx.addStairs([K.xz(uc - hw, vF - sF * 0.5), K.xz(uc + hw, vF - sF * 0.5), K.xz(uc + hw, vF + sF * n * run), K.xz(uc - hw, vF + sF * n * run)], yBase,
        { ox: o[0], oz: o[1], sx: d[0], sz: d[1], pts: [[0, yBase], [n * run, yG]] });
    }
  }
  // --- checkerboard bands of buff and red stone (front frieze over the ground floor; under the central eave)
  const checker = (F, a0, a1, y, rows, sz) => {
    for (let r = 0; r < rows; r++) for (let a = a0, i = 0; a + sz <= a1 + 0.01; a += sz, i++) if ((i + r) % 2 === 0) K.fq(F, a, a + sz, y + r * sz, y + (r + 1) * sz, 0.03, buff);
  };
  checker(Ff, uMin + 0.3, arc0 - 0.3, yMid - 1.0, 2, 0.5);
  checker(Ff, arc1 + 0.9, tw0 - 0.1, yMid - 1.0, 2, 0.5);
  checker(Ff, tw1 + 0.1, uMax - 0.3, yMid - 1.0, 2, 0.5);
  checker(Ff, arc0 - 0.6, arc1 + 0.6, ySpring + rA + 1.0, 2, 0.5);
  // carved inscription frieze under the central cornice (buff band, darker lettering)
  K.fq(Ff, uC0, tw0, yC - 1.3, yC - 0.2, 0.04, buff); K.fq(Ff, tw1, uC1, yC - 1.3, yC - 0.2, 0.04, buff);
  K.fq(Ff, uC0 + 0.8, tw0 - 0.6, yC - 0.95, yC - 0.55, 0.05, buffD);
  // --- courses: rock-faced buff base, string course, cornices
  ctx.band(ctx.rings, ctx.y0, yBase, 0.16, buffD);
  ctx.band(ctx.rings, yMid - 0.12, yMid + 0.12, 0.08, buff);
  ctx.band(ctx.rings, yW - 0.45, yW, 0.35, buff, true, true);
  ctx.band([K.lring(uC0, Math.min(vF, 0), uC1, Math.max(vF, 0))], yC - 0.2, yC + 0.15, 0.4, buff, true, true);
  // --- roofs: steep slate hips (central higher), lower wing hips, copper ridges, chimneys
  ctx.flat(ctx.rings, yW, slate);
  const rC = Math.max(3, yTop - 0.2 - yC), vc = vF / 2;
  ctx.hip((uC0 + uC1) / 2, vc, (uC1 - uC0) / 2 + 0.3, Math.abs(vF) / 2 + 0.3, yC + 0.15, rC, slate);
  { const e = (uC1 - uC0) / 2 + 0.3 - (Math.abs(vF) / 2 + 0.3); ctx.box((uC0 + uC1) / 2, vc, yC + 0.15 + rC - 0.05, yC + 0.15 + rC + 0.14, Math.max(0.3, e), 0.12, copper); }
  const rr = rear, rv = (rr.v + 0) / 2, rh = Math.abs(rr.v) / 2;
  ctx.hip((rr.u0 + rr.u1) / 2, rv, (rr.u1 - rr.u0) / 2 + 0.2, rh + 0.2, yR, Math.min(5, rh * 0.8), slate);
  for (const [u0, u1] of [[uMin, uC0], [uC1, uMax]]) {
    const hu = (u1 - u0) / 2 + 0.25, hv = Math.abs(vF) / 2 + 0.25;
    ctx.hip((u0 + u1) / 2, vc, hu, hv, yW, Math.min(4, hv * 0.62), slate);
  }
  for (const u of [uC0 + 3.2, uC1 - 3.2]) ctx.chimney(u, vc * 0.6, yC, yTop - 1.4, red);
  // --- the round stair tower with its arcaded top and conical slate roof
  if (tw) {
    const p = K.xz(tw.u, vF), r = tw.r, yT = yC + 1.0;
    const n = 16;
    // checkerboard shaft: alternating buff / red facets
    for (let row = 0, y = ctx.y0; y < yMid + 2; row++, y += 0.55) {
      for (let k = 0; k < n; k++) {
        const a0 = k / n * Math.PI * 2, a1 = (k + 1) / n * Math.PI * 2, y1 = Math.min(y + 0.55, yMid + 2);
        const c = y < yBase ? buffD : (y > yMid - 1.5 && (k + row) % 2 === 0 ? buff : red);
        S.quad([p[0] + Math.cos(a0) * r, y, p[1] + Math.sin(a0) * r], [p[0] + Math.cos(a1) * r, y, p[1] + Math.sin(a1) * r],
               [p[0] + Math.cos(a1) * r, y1, p[1] + Math.sin(a1) * r], [p[0] + Math.cos(a0) * r, y1, p[1] + Math.sin(a0) * r], c);
      }
    }
    S.cyl(p[0], p[1], yMid + 2, yT, r, r, n, red, 0, false);
    // two tiers of arcaded windows on the upper drum
    for (let k = 0; k < n; k++) {
      const a = (k + 0.5) / n * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
      if ((dx * K.V[0] + dz * K.V[1]) * sF < -0.2) continue;        // only the half outside the facade
      const tx = -dz, tz = dx, F = { p: [p[0] + dx * (r + 0.01), p[1] + dz * (r + 0.01)], t: [tx, tz], n: [dx, dz] };
      K.fq(F, -0.32, 0.32, yMid + 2.6, yMid + 4.4, 0.02, hex('#2c3036'), MAT.GLASS);
      K.fq(F, -0.32, 0.32, yC - 2.6, yC - 1.0, 0.02, hex('#2c3036'), MAT.GLASS);
    }
    S.cyl(p[0], p[1], yMid + 1.9, yMid + 2.2, r + 0.15, r + 0.15, n, buff);
    S.cyl(p[0], p[1], yC - 0.5, yT, r + 0.25, r + 0.3, n, buff);           // corbelled cornice
    S.cyl(p[0], p[1], yT, yTop - 0.6, r + 0.45, 0, n, slate, MAT.ROOF);      // cone
    S.cyl(p[0], p[1], yTop - 0.8, yTop + 0.4, 0.12, 0.02, 6, copper);        // finial
  }
  ctx.collisionTop = yW;
}

// ---------------------------------------------------------------- Houghton Library (1942, Perry Shaw & Hepburn)
function houghton(ctx) {
  const { g, S, hex, shade, MAT } = ctx, K = kit(ctx);
  const ring = ctx.rings[0], m = ring.length / 2;
  const E = eaveOf(ctx, 13.5), yE = g + E, yTop = g + Math.max(ctx.top || 0, E + 2);
  const brick = shade(ctx.wc, 1.0), white = hex('#ece9e1'), whiteD = hex('#d8d3c8'), glass = hex('#2c3238');
  const yCor = g + E * 0.8, yPar = yE - 0.35;              // main cornice; parapet (attic with balustrade panels)
  const yB = g + 0.9;
  // the bow: footprint vertices outside the bounding rectangle's straight sides
  const pts = Array.from({ length: m }, (_, k) => K.loc(ring[k * 2], ring[k * 2 + 1]));
  const vHi = Math.max(...pts.map(q => q[1])), vLo = Math.min(...pts.map(q => q[1])), uHi = Math.max(...pts.map(q => q[0])), uLo = Math.min(...pts.map(q => q[0]));
  const bowSide = Math.abs(vHi) > Math.abs(vLo) ? 1 : -1;
  const vFlat = (() => { const s = pts.filter(q => Math.abs(q[0]) > uHi * 0.6 && q[1] * bowSide > 0).map(q => Math.abs(q[1])); return s.length ? Math.max(...s) : Math.abs(vHi); })();
  // --- walls: plain Flemish-bond brick, Georgian sash windows on the plain sides
  for (let k = 0; k < m; k++) {
    const ax = ring[k * 2], az = ring[k * 2 + 1], bx = ring[((k + 1) % m) * 2], bz = ring[((k + 1) % m) * 2 + 1];
    const a = pts[k], b = pts[(k + 1) % m], L = Math.hypot(bx - ax, bz - az);
    const bowish = a[1] * bowSide > 0 && b[1] * bowSide > 0 && Math.abs(Math.abs(a[1]) - Math.abs(b[1])) + Math.abs(Math.abs(a[1]) - vFlat) > 0.05 && L < 12;
    const facadeEdge = Math.abs(a[1] - b[1]) < 0.3 && a[1] * bowSide > 0;    // the flat ends of the bow front
    const northEdge = Math.abs(a[0] - b[0]) < 0.3 && a[0] > uHi - 0.5;
    if (bowish || facadeEdge || northEdge) { ctx.wall(ax, az, bx, bz, ctx.y0, yPar, brick, { style: 1, cols: 0 }); continue; }
    ctx.wall(ax, az, bx, bz, ctx.y0, yCor, brick, { style: 1, base: yB + 0.4, fh: (yCor - yB - 1) / 2, floors: 2 });
    ctx.wall(ax, az, bx, bz, yCor, yPar, brick, { style: 1, cols: 0 });
  }
  // --- tall windows with white eared surrounds, blank tablets above, oculi on the end bays
  const tallWin = (F, a, door, oc = false) => {
    const y0 = yB + 0.2, y1 = yB + (yCor - yB) * 0.66, w = 0.95;
    K.fq(F, a - w - 0.35, a + w + 0.35, y0 - 0.25, y1 + 0.35, 0.04, white);
    K.fq(F, a - w, a + w, y0, y1, 0.07, door ? hex('#3b2f27') : glass, MAT.GLASS);
    if (!door) for (const f of [0.25, 0.5, 0.75]) K.fq(F, a - w, a + w, y0 + (y1 - y0) * f - 0.03, y0 + (y1 - y0) * f + 0.03, 0.08, white);
    if (!door) K.fq(F, a - 0.03, a + 0.03, y0, y1, 0.08, white);
    K.fb(F, a, w + 0.65, y1 + 0.35, y1 + 0.65, 0.3, white);                         // cornice cap
    for (const s of [-1, 1]) K.fb(F, a + s * (w + 0.4), 0.12, y1 - 0.9, y1 + 0.35, 0.22, whiteD);   // consoles
    if (oc) { K.fdisc(F, a, yCor - 1.6, 0.8, 0.04, white); K.fdisc(F, a, yCor - 1.6, 0.58, 0.06, whiteD); }
    else K.fq(F, a - w - 0.1, a + w + 0.1, yCor - 2.1, yCor - 1.1, 0.04, white);                // blank tablet
  };
  // bow front: window, door, window on the curve; window + oculus on each flat end
  const vB = bowSide;
  const bowPts = pts.filter(q => q[1] * bowSide > vFlat - 0.05);
  const bu0 = Math.min(...bowPts.map(q => q[0])), bu1 = Math.max(...bowPts.map(q => q[0]));
  const vAt = u => {   // the bow's |v| at u (piecewise linear over the footprint)
    let best = vFlat;
    for (let k = 0; k < m; k++) { const a = pts[k], b = pts[(k + 1) % m]; if (a[1] * vB <= 0 || b[1] * vB <= 0) continue;
      if ((a[0] - u) * (b[0] - u) <= 0 && Math.abs(b[0] - a[0]) > 1e-3) best = Math.max(best, Math.abs(a[1] + (b[1] - a[1]) * (u - a[0]) / (b[0] - a[0]))); }
    return best;
  };
  const bowFrame = u => {
    const e = 0.4, v0 = vAt(u - e) * vB, v1 = vAt(u + e) * vB, p0 = K.xz(u - e, v0), p1 = K.xz(u + e, v1), L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
    const t = [(p1[0] - p0[0]) / L, (p1[1] - p0[1]) / L], c = K.xz(u, vAt(u) * vB), n0 = [K.V[0] * vB, K.V[1] * vB];
    let n = [t[1], -t[0]]; if (n[0] * n0[0] + n[1] * n0[1] < 0) n = [-n[0], -n[1]];
    return { p: c, t, n };
  };
  if (bu1 - bu0 > 6) {
    const span = bu1 - bu0, uc = (bu0 + bu1) / 2;
    for (const [du, door] of [[-span * 0.33, false], [0, true], [span * 0.33, false]]) tallWin(bowFrame(uc + du), 0, door);
    for (const [u0, u1] of [[uLo, bu0], [bu1, uHi]]) {
      if (u1 - u0 < 4) continue;
      const F = { p: K.xz((u0 + u1) / 2, vFlat * vB), t: K.U, n: [K.V[0] * vB, K.V[1] * vB] };
      tallWin(F, 0, false, true);
    }
  }
  // --- north entrance portico: four Ionic columns and a pediment
  {
    const vN0 = vB > 0 ? vLo : -vFlat, vN1 = vB > 0 ? vFlat : vHi, vc = (vN0 + vN1) / 2, hw = 5.2, dep = 3.0, u0 = uHi;
    const Fn = { p: K.xz(u0, vc), t: K.V, n: K.U };
    const yC0 = yCor - 0.9, yP0 = yCor + 0.05;
    ctx.box(u0 + dep / 2, vc, ctx.y0, yB, dep / 2 + 0.2, hw + 0.6, whiteD);                  // podium
    const yG = ctx.H(...K.xz(u0 + dep + 1.8, vc)), ns = Math.max(2, Math.round((yB - yG) / 0.17));
    for (let q = 0; q < ns; q++) { const y = yB - (yB - yG) * (q + 1) / ns; ctx.box(u0 + dep + 0.2 + q * 0.32 + 0.16, vc, y - 0.8, y, 0.16, 2.2, whiteD); }
    if (ctx.addStairs) {
      const o = K.xz(u0 + dep + 0.2, vc);
      ctx.addStairs([K.xz(u0, vc - hw), K.xz(u0 + dep + 0.2 + ns * 0.32, vc - hw), K.xz(u0 + dep + 0.2 + ns * 0.32, vc + hw), K.xz(u0, vc + hw)], yB,
        { ox: o[0], oz: o[1], sx: K.U[0], sz: K.U[1], pts: [[-dep - 0.5, yB], [0, yB], [ns * 0.32, yG]] });
    }
    for (let k = 0; k < 4; k++) column(ctx, u0 + dep - 0.5, vc - hw + 0.7 + k * (2 * hw - 1.4) / 3, yB, yC0, 0.42, 'ionic', white, false);
    for (const s of [-1, 1]) ctx.box(u0 + 0.25, vc + s * (hw - 0.5), yB, yC0, 0.25, 0.45, white);   // pilasters on the wall
    ctx.box(u0 + dep / 2, vc, yC0, yP0, dep / 2 + 0.1, hw + 0.15, white);                           // entablature
    K.fq(Fn, -1.1, 1.1, yB, yB + 3.6, 0.05, hex('#2f2a24'), MAT.GLASS);
    K.fq(Fn, -1.5, 1.5, yB + 3.6, yB + 4.1, 0.05, white);
    const ap = Math.min(yPar + 1.0, yTop - 1), a = (u, v, y) => ctx.P(u, v, y);
    const front = [a(u0 + dep + 0.15, vc - hw - 0.2, yP0), a(u0 + dep + 0.15, vc + hw + 0.2, yP0), a(u0 + dep + 0.15, vc, ap)];
    const back = [a(u0, vc - hw - 0.2, yP0), a(u0, vc + hw + 0.2, yP0), a(u0, vc, ap)];
    S.tri(front[0], front[1], front[2], white);
    S.quad(front[0], back[0], back[2], front[2], shade(ctx.rc, 0.95), MAT.ROOF);
    S.quad(front[1], back[1], back[2], front[2], shade(ctx.rc, 0.95), MAT.ROOF);
    // the rest of the north wall: one tall window either side of the portico
    const side = ((vN1 - vN0) / 2 - hw) / 2; if (side > 1.4) for (const s of [-1, 1]) tallWin(Fn, s * (hw + side), false);
  }
  // --- courses: stone water table, white modillion cornice, attic with balustrade panels, coping
  ctx.band(ctx.rings, ctx.y0, yB, 0.1, whiteD);
  ctx.band(ctx.rings, yCor - 0.25, yCor + 0.35, 0.6, white, true, true);
  ctx.band(ctx.rings, yPar - 0.22, yPar, 0.1, white);
  for (let k = 0; k < m; k++) {
    const ax = ring[k * 2], az = ring[k * 2 + 1], bx = ring[((k + 1) % m) * 2], bz = ring[((k + 1) % m) * 2 + 1];
    const F = K.edgeFrame(ax, az, bx, bz), L = F.L;
    const nP = L > 9 ? Math.max(2, Math.round(L / 7.5)) : (L > 3.2 ? 1 : 0);
    for (let i = 0; i < nP; i++) {
      const c = (i + 0.5) * L / nP, w = Math.min(1.5, L / 2 - 0.3), y0 = yCor + 0.45, y1 = yPar - 0.3;
      K.fq(F, c - w, c + w, y0, y1, 0.03, white);
      K.fq(F, c - w + 0.12, c + w - 0.12, y0 + 0.12, y1 - 0.12, 0.05, hex('#b7b2a7'));
      for (let b = 0, nb = Math.round(w * 2 / 0.32); b < nb; b++) { const x = c - w + 0.12 + (b + 0.5) * (2 * w - 0.24) / nb; K.fq(F, x - 0.07, x + 0.07, y0 + 0.12, y1 - 0.12, 0.07, white); }
    }
  }
  // --- roof: low slate hip behind the parapet, four chimneys at the ends
  const ru = (uHi - uLo) / 2 - 0.8, rv = (vB > 0 ? (vFlat - vLo) : (vHi + vFlat)) / 2 - 0.8, cu = (uHi + uLo) / 2, cv = vB > 0 ? (vFlat + vLo) / 2 : (vHi - vFlat) / 2;
  ctx.flat(ctx.rings, yPar - 0.4, shade(ctx.rc, 0.85));
  ctx.hip(cu, cv, ru, rv, yPar - 0.4, Math.max(1.5, Math.min(ctx.rise || 3, yTop - yPar - 1)), ctx.rc);
  for (const su of [-1, 1]) for (const sv of [-1, 1]) {
    const u = cu + su * (ru - 0.9), v = cv + sv * (rv - 0.6);
    ctx.box(u, v, yPar - 0.5, yTop - 0.25, 1.1, 0.7, shade(brick, 0.95));
    ctx.box(u, v, yTop - 0.25, yTop, 1.25, 0.85, white);
  }
  ctx.collisionTop = yPar;
}

export default {
  'Widener Library': safe(widener),
  'Langdell Hall': safe(langdell),
  'Austin Hall': safe(austin),
  'Houghton Library': safe(houghton),
};
