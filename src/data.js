// Loads public/data/world.bin.gz: "HSW2" | u32 header length | JSON header | aligned little-endian typed arrays.
// Rings and lines are int16 decimetres, the first point absolute and the rest as deltas.

const TYPES = { i2: Int16Array, u2: Uint16Array, u1: Uint8Array, i1: Int8Array, i4: Int32Array, u4: Uint32Array, f4: Float32Array };

export async function loadWorld(url, onProgress = () => {}) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`world data: HTTP ${res.status}`);
  const total = +res.headers.get('content-length') || 900e3;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    onProgress(Math.min(got / total, 1));
  }
  let bytes = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { bytes.set(c, o); o += c.length; }
  // hosts that serve .gz with Content-Encoding: gzip hand us the inflated bytes already
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(s).arrayBuffer());
  }
  const buf = bytes.buffer;
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== 'HSW2') throw new Error('world data: bad file');
  const hl = new DataView(buf).getUint32(4, true);
  const H = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + hl)));
  const base = 8 + hl;
  const A = {};
  for (const a of H.arrays) A[a.name] = new TYPES[a.type](buf, base + a.off, a.n);
  H.A = A;
  return H;
}

// decode one delta-encoded ring/line stream into Float32Arrays of [x,z,x,z,...] metres
function rings(counts, xy) {
  const out = new Array(counts.length);
  let k = 0;
  for (let r = 0; r < counts.length; r++) {
    const n = counts[r], f = new Float32Array(n * 2);
    let x = 0, z = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0) { x = xy[k]; z = xy[k + 1]; } else { x += xy[k]; z += xy[k + 1]; }
      f[i * 2] = x / 10; f[i * 2 + 1] = z / 10; k += 2;
    }
    out[r] = f;
  }
  return out;
}

export function polys(W, p) {
  const A = W.A, rr = rings(A[p + '.c'], A[p + '.xy']), n = A[p + '.n'], out = new Array(n.length);
  let k = 0;
  for (let i = 0; i < n.length; i++) { out[i] = rr.slice(k, k + n[i]); k += n[i]; }
  return out;
}

export function lines(W, p) { return rings(W.A[p + '.c'], W.A[p + '.xy']); }

export function hex(h) { const v = parseInt(h.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; }

// terrain: rows of int16 deltas (dm) -> Float32 metres
export function terrain(W) {
  const t = W.ter, d = W.A.ter, h = new Float32Array(t.nx * t.nz);
  for (let j = 0; j < t.nz; j++) {
    let acc = 0;
    for (let i = 0; i < t.nx; i++) { acc += d[j * t.nx + i]; h[j * t.nx + i] = acc / 10; }
  }
  const H = (x, z) => {
    let fx = (x - t.x0) / t.d, fz = (z - t.z0) / t.d;
    fx = Math.min(Math.max(fx, 0), t.nx - 1.001); fz = Math.min(Math.max(fz, 0), t.nz - 1.001);
    const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, k = j * t.nx + i;
    return (h[k] * (1 - u) + h[k + 1] * u) * (1 - v) + (h[k + t.nx] * (1 - u) + h[k + t.nx + 1] * u) * v;
  };
  return { h, H, ...t };
}
