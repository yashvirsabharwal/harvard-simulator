// Hand-modelled buildings — see README.md. Keys are exact OSM building names.
// Memorial Hall (Ware & Van Brunt, 1878) with its tower and Annenberg Hall, Memorial Church (1932) with its steeple and
// portico, Sever Hall (H. H. Richardson, 1880). Sizes come from the measured footprints / LiDAR heights in ctx; the
// massing, window rhythm, roof bands and ornaments from photographs.

// ---------------------------------------------------------------- shared kit
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function kit(ctx) {
  const S = ctx.S, M = ctx.MAT, g = ctx.g;
  const BRICKWIN = [1, 30, 0, 0];   // style 1, no window rows: the shader's running-bond brick, no windows
  const K = {
    S, M, g,
    // a local frame: a along (ex, ez), b to its left (north for an east axis), origin (cx, cz)
    frame(cx, cz, ex, ez) {
      const l = Math.hypot(ex, ez) || 1; ex /= l; ez /= l;
      const nx = ez, nz = -ex;
      const F = {
        ex, ez, nx, nz, cx, cz, yaw: Math.atan2(-ez, ex),
        L: (a, b, y = 0) => [cx + ex * a + nx * b, y, cz + ez * a + nz * b],
        // to local
        loc: (x, z) => [(x - cx) * ex + (z - cz) * ez, (x - cx) * nx + (z - cz) * nz],
        // a wall face from local (a0,b0) to (a1,b1); outward = away from local point (ia, ib)
        face(a0, b0, a1, b1, ia = 0, ib = 0) {
          const A = F.L(a0, b0), B = F.L(a1, b1);
          return K.faceW(A[0], A[2], B[0], B[2], F.L(ia, ib));
        },
        box(a, b, yb, yt, ha, hb, col, mat = 0) { const p = F.L(a, b); S.box(p[0], p[2], yb, yt, ha, hb, F.yaw, col, mat); },
        cyl(a, b, yb, yt, r0, r1, n, col, mat = 0, cap = true, rot = 0) { const p = F.L(a, b); S.cyl(p[0], p[2], yb, yt, r0, r1, n, col, mat, cap, rot - F.yaw); },
        ring(pts) { const r = new Float32Array(pts.length * 2); pts.forEach(([a, b], k) => { const p = F.L(a, b); r[k * 2] = p[0]; r[k * 2 + 1] = p[2]; }); return r; },
        // brick (or plain) walls round a local polygon
        walls(pts, yb, yt, col, win = { style: 1, floors: 0 }, closed = true) {
          for (let k = 0; k < pts.length - (closed ? 0 : 1); k++) {
            const A = F.L(...pts[k]), B = F.L(...pts[(k + 1) % pts.length]);
            ctx.wall(A[0], A[2], B[0], B[2], yb, yt, col, win);
          }
        },
      };
      return F;
    },
    // face in world coords; I is a point on the inside
    faceW(ax, az, bx, bz, I) {
      const len = Math.hypot(bx - ax, bz - az) || 1, tx = (bx - ax) / len, tz = (bz - az) / len;
      let nx = tz, nz = -tx;
      if (I && ((ax + bx) / 2 - I[0]) * nx + ((az + bz) / 2 - I[2]) * nz < 0) { nx = -nx; nz = -nz; }
      return { ax, az, tx, tz, nx, nz, len, P: (s, y, off = 0) => [ax + tx * s + nx * off, y, az + tz * s + nz * off] };
    },
    // convex polygon of (s, y) points on a face, `off` metres proud of it; brick = shader brick texture
    poly(f, s, pts, off, col, mat = 0, brick = false) {
      const base = S.n;
      for (const [x, y] of pts) {
        const p = f.P(s + x, y, off);
        if (brick) S.v(p[0], p[1], p[2], col, M.WALL, s + x, y - g, BRICKWIN); else S.v(p[0], p[1], p[2], col, mat);
      }
      for (let k = 1; k + 1 < pts.length; k++) S.i3(base, base + k, base + k + 1);
    },
    rect(f, s0, s1, y0, y1, off, col, mat = 0) { K.poly(f, 0, [[s0, y0], [s1, y0], [s1, y1], [s0, y1]], off, col, mat); },
    // window outline: head 0 flat, 1 round, 2 pointed (equilateral)
    shape(w, y0, y1, head, seg = 6) {
      const h = w / 2, p = [[-h, y0], [h, y0], [h, y1]];
      if (head === 1) for (let k = 1; k < seg; k++) { const t = Math.PI * k / seg; p.push([h * Math.cos(t), y1 + h * Math.sin(t)]); }
      else if (head === 2) {
        for (let k = 1; k <= 3; k++) { const t = (Math.PI / 3) * k / 3; p.push([-h + w * Math.cos(t), y1 + w * Math.sin(t)]); }
        for (let k = 2; k >= 1; k--) { const t = (Math.PI / 3) * k / 3; p.push([h - w * Math.cos(t), y1 + w * Math.sin(t)]); }
      }
      p.push([-h, y1]);
      return p;
    },
    // a framed window centred at s: frame (fc) then glass (gc), optional mullions/transoms
    win(f, s, w, y0, y1, head, o = {}) {
      const fr = o.frame ?? 0.12, fc = o.fc ?? [226, 218, 204], gc = o.gc ?? [30, 35, 42];
      if (fr > 0) K.poly(f, s, K.shape(w + fr * 2, y0 - fr, y1, head), 0.03, fc);
      K.poly(f, s, K.shape(w, y0, y1, head), 0.05, gc, o.mat ?? 0);
      const mc = o.mc ?? fc, mw = o.mw ?? 0.06;
      if (o.mull) for (let k = 1; k < o.mull; k++) { const x = s - w / 2 + w * k / o.mull; K.rect(f, x - mw, x + mw, y0, y1 + (head ? w * 0.3 : 0), 0.07, mc); }
      if (o.tran) for (const yy of o.tran) K.rect(f, s - w / 2, s + w / 2, yy - mw, yy + mw, 0.07, mc);
    },
    // a group of n windows of width w with piers p between, centred at s
    group(f, s, n, w, p, y0, y1, head, o) {
      const W = n * w + (n - 1) * p;
      for (let k = 0; k < n; k++) K.win(f, s - W / 2 + w / 2 + k * (w + p), w, y0, y1, head, o);
    },
    // a planar roof face A,B (eave) → D,C (top, D above A), split into coloured horizontal bands
    slope(A, B, C, D, col, bands = null) {
      if (!bands) { S.quad(A, B, C, D, col, M.ROOF); return; }
      let t0 = 0;
      for (const [t1, c] of bands) {
        const t = Math.min(1, t1);
        if (t > t0) S.quad(lerp(A, D, t0), lerp(B, C, t0), lerp(B, C, t), lerp(A, D, t), c, M.ROOF);
        t0 = t; if (t0 >= 1) break;
      }
      if (t0 < 1) S.quad(lerp(A, D, t0), lerp(B, C, t0), C, D, col, M.ROOF);
    },
    // brick gable triangle on a face (base s0..s1 at y0, apex at y1)
    gableWall(f, s0, s1, y0, y1, col) { K.poly(f, 0, [[s0, y0], [s1, y0], [(s0 + s1) / 2, y1]], 0, col, 0, true); },
    // a round (or polygonal) disc on a face
    disc(f, s, y, r, off, col, n = 16, mat = 0) {
      const p = []; for (let k = 0; k < n; k++) { const t = (k / n) * Math.PI * 2; p.push([Math.cos(t) * r, y + Math.sin(t) * r]); }
      K.poly(f, s, p, off, col, mat);
    },
  };
  return K;
}

