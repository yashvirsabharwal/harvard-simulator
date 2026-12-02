// Standalone test bench for src/trees.js: a lawn with paths, a few hundred trees of each species, the game's sun,
// sky, fog and tone mapping, and a shadow map. Serve the repo root and open tests/trees.html?view=yard&season=2
// (views: yard, species, under, aerial, far, backlit, close; season 0-4; hour; q quality 0-2; w/h canvas size).
// tests/trees-shot.cjs drives it headless and writes screenshots.
import { createTrees } from '../src/trees.js';
import { createEnv } from '../src/env.js';
import { M4 } from '../src/gl.js';

const Q = new URLSearchParams(location.search);
const W = +(Q.get('w') || innerWidth), H = +(Q.get('h') || innerHeight);
const canvas = document.getElementById('gl');
canvas.width = W; canvas.height = H; canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: true });

const compile = (vs, fs) => {
  const p = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    gl.attachShader(p, sh);
  }
  gl.linkProgram(p);
  const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name; u[nm] = gl.getUniformLocation(p, nm); }
  return { p, u };
};

// sky: the game's sky shader (src/gl.js SKY_FS), copied so this page needs nothing from the renderer
const sky = compile(`#version 300 es
layout(location=0) in vec2 aPos; uniform mat4 uInvVP; out vec3 vDir;
void main(){ vec4 p = uInvVP*vec4(aPos, 1.0, 1.0); vDir = p.xyz/p.w; gl_Position = vec4(aPos, 0.999, 1.0); }`, `#version 300 es
precision highp float; in vec3 vDir; uniform vec3 uSun; uniform vec3 uZen; uniform vec3 uHor; uniform vec3 uSunCol; uniform float uNight; uniform float uCloud; uniform float uTime; out vec4 o;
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
}`);
const skyVao = gl.createVertexArray(); gl.bindVertexArray(skyVao);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

// ground: lawn (the world shader's grass mottling) with gravel paths, receiving shadows
const ground = compile(`#version 300 es
layout(location=0) in vec2 aXZ; uniform mat4 uVP; uniform vec3 uCam; out vec3 vPos; out vec3 vRel;
void main(){ vPos = vec3(aXZ.x, 0.0, aXZ.y); vRel = vPos - uCam; gl_Position = uVP * vec4(vRel, 1.0); }`, `#version 300 es
precision highp float; in vec3 vPos; in vec3 vRel;
uniform vec3 uSun; uniform vec3 uSunCol; uniform vec3 uSky; uniform vec3 uGround; uniform vec3 uFog; uniform float uFogD;
uniform highp sampler2DShadow uShadow; uniform mat4 uShadowVP; uniform vec3 uShadowEye; uniform float uShadowOn; uniform float uSnow;
out vec4 o;
float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
vec3 aces(vec3 x){ x *= 1.08; return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14), 0.0, 1.0); }
float shadowAt(){
  if (uShadowOn <= 0.0) return 1.0;
  vec4 q = uShadowVP * vec4(vPos - uShadowEye, 1.0); vec3 p = q.xyz / q.w * 0.5 + 0.5;
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  vec2 t = 1.0 / vec2(textureSize(uShadow, 0)); float s = 0.0;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) s += texture(uShadow, vec3(p.xy + vec2(i, j) * t * 1.2, p.z - 0.0006));
  vec2 e = min(p.xy, 1.0 - p.xy);
  return mix(1.0, s / 9.0, uShadowOn * smoothstep(0.0, 0.08, min(e.x, e.y)));
}
void main(){
  float dist = length(vRel), near = 1.0 - smoothstep(14.0, 55.0, dist);
  vec3 c = vec3(0.315, 0.425, 0.15) * 1.12;   // the game's scanned lawn: rgb(94,127,38)..(67,90,39), brightened 1.12x
  c *= 0.88 + 0.2 * vn(vPos.xz * 0.15) + 0.08 * (vn(vPos.xz * 3.0) - 0.5) * near;
  // gravel paths: a cross through the lawn and a ring
  float pathD = min(min(abs(vPos.x - 4.0), abs(vPos.z + 2.0)), abs(length(vPos.xz - vec2(4.0, -2.0)) - 46.0));
  if (pathD < 1.6) c = vec3(0.70, 0.66, 0.58) * (0.93 + 0.1 * vn(vPos.xz * 0.3));
  if (uSnow > 0.0) c = mix(c, vec3(0.93, 0.95, 0.98), uSnow);
  float dif = max(uSun.y, 0.0) * shadowAt();
  vec3 lit = c * (uSunCol * dif + uSky);
  float f = 1.0 - exp(-pow(dist * uFogD, 1.6));
  o = vec4(aces(mix(lit, uFog, clamp(f, 0.0, 1.0))), 1.0);
}`);
const gVao = gl.createVertexArray(); gl.bindVertexArray(gVao);
{
  const n = 64, e = 1500, v = [], idx = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { const f = k => Math.sign(k / n - 0.5) * Math.pow(Math.abs(k / n - 0.5) * 2, 2) * e; v.push(f(i), f(j)); }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i; idx.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
  gVao.n = idx.length;
}
gl.bindVertexArray(null);

