// Trees: generated 3D trunk + branch skeletons carrying photo-textured leaf-cluster cards, in three LODs.
// Self-contained: own shaders, textures (public/tex/trees/, built by tools/tree_textures.py) and instance buffers.
//
//   const trees = createTrees(gl, { base: 'tex/trees/', quality: 1 });
//   trees.setInstances({ x, y, z, h, r, g, seed });   // typed arrays, one entry per tree (seed 0..1 optional)
//   trees.setSeason(2);                                // 0 bare, 1 spring, 2 summer, 3 autumn colour, 4 late autumn
//   trees.setQuality(q);                               // 0 phone, 1 laptop, 2 desktop: LOD distances
//   trees.drawShadow({ VP, eye, center, radius, env });    // inside the shadow-map pass (depth only)
//   trees.draw({ VP, cam, dir, fov, env, shadow: { tex, VP, eye, strength } });   // in the opaque pass
//   trees.ready() / trees.loading (Promise) / trees.stats { drawCalls, triangles, trees: [lod0, lod1, lod2], ... }
//
// VP matrices are camera-relative (positions minus `cam` / `eye`), exactly as in src/gl.js. `env` is the object
// from src/env.js (sun, sunLight, skyAmb, groundAmb, fog, fogD, night, time, snow, wet). Lighting, fog (with the
// sun-tinted aerial perspective) and ACES match the world shader. Texture units 6-10 are ours and are re-bound on
// every draw; units 0-5 are never touched. LODs: 0 full skeleton + ~400 cards (< 110 m at quality 1),
// 1 scaffold limbs + ~75 merged cards (< 320 m), 2 trunk + ~17 cards (to the draw distance), dithered cross-fades.

// ------------------------------------------------------------------ small math
function mulberry(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sstep = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------ species
// world-file species codes: 0 unknown broadleaf, 1 conifer, 2 maple, 3 oak, 4 linden, 5 honey locust, 6 ginkgo,
// 7 elm, 8 flowering, 9 plane, 10 birch.  Archetypes are the crown shapes we generate.
const A = { ELM: 0, MAPLE: 1, OAK: 2, LINDEN: 3, LOCUST: 4, CONIFER: 5 };
const VARIANTS = [3, 3, 2, 2, 2, 2];
// atlas tiles (tools/tree_textures.py TILES): [spray, spray 2, mass]
const LEAF = { elm: [0, 1, 2], maple: [3, 3, 4], oak: [5, 5, 6], linden: [7, 7, 8], locust: [9, 9, 10], conifer: [11, 11, 12] };
// tiles 13-14 are bare winter twigs and 15 spring blossom (chosen in LEAF_VS)
// species -> [archetype, leaf set, bark index]
const SPEC = {
  1: [A.CONIFER, 'conifer', 5], 2: [A.MAPLE, 'maple', 1], 3: [A.OAK, 'oak', 2], 4: [A.LINDEN, 'linden', 3], 5: [A.LOCUST, 'locust', 4],
  6: [A.LINDEN, 'linden', 3], 7: [A.ELM, 'elm', 0], 8: [A.MAPLE, 'elm', 1], 9: [A.OAK, 'maple', 6], 10: [A.LINDEN, 'elm', 7],
};
// unidentified broadleaf crowns (most of Harvard's own trees): mostly elms and oaks when tall, maples and lindens when not
function resolveUnknown(h, s) {
  if (h > 17) return s < 0.6 ? 7 : s < 0.78 ? 3 : s < 0.9 ? 2 : 4;
  return s < 0.3 ? 2 : s < 0.5 ? 7 : s < 0.68 ? 4 : s < 0.84 ? 3 : 5;
}

// envelope of each archetype in template units (height 1): returns normalised radial depth e (0 axis .. 1 surface)
const ENV = [
  { // elm: vase rising from a high fork into a wide umbrella
    y0: 0.36, y1: 1.0, R: 0.5, cy: 0.8,
    rad: y => y < 0.36 ? 0 : y < 0.8 ? 0.12 + 0.38 * Math.pow((y - 0.36) / 0.44, 0.6) : 0.5 * Math.sqrt(Math.max(0, 1 - ((y - 0.8) / 0.2) ** 2)),
  },
  { y0: 0.24, y1: 1.0, R: 0.42, cy: 0.62, rad: y => 0.42 * Math.sqrt(Math.max(0, 1 - ((y - 0.62) / 0.38) ** 2)) },          // maple: round
  { y0: 0.26, y1: 1.0, R: 0.5, cy: 0.6, rad: y => 0.5 * Math.pow(Math.max(0, 1 - Math.abs((y - 0.6) / (y < 0.6 ? 0.34 : 0.4)) ** 2.2), 0.5) }, // oak: broad
  { y0: 0.18, y1: 1.0, R: 0.36, cy: 0.5, rad: y => 0.36 * Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow((y - 0.18) / 0.82, 0.75))), 0.8) }, // linden: ovoid
  { y0: 0.32, y1: 1.0, R: 0.46, cy: 0.66, rad: y => 0.46 * Math.sqrt(Math.max(0, 1 - ((y - 0.66) / 0.34) ** 2)) },          // locust: open dome
  { y0: 0.06, y1: 1.0, R: 0.26, cy: 0.4, rad: y => y < 0.06 ? 0 : 0.26 * Math.pow(1 - (y - 0.06) / 0.94, 0.95) },          // conifer: cone
];
const radialE = (env, p) => { const R = env.rad(p[1]); return R > 1e-3 ? Math.hypot(p[0], p[2]) / R : 2; };

// ------------------------------------------------------------------ skeleton generation (space colonisation)
const STEP = 0.022;

