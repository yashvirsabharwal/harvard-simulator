// Minimal WebGL2 layer: one world shader, one sky shader, a growable vertex builder and a few mat4 helpers.

// ---------------------------------------------------------------- mat4 (column-major, like GL)
export const M4 = {
  persp(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  },
  ortho(r, n, f) { return new Float32Array([1 / r, 0, 0, 0, 0, 1 / r, 0, 0, 0, 0, -2 / (f - n), 0, 0, 0, -(f + n) / (f - n), 1]); },
  // view matrix for a camera at the ORIGIN (we render camera-relative to keep float precision)
  look(dx, dy, dz) {
    let fx = dx, fy = dy, fz = dz; const fl = Math.hypot(fx, fy, fz); fx /= fl; fy /= fl; fz /= fl;
    let sx = fy * 0 - fz * 1, sy = fz * 0 - fx * 0, sz = fx * 1 - fy * 0; const sl = Math.hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl;
    const ux = sy * fz - sz * fy, uy = sz * fx - sx * fz, uz = sx * fy - sy * fx;
    return new Float32Array([sx, ux, -fx, 0, sy, uy, -fy, 0, sz, uz, -fz, 0, 0, 0, 0, 1]);
  },
  mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  },
  // model matrix: translate (x,y,z) then rotate about Y by yaw, then about local X by pitch
  trs(x, y, z, yaw = 0, pitch = 0, s = 1) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    return new Float32Array([cy * s, 0, -sy * s, 0, sy * sp * s, cp * s, cy * sp * s, 0, sy * cp * s, -sp * s, cy * cp * s, 0, x, y, z, 1]);
  },
  inv(m) {
    const a = m, o = new Float32Array(16);
    const b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4];
    const b03 = a[1] * a[6] - a[2] * a[5], b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6];
    const b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12], b08 = a[8] * a[15] - a[11] * a[12];
    const b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
    const det = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
    o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * det; o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * det;
    o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * det; o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * det;
    o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * det; o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * det;
    o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * det; o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * det;
    o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * det; o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * det;
    o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * det; o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * det;
    o[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * det; o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * det;
    o[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * det; o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * det;
    return o;
  },
};

// ---------------------------------------------------------------- vertex builder
// layout (28 bytes): pos f32x3 | colour u8x4 (rgb + material) | uv f32x2 | win u8x4 (style, floor dm, floors, cols)
export const STRIDE = 28;
export const MAT = { PLAIN: 0, WALL: 1, LEAF: 2, LAMP: 3, WATER: 4, GLASS: 5, BARE: 6, SNOWY: 7, RAIL: 8, POOL: 9, ROOF: 10, GRASS: 11, ASPHALT: 12, PAVERS: 13, CONCRETE: 14, PHOTO: 15, GROUND: 16, MARK: 17, DIRT: 18 };

export class Builder {
  constructor(cap = 1 << 14) {
    this.buf = new ArrayBuffer(cap * STRIDE); this.f = new Float32Array(this.buf); this.u = new Uint8Array(this.buf); this.n = 0;
    this.ix = new Uint32Array(cap * 2); this.ni = 0;
  }
  // push raw indices
  i3(a, b, c) {
    if (this.ni + 3 > this.ix.length) { const t = new Uint32Array(this.ix.length * 2); t.set(this.ix); this.ix = t; }
    this.ix[this.ni++] = a; this.ix[this.ni++] = b; this.ix[this.ni++] = c;
  }
  grow(k) {
    if ((this.n + k) * STRIDE <= this.buf.byteLength) return;
    let cap = this.buf.byteLength * 2; while (cap < (this.n + k) * STRIDE) cap *= 2;
    const nb = new ArrayBuffer(cap); new Uint8Array(nb).set(this.u); this.buf = nb; this.f = new Float32Array(nb); this.u = new Uint8Array(nb);
  }
  // c = [r,g,b] 0..255, m = material, uv/win optional
  v(x, y, z, c, m = 0, u = 0, w = 0, win) {
    this.grow(1);
    const i = this.n++, fo = i * 7, bo = i * STRIDE;
    this.f[fo] = x; this.f[fo + 1] = y; this.f[fo + 2] = z;
    this.u[bo + 12] = c[0]; this.u[bo + 13] = c[1]; this.u[bo + 14] = c[2]; this.u[bo + 15] = m;
    this.f[fo + 4] = u; this.f[fo + 5] = w;
    if (win) { this.u[bo + 24] = win[0]; this.u[bo + 25] = win[1]; this.u[bo + 26] = win[2]; this.u[bo + 27] = win[3]; }
    else { this.u[bo + 24] = this.u[bo + 25] = this.u[bo + 26] = this.u[bo + 27] = 0; }
    return i;
  }
  tri(a, b, c, col, m = 0) { const i = this.v(a[0], a[1], a[2], col, m); this.v(b[0], b[1], b[2], col, m); this.v(c[0], c[1], c[2], col, m); this.i3(i, i + 1, i + 2); }
  quad(a, b, c, d, col, m = 0) {
    const i = this.v(a[0], a[1], a[2], col, m); this.v(b[0], b[1], b[2], col, m); this.v(c[0], c[1], c[2], col, m); this.v(d[0], d[1], d[2], col, m);
    this.i3(i, i + 1, i + 2); this.i3(i, i + 2, i + 3);
  }
  // axis-aligned-in-local-frame box centred at (x,y0..y1,z) rotated by yaw
  box(x, z, y0, y1, hx, hz, yaw, col, m = 0, top = true) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const P = (a, b, y) => [x + a * c + b * s, y, z - a * s + b * c];
    const p = [P(-hx, -hz, 0), P(hx, -hz, 0), P(hx, hz, 0), P(-hx, hz, 0)];
    for (let i = 0; i < 4; i++) {
      const a = p[i], b = p[(i + 1) % 4];
      this.quad([a[0], y0, a[2]], [b[0], y0, b[2]], [b[0], y1, b[2]], [a[0], y1, a[2]], col, m);
    }
    if (top) this.quad([p[0][0], y1, p[0][2]], [p[1][0], y1, p[1][2]], [p[2][0], y1, p[2][2]], [p[3][0], y1, p[3][2]], col, m);
  }
  // n-sided prism / frustum (r0 bottom radius, r1 top radius; r1 = 0 -> cone)
  cyl(x, z, y0, y1, r0, r1, n, col, m = 0, cap = true, rot = 0) {
    for (let i = 0; i < n; i++) {
      const a0 = rot + (i / n) * Math.PI * 2, a1 = rot + ((i + 1) / n) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      if (r1 > 0) this.quad([x + c0 * r0, y0, z + s0 * r0], [x + c1 * r0, y0, z + s1 * r0], [x + c1 * r1, y1, z + s1 * r1], [x + c0 * r1, y1, z + s0 * r1], col, m);
      else this.tri([x + c0 * r0, y0, z + s0 * r0], [x + c1 * r0, y0, z + s1 * r0], [x, y1, z], col, m);
      if (cap && r1 > 0) this.tri([x + c0 * r1, y1, z + s0 * r1], [x + c1 * r1, y1, z + s1 * r1], [x, y1, z], col, m);
    }
  }
  // low-poly ellipsoid (for tree crowns, domes)
  blob(x, y, z, rx, ry, rz, col, m = 0, seg = 6, ring = 4, half = false, jitter = 0, seed = 0) {
    const pts = [];
    const r0 = half ? Math.floor(ring / 2) : 0;
    for (let j = r0; j <= ring; j++) {
      const ph = (j / ring) * Math.PI, row = [];
      for (let i = 0; i < seg; i++) {
        const th = (i / seg) * Math.PI * 2 + (j % 2) * Math.PI / seg;
        let k = 1;
        if (jitter) { const h = Math.sin((i * 12.9898 + j * 78.233 + seed) * 43758.5453); k = 1 + jitter * (h - Math.floor(h) - 0.5); }
        row.push([x + Math.sin(ph) * Math.cos(th) * rx * k, y - Math.cos(ph) * ry * k, z + Math.sin(ph) * Math.sin(th) * rz * k]);
      }
      pts.push(row);
    }
    const base = this.n;
    for (const row of pts) for (const p of row) this.v(p[0], p[1], p[2], col, m);
    for (let j = 0; j < pts.length - 1; j++) for (let i = 0; i < seg; i++) {
      const a = base + j * seg + i, b = base + j * seg + (i + 1) % seg, c = b + seg, d = a + seg;
      this.i3(a, b, c); this.i3(a, c, d);
    }
  }
}

