// Turns the decoded world pack into GPU meshes + the data the player needs for collision.
import earcut from 'earcut';
import Delaunator from 'delaunator';
import { Builder, MAT } from './gl.js';
import { polys, lines, hex, terrain } from './data.js';
import { LANDMARKS } from './landmarks/index.js';

const SP = [0, 3.1, 1.6, 2.6, 3.2, 4.2, 3.0, 3.0, 3.1, 3.1]; // window spacing per style — must match the shader

const shade = (c, k) => [Math.min(255, c[0] * k) | 0, Math.min(255, c[1] * k) | 0, Math.min(255, c[2] * k) | 0];
const hash = (a, b = 0) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

// ---------------------------------------------------------------- 2D helpers
function ringArea(r) { let a = 0; for (let i = 0, n = r.length / 2, j = n - 1; i < n; j = i++) a += r[j * 2] * r[i * 2 + 1] - r[i * 2] * r[j * 2 + 1]; return a / 2; }
export function pipRing(x, z, r) {
  let ins = false;
  for (let i = 0, n = r.length / 2, j = n - 1; i < n; j = i++) {
    const xi = r[i * 2], zi = r[i * 2 + 1], xj = r[j * 2], zj = r[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins;
  }
  return ins;
}
export const pipPoly = (x, z, rings) => pipRing(x, z, rings[0]) && !rings.slice(1).some(h => pipRing(x, z, h));

function obb(r) {
  let best = null; const n = r.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + n - 1) % n, dx = r[i * 2] - r[j * 2], dz = r[i * 2 + 1] - r[j * 2 + 1], L = Math.hypot(dx, dz);
    if (L < 1e-3) continue;
    const ux = dx / L, uz = dz / L;
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (let k = 0; k < n; k++) {
      const u = r[k * 2] * ux + r[k * 2 + 1] * uz, v = -r[k * 2] * uz + r[k * 2 + 1] * ux;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const a = (u1 - u0) * (v1 - v0);
    if (!best || a < best.a) best = { a, ux, uz, u0, u1, v0, v1 };
  }
  let { ux, uz, u0, u1, v0, v1 } = best;
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
  let hl = (u1 - u0) / 2, hw = (v1 - v0) / 2;
  const cx = cu * ux - cv * uz, cz = cu * uz + cv * ux;
  if (hw > hl) { [ux, uz] = [-uz, ux]; [hl, hw] = [hw, hl]; }
  return { cx, cz, ux, uz, hl, hw, a: best.a };
}

// triangulate rings (outer + holes) -> flat coords + triangle indices
function tess(rings) {
  const coords = [], holes = [];
  rings.forEach((r, i) => { if (i) holes.push(coords.length / 2); for (const v of r) coords.push(v); });
  return { coords, tris: earcut(coords, holes.length ? holes : null, 2) };
}

// emit a draped polygon with shared vertices; triangles whose edges are longer than maxE are split (midpoints cached)
// so the surface follows the terrain
function drape(B, rings, H, col, mat = 0, lift = 0, maxE = 16) {
  const { coords, tris } = tess(rings);
  const base = B.n, n = coords.length / 2;
  for (let i = 0; i < n; i++) B.v(coords[i * 2], H(coords[i * 2], coords[i * 2 + 1]) + lift, coords[i * 2 + 1], col, mat);
  const X = i => B.f[i * 7], Z = i => B.f[i * 7 + 2];
  const mids = new Map();
  const mid = (a, b) => {
    const k = a < b ? a * 4194304 + b : b * 4194304 + a;
    let m = mids.get(k);
    if (m === undefined) { const x = (X(a) + X(b)) / 2, z = (Z(a) + Z(b)) / 2; m = B.v(x, H(x, z) + lift, z, col, mat); mids.set(k, m); }
    return m;
  };
  const e2 = (a, b) => (X(a) - X(b)) ** 2 + (Z(a) - Z(b)) ** 2;
  const out = (a, b, c, d) => {
    const ab = e2(a, b), bc = e2(b, c), ca = e2(c, a), m = Math.max(ab, bc, ca);
    if (m > maxE * maxE && d < 8) {
      if (m === ab) { const q = mid(a, b); out(a, q, c, d + 1); out(q, b, c, d + 1); }
      else if (m === bc) { const q = mid(b, c); out(a, b, q, d + 1); out(a, q, c, d + 1); }
      else { const q = mid(c, a); out(a, b, q, d + 1); out(q, b, c, d + 1); }
      return;
    }
    B.i3(a, b, c);
  };
  for (let i = 0; i < tris.length; i += 3) out(base + tris[i], base + tris[i + 1], base + tris[i + 2], 0);
}

// flat ribbon along a polyline on the terrain (roads, paths, markings): mitred joins, two shared vertices per point,
// long segments split so the ribbon follows the ground
function ribbon(B, pts, w, H, col, mat = 0, step = 14) {
  const P = [];
  for (let i = 0; i < pts.length / 2; i++) {
    const x = pts[i * 2], z = pts[i * 2 + 1];
    if (i > 0) {
      const px = P[P.length - 2], pz = P[P.length - 1], L = Math.hypot(x - px, z - pz);
      if (L < 0.02) continue;
      const k = Math.ceil(L / step);
      for (let s = 1; s < k; s++) P.push(px + (x - px) * s / k, pz + (z - pz) * s / k);
    }
    P.push(x, z);
  }
  const n = P.length / 2;
  if (n < 2) return;
  const hw = w / 2;
  let prev = -1;
  for (let i = 0; i < n; i++) {
    const x = P[i * 2], z = P[i * 2 + 1];
    const ax = i > 0 ? x - P[i * 2 - 2] : P[i * 2 + 2] - x, az = i > 0 ? z - P[i * 2 - 1] : P[i * 2 + 3] - z;
    const bx = i < n - 1 ? P[i * 2 + 2] - x : ax, bz = i < n - 1 ? P[i * 2 + 3] - z : az;
    const la = Math.hypot(ax, az) || 1, lb = Math.hypot(bx, bz) || 1;
    let nx = -(az / la + bz / lb), nz = ax / la + bx / lb;
    const ln = Math.hypot(nx, nz);
    if (ln < 1e-4) { nx = -az / la; nz = ax / la; } else { nx /= ln; nz /= ln; }
    const dot = nx * (-az / la) + nz * (ax / la), k = hw / Math.max(dot, 0.5);
    const lx = x + nx * k, lz = z + nz * k, rx = x - nx * k, rz = z - nz * k;
    const v = B.v(lx, H(lx, lz), lz, col, mat); B.v(rx, H(rx, rz), rz, col, mat);
    if (prev >= 0) { B.i3(prev, v, v + 1); B.i3(prev, v + 1, prev + 1); }
    prev = v;
  }
}

// vertical ribbon (fences, walls) with uv = (distance along, height) for the railing shader
function wallStrip(B, pts, h, H, col, mat, thick = 0, y0off = 0) {
  const n = pts.length / 2, win = [0, Math.min(255, Math.round(h * 10)), 0, 0];
  let s = 0;
  for (let i = 1; i < n; i++) {
    const ax = pts[i * 2 - 2], az = pts[i * 2 - 1], bx = pts[i * 2], bz = pts[i * 2 + 1];
    const L = Math.hypot(bx - ax, bz - az);
    if (L < 0.05) continue;
    const k = Math.max(1, Math.ceil(L / 14));
    for (let q = 0; q < k; q++) {
      const t0 = q / k, t1 = (q + 1) / k;
      const x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0, x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1;
      const g0 = H(x0, z0) + y0off, g1 = H(x1, z1) + y0off, s0 = s + L * t0, s1 = s + L * t1;
      if (thick > 0) {
        const nx = -(z1 - z0) / (L / k) * thick / 2, nz = (x1 - x0) / (L / k) * thick / 2;
        for (const sg of [1, -1]) {
          const i0 = B.v(x0 + nx * sg, g0 - 0.3, z0 + nz * sg, col, mat, s0, -0.3), i1 = B.v(x1 + nx * sg, g1 - 0.3, z1 + nz * sg, col, mat, s1, -0.3);
          const i2 = B.v(x1 + nx * sg, g1 + h, z1 + nz * sg, col, mat, s1, h), i3 = B.v(x0 + nx * sg, g0 + h, z0 + nz * sg, col, mat, s0, h);
          B.i3(i0, i1, i2); B.i3(i0, i2, i3);
        }
        const top = shade(col, 1.08);
        B.quad([x0 + nx, g0 + h, z0 + nz], [x1 + nx, g1 + h, z1 + nz], [x1 - nx, g1 + h, z1 - nz], [x0 - nx, g0 + h, z0 - nz], top, mat === MAT.LEAF ? MAT.LEAF : 0);
      } else {
        const i0 = B.v(x0, g0 - 0.2, z0, col, mat, s0, -0.2, win), i1 = B.v(x1, g1 - 0.2, z1, col, mat, s1, -0.2, win);
        const i2 = B.v(x1, g1 + h, z1, col, mat, s1, h, win), i3 = B.v(x0, g0 + h, z0, col, mat, s0, h, win);
        B.i3(i0, i1, i2); B.i3(i0, i2, i3);
      }
    }
    s += L;
  }
}

// ---------------------------------------------------------------- season
// leaf state for a date in Cambridge: 0 bare, 1 spring, 2 summer, 3 autumn colour, 4 late autumn
export function seasonFor(date) {
  const m = date.getMonth(), d = date.getDate();
  if (m === 11 || m <= 2) return 0;
  if (m === 3) return d < 20 ? 0 : 1;
  if (m === 4) return d < 12 ? 1 : 2;
  if (m >= 5 && m <= 8) return 2;
  if (m === 9) return d < 8 ? 2 : 3;
  return d < 12 ? 3 : (d < 22 ? 4 : 0);   // November
}
const FALL = { 2: ['#c8462a', '#d9772b', '#b8332c', '#e0a23a'], 3: ['#8a5a2e', '#9b6a35', '#7a4a2a'], 4: ['#d9b43c', '#c9a33a'],
  5: ['#e2c64a', '#d8b640'], 6: ['#f0cf2c'], 7: ['#c6a03c', '#a8863a'], 8: ['#c4553a', '#a8442f', '#d0783a'], 9: ['#b89a52', '#a88a4a'],
  10: ['#e0c24a', '#d6b844'], 0: ['#c79a3a', '#a9792f', '#bf5a2e', '#8f7a3a'] };
const SUMMER = { 0: '#5f8a3e', 2: '#5a8a3c', 3: '#4f7a36', 4: '#6a9444', 5: '#7aa24a', 6: '#6f9c40', 7: '#557f38', 8: '#5f8a42', 9: '#668f44', 10: '#7aa050' };

function crownColour(g, season, seed) {
  if (g === 1) return [hex('#3d5e3a'), MAT.PLAIN];
  if (season === 0) return [hex('#6e6257'), MAT.BARE];
  if (season === 4) {
    if (g === 3 && seed > 0.3) return [hex(['#7a5530', '#8a6038'][seed > 0.6 ? 1 : 0]), MAT.PLAIN];   // oaks hold their leaves
    if (seed > 0.7) return [hex(FALL[g] ? FALL[g][0] : '#b88a3a'), MAT.PLAIN];
    return [hex('#6e6257'), MAT.BARE];
  }
  if (season === 3) { const f = FALL[g] || FALL[0]; return [hex(f[Math.floor(seed * f.length) % f.length]), MAT.PLAIN]; }
  if (season === 1) return [g === 8 ? hex(seed > 0.5 ? '#f2c9d6' : '#f4f1ea') : hex('#8fbf5c'), MAT.PLAIN];
  return [shade(hex(SUMMER[g] || SUMMER[0]), 0.9 + seed * 0.2), MAT.PLAIN];
}

// ---------------------------------------------------------------- tiles: one builder per 200 m square, so the
// renderer can skip whatever is off-screen. Bounds come from the real vertices, so objects that straddle a tile
// edge still cull correctly.
export const TILE = 200;
class Tiles {
  constructor() { this.m = new Map(); }
  at(x, z) {
    const k = Math.floor(x / TILE) * 4096 + Math.floor(z / TILE);
    let b = this.m.get(k);
    if (!b) this.m.set(k, b = new Builder(2048));
    return b;
  }
  get n() { let n = 0; for (const b of this.m.values()) n += b.n; return n; }
  upload(R) {
    const out = [];
    for (const b of this.m.values()) {
      if (!b.ni) continue;
      const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
      for (let v = 0; v < b.n; v++) for (let a = 0; a < 3; a++) { const q = b.f[v * 7 + a]; if (q < mn[a]) mn[a] = q; if (q > mx[a]) mx[a] = q; }
      out.push({ mesh: R.upload(b), min: mn, max: mx });
    }
    return out;
  }
}