function genSkeleton(arch, variant) {
  const rnd = mulberry(1013 + arch * 97 + variant * 7919);
  const env = ENV[arch];
  const P = [], par = [], grow = [];   // node positions, parent index, may this node sprout new growth
  const add = (p, parent, g = true) => { P.push(p); par.push(parent); grow.push(g); return P.length - 1; };
  const chain = (from, dir, len, bend, wobble = 0.05, g = true) => {
    let i = from, d = norm(dir); const n = Math.max(2, Math.round(len / STEP));
    for (let k = 0; k < n; k++) {
      d = norm(bend(d, k / n));
      d = norm([d[0] + (rnd() - 0.5) * wobble, d[1] + (rnd() - 0.5) * wobble * 0.5, d[2] + (rnd() - 0.5) * wobble]);
      const q = P[i]; i = add([q[0] + d[0] * STEP, q[1] + d[1] * STEP, q[2] + d[2] * STEP], i, g);
    }
    return i;
  };
  const outward = (k, amt) => d => { const h = Math.hypot(d[0], d[2]) || 1e-6; return [d[0] + d[0] / h * amt, d[1], d[2] + d[2] / h * amt]; };
  const lean = [(rnd() - 0.5) * 0.08, 1, (rnd() - 0.5) * 0.08];
  const root = add([0, 0, 0], -1, false);
  const az0 = rnd() * Math.PI * 2;
  let nAttr = 800, di = 0.2, dk = 0.045;
  const spokes = (n, base, fromVert, len, bendAmt, wob = 0.05, jitterY = 0) => {
    for (let k = 0; k < n; k++) {
      const az = az0 + (k + (rnd() - 0.5) * 0.5) / n * Math.PI * 2, th = fromVert * (0.85 + rnd() * 0.3);
      let s = base;
      if (jitterY) { const q = P[base]; s = add([q[0], q[1] + (rnd() - 0.2) * jitterY, q[2]], base, false); }
      const end = chain(s, [Math.sin(th) * Math.cos(az), Math.cos(th), Math.sin(th) * Math.sin(az)], len * (0.85 + rnd() * 0.3), outward(k, bendAmt), wob);
      if (arch === A.ELM || arch === A.MAPLE) {   // the scaffold forks again two thirds of the way up
        let j = end; for (let m = 0; m < Math.round(len * 0.35 / STEP); m++) j = par[j];
        const q = P[j], dd = norm([q[0] - P[par[j]][0], q[1] - P[par[j]][1], q[2] - P[par[j]][2]]);
        const side = norm(cross(dd, [0, 1, 0]));
        const sgn = rnd() < 0.5 ? -1 : 1;
        chain(j, [dd[0] + side[0] * 0.6 * sgn, dd[1], dd[2] + side[2] * 0.6 * sgn], len * 0.4, outward(k, bendAmt * 1.2), wob);
      }
    }
  };
  if (arch === A.ELM) {
    const fork = 0.34 + rnd() * 0.08;   // Yard elms are limbed up high over the paths
    const top = chain(root, lean, fork, (d, t) => [d[0] + Math.sin(t * 7 + az0) * 0.012, d[1], d[2] + Math.cos(t * 5 + az0) * 0.012], 0.03, false);
    // two or three first forks, each splitting again: the classic American-elm vase
    const n1 = 2 + (rnd() < 0.5 ? 1 : 0);
    for (let k = 0; k < n1; k++) {
      const az = az0 + k / n1 * Math.PI * 2 + (rnd() - 0.5) * 0.4, th = 0.42 + rnd() * 0.14;
      const mid = chain(top, [Math.sin(th) * Math.cos(az), Math.cos(th), Math.sin(th) * Math.sin(az)], 0.08 + rnd() * 0.06, d => d, 0.04, false);
      for (let m = 0; m < 2; m++) {
        const a2 = az + (m - 0.5) * (0.9 + rnd() * 0.4), t2 = 0.36 + rnd() * 0.18;
        // leaders rise in a V and arch outward near the top
        chain(mid, [Math.sin(t2) * Math.cos(a2), Math.cos(t2), Math.sin(t2) * Math.sin(a2)], 0.46 + rnd() * 0.08,
          (d, t) => { const h = Math.hypot(d[0], d[2]) || 1e-6, k = 0.035 * t; return [d[0] + d[0] / h * k, d[1] - 0.025 * t, d[2] + d[2] / h * k]; }, 0.04);
      }
    }
    nAttr = 1000; di = 0.42;
  } else if (arch === A.MAPLE) {
    const fork = 0.24 + rnd() * 0.08;
    const top = chain(root, lean, fork, (d, t) => [d[0] + Math.sin(t * 7 + az0) * 0.012, d[1], d[2] + Math.cos(t * 5 + az0) * 0.012], 0.03, false);
    spokes(3 + Math.floor(rnd() * 2), top, 0.6, 0.32, 0.03, 0.06, 0.05);
    chain(top, [0, 1, 0], 0.4, d => d, 0.08);
    nAttr = 900; di = 0.34;
  } else if (arch === A.OAK) {
    const fork = 0.22 + rnd() * 0.08;
    const top = chain(root, lean, fork, d => d, 0.05, false);
    spokes(4 + Math.floor(rnd() * 2), top, 0.95, 0.4, 0.02, 0.22, 0.1);
    chain(top, [0, 1, 0], 0.32, d => d, 0.15);
    nAttr = 900; di = 0.4;
  } else if (arch === A.LINDEN) {
    const leader = chain(root, lean, 0.94, d => d, 0.025, false);
    for (let i = leader, k = 0; i > 0; i = par[i], k++) {
      const y = P[i][1];
      if (y < 0.2 || y > 0.86 || k % 4) continue;
      const az = az0 + k * 2.4, th = 0.9 + rnd() * 0.3, L = ENV[3].rad(y) * (0.9 + rnd() * 0.3);
      chain(i, [Math.sin(th) * Math.cos(az), Math.cos(th), Math.sin(th) * Math.sin(az)], L, (d, t) => [d[0], d[1] - 0.04 * t, d[2]], 0.08);
    }
    for (let i = leader; i > 0; i = par[i]) grow[i] = P[i][1] > 0.25;
    nAttr = 800; di = 0.3;
  } else if (arch === A.LOCUST) {
    const fork = 0.3 + rnd() * 0.06;
    const top = chain(root, [lean[0] * 2, 1, lean[2] * 2], fork, d => d, 0.06, false);
    spokes(3, top, 0.7, 0.36, 0.04, 0.16);
    nAttr = 550; di = 0.4; dk = 0.06;
  } else {   // conifer: leader with whorls of near-horizontal branches; no colonisation
    const leader = chain(root, lean, 0.98, d => d, 0.01, false);
    for (let i = leader, k = 0; i > 0; i = par[i], k++) {
      const y = P[i][1];
      if (y < 0.07 || k % 3) continue;
      const nb = 5, L = ENV[5].rad(y) * (0.85 + rnd() * 0.25);
      for (let b = 0; b < nb; b++) {
        const az = az0 + (b + k * 0.37) / nb * Math.PI * 2 + (rnd() - 0.5) * 0.4;
        if (L > 0.02) chain(i, [Math.cos(az), 0.15 - y * 0.2, Math.sin(az)], L, (d, t) => [d[0], d[1] - 0.05 * t, d[2]], 0.05, false);
      }
    }
    nAttr = 0;
  }

  // attractors: inside the envelope, weighted to its outer shell (that is where the leaves are)
  const ax = [], ay = [], az = [];
  for (let tries = 0; ax.length < nAttr && tries < nAttr * 40; tries++) {
    const y = env.y0 + rnd() * (env.y1 - env.y0), R = env.rad(y);
    if (R < 0.01) continue;
    const a = rnd() * Math.PI * 2, e = Math.sqrt(rnd());
    const shell = arch === A.ELM ? 0.55 : arch === A.LINDEN ? 0.2 : 0.35;
    if (e < shell && !(arch === A.ELM && y > 0.86)) continue;
    // ragged outline: lumps in the crown surface
    const lump = 0.82 + 0.18 * Math.sin(a * 3 + y * 11 + variant) * Math.sin(a * 2 - y * 7);
    if (e > lump) continue;
    ax.push(Math.cos(a) * R * e); ay.push(y); az.push(Math.sin(a) * R * e);
  }
  const nA = ax.length, alive = new Uint8Array(nA).fill(1), near = new Int32Array(nA).fill(-1), nd = new Float32Array(nA).fill(1e9);
  const test = (from, to) => {
    for (let a = 0; a < nA; a++) {
      if (!alive[a]) continue;
      for (let i = from; i < to; i++) {
        if (!grow[i]) continue;
        const p = P[i], d = Math.hypot(ax[a] - p[0], ay[a] - p[1], az[a] - p[2]);
        if (d < dk) { alive[a] = 0; break; }
        if (d < nd[a]) { nd[a] = d; near[a] = i; }
      }
    }
  };
  test(0, P.length);
  const kids = new Uint8Array(20000);
  for (let it = 0; it < 140 && nA; it++) {
    const acc = new Map();
    for (let a = 0; a < nA; a++) {
      if (!alive[a] || nd[a] > di || near[a] < 0) continue;
      const p = P[near[a]], dx = ax[a] - p[0], dy = ay[a] - p[1], dz = az[a] - p[2], l = Math.hypot(dx, dy, dz) || 1;
      const v = acc.get(near[a]) || [0, 0, 0, 0];
      v[0] += dx / l; v[1] += dy / l; v[2] += dz / l; v[3]++;
      acc.set(near[a], v);
    }
    const from = P.length;
    for (const [i, v] of acc) {
      if (kids[i] >= 3 || P.length >= 19000) continue;
      let d = norm(v);
      // tropism: elms and lindens droop at the tips, oaks wander sideways, maples reach up
      const trop = arch === A.ELM ? -0.12 : arch === A.LINDEN ? -0.06 : arch === A.MAPLE ? 0.08 : arch === A.OAK ? -0.02 : 0;
      d = norm([d[0] + (rnd() - 0.5) * 0.25, d[1] + trop, d[2] + (rnd() - 0.5) * 0.25]);
      const p = P[i];
      add([p[0] + d[0] * STEP, p[1] + d[1] * STEP, p[2] + d[2] * STEP], i, true);
      kids[i]++;
    }
    if (P.length === from) break;
    test(from, P.length);
  }
  // smooth the zig-zag out of the colonised growth
  const n = P.length;
  const child = new Int32Array(n).fill(-1);
  for (let i = 1; i < n; i++) if (child[par[i]] < 0) child[par[i]] = i;
  for (let pass = 0; pass < 2; pass++) {
    const Q = P.map(p => p.slice());
    for (let i = 1; i < n; i++) {
      if (child[i] < 0 || !grow[i]) continue;
      const a = P[par[i]], b = P[child[i]];
      for (let k = 0; k < 3; k++) Q[i][k] = P[i][k] * 0.5 + (a[k] + b[k]) * 0.25;
    }
    for (let i = 0; i < n; i++) P[i] = Q[i];
  }
  // pipe-model radii, children always come after their parent
  const r = new Float32Array(n), acc = new Float32Array(n), nk = new Uint16Array(n);
  for (let i = n - 1; i >= 0; i--) {
    r[i] = nk[i] ? Math.pow(acc[i], 1 / 2.4) : 1;
    if (i > 0) { acc[par[i]] += Math.pow(r[i], 2.4); nk[par[i]]++; }
  }
  const trunkR = [0.018, 0.019, 0.024, 0.017, 0.016, 0.019][arch];
  const k = trunkR / r[0];
  for (let i = 0; i < n; i++) r[i] *= k;
  // a little flare at the root
  for (let i = 0; i < n; i++) if (P[i][1] < 0.06 && !grow[i]) r[i] *= 1 + 0.9 * (1 - P[i][1] / 0.06) ** 2.5;
  return { P, par, r, env, arch, n };
}

