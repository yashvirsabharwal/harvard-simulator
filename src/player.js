// The student: a little low-poly avatar, keyboard/mouse/touch controls and a third/first-person camera.
import { Builder, M4 } from './gl.js';
import { hex } from './data.js';

export const LOOKS = {
  hoodie: ['#a51c30', '#1e2a44', '#2f5a3e', '#c9c5bb', '#3b3b3f', '#d98a2b', '#6b4a8a', '#7fb0d0'],
  skin: ['#f1c9a5', '#e0ac85', '#c68a62', '#8d5a3b', '#5c3a24'],
  hair: ['#2a1f19', '#5b3a22', '#a9773f', '#d9b56a', '#0f0e10', '#8a3b22', '#b9b4ae'],
  pants: ['#2b3445', '#3a3a3a', '#5a4a3a', '#8a8070', '#1e2a44'],
};

function part(build) { const b = new Builder(512); build(b); return b; }

export function createAvatar(R, look) {
  const c = k => hex(LOOKS[k][look[k] % LOOKS[k].length]);
  const parts = {
    torso: part(b => { b.box(0, 0, 0.0, 0.62, 0.21, 0.13, 0, c('hoodie')); b.box(0, -0.13, 0.42, 0.6, 0.15, 0.05, 0, c('hoodie')); }),
    hood: part(b => b.box(0, -0.12, 0.52, 0.72, 0.17, 0.06, 0, c('hoodie'))),
    head: part(b => { b.box(0, 0, 0, 0.26, 0.12, 0.12, 0, c('skin')); b.box(0, 0.015, 0.17, 0.29, 0.13, 0.12, 0, c('hair')); b.box(0, -0.06, 0.12, 0.2, 0.13, 0.06, 0, c('hair')); }),
    arm: part(b => { b.box(0, 0, -0.5, 0, 0.065, 0.07, 0, c('hoodie')); b.box(0, 0, -0.6, -0.5, 0.05, 0.05, 0, c('skin')); }),
    leg: part(b => { b.box(0, 0, -0.78, 0, 0.085, 0.09, 0, c('pants')); b.box(0, 0.04, -0.86, -0.78, 0.09, 0.13, 0, hex('#e8e6e0')); }),
    pack: part(b => b.box(0, -0.2, 0.08, 0.5, 0.17, 0.08, 0, hex('#2b2d30'))),
  };
  const m = {};
  for (const k in parts) m[k] = R.upload(parts[k]);
  return m;
}

// movement tuning the player can change in Settings (persisted by the UI)
export const MOVE_DEFAULTS = { walk: 4.2, run: 9.4, jump: 1.0, gravity: 16, fly: 28, sens: 1.0, fov: 60 };   // +30% over the first release