// ---------------------------------------------------------------- build
export function buildWorld(W, R, opts = {}) {
  const T = terrain(W), H = T.H;
  const pal = W.pal.map(hex);
  const A = W.A;
  const stats = {};

  // ---------------- ground pass: drawn without depth, layer by layer (painter's order), each layer tiled
  const far = new Builder(64);
  { const e = 6000, y = W.water - 2.5; far.quad([-e, y, -e], [e, y, -e], [e, y, e], [-e, y, e], hex('#8f9681')); }   // land beyond the data, kept below the river so no camera is ever under it
  const GL = [new Tiles(), new Tiles(), new Tiles(), new Tiles(), new Tiles()];   // base, areas, roads, surveyed surfaces, markings
  {
    // terrain base mesh (8 m), coloured from the leaf-off aerial photo where nothing else is mapped
    const st = 2, nx = Math.floor((T.nx - 1) / st) + 1, nz = Math.floor((T.nz - 1) / st) + 1;
    const tc = A.tc, bc = hex('#949b80'), CH = 25;   // 25 cells x 8 m = 200 m chunks
    const colAt = new Uint8Array(nx * nz * 3);
    for (let j = 0; j < nz; j++) {
      let r = 0, g = 0, b2 = 0;
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        if (tc && tc.length === nx * nz * 3) {
          r += tc[k * 3]; g += tc[k * 3 + 1]; b2 += tc[k * 3 + 2];
          // photo (spring, leaf-off) nudged toward the stylised palette so it sits with the drawn layers
          colAt[k * 3] = Math.min(255, (r * 16 + 8) * 0.8 + bc[0] * 0.2 + 6); colAt[k * 3 + 1] = Math.min(255, (g * 16 + 8) * 0.8 + bc[1] * 0.2 + 8); colAt[k * 3 + 2] = Math.min(255, (b2 * 16 + 8) * 0.8 + bc[2] * 0.2);
        } else { const s2 = hash(i, j) * 0.08 + 0.96; colAt[k * 3] = bc[0] * s2; colAt[k * 3 + 1] = bc[1] * s2; colAt[k * 3 + 2] = bc[2] * s2; }
      }
    }
    for (let cj = 0; cj < nz - 1; cj += CH) for (let ci = 0; ci < nx - 1; ci += CH) {
      const B = GL[0].at(T.x0 + (ci + 1) * st * T.d, T.z0 + (cj + 1) * st * T.d), base = B.n;
      const ni = Math.min(CH, nx - 1 - ci) + 1, nj = Math.min(CH, nz - 1 - cj) + 1;
      for (let j = 0; j < nj; j++) for (let i = 0; i < ni; i++) {
        const gi = ci + i, gj = cj + j, k = gj * nx + gi;
        B.v(T.x0 + gi * st * T.d, T.h[(gj * st) * T.nx + gi * st], T.z0 + gj * st * T.d, [colAt[k * 3], colAt[k * 3 + 1], colAt[k * 3 + 2]], MAT.GROUND);
      }
      for (let j = 0; j < nj - 1; j++) for (let i = 0; i < ni - 1; i++) { const a = base + j * ni + i; B.i3(a, a + 1, a + ni + 1); B.i3(a, a + ni + 1, a + ni); }
    }
  }
  const AP = polys(W, 'A'), AK = A['A.k'], gc = W.gc.map(hex), waterK = W.gk.indexOf('water');
  const GMAT = { grass: MAT.GRASS, garden: MAT.GRASS, wood: MAT.GRASS, pitch: MAT.GRASS, island: MAT.GRASS, flowerbed: MAT.DIRT, construction: MAT.DIRT,
    parking: MAT.ASPHALT, sw_asphalt: MAT.ASPHALT, court: MAT.ASPHALT, sw_brick: MAT.PAVERS, sw_concrete: MAT.CONCRETE, plaza: MAT.CONCRETE, path: MAT.CONCRETE };
  const water = [];
  for (let i = 0; i < AP.length; i++) {
    const k = AK[i], r0 = AP[i][0], L = k < W.afterRoads ? GL[1] : GL[3];
    const B = L.at(r0[0], r0[1]);
    if (k === waterK) { water.push(AP[i]); drape(B, AP[i], () => W.water, gc[k], MAT.WATER, 0, 1e6); }
    else drape(B, AP[i], H, shade(gc[k], 0.95 + hash(i, 7) * 0.1), GMAT[W.gk[k]] || MAT.GROUND);
  }
  const RL = lines(W, 'R'), RW = A['R.w'], RC = A['R.col'];
  const roadMat = c => { const k = (c[0] << 16) | (c[1] << 8) | c[2];
    return k === 0x55575a || k === 0x7b7975 || k === 0x8a8783 ? MAT.ASPHALT : k === 0x9c5c49 ? MAT.PAVERS : MAT.CONCRETE; };
  for (let i = 0; i < RL.length; i++) ribbon(GL[2].at(RL[i][0], RL[i][1]), RL[i], RW[i] / 10, H, pal[RC[i]], roadMat(pal[RC[i]]));
  const ML = lines(W, 'M'), MK = A['M.k'];
  const MW = [0.15, 0.3, 0.45, 0.15, 0.12], MC = [hex('#e9e7e0'), hex('#eeece6'), hex('#eeece6'), hex('#e9e7e0'), hex('#dcdad3')];
  for (let i = 0; i < ML.length; i++) ribbon(GL[4].at(ML[i][0], ML[i][1]), ML[i], MW[MK[i]], H, MC[MK[i]], MAT.MARK, 20);
  stats.ground = GL.reduce((n, t) => n + t.n, 0);

  // ---------------- 3D static meshes
  const ST = new Tiles();
  let S = null;
  const col = { segs: [], solids: [], decks: [], stairs: [], water };   // collision payload

  // buildings
  const BP = polys(W, 'B');
  const bWall = A['B.wall'], bMin = A['B.minh'], bRise = A['B.rise'], bShape = A['B.shape'], bWc = A['B.wc'], bRc = A['B.rc'], bWin = A['B.win'], bFh = A['B.fh'];
  const bFl = A['B.fl'], bRidge = A['B.ridge'];
  const bName = A['B.name'], bTop = A['B.top'], bCm = A['B.cm'];
  const cmStyle = [], lmBuilt = new Set();   // per-building styling for the city meshes; buildings a landmark module drew
  // rectified facade photos (public/tex/facades/manifest.json): which wall each one shows
  const FAC = W.facades || [], facByName = new Map(), facadeInfo = FAC.map(f => ({ w: f.width_m, h: f.height_m, b: f.bottom_m || 0, tile: !!f.tile, style: 0 }));
  FAC.forEach((f, k) => { if (!facByName.has(f.building)) facByName.set(f.building, []); facByName.get(f.building).push({ ...f, k }); });
  // wall with outward normal (nx,nz) through (px,pz), length L, spanning ur0..ur1 along r = (nz,-nx) (left->right seen from outside)
  const pickFacade = (bi, nx, nz, px, pz, L, ur0, style) => {
    const list = bi >= 0 && bName[bi] >= 0 ? facByName.get(W.names[bName[bi]]) : null;
    if (!list || L < 3) return null;
    const rx = nz, rz = -nx;
    let hit = null;
    for (const f of list) {
      const [[ax, az], [bx, bz]] = f.edge, el = Math.hypot(bx - ax, bz - az) || 1;
      const fnx = Math.sin(f.faces_deg * Math.PI / 180), fnz = -Math.cos(f.faces_deg * Math.PI / 180);
      if (fnx * nx + fnz * nz < 0.85 || Math.abs(((bx - ax) * nx + (bz - az) * nz) / el) > 0.2) continue;
      if (Math.abs(nx * (ax - px) + nz * (az - pz)) > 3) continue;
      hit = { k: f.k, u0: Math.min(ax * rx + az * rz, bx * rx + bz * rz), s: 1 }; break;
    }
    if (!hit) for (const f of list) {
      if (f.apply_to_similar && L > 6 && (f.tile || (L / f.width_m > 0.75 && L / f.width_m < 1.33))) { hit = { k: f.k, u0: ur0, s: f.tile ? 1 : f.width_m / L }; break; }
    }
    if (hit) { facadeInfo[hit.k].style = style; facadeInfo[hit.k].hits = (facadeInfo[hit.k].hits || 0) + 1; hit.rx = rx; hit.rz = rz; }
    return hit;
  };
  const lmClaims = [];   // footprints whose hand-made module replaces the generic landmark add-ons
  const bFx = A['B.fx'], bTrim = A['B.trim'], bPlc = A['B.plc'], bPlh = A['B.plh'], bCor = A['B.cor'], bDorm = A['B.dorm'], bGab = A['B.gab'];
  // measured roofs: per-vertex edge heights + interior LiDAR points (whole-cell steps), decoded in order
  const bTin = A['B.tin'], tEy = A['RT.ey'], tN = A['RT.n'], tP = A['RT.p'], [LGX, LGZ] = W.lg || [0, 0];
  let cE = 0, cN = 0, cP = 0;
  const bInfo = [];
  for (let i = 0; i < BP.length; i++) {
    const rings = BP[i], outer = rings[0], n = outer.length / 2;
    S = ST.at(outer[0], outer[1]);
    const hs = []; for (let k = 0; k < n; k++) hs.push(H(outer[k * 2], outer[k * 2 + 1]));
    hs.sort((a, b) => a - b);
    const g = hs[Math.floor(hs.length * 0.3)];
    const wall = bWall[i] / 10, minh = bMin[i] / 10, shape = bShape[i];
    let rise = bRise[i] === 65535 ? -1 : bRise[i] / 10;
    let y0 = minh > 0.5 ? g + minh : hs[0] - 0.8, y1 = g + wall;
    // measured roof (TIN): edge height at every outline vertex, plus interior points
    let tin = null;
    if (bTin && bTin[i]) {
      const nv = rings.reduce((t, r) => t + r.length / 2, 0), ey = new Float32Array(nv);
      let acc = 0;
      for (let k = 0; k < nv; k++) { acc += tEy[cE++]; ey[k] = Math.max(acc / 10, g + 2.4); }
      const ne = tN[cN++], ex = new Float32Array(ne * 3);
      let pj = Math.floor(outer[1] - LGZ), pi = Math.floor(outer[0] - LGX), py = Math.round(acc0(tEy, cE - nv) );
      for (let k = 0; k < ne; k++) {
        pi += tP[cP]; pj += tP[cP + 1]; py += tP[cP + 2]; cP += 3;
        ex[k * 3] = LGX + pi + 0.5; ex[k * 3 + 1] = py / 10; ex[k * 3 + 2] = LGZ + pj + 0.5;
      }
      tin = { ey, ex };
      y1 = Math.max(...ey);
    }
    const q = bRc[i], wc = pal[bWc[i]], rc = [((q >> 11) & 31) * 255 / 31 | 0, ((q >> 5) & 63) * 255 / 63 | 0, (q & 31) * 255 / 31 | 0], style = bWin[i], fl = bFl ? bFl[i] : 0;
    // counted storeys (OSM building:levels) set the window rows; otherwise a typical storey height does
    const fh = fl && style !== 5 ? Math.min(25, Math.max(2.4, (wall - minh) / fl)) : bFh[i] / 10;
    const nF = style === 5 ? 1 : fl || Math.max(0, Math.floor((wall - 0.4) / fh));
    bInfo.push({ g, top: y1, rings });
    // hand-modelled building? (src/landmarks/*) — it replaces the generic walls/roof/facade
    const lmName = bName[i] >= 0 ? W.names[bName[i]] : null, mod = lmName ? LANDMARKS[lmName] : null;
    if (mod) {
      const ctx = landmarkCtx(S, { name: lmName, rings, g, y0, wall, top: bTop ? bTop[i] / 10 : wall + Math.max(rise, 0), rise: Math.max(rise, 0),
        shape, wc, rc, trim: bTrim ? pal[bTrim[i]] : wc, style, fh, nF, H, W, col });
      let ok = true;
      try { mod.build(ctx); } catch (e) { ok = false; console.warn('landmark', lmName, e); }
      if (ok) {
        for (const r of rings) { const m = r.length / 2; for (let k = 0; k < m; k++) col.segs.push(r[k * 2], r[k * 2 + 1], r[((k + 1) % m) * 2], r[((k + 1) % m) * 2 + 1], 0.05); }
        if (minh < 2) col.solids.push({ rings, x0: Math.min(...outer.filter((_, q) => !(q & 1))), x1: Math.max(...outer.filter((_, q) => !(q & 1))), z0: Math.min(...outer.filter((_, q) => q & 1)), z1: Math.max(...outer.filter((_, q) => q & 1)), top: ctx.collisionTop ?? y1 });
        if (mod.claims !== false) lmClaims.push(rings);
        lmBuilt.add(i);
        continue;
      }
    }
    // the city's photogrammetric mesh replaces our extruded walls and roof; the footprint still collides
    if (bCm && bCm[i]) {
      cmStyle[i] = { g, wc, rc, style, fh, nF, i, rings };
      for (const r of rings) { const m = r.length / 2; if (minh < 2) for (let k = 0; k < m; k++) col.segs.push(r[k * 2], r[k * 2 + 1], r[((k + 1) % m) * 2], r[((k + 1) % m) * 2 + 1], 0.05); }
      if (minh < 2) col.solids.push({ rings, x0: Math.min(...outer.filter((_, q) => !(q & 1))), x1: Math.max(...outer.filter((_, q) => !(q & 1))), z0: Math.min(...outer.filter((_, q) => q & 1)), z1: Math.max(...outer.filter((_, q) => q & 1)), top: y1 });
      continue;
    }
    // walls (up to the measured roof edge when there is one, so gable ends come out as real gables)
    let vk = 0;
    for (const r of rings) {
      const m = r.length / 2, base = vk; vk += m;
      for (let k = 0; k < m; k++) {
        const ax = r[k * 2], az = r[k * 2 + 1], bx = r[((k + 1) % m) * 2], bz = r[((k + 1) % m) * 2 + 1];
        const L = Math.hypot(bx - ax, bz - az);
        if (L < 0.01) continue;
        const sp = SP[style] || 3, cols = style && L > sp * 0.8 ? Math.floor(L / sp) : 0, off = (L - cols * sp) / 2;
        let win = [style, Math.round(fh * 10), nF, cols];
        const c = shade(wc, 0.97 + hash(i, k) * 0.06);
        // a photographed wall? (outward normal: the side away from the footprint)
        let nx = (bz - az) / L, nz = -(bx - ax) / L;
        if (pipPoly((ax + bx) / 2 + nx * 0.3, (az + bz) / 2 + nz * 0.3, rings)) { nx = -nx; nz = -nz; }
        const ph = FAC.length ? pickFacade(i, nx, nz, ax, az, L, Math.min(ax * nz - az * nx, bx * nz - bz * nx), style) : null;
        const mat = ph ? MAT.PHOTO : MAT.WALL, U = ph ? (x, z) => ((x * ph.rx + z * ph.rz) - ph.u0) * ph.s : null;
        if (ph) win = [ph.k, Math.round(fh * 10), nF, cols];
        const ua = ph ? U(ax, az) : -off, ub = ph ? U(bx, bz) : L - off;
        const a0 = S.v(ax, y0, az, c, mat, ua, y0 - g, win), a1 = S.v(bx, y0, bz, c, mat, ub, y0 - g, win);
        const ta = tin ? tin.ey[base + k] : y1, tb = tin ? tin.ey[base + (k + 1) % m] : y1;
        const a2 = S.v(bx, tb, bz, c, mat, ub, tb - g, win), a3 = S.v(ax, ta, az, c, mat, ua, ta - g, win);
        S.i3(a0, a1, a2); S.i3(a0, a2, a3);
        if (minh < 2) col.segs.push(ax, az, bx, bz, 0.05);
      }
    }
    if (minh < 2) col.solids.push({ rings, x0: Math.min(...outer.filter((_, q) => !(q & 1))), x1: Math.max(...outer.filter((_, q) => !(q & 1))), z0: Math.min(...outer.filter((_, q) => q & 1)), z1: Math.max(...outer.filter((_, q) => q & 1)), top: y1 });
    // roof
    const fx = bFx ? bFx[i] : 0, trim = bTrim ? pal[bTrim[i]] : wc;
    if (fx) facade(S, rings, fx, g, y0, y1, minh, fh, nF, trim, bPlc ? pal[bPlc[i]] : trim, bPlh ? bPlh[i] / 10 : 0, bCor ? bCor[i] / 100 : 0);
    const deco = { dorm: bDorm ? bDorm[i] : 0, trim, gable: bGab && bGab[i] ? pal[bGab[i]] : null };
    if (tin) tinRoof(S, rings, tin, shade(rc, 0.95 + hash(i, 3) * 0.1));
    else roof(S, rings, shape, rise, y1, wc, rc, i, bRidge ? bRidge[i] : 0, deco);
  }
  stats.buildings = BP.length;
  if (A['CM.b']) stats.cityMeshes = cityMeshes(A, W.cmq, cmStyle, lmBuilt, bCm, H, ST, pal, FAC.length ? pickFacade : null);

  // stairs: real ~16.5 cm risers. Bottom, top and climb direction are fitted to the LiDAR ground under each surveyed stair.
  const STP = polys(W, 'ST'), stc = hex('#bdb6aa'), STLO = A['ST.lo'], STHI = A['ST.hi'], STD = A['ST.dir'];
  // clip a flat ring to the band d0 <= (p·u) <= d1
  const clipBand = (r, ux, uz, d0, d1) => {
    let pts = []; for (let k = 0; k < r.length; k += 2) pts.push([r[k], r[k + 1]]);
    for (const [sg, lim] of [[1, d0], [-1, -d1]]) {
      const out = [], f = q => sg * (q[0] * ux + q[1] * uz) - lim;
      for (let k = 0; k < pts.length; k++) {
        const P = pts[k], Q = pts[(k + 1) % pts.length], fp = f(P), fq = f(Q);
        if (fp >= 0) out.push(P);
        if ((fp >= 0) !== (fq >= 0)) { const t = fp / (fp - fq); out.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t]); }
      }
      pts = out; if (pts.length < 3) return null;
    }
    return new Float32Array(pts.flat());
  };
  const prism = (r, yb, yt, c, wc = shade(c, 0.86)) => {
    drape(S, [r], () => yt, c, 0, 0, 1e6);
    const n = r.length / 2;
    for (let k = 0; k < n; k++) {
      const ax = r[k * 2], az = r[k * 2 + 1], bx = r[((k + 1) % n) * 2], bz = r[((k + 1) % n) * 2 + 1];
      if (Math.hypot(bx - ax, bz - az) > 0.02) S.quad([ax, yb, az], [bx, yb, bz], [bx, yt, bz], [ax, yt, az], wc);
    }
  };
  for (let i = 0; i < STP.length; i++) {
    const r = STP[i][0], n = r.length / 2;
    // hand-modelled landmarks build their own measured steps
    { let cx = 0, cz = 0; for (let k = 0; k < n; k++) { cx += r[k * 2]; cz += r[k * 2 + 1]; } cx /= n; cz /= n;
      if (lmClaims.some(rings => [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]].some(([dx, dz]) => pipPoly(cx + dx, cz + dz, rings)))) continue;
      const lmSt = col.stairs.filter(q => q.lm);
      if (lmSt.some(q => pipRing(cx, cz, q.r) || (() => { let qx = 0, qz = 0; for (let k = 0; k < q.r.length; k += 2) { qx += q.r[k]; qz += q.r[k + 1]; } return pipRing(qx / (q.r.length / 2), qz / (q.r.length / 2), r); })())) continue; }
    S = ST.at(r[0], r[1]);
    let g = 1e9; for (let k = 0; k < n; k++) g = Math.min(g, H(r[k * 2], r[k * 2 + 1]));
    const lo = STLO ? STLO[i] / 10 : g, hi = STHI ? STHI[i] / 10 : g + 0.45, th = STD ? STD[i] / 256 * Math.PI * 2 : 0;
    const ux = Math.sin(th), uz = Math.cos(th), rise = hi - lo, nS = Math.max(1, Math.round(rise / 0.165));
    const yb = Math.min(lo, g) - 0.4;
    if (nS < 2) { prism(r, yb, Math.max(hi, g + 0.17), stc); col.stairs.push({ r, top: Math.max(hi, g + 0.17) }); continue; }
    let d0 = 1e9, d1 = -1e9;
    for (let k = 0; k < n; k++) { const d = r[k * 2] * ux + r[k * 2 + 1] * uz; d0 = Math.min(d0, d); d1 = Math.max(d1, d); }
    const run = (d1 - d0) / nS;
    for (let k = 0; k < nS; k++) {
      // each step is the band from its nosing to the top of the flight, so the treads read as solid stone
      const band = clipBand(r, ux, uz, d0 + k * run, d0 + (k + 1) * run + 0.001);
      if (!band) continue;
      const yt = lo + (k + 1) * (rise / nS);
      prism(band, yb, yt, shade(stc, 0.97 + (k & 1) * 0.04), shade(stc, 0.84));
    }
    // walk it as a ramp through the nosings (smooth to climb, matches the steps within half a riser)
    col.stairs.push({ r, top: hi, ramp: { x: 0, z: 0, s: ux, c: uz, d0: d0 + run * 0.5, d1: d1 - run * 0.5, y0: lo + rise / nS, y1: hi } });
  }

  // fences, walls, hedges
  const FL = lines(W, 'F'), FK = A['F.k'], FH = A['F.h'];
  const FC = [hex('#2e3134'), hex('#8e4a39'), hex('#25282b'), hex('#4b6b37'), hex('#9a958b'), hex('#a9adb0'), hex('#8d8476')];
  for (let i = 0; i < FL.length; i++) {
    S = ST.at(FL[i][0], FL[i][1]);
    const k = FK[i], h = FH[i] / 10, p = FL[i];
    if (k === 3) wallStrip(S, p, h, H, FC[3], MAT.LEAF, 0.9);
    else if (k === 1 || k === 4 || k === 6) wallStrip(S, p, h, H, FC[k], 0, 0.35);
    else if (k === 2) { // Harvard Yard: iron railings between brick piers with stone caps
      wallStrip(S, p, h, H, FC[2], 8);
      let s = 0; const n = p.length / 2;
      for (let j = 0; j < n; j++) {
        if (j > 0) s += Math.hypot(p[j * 2] - p[j * 2 - 2], p[j * 2 + 1] - p[j * 2 - 1]);
        if (j === 0 || j === n - 1 || s > 7) {
          s = 0; const x = p[j * 2], z = p[j * 2 + 1], g = H(x, z);
          S.box(x, z, g - 0.3, g + h + 0.35, 0.38, 0.38, 0, hex('#8e4636'));
          S.box(x, z, g + h + 0.35, g + h + 0.5, 0.46, 0.46, 0, hex('#d8d2c4'));
        }
      }
    } else wallStrip(S, p, h, H, FC[k], k === 5 ? 0 : 8);
    for (let j = 1; j < p.length / 2; j++) col.segs.push(p[j * 2 - 2], p[j * 2 - 1], p[j * 2], p[j * 2 + 1], k === 3 ? 0.45 : 0.2);
  }

  // kerbs: 15 cm granite edges on the surveyed kerb lines
  if (A['KB.c']) {
    const kc = hex('#b3aea4');
    for (const p of lines(W, 'KB')) { S = ST.at(p[0], p[1]); wallStrip(S, p, 0.15, H, kc, 0, 0.14, -0.02); }
  }
  // benches
  for (const p of lines(W, 'BN')) {
    S = ST.at(p[0], p[1]);
    const n = p.length / 2;
    {
      const ax = p[0], az = p[1], bx = p[n * 2 - 2], bz = p[n * 2 - 1], L = Math.min(Math.hypot(bx - ax, bz - az), 4);
      if (L < 0.3) continue;
      const x = (ax + bx) / 2, z = (az + bz) / 2, g = H(x, z), yaw = Math.atan2(bx - ax, bz - az) + Math.PI / 2;
      S.box(x, z, g + 0.42, g + 0.48, L / 2, 0.22, yaw, hex('#6b4a32'));
      S.box(x, z, g, g + 0.42, L / 2 - 0.1, 0.05, yaw, hex('#2b2d2f'));
    }
  }

  // bridges over the river
  const BRL = lines(W, 'BR'), BRW = A['BR.w'], BRC = A['BR.col'], BRY = A['BR.y'];
  let yo = 0;
  for (let i = 0; i < BRL.length; i++) {
    S = ST.at(BRL[i][0], BRL[i][1]);
    const p = BRL[i], w = BRW[i] / 10, n = p.length / 2;
    let total = 0; const cum = [0];
    for (let j = 1; j < n; j++) { total += Math.hypot(p[j * 2] - p[j * 2 - 2], p[j * 2 + 1] - p[j * 2 - 1]); cum.push(total); }
    const ys = Array.from(BRY.subarray(yo, yo + n), v => v / 10); yo += n;
    // measured deck height (LiDAR class 17) along the bridge
    const deckY = t => {
      const d = t * total;
      let j = 1; while (j < n - 1 && cum[j] < d) j++;
      const u = Math.min(1, Math.max(0, (d - cum[j - 1]) / ((cum[j] - cum[j - 1]) || 1)));
      return ys[j - 1] + (ys[j] - ys[j - 1]) * u;
    };
    // masonry: the Weeks and Anderson (JFK St / N. Harvard St) bridges are red brick with limestone trim; Western Ave is concrete
    const bname = A['BR.name'] && A['BR.name'][i] >= 0 ? W.names[A['BR.name'][i]] : '';
    const brick = !/Western/.test(bname);
    const hw = w / 2 + 0.8, dc = pal[BRC[i]], side = brick ? hex('#8e4636') : hex('#b9b2a4'), trim = brick ? hex('#d9d0bb') : hex('#cfc9bc');
    const at = d => { let j = 1; while (j < n - 1 && cum[j] < d) j++; const u = Math.min(1, Math.max(0, (d - cum[j - 1]) / ((cum[j] - cum[j - 1]) || 1))); return [p[j * 2 - 2] + (p[j * 2] - p[j * 2 - 2]) * u, p[j * 2 - 1] + (p[j * 2 + 1] - p[j * 2 - 1]) * u, j]; };
    const nrm = j => { const dx = p[j * 2] - p[j * 2 - 2], dz = p[j * 2 + 1] - p[j * 2 - 1], L = Math.hypot(dx, dz) || 1; return [-dz / L, dx / L]; };
    const overWater = d => { const [x, z] = at(d); return water.some(w => pipPoly(x, z, w)); };
    // the river crossing: first and last metre over water, split into spans of ~35 m with piers between
    let wa = -1, wb = -1;
    for (let d = 0; d <= total; d += 1) if (overWater(d)) { if (wa < 0) wa = d; wb = d; }
    const nSp = wa < 0 ? 0 : wb - wa > 45 ? 3 : 1,   // Weeks, Anderson and Western Ave all cross in three arches
      spL = nSp ? (wb - wa) / nSp : 1, pierH = 1.5;
    const springY = W.water + 0.4;
    const arch = d => {     // soffit height under the deck at distance d (deck - 0.9 where solid)
      const top = deckY(d / total) - 0.9;
      if (!nSp || d < wa || d > wb) return null;
      const s = (d - wa) / spL, k = Math.min(nSp - 1, Math.floor(s)), u = s - k;
      const e = pierH / spL, uu = (u - (k ? e : 0)) / (1 - (k ? e : 0) - (k < nSp - 1 ? e : 0));
      if (uu <= 0 || uu >= 1) return null;
      return springY + (top - springY) * Math.sqrt(Math.max(0, 1 - (2 * uu - 1) ** 2));
    };
    const STEP = 1;
    for (let d = 0; d < total - 1e-3; d += STEP) {
      const d1 = Math.min(total, d + STEP), [x0, z0, j0] = at(d), [x1, z1, j1] = at(d1), [nx0, nz0] = nrm(j0), [nx1, nz1] = nrm(j1);
      const y0 = deckY(d / total), y1 = deckY(d1 / total);
      const P = (x, z, nx, nz, o, y) => [x + nx * o, y, z + nz * o];
      S.quad(P(x0, z0, nx0, nz0, hw, y0), P(x1, z1, nx1, nz1, hw, y1), P(x1, z1, nx1, nz1, -hw, y1), P(x0, z0, nx0, nz0, -hw, y0), dc);
      const a0 = arch(d), a1 = arch(d1), arched = a0 !== null && a1 !== null;
      const g0 = arched ? a0 : Math.min(y0 - 0.9, (d < wa || d > wb || wa < 0) ? H(x0, z0) - 0.3 : W.water - 0.5);
      const g1 = arched ? a1 : Math.min(y1 - 0.9, (d1 < wa || d1 > wb || wa < 0) ? H(x1, z1) - 0.3 : W.water - 0.5);
      for (const sg of [1, -1]) {
        const o = hw * sg;
        // spandrel / parapet outer face, from the arch (or the ground) to the parapet cap
        S.quad(P(x0, z0, nx0, nz0, o, g0), P(x1, z1, nx1, nz1, o, g1), P(x1, z1, nx1, nz1, o, y1 + 1.0), P(x0, z0, nx0, nz0, o, y0 + 1.0), side);
        // parapet inner face and limestone coping
        const oi = (hw - 0.4) * sg, oc = (hw + 0.06) * sg, ocI = (hw - 0.46) * sg;
        S.quad(P(x0, z0, nx0, nz0, oi, y0), P(x1, z1, nx1, nz1, oi, y1), P(x1, z1, nx1, nz1, oi, y1 + 1.0), P(x0, z0, nx0, nz0, oi, y0 + 1.0), shade(side, 0.92));
        S.quad(P(x0, z0, nx0, nz0, oc, y0 + 1.12), P(x1, z1, nx1, nz1, oc, y1 + 1.12), P(x1, z1, nx1, nz1, ocI, y1 + 1.12), P(x0, z0, nx0, nz0, ocI, y0 + 1.12), trim);
        for (const oo of [oc, ocI]) S.quad(P(x0, z0, nx0, nz0, oo, y0 + 1.0), P(x1, z1, nx1, nz1, oo, y1 + 1.0), P(x1, z1, nx1, nz1, oo, y1 + 1.12), P(x0, z0, nx0, nz0, oo, y0 + 1.12), trim);
        // string course at deck level
        const os = (hw + 0.1) * sg;
        S.quad(P(x0, z0, nx0, nz0, os, y0 - 0.45), P(x1, z1, nx1, nz1, os, y1 - 0.45), P(x1, z1, nx1, nz1, os, y1 - 0.1), P(x0, z0, nx0, nz0, os, y0 - 0.1), trim);
        // voussoir ring around each arch
        if (arched) S.quad(P(x0, z0, nx0, nz0, (hw + 0.05) * sg, a0), P(x1, z1, nx1, nz1, (hw + 0.05) * sg, a1), P(x1, z1, nx1, nz1, (hw + 0.05) * sg, Math.min(a1 + 0.7, y1 - 0.45)), P(x0, z0, nx0, nz0, (hw + 0.05) * sg, Math.min(a0 + 0.7, y0 - 0.45)), trim);
        col.segs.push(x0 + nx0 * (hw - 0.4) * sg, z0 + nz0 * (hw - 0.4) * sg, x1 + nx1 * (hw - 0.4) * sg, z1 + nz1 * (hw - 0.4) * sg, 0.2);
      }
      // barrel vault under the arch
      if (arched) S.quad(P(x0, z0, nx0, nz0, hw, a0), P(x1, z1, nx1, nz1, hw, a1), P(x1, z1, nx1, nz1, -hw, a1), P(x0, z0, nx0, nz0, -hw, a0), shade(side, 0.7));
    }
    // piers with pointed cutwaters, standing in the river between the arches
    for (let k = 1; k < nSp; k++) {
      const d = wa + k * spL, [x, z, j] = at(d), [nx, nz] = nrm(j), yaw = Math.atan2(nx, nz);
      S.box(x, z, W.water - 1.2, springY + 0.2, pierH * 0.5, hw + 0.2, yaw, side);
      S.box(x, z, springY + 0.2, springY + 0.45, pierH * 0.5 + 0.12, hw + 0.32, yaw, trim);
      for (const sg of [1, -1]) {
        const bx = x + nx * (hw + 0.2) * sg, bz = z + nz * (hw + 0.2) * sg, tx = x + nx * (hw + 2.0) * sg, tz = z + nz * (hw + 2.0) * sg;
        const ex = -nz * pierH * 0.5, ez = nx * pierH * 0.5;
        for (const [yb, yt, c] of [[W.water - 1.2, springY + 0.2, side]]) {
          S.quad([bx + ex, yb, bz + ez], [tx, yb, tz], [tx, yt, tz], [bx + ex, yt, bz + ez], c);
          S.quad([tx, yb, tz], [bx - ex, yb, bz - ez], [bx - ex, yt, bz - ez], [tx, yt, tz], c);
          S.tri([bx + ex, yt, bz + ez], [tx, yt + 0.9, tz], [bx - ex, yt, bz - ez], trim);
        }
      }
    }
    col.decks.push({ p, cum, total, hw: hw - 0.3, deckY });
  }

  // landmarks
  const claimed = (x, z) => lmClaims.some(rings => pipPoly(x, z, rings) || [[6, 0], [-6, 0], [0, 6], [0, -6]].some(([dx, dz]) => pipPoly(x + dx, z + dz, rings)));
  for (const l of W.lm) {
    if (l[0] !== 'statue' && l[0] !== 'flag' && claimed(l[1], l[2])) continue;
    landmark(ST.at(l[1], l[2]), l, H, col);
  }
  stats.static = ST.n;

  // ---------------- instanced: trees and street lights
  const inst = {};
  const trunk = new Builder(256); trunk.cyl(0, 0, -0.3, 1, 1, 0.75, 5, [255, 255, 255], 255);
  const crown = new Builder(256); crown.blob(0, 0, 0, 1, 1, 1, [255, 255, 255], 255, 7, 4, false, 0.25, 3);
  const cone = new Builder(256); cone.cyl(0, 0, 0, 0.55, 1, 0.55, 7, [255, 255, 255], 255, false); cone.cyl(0, 0, 0.45, 1, 0.7, 0, 7, [255, 255, 255], 255, false, 0.4);
  // winter limbs: a leader and a ring of forked branches, in the crown's unit frame
  const limbs = new Builder(1024), bk = hex('#5b4d42');
  const limb = (ax, ay, az, bx, by, bz, r0, r1) => {
    const dx = bx - ax, dy = by - ay, dz = bz - az, L = Math.hypot(dx, dy, dz);
    let ux = -dz, uz = dx; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
    const vx = dy * uz, vy = dz * ux - dx * uz, vz = -dy * ux, vl = Math.hypot(vx, vy, vz) || 1;
    const ring = (x, y, z, r) => [0, 1, 2, 3].map(k => { const a = k * Math.PI / 2, c = Math.cos(a) * r, s2 = Math.sin(a) * r; return [x + ux * c + vx / vl * s2, y + vy / vl * s2, z + uz * c + vz / vl * s2]; });
    const A0 = ring(ax, ay, az, r0), B0 = ring(bx, by, bz, r1);
    for (let k = 0; k < 4; k++) limbs.quad(A0[k], A0[(k + 1) % 4], B0[(k + 1) % 4], B0[k], bk);
  };
  limb(0, -1.1, 0, 0, 0.9, 0, 0.09, 0.02);
  for (let k = 0; k < 7; k++) {
    const a = k / 7 * Math.PI * 2 + 0.3, y0 = -0.9 + (k % 3) * 0.25, rx = Math.cos(a), rz = Math.sin(a);
    const mx = rx * 0.55, my = y0 + 0.55, mz = rz * 0.55;
    limb(0, y0, 0, mx, my, mz, 0.06, 0.035);
    limb(mx, my, mz, rx * 0.9, my + 0.45, rz * 0.9, 0.035, 0.012);
    limb(mx, my, mz, rx * 0.6 + rz * 0.35, my + 0.6, rz * 0.6 - rx * 0.35, 0.03, 0.01);
  }
  const meshes = { trunk: R.upload(trunk), crown: R.upload(crown), cone: R.upload(cone), limbs: R.upload(limbs) };
  const tx = A['T.x'], tz = A['T.z'], th = A['T.h'], tr = A['T.r'], tg = A['T.g'], nT = tx.length;
  col.trees = { x: new Float32Array(nT), z: new Float32Array(nT) };
  // trees: grouped per tile so off-screen and far-away groups are skipped
  const order = Array.from({ length: nT }, (_, i) => i);
  const tkey = i => Math.floor(tx[i] / 10 / TILE) * 4096 + Math.floor(tz[i] / 10 / TILE);
  order.sort((a, b) => tkey(a) - tkey(b));
  for (let i = 0; i < nT; i++) { col.trees.x[i] = tx[i] / 10; col.trees.z[i] = tz[i] / 10; }
  const buildTrees = (season) => {
    const groups = [];
    const bark = hex('#5a4a3e');
    for (let s0 = 0; s0 < nT;) {
      let s1 = s0; const key = tkey(order[s0]);
      while (s1 < nT && tkey(order[s1]) === key) s1++;
      const n = s1 - s0;
      const tI = new ArrayBuffer(n * 28), cI = new ArrayBuffer(n * 28), kI = new ArrayBuffer(n * 28);
      const tf = new Float32Array(tI), tu = new Uint8Array(tI), cf = new Float32Array(cI), cu = new Uint8Array(cI), kf = new Float32Array(kI), ku = new Uint8Array(kI);
      let nt = 0, nc = 0, nk = 0;
      const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
      for (let q0 = s0; q0 < s1; q0++) {
        const i = order[q0];
        const x = tx[i] / 10, z = tz[i] / 10, h = th[i] / 5, r = tr[i] / 10, g = tg[i], y = H(x, z), seed = hash(x, z);
        mn[0] = Math.min(mn[0], x - r); mx[0] = Math.max(mx[0], x + r); mn[2] = Math.min(mn[2], z - r); mx[2] = Math.max(mx[2], z + r);
        mn[1] = Math.min(mn[1], y - 1); mx[1] = Math.max(mx[1], y + h);
        const yaw = seed * 6.283;
        const trunkR = Math.min(0.12 + h * 0.012, 0.55), trunkH = g === 1 ? h * 0.25 : h * 0.5;
        const o = nt * 7;
        tf[o] = x; tf[o + 1] = y; tf[o + 2] = z; tf[o + 3] = yaw; tf[o + 4] = trunkR; tf[o + 5] = trunkH;
        tu.set([bark[0], bark[1], bark[2], 0], nt * 28 + 24); nt++;
        const [c, m] = crownColour(g, season, seed);
        if (g === 1) {
          const q = nk * 7; kf[q] = x; kf[q + 1] = y + h * 0.15; kf[q + 2] = z; kf[q + 3] = yaw; kf[q + 4] = Math.min(r, h * 0.33) * 1.1; kf[q + 5] = h * 0.85;
          ku.set([c[0], c[1], c[2], m], nk * 28 + 24); nk++;
        } else {
          // species shape: vase-shaped elms, broad oaks and planes, compact flowering trees, narrow birches
        const shp = { 7: [0.92, 1.28], 3: [1.1, 0.88], 9: [1.08, 0.95], 8: [0.85, 0.8], 10: [0.75, 1.15], 2: [1.0, 1.0] }[g] || [1, 1];
        const cr = (m === MAT.BARE ? r * 0.92 : r) * shp[0], ch = Math.max(h - trunkH * 0.75, 2) / 2 * shp[1];
          const q = nc * 7; cf[q] = x; cf[q + 1] = y + h - ch; cf[q + 2] = z; cf[q + 3] = yaw; cf[q + 4] = cr; cf[q + 5] = ch;
          cu.set([c[0], c[1], c[2], m], nc * 28 + 24); nc++;
        }
      }
      const cdata = new Uint8Array(cI, 0, nc * 28);
      groups.push({ min: mn, max: mx, meshes: [
        R.instances(meshes.trunk, new Uint8Array(tI, 0, nt * 28), nt),
        nc ? R.instances(meshes.crown, cdata, nc) : null,
        nk ? R.instances(meshes.cone, new Uint8Array(kI, 0, nk * 28), nk) : null,
        nc && (season === 0 || season === 4) ? R.instances(meshes.limbs, cdata, nc) : null] });
      s0 = s1;
    }
    return groups;
  };
  inst.trees = buildTrees;
  stats.trees = nT;
  // [trees.js] per-tree data for src/trees.js: base position on the terrain, height, crown radius, species, hash
  {
    const d = { x: new Float32Array(nT), y: new Float32Array(nT), z: new Float32Array(nT), h: new Float32Array(nT), r: new Float32Array(nT), g: new Uint8Array(nT), seed: new Float32Array(nT) };
    for (let i = 0; i < nT; i++) {
      const x = tx[i] / 10, z = tz[i] / 10;
      d.x[i] = x; d.z[i] = z; d.y[i] = H(x, z); d.h[i] = th[i] / 5; d.r[i] = tr[i] / 10; d.g[i] = tg[i]; d.seed[i] = hash(x, z);
    }
    inst.treeData = d;
  }

  const pole = new Builder(512);
  pole.cyl(0, 0, 0, 1, 0.09, 0.07, 6, [255, 255, 255], 255);
  const lamps = new Builder(512);
  lamps.box(0, 0, 0, 0.35, 0.22, 0.45, 0, [255, 255, 255], MAT.LAMP);
  const lx = A['L.x'], lz = A['L.z'], lk = A['L.k'], nL = lx.length;
  const pI = new ArrayBuffer(nL * 28), hI = new ArrayBuffer(nL * 28);
  const pf = new Float32Array(pI), pu = new Uint8Array(pI), hf = new Float32Array(hI), hu = new Uint8Array(hI);
  const lampPos = [];
  for (let i = 0; i < nL; i++) {
    const x = lx[i] / 10, z = lz[i] / 10, y = H(x, z), cobra = lk[i] === 0, h = cobra ? 8.5 : 4.2;
    const yaw = hash(x, z) * 6.283;
    pf.set([x, y, z, yaw, 1, h], i * 7); pu.set(cobra ? [118, 122, 126, 0] : [40, 44, 40, 0], i * 28 + 24);
    const off = cobra ? 1.6 : 0;
    hf.set([x + Math.sin(yaw) * off, y + h - 0.1, z + Math.cos(yaw) * off, yaw, cobra ? 1 : 0.8, 1], i * 7); hu.set([255, 236, 200, MAT.LAMP], i * 28 + 24);
    lampPos.push(x, y + h, z);
  }
  inst.poles = R.instances(R.upload(pole), new Uint8Array(pI), nL);
  // light pools on the ground under every lamp (drawn additively at night)
  const PB = new Builder(nL * 10);
  for (let i = 0; i < nL; i++) {
    const x = lampPos[i * 3], z = lampPos[i * 3 + 2], cobra = lk[i] === 0, r = cobra ? 9 : 6, seg = 10;
    const c = PB.v(x, H(x, z) + 0.02, z, [255, 255, 255], 9, 0, 0);
    for (let k = 0; k < seg; k++) { const a = k / seg * Math.PI * 2, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r; PB.v(px, H(px, pz) + 0.02, pz, [255, 255, 255], 9, Math.cos(a), Math.sin(a)); }
    for (let k = 0; k < seg; k++) PB.i3(c, c + 1 + k, c + 1 + (k + 1) % seg);
  }
  inst.pools = R.upload(PB);
  inst.lamps = R.instances(R.upload(lamps), new Uint8Array(hI), nL);

  return {
    T, H, far: R.upload(far), ground: GL.map(t => t.upload(R)), static: ST.upload(R), inst, col, stats, bInfo, lampPos, facadeInfo,
  };
}