// orient a frame's axis along the footprint's longest edge, pointing toward +x (east-ish) or a given direction
function longestEdgeDir(r, px = 1, pz = 0) {
  let best = 0, ex = 1, ez = 0; const n = r.length / 2;
  for (let k = 0; k < n; k++) {
    const dx = r[((k + 1) % n) * 2] - r[k * 2], dz = r[((k + 1) % n) * 2 + 1] - r[k * 2 + 1], L = Math.hypot(dx, dz);
    if (L > best) { best = L; ex = dx / L; ez = dz / L; }
  }
  if (ex * px + ez * pz < 0) { ex = -ex; ez = -ez; }
  return [ex, ez];
}
function extents(F, r) {
  let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
  for (let k = 0; k < r.length; k += 2) { const [a, b] = F.loc(r[k], r[k + 1]); a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
  return { a0, a1, b0, b1 };
}
function fallback(ctx) {
  try {
    const top = ctx.g + (ctx.eave ?? 10);
    for (const r of ctx.rings) ctx.walls(r, ctx.y0, top, ctx.wc, { style: ctx.style, fh: ctx.fh });
    ctx.roofOver(ctx.rings, ctx.shape, ctx.rise, top, ctx.rc);
  } catch (e) { /* nothing more to do */ }
}

// ---------------------------------------------------------------- Memorial Hall
// High Victorian Gothic: polychrome brick with buff and black stone bands, slate roofs striped red / buff / green.
const MH = {
  brick: [158, 76, 56], brick2: [146, 68, 50], buff: [214, 192, 150], black: [52, 46, 44],
  slate: [72, 76, 84], red: [140, 72, 58], yellow: [168, 156, 100], green: [100, 116, 98], iron: [48, 52, 50],
  glass: [34, 38, 48], gold: [212, 166, 64],
};
const MH_BANDS = [[0.14, MH.slate], [0.22, MH.red], [0.32, MH.slate], [0.44, MH.yellow], [0.52, MH.slate], [0.6, MH.red], [0.72, MH.green], [0.8, MH.slate], [0.86, MH.yellow]];

// the hall's local frame: a east along the nave, b north, origin = centre of the crossing (the tower)
function hallFrame(K, ring) {
  const [ex, ez] = longestEdgeDir(ring, 1, 0);
  const F0 = K.frame(0, 0, ex, ez), e = extents(F0, ring);
  // the measured outline runs a = -61.3 … 33.5, b = -18.9 … 38.3 around the crossing
  const o = F0.L(e.a0 + 61.3, e.b0 + 18.9);
  return K.frame(o[0], o[2], ex, ez);
}

function memorialHall(ctx) {
  const K = kit(ctx), { S } = K, g = ctx.g;
  const F = hallFrame(K, ctx.rings[0]);
  const y0 = ctx.y0;
  // heights above ground: measured ridge (eave + rise) 28.1 m for the transept / Sanders, the nave's 25.4 m
  const ridge = g + Math.min(30, (ctx.eave || 6) + ctx.rise);   // ≈ 28.1
  const nEave = g + 10, nRidge = g + 25.4;
  const tEave = g + 15, tTurret = g + 20, tTurTop = g + 33;
  const sEave = g + 13, sTop = ridge - 0.6;
  const kEave = g + Math.max(4.5, Math.min(8, ctx.eave || 6));
  const glassO = { fc: MH.buff, gc: MH.glass, frame: 0.16 };

  // ---- Annenberg Hall (the nave): a = -61.3 … -6.5, b = -10.8 … 9.2
  const NA0 = -61.3, NA1 = -6.5, NB0 = -10.8, NB1 = 9.2, nb = (NB0 + NB1) / 2;
  F.walls([[NA0, NB0], [-12.5, NB0], [-12.5, NB1], [NA0, NB1]], y0, nEave, MH.brick);
  const bays = 8, bay = (-12.5 - NA0) / bays;
  for (const side of [-1, 1]) {
    const bw = side < 0 ? NB0 : NB1, f = F.face(NA0, bw, -12.5, bw, NA0 + 5, nb);
    for (let k = 0; k < bays; k++) {
      const s = (k + 0.5) * bay;
      if (side < 0) K.group(f, s, 2, 0.75, 0.5, g + 1.2, g + 3.0, 1, { fc: MH.buff, gc: MH.glass, frame: 0.1 });
      K.group(f, s, 2, 1.15, 0.45, g + 4.4, g + 8.0, 2, { ...glassO, mull: 2 });
      // buttress between bays, stepped, with buff weatherings
      const bs = k * bay, p = f.P(bs, 0, 0.55);
      S.box(p[0], p[2], y0, g + 6.5, 0.45, 0.6, F.yaw, MH.brick2);
      const p2 = f.P(bs, 0, 0.35);
      S.box(p2[0], p2[2], g + 6.5, nEave + 0.6, 0.4, 0.4, F.yaw, MH.brick2);
      S.box(p2[0], p2[2], nEave + 0.6, nEave + 1.4, 0.18, 0.18, F.yaw, MH.buff);
    }
  }
  // stone bands round the nave
  const navRing = [F.ring([[NA0, NB0], [-12.5, NB0], [-12.5, NB1], [NA0, NB1]])];
  ctx.band(navRing, y0, g + 0.9, 0.12, MH.buff);
  ctx.band(navRing, g + 3.9, g + 4.15, 0.06, MH.black);
  ctx.band(navRing, nEave - 0.6, nEave, 0.3, MH.buff, true, true);
  // the nave roof, banded, ridge along a; the west end is a gable with a great window
  {
    const A = F.L(NA0, NB0 - 0.4, nEave), B = F.L(NA1, NB0 - 0.4, nEave), C = F.L(NA1, nb, nRidge), D = F.L(NA0, nb, nRidge);
    K.slope(A, B, C, D, MH.slate, MH_BANDS);
    const A2 = F.L(NA1, NB1 + 0.4, nEave), B2 = F.L(NA0, NB1 + 0.4, nEave);
    K.slope(A2, B2, D, C, MH.slate, MH_BANDS);
    const fw = F.face(NA0, NB0, NA0, NB1, 0, nb);
    K.gableWall(fw, 0, NB1 - NB0, nEave, nRidge, MH.brick);
    K.win(fw, (NB1 - NB0) / 2, 4.2, g + 5, g + 13.5, 2, { ...glassO, mull: 4, tran: [g + 9] });
    K.disc(fw, (NB1 - NB0) / 2, g + 18.6, 1.2, 0.04, MH.buff, 12);
    K.disc(fw, (NB1 - NB0) / 2, g + 18.6, 0.9, 0.06, MH.glass, 12, K.M.GLASS);
    // coping and a cross on the west gable
    const ap = fw.P((NB1 - NB0) / 2, nRidge, 0);
    S.box(ap[0], ap[2], nRidge, nRidge + 1.6, 0.12, 0.12, F.yaw, MH.buff);
    S.box(ap[0], ap[2], nRidge + 0.9, nRidge + 1.1, 0.12, 0.55, F.yaw, MH.buff);
    // iron cresting on the nave ridge
    for (let k = 0; k <= 12; k++) { const p = F.L(NA0 + (NA1 - NA0) * k / 12, nb); S.box(p[0], p[2], nRidge, nRidge + 0.8, 0.04, 0.04, F.yaw, MH.iron); }
    const r0 = F.L((NA0 + NA1) / 2, nb); S.box(r0[0], r0[2], nRidge + 0.6, nRidge + 0.68, (NA1 - NA0) / 2, 0.04, F.yaw, MH.iron);
  }
  // south-west stair block and the low north range (lean-to)
  F.walls([[NA0, -15.2], [-54.8, -15.2], [-54.8, NB0], [NA0, NB0]], y0, g + 9, MH.brick, { style: 6, fh: 4.2, floors: 2 });
  { const c = F.L(-58.05, -13.0); S.box(c[0], c[2], g + 9, g + 9.4, 3.4, 2.4, F.yaw, MH.buff);
    S.cyl(c[0], c[2], g + 9.4, g + 15, 3.2, 0, 4, MH.slate, K.M.ROOF, false, Math.PI / 4 - F.yaw); }
  const NR = [[NA0, NB1], [-12.4, NB1], [-12.4, 16.7], [-16.0, 16.7], [-16.0, 19.2], [-50.7, 19.2], [-50.7, 14.3], [NA0, 14.3]];
  F.walls(NR.slice(1).concat([NR[0]]), y0, g + 5.2, MH.brick, { style: 6, fh: 4.4, floors: 1 }, false);
  {
    const A = F.L(-50.7, 19.4, g + 5.2), B = F.L(-12.4, 19.4, g + 5.2), C = F.L(-12.4, NB1, g + 8.4), D = F.L(-50.7, NB1, g + 8.4);
    K.slope(A, B, C, D, MH.slate);
    const A1 = F.L(NA0, 14.5, g + 5.2), B1 = F.L(-50.7, 14.5, g + 5.2), C1 = F.L(-50.7, NB1, g + 7.0), D1 = F.L(NA0, NB1, g + 7.0);
    K.slope(A1, B1, C1, D1, MH.slate);
    ctx.band([F.ring(NR)], g + 4.8, g + 5.2, 0.18, MH.buff, true, true);
  }

  // ---- kitchen wing to the north-west (low, flat-roofed), on the measured outline
  const KW = [[-50.7, 19.2], [-51.7, 26.2], [-49.8, 26.5], [-46.3, 30.1], [-43.9, 31.9], [-41.3, 33.3], [-38.4, 34.7], [-38.0, 35.4], [-31.9, 38.3], [-31.0, 37.6], [-27.0, 27.7], [-30.2, 27.8], [-30.3, 19.2]];
  F.walls(KW, y0, kEave, MH.brick, { style: 6, fh: 3.6, floors: 1 });
  ctx.flat([F.ring(KW)], kEave, [120, 116, 108]);
  ctx.band([F.ring(KW)], kEave - 0.5, kEave + 0.3, 0.15, MH.buff, true);
  ctx.band([F.ring(KW)], y0, g + 0.7, 0.08, MH.buff, true);

  // ---- Memorial Transept: a = -6.5 … 6.5 (the crossing) with corner turrets, gable ends north and south
  const TA = 6.5, TB0 = -18.8, TB1 = 16.5;
  F.walls([[-TA, TB0], [TA, TB0], [TA, TB1], [-TA, TB1]], y0, tEave, MH.brick);
  for (const [bEnd, sg] of [[TB0, -1], [TB1, 1]]) {
    const f = sg < 0 ? F.face(-TA, bEnd, TA, bEnd, 0, 0) : F.face(TA, bEnd, -TA, bEnd, 0, 0);
    const mid = TA;
    // gable from the cornice to the ridge, with the rose window inside a great pointed arch
    K.gableWall(f, -0.3, 2 * TA + 0.3, tEave, ridge, MH.brick);
    K.poly(f, mid, K.shape(10.4, g + 4.6, g + 12.6, 2), 0.02, MH.buff);
    K.poly(f, mid, K.shape(9.6, g + 4.8, g + 12.6, 2), 0.035, MH.brick2);
    K.group(f, mid, 5, 1.35, 0.32, g + 5.0, g + 10.6, 2, { ...glassO, frame: 0.1, mull: 0 });
    K.disc(f, mid, g + 16.0, 3.55, 0.05, MH.buff, 20);
    K.disc(f, mid, g + 16.0, 3.15, 0.07, [60, 72, 96], 20, K.M.GLASS);
    for (let k = 0; k < 8; k++) {   // tracery: spokes and a centre boss
      const t = k * Math.PI / 8, c = Math.cos(t), s2 = Math.sin(t), w = 0.09;
      K.poly(f, mid, [[-c * 3.1 - s2 * w, g + 16 - s2 * 3.1 + c * w], [-c * 3.1 + s2 * w, g + 16 - s2 * 3.1 - c * w], [c * 3.1 + s2 * w, g + 16 + s2 * 3.1 - c * w], [c * 3.1 - s2 * w, g + 16 + s2 * 3.1 + c * w]], 0.09, MH.buff);
    }
    K.disc(f, mid, g + 16.0, 0.8, 0.11, MH.buff, 10);
    K.disc(f, mid, g + 16.0, 1.9, 0.085, [96, 70, 60], 12);
    K.disc(f, mid, g + 16.0, 1.75, 0.095, [60, 72, 96], 12, K.M.GLASS);
    // inscription band and a small oculus high in the gable
    K.rect(f, mid - 4.6, mid + 4.6, g + 20.3, g + 21.3, 0.04, MH.buff);
    K.disc(f, mid, g + 23.4, 0.75, 0.04, MH.buff, 10);
    K.disc(f, mid, g + 23.4, 0.5, 0.06, MH.glass, 10);
    // triple portal in buff stone with pointed arches and gablets
    for (const ds of [-3.3, 0, 3.3]) {
      const w = ds ? 1.8 : 2.4;
      K.poly(f, mid + ds, K.shape(w + 0.7, y0, g + 3.2, 2), 0.25, MH.buff);
      K.poly(f, mid + ds, K.shape(w, g, g + 3.0, 2), 0.3, ds ? [70, 52, 40] : [92, 60, 38]);
      K.poly(f, mid + ds, [[-(w + 0.9) / 2, g + 3.2], [(w + 0.9) / 2, g + 3.2], [0, g + 6.2]], 0.26, MH.buff);
    }
    // the coping and a finial on the gable
    const ap = f.P(mid, ridge, 0); S.box(ap[0], ap[2], ridge - 0.2, ridge + 1.8, 0.18, 0.18, F.yaw, MH.buff);
  }
  const trRing = [F.ring([[-TA, TB0], [TA, TB0], [TA, TB1], [-TA, TB1]])];
  ctx.band(trRing, y0, g + 0.9, 0.12, MH.buff);
  ctx.band(trRing, g + 3.4, g + 3.6, 0.05, MH.black);
  ctx.band(trRing, tEave - 0.7, tEave, 0.3, MH.buff, true, true);
  // the transept roof, ridge north–south, into the tower
  {
    const A = F.L(TA + 0.4, TB0, tEave), B = F.L(TA + 0.4, TB1, tEave), C = F.L(0, TB1, ridge), D = F.L(0, TB0, ridge);
    K.slope(A, B, C, D, MH.slate, MH_BANDS);
    const A2 = F.L(-TA - 0.4, TB1, tEave), B2 = F.L(-TA - 0.4, TB0, tEave);
    K.slope(A2, B2, D, C, MH.slate, MH_BANDS);
  }
  // four corner turrets with steep striped pyramids and lucarnes
  for (const [a0, a1, b0, b1] of [[-12.5, -TA, TB0, TB0 + 6.2], [TA, 12.0, TB0, TB0 + 6.2], [-12.4, -TA, TB1 - 6.0, TB1], [TA, 11.9, TB1 - 6.0, TB1]]) {
    const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2, ha = (a1 - a0) / 2, hb = (b1 - b0) / 2;
    const pts = [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];
    F.walls(pts, y0, tTurret, MH.brick);
    const rg = [F.ring(pts)];
    ctx.band(rg, y0, g + 0.9, 0.12, MH.buff);
    ctx.band(rg, g + 3.4, g + 3.6, 0.05, MH.black);
    ctx.band(rg, tEave - 0.7, tEave - 0.2, 0.06, MH.buff);
    ctx.band(rg, tTurret - 1.4, tTurret, 0.35, MH.buff, true, true);
    // windows on the outer faces: pointed pairs, an arcade of small lights under the cornice
    const outA = ca < 0 ? a0 : a1, outB = cb < 0 ? b0 : b1;
    const fA = F.face(outA, b0, outA, b1, ca, cb), fB = F.face(a0, outB, a1, outB, ca, cb);
    for (const [f, L] of [[fA, 2 * hb], [fB, 2 * ha]]) {
      K.group(f, L / 2, 2, 0.9, 0.35, g + 5.2, g + 8.8, 2, glassO);
      K.group(f, L / 2, 2, 0.9, 0.35, g + 10.2, g + 13.4, 2, glassO);
      K.group(f, L / 2, 5, 0.45, 0.28, g + 16.2, g + 17.6, 1, { fc: MH.buff, gc: MH.glass, frame: 0.08 });
    }
    // pyramid roof (striped), on a corbelled cornice
    const c = [F.L(a0 - 0.35, b0 - 0.35, tTurret), F.L(a1 + 0.35, b0 - 0.35, tTurret), F.L(a1 + 0.35, b1 + 0.35, tTurret), F.L(a0 - 0.35, b1 + 0.35, tTurret)], top = F.L(ca, cb, tTurTop);
    for (let k = 0; k < 4; k++) K.slope(c[k], c[(k + 1) % 4], top, top, MH.slate, MH_BANDS);
    // lucarne (gabled dormer) on each pyramid face
    for (const [da, db] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      const fa = ca + da * (ha + 0.2), fb = cb + db * (hb + 0.2), pa = F.L(fa - Math.abs(db) * 0.75 * 1 + 0, fb - Math.abs(da) * 0.75), pb = F.L(fa + Math.abs(db) * 0.75, fb + Math.abs(da) * 0.75);
      const f = K.faceW(pa[0], pa[2], pb[0], pb[2], F.L(ca, cb));
      const yb = tTurret + 0.4, yt = tTurret + 2.6;
      K.poly(f, 0, [[0, yb], [1.5, yb], [1.5, yt], [0.75, yt + 1.3], [0, yt]], 0.02, MH.brick, 0, true);
      K.win(f, 0.75, 0.6, yb + 0.4, yt - 0.2, 1, { fc: MH.buff, gc: MH.glass, frame: 0.08 });
      const ap = f.P(0.75, yt + 1.3, 0); S.box(ap[0], ap[2], yt + 1.1, yt + 1.9, 0.07, 0.07, F.yaw, MH.buff);
    }
    // iron finial
    S.cyl(top[0], top[2], tTurTop - 0.3, tTurTop + 2.2, 0.12, 0.02, 4, MH.iron);
    S.box(top[0], top[2], tTurTop + 1.2, tTurTop + 1.3, 0.5, 0.04, F.yaw, MH.iron);
  }
  // fill between the turrets and Sanders / the nave (east and west aisles of the transept)
  F.walls([[TA, TB0 + 6.2], [12.0, TB0 + 6.2], [12.0, TB1 - 6.0], [TA, TB1 - 6.0]], y0, sEave, MH.brick, { style: 6, fh: 4.4, floors: 1 });
  F.walls([[-12.5, TB0 + 6.2], [-TA, TB0 + 6.2], [-TA, NB0], [-12.5, NB0]], y0, tEave, MH.brick);
  ctx.flat([F.ring([[TA, TB0 + 6.2], [12.0, TB0 + 6.2], [12.0, TB1 - 6.0], [TA, TB1 - 6.0]])], sEave, MH.slate);
  ctx.flat([F.ring([[-12.5, TB0 + 6.2], [-TA, TB0 + 6.2], [-TA, NB0], [-12.5, NB0]])], tEave, MH.slate);

  // ---- Sanders Theatre: the polygonal apse on the measured outline
  const SP = [[11.9, 16.5], [16.2, 15.0], [27.6, 11.6], [33.3, 3.7], [33.5, -1.2], [33.2, -6.9], [31.3, -9.5], [27.1, -14.7], [18.1, -17.6], [12.0, -18.1]];
  const SC = [13.5, -0.8];
  for (let k = 0; k + 1 < SP.length; k++) {
    const [a0, b0] = SP[k], [a1, b1] = SP[k + 1];
    const f = F.face(a0, b0, a1, b1, SC[0], SC[1]), L = f.len;
    const A = F.L(a0, b0), B = F.L(a1, b1);
    ctx.wall(A[0], A[2], B[0], B[2], y0, sEave, MH.brick, { style: 1, floors: 0 });
    if (L > 4.5) {
      // mostly blind walls: sunk brick panels, one stone-framed window per level, a diaper band under the eave
      const pw2 = Math.min(3.2, L * 0.3);
      for (const ds of L > 9 ? [-L * 0.3, L * 0.3] : []) K.rect(f, L / 2 + ds - pw2 / 2, L / 2 + ds + pw2 / 2, g + 1.4, g + 4.9, 0.02, MH.brick2);
      K.win(f, L / 2, 1.3, g + 2.0, g + 4.4, 0, { fc: MH.buff, gc: MH.glass, frame: 0.18, mull: 2, mc: MH.buff, tran: [g + 3.4] });
      K.rect(f, L / 2 - 1.1, L / 2 + 1.1, g + 1.5, g + 1.85, 0.05, MH.buff);
      for (const ds of L > 9 ? [-L * 0.3, L * 0.3] : []) K.rect(f, L / 2 + ds - pw2 / 2, L / 2 + ds + pw2 / 2, g + 6.6, g + 10.6, 0.02, MH.brick2);
      K.win(f, L / 2, 1.4, g + 6.8, g + 9.8, 0, { fc: MH.buff, gc: MH.glass, frame: 0.2, mull: 2, mc: MH.buff, tran: [g + 8.6] });
      const nd = Math.max(2, Math.floor(L / 1.1));
      for (let q = 0; q < nd; q++) { const x = (q + 0.5) * L / nd, y = g + 11.6;
        K.poly(f, x, [[0, y - 0.45], [0.42, y], [0, y + 0.45], [-0.42, y]], 0.02, [92, 46, 40]); }
      // gablet rising above the eave
      const gw = Math.min(7.5, L * 0.66), gs = L / 2;
      K.gableWall(f, gs - gw / 2, gs + gw / 2, sEave - 0.6, sEave + gw * 0.8, MH.brick);
      K.poly(f, gs, [[-gw / 2 - 0.2, sEave - 0.75], [gw / 2 + 0.2, sEave - 0.75], [0, sEave + gw * 0.8 + 0.25]], -0.02, MH.buff);
      K.win(f, gs, 1.2, sEave + 0.2, sEave + 1.9, 0, { fc: MH.buff, gc: MH.glass, frame: 0.16 });
      K.disc(f, gs, sEave + gw * 0.8 - 2.0, 0.95, 0.03, MH.buff, 12);
      K.disc(f, gs, sEave + gw * 0.8 - 2.0, 0.6, 0.05, [196, 176, 138], 10);
      // its little roof, running back into the main roof
      const back = 3.2, inx = -f.nx * back, inz = -f.nz * back;
      const l = f.P(gs - gw / 2 - 0.2, sEave - 0.6, 0.15), r = f.P(gs + gw / 2 + 0.2, sEave - 0.6, 0.15), ap = f.P(gs, sEave + gw * 0.8 + 0.25, 0.15);
      const lb = [l[0] + inx, l[1], l[2] + inz], rb = [r[0] + inx, r[1], r[2] + inz], apb = [ap[0] + inx, ap[1], ap[2] + inz];
      S.quad(l, ap, apb, lb, MH.red, K.M.ROOF); S.quad(r, ap, apb, rb, MH.red, K.M.ROOF);
      S.box(ap[0], ap[2], ap[1] - 0.2, ap[1] + 1.0, 0.1, 0.1, F.yaw, MH.buff);
    }
    // buttress at each corner of the polygon
    if (k > 0) { const p = F.L(a0 + (a0 - SC[0]) * 0.015, b0 + (b0 - SC[1]) * 0.015), yw = Math.atan2(p[0] - F.L(...SC)[0], p[2] - F.L(...SC)[2]);
      S.box(p[0], p[2], y0, g + 5.4, 0.42, 0.42, yw, MH.brick);
      S.box(p[0], p[2], g + 5.4, g + 5.8, 0.48, 0.48, yw, MH.buff);
      S.box(p[0], p[2], g + 5.8, sEave - 1.2, 0.3, 0.3, yw, MH.brick); }
  }
  const sOut = F.ring([...SP, [12.0, -12.6], [12.0, 10.5]]);
  ctx.band([sOut], y0, g + 0.9, 0.12, MH.buff);
  ctx.band([sOut], g + 5.4, g + 5.7, 0.06, MH.buff);
  ctx.band([sOut], g + 5.7, g + 5.95, 0.06, MH.black);
  ctx.band([sOut], sEave - 0.6, sEave, 0.3, MH.buff, true, true);
  // the great polygonal roof: from the eave polygon up to a flat crown with iron cresting
  {
    const k = 0.3, up = SP.map(([a, b]) => [SC[0] + (a - SC[0]) * k, SC[1] + (b - SC[1]) * k]);
    const out = SP.map(([a, b]) => { const d = Math.hypot(a - SC[0], b - SC[1]) || 1; return [a + (a - SC[0]) / d * 0.5, b + (b - SC[1]) / d * 0.5]; });
    const bandsS = [[0.12, MH.slate], [0.2, MH.red], [0.28, MH.slate], [0.46, MH.yellow], [0.52, MH.red], [0.6, MH.slate], [0.74, MH.green], [0.82, MH.red]];
    for (let j = 0; j + 1 < SP.length; j++)
      K.slope(F.L(...out[j], sEave), F.L(...out[j + 1], sEave), F.L(...up[j + 1], sTop), F.L(...up[j], sTop), MH.slate, bandsS);
    // west face of the roof, sloping down toward the transept
    K.slope(F.L(...out[SP.length - 1], sEave), F.L(...out[0], sEave), F.L(...up[0], sTop), F.L(...up[SP.length - 1], sTop), MH.slate, bandsS);
    ctx.flat([F.ring(up)], sTop, [96, 110, 100]);
    // cresting: posts and a rail round the crown
    for (let j = 0; j < up.length; j++) {
      const a = F.L(...up[j]), b = F.L(...up[(j + 1) % up.length]), L = Math.hypot(b[0] - a[0], b[2] - a[2]);
      const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]) - Math.PI / 2;
      S.box((a[0] + b[0]) / 2, (a[2] + b[2]) / 2, sTop + 0.75, sTop + 0.85, L / 2, 0.04, yaw, MH.iron);
      for (let q = 0; q < Math.max(1, Math.round(L / 1.2)); q++) { const t = q / Math.max(1, Math.round(L / 1.2)); S.box(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t, sTop, sTop + 1.1, 0.04, 0.04, yaw, MH.iron); }
    }
  }
  ctx.collisionTop = sEave;
}