// ---------------------------------------------------------------- shaders
const WORLD_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aCol; layout(location=2) in vec2 aUV; layout(location=3) in vec4 aWin;
uniform mat4 uVP; uniform mat4 uModel; uniform vec3 uCam;
out vec3 vPos; out vec3 vRel; out vec4 vCol; out vec2 vUV; flat out vec4 vWin; flat out int vMat;
void main(){
  vec4 w = uModel * vec4(aPos,1.0);
  vPos = w.xyz; vRel = w.xyz - uCam;
  vCol = aCol; vUV = aUV; vWin = aWin; vMat = int(aCol.a*255.0+0.5);
  gl_Position = uVP * vec4(vRel,1.0);
}`;

// instanced variant: per-instance offset (xyz + yaw), scale (xz, y) and colour tint/material override
const INST_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aCol; layout(location=2) in vec2 aUV; layout(location=3) in vec4 aWin;
layout(location=4) in vec4 aI; layout(location=5) in vec2 aS; layout(location=6) in vec4 aC;
uniform mat4 uVP; uniform vec3 uCam;
out vec3 vPos; out vec3 vRel; out vec4 vCol; out vec2 vUV; flat out vec4 vWin; flat out int vMat;
void main(){
  float c = cos(aI.w), s = sin(aI.w);
  vec3 p = vec3(aPos.x*aS.x, aPos.y*aS.y, aPos.z*aS.x);
  p = vec3(p.x*c + p.z*s, p.y, -p.x*s + p.z*c) + aI.xyz;
  vPos = p; vRel = p - uCam;
  // vertex colour alpha 255 marks "take the instance colour"
  bool tint = aCol.a > 0.99;
  vCol = tint ? aC : aCol; vUV = aUV; vWin = aWin; vMat = int((tint ? aC.a : aCol.a)*255.0+0.5);
  gl_Position = uVP * vec4(vRel,1.0);
}`;