// ---------------------------------------------------------------- hand-modelled building context (see src/landmarks/README.md)
function landmarkCtx(S, d) {
  const o = obb(d.rings[0]);
  const P = (u, v, y = 0) => [o.cx + o.ux * u - o.uz * v, y, o.cz + o.uz * u + o.ux * v];
  const ctx = {
    ...d, S, MAT, hex, shade, obb: o, P, SP,
    eave: d.wall, yEave: d.g + d.wall,   // measured eave height (above g) / absolute — `wall` below is the drawing helper
    // walkable steps/ramps: quad = 4 [x,z] corners; height runs from y0 at distance d0 to y1 at d1 along unit (sx, sz)
    // measured from (ox, oz) — the same record the generic Widener steps use. Or pass {pts:[[d,y],…]} for a profile.
    addStairs(quad, top, ramp) {
      const r = quad instanceof Float32Array ? quad : new Float32Array(quad.flat());   // [[x,z],…] or a flat ring
      if (ramp && ramp.pts) d.col.stairs.push({ r, top, lm: 1, profile: { x: ramp.ox, z: ramp.oz, s: ramp.sx, c: ramp.sz, pts: ramp.pts } });
      else if (ramp) d.col.stairs.push({ r, top, lm: 1, ramp: { x: ramp.ox, z: ramp.oz, s: ramp.sx, c: ramp.sz, d0: ramp.d0, d1: ramp.d1, y0: ramp.y0, y1: ramp.y1 } });
      else d.col.stairs.push({ r, top, lm: 1 });
    },
    // a wall quad from (ax,az) to (bx,bz), yb..yt, with procedural windows (style 0 none, 1 sash, 2 modern, 3 house,
    // 4 shop, 5 tall church, 6 round-arched, 7 gothic, 8/9 sash with green/black shutters). Window rows are measured
    // from `base` (default ground) every `fh` metres, `floors` rows; columns are spaced SP[style] metres and centred.
    wall(ax, az, bx, bz, yb, yt, col, win = {}) {
      const L = Math.hypot(bx - ax, bz - az); if (L < 0.01) return;
      const st = win.style ?? 0, sp = SP[st] || 3, cols = st && L > sp * 0.8 ? Math.floor(L / sp) : 0, off = (L - cols * sp) / 2;
      const base = win.base ?? d.g, fh = win.fh ?? d.fh, floors = win.floors ?? Math.max(0, Math.floor((yt - base - 0.4) / fh));
      const w = [st, Math.round(Math.min(25.5, fh) * 10), floors, win.cols ?? cols];
      const a0 = S.v(ax, yb, az, col, MAT.WALL, -off, yb - base, w), a1 = S.v(bx, yb, bz, col, MAT.WALL, L - off, yb - base, w);
      const a2 = S.v(bx, yt, bz, col, MAT.WALL, L - off, yt - base, w), a3 = S.v(ax, yt, az, col, MAT.WALL, -off, yt - base, w);
      S.i3(a0, a1, a2); S.i3(a0, a2, a3);
    },
    // walls all round a ring (flat Float32Array [x,z,...]) between yb and yt
    walls(ring, yb, yt, col, win = {}) { const m = ring.length / 2; for (let k = 0; k < m; k++) ctx.wall(ring[k * 2], ring[k * 2 + 1], ring[((k + 1) % m) * 2], ring[((k + 1) % m) * 2 + 1], yb, yt, col, win); },
    // a walled block on the building's own axes: centre (u, v), half sizes (hu, hv), from yb to yt
    block(u, v, hu, hv, yb, yt, col, win = {}) {
      const c = [P(u - hu, v - hv), P(u + hu, v - hv), P(u + hu, v + hv), P(u - hu, v + hv)];
      for (let k = 0; k < 4; k++) { const a = c[k], b = c[(k + 1) % 4]; ctx.wall(a[0], a[2], b[0], b[2], yb, yt, col, win); }
      S.quad([c[0][0], yt, c[0][2]], [c[1][0], yt, c[1][2]], [c[2][0], yt, c[2][2]], [c[3][0], yt, c[3][2]], col);
      return c;
    },
    // roofs on the building axes: gable (ridge along u), hip, pyramid; 'across' swaps the ridge direction
    gable(u, v, hu, hv, ye, rise, col, wallCol = d.wc, across = false) {
      const Q = across ? (a, b, y) => P(u + b, v + a, y) : (a, b, y) => P(u + a, v + b, y);
      const [A, B2] = across ? [hv, hu] : [hu, hv];
      const a = Q(-A, -B2, ye), b = Q(A, -B2, ye), c = Q(A, B2, ye), e = Q(-A, B2, ye), r0 = Q(-A, 0, ye + rise), r1 = Q(A, 0, ye + rise);
      S.quad(a, b, r1, r0, col, MAT.ROOF); S.quad(c, e, r0, r1, col, MAT.ROOF); S.tri(a, r0, e, wallCol); S.tri(b, c, r1, wallCol);
    },
    hip(u, v, hu, hv, ye, rise, col) {
      const long = hu >= hv, A = long ? hu : hv, B2 = long ? hv : hu, ins = Math.min(B2, A), e = A - ins;
      const Q = long ? (a, b, y) => P(u + a, v + b, y) : (a, b, y) => P(u + b, v + a, y);
      const a = Q(-A, -B2, ye), b = Q(A, -B2, ye), c = Q(A, B2, ye), f = Q(-A, B2, ye), r0 = Q(-e, 0, ye + rise), r1 = Q(e, 0, ye + rise);
      S.quad(a, b, r1, r0, col, MAT.ROOF); S.quad(c, f, r0, r1, col, MAT.ROOF); S.tri(f, a, r0, col, MAT.ROOF); S.tri(b, c, r1, col, MAT.ROOF);
    },
    // gambrel (Massachusetts Hall / Wadsworth House): steep lower slopes then shallow upper ones
    gambrel(u, v, hu, hv, ye, rise, col, wallCol = d.wc) {
      const k = 0.62, a = P(u - hu, v - hv, ye), b = P(u + hu, v - hv, ye), c = P(u + hu, v + hv, ye), e = P(u - hu, v + hv, ye);
      const m0 = P(u - hu, v - hv * k, ye + rise * 0.62), m1 = P(u + hu, v - hv * k, ye + rise * 0.62), n0 = P(u - hu, v + hv * k, ye + rise * 0.62), n1 = P(u + hu, v + hv * k, ye + rise * 0.62);
      const r0 = P(u - hu, v, ye + rise), r1 = P(u + hu, v, ye + rise);
      S.quad(a, b, m1, m0, col, MAT.ROOF); S.quad(m0, m1, r1, r0, col, MAT.ROOF); S.quad(c, e, n0, n1, col, MAT.ROOF); S.quad(n1, n0, r0, r1, col, MAT.ROOF);
      for (const [p, q, mm, nn, rr] of [[a, e, m0, n0, r0], [b, c, m1, n1, r1]]) { S.quad(p, q, nn, mm, wallCol); S.tri(mm, nn, rr, wallCol); }
    },
    pyramid(u, v, hu, hv, ye, rise, col) {
      const c = [P(u - hu, v - hv, ye), P(u + hu, v - hv, ye), P(u + hu, v + hv, ye), P(u - hu, v + hv, ye)], t = P(u, v, ye + rise);
      for (let k = 0; k < 4; k++) S.tri(c[k], c[(k + 1) % 4], t, col, MAT.ROOF);
    },
    // the generic parametric roof over the real footprint (fallback)
    roofOver(rings, shape, rise, ye, col, opts = null) { roof(S, rings, shape, rise, ye, d.wc, col, 0, 0, opts); },
    flat(rings, y, col, mat = MAT.ROOF) { drape(S, rings, () => y, col, mat, 0, 1e6); },
    band(rings, y0, y1, depth, col, top = true, under = false) { band(S, rings, y0, y1, depth, col, top, under); },
    box(u, v, yb, yt, hu, hv, col, mat = 0, yawOff = 0) { const p = P(u, v); S.box(p[0], p[2], yb, yt, hu, hv, Math.atan2(o.ux, o.uz) - Math.PI / 2 + yawOff, col, mat); },
    cyl(u, v, yb, yt, r0, r1, n, col, mat = 0, cap = true) { const p = P(u, v); S.cyl(p[0], p[2], yb, yt, r0, r1, n, col, mat, cap); },
    blob(u, v, y, rx, ry, rz, col, mat = 0, half = false) { const p = P(u, v); S.blob(p[0], y, p[2], rx, ry, rz, col, mat, 10, 6, half); },
    chimney(u, v, yb, yt, col = hex('#8a4535')) { ctx.box(u, v, yb, yt, 0.45, 0.75, col); ctx.box(u, v, yt, yt + 0.15, 0.55, 0.85, shade(col, 0.85)); },
    // flat quad helper in world coords
    quad(a, b, c, e, col, mat = 0) { S.quad(a, b, c, e, col, mat); },
    tri(a, b, c, col, mat = 0) { S.tri(a, b, c, col, mat); },
  };
  return ctx;
}

