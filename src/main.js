import { createRenderer, M4 } from './gl.js';
import { loadWorld } from './data.js';
import { buildWorld, seasonFor } from './world.js';
import { createPhysics } from './physics.js';
import { createPlayer, createAvatar, avatarItems, MOVE_DEFAULTS } from './player.js';
import { createEnv, createPrecip, bostonParts } from './env.js';
import { createUI, createTitle, store } from './ui.js';
import { createTrees } from './trees.js';   // [trees.js]

const bar = document.getElementById('bar'), note = document.getElementById('note');
const say = m => { note.textContent = m; note.classList.add('on'); };

// view-frustum planes (camera-relative) from a column-major view-projection matrix
function planes(m) {
  const r = i => [m[i], m[4 + i], m[8 + i], m[12 + i]];
  const r0 = r(0), r1 = r(1), r2 = r(2), r3 = r(3), out = [];
  for (const [a, s] of [[r0, 1], [r0, -1], [r1, 1], [r1, -1], [r2, 1], [r2, -1]]) out.push(r3.map((v, k) => v + s * a[k]));
  return out;
}
function boxVisible(P, mn, mx, cam) {
  for (const p of P) {
    const x = (p[0] >= 0 ? mx[0] : mn[0]) - cam[0], y = (p[1] >= 0 ? mx[1] : mn[1]) - cam[1], z = (p[2] >= 0 ? mx[2] : mn[2]) - cam[2];
    if (p[0] * x + p[1] * y + p[2] * z + p[3] < 0) return false;
  }
  return true;
}
function boxDist(mn, mx, c) {
  const dx = Math.max(mn[0] - c[0], 0, c[0] - mx[0]), dz = Math.max(mn[2] - c[2], 0, c[2] - mx[2]);
  return Math.hypot(dx, dz);
}

