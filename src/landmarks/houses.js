// Hand-modelled buildings — see README.md. Keys are exact OSM building names.
// The neo-Georgian river Houses (Lowell, Eliot, Dunster, all 1930–31 by Coolidge Shepley Bulfinch & Abbott) and two
// Victorian Old Yard dormitories (Weld and Matthews, both 1872).
import Delaunator from 'delaunator';

const WHITE = [238, 235, 227], LIME = [212, 204, 188], SLATE = [74, 78, 86], GOLD = [214, 168, 66], DARK = [30, 32, 37];
const BROWN = [196, 172, 128];   // Victorian sandstone / brownstone trim
const TAU = Math.PI * 2;
const shade = (c, k) => [Math.min(255, c[0] * k) | 0, Math.min(255, c[1] * k) | 0, Math.min(255, c[2] * k) | 0];

// ---------------------------------------------------------------- footprint geometry
function pipRing(x, z, r) {
  let ins = false;
  for (let i = 0, n = r.length / 2, j = n - 1; i < n; j = i++) {
    const xi = r[i * 2], zi = r[i * 2 + 1], xj = r[j * 2], zj = r[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins;
  }
  return ins;
}
const inside = (x, z, rings) => pipRing(x, z, rings[0]) && !rings.slice(1).some(h => pipRing(x, z, h));

// every wall edge with its unit direction and outward normal
function edgeList(rings) {
  const E = [];
  rings.forEach((r, ri) => {
    const n = r.length / 2;
    for (let k = 0; k < n; k++) {
      const ax = r[k * 2], az = r[k * 2 + 1], bx = r[((k + 1) % n) * 2], bz = r[((k + 1) % n) * 2 + 1], L = Math.hypot(bx - ax, bz - az);
      if (L < 0.05) continue;
      const dx = (bx - ax) / L, dz = (bz - az) / L;
      let nx = -dz, nz = dx;
      if (inside((ax + bx) / 2 + nx * 0.3, (az + bz) / 2 + nz * 0.3, rings)) { nx = -nx; nz = -nz; }
      E.push({ id: E.length, ring: ri, k, ax, az, bx, bz, L, dx, dz, nx, nz });
    }
  });
  return E;
}
// nearest point on any of the edges
function nearest(x, z, E) {
  let best = 1e18, q = null;
  for (const e of E) {
    const t = Math.max(0, Math.min(e.L, (x - e.ax) * e.dx + (z - e.az) * e.dz));
    const px = e.ax + e.dx * t, pz = e.az + e.dz * t, d = (x - px) ** 2 + (z - pz) ** 2;
    if (d < best) { best = d; q = { e, px, pz, t }; }
  }
  return q ? { ...q, d: Math.sqrt(best) } : { e: null, px: x, pz: z, t: 0, d: 0 };
}

// ---------------------------------------------------------------- hip roof over any footprint
// Height = distance to the nearest (non-gable) wall × slope, capped at `rise`: a true hip roof that follows every
// wing and courtyard. Points: a grid on the building axes, the outline, and exact ridge/valley points found by
// bisection between grid neighbours that belong to different roof planes. Each triangle is shaded with the analytic
// normal of its plane (passed in the uv slot like the measured roofs), so slopes read clean.
function hipRoof(ctx, rings, yE, rise, slope, col, opt = {}) {
  const S = ctx.S, E = opt.E || edgeList(rings), gab = opt.gables || new Set();
  const act = E.filter(e => !gab.has(e.id));
  const sp = opt.sp || 1.6, o = ctx.obb;
  const own = (x, z) => { const q = nearest(x, z, act); return q.d * slope >= rise ? -1 : q.e.id; };
  const hAt = (x, z) => yE + Math.min(rise, nearest(x, z, act).d * slope);
  const P = [];
  const add = (x, z) => P.push(x, z);
  for (const e of E) { const m = Math.max(1, Math.ceil(e.L / sp)); for (let j = 0; j < m; j++) add(e.ax + e.dx * e.L * j / m, e.az + e.dz * e.L * j / m); }
  const nu = Math.ceil(o.hl * 2 / sp) + 1, nv = Math.ceil(o.hw * 2 / sp) + 1, G = new Int32Array(nu * nv).fill(-1), GO = new Int32Array(nu * nv);
  const gp = (i, j) => [o.cx + o.ux * (-o.hl + i * sp) - o.uz * (-o.hw + j * sp), o.cz + o.uz * (-o.hl + i * sp) + o.ux * (-o.hw + j * sp)];
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const [x, z] = gp(i, j);
    if (!inside(x, z, rings) || nearest(x, z, E).d < sp * 0.3) continue;
    G[i * nv + j] = P.length / 2; GO[i * nv + j] = own(x, z); add(x, z);
  }
  // ridge, valley and plateau-edge points
  const bis = (i0, j0, i1, j1) => {
    let [ax, az] = gp(i0, j0), [bx, bz] = gp(i1, j1); const oa = GO[i0 * nv + j0];
    for (let s = 0; s < 7; s++) { const mx = (ax + bx) / 2, mz = (az + bz) / 2; if (own(mx, mz) === oa) { ax = mx; az = mz; } else { bx = mx; bz = mz; } }
    add((ax + bx) / 2, (az + bz) / 2);
  };
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    if (G[i * nv + j] < 0) continue;
    if (i + 1 < nu && G[(i + 1) * nv + j] >= 0 && GO[(i + 1) * nv + j] !== GO[i * nv + j]) bis(i, j, i + 1, j);
    if (j + 1 < nv && G[i * nv + j + 1] >= 0 && GO[i * nv + j + 1] !== GO[i * nv + j]) bis(i, j, i, j + 1);
  }
  const n = P.length / 2, xy = Float64Array.from(P), T = new Delaunator(xy).triangles;
  const H = new Float32Array(n); for (let k = 0; k < n; k++) H[k] = hAt(xy[k * 2], xy[k * 2 + 1]);
  const s1 = Math.sqrt(1 + slope * slope);
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t], b = T[t + 1], c = T[t + 2];
    const ax = xy[a * 2], az = xy[a * 2 + 1], bx = xy[b * 2], bz = xy[b * 2 + 1], cx = xy[c * 2], cz = xy[c * 2 + 1];
    const gx = (ax + bx + cx) / 3, gz = (az + bz + cz) / 3;
    if (!inside(gx, gz, rings)) continue;
    if (!inside((ax + bx) / 2 * 0.98 + gx * 0.02, (az + bz) / 2 * 0.98 + gz * 0.02, rings) ||
        !inside((bx + cx) / 2 * 0.98 + gx * 0.02, (bz + cz) / 2 * 0.98 + gz * 0.02, rings) ||
        !inside((cx + ax) / 2 * 0.98 + gx * 0.02, (cz + az) / 2 * 0.98 + gz * 0.02, rings)) continue;
    const q = nearest(gx, gz, act);
    let nx = 0, nz = 0;
    if (q.d * slope < rise && q.d > 1e-3) { nx = (q.px - gx) / q.d * slope / s1; nz = (q.pz - gz) / q.d * slope / s1; }
    const i0 = S.v(ax, H[a], az, col, ctx.MAT.ROOF, nx + 1e-4, nz), i1 = S.v(bx, H[b], bz, col, ctx.MAT.ROOF, nx + 1e-4, nz), i2 = S.v(cx, H[c], cz, col, ctx.MAT.ROOF, nx + 1e-4, nz);
    S.i3(i0, i1, i2);
  }
  return { hAt, act };
}