const WORLD_FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vRel; in vec4 vCol; in vec2 vUV; flat in vec4 vWin; flat in int vMat;
uniform vec3 uSun; uniform vec3 uSunCol; uniform vec3 uSky; uniform vec3 uGround; uniform vec3 uFog;
uniform float uFogD; uniform float uNight; uniform float uTime; uniform float uClipY; uniform float uSnow; uniform float uWet;
uniform highp sampler2DShadow uShadow; uniform mat4 uShadowVP; uniform vec3 uShadowEye; uniform float uShadowOn; uniform float uShadowR;
// aerial photo (MassGIS 2025) as a texture array of square tiles on the local grid: uOG = (x0, z0, tile metres, pad metres), uON = (nx, nz)
uniform highp sampler2DArray uOrtho; uniform vec4 uOG; uniform vec2 uON; uniform float uOrthoOn; uniform float uGroundPass;
// sky view factor baked from LiDAR (ambient occlusion): uAOG = (x0, z0, width m, depth m)
uniform sampler2D uAO; uniform vec4 uAOG;
// rectified facade photos: one layer per photographed wall; uFL[layer] = (width m, top m, bottom m, fallback style + 16 if it tiles)
uniform highp sampler2DArray uFacade; uniform vec4 uFL[64];
// scanned CC0 materials (albedo + GL normal), uLM[layer] = (mean rgb 0..1, tile size m)
uniform highp sampler2DArray uMatA; uniform highp sampler2DArray uMatN; uniform vec4 uLM[16]; uniform float uMatOn;
out vec4 o;
float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float h31(vec3 p){ p = fract(p*vec3(.1031,.1030,.0973)); p += dot(p,p.yxz+33.33); return fract((p.x+p.y)*p.z); }
vec3 aces(vec3 x){ x *= 1.08; return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14), 0.0, 1.0); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
vec4 orthoAt(vec2 xz){       // rgb + availability
  if (uOrthoOn <= 0.0) return vec4(0.0);
  vec2 g = (xz - uOG.xy) / uOG.z, t = floor(g);
  if (t.x < 0.0 || t.y < 0.0 || t.x >= uON.x || t.y >= uON.y) return vec4(0.0);
  float k = (uOG.z + 2.0 * uOG.w);
  vec2 uv = ((g - t) * uOG.z + uOG.w) / k, dx = dFdx(xz) / k, dy = dFdy(xz) / k;
  return vec4(textureGrad(uOrtho, vec3(uv, t.y * uON.x + t.x), dx, dy).rgb, uOrthoOn);
}
// two rotated scales blended by noise, so a 2 m scan never shows a grid across a 100 m lawn
vec3 matA(int L, vec2 p, out vec2 uv){
  float sz = uLM[L].w; uv = p / sz;
  vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * p / (sz * 2.3) + 0.37;
  vec3 a = texture(uMatA, vec3(uv, float(L))).rgb, b = texture(uMatA, vec3(uv2, float(L))).rgb;
  return mix(a, b, 0.5 * smoothstep(0.25, 0.75, vn(p * 0.35 / sz)));
}
vec3 matN(int L, vec2 uv){ return texture(uMatN, vec3(uv, float(L))).xyz * 2.0 - 1.0; }
// tangent frame from screen-space derivatives of the sampling uv (works on any surface, nothing stored)
vec3 bump(vec3 N, vec2 uv, vec3 tn, float k){
  vec3 dp1 = dFdx(vPos), dp2 = dFdy(vPos); vec2 du1 = dFdx(uv), du2 = dFdy(uv);
  vec3 p2 = cross(dp2, N), p1 = cross(N, dp1);
  vec3 T = p2 * du1.x + p1 * du2.x, B = p2 * du1.y + p1 * du2.y;
  float im = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
  return normalize(T * im * tn.x * k - B * im * tn.y * k + N * tn.z);
}
float aoAt(vec2 xz){
  if (uAOG.z <= 0.0) return 1.0;
  vec2 uv = (xz - uAOG.xy) / uAOG.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  return texture(uAO, uv).r * 1.016;
}
float lum(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
float shadowAt(vec3 n){
  if (uShadowOn <= 0.0) return 1.0;
  vec4 q = uShadowVP * vec4(vPos - uShadowEye, 1.0);
  vec3 p = q.xyz / q.w * 0.5 + 0.5;
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  float ndl = clamp(dot(n, uSun), 0.0, 1.0);
  float bias = 0.0006 + 0.0025 * (1.0 - ndl);
  vec2 t = 1.0 / vec2(textureSize(uShadow, 0));
  float s = 0.0;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) s += texture(uShadow, vec3(p.xy + vec2(i, j) * t * 1.2, p.z - bias));
  s /= 9.0;
  vec2 e = min(p.xy, 1.0 - p.xy);
  float fade = smoothstep(0.0, 0.08, min(e.x, e.y));
  return mix(1.0, s, uShadowOn * fade);
}
void main(){
  if (vPos.y < uClipY) discard;
  vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel)));
  // measured (TIN) roofs carry a smooth normal's x/z in the uv slot
  if (vMat == 10 && dot(vUV, vUV) > 1e-8) n = normalize(vec3(vUV.x, sqrt(max(0.0, 1.0 - dot(vUV, vUV))), vUV.y));
  vec3 c = vCol.rgb;
  float dist = length(vRel);
  float near = 1.0 - smoothstep(14.0, 55.0, dist);   // fine detail fades out before it can shimmer
  vec3 glow = vec3(0.0);
  float spec = 0.0;
  int m = vMat;
  vec4 win = vWin;
  if (m == 15) {   // photo facade: uv = metres from the photo's left edge / above the ground; vWin = (layer, fh, floors, cols)
    int L = int(vWin.x + 0.5);
    vec4 fl = uFL[L];
    float u = vUV.x / max(fl.x, 0.01), v = (vUV.y - fl.z) / max(fl.y - fl.z, 0.01);
    bool tiles = fl.w >= 15.5;
    if (fl.x > 0.0 && v >= 0.0 && v <= 1.0 && (tiles || (u >= 0.0 && u <= 1.0))) {
      vec3 ph = texture(uFacade, vec3(tiles ? fract(u) : u, 1.0 - v, float(L))).rgb;
      c = ph * 1.03;
      float pane = 1.0 - smoothstep(0.07, 0.2, lum(ph));            // dark glass in the photo
      float rnd = h21(floor(vec2(vUV.x / 1.6, vUV.y / 3.2)) + float(L) * 7.13);
      glow = vec3(1.0, 0.78, 0.45) * pane * step(0.55, rnd) * uNight * 0.8;
      spec = 0.2 * pane;
    } else { m = 1; win = vec4(mod(fl.w, 16.0), vWin.yzw); }                     // past the photo (or not loaded yet): procedural wall
  }
  if (m == 8) { // see-through railing: vertical bars + top/bottom/mid rails; height comes in vWin.y (dm)
    float top = max(vWin.y/10.0, 0.6), v = vUV.y;
    bool bar = fract(vUV.x/0.14) < 0.26;
    bool rail = v < 0.1 || v > top-0.1 || abs(v - top*0.5) < 0.04;
    if (!bar && !rail && v > -0.1) discard;
  }
  if (m == 9) { // street-light pool (additive): warm falloff, only at night
    float r = length(vUV);
    float k = (1.0 - smoothstep(0.0, 1.0, r)) * uNight;
    float d = length(vRel);
    o = vec4(vec3(1.0, 0.72, 0.4) * k * 0.55 * exp(-d*0.004), 1.0);
    return;
  }
  if (m == 6) { // bare winter crown: a twiggy dither
    if (h31(floor(vPos*7.0)) < 0.8) discard;
  }
  bool matW = uMatOn > 0.0 && m == 1;
  if (matW) {   // scanned brick or stone as detail on the building's measured colour
    int L = (c.r > c.g * 1.18 && c.r > c.b * 1.22) ? 8 : 9;
    vec2 uv = vUV / uLM[L].w;
    vec3 t = texture(uMatA, vec3(uv, float(L))).rgb;
    c *= mix(vec3(1.0), t / max(uLM[L].rgb, vec3(0.05)), 0.25 + 0.75 * near);
    n = bump(n, uv, matN(L, uv), 0.9 * near);
  }
  if (m == 1 && win.x > 0.5) {
    int st = int(win.x+0.5);
    float fh = win.y/10.0, nf = win.z, nc = win.w;
    int sh = st >= 8 ? st : 0;            // 8: sash + green shutters, 9: sash + black shutters
    if (sh > 0) st = 1;
    float sp = st==2 ? 1.6 : (st==3 ? 2.6 : (st==4 ? 3.2 : (st==5 ? 4.2 : (st>=6 ? 3.0 : 3.1))));
    float u = vUV.x, v = vUV.y;
    float col = floor(u/sp), fx = fract(u/sp);
    float fl = floor(v/fh), fy = fract(v/fh);
    float base = c.r+c.g+c.b;
    bool brick = c.r > c.g * 1.18 && c.r > c.b * 1.22;
    if (st==3) c *= 0.93 + 0.07*step(0.5, fract(v/0.22));
    else if (brick && !matW) {
      // running-bond brick: 20 x 7.5 cm courses with light mortar, each brick slightly different
      float row = floor(v / 0.0755), off = mod(row, 2.0) * 0.1;
      vec2 bf = vec2(fract((u + off) / 0.2), fract(v / 0.0755));
      float mortar = max(1.0 - step(0.055, bf.x), 1.0 - step(0.13, bf.y));
      vec3 bc = c * (0.86 + 0.26 * h21(vec2(floor((u + off) / 0.2), row)));
      vec3 mc = mix(c, vec3(0.80, 0.77, 0.71), 0.62);
      c = mix(c * (0.97 + 0.06 * vn(vec2(u, v) * 0.7)), mix(bc, mc, mortar), near);
    } else if (!matW) c *= (0.95 + 0.05 * vn(vec2(u, v) * 1.3)) * (1.0 - 0.05 * near * step(0.985, fract(v / 1.5)));   // stone/concrete: panel joints
    if (col >= 0.0 && col < nc && fl < nf) {
      float ww = st==2 ? 0.46 : (st==3 ? 0.17 : (st==5 ? 0.16 : (st>=6 ? 0.18 : 0.2)));
      float y0 = st==2 ? 0.30 : (st==5 ? 0.12 : 0.24), y1 = st==2 ? 0.92 : (st==5 ? 0.86 : (st>=6 ? 0.86 : 0.80));
      if (st==4 && fl < 0.5) { ww = 0.44; y0 = 0.08; y1 = 0.88; }
      if (st==5) { fl = 0.0; }
      float dx = abs(fx-0.5), inX = step(dx, ww), inY = step(y0, fy)*step(fy, y1);
      float frame = st==2 ? 0.0 : 0.035;
      float fX = step(dx, ww+frame), fY = step(y0-frame*1.6, fy)*step(fy, y1+frame*1.6);
      if (st >= 5) {   // round-headed (5 church, 6) or pointed Gothic (7) window heads, in metres
        float wm = ww * sp, fm = frame * sp, xm = dx * sp, ym = (fy - y1) * fh + wm * (st == 7 ? 1.4 : 1.0);
        float r = wm, inA, fA;
        if (st == 6) { inA = step(length(vec2(xm, max(ym, 0.0))), r); fA = step(length(vec2(xm, max(ym, 0.0))), r + fm); }
        else { inA = step(length(vec2(xm + r, max(ym, 0.0))), 2.0 * r) * step(0.0, 2.0 * r - xm - r) ; fA = step(length(vec2(xm + r + fm, max(ym, 0.0))), 2.0 * r + 2.0 * fm); }
        float yTop = y1 + (st == 7 ? 1.4 : 1.0) * wm / fh;
        inY = step(y0, fy) * step(fy, yTop); fY = step(y0 - frame * 1.6, fy) * step(fy, yTop + frame);
        inX *= inA; fX *= fA;
      }
      vec3 trim = (st==1||st==3) ? vec3(0.93,0.92,0.88) : c*0.55;
      if (fX*fY > 0.5 && inX*inY < 0.5) c = trim;
      // louvred shutters either side of the window
      if (sh > 0 && fY > 0.5 && dx > ww + frame + 0.008 && dx < ww + frame + 0.008 + ww * 0.62) {
        c = sh == 8 ? vec3(0.17, 0.27, 0.19) : vec3(0.11, 0.115, 0.12);
        c *= 0.85 + 0.15 * step(0.5, fract(fy * fh / 0.06));
      }
      // limestone sill and flat lintel around Georgian windows on brick
      if (st==1 && brick && dx < ww + 0.06 && ((fy > y1 + frame*1.6 && fy < y1 + frame*1.6 + 0.05) || (fy < y0 - frame*1.6 && fy > y0 - frame*1.6 - 0.035))) c = vec3(0.84, 0.81, 0.74);
      if (inX*inY > 0.5) {
        float mull = (st==1||st==3) ? step(abs(fx-0.5),0.012)+step(abs(fy-(y0+y1)*0.5),0.018) : step(abs(fx-0.5)*sp, 0.03);
        float rnd = h21(vec2(col, fl) + floor(vPos.xz/53.0));
        // glass: a dim interior (some panes show curtains or blinds) plus the sky reflected more at grazing angles
        float fres = pow(1.0 - abs(dot(n, normalize(-vRel))), 4.0);
        vec3 inside = mix(vec3(0.07, 0.075, 0.08), vec3(0.42, 0.38, 0.32), step(0.72, rnd) * smoothstep(0.55, 0.85, fy));
        vec3 glass = mix(inside, uSky * 0.95 + vec3(0.04), 0.22 + 0.6 * fres);
        c = mix(glass, trim, min(mull,1.0));
        spec = 0.25;
        float lit = step(0.52, rnd);
        glow = vec3(1.0,0.78,0.45)*lit*uNight*(1.0-min(mull,1.0))*(0.7+0.3*rnd);
      }
    }
    // darken the base of walls: cheap contact shading
    c *= mix(0.72, 1.0, smoothstep(0.0, 2.2, v));
  }
  if (m == 10 && uMatOn > 0.0) {   // roofs: scanned slate / clay tile on slopes, gravel membrane on flat roofs; colour from the aerial photo
    vec4 ph = orthoAt(vPos.xz);
    vec3 base = ph.a > 0.0 && n.y > 0.25 ? mix(c, ph.rgb * 1.05, 0.7) : c;
    if (n.y < 0.97) {
      vec2 tg = normalize(vec2(-n.z, n.x) + 1e-5);
      float sl = max(sqrt(max(1.0 - n.y * n.y, 0.0)), 0.2);
      int L = (c.r > c.g * 1.35 && c.r > c.b * 1.6) ? 11 : 10;
      vec2 uv = vec2(dot(vPos.xz, tg), -vPos.y / sl) / uLM[L].w;
      vec3 t = texture(uMatA, vec3(uv, float(L))).rgb;
      c = base * mix(vec3(1.0), t / max(uLM[L].rgb, vec3(0.05)), 0.3 + 0.7 * near);
      n = bump(n, uv, matN(L, uv), 0.8 * near);
    } else {
      vec2 uv; vec3 t = matA(12, vPos.xz, uv);
      c = base * mix(vec3(1.0), t / max(uLM[12].rgb, vec3(0.05)), 0.3 + 0.6 * near);
    }
  } else if (m == 10) {   // (before the scans load) slate courses on slopes, gravel on flat roofs
    if (n.y < 0.97) {
      vec2 tg = normalize(vec2(-n.z, n.x) + 1e-5);
      float r = vPos.y / 0.2, row = floor(r);
      float col = floor((dot(vPos.xz, tg) + mod(row, 2.0) * 0.15) / 0.3);
      float edge = 1.0 - step(0.1, fract(r));
      c *= mix(1.0, (0.86 + 0.2 * h21(vec2(col, row))) * (1.0 - 0.22 * edge), near * 0.9 + 0.1);
    } else c *= 0.93 + 0.1 * vn(vPos.xz * 2.0) * (0.4 + 0.6 * near);
  }
  if (uMatOn > 0.0 && uGroundPass > 0.5 && m != 4 && m != 9) {
    // ground from scans: lawns are the scan's own colour, shaded by the aerial photo's large-scale light and dark;
    // hard surfaces take the aerial photo's colour (stains, patches, real paint) with the scan's detail and relief on top
    vec4 ph = orthoAt(vPos.xz);
    vec3 pc = ph.a > 0.0 ? ph.rgb : c;
    vec2 p = vPos.xz, uv;
    float mx = max(pc.r, max(pc.g, pc.b)), sat = (mx - min(pc.r, min(pc.g, pc.b))) / max(mx, 0.02);
    // a lawn colour: two mown grasses in patches, light/dark from the photo (worn lines, shade)
    vec2 uvA, uvB;
    vec3 ga = matA(0, p, uvA), gb = matA(1, p, uvB);
    vec3 lawn = mix(ga, gb, smoothstep(0.45, 0.95, vn(p * 0.045) * 0.7 + vn(p * 0.011) * 0.6));
    lawn *= ph.a > 0.0 ? clamp(1.0 + 0.9 * (lum(pc) - 0.3), 0.84, 1.14) : 1.0;
    lawn = mix(vec3(lum(lawn)), lawn, 0.82) * vec3(1.13, 1.12, 1.05);     // sunlit summer lawn, not neon
    vec3 tn = matN(0, uvA);
    int L = -1; float wHard = 0.0;
    if (m == 11) { c = lawn; }
    else if (m == 18) { L = 6; }
    else if (m == 12) L = 2;
    else if (m == 13) L = 4;
    else if (m == 14) L = (sat < 0.12 && lum(pc) > 0.42) ? 3 : 5;
    else if (m == 17) { c *= 0.97 + 0.06 * vn(p * 3.0); }      // road paint stays paint
    else {   // unmapped ground (yards, lots, verges): lawn where the photo shows soil or dormant grass, hard surface where it is grey
      float veg = smoothstep(0.1, 0.2, sat) * step(pc.b, pc.g + 0.03);
      L = lum(pc) < 0.33 ? 2 : 7; wHard = 1.0 - veg;
      if (veg > 0.999) { c = lawn; L = -1; }
    }
    if (L >= 0) {
      vec3 t = matA(L, p, uv);
      vec3 hard = pc * mix(vec3(1.0), t / max(uLM[L].rgb, vec3(0.05)), 0.35 + 0.65 * near);
      if (m == 16) { c = mix(lawn, hard, wHard); tn = mix(tn, matN(L, uv), wHard); uvA = mix(uvA, uv, wHard); }
      else { c = hard; tn = matN(L, uv); uvA = uv; }
    }
    if (m != 17) n = bump(n, uvA, tn, 0.85 * near);
  } else
  // the 2025 aerial photo: real pavement, markings, stains and roofs; on grass only its light/dark pattern (it was flown in early spring)
  if (uOrthoOn > 0.0 && (uGroundPass > 0.5 || (m == 10 && uMatOn <= 0.0))) {
    vec4 ph = orthoAt(vPos.xz);
    if (ph.a > 0.0) {
      vec3 pc = ph.rgb;
      if (m == 11) c *= clamp(0.55 + 1.35 * lum(pc), 0.6, 1.25);
      else if (m == 10) { if (n.y > 0.25) c = mix(c, pc * 1.05, 0.8 * ph.a); }
      else if (m != 4 && m != 9) c = mix(c, pc * 1.04, 0.82 * ph.a);
    }
  }
  if (uMatOn <= 0.0 && m == 11) {   // grass and open ground: large mottling + fine blades up close
    c *= 0.88 + 0.2 * vn(vPos.xz * 0.15) + 0.08 * (vn(vPos.xz * 3.0) - 0.5) * near;
  }
  if (uMatOn <= 0.0 && m == 12) {   // asphalt: aggregate speckle, patches
    c *= 0.93 + 0.1 * vn(vPos.xz * 0.3) + 0.1 * (h21(floor(vPos.xz * 12.0)) - 0.5) * near;
  }
  if (uMatOn <= 0.0 && m == 13) {   // brick pavers (Harvard Square sidewalks): herringbone-ish running bond
    float row = floor(vPos.z / 0.1), off = mod(row, 2.0) * 0.1;
    vec2 bf = vec2(fract((vPos.x + off) / 0.2), fract(vPos.z / 0.1));
    float j = max(1.0 - step(0.06, bf.x), 1.0 - step(0.1, bf.y));
    c = mix(c, mix(c * (0.85 + 0.25 * h21(vec2(floor((vPos.x + off) / 0.2), row))), c * 0.72, j), near);
  }
  if (uMatOn <= 0.0 && m == 14) {   // concrete slabs
    c *= 0.95 + 0.07 * h21(floor(vPos.xz / 1.5)) + 0.05 * (vn(vPos.xz * 4.0) - 0.5) * near;
  }
  if (m == 4) { // water: wind ripples bend the normal; fresnel mixes in the sky; the sun glints
    vec2 q = vPos.xz;
    float a = vn(q * 0.35 + vec2(uTime * 0.4, uTime * 0.25)) - 0.5, b = vn(q * 0.9 - vec2(uTime * 0.6, -uTime * 0.3)) - 0.5;
    n = normalize(vec3(a * 0.22 + b * 0.1, 1.0, (vn(q * 0.35 + 7.0 + uTime * 0.3) - 0.5) * 0.22 + b * 0.08));
    float fres = pow(1.0 - max(dot(n, normalize(-vRel)), 0.0), 3.0);
    c = mix(c, uSky * 1.05, 0.25 + 0.55 * fres);
    spec = 1.4;
  }
  if (m == 5) { c = mix(c, uSky*0.8, 0.35); spec = 0.5; }
  if (m == 3) glow = vec3(1.0,0.85,0.55)*(0.25+uNight*2.2);
  // snow: anything facing up turns white
  if (uSnow > 0.0 && m != 4 && m != 3) c = mix(c, vec3(0.93,0.95,0.98), uSnow*smoothstep(0.55,0.9,n.y));
  if (uWet > 0.0 && n.y > 0.9) c *= 1.0 - 0.25*uWet;
  float dif = max(dot(n, uSun), 0.0) * shadowAt(n);
  float hemi = 0.5 + 0.5*n.y;
  vec3 amb = mix(uGround, uSky, hemi);
  // how much sky this point sees: open lawns get it all, narrow streets, courtyards and the feet of walls much less
  float occ = 1.0;
  if (uGroundPass > 0.5) occ = aoAt(vPos.xz);
  else if (m == 1 || m == 5 || m == 15) occ = mix(aoAt(vPos.xz + n.xz * 1.5), 1.0, smoothstep(0.5, 18.0, vUV.y));
  occ = 0.3 + 0.7 * occ;
  amb *= occ;
  dif *= mix(1.0, occ, 0.25);
  vec3 lit = c*(uSunCol*dif + amb) + glow;
  if (spec > 0.0) {
    vec3 v = normalize(-vRel), h = normalize(uSun + v);
    lit += uSunCol*spec*pow(max(dot(n,h),0.0), m == 4 ? 220.0 : 40.0);
  }
  float d = length(vRel);
  float f = 1.0 - exp(-pow(d*uFogD, 1.6));
  // aerial perspective: haze glows warmer toward the sun
  vec3 fogC = uFog + uSunCol * 0.22 * pow(max(dot(normalize(vRel), uSun), 0.0), 6.0) * (1.0 - uNight);
  o = vec4(aces(mix(lit, fogC, clamp(f,0.0,1.0))), 1.0);
}`;

// shadow-map depth pass: same vertex shaders, a fragment shader that only honours cut-outs
const DEPTH_FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vRel; in vec4 vCol; in vec2 vUV; flat in vec4 vWin; flat in int vMat;
out vec4 o;
float h31(vec3 p){ p = fract(p*vec3(.1031,.1030,.0973)); p += dot(p,p.yxz+33.33); return fract((p.x+p.y)*p.z); }
void main(){
  if (vMat == 9 || vMat == 3) discard;
  if (vMat == 6 && h31(floor(vPos*7.0)) < 0.8) discard;
  if (vMat == 8) { float top = max(vWin.y/10.0, 0.6), v = vUV.y; if (!(fract(vUV.x/0.14) < 0.26 || v < 0.1 || v > top-0.1)) discard; }
  o = vec4(1.0);
}`;