// ---------------------------------------------------------------- facade detail
// outward-offset copy of a ring (mitred), pointing away from the solid
function offsetRing(r, rings, d) {
  const n = r.length / 2, out = new Float32Array(n * 2);
  let sgn = 1;
  { // which side is outside? test just off the middle of the longest edge
    let best = 0, bk = 0;
    for (let k = 0; k < n; k++) { const L = Math.hypot(r[((k + 1) % n) * 2] - r[k * 2], r[((k + 1) % n) * 2 + 1] - r[k * 2 + 1]); if (L > best) { best = L; bk = k; } }
    const ax = r[bk * 2], az = r[bk * 2 + 1], bx = r[((bk + 1) % n) * 2], bz = r[((bk + 1) % n) * 2 + 1], L = best || 1;
    const nx = -(bz - az) / L, nz = (bx - ax) / L;
    if (pipPoly((ax + bx) / 2 + nx * 0.3, (az + bz) / 2 + nz * 0.3, rings)) sgn = -1;
  }
  for (let k = 0; k < n; k++) {
    const p = (k + n - 1) % n, q = (k + 1) % n;
    let e1x = r[k * 2] - r[p * 2], e1z = r[k * 2 + 1] - r[p * 2 + 1], e2x = r[q * 2] - r[k * 2], e2z = r[q * 2 + 1] - r[k * 2 + 1];
    const l1 = Math.hypot(e1x, e1z) || 1, l2 = Math.hypot(e2x, e2z) || 1;
    const n1x = -e1z / l1 * sgn, n1z = e1x / l1 * sgn, n2x = -e2z / l2 * sgn, n2z = e2x / l2 * sgn;
    let mx = n1x + n2x, mz = n1z + n2z; const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
    const k2 = d / Math.max(0.35, mx * n1x + mz * n1z);
    out[k * 2] = r[k * 2] + mx * k2; out[k * 2 + 1] = r[k * 2 + 1] + mz * k2;
  }
  return out;
}
// a band hugging the walls between y0 and y1, standing `d` proud of them: one shared-vertex strip for the face,
// one for the top ledge (and optionally the soffit underneath)
function band(S, rings, y0, y1, d, col, top = true, under = false) {
  for (const r of rings) {
    const o = offsetRing(r, rings, d), n = r.length / 2;
    const strip = (ax, ay, bx2, by, c) => {   // ring-closed quad strip between two loops
      const base = S.n;
      for (let k = 0; k < n; k++) { S.v(ax(k), ay, bx2(k, 0), c); S.v(ax(k, 1), by, bx2(k, 1), c); }
      for (let k = 0; k < n; k++) { const q = (k + 1) % n, a0 = base + k * 2, b0 = base + q * 2; S.i3(a0, b0, b0 + 1); S.i3(a0, b0 + 1, a0 + 1); }
    };
    // face: offset loop from y0 to y1
    strip(k => o[k * 2], y0, (k, j) => o[k * 2 + 1], y1, col);
    if (top) { const base = S.n; for (let k = 0; k < n; k++) { S.v(r[k * 2], y1, r[k * 2 + 1], shade(col, 1.05)); S.v(o[k * 2], y1, o[k * 2 + 1], shade(col, 1.05)); }
      for (let k = 0; k < n; k++) { const q = (k + 1) % n, a0 = base + k * 2, b0 = base + q * 2; S.i3(a0, b0, b0 + 1); S.i3(a0, b0 + 1, a0 + 1); } }
    if (under) { const base = S.n; for (let k = 0; k < n; k++) { S.v(r[k * 2], y0, r[k * 2 + 1], shade(col, 0.8)); S.v(o[k * 2], y0, o[k * 2 + 1], shade(col, 0.8)); }
      for (let k = 0; k < n; k++) { const q = (k + 1) % n, a0 = base + k * 2, b0 = base + q * 2; S.i3(a0, b0, b0 + 1); S.i3(a0, b0 + 1, a0 + 1); } }
  }
}
function facade(S, rings, fx, g, y0, y1, minh, fh, nF, trim, plc, plh, cor) {
  const h = y1 - g;
  if (fx & 1 && plh > 0 && minh < 1) band(S, rings, y0, g + Math.min(plh, h * 0.3), 0.07, plc, true);
  if (fx & 2 && cor > 0 && h > 3) band(S, rings, y1 - cor, y1, Math.min(0.12 + cor * 0.35, 0.45), trim, true, true);   // cornice
  if ((fx & 4 || fx & 8) && nF >= 2) {
    const last = fx & 8 ? nF - 1 : 1;
    for (let f = 1; f <= last; f++) { const y = g + fh * f; if (y < y1 - cor - 0.5) band(S, rings, y - 0.13, y + 0.13, 0.05, trim); }
  }
  if (fx & 16 || fx & 64) {   // stone quoins / white clapboard corner boards on the outer corners
    const r = rings[0], n = r.length / 2;
    for (let k = 0; k < n; k++) {
      const p = (k + n - 1) % n, q = (k + 1) % n;
      const e1x = r[k * 2] - r[p * 2], e1z = r[k * 2 + 1] - r[p * 2 + 1], e2x = r[q * 2] - r[k * 2], e2z = r[q * 2 + 1] - r[k * 2 + 1];
      const cosA = (e1x * e2x + e1z * e2z) / ((Math.hypot(e1x, e1z) * Math.hypot(e2x, e2z)) || 1);
      if (cosA > 0.6 || Math.hypot(e2x, e2z) < 2) continue;      // only real corners
      const x = r[k * 2], z = r[k * 2 + 1], yaw = Math.atan2(e2x, e2z) - Math.PI / 2;
      const top = y1 - (fx & 2 ? cor * 1.7 : 0), bot = g + (fx & 1 ? Math.min(plh, h * 0.3) : 0);
      if (fx & 64) { S.box(x, z, bot, top, 0.14, 0.14, yaw, trim); continue; }
      for (let y = bot, j = 0; y + 0.5 < top; y += 0.62, j++) S.box(x, z, y, y + 0.55, j % 2 ? 0.42 : 0.26, j % 2 ? 0.26 : 0.42, yaw, trim);
    }
  }
  if (fx & 32) {   // roof balustrade
    const r = rings[0], n = r.length / 2, pts = new Float32Array(n * 2 + 2);
    pts.set(r); pts[n * 2] = r[0]; pts[n * 2 + 1] = r[1];
    wallStrip(S, pts, 0.95, () => y1, trim, MAT.RAIL);
    band(S, [rings[0]], y1 + 0.85, y1 + 1.0, 0.05, trim);
  }
}