// brick-textured vertex (window style 1, no rows: the shader draws running bond only)
const bv = (S, x, y, z, col, u, v) => S.v(x, y, z, col, 1, u, v, [1, 30, 0, 0]);

// gable-end wall filling the roof profile above edge e, plus a white raking cornice (pediment)
function gableEnd(ctx, e, yE, hAt, wc, trim, pediment = true) {
  const S = ctx.S, m = Math.max(4, Math.ceil(e.L / 0.6));
  let top = -1e9, tk = 0; const hs = [];
  for (let j = 0; j <= m; j++) {
    const t = e.L * j / m, x = e.ax + e.dx * t - e.nx * 0.02, z = e.az + e.dz * t - e.nz * 0.02, h = hAt(x, z);
    hs.push(h); if (h > top) { top = h; tk = j; }
  }
  for (let j = 0; j < m; j++) {
    const t0 = e.L * j / m, t1 = e.L * (j + 1) / m;
    const x0 = e.ax + e.dx * t0, z0 = e.az + e.dz * t0, x1 = e.ax + e.dx * t1, z1 = e.az + e.dz * t1;
    const a = bv(S, x0, yE - 0.05, z0, wc, t0, yE - ctx.g), b = bv(S, x1, yE - 0.05, z1, wc, t1, yE - ctx.g);
    const c = bv(S, x1, hs[j + 1], z1, wc, t1, hs[j + 1] - ctx.g), d = bv(S, x0, hs[j], z0, wc, t0, hs[j] - ctx.g);
    S.i3(a, b, c); S.i3(a, c, d);
  }
  if (!pediment || top - yE < 1) return;
  // raking cornices from each end to the apex, standing proud of the wall
  const tA = e.L * tk / m;
  rake(S, e, 0, yE, tA, top, trim); rake(S, e, e.L, yE, tA, top, trim);
  const pt = (t, y) => [e.ax + e.dx * t + e.nx * 0.18, y, e.az + e.dz * t + e.nz * 0.18];
  // tympanum: a white roundel (cartouche) at the centre
  const c = pt(tA, 0);
  const cy = yE + (top - yE) * 0.42, r = Math.min(0.9, (top - yE) * 0.25);
  const base = S.n, nseg = 10;
  S.v(c[0] + e.nx * 0.03, cy, c[2] + e.nz * 0.03, trim);
  for (let j = 0; j <= nseg; j++) { const a = j / nseg * TAU; S.v(c[0] + e.nx * 0.03 + e.dx * Math.cos(a) * r * 1.6, cy + Math.sin(a) * r, c[2] + e.nz * 0.03 + e.dz * Math.cos(a) * r * 1.6, trim); }
  for (let j = 0; j < nseg; j++) S.i3(base, base + 1 + j, base + 2 + j);
}

// a sloped cornice prism on the plane of edge e, from (t0, y0) to (t1, y1) (t along the edge)
const EP = (e, t, out, y) => [e.ax + e.dx * t + e.nx * out, y, e.az + e.dz * t + e.nz * out];
function rake(S, e, t0, y0, t1, y1, col, d = 0.32, h = 0.4) {
  S.quad(EP(e, t0, d, y0 - h), EP(e, t1, d, y1 - h), EP(e, t1, d, y1), EP(e, t0, d, y0), col);
  S.quad(EP(e, t0, -0.6, y0), EP(e, t1, -0.6, y1), EP(e, t1, d, y1), EP(e, t0, d, y0), shade(col, 1.04));
  S.quad(EP(e, t0, 0, y0 - h), EP(e, t1, 0, y1 - h), EP(e, t1, d, y1 - h), EP(e, t0, d, y0 - h), shade(col, 0.8));
}
// a pediment on a wall (edge e), centred at t, width w, from yb up h: brick tympanum, white frame, a cartouche,
// and a short gable roof running back into the main roof
function pediment(ctx, e, t, w, yb, h, wc, rc, back = 5) {
  const S = ctx.S, t0 = t - w / 2, t1 = t + w / 2;
  const a = EP(e, t0, 0.05, yb), b = EP(e, t1, 0.05, yb), c = EP(e, t, 0.05, yb + h);
  const ia = bv(S, a[0], a[1], a[2], wc, t0, yb - ctx.g), ib = bv(S, b[0], b[1], b[2], wc, t1, yb - ctx.g), ic = bv(S, c[0], c[1], c[2], wc, t, yb + h - ctx.g);
  S.i3(ia, ib, ic);
  rake(S, e, t0 - 0.3, yb - 0.1, t, yb + h + 0.25, WHITE); rake(S, e, t1 + 0.3, yb - 0.1, t, yb + h + 0.25, WHITE);
  S.quad(EP(e, t0 - 0.3, 0.4, yb - 0.5), EP(e, t1 + 0.3, 0.4, yb - 0.5), EP(e, t1 + 0.3, 0.4, yb), EP(e, t0 - 0.3, 0.4, yb), WHITE);
  S.quad(EP(e, t0 - 0.3, 0, yb), EP(e, t1 + 0.3, 0, yb), EP(e, t1 + 0.3, 0.4, yb), EP(e, t0 - 0.3, 0.4, yb), WHITE);
  // carved crest: a white cartouche flanked by scrolls
  const cy = yb + h * 0.38, base = S.n, r = Math.min(h * 0.3, 1.0), n = 12, cc = EP(e, t, 0.1, cy);
  S.v(cc[0], cy, cc[2], WHITE);
  for (let j = 0; j <= n; j++) { const q = EP(e, t + Math.cos(j / n * TAU) * r * 0.8, 0.1, cy + Math.sin(j / n * TAU) * r); S.v(q[0], q[1], q[2], WHITE); }
  for (let j = 0; j < n; j++) S.i3(base, base + 1 + j, base + 2 + j);
  for (const sg of [-1, 1]) S.quad(EP(e, t + sg * r * 0.8, 0.08, cy - 0.25), EP(e, t + sg * w * 0.3, 0.08, yb + 0.2), EP(e, t + sg * w * 0.3, 0.08, yb + 0.5), EP(e, t + sg * r * 0.8, 0.08, cy + 0.2), WHITE);
  // roof behind it
  const r0 = EP(e, t0 - 0.3, 0.3, yb), r1 = EP(e, t1 + 0.3, 0.3, yb), rp = EP(e, t, 0.3, yb + h + 0.2);
  const s0 = EP(e, t0 - 0.3, -back, yb), s1 = EP(e, t1 + 0.3, -back, yb), sp = EP(e, t, -back, yb + h + 0.2);
  S.quad(r0, s0, sp, rp, rc, ctx.MAT.ROOF); S.quad(r1, s1, sp, rp, rc, ctx.MAT.ROOF);
}