const SKY_VS = `#version 300 es
layout(location=0) in vec2 aPos; uniform mat4 uInvVP; out vec3 vDir;
void main(){ vec4 p = uInvVP*vec4(aPos, 1.0, 1.0); vDir = p.xyz/p.w; gl_Position = vec4(aPos, 0.999, 1.0); }`;
const SKY_FS = `#version 300 es
precision highp float; in vec3 vDir; uniform vec3 uSun; uniform vec3 uZen; uniform vec3 uHor; uniform vec3 uSunCol; uniform float uNight; uniform float uCloud; uniform float uTime; out vec4 o;
float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
float hn(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hn(i), hn(i+vec2(1,0)), f.x), mix(hn(i+vec2(0,1)), hn(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
vec3 aces(vec3 x){ x *= 1.08; return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14), 0.0, 1.0); }
void main(){
  vec3 d = normalize(vDir);
  float t = clamp(d.y*1.6, 0.0, 1.0);
  vec3 c = mix(uHor, uZen, pow(t, 0.7));
  float s = max(dot(d, uSun), 0.0);
  c += uSunCol*(pow(s, 900.0)*6.0 + pow(s, 12.0)*0.18)*(1.0-uCloud*0.8);
  if (uNight > 0.3 && d.y > 0.0) { vec2 g = floor(d.xz/(d.y+0.3)*260.0); float st = step(0.9965, h(g)); c += vec3(st)*(uNight-0.3)*(1.0-uCloud); }
  // clouds: a drifting fbm layer projected on a dome; cover follows the live cloud reading
  if (d.y > 0.0) {
    vec2 uv = d.xz / (d.y + 0.12) * 1.6 + vec2(uTime * 0.012, uTime * 0.005);
    float cover = mix(0.62, 0.30, uCloud);
    float n = fbm(uv), n2 = fbm(uv + uSun.xz * 0.08);
    float a = smoothstep(cover, cover + 0.22, n) * smoothstep(0.0, 0.18, d.y);
    float lightK = clamp(0.55 + (n - n2) * 2.5, 0.25, 1.2);
    vec3 dayC = mix(vec3(0.78, 0.8, 0.85), vec3(1.0), lightK * 0.6) * (0.75 + 0.45 * max(uSun.y, 0.0));
    vec3 cc = mix(dayC + uSunCol * pow(s, 6.0) * 0.6, uHor * 0.6, uNight);
    c = mix(c, cc, a * (1.0 - uNight * 0.6));
  }
  if (d.y < 0.0) c = uHor;
  o = vec4(aces(c), 1.0);
}`;