export function createPlayer(physics, spawn, cfg = { ...MOVE_DEFAULTS }) {
  const p = {
    x: spawn[0], z: spawn[1], y: 0, vy: 0, yaw: spawn[2] || 0, onGround: true, surf: 'land',
    camYaw: (spawn[2] || 0) + Math.PI, camPitch: 0.28, dist: 6.5, fp: false, fly: false, speed: 0, phase: 0, run: false, cfg,
  };
  p.y = physics.ground(p.x, p.z).g;
  const keys = new Set();
  const input = { mx: 0, mz: 0, jump: false, touch: null, look: null };

  const kd = e => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    keys.add(e.code);
    if (e.code === 'Space') { input.jump = true; e.preventDefault(); }
    if (e.code === 'KeyV') p.fp = !p.fp;
    if (e.code === 'KeyF') p.fly = !p.fly;
  };
  addEventListener('keydown', kd);
  addEventListener('keyup', e => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());

  p.look = (dx, dy) => {
    p.camYaw -= dx * 0.0042 * p.cfg.sens;
    p.camPitch = Math.min(1.45, Math.max(-1.2, p.camPitch + dy * 0.0036 * p.cfg.sens));
  };
  p.zoom = d => { p.dist = Math.min(40, Math.max(1.2, p.dist * Math.exp(d * 0.0012))); };
  p.teleport = (x, z, yaw) => {
    p.x = x; p.z = z; p.y = physics.ground(x, z).g; p.vy = 0;
    if (yaw !== undefined) { p.yaw = yaw; p.camYaw = yaw + Math.PI; }
  };

  p.update = (dt, touchMove) => {
    let fx = 0, fz = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) fz += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) fz -= 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) fx -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) fx += 1;
    if (touchMove) { fx += touchMove[0]; fz += touchMove[1]; }
    const mag = Math.min(1, Math.hypot(fx, fz));
    p.run = keys.has('ShiftLeft') || keys.has('ShiftRight') || (touchMove && touchMove[2]);
    // camera forward on the ground plane: the camera sits at camYaw, looking back toward the player
    const cy = p.camYaw + Math.PI, sx = Math.sin(cy), sz = Math.cos(cy);
    let dx = (sx * fz - sz * fx), dz = (sz * fz + sx * fx);
    const dl = Math.hypot(dx, dz);
    if (dl > 0) { dx /= dl; dz /= dl; }
    if (p.fly) {
      const sp = p.cfg.fly * (p.run ? 2.7 : 1) * mag;
      p.x += dx * sp * dt; p.z += dz * sp * dt;
      if (keys.has('Space') || input.jump) p.y += 14 * dt;
      if (keys.has('KeyC') || keys.has('ControlLeft')) p.y -= 14 * dt;
      input.jump = false;
      const g = physics.ground(p.x, p.z, p.y).g;
      p.y = Math.max(p.y, g);
      p.speed = sp;
      if (mag > 0.05) p.yaw = Math.atan2(dx, dz);
      p.onGround = p.y <= g + 0.01;
      return;
    }
    const swim = p.surf === 'water';
    const C = p.cfg;
    const sp = (swim ? Math.min(C.walk * 0.5, 2.5) : p.run ? C.run : C.walk) * mag;
    if (mag > 0.05) {
      const want = Math.atan2(dx, dz);
      let d = want - p.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      p.yaw += d * Math.min(1, dt * 12);
      const [nx, nz] = physics.move(p.x, p.z, dx * sp * dt, dz * sp * dt, 0.32, p.y);
      // refuse steps taller than a stair riser unless we're in the air
      const ng = physics.ground(nx, nz, p.y);
      if (ng.g - p.y < 0.75) { p.x = nx; p.z = nz; }
    }
    p.speed = sp;
    const gr = physics.ground(p.x, p.z, p.y);
    p.surf = gr.surf;
    // jump: cfg.jump is a height multiplier on a ~0.85 m hop, whatever the gravity
    if (input.jump && p.onGround && !swim) { p.vy = Math.sqrt(2 * C.gravity * 0.85 * C.jump); p.onGround = false; }
    input.jump = false;
    p.vy -= C.gravity * dt;
    p.y += p.vy * dt;
    if (p.y <= gr.g) {
      // walk smoothly up stairs and kerbs, fall onto lower ground
      if (gr.g - p.y < 0.75) p.y = p.onGround ? p.y + (gr.g - p.y) * Math.min(1, dt * 18) : gr.g;
      if (gr.g - p.y < 0.05) p.y = gr.g;
      p.vy = 0; p.onGround = true;
    } else if (p.y - gr.g > 0.05 && p.vy <= 0) {
      p.onGround = p.y - gr.g < 0.3;
      if (p.onGround) { p.y = gr.g; p.vy = 0; }
    }
    p.phase += dt * (swim ? 3 : 7.5 * Math.min(2, Math.max(0.6, Math.sqrt(sp / 3.2)))) * (mag > 0.05 ? 1 : 0);
  };

  p.camera = (physics) => {
    const fp = p.fp || p.dist < 1.5;
    const eye = [p.x, p.y + (p.surf === 'water' ? 0.45 : 1.62), p.z];
    const cp = Math.cos(p.camPitch), dir = [-Math.sin(p.camYaw) * cp, -Math.sin(p.camPitch), -Math.cos(p.camYaw) * cp];
    if (fp) return { pos: eye, dir, fp: true };
    const want = p.dist;
    const cx = eye[0] - dir[0] * want, cy = eye[1] - dir[1] * want, cz = eye[2] - dir[2] * want;
    const t = physics.clearLine(eye[0], eye[1], eye[2], cx, cy, cz);
    const d = Math.max(0.6, want * t);
    p.camD = p.camD === undefined ? d : (d < p.camD ? d : p.camD + (d - p.camD) * 0.08);
    return { pos: [eye[0] - dir[0] * p.camD, eye[1] - dir[1] * p.camD, eye[2] - dir[2] * p.camD], dir, fp: false };
  };

  p.input = input;
  p.keys = keys;
  return p;
}

// draw list for the avatar at the player's pose
export function avatarItems(m, p) {
  const swim = p.surf === 'water';
  const s = Math.sin(p.phase), k = Math.min(1, p.speed / 3.2);
  const swing = (p.run ? 0.9 : 0.55) * s * k, bob = Math.abs(Math.cos(p.phase)) * 0.05 * k;
  const y = p.y + (swim ? -0.15 : 0);
  const base = M4.trs(p.x, y + 0.86 + bob, p.z, p.yaw, p.fly ? 0.35 : 0);
  const at = (local) => M4.mul(base, local);
  const clipY = swim ? p.y + 1.0 : undefined;
  const it = (mesh, local) => ({ mesh, model: at(local), clipY });
  const armSw = swim ? Math.sin(p.phase) * 1.4 : -swing;
  return [
    it(m.torso, M4.trs(0, 0, 0)),
    it(m.hood, M4.trs(0, 0, 0)),
    it(m.pack, M4.trs(0, 0, 0)),
    it(m.head, M4.trs(0, 0.66, 0)),
    it(m.arm, M4.trs(0.27, 0.58, 0, 0, armSw)),
    it(m.arm, M4.trs(-0.27, 0.58, 0, 0, swim ? -armSw : swing)),
    it(m.leg, M4.trs(0.1, 0, 0, 0, swing)),
    it(m.leg, M4.trs(-0.1, 0, 0, 0, -swing)),
  ];
}