// wing ends: short outer-ring edges with a convex corner at both ends
function wingEnds(rings, E, minL = 6, maxL = 17) {
  const r = rings[0], n = r.length / 2; let A = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) A += r[j * 2] * r[i * 2 + 1] - r[i * 2] * r[j * 2 + 1];
  const O = E.filter(e => e.ring === 0), out = new Set();
  for (let i = 0; i < O.length; i++) {
    const p = O[(i + O.length - 1) % O.length], e = O[i], q = O[(i + 1) % O.length];
    if (e.L < minL || e.L > maxL || p.L < 4 || q.L < 4) continue;
    const c1 = p.dx * e.dz - p.dz * e.dx, c2 = e.dx * q.dz - e.dz * q.dx;
    if (Math.sign(c1) === Math.sign(A) && Math.sign(c2) === Math.sign(A) && Math.abs(c1) > 0.8 && Math.abs(c2) > 0.8) out.add(e.id);
  }
  return out;
}

// ---------------------------------------------------------------- dormers along the slopes
function dormers(ctx, E, act, yE, rise, slope, opt) {
  const S = ctx.S, MAT = ctx.MAT, sp = opt.sp || 3.1, every = opt.every || 1, w = opt.w || 0.75, dh = opt.dh || 1.9;
  const face = opt.face || WHITE, cheek = opt.cheek || shade(opt.roof, 1.0), rc = opt.roof, avoid = opt.avoid || [];
  const f = 0.75, actIds = new Set(act.map(e => e.id));
  let count = 0;
  for (const e of E) {
    if (!actIds.has(e.id) || e.L < 7) continue;
    const cols = Math.floor(e.L / sp), off = (e.L - cols * sp) / 2;
    for (let k = 0; k < cols; k++) {
      if ((k + (opt.phase || 0)) % every) continue;
      const t = off + (k + 0.5) * sp;
      if (t < 2.6 || t > e.L - 2.6) continue;
      const yb = yE + slope * f - 0.2, yt = yb + dh, back = (yt + 0.25 - yE) / slope;
      if (yE + rise < yt + 0.2) continue;
      const P = (tt, ins) => [e.ax + e.dx * tt - e.nx * ins, e.az + e.dz * tt - e.nz * ins];
      let ok = true;
      for (const [tt, ins] of [[t - w - 0.2, back], [t + w + 0.2, back], [t, back + 0.3], [t - w - 0.2, f], [t + w + 0.2, f]]) {
        const [x, z] = P(tt, ins);
        if (!inside(x, z, ctx.rings) || nearest(x, z, act).e.id !== e.id) { ok = false; break; }
        if (avoid.some(a => Math.hypot(x - a[0], z - a[1]) < a[2])) { ok = false; break; }
      }
      if (!ok) continue;
      count++;
      const v = (tt, ins, y) => { const [x, z] = P(tt, ins); return [x, y, z]; };
      const yAt = ins => yE + slope * ins;
      // front face with the window
      S.quad(v(t - w, f, yb), v(t + w, f, yb), v(t + w, f, yt), v(t - w, f, yt), face);
      S.quad(v(t - w * 0.62, f - 0.03, yb + 0.25), v(t + w * 0.62, f - 0.03, yb + 0.25), v(t + w * 0.62, f - 0.03, yt - 0.25), v(t - w * 0.62, f - 0.03, yt - 0.25), [40, 46, 54], MAT.GLASS);
      S.quad(v(t - 0.03, f - 0.04, yb + 0.25), v(t + 0.03, f - 0.04, yb + 0.25), v(t + 0.03, f - 0.04, yt - 0.25), v(t - 0.03, f - 0.04, yt - 0.25), face);
      // cheeks down to the slope
      for (const s of [-1, 1]) S.quad(v(t + s * w, f, yb), v(t + s * w, back, yAt(back) - 0.1), v(t + s * w, back, yt), v(t + s * w, f, yt), cheek);
      // little gable roof, ridge running back into the main slope
      const ov = 0.12, yr = yt + (opt.gable === false ? 0.05 : w * 0.8);
      const a0 = v(t - w - ov, f - ov, yt), a1 = v(t + w + ov, f - ov, yt), r0 = v(t, f - ov, yr), b0 = v(t - w - ov, back + 0.3, yt), b1 = v(t + w + ov, back + 0.3, yt), r1 = v(t, back + 0.3, yr);
      S.quad(a0, b0, r1, r0, rc, MAT.ROOF); S.quad(a1, b1, r1, r0, rc, MAT.ROOF);
      if (opt.gable !== false) S.tri(v(t - w - ov, f - ov - 0.01, yt), v(t + w + ov, f - ov - 0.01, yt), v(t, f - ov - 0.01, yr), face);
    }
  }
  return count;
}
// chimneys at the measured LiDAR spikes (hs.W.lm 'chimney' records inside the footprint)
function chimneys(ctx, E, hAt, recs, avoid, col) {
  for (const l of recs) {
    const [, x, z, , hmax, , half] = l;
    if (avoid.some(a => Math.hypot(x - a[0], z - a[1]) < a[2])) continue;
    const q = nearest(x, z, E), yaw = q.e ? Math.atan2(-q.e.dz, q.e.dx) : 0, top = ctx.H(x, z) + hmax;
    const yb = hAt(x, z) - 0.6;
    if (top < yb + 1) continue;
    ctx.S.box(x, z, yb, top - 0.25, Math.max(0.55, half * 0.55), Math.max(1.0, half * 0.9), yaw, col);
    ctx.S.box(x, z, top - 0.25, top, Math.max(0.55, half * 0.55) + 0.1, Math.max(1.0, half * 0.9) + 0.1, yaw, shade(col, 0.8));
  }
}