// first edge height (dm) of a TIN building: the running sum restarts per building
function acc0(ey, start) { return ey[start]; }

// measured roof: Delaunay over outline vertices + interior LiDAR points, keeping triangles inside the footprint
function tinRoof(S, rings, tin, col) {
  const pts = [];
  let k = 0;
  for (const r of rings) for (let j = 0; j < r.length; j += 2) pts.push(r[j], tin.ey[k++], r[j + 1]);
  for (let j = 0; j < tin.ex.length; j += 3) pts.push(tin.ex[j], tin.ex[j + 1], tin.ex[j + 2]);
  const n = pts.length / 3, xy = new Float64Array(n * 2);
  for (let j = 0; j < n; j++) { xy[j * 2] = pts[j * 3]; xy[j * 2 + 1] = pts[j * 3 + 2]; }
  const T = new Delaunator(xy).triangles;
  const inside = (x, z) => pipPoly(x, z, rings);
  const keep = [];
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t], b = T[t + 1], c = T[t + 2];
    const ax = xy[a * 2], az = xy[a * 2 + 1], bx = xy[b * 2], bz = xy[b * 2 + 1], cx = xy[c * 2], cz = xy[c * 2 + 1];
    if (!inside((ax + bx + cx) / 3, (az + bz + cz) / 3)) continue;
    // drop slivers that cut across a notch in the outline
    if (!inside((ax + bx) / 2 * 0.98 + (ax + bx + cx) / 3 * 0.02, (az + bz) / 2 * 0.98 + (az + bz + cz) / 3 * 0.02) ||
        !inside((bx + cx) / 2 * 0.98 + (ax + bx + cx) / 3 * 0.02, (bz + cz) / 2 * 0.98 + (az + bz + cz) / 3 * 0.02) ||
        !inside((cx + ax) / 2 * 0.98 + (ax + bx + cx) / 3 * 0.02, (cz + az) / 2 * 0.98 + (az + bz + cz) / 3 * 0.02)) continue;
    keep.push(a, b, c);
  }
  // smooth vertex normals (area-weighted): LiDAR noise reads as gentle undulation instead of crumpled facets.
  // The shader takes the normal's x/z from the uv slot on roof vertices.
  const N = new Float32Array(n * 3);
  for (let t = 0; t < keep.length; t += 3) {
    const a = keep[t] * 3, b = keep[t + 1] * 3, c = keep[t + 2] * 3;
    const ux = pts[b] - pts[a], uy = pts[b + 1] - pts[a + 1], uz = pts[b + 2] - pts[a + 2];
    const vx = pts[c] - pts[a], vy = pts[c + 1] - pts[a + 1], vz = pts[c + 2] - pts[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
    for (const q of [a, b, c]) { N[q] += nx; N[q + 1] += ny; N[q + 2] += nz; }
  }
  const base = S.n;
  for (let j = 0; j < n; j++) {
    const l = Math.hypot(N[j * 3], N[j * 3 + 1], N[j * 3 + 2]) || 1;
    S.v(pts[j * 3], pts[j * 3 + 1], pts[j * 3 + 2], col, MAT.ROOF, N[j * 3] / l + 1e-4, N[j * 3 + 2] / l);
  }
  for (let t = 0; t < keep.length; t += 3) S.i3(base + keep[t], base + keep[t + 1], base + keep[t + 2]);
}