// ------------------------------------------------------------------ meshes
// bark vertex: pos3 nrm3 axis3 | u, v(len) | radius, flex, ao  -> 14 floats
const BV = 14;
// leaf vertex: centre3 | corner2 | size, rnd, ao, kind | outward3, flex -> 13 floats
const LV = 13;
const flexAt = (p, env) => Math.pow(Math.min(Math.max((p[1] - 0.12) / 0.88, 0), 1), 2) * (1 + 0.8 * Math.hypot(p[0], p[2]) / env.R);

function barkMesh(sk, minR, sidesFor, segMax = 0.06) {
  const { P, par, r, env } = sk, n = P.length;
  // chains: follow the thickest child; other children start new chains
  const kids = Array.from({ length: n }, () => []);
  for (let i = 1; i < n; i++) kids[par[i]].push(i);
  for (const k of kids) k.sort((a, b) => r[b] - r[a]);
  const V = [], I = [];
  const starts = [0];
  while (starts.length) {
    const s = starts.pop();
    const ch = [s === 0 ? 0 : par[s], s];
    if (s === 0) ch.pop();
    let i = s;
    while (kids[i].length) { for (let q = 1; q < kids[i].length; q++) starts.push(kids[i][q]); i = kids[i][0]; ch.push(i); }
    if (r[ch[Math.min(1, ch.length - 1)]] < minR || ch.length < 2) continue;
    // cut the chain where it gets thinner than minR; keep a ring only where the limb bends, tapers or runs long
    let end = ch.length; while (end > 2 && r[ch[end - 1]] < minR * 0.7) end--;
    const pts = [ch[0]];
    for (let q = 1; q < end - 1; q++) {
      const a = P[pts[pts.length - 1]], b = P[ch[q]], c = P[ch[q + 1]];
      const d1 = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]), d2 = norm([c[0] - b[0], c[1] - b[1], c[2] - b[2]]);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (len >= segMax || d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2] < 0.985 || r[ch[q]] < r[pts[pts.length - 1]] * 0.8) pts.push(ch[q]);
    }
    pts.push(ch[end - 1]);
    if (pts.length < 2) continue;
    const sides = sidesFor(r[pts[0]]);
    // parallel-transport frames
    let tan = norm([P[pts[1]][0] - P[pts[0]][0], P[pts[1]][1] - P[pts[0]][1], P[pts[1]][2] - P[pts[0]][2]]);
    let nrm = norm(cross(tan, Math.abs(tan[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    let vlen = 0;
    const base = V.length / BV;
    for (let q = 0; q < pts.length; q++) {
      const p = P[pts[q]];
      const a = P[pts[Math.max(q - 1, 0)]], b = P[pts[Math.min(q + 1, pts.length - 1)]];
      const t2 = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      // rotate the frame to the new tangent
      const ax = cross(tan, t2), s = Math.hypot(...ax);
      if (s > 1e-5) { const c = tan[0] * t2[0] + tan[1] * t2[1] + tan[2] * t2[2], k = norm(ax), ang = Math.atan2(s, c);
        const cs = Math.cos(ang), sn = Math.sin(ang), kd = k[0] * nrm[0] + k[1] * nrm[1] + k[2] * nrm[2], kx = cross(k, nrm);
        nrm = norm([nrm[0] * cs + kx[0] * sn + k[0] * kd * (1 - cs), nrm[1] * cs + kx[1] * sn + k[1] * kd * (1 - cs), nrm[2] * cs + kx[2] * sn + k[2] * kd * (1 - cs)]); }
      tan = t2;
      const bin = cross(tan, nrm);
      if (q > 0) { const pp = P[pts[q - 1]]; vlen += Math.hypot(p[0] - pp[0], p[1] - pp[1], p[2] - pp[2]); }
      const rad = q === pts.length - 1 ? r[pts[q]] * 0.4 : r[pts[q]];
      const e = radialE(env, p), ao = p[1] < env.y0 ? 1 : 0.55 + 0.45 * sstep(0.4, 1.1, e);
      const fx = flexAt(p, env);
      for (let k2 = 0; k2 <= sides; k2++) {
        const ang = k2 / sides * Math.PI * 2, c = Math.cos(ang), sn = Math.sin(ang);
        const nn = [nrm[0] * c + bin[0] * sn, nrm[1] * c + bin[1] * sn, nrm[2] * c + bin[2] * sn];
        V.push(p[0] + nn[0] * rad, p[1] + nn[1] * rad, p[2] + nn[2] * rad, nn[0], nn[1], nn[2], tan[0], tan[1], tan[2], k2 / sides, vlen, rad, fx, ao);
      }
    }
    for (let q = 0; q < pts.length - 1; q++) for (let k2 = 0; k2 < sides; k2++) {
      const a = base + q * (sides + 1) + k2, b = a + 1, c = a + sides + 1, d = c + 1;
      I.push(a, b, c, b, d, c);
    }
  }
  return { v: new Float32Array(V), i: new Uint32Array(I) };
}

function cardsFor(sk, count, sizeBase, rnd) {
  const { P, par, r, env, arch, n } = sk;
  const isKid = new Uint8Array(n);
  for (let i = 1; i < n; i++) isKid[par[i]] = 1;
  const cand = [];
  const thin = arch === A.CONIFER ? 0.006 : 0.0035;
  for (let i = 0; i < n; i++) {
    const p = P[i];
    if (p[1] < env.y0 - 0.02) continue;
    if (!isKid[i] || r[i] < thin) cand.push(i);
  }
  // shuffle, then thin out to a minimum spacing
  for (let i = cand.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [cand[i], cand[j]] = [cand[j], cand[i]]; }
  const out = [];
  const minD = sizeBase * (arch === A.LOCUST ? 0.45 : 0.32);
  const grid = new Map(), key = (x, y, z) => `${Math.floor(x / minD)},${Math.floor(y / minD)},${Math.floor(z / minD)}`;
  const far = p => {
    const gx = Math.floor(p[0] / minD), gy = Math.floor(p[1] / minD), gz = Math.floor(p[2] / minD);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      const L = grid.get(`${gx + a},${gy + b},${gz + c}`); if (!L) continue;
      for (const q of L) if (Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < minD) return false;
    }
    return true;
  };
  for (let pass = 0; pass < 3 && out.length < count; pass++) {
    for (const i of cand) {
      if (out.length >= count) break;
      const j = 0.02 * (pass + 1);
      const p = [P[i][0] + (rnd() - 0.5) * j, P[i][1] + (rnd() - 0.5) * j, P[i][2] + (rnd() - 0.5) * j];
      if (!far(p)) continue;
      const k = key(...p); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p);
      out.push(card(sk, p, sizeBase * (0.8 + rnd() * 0.45), rnd(), 0));
    }
  }
  // interior mass cards keep the crown from looking hollow
  const nIn = Math.round(count * ({ [A.ELM]: 0.06, [A.LOCUST]: 0.04 }[arch] ?? 0.12));
  for (let k = 0, tries = 0; k < nIn && tries < 5000; tries++) {
    const i = Math.floor(rnd() * n), p = P[i], e = radialE(env, p);
    if (p[1] < env.y0 + 0.05 || e < 0.25 || e > 0.75 || r[i] > 0.01) continue;
    out.push(card(sk, p, sizeBase * 1.5, rnd(), 1)); k++;
  }
  return out;
}

function card(sk, p, size, rr, kind) {
  const env = sk.env;
  const e = radialE(env, p), R = env.rad(p[1]) || env.R;
  const yt = (p[1] - env.y0) / (env.y1 - env.y0);
  let ao = (0.42 + 0.58 * sstep(0.35, 1.0, e)) * (0.72 + 0.28 * Math.min(Math.max(yt, 0), 1));
  if (kind === 1) ao *= 0.75;
  // outward: from the crown's core toward this card, leaning up at the top of the crown
  const ce = [p[0] / (R * R + 0.01), (p[1] - env.cy) / ((env.y1 - env.cy) ** 2 + 0.01) * 0.6, p[2] / (R * R + 0.01)];
  return { p, size, rnd: rr, ao, kind, out: norm(ce), flex: flexAt(p, env) };
}