// the tower over the crossing (OSM part 'Memorial Hall Tower', measured 40 m to the eave, 59.4 m at the top)
function memorialTower(ctx) {
  const K = kit(ctx), { S } = K, g = ctx.g;
  const ring = ctx.rings[0];
  // the tower is square to the hall: take the axis of its east–west edge
  let ex = 1, ez = 0, bestL = 0;
  for (let k = 0, n = ring.length / 2; k < n; k++) {
    const dx = ring[((k + 1) % n) * 2] - ring[k * 2], dz = ring[((k + 1) % n) * 2 + 1] - ring[k * 2 + 1], L = Math.hypot(dx, dz);
    if (L > 0.5 && Math.abs(dx) > Math.abs(dz) && L > bestL) { bestL = L; ex = Math.sign(dx) * dx / L; ez = Math.sign(dx) * dz / L; }
  }
  const F0 = K.frame(0, 0, ex, ez), e = extents(F0, ring), c = F0.L((e.a0 + e.a1) / 2, (e.b0 + e.b1) / 2);
  const F = K.frame(c[0], c[2], ex, ez), ha = (e.a1 - e.a0) / 2, hb = (e.b1 - e.b0) / 2;
  const eave = g + (ctx.eave || 40), top = g + Math.max(ctx.top || 59.4, (ctx.eave || 40) + 8);
  const y0 = ctx.y0;
  const corb = eave - 2.4, arc0 = eave - 6.6, arc1 = eave - 3.0;
  // shaft
  F.walls([[-ha, -hb], [ha, -hb], [ha, hb], [-ha, hb]], y0, eave, MH.brick);
  const rg = [F.ring([[-ha, -hb], [ha, -hb], [ha, hb], [-ha, hb]])];
  for (const y of [g + 18, g + 22.5]) ctx.band(rg, y, y + 0.3, 0.06, MH.black);
  ctx.band(rg, arc0 - 0.9, arc0 - 0.3, 0.12, MH.buff, true);
  ctx.band(rg, arc0 - 0.3, arc0 - 0.05, 0.08, MH.black);
  ctx.band(rg, corb, corb + 0.5, 0.15, MH.buff, true, true);
  ctx.band(rg, corb + 0.5, eave - 0.6, 0.3, MH.brick2, true, true);
  ctx.band(rg, eave - 0.6, eave, 0.5, MH.buff, true, true);
  // corner buttresses rising into octagonal pinnacles with banded caps
  for (const [sa, sb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    F.box(sa * (ha - 0.15), sb * (hb - 0.15), y0, eave - 1.2, 0.75, 0.75, MH.brick2);
    F.box(sa * (ha - 0.15), sb * (hb - 0.15), arc0 - 0.9, arc0 - 0.3, 0.85, 0.85, MH.buff);
    F.cyl(sa * (ha - 0.15), sb * (hb - 0.15), eave - 1.2, eave + 3.2, 0.72, 0.72, 8, MH.brick, 0, true, Math.PI / 8);
    F.cyl(sa * (ha - 0.15), sb * (hb - 0.15), eave + 3.2, eave + 3.5, 0.85, 0.85, 8, MH.buff, 0, true, Math.PI / 8);
    F.cyl(sa * (ha - 0.15), sb * (hb - 0.15), eave + 3.5, eave + 6.6, 0.8, 0, 8, MH.buff, K.M.ROOF, false, Math.PI / 8);
    F.cyl(sa * (ha - 0.15), sb * (hb - 0.15), eave + 4.4, eave + 4.9, 0.6, 0.55, 8, MH.red, K.M.ROOF, false, Math.PI / 8);
  }
  // faces: a gable with the clock just above the roofs, then the belfry arcade of six lancets under gablets
  for (const [a0, b0, a1, b1] of [[-ha, -hb, ha, -hb], [ha, -hb, ha, hb], [ha, hb, -ha, hb], [-ha, hb, -ha, -hb]]) {
    const f = F.face(a0, b0, a1, b1, 0, 0), L = f.len, m = L / 2;
    // clock gable (proud of the shaft) — the transept roofs die into it
    const gy0 = g + 25.5, gy1 = g + 31.5;
    K.poly(f, m, [[-3.6, gy0 - 2], [3.6, gy0 - 2], [3.6, gy0], [0, gy1], [-3.6, gy0]], 0.25, MH.brick, 0, true);
    K.poly(f, m, [[-3.9, gy0 - 0.25], [3.9, gy0 - 0.25], [0, gy1 + 0.35], [0, gy1 + 0.35]], 0.22, MH.buff);
    K.disc(f, m, g + 27.4, 1.55, 0.3, MH.buff, 20);
    K.disc(f, m, g + 27.4, 1.3, 0.33, [236, 232, 220], 20);
    // hands at ten past ten, and hour marks
    K.poly(f, m, [[-0.06, g + 27.4], [0.06, g + 27.4], [-0.75 + 0.06, g + 27.4 + 0.45], [-0.75 - 0.06, g + 27.4 + 0.45]], 0.36, [30, 30, 32]);
    K.poly(f, m, [[-0.05, g + 27.4], [0.05, g + 27.4], [0.85 + 0.05, g + 27.4 + 0.65], [0.85 - 0.05, g + 27.4 + 0.65]], 0.36, [30, 30, 32]);
    for (let q = 0; q < 12; q++) { const t = q * Math.PI / 6; K.disc(f, m + Math.cos(t) * 1.1, g + 27.4 + Math.sin(t) * 1.1, 0.07, 0.35, [30, 30, 32], 4); }
    // round-arched window above the clock, and a cross
    K.win(f, m, 0.7, g + 29.2, g + 30.0, 1, { fc: MH.buff, gc: MH.glass, frame: 0.1 });
    // belfry: six lancets with buff colonnettes, gablets over each
    const n = 6, w = 0.75, p = (Math.min(L, 2 * hb) - 2.4 - n * w) / (n - 1);
    for (let k = 0; k < n; k++) {
      const s = m - (n * w + (n - 1) * p) / 2 + w / 2 + k * (w + p);
      K.poly(f, s, K.shape(w + 0.3, arc0, arc1, 1), 0.02, MH.buff);
      K.poly(f, s, K.shape(w, arc0 + 0.05, arc1, 1), 0.04, [26, 24, 26]);
      K.poly(f, s, [[-(w + p) / 2, arc1 + w * 0.45], [(w + p) / 2, arc1 + w * 0.45], [0, arc1 + w * 0.45 + 0.95]], 0.06, MH.buff);
      K.poly(f, s, [[-(w + p) / 2 + 0.2, arc1 + w * 0.45 + 0.08], [(w + p) / 2 - 0.2, arc1 + w * 0.45 + 0.08], [0, arc1 + w * 0.45 + 0.7]], 0.07, MH.black);
    }
    // two tall lancets lower down the shaft (lighting the stair), visible above the roofs
    K.group(f, m, 2, 0.6, 0.6, g + 20, g + 23.6, 2, { fc: MH.buff, gc: MH.glass, frame: 0.1 });
  }
  // the roof: a steep truncated pyramid in banded slate with zig-zag-ish red and pale courses, a lucarne per face
  const rb = eave + 0.4, rt = Math.min(top - 2.2, eave + 15.5), ka = ha + 0.1, kb = hb + 0.1, ta = ha * 0.52, tb = hb * 0.52;
  const base = [F.L(-ka, -kb, rb), F.L(ka, -kb, rb), F.L(ka, kb, rb), F.L(-ka, kb, rb)];
  const crown = [F.L(-ta, -tb, rt), F.L(ta, -tb, rt), F.L(ta, tb, rt), F.L(-ta, tb, rt)];
  const TB = [[0.24, [74, 78, 86]], [0.29, [196, 120, 104]], [0.34, [74, 78, 86]], [0.52, [168, 172, 176]], [0.56, [196, 120, 104]], [0.62, [168, 172, 176]], [0.7, [74, 78, 86]], [0.82, [196, 120, 104]], [0.86, [214, 206, 196]]];
  for (let k = 0; k < 4; k++) K.slope(base[k], base[(k + 1) % 4], crown[(k + 1) % 4], crown[k], [74, 78, 86], TB);
  S.quad(crown[0], crown[1], crown[2], crown[3], [70, 74, 80], K.M.ROOF);
  // iron cresting with corner spikes and a central gilt finial
  for (let k = 0; k < 4; k++) {
    const a = crown[k], b = crown[(k + 1) % 4], L = Math.hypot(b[0] - a[0], b[2] - a[2]), yaw = Math.atan2(b[0] - a[0], b[2] - a[2]) - Math.PI / 2;
    S.box((a[0] + b[0]) / 2, (a[2] + b[2]) / 2, rt + 1.0, rt + 1.15, L / 2, 0.05, yaw, MH.iron);
    for (let q = 0; q < 6; q++) { const t = q / 6; S.box(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t, rt, rt + 1.3, 0.05, 0.05, yaw, MH.iron); }
    S.cyl(a[0], a[2], rt, top - 0.4, 0.14, 0.03, 4, MH.iron);
  }
  const cc = F.L(0, 0); S.cyl(cc[0], cc[2], rt, top + 1.5, 0.12, 0.03, 4, MH.iron);
  S.blob(cc[0], rt + 2.0, cc[2], 0.22, 0.22, 0.22, MH.gold, 0, 6, 4);
  // lucarnes: a tall gabled dormer in the middle of each roof face
  for (const [da, db] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
    const t = 0.38, fa = da * (ka + (ta - ka) * t), fb = db * (kb + (tb - kb) * t);
    const w = 0.7, pa = F.L(fa - Math.abs(db) * w, fb - Math.abs(da) * w), pb = F.L(fa + Math.abs(db) * w, fb + Math.abs(da) * w);
    const f = K.faceW(pa[0], pa[2], pb[0], pb[2], F.L(0, 0));
    const yb = rb + (rt - rb) * t - 0.3, yt = yb + 2.6;
    K.poly(f, 0, [[0, yb], [2 * w, yb], [2 * w, yt], [w, yt + 1.2], [0, yt]], 0.3, [92, 70, 54]);
    K.win(f, w, 0.55, yb + 0.4, yt - 0.3, 1, { fc: MH.buff, gc: MH.glass, frame: 0.08 });
    const ap = f.P(w, yt + 1.2, 0.3); S.cyl(ap[0], ap[2], yt + 0.8, yt + 2.4, 0.08, 0.02, 4, MH.iron);
  }
  // gargoyles at the corbel corners
  for (const [sa, sb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) F.box(sa * (ha + 0.9), sb * (hb + 0.9), corb - 0.2, corb + 0.3, 0.5, 0.25, [96, 122, 110]);
  ctx.collisionTop = eave;
}

// ---------------------------------------------------------------- Memorial Church
// Georgian Revival: red brick in Flemish bond, white wood trim, tall round-headed windows with small panes,
// a Doric portico toward Tercentenary Theatre and a white steeple on a brick tower.
const MC = { brick: [150, 70, 50], white: [238, 235, 226], slate: [88, 92, 100], stone: [204, 198, 186], gold: [214, 168, 66], door: [44, 70, 86] };

function memorialChurch(ctx) {
  const K = kit(ctx), { S } = K, g = ctx.g, o = ctx.obb;
  const F = K.frame(o.cx, o.cz, o.ux, o.uz);   // a along the nave (east), b north
  // keep b pointing north (−z): the portico must come out on the south side
  const Fn = F.nz > 0 ? K.frame(o.cx, o.cz, -o.ux, -o.uz) : F;
  const ring = ctx.rings[0], e = extents(Fn, ring);
  const y0 = ctx.y0, eave = g + (ctx.eave || 13.8), ridge = eave + Math.max(3, Math.min(ctx.rise || 4.7, 6));
  // measured steeple / portico (W.lm) — fall back to the middle of the south wall
  const lm = (ctx.W && ctx.W.lm) || [];
  const near = (k) => lm.filter(l => l[0] === k && Math.hypot(l[1] - o.cx, l[2] - o.cz) < Math.max(o.hl, o.hw) + 10)[0];
  const st = near('tower'), po = near('portico');
  const sl = st ? Fn.loc(st[1], st[2]) : [0, e.b0];
  const spireTop = g + (st ? st[4] : 69.8), half = st ? Math.max(2.8, Math.min(st[6], 4.5)) : 3.7;
  const pl = po ? Fn.loc(po[1], po[2]) : [sl[0], e.b0 - 2.3];
  // main body (between the end blocks) from the outline
  const A0 = e.a0 + 7.1, A1 = e.a1 - 10.7, B0 = e.b0, B1 = e.b1;
  const bm = (B0 + B1) / 2;
  const body = [[A0, B0], [A1, B0], [A1, B1], [A0, B1]];
  Fn.walls(body, y0, eave, MC.brick);
  // the ends: a lower west narthex and the east chapel (Appleton Chapel)
  const west = [[e.a0, bm - 8.2], [A0, bm - 8.2], [A0, bm + 8.2], [e.a0, bm + 8.2]];
  const east = [[A1, bm - 10], [e.a1, bm - 10], [e.a1, bm + 9.8], [A1, bm + 9.8]];
  const lowE = eave - 3.4;
  Fn.walls(west, y0, lowE, MC.brick);
  Fn.walls(east, y0, lowE, MC.brick);
  for (const pts of [body, west, east]) {
    const r = [Fn.ring(pts)];
    ctx.band(r, y0, g + 0.9, 0.1, MC.stone);
    const top = pts === body ? eave : lowE;
    ctx.band(r, top - 1.3, top - 0.55, 0.08, MC.white);
    ctx.band(r, top - 0.55, top, 0.4, MC.white, true, true);
  }
  // roofs: the nave a gable along a with white pediments at both ends; hipped ends
  {
    const ov = 0.5;
    const A = Fn.L(A0 - ov, B0 - ov, eave), B = Fn.L(A1 + ov, B0 - ov, eave), C = Fn.L(A1 + ov, bm, ridge), D = Fn.L(A0 - ov, bm, ridge);
    K.slope(A, B, C, D, MC.slate);
    K.slope(Fn.L(A1 + ov, B1 + ov, eave), Fn.L(A0 - ov, B1 + ov, eave), D, C, MC.slate);
    for (const [aE, s] of [[A0, -1], [A1, 1]]) {
      const f = Fn.face(aE, B0, aE, B1, 0, bm);
      K.poly(f, 0, [[-ov, eave], [B1 - B0 + ov, eave], [(B1 - B0) / 2, ridge]], 0.02, MC.white);
      const ap = Fn.L(aE + s * 0.25, bm), l = Fn.L(aE + s * 0.25, B0 - ov), r = Fn.L(aE + s * 0.25, B1 + ov);
      S.quad([l[0], eave, l[2]], [ap[0], ridge, ap[2]], [ap[0], ridge + 0.45, ap[2]], [l[0], eave + 0.45, l[2]], MC.white);
      S.quad([r[0], eave, r[2]], [ap[0], ridge, ap[2]], [ap[0], ridge + 0.45, ap[2]], [r[0], eave + 0.45, r[2]], MC.white);
      K.disc(f, (B1 - B0) / 2, eave + 1.7, 0.75, 0.05, MC.white, 12);
      K.disc(f, (B1 - B0) / 2, eave + 1.7, 0.55, 0.07, [40, 44, 50], 12, K.M.GLASS);
    }
    for (const pts of [west, east]) {
      const a0 = pts[0][0], a1 = pts[1][0], b0 = pts[0][1], b1 = pts[2][1];
      const c = [Fn.L(a0 - 0.4, b0 - 0.4, lowE), Fn.L(a1 + 0.4, b0 - 0.4, lowE), Fn.L(a1 + 0.4, b1 + 0.4, lowE), Fn.L(a0 - 0.4, b1 + 0.4, lowE)];
      const r = Math.min(2.6, (b1 - b0) / 2 * 0.4), ins = Math.min((a1 - a0) / 2, (b1 - b0) / 2);
      const t0 = Fn.L(Math.max(a0 + ins, (a0 + a1) / 2) - (a1 - a0 > b1 - b0 ? 0 : 0), (b0 + b1) / 2, lowE + r);
      const ta = (a1 - a0) / 2 > ins ? [Fn.L(a0 + ins, (b0 + b1) / 2, lowE + r), Fn.L(a1 - ins, (b0 + b1) / 2, lowE + r)] : [t0, t0];
      K.slope(c[0], c[1], ta[1], ta[0], MC.slate); K.slope(c[2], c[3], ta[0], ta[1], MC.slate);
      S.tri(c[3], c[0], ta[0], MC.slate, K.M.ROOF); S.tri(c[1], c[2], ta[1], MC.slate, K.M.ROOF);
    }
  }
  // windows: tall round-headed, white frames with small panes, on both long walls (not behind the portico)
  const pw = 6.4;   // portico half width
  const winO = { fc: MC.white, gc: [24, 28, 34], frame: 0.18, mull: 3, mw: 0.035, tran: [g + 4.6, g + 6.0, g + 7.4], mc: MC.white };
  for (const side of [-1, 1]) {
    const bw = side < 0 ? B0 : B1, f = Fn.face(A0, bw, A1, bw, (A0 + A1) / 2, bm);
    const n = 8, sp = (A1 - A0) / n;
    for (let k = 0; k < n; k++) {
      const s = (k + 0.5) * sp, a = A0 + s;
      if (side < 0 && Math.abs(a - pl[0]) < pw + 0.6) continue;
      K.win(f, s, 2.2, g + 3.2, g + 8.6, 1, winO);
      K.rect(f, s - 1.4, s + 1.4, g + 2.9, g + 3.1, 0.06, MC.white);   // sill
    }
  }
  for (const pts of [west, east]) {   // smaller windows round the end blocks
    for (let k = 0; k < 4; k++) {
      const A = pts[k], B = pts[(k + 1) % 4], f = Fn.face(A[0], A[1], B[0], B[1], (pts[0][0] + pts[1][0]) / 2, bm);
      if (f.len < 5 || Math.abs(A[0] - B[0]) < 0.1 && (A[0] === A0 || A[0] === A1)) continue;
      const n = Math.max(1, Math.floor(f.len / 4.6));
      for (let q = 0; q < n; q++) K.win(f, (q + 0.5) * f.len / n, 1.6, g + 2.4, g + 6.4, 1, { ...winO, tran: [g + 3.8, g + 5.1] });
    }
  }
  // ---- portico: four Doric columns (two deep at the sides), entablature, pediment, on a stone podium
  const pa = pl[0], wallB = B0, pf = wallB - 5.2;   // front column line
  const colTop = eave - 2.4, pod = g + 1.0;
  Fn.box(pa, (wallB + pf) / 2 - 0.6, y0, pod, pw + 0.8, (wallB - pf) / 2 + 1.4, MC.stone);
  for (let k = 0; k < 5; k++) Fn.box(pa, pf - 1.6 - k * 0.34, y0, pod - 0.2 * (k + 1), pw + 0.8, 0.17, k % 2 ? [196, 190, 178] : MC.stone);
  ctx.addStairs?.(Fn.ring([[pa - pw - 0.8, pf - 3.4], [pa + pw + 0.8, pf - 3.4], [pa + pw + 0.8, wallB], [pa - pw - 0.8, wallB]]), pod);
  const cols = [[-5.1, pf], [-1.7, pf], [1.7, pf], [5.1, pf], [-5.1, pf + 3.2], [5.1, pf + 3.2]];
  for (const [ca, cb] of cols) {
    Fn.box(pa + ca, cb, pod, pod + 0.35, 0.68, 0.68, MC.white);
    Fn.cyl(pa + ca, cb, pod + 0.35, colTop - 0.5, 0.56, 0.47, 12, MC.white);
    Fn.cyl(pa + ca, cb, colTop - 0.5, colTop - 0.25, 0.5, 0.62, 12, MC.white);
    Fn.box(pa + ca, cb, colTop - 0.25, colTop, 0.68, 0.68, MC.white);
  }
  // pilasters on the wall behind, the door with its fanlight and two windows
  {
    const f = Fn.face(pa - pw, wallB, pa + pw, wallB, pa, bm), m = pw;
    for (const ds of [-5.1, -1.7, 1.7, 5.1]) K.rect(f, m + ds - 0.45, m + ds + 0.45, pod, colTop, 0.08, MC.white);
    K.win(f, m, 1.9, pod, g + 4.6, 1, { fc: MC.white, gc: MC.door, frame: 0.22 });
    K.win(f, m, 1.9, g + 4.2, g + 4.6, 1, { fc: MC.white, gc: [40, 46, 54], frame: 0, mull: 4, mw: 0.03, mc: MC.white });
    for (const ds of [-3.4, 3.4]) K.win(f, m + ds, 1.5, g + 3.0, g + 7.4, 1, { ...winO, tran: [g + 4.4, g + 5.8] });
    K.rect(f, m - 1.6, m + 1.6, g + 8.2, g + 9.2, 0.09, MC.white);   // inscription tablet
  }
  // entablature (architrave, triglyph frieze, cornice) and the pediment with its roof
  const ent0 = colTop, ent1 = eave, pd = (wallB + pf) / 2 - 0.3, pdh = (wallB - pf) / 2 + 0.6;
  Fn.box(pa, pd, ent0, ent0 + 0.9, pw, pdh, MC.white);
  Fn.box(pa, pd, ent0 + 0.9, ent1 - 0.5, pw - 0.05, pdh - 0.05, [230, 227, 218]);
  {
    const f = Fn.face(pa + pw, pf - 0.85, pa - pw, pf - 0.85, pa, bm);
    for (let k = 0; k <= 10; k++) K.rect(f, 0.25 + k * (2 * pw - 0.5) / 10 - 0.2, 0.25 + k * (2 * pw - 0.5) / 10 + 0.2, ent0 + 1.0, ent1 - 0.6, 0.02, [214, 210, 200]);
  }
  Fn.box(pa, pd, ent1 - 0.5, ent1, pw + 0.3, pdh + 0.3, MC.white);
  {
    const pr = ent1 + (pw + 0.3) * 0.46, fr = pf - 0.85 - 0.3, bk = wallB - 0.2;
    const l0 = Fn.L(pa - pw - 0.3, fr, ent1), r0 = Fn.L(pa + pw + 0.3, fr, ent1), a0 = Fn.L(pa, fr, pr);
    const l1 = Fn.L(pa - pw - 0.3, bk, ent1), r1 = Fn.L(pa + pw + 0.3, bk, ent1), a1 = Fn.L(pa, bk, pr);
    S.tri(l0, r0, a0, [232, 229, 220]);
    K.slope(l0, l1, a1, a0, MC.slate); K.slope(r1, r0, a0, a1, MC.slate);
    const f = K.faceW(l0[0], l0[2], r0[0], r0[2], Fn.L(pa, bm));
    const W2 = 2 * pw + 0.6;
    K.poly(f, 0, [[-0.1, ent1], [0.35, ent1], [W2 / 2, pr - 0.05], [W2 / 2, pr + 0.4]], 0.06, MC.white);
    K.poly(f, 0, [[W2 + 0.1, ent1], [W2 / 2, pr + 0.4], [W2 / 2, pr - 0.05], [W2 - 0.35, ent1]], 0.06, MC.white);
  }
  // ---- steeple: brick tower from the ground behind the portico, white belfry stages, octagon lantern, spire, vane
  const ta = sl[0], tb = Math.max(sl[1], wallB - half + 0.4);
  const shaftTop = g + Math.max((ctx.eave || 13.8) + 12, Math.min(ctx.top || 30.8, (ctx.eave || 13.8) + 20)), H2 = spireTop - shaftTop;
  const st1 = shaftTop + H2 * 0.22, st2 = shaftTop + H2 * 0.345, spB = shaftTop + H2 * 0.37, spT = spireTop - 3.2;
  const tw = [[ta - half, tb - half], [ta + half, tb - half], [ta + half, tb + half], [ta - half, tb + half]];
  Fn.walls(tw, y0, shaftTop, MC.brick);
  S.quad(...[0, 1, 2, 3].map(k => Fn.L(tw[k][0], tw[k][1], shaftTop)), MC.white);
  ctx.band([Fn.ring(tw)], shaftTop - 1.1, shaftTop - 0.5, 0.08, MC.white);
  ctx.band([Fn.ring(tw)], shaftTop - 0.5, shaftTop, 0.35, MC.white, true, true);
  for (let k = 0; k < 4; k++) {   // a round-headed window in each face of the brick shaft
    const A = tw[k], B = tw[(k + 1) % 4], f = Fn.face(A[0], A[1], B[0], B[1], ta, tb);
    K.win(f, half, 1.5, shaftTop - 6.6, shaftTop - 3.2, 1, { ...winO, tran: [shaftTop - 5.5, shaftTop - 4.4] });
  }
  // balustraded podium with corner obelisks
  Fn.box(ta, tb, shaftTop, shaftTop + 1.3, half - 0.15, half - 0.15, MC.white);
  for (const [sa, sb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    Fn.box(ta + sa * (half - 0.45), tb + sb * (half - 0.45), shaftTop + 1.3, shaftTop + 1.7, 0.32, 0.32, MC.white);
    Fn.cyl(ta + sa * (half - 0.45), tb + sb * (half - 0.45), shaftTop + 1.7, shaftTop + 4.4, 0.25, 0.02, 4, MC.white, 0, false, Math.PI / 4);
  }
  // first white stage: square, arched louvred openings, corner pilasters, cornice and urns
  const h1 = half * 0.74;
  Fn.box(ta, tb, shaftTop + 1.3, st1, h1, h1, MC.white);
  for (let k = 0; k < 4; k++) {
    const q = [[ta - h1, tb - h1], [ta + h1, tb - h1], [ta + h1, tb + h1], [ta - h1, tb + h1]], A = q[k], B = q[(k + 1) % 4];
    const f = Fn.face(A[0], A[1], B[0], B[1], ta, tb);
    K.win(f, h1, 1.5, shaftTop + 2.4, st1 - 2.4, 1, { fc: [214, 212, 204], gc: [58, 62, 66], frame: 0.15, tran: [shaftTop + 3.4, shaftTop + 4.3, shaftTop + 5.2], mc: [200, 198, 190], mw: 0.05 });
  }
  for (const [sa, sb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) Fn.box(ta + sa * h1, tb + sb * h1, shaftTop + 1.3, st1 - 0.4, 0.3, 0.3, [244, 242, 236]);
  Fn.box(ta, tb, st1 - 0.4, st1, h1 + 0.35, h1 + 0.35, MC.white);
  for (const [sa, sb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    Fn.cyl(ta + sa * h1, tb + sb * h1, st1, st1 + 0.5, 0.25, 0.3, 6, MC.white);
    Fn.cyl(ta + sa * h1, tb + sb * h1, st1 + 0.5, st1 + 1.3, 0.3, 0.05, 6, MC.white);
  }
  // second stage: octagonal lantern with arched openings
  const r2 = h1 * 0.78;
  Fn.cyl(ta, tb, st1, st2, r2, r2 * 0.96, 8, MC.white, 0, true, Math.PI / 8);
  for (let k = 0; k < 8; k++) {
    const t0 = (k / 8) * Math.PI * 2 + Math.PI / 8 - Fn.yaw, t1 = t0 + Math.PI / 4;
    const c = Fn.L(ta, tb), A = [c[0] + Math.cos(t0) * r2, 0, c[2] + Math.sin(t0) * r2], B = [c[0] + Math.cos(t1) * r2, 0, c[2] + Math.sin(t1) * r2];
    const f = K.faceW(A[0], A[2], B[0], B[2], c);
    if (k % 2 === 0) K.win(f, f.len / 2, 0.75, st1 + 0.9, st2 - 1.3, 1, { fc: [214, 212, 204], gc: [50, 54, 58], frame: 0.1 });
  }
  Fn.cyl(ta, tb, st2, st2 + 0.45, r2 + 0.35, r2 + 0.35, 8, MC.white, 0, true, Math.PI / 8);
  for (let k = 0; k < 8; k++) {
    const t = (k / 8) * Math.PI * 2 + Math.PI / 8;
    Fn.cyl(ta + Math.cos(t) * r2, tb + Math.sin(t) * r2, st2 + 0.45, st2 + 1.1, 0.16, 0.03, 5, MC.white);
  }
  Fn.cyl(ta, tb, st2 + 0.45, spB, r2 * 0.72, r2 * 0.7, 8, MC.white, 0, true, Math.PI / 8);
  // spire, gilt ball and weathervane
  Fn.cyl(ta, tb, spB, spT, r2 * 0.68, 0.04, 8, MC.white, 0, false, Math.PI / 8);
  const vp = Fn.L(ta, tb);
  S.blob(vp[0], spT + 0.25, vp[2], 0.3, 0.3, 0.3, MC.gold, 0, 7, 4);
  S.cyl(vp[0], vp[2], spT, spireTop, 0.06, 0.04, 4, MC.gold);
  S.box(vp[0], vp[2], spireTop - 1.4, spireTop - 1.32, 0.9, 0.03, Fn.yaw, MC.gold);
  S.box(vp[0] + 0.35, vp[2], spireTop - 1.35, spireTop - 0.85, 0.35, 0.02, 0, MC.gold);   // the banner
  ctx.collisionTop = eave;
}

// ---------------------------------------------------------------- Sever Hall
// Richardson Romanesque: red brick with moulded and carved brick ornament, red tile hipped roof, rounded tower bays,
// the deep "whispering" arch on the Yard (west) side, a long shed dormer on the east.
const SV = { brick: [170, 78, 56], brick2: [146, 64, 46], carve: [184, 94, 68], tile: [168, 80, 58], frame: [224, 214, 196], glass: [36, 42, 50], door: [70, 52, 40] };

function severHall(ctx) {
  const K = kit(ctx), { S } = K, g = ctx.g, o = ctx.obb;
  // a along the length (south), b across: b < 0 must be the Yard (west) side
  let F = K.frame(o.cx, o.cz, o.ux, o.uz);
  if (F.nx < 0) F = K.frame(o.cx, o.cz, -o.ux, -o.uz);
  const e = extents(F, ctx.rings[0]);
  const HA = (e.a1 - e.a0) / 2, HB = (e.b1 - e.b0) / 2, ac = (e.a0 + e.a1) / 2, bc = (e.b0 + e.b1) / 2;
  const cc = F.L(ac, bc), F2 = K.frame(cc[0], cc[2], F.ex, F.ez);
  const y0 = ctx.y0, eave = g + (ctx.eave || 16.4), rise = Math.max(4, Math.min(ctx.rise || 6.8, 9)), ridge = eave + rise;
  const chimTop = g + Math.max(ctx.top || 26.3, (ctx.eave || 16.4) + rise + 1.5);
  const box = [[-HA, -HB], [HA, -HB], [HA, HB], [-HA, HB]];
  F2.walls(box, y0, eave, SV.brick);
  const rg = [F2.ring(box)];
  // base, string courses (moulded brick), and the corbelled cornice
  ctx.band(rg, y0, g + 1.3, 0.1, SV.brick2);
  ctx.band(rg, g + 1.6, g + 1.8, 0.06, SV.carve);
  ctx.band(rg, g + 5.6, g + 5.9, 0.08, SV.brick2);
  ctx.band(rg, g + 9.8, g + 10.1, 0.08, SV.brick2);
  ctx.band(rg, eave - 1.7, eave - 1.35, 0.06, SV.carve);
  ctx.band(rg, eave - 1.0, eave - 0.55, 0.18, SV.brick2, true, true);
  ctx.band(rg, eave - 0.55, eave, 0.42, SV.brick, true, true);
  const floors = [[g + 2.1, g + 4.8], [g + 6.3, g + 9.0], [g + 10.5, g + 13.0]];
  const wo = { fc: SV.frame, gc: SV.glass, frame: 0.1, tran: null };
  const TWR = 2.7, TA = 13.5, tIn = 0.9;   // tower radius, distance from the centre, how far its centre sits inside the wall
  // long walls: window groups between the towers and the centre bay
  for (const side of [-1, 1]) {
    const bw = side * HB, f = side < 0 ? F2.face(-HA, bw, HA, bw, 0, 0) : F2.face(HA, bw, -HA, bw, 0, 0);
    const sOf = a => side < 0 ? a + HA : HA - a;
    const groups = [[-HA + (HA - TA - TWR) * 0.28, 3], [-HA + (HA - TA - TWR) * 0.74, 3], [-(TA - TWR + 4.2) / 2 - 0.2, 3], [(TA - TWR + 4.2) / 2 + 0.2, 3], [HA - (HA - TA - TWR) * 0.74, 3], [HA - (HA - TA - TWR) * 0.28, 3]];
    floors.forEach(([wy0, wy1], fi) => {
      for (const [a, n] of groups) K.group(f, sOf(a), n, 1.05, 0.32, wy0, wy1, 0, { ...wo, tran: [wy0 + (wy1 - wy0) * 0.62] });
      // centre bay
      if (fi > 0) K.group(f, sOf(0), side < 0 ? 4 : 3, side < 0 ? 0.95 : 1.05, 0.3, wy0, wy1, 0, { ...wo, tran: [wy0 + (wy1 - wy0) * 0.62] });
      // carved brick panels under the upper windows
      if (fi > 0) for (const [a] of groups) K.rect(f, sOf(a) - 1.9, sOf(a) + 1.9, wy0 - 0.75, wy0 - 0.25, 0.05, SV.carve);
    });
    // basement windows
    for (let a = -HA + 2; a < HA - 1.5; a += 3.1) if (Math.abs(a) > 4.5 && Math.abs(Math.abs(a) - TA) > TWR + 0.3) K.win(f, sOf(a), 1.0, g + 0.25, g + 1.05, 0, { ...wo, frame: 0.06 });
    if (side < 0) {
      // the whispering arch: a projecting brick frontispiece with a deep round arch and carved spandrels
      const s = sOf(0);
      K.poly(f, s, [[-3.7, y0], [3.7, y0], [3.7, g + 6.0], [-3.7, g + 6.0]], 0.45, SV.brick, 0, true);
      K.poly(f, s, K.shape(6.0, y0, g + 2.6, 1, 12), 0.5, SV.carve);
      K.poly(f, s, K.shape(5.2, y0, g + 2.6, 1, 12), 0.52, SV.brick2);
      K.poly(f, s, K.shape(4.3, g + 0.3, g + 2.6, 1, 12), 0.54, [48, 34, 30]);
      K.poly(f, s, K.shape(2.6, g + 0.35, g + 2.4, 1, 10), 0.56, SV.door);
      K.rect(f, s - 3.7, s + 3.7, g + 5.65, g + 6.05, 0.5, SV.carve);
      // central pedimented gable in the roof with a carved brick tympanum
      K.poly(f, s, [[-5.2, eave - 0.2], [5.2, eave - 0.2], [0, eave + 3.4]], 0.15, SV.brick, 0, true);
      K.poly(f, s, [[-3.8, eave + 0.2], [3.8, eave + 0.2], [0, eave + 2.6]], 0.2, SV.carve);
      const back = 6.2, pL = f.P(s - 5.4, eave - 0.2, 0.2), pR = f.P(s + 5.4, eave - 0.2, 0.2), pA = f.P(s, eave + 3.55, 0.2);
      const bA = [pA[0] - f.nx * back, pA[1], pA[2] - f.nz * back];
      S.tri(pL, pA, bA, SV.tile, K.M.ROOF); S.tri(pR, pA, bA, SV.tile, K.M.ROOF);
    } else {
      // east entrance: a small gabled porch
      const s = sOf(0);
      K.poly(f, s, [[-1.9, y0], [1.9, y0], [1.9, g + 3.6], [-1.9, g + 3.6]], 0.35, SV.brick2, 0, true);
      K.poly(f, s, [[-2.2, g + 3.5], [2.2, g + 3.5], [0, g + 5.1]], 0.4, SV.carve);
      K.poly(f, s, K.shape(1.6, g + 0.3, g + 2.7, 0), 0.4, SV.door);
    }
  }
  // end walls: two groups of three per floor
  for (const end of [-1, 1]) {
    const aw = end * HA, f = end < 0 ? F2.face(aw, HB, aw, -HB, 0, 0) : F2.face(aw, -HB, aw, HB, 0, 0);
    floors.forEach(([wy0, wy1]) => { for (const s of [f.len * 0.27, f.len * 0.73]) K.group(f, s, 3, 1.05, 0.32, wy0, wy1, 0, { ...wo, tran: [wy0 + (wy1 - wy0) * 0.62] }); });
    for (const s of [f.len * 0.27, f.len * 0.73]) K.win(f, s, 2.2, g + 0.25, g + 1.05, 0, { ...wo, frame: 0.06 });
  }
  // the hipped red tile roof
  {
    const ov = 0.45, A = HA + ov, B = HB + ov, ins = B, e2 = A - ins;
    const c = [F2.L(-A, -B, eave), F2.L(A, -B, eave), F2.L(A, B, eave), F2.L(-A, B, eave)], r0 = F2.L(-e2, 0, ridge), r1 = F2.L(e2, 0, ridge);
    K.slope(c[0], c[1], r1, r0, SV.tile); K.slope(c[2], c[3], r0, r1, SV.tile);
    S.tri(c[3], c[0], r0, SV.tile, K.M.ROOF); S.tri(c[1], c[2], r1, SV.tile, K.M.ROOF);
    // ridge and hip tiles
    S.box(...(() => { const m = F2.L(0, 0); return [m[0], m[2]]; })(), ridge - 0.1, ridge + 0.18, e2, 0.18, F2.yaw, [150, 66, 48]);
  }
  const roofY = (b) => eave + rise * Math.max(0, 1 - Math.abs(b) / (HB + 0.45));
  // dormers: two shed dormers on the Yard side, a long shed band on the east side
  const shed = (a0, a1, side, n) => {
    const bf = side * (HB - 2.0), yb = roofY(bf) - 0.1, yt = yb + 1.9, bb = side * (HB - 2.0 - 2.6), ybb = roofY(bb);
    const p = [F2.L(a0, bf), F2.L(a1, bf)];
    const f = K.faceW(p[0][0], p[0][2], p[1][0], p[1][2], F2.L(0, 0));
    K.poly(f, 0, [[0, yb - 0.6], [f.len, yb - 0.6], [f.len, yt], [0, yt]], 0, SV.brick, 0, true);
    K.group(f, f.len / 2, n, Math.min(0.9, (f.len - 0.6) / n - 0.22), 0.22, yb + 0.3, yt - 0.25, 0, { ...wo, frame: 0.07 });
    // cheeks and the shallow shed roof back to the main slope
    const L0 = F2.L(a0, bf, yt + 0.15), L1 = F2.L(a1, bf, yt + 0.15), B0 = F2.L(a0, bb, Math.max(ybb, yt + 0.15)), B1 = F2.L(a1, bb, Math.max(ybb, yt + 0.15));
    const fo = [f.nx * 0.35, f.nz * 0.35];
    S.quad([L0[0] + fo[0], L0[1], L0[2] + fo[1]], [L1[0] + fo[0], L1[1], L1[2] + fo[1]], B1, B0, SV.tile, K.M.ROOF);
    for (const [a, P0] of [[a0, F2.L(a0, bf)], [a1, F2.L(a1, bf)]]) {
      const Pb = F2.L(a, bb);
      S.quad([P0[0], yb - 0.6, P0[2]], [P0[0], yt + 0.15, P0[2]], [Pb[0], Math.max(ybb, yt + 0.15), Pb[2]], [Pb[0], ybb, Pb[2]], SV.brick);
    }
  };
  shed(-8.6, -5.4, -1, 4); shed(5.4, 8.6, -1, 4);
  shed(-9.2, 9.2, 1, 14);
  // tower bays: round, with windows on each floor, conical tile roofs with a finial
  for (const side of [-1, 1]) for (const ta of [-TA, TA]) {
    const tb = side * (HB - tIn), c = F2.L(ta, tb), n = 16, yt = eave + 0.5;
    const out = Math.atan2(F2.nz * side, F2.nx * side);   // world angle pointing out of the wall
    for (let k = 0; k < n; k++) {
      const t0 = (k / n) * Math.PI * 2, t1 = ((k + 1) / n) * Math.PI * 2;
      const A = [c[0] + Math.cos(t0) * TWR, c[2] + Math.sin(t0) * TWR], B = [c[0] + Math.cos(t1) * TWR, c[2] + Math.sin(t1) * TWR];
      const mid = (t0 + t1) / 2, dOut = Math.cos(mid - out);
      if (dOut < -0.2) continue;   // inside the building
      ctx.wall(A[0], A[1], B[0], B[1], y0, yt, SV.brick, { style: 1, floors: 0 });
      const f = K.faceW(A[0], A[1], B[0], B[1], c);
      if (dOut > 0.25 && k % 2 === 0) for (const [wy0, wy1] of floors) K.win(f, f.len / 2, Math.min(0.95, f.len - 0.2), wy0, wy1, 0, { ...wo, frame: 0.07, tran: [wy0 + (wy1 - wy0) * 0.62] });
    }
    for (const y of [g + 1.3, g + 5.75, g + 9.95, eave - 0.8]) S.cyl(c[0], c[2], y - 0.15, y + 0.2, TWR + 0.1, TWR + 0.1, n, y > eave - 1 ? SV.brick2 : SV.brick2, 0, false);
    S.cyl(c[0], c[2], yt - 0.4, yt, TWR + 0.35, TWR + 0.35, n, SV.brick2, 0, true);
    S.cyl(c[0], c[2], yt, yt + 0.6, TWR + 0.55, TWR + 0.2, n, SV.tile, K.M.ROOF, false);
    S.cyl(c[0], c[2], yt + 0.6, yt + 4.8, TWR + 0.2, 0.05, n, SV.tile, K.M.ROOF, false);
    S.cyl(c[0], c[2], yt + 4.6, yt + 5.6, 0.08, 0.03, 4, [70, 64, 58]);
  }
  // the two great chimneys rising through the roof (measured top)
  for (const a of [-7.2, 7.2]) {
    const p = F2.L(a, 1.6), yb = roofY(1.6) - 0.5;
    S.box(p[0], p[2], yb, chimTop - 0.6, 1.25, 0.8, F2.yaw, SV.brick);
    S.box(p[0], p[2], chimTop - 1.6, chimTop - 1.3, 1.35, 0.9, F2.yaw, SV.carve);
    S.box(p[0], p[2], chimTop - 0.6, chimTop, 1.4, 0.95, F2.yaw, SV.brick2);
  }
  ctx.collisionTop = eave;
}

// ---------------------------------------------------------------- registry
const safe = fn => ({ build(ctx) { try { fn(ctx); } catch (e) { console.warn('landmark', ctx.name, e); fallback(ctx); } } });
export default {
  'Memorial Hall': safe(memorialHall),
  'Memorial Hall Tower': safe(memorialTower),
  // Annenberg Hall is the nave of Memorial Hall: modelled with the hall, its outline only gives collision
  'Annenberg Hall': { build() {} },
  'Memorial Church': safe(memorialChurch),
  'Sever Hall': safe(severHall),
};