// ---------------------------------------------------------------- roofs
function roof(S, rings, shape, rise, y1, wc, rc, i, across = 0, deco = null) {
  const outer = rings[0];
  const rcol = shade(rc, 0.95 + hash(i, 3) * 0.1);
  const flat = () => drape(S, rings, () => y1, rcol, MAT.ROOF, 0, 1e6);
  if (!shape) return flat();
  const o = obb(outer);
  const area = Math.abs(ringArea(outer));
  if (rise < 0) rise = Math.min(o.hw * 0.75, 9);
  if (rise < 0.3) return flat();
  const rect = rings.length === 1 && area / (4 * o.hl * o.hw) > 0.86;
  if (across && shape === 1) { [o.ux, o.uz] = [-o.uz, o.ux]; [o.hl, o.hw] = [o.hw, o.hl]; }   // LiDAR says the ridge runs the short way
  const P = (u, v, y) => [o.cx + o.ux * u - o.uz * v, y, o.cz + o.uz * u + o.ux * v];
  const { hl, hw } = o, top = y1 + rise;
  if (rect && shape === 4) {               // dome
    flat();
    S.blob(o.cx, y1, o.cz, hw, rise, hw, rcol, MAT.ROOF, 10, 6, true);
    return;
  }
  if (rect && shape === 3) {               // pyramid
    const c = P(0, 0, top), p = [P(-hl, -hw, y1), P(hl, -hw, y1), P(hl, hw, y1), P(-hl, hw, y1)];
    for (let k = 0; k < 4; k++) S.tri(p[k], p[(k + 1) % 4], c, rcol, MAT.ROOF);
    return;
  }
  // dormers: little gabled boxes on both long slopes, white-trimmed, with a window
  if (deco && deco.dorm && rect && (shape === 1 || shape === 2 || shape === 5) && hw > 3 && rise > 2) {
    const nd = Math.min(deco.dorm, Math.floor((2 * hl - 4) / 3.2));
    for (let k = 0; k < nd; k++) for (const sg of [1, -1]) {
      const u = -hl + 2 + (k + 0.5) * (2 * hl - 4) / nd, v = sg * hw * 0.55;
      const yb = y1 + rise * (1 - Math.abs(v) / hw) - 0.3, dw = 0.85, dd = hw * 0.32, dh = 1.7;
      const c = P(u, v + sg * dd * 0.5, 0);
      const yaw = Math.atan2(o.ux, o.uz) + Math.PI / 2;
      S.box(c[0], c[2], yb - 0.6, yb + dh, dw, dd * 0.5, yaw, deco.trim);
      const f = P(u, v + sg * dd + sg * 0.02, 0), gx = o.uz * -sg, gz = o.ux * sg;
      S.quad([f[0] - o.ux * 0.45, yb + 0.25, f[2] - o.uz * 0.45], [f[0] + o.ux * 0.45, yb + 0.25, f[2] + o.uz * 0.45],
             [f[0] + o.ux * 0.45, yb + 1.45, f[2] + o.uz * 0.45], [f[0] - o.ux * 0.45, yb + 1.45, f[2] - o.uz * 0.45], [38, 44, 52], MAT.GLASS);
      const a0 = P(u - dw, v - sg * dd * 0.5 + sg * dd, yb + dh), a1 = P(u + dw, v - sg * dd * 0.5 + sg * dd, yb + dh);
      const b0 = P(u - dw, v - sg * dd * 0.5, yb + dh), b1 = P(u + dw, v - sg * dd * 0.5, yb + dh);
      const ap = P(u, v - sg * dd * 0.5 + sg * dd, yb + dh + 0.7), bp = P(u, v - sg * dd * 0.5, yb + dh + 0.7);
      S.quad(a0, b0, bp, ap, rcol, MAT.ROOF); S.quad(a1, b1, bp, ap, rcol, MAT.ROOF);
      S.tri(a0, a1, ap, deco.trim);
      void gx; void gz;
    }
  }
  if (rect && shape === 1) {               // gable along the long axis
    const a = P(-hl, -hw, y1), b = P(hl, -hw, y1), c = P(hl, hw, y1), d = P(-hl, hw, y1), r0 = P(-hl, 0, top), r1 = P(hl, 0, top);
    S.quad(a, b, r1, r0, rcol, MAT.ROOF); S.quad(c, d, r0, r1, rcol, MAT.ROOF);
    const gw = deco && deco.gable ? deco.gable : shade(wc, 0.96);   // e.g. Holden Chapel's blue pediment
    S.tri(a, r0, d, gw); S.tri(b, c, r1, gw);
    return;
  }
  if (rect) {                              // hip (and mansard / complex on simple boxes)
    const ins = Math.min(hw, rise / 0.75), e = Math.max(hl - ins, 0);
    const a = P(-hl, -hw, y1), b = P(hl, -hw, y1), c = P(hl, hw, y1), d = P(-hl, hw, y1);
    if (shape === 5 && hw > 6) {           // mansard: steep sides, flat top
      const m = Math.min(2.5, hw * 0.3), q = [P(-hl + m, -hw + m, top), P(hl - m, -hw + m, top), P(hl - m, hw - m, top), P(-hl + m, hw - m, top)];
      S.quad(a, b, q[1], q[0], rcol, MAT.ROOF); S.quad(b, c, q[2], q[1], rcol, MAT.ROOF); S.quad(c, d, q[3], q[2], rcol, MAT.ROOF); S.quad(d, a, q[0], q[3], rcol, MAT.ROOF);
      S.quad(q[0], q[1], q[2], q[3], shade(rcol, 1.05), MAT.ROOF);
      return;
    }
    const r0 = P(-e, 0, top), r1 = P(e, 0, top);
    S.quad(a, b, r1, r0, rcol, MAT.ROOF); S.quad(c, d, r0, r1, rcol, MAT.ROOF); S.tri(d, a, r0, rcol, MAT.ROOF); S.tri(b, c, r1, rcol, MAT.ROOF);
    return;
  }
  // irregular footprint: height = distance to the outline × slope, capped at the measured rise — a true hip roof
  const slope = 0.72;
  const segs = [];
  for (const r of rings) { const n = r.length / 2; for (let k = 0; k < n; k++) segs.push(r[k * 2], r[k * 2 + 1], r[((k + 1) % n) * 2], r[((k + 1) % n) * 2 + 1]); }
  const hAt = (x, z) => {
    let d = 1e9;
    for (let k = 0; k < segs.length; k += 4) {
      const ax = segs[k], az = segs[k + 1], dx = segs[k + 2] - ax, dz = segs[k + 3] - az, L = dx * dx + dz * dz;
      const t = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L)) : 0;
      const q = (x - ax - t * dx) ** 2 + (z - az - t * dz) ** 2; if (q < d) d = q;
    }
    return y1 + Math.min(Math.sqrt(d) * slope, rise);
  };
  drape(S, rings, hAt, rcol, MAT.ROOF, 0, Math.max(1.6, Math.min(4, Math.sqrt(area) / 12)));
}