// k-means: merge cards into fewer, bigger ones for the distant LODs
function mergeCards(cards, k, rnd, grow) {
  if (cards.length <= k) return cards.map(c => ({ ...c, kind: 1 }));
  const C = []; for (let i = 0; i < k; i++) C.push(cards[Math.floor(rnd() * cards.length)].p.slice());
  const asg = new Int32Array(cards.length);
  for (let it = 0; it < 10; it++) {
    for (let i = 0; i < cards.length; i++) {
      let best = 0, bd = 1e9; const p = cards[i].p;
      for (let j = 0; j < k; j++) { const d = (C[j][0] - p[0]) ** 2 + (C[j][1] - p[1]) ** 2 + (C[j][2] - p[2]) ** 2; if (d < bd) { bd = d; best = j; } }
      asg[i] = best;
    }
    const S = Array.from({ length: k }, () => [0, 0, 0, 0]);
    for (let i = 0; i < cards.length; i++) { const s = S[asg[i]], p = cards[i].p; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++; }
    for (let j = 0; j < k; j++) if (S[j][3]) C[j] = [S[j][0] / S[j][3], S[j][1] / S[j][3], S[j][2] / S[j][3]];
  }
  const out = [];
  for (let j = 0; j < k; j++) {
    let a2 = 0, ao = 0, cnt = 0, spread = 0, o = [0, 0, 0], fl = 0;
    for (let i = 0; i < cards.length; i++) if (asg[i] === j) {
      const c = cards[i]; a2 += c.size * c.size; ao += c.ao; cnt++; fl += c.flex;
      spread = Math.max(spread, Math.hypot(c.p[0] - C[j][0], c.p[1] - C[j][1], c.p[2] - C[j][2]) + c.size * 0.4);
      o[0] += c.out[0]; o[1] += c.out[1]; o[2] += c.out[2];
    }
    if (!cnt) continue;
    // nudge the merged card outward so the simplified crown keeps the full crown's silhouette
    const on = norm(o), pc = [C[j][0] + on[0] * spread * 0.25, C[j][1] + on[1] * spread * 0.25, C[j][2] + on[2] * spread * 0.25];
    out.push({ p: pc, size: Math.max(Math.sqrt(a2) * 0.7 * grow, spread * 1.9), rnd: rnd(), ao: ao / cnt, kind: 1, out: on, flex: fl / cnt });
  }
  return out;
}

function leafMesh(cards) {
  const V = new Float32Array(cards.length * 4 * LV), I = new Uint32Array(cards.length * 6);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  cards.forEach((c, n) => {
    for (let k = 0; k < 4; k++) {
      const o = (n * 4 + k) * LV;
      V.set([c.p[0], c.p[1], c.p[2], corners[k][0], corners[k][1], c.size, c.rnd, c.ao, c.kind, c.out[0], c.out[1], c.out[2], c.flex], o);
    }
    I.set([n * 4, n * 4 + 1, n * 4 + 2, n * 4, n * 4 + 2, n * 4 + 3], n * 6);
  });
  return { v: V, i: I };
}

// card counts per archetype and LOD; quality scales LOD 0
const CARDS = [[420, 80, 18], [380, 80, 18], [360, 80, 18], [340, 70, 16], [240, 60, 14], [300, 70, 16]];
const CARD_SIZE = [0.085, 0.08, 0.085, 0.08, 0.1, 0.07];

function buildTemplate(arch, variant, quality) {
  const sk = genSkeleton(arch, variant);
  const rnd = mulberry(77 + arch * 13 + variant * 101);
  const q = [0.6, 1, 1.25][quality] ?? 1;
  const c0 = cardsFor(sk, Math.round(CARDS[arch][0] * q), CARD_SIZE[arch], rnd);
  const c1 = mergeCards(c0, CARDS[arch][1], rnd, 1.0);
  const c2 = mergeCards(c0, CARDS[arch][2], rnd, 1.05);
  // branch LODs by thickness relative to the finest twig: LOD 0 keeps limbs that carry about ten tips (the cards hide
  // the rest), winter keeps nearly everything, LOD 1 only scaffold limbs, LOD 2 the trunk
  let tip = 1e9; for (let i = 0; i < sk.n; i++) tip = Math.min(tip, sk.r[i]);
  let trunk = sk.r[0]; for (let i = 0; i < sk.n; i++) if (sk.P[i][1] > 0.1) { trunk = sk.r[i]; break; }   // above the root flare
  const sides0 = rr => rr > trunk * 0.5 ? 10 : rr > trunk * 0.2 ? 7 : rr > tip * 6 ? 5 : 3;
  // the crown radius the leaves actually reach: instances are scaled so this matches the LiDAR crown radius
  const ext = c0.map(c => Math.hypot(c.p[0], c.p[2]) + c.size * 0.35).sort((a, b) => a - b);
  const R = ext[Math.floor(ext.length * 0.95)] || sk.env.R;
  return {
    arch, variant, env: sk.env, R,
    bark: [barkMesh(sk, tip * (arch === A.CONIFER ? 1.0 : 2.6), sides0, 0.08),
      barkMesh(sk, Math.min(Math.max(tip * 10, trunk * 0.22), trunk * 0.45), rr => rr > trunk * 0.5 ? 6 : 4, 0.2),
      barkMesh(sk, trunk * 0.75, () => 4, 2)],
    // winter shows the finer twigs too at LOD 0
    barkBare: barkMesh(sk, tip * 1.2, sides0, 0.08),
    leaves: [leafMesh(c0), leafMesh(c1), leafMesh(c2)],
  };
}

// ------------------------------------------------------------------ shaders
const HEAD = `#version 300 es
precision highp float;
uniform mat4 uVP; uniform vec3 uCam; uniform vec3 uLodCam; uniform float uTime; uniform vec2 uWind;
uniform vec4 uLod;   // fade-in distance, fade-out distance, fade-in band, fade-out band
`;
const VSC = HEAD + `
layout(location=0) in vec4 iA;   // x, y, z, height
layout(location=1) in vec4 iB;   // horizontal scale, yaw, seed, colour species
layout(location=2) in vec4 iC;   // spray tile, spray tile 2, mass tile, bark kind
vec3 scl(){ return vec3(iB.x, iA.w, iB.x); }
vec3 rotY(vec3 p){ float c = cos(iB.y), s = sin(iB.y); return vec3(p.x*c + p.z*s, p.y, -p.x*s + p.z*c); }
vec3 sway(vec3 pT, float flex){
  float ph = iB.z * 6.283, t = uTime;
  float s = sin(t*0.83 + ph + pT.y*1.1)*0.65 + sin(t*1.93 + ph*1.7 + pT.x*3.0)*0.25 + sin(t*0.31 + ph)*0.35;
  return vec3(uWind.x, 0.0, uWind.y) * s * flex * iA.w * 0.011;
}
vec2 lodFade(){
  float d = distance(iA.xz, uLodCam.xz);
  return vec2(smoothstep(uLod.x - uLod.z, uLod.x, d), 1.0 - smoothstep(uLod.y - uLod.w, uLod.y, d));
}`;

const LIGHT = `
uniform vec3 uSun; uniform vec3 uSunCol; uniform vec3 uSky; uniform vec3 uGround; uniform vec3 uFog;
uniform float uFogD; uniform float uSnow; uniform float uWet; uniform float uNight;
uniform highp sampler2DShadow uShadow; uniform mat4 uShadowVP; uniform vec3 uShadowEye; uniform float uShadowOn;
float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
vec3 aces(vec3 x){ x *= 1.08; return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14), 0.0, 1.0); }
float shadowAt(vec3 pos, float bias){
  if (uShadowOn <= 0.0) return 1.0;
  vec4 q = uShadowVP * vec4(pos - uShadowEye, 1.0);
  vec3 p = q.xyz / q.w * 0.5 + 0.5;
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  vec2 t = 1.0 / vec2(textureSize(uShadow, 0));
  float s = 0.0;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) s += texture(uShadow, vec3(p.xy + vec2(i, j) * t * 1.2, p.z - bias));
  s /= 9.0;
  vec2 e = min(p.xy, 1.0 - p.xy);
  return mix(1.0, s, uShadowOn * smoothstep(0.0, 0.08, min(e.x, e.y)));
}
vec3 fogged(vec3 lit, vec3 rel){
  float d = length(rel);
  float f = 1.0 - exp(-pow(d*uFogD, 1.6));
  // aerial perspective: haze glows warmer toward the sun (as in src/gl.js)
  vec3 fogC = uFog + uSunCol * 0.22 * pow(max(dot(normalize(rel), uSun), 0.0), 6.0) * (1.0 - uNight);
  return aces(mix(lit, fogC, clamp(f, 0.0, 1.0)));
}
bool lodDiscard(vec2 fade){
  float n = h21(gl_FragCoord.xy);
  return (1.0 - n) > fade.x || n >= fade.y;
}`;