// ---------------------------------------------------------------- tower kit (local frame at x,z rotated by yaw)
function kit(S, x, z, yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const L = (a, b) => [x + a * c + b * s, z - a * s + b * c];
  const K = {
    box: (y0, y1, ha, hb, col, m = 0) => S.box(x, z, y0, y1, ha, hb ?? ha, yaw, col, m),
    boxAt: (a, b, y0, y1, ha, hb, col, m = 0) => { const p = L(a, b); S.box(p[0], p[1], y0, y1, ha, hb, yaw, col, m); },
    cyl: (y0, y1, r0, r1, n, col, m = 0, cap = true) => S.cyl(x, z, y0, y1, r0, r1, n, col, m, cap, -yaw + Math.PI / n),
    cylAt: (a, b, y0, y1, r0, r1, n, col) => { const p = L(a, b); S.cyl(p[0], p[1], y0, y1, r0, r1, n, col); },
    dome: (y, r, h, col, seg = 16) => S.blob(x, y, z, r, h, r, col, 0, seg, 10, true),
    ball: (y, r, col) => S.blob(x, y, z, r, r, r, col, 0, 8, 6),
    ballAt: (a, b, y, r, col) => { const p = L(a, b); S.blob(p[0], y, p[1], r, r, r, col, 0, 6, 4); },
    // the four faces of a square of half size h: centre, outward normal, tangent
    faces: h => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => {
      const p = L(a * h, b * h), n = [a * c + b * s, -a * s + b * c], t = [-n[1], n[0]];
      return { x: p[0], z: p[1], nx: n[0], nz: n[1], tx: t[0], tz: t[1] };
    }),
    // round-headed opening (dark) or framed window on a face: width w, from y0 to y1 (top of the arch)
    arch: (f, off, w, y0, y1, col = DARK, out = 0.03, m = 0) => {
      const cx = f.x + f.tx * off + f.nx * out, cz = f.z + f.tz * off + f.nz * out, r = w / 2, ys = Math.max(y0, y1 - r);
      S.quad([cx - f.tx * r, y0, cz - f.tz * r], [cx + f.tx * r, y0, cz + f.tz * r], [cx + f.tx * r, ys, cz + f.tz * r], [cx - f.tx * r, ys, cz - f.tz * r], col, m);
      const base = S.n, nseg = 6; S.v(cx, ys, cz, col, m);
      for (let j = 0; j <= nseg; j++) { const a = Math.PI * j / nseg; S.v(cx + f.tx * Math.cos(a) * r, ys + Math.sin(a) * r, cz + f.tz * Math.cos(a) * r, col, m); }
      for (let j = 0; j < nseg; j++) S.i3(base, base + 1 + j, base + 2 + j);
    },
    rect: (f, off, w, y0, y1, col, out = 0.03, m = 0) => {
      const cx = f.x + f.tx * off + f.nx * out, cz = f.z + f.tz * off + f.nz * out, r = w / 2;
      S.quad([cx - f.tx * r, y0, cz - f.tz * r], [cx + f.tx * r, y0, cz + f.tz * r], [cx + f.tx * r, y1, cz + f.tz * r], [cx - f.tx * r, y1, cz - f.tz * r], col, m);
    },
    disc: (f, off, y, r, col, out = 0.04) => {
      const cx = f.x + f.tx * off + f.nx * out, cz = f.z + f.tz * off + f.nz * out, base = S.n, nseg = 12; S.v(cx, y, cz, col);
      for (let j = 0; j <= nseg; j++) { const a = TAU * j / nseg; S.v(cx + f.tx * Math.cos(a) * r, y + Math.sin(a) * r, cz + f.tz * Math.cos(a) * r, col); }
      for (let j = 0; j < nseg; j++) S.i3(base, base + 1 + j, base + 2 + j);
    },
    // see-through balustrade round a square, with corner posts (and urns)
    balustrade: (y, h, hh, col, urns = true) => {
      const P4 = [L(-hh, -hh), L(hh, -hh), L(hh, hh), L(-hh, hh)];
      for (let k = 0; k < 4; k++) {
        const a = P4[k], b = P4[(k + 1) % 4], Ln = Math.hypot(b[0] - a[0], b[1] - a[1]), win = [0, Math.round(h * 10), 0, 0];
        const i0 = S.v(a[0], y, a[1], col, 8, 0, 0, win), i1 = S.v(b[0], y, b[1], col, 8, Ln, 0, win), i2 = S.v(b[0], y + h, b[1], col, 8, Ln, h, win), i3 = S.v(a[0], y + h, a[1], col, 8, 0, h, win);
        S.i3(i0, i1, i2); S.i3(i0, i2, i3);
        S.box(a[0], a[1], y, y + h + 0.1, 0.22, 0.22, yaw, col);
        if (urns) { S.cyl(a[0], a[1], y + h + 0.1, y + h + 0.35, 0.12, 0.2, 6, col); S.blob(a[0], y + h + 0.5, a[1], 0.2, 0.25, 0.2, col, 0, 6, 4); }
      }
      // a ledge under it
      S.box(x, z, y - 0.05, y + 0.02, hh + 0.12, hh + 0.12, yaw, col);
    },
  };
  return K;
}

// yaw of the footprint edge nearest a point (towers line up with their range)
function yawAt(E, x, z) { const q = nearest(x, z, E); return q.e ? Math.atan2(-q.e.dz, q.e.dx) : 0; }