// ---------------------------------------------------------------- landmarks
const WHITE = hex('#eeebe3'), BRICKC = hex('#8e4636'), SLATE = hex('#4b4e56'), GOLD = hex('#d4a640'), BRONZE = hex('#4a3b2a');
const DOME = { blue: hex('#3f6fa8'), red: hex('#9a3b2c'), gold: hex('#d4a640'), white: hex('#e8e4da'), green: hex('#5f9c88') };   // Eliot's copper-green cupola

function landmark(S, l, H, col) {
  const kind = l[0];
  if (kind === 'tower') {
    const [, x, z, style, hmax, base, half] = l;
    const g = H(x, z), top = g + hmax, b = g + base - 1;
    const own = l[8] ? hex(l[8]) : BRICKC;   // the building's own wall colour: brick chimneys on brick, concrete plant on concrete
    if (style === 'chimney') { S.box(x, z, b, top, Math.min(half, 0.9), Math.min(half, 0.9), 0, own); return; }
    if (style === 'stack') { S.cyl(x, z, b, top, Math.max(half * 0.9, 0.4), Math.max(half * 0.75, 0.3), 10, hex('#8a7f74')); return; }
    if (style === 'block') { S.box(x, z, b, top, half, half, 0, shade(own, 0.95)); return; }
    if (style === 'spire' || style === 'brick') {
      const spire = style === 'spire' ? Math.min((hmax - base) * 0.45, 22) : Math.min(half * 1.4, 6);
      S.box(x, z, b, top - spire, half, half, 0, style === 'spire' ? hex('#9a8f80') : BRICKC);
      S.cyl(x, z, top - spire, top, half * 1.3, 0, 4, SLATE, 0, false, Math.PI / 4);
      return;
    }
    if (style === 'steeple') {   // Memorial Church: brick base, white Georgian stages, spire
      const H1 = top - b, w = half;
      S.box(x, z, b, b + H1 * 0.36, w, w, 0, BRICKC);
      S.box(x, z, b + H1 * 0.36, b + H1 * 0.38, w + 0.25, w + 0.25, 0, WHITE);
      S.box(x, z, b + H1 * 0.38, b + H1 * 0.52, w * 0.8, w * 0.8, 0, WHITE);
      S.cyl(x, z, b + H1 * 0.52, b + H1 * 0.64, w * 0.75, w * 0.7, 8, WHITE, 0, true, Math.PI / 8);
      S.cyl(x, z, b + H1 * 0.64, b + H1 * 0.70, w * 0.6, w * 0.55, 8, WHITE, 0, true, Math.PI / 8);
      S.cyl(x, z, b + H1 * 0.70, top - 1.2, w * 0.5, 0.05, 8, WHITE, 0, false, Math.PI / 8);
      S.cyl(x, z, top - 1.2, top, 0.08, 0.04, 4, GOLD);
      col.segs.push(x - w, z - w, x + w, z - w, 0.05, x + w, z - w, x + w, z + w, 0.05, x + w, z + w, x - w, z + w, 0.05, x - w, z + w, x - w, z - w, 0.05);
      return;
    }
    // house towers: brick shaft, white belfry, coloured cupola
    const dc = DOME[style] || WHITE, H1 = top - b, w = Math.max(half, 2.4);
    S.box(x, z, b, b + H1 * 0.62, w, w, 0, BRICKC);
    S.box(x, z, b + H1 * 0.62, b + H1 * 0.64, w + 0.2, w + 0.2, 0, WHITE);
    S.cyl(x, z, b + H1 * 0.64, b + H1 * 0.8, w * 0.8, w * 0.75, 8, WHITE, 0, true, Math.PI / 8);
    S.blob(x, b + H1 * 0.8, z, w * 0.75, H1 * 0.13, w * 0.75, dc, 0, 10, 6, true);
    S.cyl(x, z, b + H1 * 0.92, top, 0.25, 0.03, 6, GOLD);
    return;
  }
  if (kind === 'portico') {     // Memorial Church: white columns + pediment toward Tercentenary Theatre
    const [, x, z, yaw, half, wall] = l, g = H(x, z);
    const ux = Math.cos(yaw), uz = -Math.sin(yaw);
    for (let k = -2; k <= 2; k++) {
      const cx = x + ux * k * half / 2.4, cz = z + uz * k * half / 2.4;
      S.cyl(cx, cz, g, g + wall * 0.78, 0.45, 0.4, 10, WHITE);
    }
    S.box(x, z, g + wall * 0.78, g + wall * 0.88, half + 0.6, 1.4, yaw, WHITE);
    const s = Math.sin(yaw), c = Math.cos(yaw), P = (a, h, d) => [x + a * c + d * s, h, z - a * s + d * c];
    const yb = g + wall * 0.88, yt = yb + half * 0.4;
    S.tri(P(-half - 0.6, yb, 1.4), P(half + 0.6, yb, 1.4), P(0, yt, 1.4), WHITE);
    S.tri(P(-half - 0.6, yb, -1.4), P(half + 0.6, yb, -1.4), P(0, yt, -1.4), WHITE);
    S.quad(P(-half - 0.6, yb, -1.4), P(-half - 0.6, yb, 1.4), P(0, yt, 1.4), P(0, yt, -1.4), SLATE);
    S.quad(P(half + 0.6, yb, -1.4), P(half + 0.6, yb, 1.4), P(0, yt, 1.4), P(0, yt, -1.4), SLATE);
    S.box(x, z - 0, g - 0.5, g + 0.5, half + 1.5, 2.6, yaw, hex('#cfc8bb'));
    return;
  }
  if (kind === 'colonnade') {   // Widener: twelve columns and the long front steps, both measured from LiDAR
    const [, x, z, yaw, half, , colD0, colTop, prof] = l;
    const colD = Math.max(colD0, 0) + 1.0;   // OSM's outline includes the portico: stand the columns just in front of it
    const s = Math.sin(yaw), c = Math.cos(yaw), P = (a, d) => [x + a * c + d * s, z - a * s + d * c];
    const stone = hex('#e3dccd'), tread = hex('#cdc6b8');
    const pts = []; for (let k = 0; k + 1 < (prof || []).length; k += 2) pts.push([prof[k], prof[k + 1]]);
    const floor = pts.length ? Math.max(...pts.slice(0, 4).map(p => p[1])) : H(x, z) + 2.4;
    // portico floor between the facade and the columns
    const [fx, fz] = P(0, colD - 0.6);
    S.box(fx, fz, floor - 3, floor, half + 1.2, 1.6, yaw, stone);
    // steps: follow the measured profile, quantised into 16 cm risers
    let prevY = floor;
    for (let k = 1; k < pts.length; k++) {
      const [d0, y0] = pts[k - 1], [d1, y1] = pts[k];
      if (y1 > prevY - 0.08) continue;
      const nSteps = Math.max(1, Math.round((prevY - y1) / 0.16));
      for (let q = 1; q <= nSteps; q++) {
        const yy = prevY - (prevY - y1) * q / nSteps, dd = d0 + (d1 - d0) * q / nSteps;
        const [sx, sz] = P(0, dd); S.box(sx, sz, yy - 1.5, yy, half + 1.2, 0.28, yaw, q % 2 ? tread : shade(tread, 0.97));
      }
      prevY = y1;
    }
    // columns from the portico floor to the measured entablature
    const colH = Math.max(4, colTop - floor - 1.8);
    for (let k = 0; k < 12; k++) {
      const [cx, cz] = P(-half + (k + 0.5) * (2 * half / 12), colD);
      S.box(cx, cz, floor, floor + 0.5, 0.75, 0.75, yaw, stone);                   // plinth
      S.cyl(cx, cz, floor + 0.5, floor + 0.5 + colH, 0.62, 0.54, 14, hex('#ebe5d7'));
      S.box(cx, cz, floor + 0.5 + colH, floor + 0.8 + colH, 0.78, 0.78, yaw, stone); // capital
    }
    const [ex, ez] = P(0, colD);
    S.box(ex, ez, floor + 0.8 + colH, floor + 2.4 + colH, half + 0.6, 1.1, yaw, stone);   // entablature
    if (pts.length > 1) {
      const d0 = pts[0][0], d1 = pts[pts.length - 1][0];
      const q = [P(-half - 1.2, colD - 1.5), P(half + 1.2, colD - 1.5), P(half + 1.2, d1), P(-half - 1.2, d1)];
      // walkable ramp along the measured heights
      col.stairs.push({ r: new Float32Array(q.flat()), top: floor, profile: { x, z, s, c, pts } });
    }
    return;
  }
  if (kind === 'spire') {       // Memorial Hall tower crown
    const [, x, z, h] = l, g = H(x, z);
    S.cyl(x, z, g + h - 3, g + h, 0.3, 0.05, 6, GOLD);
    return;
  }
  if (kind === 'statue') {      // John Harvard, seated, on a granite plinth
    const [, x, z, yaw] = l, g = H(x, z);
    S.box(x, z, g - 0.3, g + 1.9, 1.15, 1.45, yaw, hex('#b5b0a6'));
    S.box(x, z, g + 1.9, g + 2.05, 1.25, 1.55, yaw, hex('#c5c0b6'));
    S.box(x, z, g + 2.05, g + 2.7, 0.75, 0.6, yaw, BRONZE);         // chair
    const s = Math.sin(yaw), c = Math.cos(yaw), P = (a, d) => [x + a * c + d * s, z - a * s + d * c];
    const [bx, bz] = P(0, -0.15); S.box(bx, bz, g + 2.7, g + 3.7, 0.42, 0.3, yaw, BRONZE);     // body
    const [kx, kz] = P(0, 0.35); S.box(kx, kz, g + 2.65, g + 2.95, 0.4, 0.45, yaw, BRONZE);    // lap
    const [fx, fz] = P(0, 0.75); S.box(fx, fz, g + 2.05, g + 2.7, 0.35, 0.15, yaw, BRONZE);
    // the left foot, polished gold by a century of tourists
    const [lx, lz] = P(-0.18, 0.95); S.box(lx, lz, g + 2.05, g + 2.18, 0.1, 0.18, yaw, hex('#d9b25a'));
    S.blob(x - s * 0.1, g + 3.95, z - c * 0.1, 0.2, 0.25, 0.2, BRONZE, 0, 7, 4);
    col.segs.push(...(() => { const q = [P(-1.2, -1.5), P(1.2, -1.5), P(1.2, 1.5), P(-1.2, 1.5)]; const o = []; for (let k = 0; k < 4; k++) o.push(...q[k], ...q[(k + 1) % 4], 0.1); return o; })());
    return;
  }
  if (kind === 'flag') {
    const [, x, z, h] = l, g = H(x, z);
    S.cyl(x, z, g, g + h, 0.08, 0.05, 6, hex('#d9d9d9'));
    S.box(x + 0.9, z, g + h - 1.3, g + h - 0.1, 0.85, 0.02, 0, hex('#a51c30'));
  }
}