// shadow map, as src/gl.js makes it
const SM = 2048;
const smTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, smTex);
gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SM, SM);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
const smFbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, smFbo);
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, smTex, 0);
gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); gl.bindFramebuffer(gl.FRAMEBUFFER, null);

// ---------------------------------------------------------------- trees
const rnd = (() => { let a = 12345; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; })();
const T = { x: [], y: [], z: [], h: [], r: [], g: [] };
const add = (x, z, g, h, r) => { T.x.push(x); T.y.push(0); T.z.push(z); T.g.push(g); T.h.push(h); T.r.push(r); };
const SPEC = { elm: [7, 22, 28, 8, 11], maple: [2, 12, 17, 5, 7], oak: [3, 17, 23, 7.5, 10], linden: [4, 12, 17, 4.5, 6], locust: [5, 12, 16, 5, 7], conifer: [1, 12, 18, 3, 4.5] };
const sized = k => { const s = SPEC[k], t = rnd(); return [s[0], s[1] + (s[2] - s[1]) * t, s[3] + (s[4] - s[3]) * (t * 0.7 + rnd() * 0.3)]; };
// the "Yard": elms lining the paths, mixed broadleaves on the lawns
for (let z = -150; z <= 150; z += 15) for (const side of [-1, 1]) { const [g, h, r] = sized(rnd() < 0.8 ? 'elm' : 'oak'); add(4 + side * (6 + rnd() * 3), z + rnd() * 5, g, h, r); }
for (let x = -150; x <= 150; x += 16) for (const side of [-1, 1]) { if (Math.abs(x - 4) < 12) continue; const [g, h, r] = sized(rnd() < 0.75 ? 'elm' : 'linden'); add(x + rnd() * 5, -2 + side * (6.5 + rnd() * 3), g, h, r); }
for (let k = 0; k < 160; k++) {
  const x = (rnd() - 0.5) * 300, z = (rnd() - 0.5) * 300;
  if (Math.abs(x - 4) < 12 || Math.abs(z + 2) < 12) continue;
  const kinds = ['elm', 'elm', 'maple', 'maple', 'oak', 'linden', 'locust'];
  const [g, h, r] = sized(kinds[Math.floor(rnd() * kinds.length)]); add(x, z, g, h, r);
}
// species row (for the "species" view): one of each, then a second rank
const rowZ = 330;
['elm', 'maple', 'oak', 'linden', 'locust', 'conifer'].forEach((k, i) => { for (let j = 0; j < 3; j++) { const [g, h, r] = sized(k); add(-110 + i * 44 + (j - 1) * 13, rowZ + j * 16 + (j === 1 ? 6 : 0), g, h, r); } });
// distant woods for LOD 1 / 2 (a few hundred of every kind)
for (let k = 0; k < 1500; k++) {
  const a = rnd() * Math.PI * 2, d = 260 + rnd() * 600, x = Math.cos(a) * d, z = Math.sin(a) * d;
  if (z > 280 && z < 430 && Math.abs(x) < 170) continue;
  const kinds = ['elm', 'maple', 'oak', 'linden', 'locust', 'conifer', 'elm', 'maple'];
  const [g, h, r] = sized(kinds[Math.floor(rnd() * kinds.length)]); add(x, z, g, h, r);
}

const quality = +(Q.get('q') ?? 1);
const trees = createTrees(gl, { base: '../public/tex/trees/', quality });
trees.setInstances(T);
trees.setSeason(+(Q.get('season') ?? 2));

// ---------------------------------------------------------------- env + camera
const env = createEnv();
env.weatherMode = Q.get('weather') || 'clear';
const hour = +(Q.get('hour') ?? 15.5);
// a July afternoon in Cambridge (EDT = UTC-4)
env.date = () => new Date(Date.UTC(2026, 6, 10, Math.floor(hour) + 4, Math.round((hour % 1) * 60)));
env.update(+(Q.get('t') ?? 3));