const BARK_VS = VSC + `
layout(location=3) in vec3 aPos; layout(location=4) in vec3 aNrm; layout(location=5) in vec3 aAxis;
layout(location=6) in vec2 aUV; layout(location=7) in vec3 aExtra;   // radius, flex, ao
out vec3 vPos; out vec3 vRel; out vec3 vN; out vec3 vT; out vec2 vUV; out float vAO; flat out vec2 vFade; flat out vec4 vC; flat out float vSpec;
void main(){
  vec3 s = scl();
  vec3 p = iA.xyz + rotY(aPos * s) + sway(aPos, aExtra.y);
  vPos = p; vRel = p - uCam;
  vN = normalize(rotY(aNrm / s)); vT = normalize(rotY(aAxis * s));
  float circ = 6.2832 * aExtra.x * iB.x;
  float wraps = max(1.0, floor(circ / 0.55 + 0.5));
  float lenScale = mix(iB.x, iA.w, abs(aAxis.y));
  float tw = max(circ / wraps, 0.06);     // metres of bark per texture width; the texture is twice as tall
  vUV = vec2(aUV.x * wraps, aUV.y * lenScale / (2.0 * tw));
  vAO = aExtra.z; vFade = lodFade(); vC = iC; vSpec = iB.w;
  gl_Position = uVP * vec4(vRel, 1.0);
}`;

const BARK_FS = HEAD + LIGHT + `
in vec3 vPos; in vec3 vRel; in vec3 vN; in vec3 vT; in vec2 vUV; in float vAO; flat in vec2 vFade; flat in vec4 vC; flat in float vSpec;
uniform sampler2D uBark; uniform sampler2D uBarkN; uniform vec3 uBarkTint[8]; uniform float uShadowPass;
out vec4 o;
void main(){
  if (lodDiscard(vFade)) discard;
  if (uShadowPass > 0.5) { o = vec4(1.0); return; }
  vec3 N = normalize(vN), T = normalize(vT - N * dot(vT, N)), B = cross(N, T);
  vec3 tex = texture(uBark, vUV).rgb;
  vec3 nm = texture(uBarkN, vUV).rgb;
  float dist = length(vRel);
  float k = 1.0 - smoothstep(20.0, 80.0, dist);
  vec3 n = normalize(N + (B * (nm.x * 2.0 - 1.0) + T * (nm.y * 2.0 - 1.0)) * 1.1 * k);
  int bk = int(vC.w + 0.5);
  vec3 c = tex * uBarkTint[bk];
  if (bk == 7) {   // birch: chalky white with dark lenticels
    float l = dot(tex, vec3(0.333));
    c = mix(vec3(0.82, 0.8, 0.76), vec3(0.16, 0.15, 0.14), smoothstep(0.18, 0.08, l) * step(0.5, fract(vUV.y * 3.0 + sin(vUV.x * 6.28) * 0.2)) + smoothstep(0.1, 0.05, l) * 0.6);
  }
  float cav = mix(1.0, nm.z * 1.3 + 0.35, k);
  if (uSnow > 0.0) c = mix(c, vec3(0.93, 0.95, 0.98), uSnow * smoothstep(0.55, 0.9, n.y));
  if (uWet > 0.0) c *= 1.0 - 0.35 * uWet;
  float dif = max(dot(n, uSun), 0.0) * shadowAt(vPos + N * 0.08, 0.0012);
  vec3 amb = mix(uGround, uSky, 0.5 + 0.5 * n.y) * vAO * cav;
  vec3 lit = c * (uSunCol * dif * mix(0.75, 1.0, vAO) + amb);
  o = vec4(fogged(lit, vRel), 1.0);
}`;

const LEAF_VS = VSC + `
layout(location=3) in vec3 aCen; layout(location=4) in vec2 aCorner; layout(location=5) in vec4 aCard; layout(location=6) in vec4 aOut;
uniform vec3 uRight; uniform vec3 uUp; uniform vec4 uLeaf[11]; uniform vec4 uFallA[11]; uniform vec4 uFallB[11]; uniform float uSeason;
out vec3 vPos; out vec3 vRel; out vec2 vUV; out vec3 vOut; out vec3 vR; out vec3 vU; out vec3 vCol; out vec4 vFall; out float vAO; out float vMass;
flat out vec2 vFade; flat out float vTwig; out float vSize;
void main(){
  vec3 s = scl();
  int sp = int(iB.w + 0.5);
  float rnd = aCard.y;
  float treeR = fract(iB.z * 7.31);
  // seasons: some cards drop their leaves; bare ones show a twig card instead (or nothing)
  float dens = uLeaf[sp].w, twigD = uFallB[sp].w;
  float twig = 0.0, keep = 1.0;
  if (fract(rnd * 3.7 + treeR) >= dens) { twig = 1.0; if (fract(rnd * 5.3) >= twigD) keep = 0.0; }
  float m = (iA.w * iB.x);
  float size = aCard.x * pow(15.0, 0.3) * pow(m, 0.35) * keep * (twig > 0.5 ? 0.9 : 1.0);
  vec3 c = iA.xyz + rotY(aCen * s) + sway(aCen, aOut.w);
  float t = uTime;
  float flut = sin(t * (2.3 + rnd * 2.0) + rnd * 40.0 + iB.z * 9.0) * 0.07 * (0.4 + aOut.w);
  float roll = rnd * 6.2832 + iB.z * 3.0 + flut;
  float cr = cos(roll), sr = sin(roll);
  vec3 R = uRight * cr + uUp * sr, U = -uRight * sr + uUp * cr;
  vec3 p = c + (R * aCorner.x + U * aCorner.y) * size * 0.5;
  // flutter: corners bob a little in and out of the card plane
  p += cross(R, U) * sin(t * 3.1 + rnd * 17.0 + aCorner.x * 1.7) * 0.03 * size * aOut.w;
  vPos = p; vRel = p - uCam; vSize = size;
  vR = R; vU = U;
  vOut = normalize(rotY(aOut.xyz / s));
  // atlas tile
  float tile = aCard.w > 0.5 ? iC.z : (rnd < 0.5 ? iC.x : iC.y);
  if (twig > 0.5) tile = rnd < 0.5 ? 13.0 : 14.0;
  else if (uSeason > 0.5 && uSeason < 1.5 && sp == 8) tile = 15.0;
  vec2 tc = vec2(mod(tile, 4.0), floor(tile / 4.0));
  vUV = (tc + vec2(aCorner.x * 0.5 + 0.5, 0.5 - aCorner.y * 0.5)) * 0.25;
  // colour: summer tint, autumn palette per tree, small per-card variation
  float v1 = fract(rnd * 13.7 + iB.z * 3.1), v2 = fract(iB.z * 17.3);
  vec3 base = uLeaf[sp].rgb * (0.86 + 0.28 * v1) * (0.92 + 0.16 * v2);
  float fall = uFallA[sp].w * (0.6 + 0.4 * fract(iB.z * 5.7));
  vec3 fc = mix(uFallA[sp].rgb, uFallB[sp].rgb, fract(v1 * 3.0 + v2)) * (0.85 + 0.3 * v1);
  vCol = base; vFall = vec4(fc, fall);
  vAO = aCard.z; vMass = aCard.w; vTwig = twig;
  vFade = lodFade();
  gl_Position = uVP * vec4(vRel, 1.0);
}`;