// Lowell: brick shaft with a round-headed window, white arcaded belfry, balustrades, octagonal lantern, blue dome,
// small lantern and a tall gilded spire with a weathervane
function lowellTower(ctx, E, l, yb, wc) {
  const [, x, z, , hmax, , half] = l, top = ctx.H(x, z) + hmax, T = top - yb, k = T / 41;
  const K = kit(ctx.S, x, z, yawAt(E, x, z)), w = Math.min(half, 5.0), Y = v => yb + v * k;
  K.box(yb - 4, Y(11.4), w, w, wc, 0);
  for (const f of K.faces(w)) { K.arch(f, 0, 1.5, Y(5.6), Y(9.6), WHITE, 0.03); K.arch(f, 0, 1.1, Y(5.8), Y(9.35), [44, 52, 62], 0.05, 5); }
  K.box(Y(11.0), Y(11.7), w + 0.3, w + 0.3, WHITE);
  K.balustrade(Y(11.7), 1.0, w + 0.05, WHITE);
  const w2 = w * 0.74;
  K.box(Y(11.7), Y(13.0), w2 + 0.15, w2 + 0.15, WHITE);
  K.box(Y(13.0), Y(19.8), w2, w2, WHITE);
  for (const f of K.faces(w2)) for (const o of [-1, 0, 1]) K.arch(f, o * w2 * 0.6, w2 * 0.32, Y(14.2), Y(19.0), DARK);
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) K.boxAt(a * w2, b * w2, Y(13.0), Y(19.8), 0.3, 0.3, WHITE);
  K.box(Y(19.8), Y(20.8), w2 + 0.35, w2 + 0.35, WHITE);
  K.balustrade(Y(20.8), 0.9, w2 + 0.15, WHITE);
  const w3 = w * 0.52;
  K.box(Y(20.8), Y(24.6), w3, w3, WHITE);
  K.box(Y(24.6), Y(25.0), w3 + 0.2, w3 + 0.2, WHITE);
  const r4 = w * 0.42;
  K.cyl(Y(25.0), Y(29.0), r4, r4, 8, WHITE);
  // lantern openings: 4 arches on the cardinal faces of the octagon
  for (const KK of [K, kit(ctx.S, x, z, yawAt(E, x, z) + Math.PI / 4)]) for (const f of KK.faces(r4 * Math.cos(Math.PI / 8))) KK.arch(f, 0, r4 * 0.5, Y(25.6), Y(28.4), DARK, 0.04);
  K.cyl(Y(29.0), Y(29.5), r4 + 0.25, r4 + 0.25, 8, WHITE);
  K.dome(Y(29.4), r4 + 0.05, 2.7 * k, [52, 90, 160]);
  K.cyl(Y(31.8), Y(33.6), w * 0.15, w * 0.15, 8, WHITE);
  K.dome(Y(33.6), w * 0.16, 0.6 * k, GOLD, 8);
  K.cyl(Y(34.1), Y(39.3), 0.22, 0.04, 6, WHITE);
  K.ball(Y(38.6), 0.3, GOLD);
  K.cyl(Y(39.3), top, 0.05, 0.02, 4, GOLD);
  K.boxAt(0.5, 0, top - 1.0, top - 0.6, 0.6, 0.03, GOLD);
}
// Eliot: brick shaft with white quoins and a clock, white balustrade, columned belfry, drum and a copper-green dome
function eliotTower(ctx, E, l, yb, wc) {
  const [, x, z, , hmax, , half] = l, top = ctx.H(x, z) + hmax, T = top - yb;
  const K = kit(ctx.S, x, z, yawAt(E, x, z)), w = Math.min(half, 4.7), Y = v => yb + v * T;
  K.box(yb - 6, Y(0.27), w, w, wc);
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) K.boxAt(a * (w - 0.3), b * (w - 0.3), yb - 6, Y(0.27), 0.35, 0.35, WHITE);
  for (const f of K.faces(w)) { K.disc(f, 0, Y(0.17), w * 0.33, WHITE); K.disc(f, 0, Y(0.17), w * 0.28, [236, 232, 216], 0.06); }
  K.box(Y(0.27), Y(0.30), w + 0.35, w + 0.35, WHITE);
  K.balustrade(Y(0.30), 1.0, w + 0.2, WHITE);
  const w2 = w * 0.8;
  K.box(Y(0.30), Y(0.39), w2, w2, WHITE);
  K.box(Y(0.39), Y(0.405), w2 + 0.15, w2 + 0.15, WHITE);
  const w3 = w * 0.62;
  K.box(Y(0.405), Y(0.62), w3, w3, WHITE);
  for (const f of K.faces(w3)) K.arch(f, 0, w3 * 0.7, Y(0.44), Y(0.60), DARK);
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) for (const [da, db] of [[0, 0.45], [0.45, 0]]) K.cylAt(a * (w3 + 0.25) - a * da, b * (w3 + 0.25) - b * db, Y(0.405), Y(0.62), 0.3, 0.26, 8, WHITE);
  K.box(Y(0.62), Y(0.66), w3 + 0.65, w3 + 0.65, WHITE);
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { K.cylAt(a * w3, b * w3, Y(0.66), Y(0.68), 0.15, 0.3, 6, WHITE); K.ballAt(a * w3, b * w3, Y(0.69), 0.32, WHITE); }
  const r = w * 0.56;
  K.cyl(Y(0.66), Y(0.73), r, r, 14, WHITE);
  K.cyl(Y(0.73), Y(0.745), r + 0.12, r + 0.12, 14, WHITE);
  K.dome(Y(0.74), r, T * 0.1, [62, 150, 118]);
  K.cyl(Y(0.835), Y(0.86), 0.35, 0.2, 8, GOLD);
  K.ball(Y(0.88), 0.45, GOLD);
  K.cyl(Y(0.89), top, 0.06, 0.03, 4, GOLD);
  K.boxAt(0, 0, Y(0.95), Y(0.955), 0.5, 0.04, GOLD);
}
// Dunster (after Tom Tower, Christ Church Oxford): broad brick tower, white balustrade, square clock stage,
// octagonal arcaded belfry and a red ogee dome under a gilded finial
function dunsterTower(ctx, E, l, yb, wc) {
  const [, x, z, , hmax, , half] = l, top = ctx.H(x, z) + hmax, T = top - yb;
  const K = kit(ctx.S, x, z, yawAt(E, x, z)), w = Math.min(half, 5.6), Y = v => yb + v * T;
  K.box(yb - 6, Y(0.19), w, w, wc);
  K.box(Y(0.17), Y(0.20), w + 0.3, w + 0.3, WHITE);
  K.balustrade(Y(0.20), 1.0, w + 0.1, WHITE);
  const w2 = w * 0.7;
  K.box(Y(0.20), Y(0.26), w2 + 0.4, w2 + 0.4, WHITE);
  K.box(Y(0.26), Y(0.47), w2, w2, WHITE);
  for (const f of K.faces(w2)) { K.disc(f, 0, Y(0.37), w2 * 0.42, [178, 52, 40]); K.disc(f, 0, Y(0.37), w2 * 0.3, [190, 64, 48], 0.06); }
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { K.boxAt(a * w2, b * w2, Y(0.26), Y(0.5), 0.45, 0.45, WHITE); K.ballAt(a * w2, b * w2, Y(0.52), 0.35, WHITE); }
  K.box(Y(0.47), Y(0.49), w2 + 0.25, w2 + 0.25, WHITE);
  const r = w * 0.5, ap = r * Math.cos(Math.PI / 8);
  K.cyl(Y(0.49), Y(0.72), r, r, 8, WHITE);
  for (const f of K.faces(ap)) K.arch(f, 0, r * 0.5, Y(0.52), Y(0.69), DARK, 0.04);
  { // openings on the diagonal faces too
    const K2 = kit(ctx.S, x, z, yawAt(E, x, z) + Math.PI / 4);
    for (const f of K2.faces(ap)) K2.arch(f, 0, r * 0.5, Y(0.52), Y(0.69), DARK, 0.04);
  }
  K.cyl(Y(0.72), Y(0.745), r + 0.25, r + 0.25, 8, WHITE);
  // ogee dome: swelling out then pinching in to the finial
  const red = [176, 58, 42], prof = [[0, 0.98], [0.15, 1.04], [0.35, 0.96], [0.55, 0.72], [0.75, 0.42], [0.9, 0.2], [1, 0.08]], dh = T * 0.12, y0 = Y(0.745);
  for (let j = 0; j + 1 < prof.length; j++) K.cyl(y0 + prof[j][0] * dh, y0 + prof[j + 1][0] * dh, r * prof[j][1], r * prof[j + 1][1], 8, red, 0, false);
  K.cyl(y0 + dh, y0 + dh + 0.6, 0.25, 0.25, 8, GOLD);
  K.ball(y0 + dh + 0.95, 0.42, GOLD);
  K.cyl(y0 + dh + 1.3, top, 0.07, 0.03, 4, GOLD);
  K.boxAt(0, 0, top - 1.6, top - 1.5, 0.5, 0.05, GOLD);
}

