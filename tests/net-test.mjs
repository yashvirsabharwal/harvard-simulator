// Test harness for src/net.js. Bundle: node_modules/.bin/esbuild tests/net-test.mjs --bundle --format=esm --outfile=tests/dist/net-test.js
import { startNet } from '../src/net.js';

const qs = new URLSearchParams(location.search);
const name = qs.get('name') || '';
const r = Number(qs.get('r') || 10), w = Number(qs.get('w') || 0.6);
const t0 = performance.now();
const local = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, fly: false, surf: 'land', run: false };
const getLocal = () => {
  const t = (performance.now() - t0) / 1000;
  local.x = Math.cos(t * w) * r; local.z = Math.sin(t * w) * r; local.y = 0.5;
  local.yaw = t * w + Math.PI / 2; local.speed = r * w; local.run = local.speed > 4.5;
  return local;
};

window.netState = { ready: false, count: 0, peers: [], changes: [] };
const net = await startNet({
  getLocal, name, look: { hoodie: 3, skin: 1, hair: 2, pants: 4 },
  onChange: c => window.netState.changes.push(c),
});
window.net = net;
window.netState.ready = true;
window.netState.selfName = net.name;

let last = performance.now();
const tick = () => {
  const now = performance.now(), dt = (now - last) / 1000; last = now;
  if (!window.netPaused) net.update(dt); // netPaused simulates a frozen/backgrounded tab
  window.netState.count = net.count();
  window.netState.peers = [...net.peers].map(([id, p]) => ({ id, ...p, look: { ...p.look } }));
  document.getElementById('out').textContent = JSON.stringify(window.netState, null, 1);
};
// rAF is throttled in background/headless contexts; a timer keeps both pages ticking.
setInterval(tick, 16);