const LEAF_FS = HEAD + LIGHT + `
in vec3 vPos; in vec3 vRel; in vec2 vUV; in vec3 vOut; in vec3 vR; in vec3 vU; in vec3 vCol; in vec4 vFall; in float vAO; in float vMass;
flat in vec2 vFade; flat in float vTwig; in float vSize;
uniform sampler2D uLeaves; uniform sampler2D uLeavesN; uniform float uShadowPass; uniform float uA2C; uniform vec3 uTwigCol;
out vec4 o;
void main(){
  if (lodDiscard(vFade)) discard;
  // the mip level is clamped so a far card never melts into its tile's square, and coverage is boosted a little as
  // the leaves shrink into the mips (otherwise distant crowns thin out)
  vec2 dx = dFdx(vUV * 2048.0), dy = dFdy(vUV * 2048.0);
  float mip = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
  vec4 tex = textureLod(uLeaves, vUV, min(mip, 4.0));
  float a = tex.a * (1.0 + min(mip, 4.0) * 0.12);
  if (uShadowPass > 0.5) { if (a < 0.5) discard; o = vec4(1.0); return; }
  bool twig = vTwig > 0.5;
  if (uA2C > 0.5) {
    // leaves: crisp, antialiased edges; bare twigs: soft coverage, so a winter crown reads as a fine haze
    a = twig ? min(a * 1.4, 0.85) : (a - 0.5) / max(fwidth(a), 1e-4) + 0.5;
    if (a <= 0.0) discard;
  } else {
    if (a < 0.5 + (h21(gl_FragCoord.xy * 1.37) - 0.5) * 0.3) discard;
    a = 1.0;
  }
  vec3 nm = textureLod(uLeavesN, vUV, max(min(mip, 4.0) - 1.0, 0.0)).rgb;
  vec2 tn = nm.xy * 2.0 - 1.0;
  float tz = sqrt(max(0.0, 1.0 - dot(tn, tn)));
  vec3 V = normalize(-vRel);
  vec3 W = normalize(cross(vR, vU));
  if (dot(W, V) < 0.0) W = -W;
  vec3 leafN = normalize(vR * tn.x + vU * tn.y + W * tz);
  vec3 n = normalize(vOut * (twig ? 1.0 : 0.62) + leafN * (twig ? 0.2 : 0.55) + vec3(0.0, 0.12, 0.0));
  float ao = vAO * mix(1.0, nm.z, twig ? 0.2 : 0.6);
  vec3 c = twig ? tex.rgb * uTwigCol : tex.rgb * vCol;
  // autumn: re-colour from the leaf's own luminance
  if (!twig && vFall.w > 0.0) c = mix(c, vFall.rgb * dot(tex.rgb, vec3(0.3, 0.59, 0.11)) * 2.4, vFall.w);
  if (uSnow > 0.0) c = mix(c, vec3(0.9, 0.92, 0.95), uSnow * (twig ? 0.35 : 0.2) * smoothstep(0.2, 0.8, n.y));
  // light: wrapped diffuse, shadows (sampled a little toward the sun: cards face the camera, not the sun),
  // light through the leaves when looking toward the sun, a faint waxy sheen
  float ndl = dot(n, uSun);
  float sh = shadowAt(vPos + uSun * (0.35 + 0.25 * vSize), 0.0025);
  float wrap = clamp((ndl + 0.45) / 1.45, 0.0, 1.0);
  float self = mix(0.45, 1.0, smoothstep(0.35, 1.0, ao));
  vec3 direct = uSunCol * wrap * sh * self;
  float back = pow(clamp(dot(-V, uSun), 0.0, 1.0), 4.0);
  vec3 trans = uSunCol * c * vec3(0.95, 1.15, 0.5) * back * (twig ? 0.0 : 1.0) * sh * (0.35 + 0.65 * self) * 0.75;
  vec3 amb = mix(uGround, uSky, 0.55 + 0.45 * n.y) * (0.2 + 0.95 * ao);
  vec3 H = normalize(uSun + V);
  float spec = pow(max(dot(leafN, H), 0.0), 28.0) * 0.07 * sh * (twig ? 0.0 : 1.0);
  if (uWet > 0.0) { c *= 1.0 - 0.25 * uWet; spec *= 2.5; }
  vec3 lit = c * (direct + amb) + trans + uSunCol * spec;
  o = vec4(fogged(lit, vRel), clamp(a, 0.0, 1.0));
}`;

function compile(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('trees shader: ' + gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('trees program: ' + gl.getProgramInfoLog(p));
  const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, ''); u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}

// ------------------------------------------------------------------ seasons
const hex = h => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
// summer tints multiply the photographed leaf (already a mid green)
const SUMMER = { 0: [0.78, 0.88, 0.92], 1: [1, 1, 1], 2: [0.78, 0.9, 0.92], 3: [0.72, 0.83, 0.88], 4: [0.86, 0.95, 0.85], 5: [0.95, 0.98, 0.8],
  6: [0.95, 1.0, 0.8], 7: [0.74, 0.86, 0.95], 8: [0.86, 0.95, 0.86], 9: [0.8, 0.9, 0.84], 10: [0.92, 0.98, 0.84] };
// autumn colours (absolute, the shader multiplies by the leaf texture, which is ~0.35 grey-green)
const FALL = { 0: ['#d09a40', '#b0602c'], 1: ['#ffffff', '#ffffff'], 2: ['#e8502c', '#f0a030'], 3: ['#a0603a', '#8a4a2c'], 4: ['#e8c850', '#d8b840'],
  5: ['#f2d84a', '#e8c440'], 6: ['#fbe040', '#f0d030'], 7: ['#d8b44a', '#b8903c'], 8: ['#e86040', '#d84a38'], 9: ['#c0a060', '#a88850'], 10: ['#f0d050', '#e0c048'] };
const BARK_TINT = [[1.25, 1.24, 1.2], [0.92, 0.9, 0.88], [0.78, 0.74, 0.7], [0.88, 0.84, 0.8], [0.62, 0.58, 0.55], [0.95, 0.78, 0.66], [0.95, 0.92, 0.85], [1, 1, 1]];

function seasonUniforms(season) {
  const leaf = new Float32Array(44), fa = new Float32Array(44), fb = new Float32Array(44);
  for (let g = 0; g <= 10; g++) {
    const conifer = g === 1;
    let tint = SUMMER[g], dens = 1, fall = 0, twig = 0;
    let fA = hex(FALL[g][0]), fB = hex(FALL[g][1]);
    if (!conifer) {
      if (season === 0) { dens = 0; twig = 0.8; }
      else if (season === 1) { tint = tint.map((v, i) => v * [1.12, 1.2, 0.85][i]); dens = 0.8; twig = 0.5; }
      else if (season === 3) { fall = 1; dens = 0.95; twig = 0.6; }
      else if (season === 4) { fall = 1; dens = g === 3 ? 0.7 : 0.3; twig = 0.8; fA = fA.map(v => v * 0.75); fB = fB.map(v => v * 0.7); }
    }
    leaf.set([tint[0] * LEAF_GAIN, tint[1] * LEAF_GAIN, tint[2] * LEAF_GAIN, dens], g * 4);
    fa.set([...fA, fall], g * 4);
    fb.set([...fB, twig], g * 4);
  }
  return { leaf, fa, fb };
}
// overall gain on the leaf texture, so lit crowns match photos of the Yard (tuned in tests/trees.html)
const LEAF_GAIN = 1.0;

// ------------------------------------------------------------------ the module
const U = { leaves: 6, leavesN: 7, bark: 8, barkN: 9, shadow: 10 };   // texture units

