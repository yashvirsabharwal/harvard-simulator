import { createRenderer, M4 } from './gl.js';
import { loadWorld } from './data.js';
import { buildWorld, seasonFor } from './world.js';
import { createPhysics } from './physics.js';
import { createPlayer, createAvatar, avatarItems } from './player.js';
import { createEnv, createPrecip, bostonParts } from './env.js';
import { createUI, createTitle, store } from './ui.js';

const bar = document.getElementById('bar'), note = document.getElementById('note');
const say = m => { note.textContent = m; note.classList.add('on'); };

async function main() {
  const canvas = document.getElementById('gl');
  const R = createRenderer(canvas);
  const W = await loadWorld(`data/world.bin.gz?v=${globalThis.__dataV || 1}`, f => { bar.style.transform = `scaleX(${0.75 * f})`; });
  bar.style.transform = 'scaleX(0.85)';
  await new Promise(r => setTimeout(r, 30));      // let the bar paint before the synchronous build

  const t0 = performance.now();
  const world = buildWorld(W, R);
  const physics = createPhysics(world, W);
  console.info('world built in', Math.round(performance.now() - t0), 'ms', world.stats);

  const env = createEnv();
  env.fetchWeather();
  setInterval(() => env.fetchWeather(), 15 * 60e3);

  // trees follow the real season unless the player picks one
  let seasonMode = store.get('season', 'live'), trees = null;
  const applySeason = () => {
    const p = bostonParts();
    const s = seasonMode === 'live' ? seasonFor(new Date(p.y, p.mo, p.d)) : seasonMode;
    trees = world.inst.trees(s);
  };
  applySeason();

  const look = store.get('look', { hoodie: 0, skin: 1, hair: 0, pants: 0 });
  let avatar = createAvatar(R, look);
  const spawnPl = W.pl.find(p => p[0] === 'John Harvard Statue') || W.pl[0];
  const player = createPlayer(physics, [spawnPl[1], spawnPl[2], Math.atan2(spawnPl[3] - spawnPl[1], spawnPl[4] - spawnPl[2])]);

  let quality = store.get('quality', matchMedia('(pointer: coarse)').matches ? 0 : 1);
  const resize = () => {
    const cap = [1, 1.5, 2][quality];
    const dpr = Math.min(devicePixelRatio || 1, cap);
    canvas.width = Math.round(canvas.clientWidth * dpr); canvas.height = Math.round(canvas.clientHeight * dpr);
  };
  addEventListener('resize', resize); resize();

  let playing = false, paused = false;
  const ctx = {
    env, player, get quality() { return quality; }, get seasonMode() { return seasonMode; },
    teleport: (x, z, yaw) => player.teleport(x, z, yaw),
    paused: v => { paused = v; if (v && document.pointerLockElement) document.exitPointerLock(); },
    playing: () => playing,
    setSeason: v => { seasonMode = v; store.set('season', v); applySeason(); },
    setQuality: v => { quality = v; store.set('quality', v); resize(); },
  };
  const ui = createUI(W, ctx);
  const precip = createPrecip(document.getElementById('fx'));
  const title = createTitle(() => {
    playing = true; title.hide(); document.body.classList.add('in-game');
    if (!ui.coarse) ui.toast('Click to look around · WASD to walk · M for the map', 4200);
  }, look, l => { store.set('look', l); avatar = createAvatar(R, l); });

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

  let last = performance.now(), fps = 60, frames = 0;
  const start = last;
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
      ui.drawMini(player, player.camYaw);
    }
    ui.updateClock(env);
    const items3d = [{ mesh: world.static }, { mesh: trees[0] }, { mesh: trees[1] }, { mesh: trees[2] }, { mesh: trees[3] }, { mesh: world.inst.poles }, { mesh: world.inst.lamps }];
    if (playing && !cam.fp) items3d.push(...avatarItems(avatar, player));
    R.frame(env, { pos: cam.pos, dir: cam.dir, fov: 1.05, near: 0.25, far: 5000 }, [
      { depth: false, items: [{ mesh: world.ground }] },
      { depth: false, add: true, items: [{ mesh: world.inst.pools, hidden: env.night < 0.05 }] },
      { depth: true, items: items3d },
    ]);
    precip.draw(env, dt, 0);
    if (++frames === 3) { bar.style.transform = 'scaleX(1)'; document.getElementById('boot').classList.add('done'); title.ready(); }
    fps = fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
  }
  requestAnimationFrame(frame);
  window.hs = { W, world, player, env, ctx, get fps() { return fps; } };
}

main().catch(e => { console.error(e); say('Could not start: ' + (e.message || e) + '. Try a recent Chrome, Safari or Firefox.'); });