// ---------------------------------------------------------------- the neo-Georgian House kit
function house(ctx, o) {
  const { S, g, rings } = ctx, E = edgeList(rings);
  const yE = g + o.eave, wc = ctx.wc, rc = ctx.rc, trim = WHITE;
  const recs = (ctx.W && ctx.W.lm || []).filter(l => l[0] === 'tower' && (inside(l[1], l[2], rings) || nearest(l[1], l[2], E).d < 3));
  const towers = recs.filter(l => l[3] !== 'chimney' && l[3] !== 'stack');
  const avoid = towers.map(l => [l[1], l[2], Math.min(l[6], 6) * 1.6 + 1.5]);
  const gables = o.gables ? wingEnds(rings, E) : new Set();
  // walls with Georgian sash windows; limestone base, belt course above the ground floor, white cornice
  const fh = o.eave / (o.floors + 0.25);
  for (const r of rings) ctx.walls(r, ctx.y0, yE, wc, { style: 1, fh, floors: o.floors, base: g });
  ctx.band(rings, ctx.y0, g + 0.9, 0.06, LIME, true);
  ctx.band(rings, g + fh - 0.14, g + fh + 0.08, 0.05, LIME, true);
  ctx.band(rings, yE - 0.55, yE, 0.32, trim, true, true);
  // slate hip roof following every wing, with gable ends where wings stop
  const { hAt, act } = hipRoof(ctx, rings, yE, o.rise, o.slope, rc, { E, gables, sp: o.sp });
  for (const e of E) if (gables.has(e.id)) gableEnd(ctx, e, yE, hAt, wc, trim, true);
  try { dormers(ctx, E, act, yE, o.rise, o.slope, { roof: rc, cheek: shade(rc, 0.85), every: o.dormEvery || 1, phase: o.dormPhase || 0, avoid, dh: 1.8 }); } catch (e) { void e; }
  try { chimneys(ctx, E, hAt, recs.filter(l => l[3] === 'chimney'), avoid, wc); } catch (e) { void e; }
  for (const t of towers) {
    try { o.tower(ctx, E, t, hAt(t[1], t[2]) - 1, wc); } catch (e) { void e; }
    if (o.pediment) try {   // the pediment under the tower (on the courtyard side for Lowell)
      // the wall the tower stands behind: nearest edge line whose foot lies well inside the edge
      let best = null;
      for (const e of E) {
        if (e.L < 9 || (o.pediment === 'court' && e.ring === 0)) continue;
        const tt = (t[1] - e.ax) * e.dx + (t[2] - e.az) * e.dz, d = -((t[1] - e.ax) * e.nx + (t[2] - e.az) * e.nz);
        if (tt < 3 || tt > e.L - 3 || d < 0 || d > 14) continue;
        if (!best || d < best.d) best = { e, t: tt, d };
      }
      if (best) {
        const w = Math.min(best.e.L - 1, Math.min(t[6], 6) * 2 + 5), tc = Math.max(w / 2 + 0.3, Math.min(best.e.L - w / 2 - 0.3, best.t));
        pediment(ctx, best.e, tc, w, yE, Math.min(4.2, o.rise), wc, rc, Math.max(3, best.d));
      }
    } catch (e) { void e; }
  }
  ctx.collisionTop = yE;
}