async function main() {
  const canvas = document.getElementById('gl');
  const R = createRenderer(canvas);
  const facP = fetch(`tex/facades/manifest.json?v=${globalThis.__dataV || 1}`).then(r => r.ok ? r.json() : []).catch(() => []);
  const W = await loadWorld(`data/world.bin.gz?v=${globalThis.__dataV || 1}`, f => { bar.style.transform = `scaleX(${0.75 * f})`; });
  W.facades = await facP;
  bar.style.transform = 'scaleX(0.85)';
  await new Promise(r => setTimeout(r, 30));      // let the bar paint before the synchronous build

  const t0 = performance.now();
  const world = buildWorld(W, R);
  const physics = createPhysics(world, W);
  console.info('world built in', Math.round(performance.now() - t0), 'ms', world.stats);

  // facade photos: each wall falls back to its procedural style until its photo arrives
  if (world.facadeInfo.length) {
    R.setFacadeInfo(world.facadeInfo);
    (async () => {
      try {
        const small = matchMedia('(pointer: coarse)').matches, w = small ? 512 : 1024, h = small ? 256 : 512, v = globalThis.__dataV || 1;
        const imgs = await Promise.all(W.facades.slice(0, 64).map(async f => createImageBitmap(await (await fetch(`tex/facades/${f.file}?v=${v}`)).blob(), { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' })));
        R.setFacades(imgs, w, h);
        for (const im of imgs) im.close && im.close();
      } catch (e) { console.warn('facade photos unavailable', e); }
    })();
  }
  // scanned CC0 materials (grass, asphalt, concrete, brick, slate…); the drawn-in-shader patterns until they arrive
  (async () => {
    try {
      const v = globalThis.__dataV || 1, meta = await (await fetch(`tex/mat/manifest.json?v=${v}`)).json();
      const small = matchMedia('(pointer: coarse)').matches, AS = small ? meta.albedo / 2 : meta.albedo, NS = small ? meta.normal / 2 : meta.normal;
      const load = (f, S) => fetch(`tex/mat/${f}?v=${v}`).then(r => r.blob()).then(b => createImageBitmap(b, { resizeWidth: S, resizeHeight: S, resizeQuality: 'high', colorSpaceConversion: 'none' }));
      const [alb, nor] = await Promise.all([Promise.all(meta.layers.map((_, k) => load(`a${k}.webp`, AS))), Promise.all(meta.layers.map((_, k) => load(`n${k}.webp`, NS)))]);
      R.setMaterials(meta, alb, nor, AS, NS);
      for (const im of [...alb, ...nor]) im.close && im.close();
    } catch (e) { console.warn('material textures unavailable', e); }
  })();
  // sky view factor (ambient occlusion), row-delta coded mod 256
  if (W.A.ao && W.ao) {
    const { nx, nz, d } = W.ao, src = W.A.ao, ao = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) { let acc = 0; for (let i = 0; i < nx; i++) { acc = (acc + src[j * nx + i]) & 255; ao[j * nx + i] = acc; } }
    R.setAO(ao, nx, nz, W.lg[0], W.lg[1], d);
  }
  // the 2025 aerial photo, streamed in after the world is up (about 6 MB); phones get half-resolution tiles
  (async () => {
    try {
      const v = globalThis.__dataV || 1, meta = await (await fetch(`data/ortho/meta.json?v=${v}`)).json();
      const small = matchMedia('(pointer: coarse)').matches || store.get('quality', 1) === 0, n = small ? meta.n / 2 : meta.n;
      const imgs = await Promise.all(meta.files.map(async f => createImageBitmap(await (await fetch(`data/ortho/${f}?v=${v}`)).blob(), small ? { resizeWidth: n, resizeHeight: n, resizeQuality: 'high' } : {})));
      R.setOrtho(meta, imgs, n);
      for (const im of imgs) im.close && im.close();
    } catch (e) { console.warn('aerial photo unavailable', e); }
  })();

  const env = createEnv();
  env.fetchWeather();
  setInterval(() => env.fetchWeather(), 15 * 60e3);

  // trees follow the real season unless the player picks one
  let seasonMode = store.get('season', 2), trees = [];   // summer by default; 'live' follows the date
  // [trees.js] photo-textured trees; the old instanced crowns are drawn only until its textures have loaded
  const Trees = createTrees(R.gl, { base: 'tex/trees/', quality: store.get('quality', matchMedia('(pointer: coarse)').matches ? 0 : 1) });
  Trees.setInstances(world.inst.treeData);
  Trees.loading.catch(e => console.warn(e));
  const applySeason = () => {
    const p = bostonParts();
    const s = seasonMode === 'live' ? seasonFor(new Date(p.y, p.mo, p.d)) : seasonMode;
    env.leafy = s !== 0;
    for (const g of trees) for (const m of g.meshes) if (m) R.drop(m);
    trees = world.inst.trees(s);
    Trees.setSeason(s);   // [trees.js]
  };
  applySeason();

  const look = store.get('look', { hoodie: 0, skin: 1, hair: 0, pants: 0 });
  let avatar = createAvatar(R, look);
  const cfg = { ...MOVE_DEFAULTS, ...store.get('move', {}) };
  // spawn: a shared link (#@x,z,heading) or the John Harvard statue
  const spawnPl = W.pl.find(p => p[0] === 'John Harvard Statue') || W.pl[0];
  let spawn = [spawnPl[1], spawnPl[2], Math.atan2(spawnPl[3] - spawnPl[1], spawnPl[4] - spawnPl[2])];
  const m = /^#@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(-?\d+(?:\.\d+)?))?/.exec(location.hash);
  if (m) {
    const x = +m[1], z = +m[2], b = W.bounds;
    if (x > b[0] && x < b[2] && z > b[1] && z < b[3] && !physics.insideBuilding(x, z)) spawn = [x, z, m[3] ? +m[3] * Math.PI / 180 : 0];
  }
  const player = createPlayer(physics, spawn, cfg);

  let quality = store.get('quality', matchMedia('(pointer: coarse)').matches ? 0 : 1);
  const DRAW = [{ city: 900, trees: 450, dpr: 1 }, { city: 1500, trees: 800, dpr: 1.5 }, { city: 2600, trees: 1300, dpr: 2 }];
  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, DRAW[quality].dpr);
    canvas.width = Math.round(canvas.clientWidth * dpr); canvas.height = Math.round(canvas.clientHeight * dpr);
  };
  addEventListener('resize', resize); resize();

  // multiplayer is optional and lazy: the game never waits for it
  let net = null;
  const peerAvatars = new Map();   // look key -> avatar meshes
  const avatarFor = lk => {
    const k = `${lk.hoodie}|${lk.skin}|${lk.hair}|${lk.pants}`;
    let a = peerAvatars.get(k);
    if (!a) { a = createAvatar(R, lk); peerAvatars.set(k, a); }
    return a;
  };
  const startNet = async () => {
    if (net || store.get('mp', true) === false) return;
    try {
      const mod = await import('./net.js');
      net = await mod.startNet({
        getLocal: () => ({ x: player.x, y: player.y, z: player.z, yaw: player.yaw, speed: player.speed, fly: player.fly, surf: player.surf, run: player.run }),
        look, name: store.get('name', ''), onChange: n => ui.setOnline(n),
      });
    } catch (e) { console.warn('multiplayer unavailable', e); net = null; }
  };

  let playing = false, paused = false;
  const ctx = {
    env, player, cfg, get quality() { return quality; }, get seasonMode() { return seasonMode; },
    teleport: (x, z, yaw) => player.teleport(x, z, yaw),
    paused: v => { paused = v; if (v && document.pointerLockElement) document.exitPointerLock(); },
    playing: () => playing,
    setSeason: v => { seasonMode = v; store.set('season', v); applySeason(); },
    setQuality: v => { quality = v; store.set('quality', v); resize(); Trees.setQuality(v); },   // [trees.js]
    setMove: (k, v) => { cfg[k] = v; const o = {}; for (const key in cfg) if (cfg[key] !== MOVE_DEFAULTS[key]) o[key] = cfg[key]; store.set('move', o); },
    resetMove: () => { Object.assign(cfg, MOVE_DEFAULTS); store.set('move', {}); },
    setName: n => { store.set('name', n); net?.setName(n); },
    setMultiplayer: on => { store.set('mp', on); if (on) startNet(); else { net?.stop(); net = null; ui.setOnline(-1); } },
    get net() { return net; },
    shareLink: () => `${location.origin}${location.pathname}#@${player.x.toFixed(1)},${player.z.toFixed(1)},${Math.round(((player.camYaw + Math.PI) * 180 / Math.PI) % 360)}`,
  };
  const ui = createUI(W, ctx);
  const precip = createPrecip(document.getElementById('fx'));
  const title = createTitle(() => {
    playing = true; title.hide(); document.body.classList.add('in-game');
    if (!ui.coarse) ui.toast('Click to look around · WASD to walk · M for the map', 4200);
    if (m) history.replaceState(null, '', location.pathname);
    startNet();
  }, look, l => { store.set('look', l); avatar = createAvatar(R, l); net?.setLook(l); });

  // mouse look: pointer lock on desktop, drag as a fallback
  let drag = null;
  canvas.addEventListener('mousedown', e => {
    if (!playing || ui.coarse) return;
    if (canvas.requestPointerLock && !document.pointerLockElement) { try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch { /* fine */ } }
    drag = [e.clientX, e.clientY];
  });
  addEventListener('mouseup', () => { drag = null; });
  addEventListener('mousemove', e => {
    if (!playing || paused) return;
    if (document.pointerLockElement === canvas) player.look(e.movementX, e.movementY);
    else if (drag) { player.look(e.clientX - drag[0], e.clientY - drag[1]); drag = [e.clientX, e.clientY]; }
  });
  canvas.addEventListener('wheel', e => { if (playing) { player.zoom(e.deltaY); e.preventDefault(); } }, { passive: false });
  addEventListener('keydown', e => {
    if (!playing || e.target?.tagName === 'INPUT') return;
    if (e.code === 'KeyP') document.body.classList.toggle('photo');
    if (e.code === 'KeyE') interact();
  });

  // John Harvard's left foot: rub it for luck (everyone does)
  const statue = W.lm.find(l => l[0] === 'statue');
  let rubs = store.get('rubs', 0);
  const nearFoot = () => statue && Math.hypot(player.x - (statue[1] + Math.sin(statue[3]) * 1.8), player.z - (statue[2] + Math.cos(statue[3]) * 1.8)) < 2.6;
  const interact = () => {
    if (!nearFoot()) return;
    rubs++; store.set('rubs', rubs);
    const lines = ['Good luck on your exams.', 'The foot gleams a little brighter.', 'Tradition upheld.', 'Veritas, probably.'];
    ui.toast(`You rubbed John Harvard's foot (${rubs}×). ${lines[rubs % lines.length]}`, 3200);
  };
  ui.onInteract = interact;

  let last = performance.now(), fps = 60, frames = 0;
  const start = last;
  const stat = { drawn: 0, tiles: 0 };
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const t = (now - start) / 1000;
    env.update(t);
    let cam;
    if (!playing) {
      // title flyover: a slow orbit over the Yard
      const a = t * 0.045 + 0.6, r = 260;
      const cx = 40 + Math.sin(a) * r, cz = -40 + Math.cos(a) * r, cy = world.H(cx, cz) + 95;
      const tx = 40, tz = -40, ty = world.H(tx, tz) + 15;
      cam = { pos: [cx, cy, cz], dir: [tx - cx, ty - cy, tz - cz] };
    } else {
      if (!paused) player.update(dt, ui.touch.move);
      cam = player.camera(physics);
      ui.updateLocation(player.x, player.z, t);
      ui.drawMini(player, player.camYaw, net);
      ui.prompt(nearFoot() ? (ui.coarse ? 'Tap here to rub the foot' : 'Press E to rub the foot') : '');
    }
    ui.updateClock(env);
    if (net) net.update(dt);

    // cull: frustum + distance per tile
    const fov = (cfg.fov || 60) * Math.PI / 180;
    const camR = { pos: cam.pos, dir: cam.dir, fov, near: 0.25, far: 5000 };
    const VP = M4.mul(M4.persp(fov, canvas.width / canvas.height, 0.25, 5000), M4.look(cam.dir[0], cam.dir[1], cam.dir[2]));
    const P = planes(VP), D = DRAW[quality];
    const vis = (tile, max) => boxDist(tile.min, tile.max, cam.pos) < max && boxVisible(P, tile.min, tile.max, cam.pos);
    let drawn = 0, total = 0;
    const ground = [{ mesh: world.far }];
    for (const layer of world.ground) for (const tile of layer) { total++; if (vis(tile, D.city)) { ground.push(tile); drawn++; } }
    const items3d = [];
    for (const tile of world.static) { total++; if (vis(tile, D.city)) { items3d.push(tile); drawn++; } }
    if (Trees.ready()) items3d.push({ draw: f => Trees.draw(f) });   // [trees.js]
    else for (const g of trees) if (vis(g, D.trees)) for (const mm of g.meshes) if (mm) items3d.push({ mesh: mm });
    items3d.push({ mesh: world.inst.poles }, { mesh: world.inst.lamps });
    if (playing && !cam.fp) items3d.push(...avatarItems(avatar, player));
    if (net) for (const p of net.peers.values()) {
      if (Math.hypot(p.x - cam.pos[0], p.z - cam.pos[2]) > D.trees) continue;
      items3d.push(...avatarItems(avatarFor(p.look), { x: p.x, y: p.y, z: p.z, yaw: p.yaw, speed: p.speed, phase: p.phase, run: p.speed > 4.5, fly: p.fly, surf: p.swim ? 'water' : 'land' }));
    }
    stat.drawn = drawn; stat.tiles = total;
    // sun shadows around the player (off on the Fast setting and when the sun is low or behind clouds)
    let shadow = null;
    const sunUp = env.sun[1];
    if (quality > 0 && env.night < 0.6 && sunUp > 0.08 && env.cloud < 0.92) {
      const Rr = quality === 2 ? 170 : 115, N = quality === 2 ? 4096 : 2048, texel = 2 * Rr / N;
      const ctr = playing ? [player.x, player.y, player.z] : [40, world.H(40, -40), -40];
      const cx = Math.round(ctr[0] / texel) * texel, cz = Math.round(ctr[2] / texel) * texel;
      const eye = [cx + env.sun[0] * 700, ctr[1] + env.sun[1] * 700, cz + env.sun[2] * 700];
      const sVP = M4.mul(M4.ortho(Rr, 1, 1500), M4.look(-env.sun[0], -env.sun[1], -env.sun[2]));
      const items = [];
      const near = t => boxDist(t.min, t.max, [cx, 0, cz]) < Rr + 30;
      for (const tile of world.static) if (near(tile)) items.push(tile);
      if (Trees.ready()) items.push({ drawShadow: f => Trees.drawShadow({ ...f, center: ctr, radius: Rr, env }) });   // [trees.js]
      else for (const g of trees) if (near(g)) for (const mm of g.meshes) if (mm) items.push({ mesh: mm });
      for (const it of items3d) if (it.model) items.push(it);
      shadow = { items, VP: sVP, eye, size: N, strength: Math.min(1, (sunUp - 0.08) * 8) * (1 - env.cloud * 0.6) };
    }
    const VPr = R.frame(env, camR, [
      { depth: false, items: ground },
      { depth: false, add: true, items: [{ mesh: world.inst.pools, hidden: env.night < 0.05 }] },
      { depth: true, items: items3d },
    ], shadow);
    if (playing && net) ui.drawTags(net.peers, VPr, cam.pos, canvas);
    precip.draw(env, dt, 0);
    if (++frames === 3) { bar.style.transform = 'scaleX(1)'; document.getElementById('boot').classList.add('done'); title.ready(); }
    fps = fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
  }
  requestAnimationFrame(frame);
  window.hs = { W, world, player, env, ctx, physics, stat, trees: Trees, get fps() { return fps; }, get net() { return net; } };
}

main().catch(e => { console.error(e); say('Could not start: ' + (e.message || e) + '. Try a recent Chrome, Safari or Firefox.'); });