const VIEWS = {   // eye, target, fov (deg)
  yard: [[4, 1.7, 70], [4, 9, -60], 62],
  species: [[0, 5, 262], [0, 11, 345], 64],
  under: [[-3.5, 1.7, 14], [10, 22, 22], 70],
  aerial: [[-140, 90, 180], [10, 0, 10], 55],
  far: [[0, 30, -200], [0, 5, 400], 55],
  backlit: [[4, 1.7, -40], [4, 12, 60], 62],
  close: [[-96, 1.7, 312], [-110, 12, 346], 60],
};

function render(viewName = Q.get('view') || 'yard', extra = {}) {
  const [eye, tgt, fovD] = VIEWS[viewName] || VIEWS.yard;
  if (extra.season !== undefined) trees.setSeason(extra.season);
  const dir = [tgt[0] - eye[0], tgt[1] - eye[1], tgt[2] - eye[2]];
  const fov = fovD * Math.PI / 180;
  const VP = M4.mul(M4.persp(fov, W / H, 0.25, 5000), M4.look(...dir));
  // shadows: 230 m square around the viewer (like quality 1 in the game)
  const Rr = 120, texel = 2 * Rr / SM;
  const ctr = [Math.round((eye[0] + dir[0] * 0.15) / texel) * texel, 0, Math.round((eye[2] + dir[2] * 0.15) / texel) * texel];
  const s = env.sun;
  const sEye = [ctr[0] + s[0] * 700, s[1] * 700, ctr[2] + s[2] * 700];
  const sVP = M4.mul(M4.ortho(Rr, 1, 1500), M4.look(-s[0], -s[1], -s[2]));
  const t0 = performance.now();
  gl.bindFramebuffer(gl.FRAMEBUFFER, smFbo); gl.viewport(0, 0, SM, SM); gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 3);
  trees.drawShadow({ VP: sVP, eye: sEye, center: eye, radius: Rr, env });
  gl.disable(gl.POLYGON_OFFSET_FILL); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  gl.clearColor(...env.fog, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.disable(gl.DEPTH_TEST);
  gl.useProgram(sky.p); gl.bindVertexArray(skyVao);
  gl.uniformMatrix4fv(sky.u.uInvVP, false, M4.inv(VP));
  gl.uniform3fv(sky.u.uSun, env.sun); gl.uniform3fv(sky.u.uZen, env.zenith); gl.uniform3fv(sky.u.uHor, env.horizon);
  gl.uniform3fv(sky.u.uSunCol, env.sunCol); gl.uniform1f(sky.u.uNight, env.night); gl.uniform1f(sky.u.uCloud, env.cloud); gl.uniform1f(sky.u.uTime, env.time);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.enable(gl.DEPTH_TEST);
  const shadow = { tex: smTex, VP: sVP, eye: sEye, strength: 1 };
  gl.useProgram(ground.p); gl.bindVertexArray(gVao);
  gl.uniformMatrix4fv(ground.u.uVP, false, VP); gl.uniform3fv(ground.u.uCam, eye);
  for (const [k, v] of [['uSun', env.sun], ['uSunCol', env.sunLight], ['uSky', env.skyAmb], ['uGround', env.groundAmb], ['uFog', env.fog], ['uShadowEye', sEye]]) gl.uniform3fv(ground.u[k], v);
  gl.uniform1f(ground.u.uFogD, env.fogD); gl.uniform1f(ground.u.uShadowOn, 1); gl.uniform1f(ground.u.uSnow, env.snow);
  gl.uniformMatrix4fv(ground.u.uShadowVP, false, sVP);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, smTex); gl.uniform1i(ground.u.uShadow, 0); gl.activeTexture(gl.TEXTURE0);
  gl.drawElements(gl.TRIANGLES, gVao.n, gl.UNSIGNED_INT, 0);
  trees.draw({ VP, cam: eye, dir, fov, env, shadow });
  gl.finish();
  const ms = performance.now() - t0;
  return { ms: Math.round(ms), ...trees.stats, samples: gl.getParameter(gl.SAMPLES), err: gl.getError(), n: T.x.length };
}

window.T = { ready: trees.loading.then(() => true), render, trees, env, views: Object.keys(VIEWS) };
trees.loading.then(() => { const st = render(); document.getElementById('info').textContent = JSON.stringify(st); });