// ---------------------------------------------------------------- City of Cambridge 3D buildings
// Photogrammetric meshes (CyberCity 3D, ~10 cm), welded and quantised by tools/build_world.py. Each flat wall gets its
// own centred window grid from the building's style; roofs take the measured roof colour and the slate/gravel shader.
function cityMeshes(A, q, cmStyle, lmBuilt, bCm, H, ST, pal, pickFacade) {
  const FB = A['CM.b'], NV = A['CM.nv'], NT = A['CM.nt'], DV = A['CM.v'], DI = A['CM.i'];
  let pv = 0, pi = 0, idx = 0, drawn = 0;
  const def = { g: 0, wc: hex('#b9b2a6'), rc: [120, 118, 116], style: 2, fh: 3.4, nF: 0, i: 0 };
  for (let f = 0; f < FB.length; f++) {
    const nv = NV[f], nt = NT[f], bi = FB[f];
    const P = new Float32Array(nv * 3);
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < nv; k++) {
      if (k === 0) { x = DV[pv]; y = DV[pv + 1]; z = DV[pv + 2]; } else { x += DV[pv]; y += DV[pv + 1]; z += DV[pv + 2]; }
      pv += 3; P[k * 3] = x * q; P[k * 3 + 1] = y * q; P[k * 3 + 2] = z * q;
    }
    const T = new Uint16Array(nt * 3);
    for (let k = 0; k < nt * 3; k++) { idx += DI[pi++]; T[k] = idx; }
    // skip meshes whose footprint a landmark module drew, or whose footprint kept its generic building
    if (bi >= 0 && (lmBuilt.has(bi) || !bCm[bi])) continue;
    const st = bi >= 0 && cmStyle[bi] ? cmStyle[bi] : { ...def, g: H(P[0], P[2]) };
    const S = ST.at(P[0], P[2]);
    drawn++;
    // classify triangles; group the walls by plane so windows line up across each facade
    const planes = new Map(), roofT = [];
    for (let t = 0; t < nt; t++) {
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      if (Math.abs(ny) > 0.4) { roofT.push(t); continue; }
      const h = Math.hypot(nx, nz) || 1, hx = nx / h, hz = nz / h, d = hx * P[a] + hz * P[a + 2];
      const key = Math.round(Math.atan2(hx, hz) * 36 / Math.PI) + ':' + Math.round(d / 0.4);
      let pl = planes.get(key);
      if (!pl) planes.set(key, pl = { tx: -hz, tz: hx, hx, hz, px: P[a], pz: P[a + 2], cx: 0, cz: 0, t: [], u0: 1e9, u1: -1e9 });
      pl.t.push(t); pl.cx += (P[a] + P[b] + P[c]) / 3; pl.cz += (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
      for (const v of [a, b, c]) { const u = pl.tx * P[v] + pl.tz * P[v + 2]; pl.u0 = Math.min(pl.u0, u); pl.u1 = Math.max(pl.u1, u); }
    }
    const sp = SP[st.style] || 3;
    for (const pl of planes.values()) {
      const L = pl.u1 - pl.u0, cols = st.style && L > sp * 0.8 ? Math.floor(L / sp) : 0, off = (L - cols * sp) / 2;
      const win = [st.style, Math.round(st.fh * 10), st.nF || Math.max(0, Math.floor((maxY(P, pl.t, T) - st.g - 0.4) / st.fh)), cols];
      const c = shade(st.wc, 0.96 + hash(st.i, pl.t[0]) * 0.08), map = new Map();
      // photographed wall? r = -tangent runs left->right seen from outside, so its span is (-u1 .. -u0)
      let ph = null;
      if (pickFacade && st.rings && L > 3) {
        // which side is outside: probe 2.5 m each way (mesh walls can sit a little off the surveyed outline); else face away from the centre
        const cx = pl.cx / pl.t.length, cz = pl.cz / pl.t.length, R0 = st.rings[0];
        const fwd = pipPoly(cx + pl.hx * 2.5, cz + pl.hz * 2.5, st.rings), back = pipPoly(cx - pl.hx * 2.5, cz - pl.hz * 2.5, st.rings);
        let ox = 0, oz = 0; for (let k = 0; k < R0.length; k += 2) { ox += R0[k]; oz += R0[k + 1]; } ox /= R0.length / 2; oz /= R0.length / 2;
        const out = fwd !== back ? back : (cx - ox) * pl.hx + (cz - oz) * pl.hz > 0;
        ph = out ? pickFacade(bi, pl.hx, pl.hz, cx, cz, L, -pl.u1, st.style) : pickFacade(bi, -pl.hx, -pl.hz, cx, cz, L, pl.u0, st.style);
      }
      if (ph) win[0] = ph.k;
      const vtx = v => {
        let o = map.get(v); if (o !== undefined) return o;
        const X = P[v * 3], Y = P[v * 3 + 1], Z = P[v * 3 + 2];
        o = ph ? S.v(X, Y, Z, c, MAT.PHOTO, ((X * ph.rx + Z * ph.rz) - ph.u0) * ph.s, Y - st.g, win)
          : S.v(X, Y, Z, c, MAT.WALL, pl.tx * X + pl.tz * Z - pl.u0 - off, Y - st.g, win);
        map.set(v, o); return o;
      };
      for (const t of pl.t) S.i3(vtx(T[t * 3]), vtx(T[t * 3 + 1]), vtx(T[t * 3 + 2]));
    }
    if (roofT.length) {
      const rc = shade(st.rc, 0.97 + hash(st.i, 7) * 0.06), map = new Map();
      const vtx = v => { let o = map.get(v); if (o === undefined) { o = S.v(P[v * 3], P[v * 3 + 1], P[v * 3 + 2], rc, MAT.ROOF, 0, 0); map.set(v, o); } return o; };
      for (const t of roofT) S.i3(vtx(T[t * 3]), vtx(T[t * 3 + 1]), vtx(T[t * 3 + 2]));
    }
  }
  return drawn;
}
function maxY(P, ts, T) { let m = -1e9; for (const t of ts) for (let k = 0; k < 3; k++) m = Math.max(m, P[T[t * 3 + k] * 3 + 1]); return m; }