// ---------------------------------------------------------------- Victorian Yard dormitories
// curvilinear (Flemish) gable slab on a face: centre at local (u, v) on the face, outward normal along ±v
function shapedGable(ctx, u, v, sg, w, yb, h, wc, stone, across = false) {
  const S = ctx.S, P = across ? (a, b, y) => ctx.P(u + b * sg, v + a, y) : (a, b, y) => ctx.P(u + a, v + b * sg, y);
  // outline (half, from bottom right round to bottom left), in (s, y) — steps, ogee shoulders, round top
  const R = [[1, 0], [1, 0.2], [0.82, 0.24], [0.8, 0.36], [0.62, 0.42], [0.55, 0.6], [0.4, 0.66], [0.36, 0.78]];
  for (let j = 0; j <= 6; j++) { const a = j / 6 * Math.PI / 2; R.push([0.36 * Math.cos(a), 0.78 + 0.22 * Math.sin(a)]); }
  const pts = [...R, ...R.slice().reverse().slice(1).map(([s, y]) => [-s, y])].filter((p, i, A) => i === 0 || p[0] !== A[i - 1][0] || p[1] !== A[i - 1][1]);
  const hw = w / 2, th = 0.5;
  for (const side of [th / 2, -th / 2]) {
    const base = S.n, c = P(0, side, yb + h * 0.4);
    S.v(c[0], c[1], c[2], wc, 1, 0, c[1] - ctx.g, [1, 30, 0, 0]);
    for (const [s, y] of pts) { const p = P(s * hw, side, yb + y * h); bv(S, p[0], p[1], p[2], wc, s * hw, p[1] - ctx.g); }
    for (let j = 0; j + 1 < pts.length; j++) S.i3(base, base + 1 + j, base + 2 + j);
  }
  for (let j = 0; j + 1 < pts.length; j++) {   // stone coping round the outline
    const [s0, y0] = pts[j], [s1, y1] = pts[j + 1];
    const a = P(s0 * hw, -th / 2 - 0.08, yb + y0 * h), b = P(s1 * hw, -th / 2 - 0.08, yb + y1 * h), c = P(s1 * hw, th / 2 + 0.08, yb + y1 * h), d = P(s0 * hw, th / 2 + 0.08, yb + y0 * h);
    const up = 0.18; S.quad(a, b, c, d, stone);
    S.quad(a, b, [b[0], b[1] - up, b[2]], [a[0], a[1] - up, a[2]], stone);
    S.quad(d, c, [c[0], c[1] - up, c[2]], [d[0], d[1] - up, d[2]], stone);
  }
  // roundel and a finial
  const ctr = P(0, th / 2 + 0.03, yb + h * 0.62), r = Math.min(0.7, w * 0.12), base = S.n, n = 12;
  const tx = (P(1, 0, 0)[0] - P(0, 0, 0)[0]), tz = (P(1, 0, 0)[2] - P(0, 0, 0)[2]);
  S.v(ctr[0], ctr[1], ctr[2], stone);
  for (let j = 0; j <= n; j++) { const a = j / n * TAU; S.v(ctr[0] + tx * Math.cos(a) * r, ctr[1] + Math.sin(a) * r, ctr[2] + tz * Math.cos(a) * r, stone); }
  for (let j = 0; j < n; j++) S.i3(base, base + 1 + j, base + 2 + j);
  const tp = P(0, 0, yb + h); ctx.S.cyl(tp[0], tp[2], tp[1], tp[1] + 0.9, 0.12, 0.02, 4, [40, 40, 42]);
}
// steep pointed gable (Matthews) with stone coping, two pointed windows and an apex finial
function pointedGable(ctx, u, v, sg, w, yb, h, wc, stone) {
  const S = ctx.S, P = (a, b, y) => ctx.P(u + a, v + b * sg, y), hw = w / 2;
  const a = P(-hw, 0, yb), b = P(hw, 0, yb), c = P(0, 0, yb + h);
  const ia = bv(S, a[0], a[1], a[2], wc, -hw, a[1] - ctx.g), ib = bv(S, b[0], b[1], b[2], wc, hw, b[1] - ctx.g), ic = bv(S, c[0], c[1], c[2], wc, 0, c[1] - ctx.g);
  S.i3(ia, ib, ic);
  for (const s of [-1, 1]) {   // coping
    const L = Math.hypot(hw, h), k = 6;
    for (let j = 0; j < k; j++) {
      const t0 = j / k, t1 = (j + 1) / k;
      const p0 = P(s * hw * (1 - t0), -0.15, yb + h * t0), p1 = P(s * hw * (1 - t1), -0.15, yb + h * t1), q0 = P(s * hw * (1 - t0), 0.25, yb + h * t0), q1 = P(s * hw * (1 - t1), 0.25, yb + h * t1);
      S.quad(p0, p1, [p1[0], p1[1] + 0.3, p1[2]], [p0[0], p0[1] + 0.3, p0[2]], stone);
      S.quad(q0, q1, [q1[0], q1[1] + 0.3, q1[2]], [q0[0], q0[1] + 0.3, q0[2]], stone);
      S.quad([p0[0], p0[1] + 0.3, p0[2]], [p1[0], p1[1] + 0.3, p1[2]], [q1[0], q1[1] + 0.3, q1[2]], [q0[0], q0[1] + 0.3, q0[2]], stone);
      void L;
    }
  }
  // gable windows: a pointed pair
  for (const s of [-0.55, 0.55]) {
    const y0 = yb + 0.4, y1 = yb + Math.min(h * 0.45, 2.6), x0 = s - 0.32, x1 = s + 0.32;
    const q = (aa, y) => P(aa, 0.04, y);
    S.quad(q(x0 - 0.1, y0 - 0.12), q(x1 + 0.1, y0 - 0.12), q(x1 + 0.1, y1), q(x0 - 0.1, y1), stone);
    S.tri(q(x0 - 0.1, y1), q(x1 + 0.1, y1), q(s, y1 + 0.55), stone);
    S.quad(q(x0, y0), q(x1, y0), q(x1, y1), q(x0, y1), [42, 48, 56], 5);
    S.tri(q(x0, y1), q(x1, y1), q(s, y1 + 0.4), [42, 48, 56], 5);
  }
  const tp = P(0, 0, yb + h + 0.2);
  S.cyl(tp[0], tp[2], tp[1], tp[1] + 1.2, 0.2, 0.02, 4, stone);
}
// a mansard on a rectangle of the building axes: steep lower slopes to yE+r1 (inset m), then a low hip to yE+r2
function mansard(ctx, u, v, hu, hv, yE, r1, m, r2, col) {
  const S = ctx.S, P = ctx.P, R = ctx.MAT.ROOF;
  const a = [P(u - hu, v - hv, yE), P(u + hu, v - hv, yE), P(u + hu, v + hv, yE), P(u - hu, v + hv, yE)];
  const b = [P(u - hu + m, v - hv + m, yE + r1), P(u + hu - m, v - hv + m, yE + r1), P(u + hu - m, v + hv - m, yE + r1), P(u - hu + m, v + hv - m, yE + r1)];
  for (let k = 0; k < 4; k++) S.quad(a[k], a[(k + 1) % 4], b[(k + 1) % 4], b[k], col, R);
  const ihu = hu - m, ihv = hv - m, ins = Math.min(ihu, ihv), e = Math.max(0, ihu - ins);
  const r0 = P(u - e, v, yE + r2), rr = P(u + e, v, yE + r2), c = shade(col, 1.04);
  S.quad(b[0], b[1], rr, r0, c, R); S.quad(b[2], b[3], r0, rr, c, R); S.tri(b[3], b[0], r0, c, R); S.tri(b[1], b[2], rr, c, R);
}
// dormers on a straight run of a slope (building axes): face at v = vf (sign sg = outward), from u0..u1 every sp
function runDormers(ctx, us, vf, sg, yb, w, dh, back, face, rc, gableTop = true) {
  const S = ctx.S, P = (a, b, y) => ctx.P(a, vf - sg * b, y);
  for (const u of us) {
    S.quad(P(u - w, 0, yb), P(u + w, 0, yb), P(u + w, 0, yb + dh), P(u - w, 0, yb + dh), face);
    S.quad(P(u - w * 0.65, -0.03, yb + 0.2), P(u + w * 0.65, -0.03, yb + 0.2), P(u + w * 0.65, -0.03, yb + dh - 0.2), P(u - w * 0.65, -0.03, yb + dh - 0.2), [40, 46, 54], ctx.MAT.GLASS);
    for (const s of [-1, 1]) S.quad(P(u + s * w, 0, yb), P(u + s * w, back, yb + 0.2), P(u + s * w, back, yb + dh), P(u + s * w, 0, yb + dh), shade(rc, 0.9));
    const yr = yb + dh + (gableTop ? w * 0.9 : 0.1), ov = 0.12;
    S.quad(P(u - w - ov, -ov, yb + dh), P(u - w - ov, back, yb + dh), P(u, back, yr), P(u, -ov, yr), rc, ctx.MAT.ROOF);
    S.quad(P(u + w + ov, -ov, yb + dh), P(u + w + ov, back, yb + dh), P(u, back, yr), P(u, -ov, yr), rc, ctx.MAT.ROOF);
    if (gableTop) S.tri(P(u - w - ov, -ov - 0.01, yb + dh), P(u + w + ov, -ov - 0.01, yb + dh), P(u, -ov - 0.01, yr), face);
  }
}

function weld(ctx) {
  const { g, P } = ctx, yE = g + ctx.eave, wc = ctx.wc, rc = ctx.rc, stone = BROWN, top = g + Math.max(ctx.top, ctx.eave + 6);
  const fh = ctx.eave / 4.15;
  for (const r of ctx.rings) ctx.walls(r, ctx.y0, yE, wc, { style: 1, fh, floors: 4, base: g + 0.5 });
  ctx.band(ctx.rings, ctx.y0, g + 1.1, 0.08, [168, 160, 150], true);   // granite basement
  for (let f = 1; f <= 3; f++) ctx.band(ctx.rings, g + 0.5 + fh * f + 0.1, g + 0.5 + fh * f + 0.38, 0.05, stone, true);   // sandstone sill courses
  ctx.band(ctx.rings, g + 0.5 + fh * 0.62, g + 0.5 + fh * 0.62 + 0.25, 0.05, stone, true);
  ctx.band(ctx.rings, yE - 0.6, yE, 0.3, stone, true, true);
  // central range: mansard with dormers
  mansard(ctx, 0, 0.15, 22.0, 7.75, yE, 4.6, 1.7, 5.8, rc);
  const pav = [[-10.1, 4.3], [10.65, 4.5]];
  const bays = [-19.6, -17.2, -3.4, -1.1, 1.2, 3.5, 17.6, 19.8].filter(u => !pav.some(([c, h]) => Math.abs(u - c) < h + 1));
  for (const sg of [-1, 1]) runDormers(ctx, bays, 0.15 + sg * 7.75 - sg * 0.55, sg, yE + 0.9, 0.7, 2.5, 1.6, wc, rc, false);
  // pavilions: projecting bays carried up as tall hipped "towers" with an attic storey, shaped gables on both fronts
  for (const [uc, hh] of pav) {
    ctx.block(uc, 0.1, hh, hh, yE - 0.2, yE + 2.8, wc, { style: 1, fh: 2.8, floors: 1, base: yE });
    ctx.band([new Float32Array([...P(uc - hh, 0.1 - hh), ...P(uc + hh, 0.1 - hh), ...P(uc + hh, 0.1 + hh), ...P(uc - hh, 0.1 + hh)].filter((_, i) => i % 3 !== 1))], yE + 2.5, yE + 2.9, 0.25, stone, true, true);
    const yt = Math.min(top - 0.8, yE + 10.0), c = [P(uc - hh, 0.1 - hh, yE + 2.8), P(uc + hh, 0.1 - hh, yE + 2.8), P(uc + hh, 0.1 + hh, yE + 2.8), P(uc - hh, 0.1 + hh, yE + 2.8)];
    const ti = hh * 0.3, t4 = [P(uc - ti, 0.1 - ti, yt), P(uc + ti, 0.1 - ti, yt), P(uc + ti, 0.1 + ti, yt), P(uc - ti, 0.1 + ti, yt)];
    for (let k = 0; k < 4; k++) ctx.S.quad(c[k], c[(k + 1) % 4], t4[(k + 1) % 4], t4[k], rc, ctx.MAT.ROOF);
    ctx.S.quad(t4[0], t4[1], t4[2], t4[3], shade(rc, 0.8), ctx.MAT.ROOF);
    const f = P(uc, 0.1, yt); ctx.S.cyl(f[0], f[2], yt, top, 0.1, 0.02, 4, [40, 40, 42]);
    for (const [sg, vf] of [[-1, -9.6], [1, 9.75]]) {
      ctx.gable(uc, vf - sg * 2.6, hh - 0.2, 2.6, yE, 5.2, rc, wc, true);
      shapedGable(ctx, uc, vf, sg, hh * 2 - 0.4, yE, 6.2, wc, stone);
    }
  }
  // shaped gables on the end walls, and chimneys
  for (const [sg, ue] of [[-1, -22.0], [1, 22.0]]) shapedGable(ctx, ue, 0.6, sg, 7.0, yE, 6.0, wc, stone, true);
  for (const [u, v] of [[-16.5, 3.5], [16.5, 3.5], [-3.5, -3.0], [3.5, -3.0], [-21, -3.5], [21, -3.5]]) ctx.chimney(u, v, yE + 3, yE + 8.2, wc);
  ctx.collisionTop = yE;
}

