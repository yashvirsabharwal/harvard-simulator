// Two real game clients must see each other: node tests/mp.cjs [url]
const { chromium } = require('playwright');
const URL = process.argv[2] || 'http://localhost:8080/';
// In this container two software-rendered (SwiftShader) game clients run at well under 1 fps and
// every async WebRTC/crypto step waits for a frame, so the handshake takes ~1 min here (about a
// second on a real GPU): host ICE candidates alone take ~20 s to reach the page. Hence the generous limit.
const WAIT_MS = Number(process.env.WAIT_MS || 240000);
(async () => {
  // two clients on one machine: let WebRTC use plain local addresses (real users connect over STUN)
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
  const open = async (name, x) => {
    const c = await b.newContext({ viewport: { width: 800, height: 500 } });
    const p = await c.newPage(); const errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.addInitScript(n => { try { localStorage.setItem('hs.name', JSON.stringify(n)); } catch {} }, name);
    await p.goto(URL);
    await p.waitForFunction(() => document.querySelector('.title.live'), null, { timeout: 120000 });
    await p.evaluate(x => { document.querySelector('[data-act=play]').click(); hs.ctx.teleport(x, 0); hs.env.mode = 12.5; }, x);
    return { p, errs, c };
  };
  const A = await open('Alice', -10), B = await open('Bob', 10);
  const t0 = Date.now(); let seen = false;
  while (Date.now() - t0 < WAIT_MS) {
    const [a, bb] = await Promise.all([A.p.evaluate(() => hs.net ? hs.net.count() : -1), B.p.evaluate(() => hs.net ? hs.net.count() : -1)]);
    if (a >= 1 && bb >= 1) { seen = true; break; }
    if (process.env.DEBUG) console.log(JSON.stringify(await A.p.evaluate(() => hs.net?.debug?.())), JSON.stringify(await B.p.evaluate(() => hs.net?.debug?.())));
    await A.p.waitForTimeout(1000);
  }
  console.log(seen ? `PASS both clients see each other after ${((Date.now() - t0) / 1000).toFixed(1)} s` : 'FAIL clients never met');
  if (seen) {
    await B.p.evaluate(() => { for (let i = 0; i < 60; i++) hs.player.update(1 / 30, [0, 1, false]); });
    const bp = await B.p.evaluate(() => ({ x: hs.player.x, z: hs.player.z }));
    // poll: at <1 fps each side needs a few frames to send / receive / interpolate the new pose
    let v; const t1 = Date.now();
    do {
      await A.p.waitForTimeout(1000);
      v = await A.p.evaluate(() => { const q = [...hs.net.peers.values()][0]; return q && { name: q.name, x: q.x, z: q.z, tag: document.querySelector('.tag')?.textContent, online: document.querySelector('.online')?.textContent }; });
    } while (Date.now() - t1 < 30000 && !(v && Math.hypot(v.x - bp.x, v.z - bp.z) < 1.5));
    console.log(v && v.name === 'Bob' ? 'PASS name arrives' : 'FAIL name', JSON.stringify(v));
    console.log(v && Math.hypot(v.x - bp.x, v.z - bp.z) < 1.5 ? 'PASS remote position tracks the other player' : 'FAIL position', JSON.stringify(bp));
    await A.p.screenshot({ path: process.env.SHOT || '/tmp/mp.png', timeout: 120000 }).catch(e => console.log('screenshot skipped:', e.message.split('\n')[0]));
  }
  const fps = await Promise.all([A.p, B.p].map(p => p.evaluate(() => new Promise(r => { let n = 0; const t = performance.now(); const f = () => (++n, performance.now() - t < 5000 ? requestAnimationFrame(f) : r(n / 5)); requestAnimationFrame(f); }))));
  console.log('measured fps A/B', fps.map(f => f.toFixed(1)).join(' / '));
  console.log('errors', A.errs.concat(B.errs).join(' | ') || 'none');
  await b.close();
})();
