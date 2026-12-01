// Walking physics: a capsule (circle in plan) pushed out of wall segments, ground height from terrain, stairs,
// bridge decks and the river. Everything lives in an 8 m uniform grid.
import { pipRing, pipPoly } from './world.js';

const CELL = 8;

export function createPhysics(world, W) {
  const { col, H } = world;
  const grid = new Map();
  const key = (i, j) => i * 100003 + j;
  const add = (x0, z0, x1, z1, kind, item) => {
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++)
      for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
        const k = key(i, j); let c = grid.get(k);
        if (!c) grid.set(k, c = { s: [], b: [], st: [], d: [], w: [], t: [] });
        c[kind].push(item);
      }
  };
  const S = col.segs;
  for (let k = 0; k < S.length; k += 5) add(Math.min(S[k], S[k + 2]) - 1, Math.min(S[k + 1], S[k + 3]) - 1, Math.max(S[k], S[k + 2]) + 1, Math.max(S[k + 1], S[k + 3]) + 1, 's', k);
  for (const b of col.solids) add(b.x0, b.z0, b.x1, b.z1, 'b', b);
  for (const s of col.stairs) {
    let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
    for (let k = 0; k < s.r.length; k += 2) { x0 = Math.min(x0, s.r[k]); x1 = Math.max(x1, s.r[k]); z0 = Math.min(z0, s.r[k + 1]); z1 = Math.max(z1, s.r[k + 1]); }
    add(x0, z0, x1, z1, 'st', s);
  }
  for (const d of col.decks) {
    const p = d.p;
    for (let k = 2; k < p.length; k += 2) add(Math.min(p[k - 2], p[k]) - d.hw, Math.min(p[k - 1], p[k + 1]) - d.hw, Math.max(p[k - 2], p[k]) + d.hw, Math.max(p[k - 1], p[k + 1]) + d.hw, 'd', [d, k / 2]);
  }
  for (const w of col.water) {
    const r = w[0]; let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
    for (let k = 0; k < r.length; k += 2) { x0 = Math.min(x0, r[k]); x1 = Math.max(x1, r[k]); z0 = Math.min(z0, r[k + 1]); z1 = Math.max(z1, r[k + 1]); }
    add(x0, z0, x1, z1, 'w', w);
  }
  for (let i = 0; i < col.trees.x.length; i++) add(col.trees.x[i], col.trees.z[i], col.trees.x[i], col.trees.z[i], 't', i);
  const cellAt = (x, z) => grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));

  // ground height at (x,z) for something whose feet are currently at y (so we can stand on decks and walk under them)
  function ground(x, z, y = 1e9) {
    let g = H(x, z), surf = 'land';
    const c = cellAt(x, z);
    if (!c) return { g, surf };
    for (const w of c.w) if (pipPoly(x, z, w)) { g = W.water - 1.15; surf = 'water'; break; }
    for (const s of c.st) {
      if (!pipRing(x, z, s.r)) continue;
      let t = s.top;
      if (s.profile) {
        const pr = s.profile, d = (x - pr.x) * pr.s + (z - pr.z) * pr.c, P = pr.pts;
        t = P[0][1];
        for (let k = 1; k < P.length; k++) if (d >= P[k - 1][0]) t = d >= P[k][0] ? P[k][1] : P[k - 1][1] + (P[k][1] - P[k - 1][1]) * (d - P[k - 1][0]) / (P[k][0] - P[k - 1][0]);
        if (d < P[0][0]) t = s.top;
      } else if (s.ramp) {
        const r = s.ramp, d = (x - r.x) * r.s + (z - r.z) * r.c;
        t = d <= r.d0 ? r.y0 : d >= r.d1 ? r.y1 : r.y0 + (r.y1 - r.y0) * (d - r.d0) / (r.d1 - r.d0);
      }
      if (t > g && t < y + 0.9) { g = t; surf = 'stairs'; }
    }
    for (const [d, k] of c.d) {
      const p = d.p, ax = p[k * 2 - 2], az = p[k * 2 - 1], bx = p[k * 2], bz = p[k * 2 + 1];
      const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
      if ((x - ax - t * dx) ** 2 + (z - az - t * dz) ** 2 > d.hw * d.hw) continue;
      const y2 = d.deckY((d.cum[k - 1] + Math.sqrt(L2) * t) / d.total);
      if (y2 > g - 0.5 && y2 < y + 1.2) { g = y2; surf = 'bridge'; }
    }
    return { g, surf };
  }

  function insideBuilding(x, z) {
    const c = cellAt(x, z);
    if (!c) return null;
    for (const b of c.b) if (x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1 && pipPoly(x, z, b.rings)) return b;
    return null;
  }

  // move a circle of radius r from (x,z) by (dx,dz); returns new [x,z]
  function move(x, z, dx, dz, r, y) {
    const L = Math.hypot(dx, dz), n = Math.max(1, Math.ceil(L / (r * 0.8)));
    for (let s = 0; s < n; s++) {
      let nx = x + dx / n, nz = z + dz / n;
      for (let it = 0; it < 3; it++) {
        const c = cellAt(nx, nz);
        if (!c) break;
        for (const k of c.s) {
          const ax = S[k], az = S[k + 1], bx = S[k + 2], bz = S[k + 3], rr = r + S[k + 4];
          const ex = bx - ax, ez = bz - az, L2 = ex * ex + ez * ez;
          const t = L2 ? Math.max(0, Math.min(1, ((nx - ax) * ex + (nz - az) * ez) / L2)) : 0;
          const qx = ax + t * ex, qz = az + t * ez, ddx = nx - qx, ddz = nz - qz, d = Math.hypot(ddx, ddz);
          if (d < rr && d > 1e-6) { nx = qx + ddx / d * rr; nz = qz + ddz / d * rr; }
        }
        for (const i of c.t) {
          const tx = col.trees.x[i], tz = col.trees.z[i], ddx = nx - tx, ddz = nz - tz, d = Math.hypot(ddx, ddz), rr = r + 0.3;
          if (d < rr && d > 1e-6) { nx = tx + ddx / d * rr; nz = tz + ddz / d * rr; }
        }
      }
      const b = insideBuilding(nx, nz);
      if (b && y < b.top - 0.5) break;      // never tunnel into a building
      x = nx; z = nz;
    }
    return [x, z];
  }

  // camera: pull in so walls never come between the player and the lens
  function clearLine(ax, ay, az, bx, by, bz) {
    const L = Math.hypot(bx - ax, by - ay, bz - az), n = Math.ceil(L / 0.7);
    for (let i = 1; i <= n; i++) {
      const t = i / n, x = ax + (bx - ax) * t, y = ay + (by - ay) * t, z = az + (bz - az) * t;
      const b = insideBuilding(x, z);
      if ((b && y < b.top + 0.3) || y < H(x, z) + 0.3) return Math.max(0, (i - 1.5) / n);
    }
    return 1;
  }

  return { ground, move, insideBuilding, clearLine };
}