export function createTrees(gl, opts = {}) {
  const base = opts.base ?? 'tex/trees/';
  let quality = opts.quality ?? 1;
  const LODS = [[0, 60, 200, 450], [0, 110, 320, 800], [0, 150, 450, 1300]];
  let lodD = LODS[quality].slice();
  if (opts.far) lodD[3] = opts.far;
  const BAND = [10, 30, 60];

  const bark = compile(gl, BARK_VS, BARK_FS), leaf = compile(gl, LEAF_VS, LEAF_FS);
  // sampler units: 6-9 our textures, 10 the shadow map. src/gl.js owns units 0-5 (shadow map, aerial photos, AO,
  // facades, materials) and keeps them bound, so we never touch those; ours are re-bound on every draw.
  for (const [prog, names] of [[bark, { uBark: U.bark, uBarkN: U.barkN, uShadow: U.shadow }], [leaf, { uLeaves: U.leaves, uLeavesN: U.leavesN, uShadow: U.shadow }]]) {
    gl.useProgram(prog.p); for (const k in names) gl.uniform1i(prog.u[k], names[k]);
  }
  gl.useProgram(null);
  // textures (placeholders until the WebP files arrive)
  const tex = {};
  const mk = (name, url, mips, wrap) => {
    const t = gl.createTexture(); tex[name] = t;
    gl.activeTexture(gl.TEXTURE0 + U[name]); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 0]));
    return new Promise((res, rej) => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => {
        gl.activeTexture(gl.TEXTURE0 + U[name]); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        if (mips) gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        gl.activeTexture(gl.TEXTURE0);
        res();
      };
      img.onerror = () => rej(new Error('trees: could not load ' + url));
      img.src = url;
    });
  };
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  let ready = false;
  const textures = Promise.all([
    mk('leaves', base + 'leaves.webp', true, false), mk('leavesN', base + 'leaves_n.webp', true, false),
    mk('bark', base + 'bark.webp', true, true), mk('barkN', base + 'bark_n.webp', true, true),
  ]);

  // templates: generated a few at a time between frames, so start-up never stalls (~0.5 s in all on a laptop)
  const templates = [];
  let genMs = 0, pending = null;
  const building = (async () => {
    let slice = performance.now();
    for (let a = 0; a < 6; a++) for (let v = 0; v < VARIANTS[a]; v++) {
      const t0 = performance.now();
      templates.push(buildTemplate(a, v, quality));
      genMs += performance.now() - t0;
      if (performance.now() - slice > 20) { await new Promise(r => setTimeout(r, 0)); slice = performance.now(); }
    }
    makeSlots();
    stats.genMs = Math.round(genMs);
    if (pending) setInstances(pending);
  })();
  const loading = Promise.all([textures, building]).then(() => { ready = true; });
  const tplIndex = (arch, seed) => { let k = 0; for (let a = 0; a < arch; a++) k += VARIANTS[a]; return k + Math.min(VARIANTS[arch] - 1, Math.floor(seed * VARIANTS[arch])); };

  // GPU geometry: per template, 3 LODs (+ winter bark), each with a VAO per pass (view, shadow)
  const INST = 12;   // floats per instance
  const geom = (mesh, layout) => {
    const vbo = gl.createBuffer(), ibo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, mesh.v, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.i, gl.STATIC_DRAW);
    return { vbo, ibo, n: mesh.i.length, layout };
  };
  const BARK_LAYOUT = [[3, 3, 0], [4, 3, 3], [5, 3, 6], [6, 2, 9], [7, 3, 11]], BARK_STRIDE = BV * 4;
  const LEAF_LAYOUT = [[3, 3, 0], [4, 2, 3], [5, 4, 5], [6, 4, 9]], LEAF_STRIDE = LV * 4;
  const vaoFor = (g, ibuf, stride) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.vbo);
    for (const [loc, n, off] of g.layout) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride, off * 4); gl.vertexAttribDivisor(loc, 0); }
    gl.bindBuffer(gl.ARRAY_BUFFER, ibuf);
    for (let k = 0; k < 3; k++) { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, 4, gl.FLOAT, false, INST * 4, k * 16); gl.vertexAttribDivisor(k, 1); }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.ibo);
    gl.bindVertexArray(null);
    return vao;
  };
  const slots = [];   // per template x lod: { bark, barkBare, leaf, view: {buf, vaos, n, data}, shadow: {...} }
  const makeSlots = () => { for (const T of templates) {
    const row = [];
    for (let l = 0; l < 3; l++) {
      const s = {
        bark: geom(T.bark[l], BARK_LAYOUT), leaf: geom(T.leaves[l], LEAF_LAYOUT),
        barkBare: l === 0 ? geom(T.barkBare, BARK_LAYOUT) : null,
      };
      for (const pass of ['view', 'shadow']) {
        const buf = gl.createBuffer();
        s[pass] = { buf, n: 0, cap: 0, data: new Float32Array(0) };
      }
      row.push(s);
    }
    slots.push(row);
  } };
  const ensure = (P, need) => {
    if (need <= P.cap) return;
    P.cap = Math.max(need, Math.ceil(P.cap * 1.5), 16);
    P.data = new Float32Array(P.cap * INST);
    gl.bindBuffer(gl.ARRAY_BUFFER, P.buf); gl.bufferData(gl.ARRAY_BUFFER, P.data.byteLength, gl.DYNAMIC_DRAW);
    P.vaos = null;
  };
  const vaos = (s, P) => {
    if (!P.vaos) P.vaos = { bark: vaoFor(s.bark, P.buf, BARK_STRIDE), leaf: vaoFor(s.leaf, P.buf, LEAF_STRIDE), bare: s.barkBare ? vaoFor(s.barkBare, P.buf, BARK_STRIDE) : null };
    return P.vaos;
  };

  // instances
  let N = 0, inst = null, cells = new Map();
  const CELL = 64;
  function setInstances(t) {
    if (slots.length < templates.length || !slots.length) { pending = t; return; }
    N = t.x.length;
    inst = { x: Float32Array.from(t.x), y: Float32Array.from(t.y), z: Float32Array.from(t.z), h: new Float32Array(N), sxz: new Float32Array(N),
      yaw: new Float32Array(N), seed: new Float32Array(N), sp: new Uint8Array(N), tiles: new Float32Array(N * 4), tpl: new Uint8Array(N), rad: new Float32Array(N) };
    cells = new Map();
    for (let i = 0; i < N; i++) {
      const s = t.seed ? t.seed[i] : fract(Math.sin(t.x[i] * 12.9898 + t.z[i] * 78.233) * 43758.5453);
      const h = Math.max(t.h[i], 2.5);
      let g = t.g[i] ?? 0;
      if (!SPEC[g]) g = resolveUnknown(h, fract(s * 7.13));
      const [arch, leafSet, barkK] = SPEC[g];
      const tpl = tplIndex(arch, fract(s * 3.77));
      const T = templates[tpl];
      const r = Math.max(t.r[i], 0.8);
      inst.h[i] = h;
      inst.sxz[i] = Math.min(Math.max(r / T.R, h * 0.55), h * 1.9);
      inst.yaw[i] = s * 6.2832; inst.seed[i] = s; inst.sp[i] = g; inst.tpl[i] = tpl;
      inst.rad[i] = Math.max(r, T.R * inst.sxz[i]) + 1;
      const L = LEAF[leafSet];
      inst.tiles.set([L[0], L[1], L[2], barkK], i * 4);
      const key = Math.floor(t.x[i] / CELL) * 65536 + Math.floor(t.z[i] / CELL);
      let c = cells.get(key);
      if (!c) cells.set(key, c = { idx: [], min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] });
      c.idx.push(i);
      const rr = inst.rad[i];
      c.min[0] = Math.min(c.min[0], t.x[i] - rr); c.max[0] = Math.max(c.max[0], t.x[i] + rr);
      c.min[1] = Math.min(c.min[1], t.y[i]); c.max[1] = Math.max(c.max[1], t.y[i] + h);
      c.min[2] = Math.min(c.min[2], t.z[i] - rr); c.max[2] = Math.max(c.max[2], t.z[i] + rr);
    }
    lastView = null; lastShadow = null;
  }
  const fract = v => v - Math.floor(v);

  let season = 2, seasonU = seasonUniforms(2);
  function setSeason(s) { season = s; seasonU = seasonUniforms(s); }
  function setQuality(q) { quality = q; lodD = LODS[q].slice(); if (opts.far) lodD[3] = opts.far; lastView = null; }

  const write = (P, i) => {
    const o = P.n * INST, d = P.data;
    d[o] = inst.x[i]; d[o + 1] = inst.y[i]; d[o + 2] = inst.z[i]; d[o + 3] = inst.h[i];
    d[o + 4] = inst.sxz[i]; d[o + 5] = inst.yaw[i]; d[o + 6] = inst.seed[i]; d[o + 7] = inst.sp[i];
    d[o + 8] = inst.tiles[i * 4]; d[o + 9] = inst.tiles[i * 4 + 1]; d[o + 10] = inst.tiles[i * 4 + 2]; d[o + 11] = inst.tiles[i * 4 + 3];
    P.n++;
  };
  // gather instances into the per-template, per-LOD buffers
  // cone: { dir (unit), cos and sin of the half angle } — the view frustum's circumscribed cone plus a margin, so the
  // lists stay valid while the camera turns a little and need rebuilding only now and then
  const inCone = (cone, cx, cy, cz, R) => {
    const d = Math.hypot(cx, cy, cz);
    if (d <= R) return true;
    const cosA = (cx * cone.dir[0] + cy * cone.dir[1] + cz * cone.dir[2]) / d;
    const sinR = R / d, cosR = Math.sqrt(1 - sinR * sinR);
    // angle to centre minus angular radius < half angle  <=>  cos(a - r) > cos(h)
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    return cosA * cosR + sinA * sinR > cone.cos;
  };
  function gather(pass, cam, maxD, cone, lodOf) {
    const counts = slots.map(row => row.map(() => 0));
    const pick = [];
    for (const c of cells.values()) {
      const dx = Math.max(c.min[0] - cam[0], 0, cam[0] - c.max[0]), dz = Math.max(c.min[2] - cam[2], 0, cam[2] - c.max[2]);
      if (Math.hypot(dx, dz) > maxD) continue;
      if (cone) {
        const hx = (c.max[0] - c.min[0]) / 2, hy = (c.max[1] - c.min[1]) / 2, hz = (c.max[2] - c.min[2]) / 2;
        if (!inCone(cone, c.min[0] + hx - cam[0], c.min[1] + hy - cam[1], c.min[2] + hz - cam[2], Math.hypot(hx, hy, hz))) continue;
      }
      for (const i of c.idx) {
        const d = Math.hypot(inst.x[i] - cam[0], inst.z[i] - cam[2]);
        if (d > maxD) continue;
        if (cone && !inCone(cone, inst.x[i] - cam[0], inst.y[i] + inst.h[i] * 0.55 - cam[1], inst.z[i] - cam[2], inst.rad[i] + inst.h[i] * 0.5)) continue;
        const ls = lodOf(d);
        for (const l of ls) { counts[inst.tpl[i]][l]++; pick.push(i, l); }
      }
    }
    slots.forEach((row, t) => row.forEach((s, l) => { ensure(s[pass], counts[t][l]); s[pass].n = 0; }));
    for (let k = 0; k < pick.length; k += 2) { const i = pick[k]; write(slots[inst.tpl[i]][pick[k + 1]][pass], i); }
    for (const row of slots) for (const s of row) {
      const P = s[pass];
      if (P.n) { gl.bindBuffer(gl.ARRAY_BUFFER, P.buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, P.data, 0, P.n * INST); }
    }
  }
  const lodsView = d => {
    const [, l0, l1, far] = lodD, out = [];
    if (d < l0) out.push(0);
    if (d > l0 - BAND[0] && d < l1) out.push(1);
    if (d > l1 - BAND[1] && d < far) out.push(2);
    return out;
  };
  let lastView = null, lastShadow = null;

  const stats = { drawCalls: 0, triangles: 0, trees: [0, 0, 0], shadowTriangles: 0, shadowDrawCalls: 0, genMs: 0, gatherMs: 0 };

  function setCommon(prog, VP, cam, lodCam, env) {
    const u = prog.u;
    gl.uniformMatrix4fv(u.uVP, false, VP); gl.uniform3fv(u.uCam, cam); gl.uniform3fv(u.uLodCam, lodCam);
    gl.uniform1f(u.uTime, env.time || 0);
    const wa = (env.time || 0) * 0.02;
    const ws = 0.6 + 0.4 * (env.wet || 0) + (env.wind || 0);
    gl.uniform2f(u.uWind, Math.cos(wa + 0.6) * ws, Math.sin(wa + 0.6) * ws);
  }
  function setLight(prog, env, shadow) {
    const u = prog.u;
    gl.uniform3fv(u.uSun, env.sun); gl.uniform3fv(u.uSunCol, env.sunLight); gl.uniform3fv(u.uSky, env.skyAmb);
    gl.uniform3fv(u.uGround, env.groundAmb); gl.uniform3fv(u.uFog, env.fog); gl.uniform1f(u.uFogD, env.fogD);
    gl.uniform1f(u.uSnow, env.snow || 0); gl.uniform1f(u.uWet, env.wet || 0); gl.uniform1f(u.uNight, env.night || 0);
    gl.uniform1f(u.uShadowOn, shadow ? shadow.strength : 0);
    if (shadow) { gl.uniformMatrix4fv(u.uShadowVP, false, shadow.VP); gl.uniform3fv(u.uShadowEye, shadow.eye); }
  }
  function drawPass(pass, VP, cam, lodCam, env, shadow, right, up, depthOnly) {
    let calls = 0, tris = 0;
    const lodU = l => {
      const [, l0, l1, far] = lodD;
      // each LOD fades in over the band below its start and out over the band below its end (complementary dither)
      return [[-1e6, l0, 1, BAND[0]], [l0, l1, BAND[0], BAND[1]], [l1, far, BAND[1], BAND[2]]][l];
    };
    const setLod = (u, l) => {
      if (depthOnly) { gl.uniform4f(u, -1e6, 1e6, 1, 1); return; }   // shadow lists hold one LOD per tree: no cross-fade
      gl.uniform4fv(u, lodU(l));
    };
    // bark
    gl.useProgram(bark.p);
    setCommon(bark, VP, cam, lodCam, env);
    gl.uniform1f(bark.u.uShadowPass, depthOnly ? 1 : 0);
    if (!depthOnly) {
      setLight(bark, env, shadow);
      gl.uniform3fv(bark.u.uBarkTint, BARK_TINT.flat());
    }
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
    slots.forEach(row => row.forEach((s, l) => {
      const P = s[pass]; if (!P.n) return;
      setLod(bark.u.uLod, l);
      const V = vaos(s, P);
      const bare = l === 0 && !depthOnly && (season === 0 || season === 4) && V.bare;   // fine twigs: not worth their shadow
      gl.bindVertexArray(bare ? V.bare : V.bark);
      const n = bare ? s.barkBare.n : s.bark.n;
      gl.drawElementsInstanced(gl.TRIANGLES, n, gl.UNSIGNED_INT, 0, P.n);
      calls++; tris += n / 3 * P.n;
    }));
    gl.disable(gl.CULL_FACE);
    // leaves
    gl.useProgram(leaf.p);
    setCommon(leaf, VP, cam, lodCam, env);
    gl.uniform1f(leaf.u.uShadowPass, depthOnly ? 1 : 0);
    gl.uniform3fv(leaf.u.uRight, right); gl.uniform3fv(leaf.u.uUp, up);
    gl.uniform4fv(leaf.u.uLeaf, seasonU.leaf); gl.uniform4fv(leaf.u.uFallA, seasonU.fa); gl.uniform4fv(leaf.u.uFallB, seasonU.fb);
    gl.uniform1f(leaf.u.uSeason, season);
    gl.uniform3f(leaf.u.uTwigCol, 1.5, 1.45, 1.4);
    const a2c = !depthOnly && gl.getParameter(gl.SAMPLES) > 0;
    gl.uniform1f(leaf.u.uA2C, a2c ? 1 : 0);
    if (!depthOnly) setLight(leaf, env, shadow);
    if (a2c) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    slots.forEach(row => row.forEach((s, l) => {
      const P = s[pass]; if (!P.n) return;
      setLod(leaf.u.uLod, l);
      gl.bindVertexArray(vaos(s, P).leaf);
      gl.drawElementsInstanced(gl.TRIANGLES, s.leaf.n, gl.UNSIGNED_INT, 0, P.n);
      calls++; tris += s.leaf.n / 3 * P.n;
    }));
    if (a2c) gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.bindVertexArray(null);
    return { calls, tris };
  }

  const bindTex = shadowTex => {
    for (const k of ['leaves', 'leavesN', 'bark', 'barkN']) { gl.activeTexture(gl.TEXTURE0 + U[k]); gl.bindTexture(gl.TEXTURE_2D, tex[k]); }
    gl.activeTexture(gl.TEXTURE0 + U.shadow); gl.bindTexture(gl.TEXTURE_2D, shadowTex || null);
    gl.activeTexture(gl.TEXTURE0);
  };

  // camera-facing basis (screen aligned, no roll) from a forward vector
  const basis = dir => {
    const f = norm(dir);
    let r = cross(f, [0, 1, 0]); if (Math.hypot(...r) < 1e-4) r = [1, 0, 0];
    r = norm(r);
    return [r, cross(r, f)];
  };

  return {
    ready: () => ready, loading, stats, templates,
    setInstances, setSeason, setQuality,
    get season() { return season; },
    draw(f) {
      if (!ready || !N) return;
      const cam = f.cam, dir = f.dir;
      const dn = norm(dir);
      const key = [cam[0], cam[1], cam[2], dn[0], dn[1], dn[2]];
      // rebuild the lists after 2 m of movement or 0.12 rad of turning (the cone has a 0.25 rad margin)
      if (!lastView || Math.hypot(key[0] - lastView[0], key[1] - lastView[1], key[2] - lastView[2]) > 2 ||
        key[3] * lastView[3] + key[4] * lastView[4] + key[5] * lastView[5] < Math.cos(0.12)) {
        const g0 = performance.now();
        const fovy = f.fov || 1.05, asp = gl.drawingBufferWidth / gl.drawingBufferHeight;
        const half = Math.min(Math.atan(Math.tan(fovy / 2) * Math.hypot(1, asp)) + 0.25, 3.1);
        gather('view', cam, lodD[3], { dir: dn, cos: Math.cos(half) }, lodsView);
        stats.gatherMs = +(performance.now() - g0).toFixed(2);
        lastView = key;
        stats.trees = [0, 1, 2].map(l => slots.reduce((s, row) => s + row[l].view.n, 0));
      }
      const [right, up] = basis(dir);
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);
      bindTex(f.shadow && f.shadow.tex);
      const r = drawPass('view', f.VP, cam, cam, f.env, f.shadow && f.shadow.tex ? f.shadow : null, right, up, false);
      gl.activeTexture(gl.TEXTURE0 + U.shadow); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0);
      stats.drawCalls = r.calls; stats.triangles = Math.round(r.tris);
    },
    drawShadow(f) {
      if (!ready || !N) return;
      const c = f.center || f.cam;
      const R = f.radius || 150;
      const key = [c[0], c[1], c[2], f.env.sun[0], f.env.sun[1], f.env.sun[2]];
      if (!lastShadow || Math.hypot(key[0] - lastShadow[0], key[2] - lastShadow[2]) > 4 || Math.hypot(key[3] - lastShadow[3], key[4] - lastShadow[4], key[5] - lastShadow[5]) > 0.01) {
        // LOD by distance from the viewer, like the main pass, so the shadows match the visible trees
        gather('shadow', c, R + 20, null, d => lodsView(d).slice(0, 1));
        lastShadow = key;
      }
      const s = f.env.sun;
      const [right, up] = basis([-s[0], -s[1], -s[2]]);
      bindTex(null);
      const r = drawPass('shadow', f.VP, f.eye, c, f.env, null, right, up, true);
      stats.shadowDrawCalls = r.calls; stats.shadowTriangles = Math.round(r.tris);
    },
  };
}

// for tests and tools: template geometry without a GL context
export { buildTemplate as _buildTemplate, VARIANTS as _VARIANTS };