function matthews(ctx) {
  const { g, P } = ctx, yE = g + ctx.eave, wc = ctx.wc, rc = ctx.rc, stone = BROWN, top = g + ctx.top;
  const fh = (ctx.eave - 1.2) / 4.1;
  for (const r of ctx.rings) ctx.walls(r, ctx.y0, yE, wc, { style: 7, fh, floors: 4, base: g + 1.2 });
  ctx.band(ctx.rings, ctx.y0, g + 1.2, 0.08, [150, 112, 92], true);
  for (let f = 1; f <= 4; f++) ctx.band(ctx.rings, g + 1.2 + fh * f - 0.05, g + 1.2 + fh * f + 0.25, 0.05, stone, true);
  ctx.band(ctx.rings, g + 1.2 + fh * 0.2, g + 1.2 + fh * 0.2 + 0.2, 0.05, stone, true);
  ctx.band(ctx.rings, yE - 0.5, yE, 0.28, stone, true, true);
  // steep slate roof: lower slopes to the measured rise, then a low ridge
  const o = ctx.obb, rise = Math.max(ctx.rise, 3.0);
  mansard(ctx, 0, 0, o.hl, o.hw - 0.05, yE, rise + 0.4, 1.9, rise + 1.5, rc);
  // gabled dormers on both long slopes
  const us = [-23, -19.6, -16.2, -12.8, 0, 12.8, 16.2, 19.6, 23];
  for (const sg of [-1, 1]) runDormers(ctx, us, sg * (o.hw - 0.05) - sg * 0.9, sg, yE + 0.8, 0.65, 2.0, 1.4, WHITE, rc, true);
  // two cross gables (steep, stone-coped) running through the block, centred on the pavilions
  const gh = Math.max(4.5, top - yE - 0.4);
  for (const uc of [-6.6, 6.6]) {
    ctx.gable(uc, 0, 4.2, o.hw - 0.1, yE, gh - 0.3, rc, wc, true);
    for (const sg of [-1, 1]) pointedGable(ctx, uc, sg * (o.hw - 0.05), sg, 8.4, yE, gh - 0.3, wc, stone);
  }
  // Gothic entrance porches on the Yard (east) front
  for (const uc of [-18.8, 18.8]) {
    const v = -o.hw - 1.0;
    ctx.block(uc, v, 1.9, 1.05, g - 0.3, g + 3.4, wc, {});
    ctx.gable(uc, v - 0.15, 2.05, 1.25, g + 3.4, 2.4, rc, wc, true);
    const f = P(uc, v - 1.08, 0), tx = o.ux, tz = o.uz;
    ctx.S.quad([f[0] - tx * 1.0, g, f[2] - tz * 1.0], [f[0] + tx * 1.0, g, f[2] + tz * 1.0], [f[0] + tx * 1.0, g + 2.2, f[2] + tz * 1.0], [f[0] - tx * 1.0, g + 2.2, f[2] - tz * 1.0], DARK);
    ctx.S.tri([f[0] - tx * 1.0, g + 2.2, f[2] - tz * 1.0], [f[0] + tx * 1.0, g + 2.2, f[2] + tz * 1.0], [f[0], g + 3.1, f[2]], DARK);
    ctx.box(uc, v - 1.0, g + 3.3, g + 3.5, 2.1, 0.12, stone);
    ctx.box(uc, v - 1.0, g - 0.3, g + 0.5, 2.6, 1.6, [170, 165, 155]);   // steps
  }
  for (const [u, v] of [[-24.5, 2], [24.5, 2], [-12, 3], [12, 3], [0, -3]]) ctx.chimney(u, v, yE + 2, yE + rise + 4.2, wc);
  ctx.collisionTop = yE;
}

const towerByName = { 'Lowell House': lowellTower, 'Eliot House': eliotTower, 'Dunster House': dunsterTower };
const HOUSE = {
  'Lowell House': { floors: 4, rise: 4.3, slope: 1.05, sp: 1.6, gables: false, dormEvery: 1, pediment: 'court' },
  'Eliot House': { floors: 4, rise: null, slope: 1.0, sp: 1.6, gables: false, dormEvery: 1 },
  'Dunster House': { floors: 5, rise: null, slope: 0.95, sp: 1.6, gables: true, dormEvery: 1, pediment: 'near' },
};
function houseBuild(ctx) {
  const o = { ...HOUSE[ctx.name], tower: towerByName[ctx.name] };
  if (ctx.name === 'Dunster House') { o.eave = 14.2; o.rise = Math.max(3.5, ctx.eave + ctx.rise - 14.2); }   // LiDAR eave picks up the low wings
  else o.eave = ctx.eave;
  if (o.rise == null) o.rise = Math.max(3.5, Math.min(ctx.rise, 6.5));
  house(ctx, o);
}

export default {
  'Lowell House': { build: houseBuild },
  'Eliot House': { build: houseBuild },
  'Dunster House': { build: houseBuild },
  'Weld Hall': { build: weld },
  'Matthews Hall': { build: matthews },
};
