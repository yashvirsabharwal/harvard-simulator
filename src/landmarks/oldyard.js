// Hand-modelled buildings of Harvard's Old Yard — see README.md. Keys are exact OSM building names.
// Every building is laid out on its footprint's own axes (u along the long side, v across) from the surveyed outline;
// heights come from the LiDAR eave / rise / top, the facade rhythm and ornament from photos and the HABS drawings.

// ---------------------------------------------------------------- shared kit
function kit(ctx) {
  const { S, P, MAT, hex, shade } = ctx;
  const o = ctx.obb, r0 = ctx.rings[0];
  // the footprint's extent on the building axes
  let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
  for (let k = 0; k < r0.length; k += 2) {
    const dx = r0[k] - o.cx, dz = r0[k + 1] - o.cz, u = dx * o.ux + dz * o.uz, v = -dx * o.uz + dz * o.ux;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  // measured eave above g (`ctx.eave`; older hosts only expose top/rise, since `ctx.wall` is the drawing helper there)
  const g = ctx.g, eave = typeof ctx.eave === 'number' ? ctx.eave : typeof ctx.yEave === 'number' ? ctx.yEave - g : Math.max(3, (ctx.top || 10) - (ctx.rise || 0)), yE = g + eave;
  const pts = []; for (let k = 0; k < r0.length; k += 2) { const dx = r0[k] - o.cx, dz = r0[k + 1] - o.cz; pts.push([dx * o.ux + dz * o.uz, -dx * o.uz + dz * o.ux]); }
  const SP = ctx.SP || [0, 3.1, 1.6, 2.6, 3.2, 4.2, 3.0, 3.0, 3.1, 3.1];
  const K = {
    g, y0: ctx.y0, yE, eave, pts, rise: ctx.rise || 0, top: g + (ctx.top || eave), u0, u1, v0, v1, P, S, MAT, hex, shade,
    brick: ctx.wc, white: ctx.trim && ctx.trim[0] > 200 ? ctx.trim : [239, 236, 228], slate: ctx.rc,
    GLASS: [34, 40, 48],
    // a facade: origin (ou, ov) on the building axes, running along unit t; outward normal n = (-tv, tu)
    face(ou, ov, tu, tv, L) { return { ou, ov, tu, tv, nu: -tv, nv: tu, L }; },
    // the four faces of an axis rectangle: S (+v), N (-v), E (+u), W (-u); s runs left to right seen from outside
    faces(a0, a1, b0, b1) {
      return { S: K.face(a0, b1, 1, 0, a1 - a0), N: K.face(a1, b0, -1, 0, a1 - a0), E: K.face(a1, b1, 0, -1, b1 - b0), W: K.face(a0, b0, 0, 1, b1 - b0) };
    },
    loc(F, s, d) { return [F.ou + F.tu * s + F.nu * d, F.ov + F.tv * s + F.nv * d]; },
    at(F, s, d, y) { const [u, v] = K.loc(F, s, d); return P(u, v, y); },
    // box on a face: s0..s1 along it, d0..d1 out from it
    fbox(F, s0, s1, d0, d1, yb, yt, col, mat = 0) {
      const [u, v] = K.loc(F, (s0 + s1) / 2, (d0 + d1) / 2), hs = Math.abs(s1 - s0) / 2, hd = Math.abs(d1 - d0) / 2;
      if (F.tu !== 0) ctx.box(u, v, yb, yt, hs, hd, col, mat); else ctx.box(u, v, yb, yt, hd, hs, col, mat);
    },
    fquad(F, s0, s1, d, yb, yt, col, mat = 0) { S.quad(K.at(F, s0, d, yb), K.at(F, s1, d, yb), K.at(F, s1, d, yt), K.at(F, s0, d, yt), col, mat); },
    // a wall on a face with procedural windows: n columns spaced sw metres, centred on the wall (or starting at `start`)
    fwall(F, s0, s1, yb, yt, col, w = {}) {
      const A = K.at(F, s0, 0, 0), B = K.at(F, s1, 0, 0), L = s1 - s0;
      if (L < 0.01 || yt - yb < 0.01) return;
      const st = w.style ?? 1, n = w.n || 0, sw = w.sw || (n ? L / n : 3), sp = SP[st] || 3, k = n ? sp / sw : 1;
      const off = w.start !== undefined ? w.start - s0 : (L - n * sw) / 2, base = w.base ?? g, fh = w.fh ?? 3;
      const win = [st, Math.round(Math.min(25.5, fh) * 10), w.floors ?? 1, n];
      const ua = -off * k, ub = (L - off) * k;
      const a0 = S.v(A[0], yb, A[2], col, MAT.WALL, ua, yb - base, win), a1 = S.v(B[0], yb, B[2], col, MAT.WALL, ub, yb - base, win);
      const a2 = S.v(B[0], yt, B[2], col, MAT.WALL, ub, yt - base, win), a3 = S.v(A[0], yt, A[2], col, MAT.WALL, ua, yt - base, win);
      S.i3(a0, a1, a2); S.i3(a0, a2, a3);
    },
    // column centres of an fwall layout
    cols(s0, s1, n, sw) { sw = sw || (s1 - s0) / n; const off = (s1 - s0 - n * sw) / 2; return Array.from({ length: n }, (_, j) => s0 + off + (j + 0.5) * sw); },
    // textured (brick / stone) polygon on a face, no windows: pts = [[s, y], …] convex, in order
    fpoly(F, pts, col, d = 0) {
      const win = [1, 30, 0, 0], base = S.n;
      for (const [s, y] of pts) { const p = K.at(F, s, d, y); S.v(p[0], p[1], p[2], col, MAT.WALL, s, y - g, win); }
      for (let k = 1; k + 1 < pts.length; k++) S.i3(base, base + k, base + k + 1);
    },
    // a sloped beam in a face's plane (raking cornice): front at d1, top and soffit back to d0
    beam(F, s0, ya, s1, yb, d0, d1, th, col) {
      S.quad(K.at(F, s0, d1, ya), K.at(F, s1, d1, yb), K.at(F, s1, d1, yb + th), K.at(F, s0, d1, ya + th), col);
      S.quad(K.at(F, s0, d0, ya + th), K.at(F, s1, d0, yb + th), K.at(F, s1, d1, yb + th), K.at(F, s0, d1, ya + th), shade(col, 1.04));
      S.quad(K.at(F, s0, d0, ya), K.at(F, s1, d0, yb), K.at(F, s1, d1, yb), K.at(F, s0, d1, ya), shade(col, 0.75));
    },
    // flat disc on a face (oculus, clock), rx along s, ry up
    disc(F, s, y, rx, ry, d, col, n = 12, mat = 0, half = false) {
      const c = K.at(F, s, d, y), T = half ? Math.PI : Math.PI * 2;
      for (let k = 0; k < n; k++) {
        const a = k / n * T, b = (k + 1) / n * T;
        S.tri(c, K.at(F, s + Math.cos(a) * rx, d, y + Math.sin(a) * ry), K.at(F, s + Math.cos(b) * rx, d, y + Math.sin(b) * ry), col, mat);
      }
    },
    // round window: white frame ring + dark glass + glazing cross
    oculus(F, s, y, r, d = 0.03) {
      K.disc(F, s, y, r + 0.12, r + 0.12, d, K.white, 12);
      K.disc(F, s, y, r, r, d + 0.02, K.GLASS, 12, MAT.GLASS);
      K.fquad(F, s - 0.025, s + 0.025, d + 0.04, y - r, y + r, K.white); K.fquad(F, s - r, s + r, d + 0.04, y - 0.025, y + 0.025, K.white);
    },
    // a rectangular window drawn as geometry (glass + white frame + glazing bars)
    gwin(F, s, yb, w, h, d = 0.04, frame = K.white) {
      K.fquad(F, s - w / 2 - 0.08, s + w / 2 + 0.08, d, yb - 0.08, yb + h + 0.08, frame);
      K.fquad(F, s - w / 2, s + w / 2, d + 0.01, yb, yb + h, K.GLASS, MAT.GLASS);
      K.fquad(F, s - 0.02, s + 0.02, d + 0.02, yb, yb + h, frame); K.fquad(F, s - w / 2, s + w / 2, d + 0.02, yb + h / 2 - 0.02, yb + h / 2 + 0.02, frame);
    },
    // round-arched window as geometry: frame, glass, glazing bars, optional keystone; yb = sill, h = to the crown
    awin(F, s, yb, w, h, frame = K.white, d = 0.04, key = null) {
      const r = w / 2, ys = yb + h - r;
      K.fquad(F, s - r - 0.1, s + r + 0.1, d, yb - 0.1, ys, frame);
      K.disc(F, s, ys, r + 0.1, r + 0.1, d, frame, 8, 0, true);
      K.fquad(F, s - r, s + r, d + 0.01, yb, ys, K.GLASS, MAT.GLASS);
      K.disc(F, s, ys, r, r, d + 0.01, K.GLASS, 8, MAT.GLASS, true);
      K.fquad(F, s - 0.025, s + 0.025, d + 0.02, yb, ys + r, frame);
      for (let i = 1; i <= 3; i++) { const y = yb + (ys - yb) * i / 4; K.fquad(F, s - r, s + r, d + 0.02, y - 0.02, y + 0.02, frame); }
      K.fquad(F, s - r, s + r, d + 0.02, ys - 0.025, ys + 0.025, frame);
      K.fbox(F, s - r - 0.18, s + r + 0.18, 0, d + 0.12, yb - 0.22, yb - 0.08, frame);
      if (key) K.fbox(F, s - 0.17, s + 0.17, 0, d + 0.08, ys + r + 0.02, ys + r + 0.5, key);
    },
    // a pediment on a face over s∈[a, b]: tympanum, raking cornices, the bed moulding and a small roof running back
    pediment(F, a, b, yb, h, tymp, cor, roofCol, back = 3, over = 0.3) {
      const m = (a + b) / 2;
      K.fpoly(F, [[a, yb], [b, yb], [m, yb + h]], tymp, 0.06);
      const th = 0.32, sl = h / (m - a);
      K.beam(F, a - over, yb - over * sl, m, yb + h, -0.05, 0.42, th, cor);
      K.beam(F, m, yb + h, b + over, yb - over * sl, -0.05, 0.42, th, cor);
      K.fbox(F, a - over, b + over, -0.05, 0.4, yb - 0.25, yb + 0.06, cor);
      const t = yb + h + th, e0 = yb - over * sl + th;
      S.quad(K.at(F, a - over, 0.42, e0), K.at(F, m, 0.42, t), K.at(F, m, -back, t), K.at(F, a - over, -back, e0), roofCol, MAT.ROOF);
      S.quad(K.at(F, b + over, 0.42, e0), K.at(F, m, 0.42, t), K.at(F, m, -back, t), K.at(F, b + over, -back, e0), roofCol, MAT.ROOF);
    },
    // panelled door with surround; kind 'pedi' (triangular pediment), 'flat' (entablature), 'arch' (fanlight)
    door(F, s, yb, w, h, kind = 'flat', sur = K.white, leaf = [52, 58, 54], d = 0) {
      K.fquad(F, s - w / 2, s + w / 2, d + 0.05, yb, yb + h, leaf);
      K.fquad(F, s - 0.02, s + 0.02, d + 0.06, yb, yb + h, shade(leaf, 0.7));
      K.fbox(F, s - w / 2 - 0.28, s - w / 2, d, d + 0.16, yb, yb + h, sur);
      K.fbox(F, s + w / 2, s + w / 2 + 0.28, d, d + 0.16, yb, yb + h, sur);
      if (kind === 'arch') {
        K.disc(F, s, yb + h, w / 2 + 0.25, w / 2 + 0.25, d + 0.04, sur, 10);
        K.disc(F, s, yb + h, w / 2 - 0.05, w / 2 - 0.05, d + 0.06, K.GLASS, 10, MAT.GLASS);
        K.fquad(F, s - w / 2 - 0.3, s + w / 2 + 0.3, d + 0.055, yb + h - 0.02, yb + h + 0.02, sur);
      } else {
        K.fbox(F, s - w / 2 - 0.4, s + w / 2 + 0.4, d, d + 0.28, yb + h, yb + h + 0.38, sur);
        if (kind === 'pedi') {
          const a = s - w / 2 - 0.45, b = s + w / 2 + 0.45, t = yb + h + 0.38;
          S.quad(K.at(F, a, 0.3 + d, t), K.at(F, s, 0.3 + d, t + 0.55), K.at(F, s, d, t + 0.55), K.at(F, a, d, t), sur);
          S.quad(K.at(F, b, 0.3 + d, t), K.at(F, s, 0.3 + d, t + 0.55), K.at(F, s, d, t + 0.55), K.at(F, b, d, t), sur);
          S.tri(K.at(F, a, 0.3 + d, t), K.at(F, b, 0.3 + d, t), K.at(F, s, 0.3 + d, t + 0.55), sur);
        }
      }
    },
    // granite steps up to a door on a face (straight out from the wall)
    steps(F, s, w, ytop, col = [176, 172, 164], n = 0) {
      const rise = ytop - g; if (rise < 0.1) return;
      n = n || Math.max(1, Math.round(rise / 0.17));
      for (let k = 0; k < n; k++) { const y = g + rise * (k + 1) / n - 0.0; K.fbox(F, s - w / 2, s + w / 2, 0, 0.32 * (n - k), K.y0 > g - 2 ? K.y0 : g - 0.5, y, col); }
    },
    // see-through balustrade along a polyline on the building axes; rails + balusters come from the railing shader
    rail(pts, yb, h, col, cap = true) {
      const win = [0, Math.round(h * 10), 0, 0];
      let s = 0;
      for (let k = 1; k < pts.length; k++) {
        const A = P(pts[k - 1][0], pts[k - 1][1]), B = P(pts[k][0], pts[k][1]), L = Math.hypot(B[0] - A[0], B[2] - A[2]);
        const a0 = S.v(A[0], yb, A[2], col, MAT.RAIL, s, 0, win), a1 = S.v(B[0], yb, B[2], col, MAT.RAIL, s + L, 0, win);
        const a2 = S.v(B[0], yb + h, B[2], col, MAT.RAIL, s + L, h, win), a3 = S.v(A[0], yb + h, A[2], col, MAT.RAIL, s, h, win);
        S.i3(a0, a1, a2); S.i3(a0, a2, a3);
        if (cap) {   // a solid handrail and plinth so it reads at a distance
          const du = pts[k][0] - pts[k - 1][0], dv = pts[k][1] - pts[k - 1][1], uc = (pts[k][0] + pts[k - 1][0]) / 2, vc = (pts[k][1] + pts[k - 1][1]) / 2;
          const hu = Math.abs(du) / 2 + 0.1, hv = Math.abs(dv) / 2 + 0.1;
          ctx.box(uc, vc, yb + h - 0.1, yb + h + 0.02, Math.max(hu, 0.13), Math.max(hv, 0.13), col);
          ctx.box(uc, vc, yb, yb + 0.14, Math.max(hu, 0.12), Math.max(hv, 0.12), col);
        }
        s += L;
      }
    },
    // chimney stack with a corbelled cap
    chim(u, v, yb, yt, hu = 0.5, hv = 0.8, col = shade(ctx.wc, 0.95)) {
      ctx.box(u, v, yb, yt - 0.35, hu, hv, col);
      ctx.box(u, v, yt - 0.35, yt - 0.12, hu + 0.1, hv + 0.1, shade(col, 0.9));
      ctx.box(u, v, yt - 0.12, yt, hu, hv, shade(col, 0.8));
    },
    // a rectangle ring in world xz (for ctx.band)
    ring(a0, a1, b0, b1) { const c = [P(a0, b0), P(a1, b0), P(a1, b1), P(a0, b1)]; return new Float32Array([c[0][0], c[0][2], c[1][0], c[1][2], c[2][0], c[2][2], c[3][0], c[3][2]]); },
    // hip roof over an axis rectangle (ridge along the longer side)
    hip(a0, a1, b0, b1, ye, rise, col) { ctx.hip((a0 + a1) / 2, (b0 + b1) / 2, (a1 - a0) / 2, (b1 - b0) / 2, ye, rise, col); },
    // gabled dormer on a roof slope facing ±v: front at vOut, back at vIn
    dormer(u, vOut, vIn, yb, yt, w, col, roofCol) {
      const sg = Math.sign(vOut - vIn) || 1;
      ctx.box(u, (vOut + vIn) / 2, yb, yt, w / 2, Math.abs(vOut - vIn) / 2, col);
      const rp = 0.55, e = 0.08;
      const a0 = P(u - w / 2 - e, vOut + sg * e, yt), a1 = P(u + w / 2 + e, vOut + sg * e, yt), ap = P(u, vOut + sg * e, yt + rp);
      const b0 = P(u - w / 2 - e, vIn, yt), b1 = P(u + w / 2 + e, vIn, yt), bp = P(u, vIn, yt + rp);
      S.quad(a0, b0, bp, ap, roofCol, MAT.ROOF); S.quad(a1, b1, bp, ap, roofCol, MAT.ROOF); S.tri(a0, a1, ap, col);
      const ww = w * 0.32, f = vOut + sg * 0.02;
      S.quad(P(u - ww, f, yb + 0.3), P(u + ww, f, yb + 0.3), P(u + ww, f, yt - 0.18), P(u - ww, f, yt - 0.18), K.GLASS, MAT.GLASS);
      S.quad(P(u - 0.02, f + sg * 0.01, yb + 0.3), P(u + 0.02, f + sg * 0.01, yb + 0.3), P(u + 0.02, f + sg * 0.01, yt - 0.18), P(u - 0.02, f + sg * 0.01, yt - 0.18), col);
    },
    band(a0, a1, b0, b1, ya, yb, depth, col, top = true, under = false) { ctx.band([K.ring(a0, a1, b0, b1)], ya, yb, depth, col, top, under); },
    // stairs collision (walkable) where the host supports it: rectangle on a face, rising from y at d0 to yt at d1
    walk(F, s0, s1, d0, d1, ya, yb) {
      if (!ctx.addStairs) return;
      try {
        const q = [K.loc(F, s0, d0), K.loc(F, s1, d0), K.loc(F, s1, d1), K.loc(F, s0, d1)].map(([u, v]) => { const p = P(u, v); return [p[0], p[2]]; });
        const O = K.at(F, s0, d0, 0), D = K.at(F, s0, d1, 0), L = Math.hypot(D[0] - O[0], D[2] - O[2]) || 1;
        ctx.addStairs(q, Math.max(ya, yb), { ox: O[0], oz: O[2], sx: (D[0] - O[0]) / L, sz: (D[2] - O[2]) / L, d0: 0, d1: L, y0: ya, y1: yb });
      } catch (e) { /* older host: purely visual */ }
    },
    // stairs collision along a face (flight parallel to the wall): rising along s from y at sa to yt at sb
    walkAlong(F, sa, sb, d0, d1, ya, yb) {
      if (!ctx.addStairs) return;
      try {
        const q = [K.loc(F, sa, d0), K.loc(F, sb, d0), K.loc(F, sb, d1), K.loc(F, sa, d1)].map(([u, v]) => { const p = P(u, v); return [p[0], p[2]]; });
        const O = K.at(F, sa, d0, 0), D = K.at(F, sb, d0, 0), L = Math.hypot(D[0] - O[0], D[2] - O[2]) || 1;
        ctx.addStairs(q, Math.max(ya, yb), { ox: O[0], oz: O[2], sx: (D[0] - O[0]) / L, sz: (D[2] - O[2]) / L, d0: 0, d1: L, y0: ya, y1: yb });
      } catch (e) { /* purely visual */ }
    },
  };
  return K;
}

const GRANITE = [170, 166, 158];

// ---------------------------------------------------------------- Georgian brick dormitory block (Hollis, Stoughton, Holworthy)
// opts: plinth (top above g), floors, colsLong, colsEnd, doors {S:[col idx], N:[…]}, belts, cornice
function dorm(ctx, K, o) {
  const { u0, u1, v0, v1, g, yE } = K;
  const F = K.faces(u0, u1, v0, v1), Lu = u1 - u0, Lv = v1 - v0;
  const yP = g + o.plinth, cor = o.cornice ?? 0.55, fh = (yE - cor - 0.15 - yP) / o.floors;
  const brick = K.brick;
  // granite underpinning with basement lights, brick above with sash windows (limestone sills / flat arches)
  for (const k of ['S', 'N', 'E', 'W']) {
    const f = F[k], long = k === 'S' || k === 'N', n = long ? o.colsLong : o.colsEnd;
    K.fwall(f, 0, f.L, K.y0, yP, GRANITE, { style: 1, n: 0 });
    K.fwall(f, 0, f.L, yP, yE, brick, { style: 1, n, base: yP, fh, floors: o.floors });
    if (o.plinth > 0.7) for (const s of K.cols(0, f.L, n)) K.fquad(f, s - 0.45, s + 0.45, 0.03, g + 0.12, yP - 0.12, K.GLASS, K.MAT.GLASS);
  }
  if (o.belts) for (let k = 1; k < o.floors; k++) { const y = yP + fh * k - 0.05; K.band(u0, u1, v0, v1, y - 0.16, y, 0.05, K.shade(brick, 0.92)); }
  K.band(u0, u1, v0, v1, yP - 0.1, yP + 0.02, 0.06, K.shade(GRANITE, 1.05));
  // white modillion cornice
  K.band(u0, u1, v0, v1, yE - cor, yE, 0.42, K.white, true, true);
  K.band(u0, u1, v0, v1, yE - cor - 0.18, yE - cor, 0.12, K.shade(K.white, 0.92));
  // doors
  for (const k of Object.keys(o.doors || {})) {
    const f = F[k], n = k === 'S' || k === 'N' ? o.colsLong : o.colsEnd, cs = K.cols(0, f.L, n);
    for (const j of o.doors[k]) {
      const s = cs[j]; if (s === undefined) continue;
      const yd = yP - 0.25;
      K.door(f, s, yd, 1.1, 2.55, o.doorKind || 'flat', o.doorSur || K.white);
      K.steps(f, s, 1.9, yd);
      K.walk(f, s - 0.95, s + 0.95, 0.32 * Math.max(1, Math.round((yd - g) / 0.17)), 0, g, yd);
    }
  }
  return { F, fh, yP, Lu, Lv };
}

// ---------------------------------------------------------------- 1. Massachusetts Hall (1720)
function massHall(ctx) {
  const K = kit(ctx), { u0, u1, v0, v1, g, P } = K;
  const ridge = K.yE + Math.max(K.rise, 2), yB = ridge - 3.7;     // the brick eave sits below the LiDAR edge: a gambrel's steep lower slope
  const hw = (v1 - v0) / 2, vc = (v0 + v1) / 2, bv = hw - 1.25, yK = ridge - 0.85;   // gambrel break: 1.25 m in, 0.85 m below the ridge
  const F = K.faces(u0, u1, v0, v1);
  const yP = g + 0.55, fh = (yB - 0.45 - yP) / 3;
  const brick = K.brick;
  // long sides: 3 storeys, 12 bays; end walls carry a 4th (attic) row up into the gambrel
  for (const k of ['S', 'N']) {
    K.fwall(F[k], 0, F[k].L, K.y0, yP, GRANITE, { n: 0 });
    K.fwall(F[k], 0, F[k].L, yP, yB, brick, { n: 12, base: yP, fh, floors: 3 });
  }
  for (const k of ['E', 'W']) {
    const f = F[k], L = f.L;
    K.fwall(f, 0, L, K.y0, yP, GRANITE, { n: 0 });
    K.fwall(f, 0, L, yP, yB, brick, { n: 4, sw: 3.0, base: yP, fh, floors: 3 });
    // gambrel end: brick pentagon with the attic windows drawn as geometry
    K.fpoly(f, [[0, yB], [L, yB], [L - 1.25, yK], [L / 2, ridge], [1.25, yK]], brick);
    for (const s of K.cols(0, L, 4, 3.0)) K.gwin(f, s, yB + 0.35, 0.95, 1.75);
    // paired end chimneys rising out of the end wall
    for (const s of [L / 2 - 2.3, L / 2 + 2.3]) K.fbox(f, s - 0.55, s + 0.55, -0.9, 0.0, yK - 1, K.top, K.shade(brick, 0.95));
    for (const s of [L / 2 - 2.3, L / 2 + 2.3]) K.fbox(f, s - 0.65, s + 0.65, -1.0, 0.08, K.top - 0.4, K.top - 0.2, K.shade(brick, 0.85));
  }
  // belt courses at the floor lines, granite water table, white box cornice
  for (let k = 1; k < 3; k++) { const y = yP + fh * k - 0.02; K.band(u0, u1, v0, v1, y - 0.18, y, 0.05, K.shade(brick, 0.9)); }
  K.band(u0, u1, v0, v1, yB - 0.4, yB, 0.35, K.white, true, true);
  // gambrel roof: steep lower slopes with dormers, shallow upper ones behind a white balustrade
  const roof = K.slate, S = K.S, MAT = K.MAT;
  const a = P(u0, vc - hw, yB), b = P(u1, vc - hw, yB), c = P(u1, vc + hw, yB), d = P(u0, vc + hw, yB);
  const m0 = P(u0, vc - bv, yK), m1 = P(u1, vc - bv, yK), n0 = P(u0, vc + bv, yK), n1 = P(u1, vc + bv, yK), r0 = P(u0, vc, ridge), r1 = P(u1, vc, ridge);
  S.quad(a, b, m1, m0, roof, MAT.ROOF); S.quad(m0, m1, r1, r0, K.shade(roof, 1.04), MAT.ROOF);
  S.quad(c, d, n0, n1, roof, MAT.ROOF); S.quad(n1, n0, r0, r1, K.shade(roof, 1.04), MAT.ROOF);
  // dormers: one over every window bay, white-painted
  const cs = K.cols(0, u1 - u0, 12);
  for (const s of cs) {
    const u = u0 + s;
    if (Math.abs(u - (u0 + u1) / 2) < 0.1) continue;
    for (const sg of [1, -1]) K.dormer(u, vc + sg * (hw - 0.45), vc + sg * (bv - 0.2), yB + 0.25, yB + 1.95, 1.25, K.white, roof);
  }
  // balustrade along the break line, between the end chimneys
  for (const sg of [1, -1]) K.rail([[u0 + 1.2, vc + sg * bv], [u1 - 1.2, vc + sg * bv]], yK, 0.85, K.white);
  // two interior chimneys straddling the ridge (LiDAR picks one up just south of the middle)
  for (const du of [-2.6, 2.6]) K.chim((u0 + u1) / 2 + du, vc - 2.2, yK - 0.5, K.top - 0.6, 0.55, 0.8);
  // the east (Yard) end door, third bay from the south
  { const f = F.W, s = K.cols(0, f.L, 4, 3.0)[2]; K.door(f, s, yP - 0.2, 1.05, 2.5, 'pedi'); K.steps(f, s, 1.7, yP - 0.2); }
  // doors on both long sides (bays 3 and 10, counting from 1), white pedimented surrounds
  for (const k of ['S', 'N']) for (const j of [2, 9]) {
    const s = cs[j];
    K.door(F[k], s, yP - 0.2, 1.05, 2.5, 'pedi');
    K.steps(F[k], s, 1.7, yP - 0.2);
  }
  ctx.collisionTop = ridge;
}

// ---------------------------------------------------------------- 2. Harvard Hall (1766)
function harvardHall(ctx) {
  const K = kit(ctx), { g, P } = K;
  const brick = K.brick, stone = [196, 180, 156], brown = [150, 112, 92];
  // main block and the south pavilion, from the surveyed outline (pavilion = the bump on the +v side)
  const u0 = K.u0 + 0.4, u1 = K.u1, v0 = K.v0, vS = K.v1 - 1.0, pv1 = K.v1;
  const pav = K.pts.filter(p => p[1] > K.v1 - 0.6), pa = pav.length > 1 ? Math.min(...pav.map(p => p[0])) : -4.5, pb = pav.length > 1 ? Math.max(...pav.map(p => p[0])) : 6.1;   // pavilion edges (outline bump)
  const pc = (pa + pb) / 2;
  const yB = g + 2.2, yM = g + 7.0, yEnt = g + 8.2, yE = K.yE;
  const F = K.faces(u0, u1, v0, vS);
  const set = 0.9;                       // the wings' top storey stands back behind the balustrade
  const Fu = K.faces(u0 + set, u1 - set, v0 + set, vS - set);
  // basement (sandstone ashlar) and main floor with round-arched windows between brick pilasters
  const bays = { S: null, N: 11, E: 5, W: 5 };
  for (const k of ['S', 'N', 'E', 'W']) {
    const f = F[k];
    if (k === 'S') {    // two wings either side of the pavilion
      const segs = [[0, pa - u0, 4], [pb - u0, f.L, 4]];
      for (const [s0, s1, n] of segs) {
        K.fwall(f, s0, s1, K.y0, yB, stone, { n: 0 });
        K.fwall(f, s0, s1, yB, yM, brick, { n: 0 });
        for (const s of K.cols(s0, s1, n)) K.awin(f, s, yB + 0.95, 1.45, 3.4, K.white, 0.04, K.white);
        for (const s of K.cols(s0, s1, n)) K.fquad(f, s - 0.5, s + 0.5, 0.03, g + 0.6, yB - 0.35, K.GLASS, K.MAT.GLASS);
        const cs = K.cols(s0, s1, n), sw = (s1 - s0) / n;
        for (let j = 0; j <= n; j++) { const s = cs[0] - sw / 2 + j * sw; K.fbox(f, s - 0.32, s + 0.32, 0, 0.14, yB, yM, K.shade(brick, 1.03)); }
      }
    } else {
      const n = bays[k];
      K.fwall(f, 0, f.L, K.y0, yB, stone, { n: 0 });
      K.fwall(f, 0, f.L, yB, yM, brick, { n: 0 });
      for (const s of K.cols(0, f.L, n)) K.awin(f, s, yB + 0.95, 1.45, 3.4, K.white, 0.04, K.white);
      for (const s of K.cols(0, f.L, n)) K.fquad(f, s - 0.5, s + 0.5, 0.03, g + 0.6, yB - 0.35, K.GLASS, K.MAT.GLASS);
      const cs = K.cols(0, f.L, n), sw = f.L / n;
      for (let j = 0; j <= n; j++) { const s = cs[0] - sw / 2 + j * sw; K.fbox(f, s - 0.32, s + 0.32, 0, 0.14, yB, yM, K.shade(brick, 1.03)); }
    }
    // white entablature over the main floor (the pavilion gets its own)
    if (k !== 'S') K.fbox(f, -0.3, f.L + 0.3, -0.2, 0.32, yM, yEnt, K.white);
    else for (const [s0, s1] of [[-0.3, pa - u0], [pb - u0, f.L + 0.3]]) K.fbox(f, s0, s1, -0.2, 0.32, yM, yEnt, K.white);
  }
  K.band(u0, u1, v0, vS, yB - 0.25, yB, 0.1, brown);
  // top storey, set back, with plain sash windows; balustrade in front of it on the wing roofs
  for (const k of ['S', 'N', 'E', 'W']) {
    const f = Fu[k], n = k === 'S' || k === 'N' ? 10 : 4;
    K.fwall(f, 0, f.L, yEnt - 0.2, yE, brick, { style: 1, n, base: yEnt, fh: 3.4, floors: 1 });
  }
  ctx.flat([K.ring(u0, u1, v0, vS)], yEnt, K.shade(K.slate, 0.9));
  const rb = 0.25;
  K.rail([[pb + 0.1, vS - rb], [u1 - rb, vS - rb], [u1 - rb, v0 + rb], [u0 + rb, v0 + rb], [u0 + rb, vS - rb], [pa - 0.1, vS - rb]], yEnt, 0.9, K.white);
  K.band(u0 + set, u1 - set, v0 + set, vS - set, yE - 0.45, yE, 0.35, K.white, true, true);
  K.hip(u0 + set, u1 - set, v0 + set, vS - set, yE, K.rise, K.slate);
  // pavilion: full height brick, arched door between two arched windows, three sash windows above, pediment + clock
  const PF = K.face(pa, pv1, 1, 0, pb - pa), pL = pb - pa;
  K.fwall(PF, 0, pL, K.y0, yB, stone, { n: 0 });
  K.fwall(PF, 0, pL, yB, yM, brick, { n: 0 });
  for (const s of K.cols(0, pL, 3, 3.4)) if (Math.abs(s - pL / 2) > 0.5) K.awin(PF, s, yB + 0.95, 1.45, 3.4, K.white, 0.04, K.white);
  K.fwall(PF, 0, pL, yM, yE, brick, { style: 1, n: 3, sw: 3.4, base: yEnt, fh: 3.2, floors: 1 });
  // pavilion side returns
  const PW = K.face(pa, vS, 0, 1, pv1 - vS), PE = K.face(pb, pv1, 0, -1, pv1 - vS);
  for (const f of [PW, PE]) { K.fwall(f, 0, f.L, K.y0, yB, stone, { n: 0 }); K.fwall(f, 0, f.L, yB, yE, brick, { n: 0 }); }
  K.fbox(PF, -0.3, pL + 0.3, -1.3, 0.32, yM, yEnt, K.white);
  for (const s of K.cols(0, pL, 3, 3.4)) { K.fbox(PF, s - 0.75, s + 0.75, 0, 0.12, yEnt + 3.2 * 0.8 + 0.02, yEnt + 3.2 * 0.8 + 0.3, K.white); }
  // brick quoin pilasters at the pavilion corners
  for (const s of [0.3, pL - 0.3]) K.fbox(PF, s - 0.35, s + 0.35, 0, 0.16, yB, yM, K.shade(brick, 1.04));
  K.fbox(PF, -0.2, pL + 0.2, -1.2, 0.3, yE - 0.45, yE, K.white);
  K.pediment(PF, 0, pL, yE, 2.6, brick, K.white, K.slate, 4.5);
  // clock in the pediment
  K.disc(PF, pL / 2, yE + 0.95, 0.75, 0.75, 0.08, K.white, 14);
  K.disc(PF, pL / 2, yE + 0.95, 0.55, 0.55, 0.1, [40, 44, 48], 14);
  K.fquad(PF, pL / 2 - 0.03, pL / 2 + 0.03, 0.12, yE + 0.95, yE + 1.4, [220, 200, 120]);
  // arched front door in the middle bay
  const ds = pL / 2;
  K.door(PF, ds, yB, 1.4, 2.6, 'arch', K.white, [70, 52, 40]);
  // double stair rising from both sides to the main-floor landing (brownstone with brick parapets)
  const land = 1.9, wst = 1.4, run = 3.6, ys = yB;
  K.fbox(PF, ds - 1.5, ds + 1.5, 0, land, K.y0, ys, K.shade(brick, 0.9));
  K.fbox(PF, ds - 1.55, ds + 1.55, 0, land + 0.05, ys - 0.12, ys + 0.02, brown);
  K.fbox(PF, ds - 0.6, ds + 0.6, land, land + 0.02, g + 0.1, g + 1.3, K.GLASS);     // the little arched opening under the landing
  K.walk(PF, ds - 1.5, ds + 1.5, 0.2, land, ys, ys);
  const nst = 12;
  for (const sg of [-1, 1]) {
    const sA = ds + sg * 1.5;
    for (let k = 0; k < nst; k++) {
      const t0 = k / nst, t1 = (k + 1) / nst, y = ys - (ys - g) * t0;
      const sa = sA + sg * run * t0, sb = sA + sg * run * t1;
      K.fbox(PF, Math.min(sa, sb), Math.max(sa, sb), land - wst, land, K.y0, y, brown);
    }
    // parapet along the outer edge
    const sB = sA + sg * run;
    const pts = [K.at(PF, sA, land + 0.02, ys + 0.85), K.at(PF, sB, land + 0.02, g + 0.85), K.at(PF, sB, land + 0.02, K.y0), K.at(PF, sA, land + 0.02, K.y0)];
    K.S.quad(pts[0], pts[1], pts[2], pts[3], brown);
    K.S.quad(pts[0], pts[1], K.at(PF, sB, land + 0.3, g + 0.85), K.at(PF, sA, land + 0.3, ys + 0.85), K.shade(brown, 1.1));
    K.fbox(PF, sB - 0.25, sB + 0.25, land - wst - 0.05, land + 0.05, K.y0, g + 1.2, brown);
    K.walkAlong(PF, sB, sA, land - wst, land, g, ys);
  }
  // cupola on the ridge: square white base, open octagonal belfry, bell dome, finial and vane (LiDAR top)
  const cu = pc, cv = (v0 + vS) / 2 - 1.2, rdg = yE + K.rise, top = Math.max(K.top, rdg + 6);
  const W = K.white;
  ctx.box(cu, cv, rdg - 1.2, rdg + 1.3, 1.6, 1.6, W);
  ctx.box(cu, cv, rdg + 1.3, rdg + 1.55, 1.75, 1.75, K.shade(W, 0.92));
  const yb0 = rdg + 1.55, yb1 = yb0 + 2.4;
  ctx.cyl(cu, cv, yb0, yb1, 1.05, 1.05, 8, [44, 46, 50]);
  for (let k = 0; k < 8; k++) { const a = (k + 0.5) / 8 * Math.PI * 2; ctx.box(cu + Math.cos(a) * 1.18, cv + Math.sin(a) * 1.18, yb0, yb1, 0.2, 0.2, W); }
  ctx.cyl(cu, cv, yb1, yb1 + 0.35, 1.45, 1.45, 8, W);
  ctx.cyl(cu, cv, yb1 + 0.35, yb1 + 0.6, 1.5, 1.25, 8, K.shade(W, 0.9));
  ctx.blob(cu, cv, yb1 + 0.6, 1.25, Math.max(1.0, top - yb1 - 2.4), 1.25, [214, 210, 200], 0, true);
  ctx.cyl(cu, cv, top - 1.8, top - 1.3, 0.2, 0.32, 6, W);
  ctx.cyl(cu, cv, top - 1.3, top, 0.05, 0.03, 4, [200, 170, 90]);
  ctx.box(cu, cv, top - 0.7, top - 0.6, 0.6, 0.04, [200, 170, 90]);
  // chimneys at the wing ends
  for (const du of [u0 + 4, u1 - 4]) K.chim(du, (v0 + vS) / 2 + 1.5, yE + 0.5, yE + K.rise + 1.6, 0.55, 0.9);
  ctx.collisionTop = yE;
}

// ---------------------------------------------------------------- 3 & 4. Hollis Hall (1763) and Stoughton Hall (1805)
// Twin 4-storey dorms: plain brick, belt courses, white cornice, hipped slate roof, tall paired end chimneys;
// the west (+v) front has a five-bay pediment with two oculi and a window, and three doors.
function hollisStoughton(ctx) {
  const K = kit(ctx), { u0, u1, v0, v1, yE } = K;
  const D = dorm(ctx, K, { plinth: 0.85, floors: 4, colsLong: 13, colsEnd: 4, belts: true, cornice: 0.5, doors: { S: [2, 6, 10], N: [3, 9] }, doorKind: 'pedi' });
  K.hip(u0, u1, v0, v1, yE, Math.max(K.rise, 2.4), K.slate);
  // west pediment over bays 5–9
  const f = D.F.S, cs = K.cols(0, f.L, 13), sw = f.L / 13, a = cs[4] - sw / 2, b = cs[8] + sw / 2, h = (b - a) * 0.22;
  K.pediment(f, a, b, yE, h, K.brick, K.white, K.slate, 3.5);
  K.oculus(f, a + (b - a) * 0.28, yE + h * 0.38, 0.42, 0.08);
  K.oculus(f, a + (b - a) * 0.72, yE + h * 0.38, 0.42, 0.08);
  K.gwin(f, (a + b) / 2, yE + 0.25, 0.8, Math.min(1.3, h * 0.55), 0.08);
  // tall paired chimneys near each end
  const vc = (v0 + v1) / 2, top = Math.max(K.top, yE + K.rise + 2.5);
  for (const uu of [u0 + 2.4, u1 - 2.4]) for (const dv of [-2.3, 2.3]) K.chim(uu, vc + dv, yE + 0.5, top, 0.6, 0.55);
  ctx.collisionTop = yE;
}

// ---------------------------------------------------------------- 5. Holworthy Hall (1812)
// Plain 4-storey brick block on a raised granite basement, 15 bays, three granite-framed doors on the Yard (south)
// side, low hipped roof with four chimneys along the ridge.
function holworthy(ctx) {
  const K = kit(ctx), { u0, u1, v0, v1, yE } = K;
  // −v faces the Yard (south)
  dorm(ctx, K, { plinth: 1.3, floors: 4, colsLong: 15, colsEnd: 3, belts: false, cornice: 0.45, doors: { N: [2, 7, 12] }, doorSur: [196, 192, 184] });
  K.hip(u0, u1, v0, v1, yE, Math.max(K.rise, 1.8), K.slate);
  const hw = (v1 - v0) / 2, vc = (v0 + v1) / 2, uc = (u0 + u1) / 2, e = (u1 - u0) / 2 - hw, top = Math.max(K.top, yE + K.rise + 2.6);
  for (const du of [-e + 0.6, -e * 0.33, e * 0.33, e - 0.6]) K.chim(uc + du, vc, yE + K.rise - 1, top, 0.55, 1.0);
  ctx.collisionTop = yE;
}

// ---------------------------------------------------------------- 6. Holden Chapel (1744)
// A brick box with paired brick pilasters, three tall round-headed windows a side, a white entablature, and a
// gable whose blue tympanum carries the white Holden arms; the west front has the pedimented door.
function holden(ctx) {
  const K = kit(ctx), { u0, u1, v0, v1, g, yE } = K;
  const brick = K.brick, F = K.faces(u0, u1, v0, v1), blue = [78, 140, 204];
  const yEnt = yE - 0.75;
  for (const k of ['S', 'N']) {
    const f = F[k];
    K.fwall(f, 0, f.L, K.y0, yEnt, brick, { n: 0 });
    for (const s of K.cols(0, f.L, 3, 4.1)) {      // round-headed windows under gauged-brick arches with a keystone
      K.disc(f, s, g + 5.65, 0.95, 0.95, 0.025, K.shade(brick, 1.12), 8, 0, true);
      K.awin(f, s, g + 1.15, 1.3, 5.15, K.white, 0.04, K.white);
    }
    // pilasters: pairs at the corners, singles between the windows
    const cs = K.cols(0, f.L, 3, 4.1);
    for (const s of [0.35, 1.15, f.L - 0.35, f.L - 1.15, (cs[0] + cs[1]) / 2, (cs[1] + cs[2]) / 2]) K.fbox(f, s - 0.32, s + 0.32, 0, 0.16, K.y0, yEnt - 0.15, K.shade(brick, 1.03));
    K.fbox(f, -0.3, f.L + 0.3, -0.1, 0.35, yEnt, yE, K.white);
    K.fbox(f, -0.3, f.L + 0.3, -0.1, 0.12, g - 0.4, g + 0.35, K.shade(brick, 0.93));
  }
  for (const k of ['E', 'W']) {
    const f = F[k];
    K.fwall(f, 0, f.L, K.y0, yEnt, brick, { style: 1, n: 0 });
    for (const s of [0.35, 1.15, f.L - 0.35, f.L - 1.15]) K.fbox(f, s - 0.32, s + 0.32, 0, 0.16, K.y0, yEnt - 0.15, K.shade(brick, 1.03));
    K.fbox(f, -0.3, f.L + 0.3, -0.1, 0.35, yEnt, yE, K.white);
    // triglyph frieze across the gable fronts
    for (let s = 0.6; s < f.L - 0.3; s += 0.95) K.fbox(f, s - 0.14, s + 0.14, 0.35, 0.4, yEnt + 0.15, yEnt + 0.5, K.shade(K.white, 0.85));
    K.fbox(f, -0.3, f.L + 0.3, -0.1, 0.12, g - 0.4, g + 0.35, K.shade(brick, 0.93));
    // the blue pediment with the arms
    const L = f.L, h = Math.max(K.rise, 2.2), m = L / 2;
    K.pediment(f, 0, L, yE, h, blue, K.white, K.slate, 0.01, 0.35);
    // the Holden arms: white acanthus mantling in scrolls either side of the shield, a crest above
    const cw = [246, 244, 238];
    K.disc(f, m, yE + h * 0.4, 0.75, h * 0.3, 0.1, cw, 10);
    for (const sg of [-1, 1]) {
      K.disc(f, m + sg * L * 0.1, yE + h * 0.36, L * 0.08, h * 0.2, 0.1, cw, 10);
      K.disc(f, m + sg * L * 0.19, yE + h * 0.27, L * 0.065, h * 0.15, 0.1, cw, 10);
      K.disc(f, m + sg * L * 0.27, yE + h * 0.18, L * 0.045, h * 0.1, 0.1, cw, 8);
      K.disc(f, m + sg * L * 0.33, yE + h * 0.12, L * 0.03, h * 0.07, 0.1, cw, 8);
      K.disc(f, m + sg * L * 0.13, yE + h * 0.58, L * 0.04, h * 0.09, 0.1, cw, 8);
    }
    K.disc(f, m, yE + h * 0.74, 0.45, h * 0.1, 0.1, cw, 8);
    K.fpoly(f, [[m - 0.38, yE + h * 0.58], [m + 0.38, yE + h * 0.58], [m + 0.38, yE + h * 0.32], [m, yE + h * 0.18], [m - 0.38, yE + h * 0.32]], [130, 36, 40], 0.14);   // shield
  }
  // gable roof
  ctx.gable((u0 + u1) / 2, (v0 + v1) / 2, (u1 - u0) / 2, (v1 - v0) / 2 + 0.3, yE, Math.max(K.rise, 2.2), K.slate, blue, false);
  // west door with its tall white surround and entablature
  const fw = F.W;
  K.door(fw, fw.L / 2, g + 0.05, 1.5, 3.3, 'arch');
  K.fbox(fw, fw.L / 2 - 1.25, fw.L / 2 + 1.25, 0, 0.35, g + 4.05, g + 4.55, K.white);
  K.fbox(fw, fw.L / 2 - 1.1, fw.L / 2 - 0.8, 0, 0.25, g, g + 4.05, K.white);
  K.fbox(fw, fw.L / 2 + 0.8, fw.L / 2 + 1.1, 0, 0.25, g, g + 4.05, K.white);
  // small chimney at the east end of the ridge
  K.chim(u1 - 0.8, (v0 + v1) / 2, yE + 1, Math.max(K.top, yE + K.rise + 0.8), 0.4, 0.5);
  ctx.collisionTop = yE;
}

// ---------------------------------------------------------------- 7. University Hall (1815, Bulfinch)
// White Chelmsford granite: basement, three storeys in the end bays; the central section has tall arched windows
// between Ionic pilasters over a ground floor whose end doors are reached by double stairs; balustrade over the
// centre, hipped slate roof with dormers and white chimneys.
function universityHall(ctx) {
  const K = kit(ctx), { u0, u1, v0, v1, g, yE } = K;
  const gran = ctx.wc, W = K.white[0] > 225 ? K.white : [236, 233, 226], F = K.faces(u0, u1, v0, v1);
  const yG = g + 1.5, fh = 3.75, yM = yG + fh, yEnt = yE - 0.95;
  const cA = -10, cB = 10;                            // central section on the u axis
  const uc = (u0 + u1) / 2, ca = uc + cA, cb = uc + cB;
  for (const k of ['E', 'W']) {
    const f = F[k];
    K.fwall(f, 0, f.L, K.y0, yE, gran, { style: 1, n: 4, base: yG, fh, floors: 3 });
    for (const s of K.cols(0, f.L, 4)) K.fquad(f, s - 0.5, s + 0.5, 0.03, g + 0.3, yG - 0.3, K.GLASS, K.MAT.GLASS);
  }
  for (const k of ['S', 'N']) {
    const f = F[k], toS = u => (k === 'S' ? u - u0 : u1 - u), sA = Math.min(toS(ca), toS(cb)), sB = Math.max(toS(ca), toS(cb));
    // end bays: three storeys of sash windows
    K.fwall(f, 0, sA, K.y0, yE, gran, { style: 1, n: 3, base: yG, fh, floors: 3 });
    K.fwall(f, sB, f.L, K.y0, yE, gran, { style: 1, n: 3, base: yG, fh, floors: 3 });
    // centre: ground-floor windows, then eight tall arched windows rising through two storeys
    K.fwall(f, sA, sB, K.y0, yM, gran, { style: 1, n: 8, base: yG, fh, floors: 1 });
    K.fwall(f, sA, sB, yM, yE, gran, { n: 0 });
    for (const s of K.cols(sA, sB, 8)) K.awin(f, s, yM + 0.85, 1.45, 4.9, [238, 236, 230], 0.05);
    for (const s of [...K.cols(0, sA, 3), ...K.cols(sA, sB, 8), ...K.cols(sB, f.L, 3)]) K.fquad(f, s - 0.5, s + 0.5, 0.03, g + 0.3, yG - 0.3, K.GLASS, K.MAT.GLASS);
    // Ionic pilasters: at the centre-section edges and between the window pairs
    for (let j = 0; j <= 4; j++) {
      const s = sA + (sB - sA) * j / 4;
      K.fbox(f, s - 0.38, s + 0.38, 0, 0.2, yM - 0.25, yEnt, K.shade(W, 0.98));
      K.fbox(f, s - 0.5, s + 0.5, 0, 0.3, yEnt - 0.4, yEnt, W);         // capital
      K.fbox(f, s - 0.48, s + 0.48, 0, 0.28, yM - 0.25, yM + 0.05, W);  // base
    }
    // arched doors at the ends of the centre section, with double stairs along the wall
    const cs = K.cols(sA, sB, 8);
    for (const s of [cs[0], cs[7]]) {
      K.door(f, s, yG, 1.3, 2.4, 'arch', W, [62, 54, 46]);
      const land = 1.6, run = 2.6, wst = 1.2, nst = 9;
      K.fbox(f, s - 1.1, s + 1.1, 0, land, K.y0, yG, K.shade(gran, 0.95));
      K.walk(f, s - 1.1, s + 1.1, 0.2, land, yG, yG);
      for (const sg of [-1, 1]) {
        const s0 = s + sg * 1.1;
        for (let q = 0; q < nst; q++) {
          const t0 = q / nst, t1 = (q + 1) / nst, y = yG - (yG - g) * t0, a = s0 + sg * run * t0, b = s0 + sg * run * t1;
          K.fbox(f, Math.min(a, b), Math.max(a, b), land - wst, land, K.y0, y, K.shade(gran, 0.93));
        }
        // black iron railing on the outer edge
        const p0 = K.loc(f, s0, land - 0.05), p1 = K.loc(f, s0 + sg * run, land - 0.05);
        const A = K.P(p0[0], p0[1], yG), B = K.P(p1[0], p1[1], g);
        K.S.quad([A[0], yG + 0.05, A[2]], [B[0], g + 0.05, B[2]], [B[0], g + 0.95, B[2]], [A[0], yG + 0.95, A[2]], [30, 30, 32], K.MAT.RAIL);
        K.walkAlong(f, s0 + sg * run, s0, land - wst, land, g, yG);
      }
    }
  }
  // granite string course over the ground floor, entablature, balustrade over the centre section
  K.band(u0, u1, v0, v1, yM - 0.3, yM - 0.1, 0.08, K.shade(gran, 1.03));
  K.band(u0, u1, v0, v1, g - 0.3, yG - 0.2, 0.05, K.shade(gran, 0.93));
  K.band(u0, u1, v0, v1, yEnt, yE - 0.35, 0.12, W);
  K.band(u0, u1, v0, v1, yE - 0.35, yE, 0.45, W, true, true);
  for (const sg of [1, -1]) { const v = sg > 0 ? v1 + 0.2 : v0 - 0.2; K.rail([[ca, v], [cb, v]], yE, 1.0, W); }
  for (const u of [ca, cb]) for (const v of [v0 - 0.2, v1 + 0.2]) ctx.box(u, v, yE, yE + 1.15, 0.3, 0.3, W);
  // hipped slate roof, dormers over the centre, white chimneys at the ends and the middle
  const rise = Math.max(K.rise, 2.2);
  K.hip(u0, u1, v0, v1, yE, rise, K.slate);
  const hw = (v1 - v0) / 2, vc = (v0 + v1) / 2;
  for (const du of [-6.6, -2.2, 2.2, 6.6]) for (const sg of [1, -1]) {
    const vo = vc + sg * (hw - 1.4), vi = vc + sg * (hw - 3.2), yb = yE + rise * (1.4 / hw) - 0.1;
    K.dormer(uc + du, vo, vi, yb, yb + 1.3, 1.3, W, K.slate);
  }
  const top = Math.max(K.top, yE + rise + 1.5);
  for (const uu of [u0 + 4.2, u1 - 4.2]) for (const dv of [-1.6, 1.6]) K.chim(uu, vc + dv, yE + 0.6, top, 0.55, 0.75, [226, 222, 214]);
  K.chim(uc, vc, yE + rise - 0.5, top - 0.3, 0.8, 0.9, [226, 222, 214]);
  ctx.collisionTop = yE;
}

// every builder falls back to the generic extrusion if anything goes wrong
const safe = fn => ({
  build(ctx) {
    const n = ctx.S.n, ni = ctx.S.ni;
    try { fn(ctx); } catch (e) {
      console.warn('oldyard', ctx.name, e);
      try { if (ctx.S.n >= n) { ctx.S.n = n; if (ni !== undefined) ctx.S.ni = ni; } } catch (e2) { /* keep going */ }
      const ye = typeof ctx.yEave === 'number' ? ctx.yEave : ctx.g + Math.max(3, (ctx.top || 10) - (ctx.rise || 0));
      ctx.walls(ctx.rings[0], ctx.y0, ye, ctx.wc, { style: ctx.style, fh: ctx.fh });
      ctx.roofOver(ctx.rings, ctx.shape, ctx.rise, ye, ctx.rc);
    }
  },
});

export default {
  'Massachusetts Hall': safe(massHall),
  'Harvard Hall': safe(harvardHall),
  'Hollis Hall': safe(hollisStoughton),
  'Stoughton Hall': safe(hollisStoughton),
  'Holworthy Hall': safe(holworthy),
  'Holden Chapel': safe(holden),
  'University Hall': safe(universityHall),
};