function compile(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}

export function createRenderer(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance', alpha: false });
  if (!gl) throw new Error('This browser has no WebGL 2.');
  const world = compile(gl, WORLD_VS, WORLD_FS), inst = compile(gl, INST_VS, WORLD_FS), sky = compile(gl, SKY_VS, SKY_FS);
  const dWorld = compile(gl, WORLD_VS, DEPTH_FS), dInst = compile(gl, INST_VS, DEPTH_FS);
  // shadow map: depth texture with hardware comparison (PCF in the shader)
  let SM = null;
  const shadowMap = size => {
    if (SM && SM.size === size) return SM;
    if (SM) { gl.deleteTexture(SM.tex); gl.deleteFramebuffer(SM.fbo); }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    SM = { tex, fbo, size };
    return SM;
  };
  shadowMap(16);
  // aerial photo texture array (unit 1); a 1x1 placeholder until the tiles arrive
  let ORT = null;
  let orthoTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, orthoTex);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  // facade photo array (unit 3) and its per-layer info
  let facTex = gl.createTexture(); const FL = new Float32Array(64 * 4);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, facTex);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
  // scanned material arrays (units 4 albedo, 5 normal) and their per-layer info
  let matA = gl.createTexture(), matN = gl.createTexture(); const LM = new Float32Array(16 * 4); let matOn = 0;
  for (const t of [matA, matN]) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 255, 255])); }
  // ambient-occlusion grid (unit 2)
  const aoTex = gl.createTexture(); let AOG = new Float32Array([0, 0, 0, 0]);
  gl.bindTexture(gl.TEXTURE_2D, aoTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([255]));
  const skyVao = gl.createVertexArray(); gl.bindVertexArray(skyVao);
  const sb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, sb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  function upload(b, dynamic = false, mesh) {
    mesh = mesh || { vao: gl.createVertexArray(), vbo: gl.createBuffer(), n: 0 };
    gl.bindVertexArray(mesh.vao); gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(b.buf, 0, b.n * STRIDE), dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, STRIDE, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, STRIDE, 16);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, false, STRIDE, 24);
    mesh.ibo = mesh.ibo || gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, b.ix.subarray(0, b.ni), dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    mesh.n = b.ni;
    return mesh;
  }
  // instances: Float32Array of [x,y,z,yaw, sx,sy, r,g,b,mat(as bytes)] -> 6 floats + 4 bytes = 28 bytes
  function instances(mesh, data, count) {
    const m = { vao: gl.createVertexArray(), base: mesh, n: mesh.n, inst: count, ibuf: gl.createBuffer() };
    gl.bindVertexArray(m.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, STRIDE, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, STRIDE, 16);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, false, STRIDE, 24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.ibuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 28, 0); gl.vertexAttribDivisor(4, 1);
    gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 2, gl.FLOAT, false, 28, 16); gl.vertexAttribDivisor(5, 1);
    gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 4, gl.UNSIGNED_BYTE, true, 28, 24); gl.vertexAttribDivisor(6, 1);
    gl.bindVertexArray(null);
    return m;
  }
  function setEnv(u, env, cam, VP) {
    gl.uniformMatrix4fv(u.uVP, false, VP); gl.uniform3fv(u.uCam, cam.pos);
    gl.uniform3fv(u.uSun, env.sun); gl.uniform3fv(u.uSunCol, env.sunLight); gl.uniform3fv(u.uSky, env.skyAmb);
    gl.uniform3fv(u.uGround, env.groundAmb); gl.uniform3fv(u.uFog, env.fog); gl.uniform1f(u.uFogD, env.fogD);
    gl.uniform1f(u.uNight, env.night); gl.uniform1f(u.uTime, env.time); gl.uniform1f(u.uSnow, env.snow); gl.uniform1f(u.uWet, env.wet);
    gl.uniform1f(u.uClipY, -1e9);
    gl.uniform1f(u.uShadowOn, env.shadow ? env.shadow.strength : 0);
    if (env.shadow) { gl.uniformMatrix4fv(u.uShadowVP, false, env.shadow.VP); gl.uniform3fv(u.uShadowEye, env.shadow.eye); }
    gl.uniform1i(u.uShadow, 0);
    if (u.uAO) { gl.uniform1i(u.uAO, 2); gl.uniform4fv(u.uAOG, AOG); }
    if (u.uMatA) { gl.uniform1i(u.uMatA, 4); gl.uniform1i(u.uMatN, 5); gl.uniform4fv(u['uLM[0]'] || u.uLM, LM); gl.uniform1f(u.uMatOn, matOn); }
    if (u.uFacade) { gl.uniform1i(u.uFacade, 3); gl.uniform4fv(u['uFL[0]'] || u.uFL, FL); }
    if (u.uOrtho) { gl.uniform1i(u.uOrtho, 1); gl.uniform1f(u.uOrthoOn, ORT ? ORT.on : 0); if (ORT) { gl.uniform4f(u.uOG, ORT.x0, ORT.z0, ORT.s, ORT.pad); gl.uniform2f(u.uON, ORT.nx, ORT.nz); } }
  }
  const ID = M4.trs(0, 0, 0);
  return {
    gl, upload, instances,
    // aerial photo tiles: meta from public/data/ortho/meta.json, images in meta.files order (ImageBitmap/HTMLImageElement)
    setOrtho(meta, images, size) {
      const n = size || meta.n, L = images.length;
      const levels = Math.floor(Math.log2(n)) + 1;
      // immutable storage can't be resized, so make a fresh texture for the real tiles
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, n, n, L);
      images.forEach((im, k) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, k, n, n, 1, gl.RGBA, gl.UNSIGNED_BYTE, im));
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      gl.deleteTexture(orthoTex); orthoTex = t;
      ORT = { on: 1, x0: meta.x0, z0: meta.z0, s: meta.s, pad: meta.pad, nx: meta.nx, nz: meta.nz };
    },
    // facade layers: info[k] = { w, h, tile, style }; until images arrive each layer falls back to its procedural style
    setFacadeInfo(info) { info.slice(0, 64).forEach((f, k) => FL.set([0, f.h, f.b || 0, (f.style || 0) + (f.tile ? 16 : 0)], k * 4)); this._fi = info; },
    setFacades(images, W, H) {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      const L = Math.min(64, images.length), levels = Math.floor(Math.log2(Math.max(W, H))) + 1;
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, W, H, L);
      for (let k = 0; k < L; k++) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, k, W, H, 1, gl.RGBA, gl.UNSIGNED_BYTE, images[k]);
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      gl.deleteTexture(facTex); facTex = t;
      (this._fi || []).slice(0, L).forEach((f, k) => { FL[k * 4] = f.w; });
    },
    // scanned materials: meta = public/tex/mat/manifest.json, albedo/normal image lists in layer order
    setMaterials(meta, albedo, normal, AS, NS) {
      const mk = (imgs, S) => {
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(S)) + 1, gl.RGBA8, S, S, imgs.length);
        imgs.forEach((im, k) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, k, S, S, 1, gl.RGBA, gl.UNSIGNED_BYTE, im));
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
        if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        return t;
      };
      gl.deleteTexture(matA); gl.deleteTexture(matN);
      matA = mk(albedo, AS); matN = mk(normal, NS);
      meta.layers.slice(0, 16).forEach((l, k) => LM.set([l.mean[0] / 255, l.mean[1] / 255, l.mean[2] / 255, l.size], k * 4));
      matOn = 1;
    },
    setAO(data, nx, nz, x0, z0, d) {
      gl.bindTexture(gl.TEXTURE_2D, aoTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, nx, nz, 0, gl.RED, gl.UNSIGNED_BYTE, data);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      AOG = new Float32Array([x0, z0, nx * d, nz * d]);
    },
    setOrthoOn(v) { if (ORT) ORT.on = v ? 1 : 0; },
    drop(m) { if (!m) return; gl.deleteVertexArray(m.vao); if (m.ibuf) gl.deleteBuffer(m.ibuf); },
    frame(env, cam, passes, shadow) {
      const w = canvas.width, h = canvas.height;
      env.shadow = null;
      if (shadow && shadow.items.length) {
        const sm = shadowMap(shadow.size);
        gl.bindFramebuffer(gl.FRAMEBUFFER, sm.fbo);
        gl.viewport(0, 0, sm.size, sm.size);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 3);
        let curP = null;
        for (const it of shadow.items) {
          // [trees.js] items may draw themselves into the shadow map (src/trees.js drawShadow)
          if (it.drawShadow) { it.drawShadow({ VP: shadow.VP, eye: shadow.eye }); curP = null; continue; }
          const m = it.mesh;
          if (!m || !m.n) continue;
          const prog = m.inst ? dInst : dWorld;
          if (curP !== prog) { curP = prog; gl.useProgram(prog.p); gl.uniformMatrix4fv(prog.u.uVP, false, shadow.VP); gl.uniform3fv(prog.u.uCam, shadow.eye); }
          if (!m.inst) gl.uniformMatrix4fv(prog.u.uModel, false, it.model || ID);
          if (prog.u.uClipY) gl.uniform1f(prog.u.uClipY, -1e9);
          gl.bindVertexArray(m.vao);
          if (m.inst) gl.drawElementsInstanced(gl.TRIANGLES, m.n, gl.UNSIGNED_INT, 0, m.inst);
          else gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_INT, 0);
        }
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        env.shadow = { VP: shadow.VP, eye: shadow.eye, strength: shadow.strength };
      }
      gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D_ARRAY, matN);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D_ARRAY, matA);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D_ARRAY, facTex);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, aoTex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, orthoTex);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, SM.tex);
      gl.viewport(0, 0, w, h);
      gl.clearColor(env.fog[0], env.fog[1], env.fog[2], 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const P = M4.persp(cam.fov, w / h, cam.near, cam.far), V = M4.look(cam.dir[0], cam.dir[1], cam.dir[2]);
      const VP = M4.mul(P, V);
      // sky
      gl.disable(gl.DEPTH_TEST); gl.useProgram(sky.p); gl.bindVertexArray(skyVao);
      gl.uniformMatrix4fv(sky.u.uInvVP, false, M4.inv(VP));
      gl.uniform3fv(sky.u.uSun, env.sun); gl.uniform3fv(sky.u.uZen, env.zenith); gl.uniform3fv(sky.u.uHor, env.horizon);
      gl.uniform3fv(sky.u.uSunCol, env.sunCol); gl.uniform1f(sky.u.uNight, env.night); gl.uniform1f(sky.u.uCloud, env.cloud); gl.uniform1f(sky.u.uTime, env.time);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // world
      let cur = null;
      for (const ps of passes) {
        if (ps.depth) { gl.enable(gl.DEPTH_TEST); gl.depthMask(true); } else { gl.disable(gl.DEPTH_TEST); gl.depthMask(false); }
        if (ps.add) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); } else gl.disable(gl.BLEND);
        for (const it of ps.items) {
          // [trees.js] items may draw themselves (src/trees.js draw); they get the shadow map texture too
          if (it.draw) { it.draw({ VP, cam: cam.pos, dir: cam.dir, fov: cam.fov, env, shadow: env.shadow && { ...env.shadow, tex: SM.tex } }); cur = null; continue; }
          const m = it.mesh;
          if (!m || !m.n || it.hidden) continue;
          const prog = m.inst ? inst : world;
          if (cur !== prog) { cur = prog; gl.useProgram(prog.p); setEnv(prog.u, env, cam, VP); }
          if (!m.inst) gl.uniformMatrix4fv(prog.u.uModel, false, it.model || ID);
          gl.uniform1f(prog.u.uClipY, it.clipY ?? -1e9);
          if (prog.u.uGroundPass) gl.uniform1f(prog.u.uGroundPass, ps.depth ? 0 : 1);
          gl.bindVertexArray(m.vao);
          if (m.inst) gl.drawElementsInstanced(gl.TRIANGLES, m.n, gl.UNSIGNED_INT, 0, m.inst);
          else gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_INT, 0);
        }
      }
      gl.depthMask(true); gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
      return VP;
    },
  };
}
