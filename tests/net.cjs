// Two-browser-context P2P test for src/net.js over real Nostr relays + WebRTC.
// Usage: node tests/net.cjs   (bundles tests/net-test.mjs, serves tests/ on :8099)
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8099);
const BASE = `http://localhost:${PORT}/net-test.html`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
const T0 = Date.now();
let fails = 0;
const check = (ok, msg) => { log(ok ? 'PASS' : 'FAIL', msg); if (!ok) fails++; };

async function waitFor(page, fn, arg, timeout) {
  try { await page.waitForFunction(fn, arg, { timeout, polling: 250 }); return true; } catch { return false; }
}

(async () => {
  execFileSync(path.join(ROOT, 'node_modules/.bin/esbuild'),
    ['tests/net-test.mjs', '--bundle', '--format=esm', '--outfile=tests/dist/net-test.js', '--log-level=warning'], { cwd: ROOT, stdio: 'inherit' });
  const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: __dirname, stdio: 'ignore' });
  await sleep(800);
  // Local-only WebRTC between two contexts: allow host candidates (no mDNS obfuscation) so
  // they can pair over loopback/LAN without STUN/TURN; signalling still goes over real relays.
  const browser = await chromium.launch(process.env.NO_FLAGS ? {} : { args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
  const errors = [];
  const open = async (name, r) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(`${name} pageerror: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${name} console.${m.type()}: ${m.text().slice(0, 160)}`); });
    await page.goto(`${BASE}?name=${encodeURIComponent(name)}&r=${r}`);
    return { ctx, page, name };
  };
  try {
    const A = await open('Alice <b>x</b>', 10);
    const B = await open('Bob', 20);
    check(await waitFor(A.page, () => window.netState && window.netState.ready, null, 15000), 'A startNet resolved');
    check(await waitFor(B.page, () => window.netState && window.netState.ready, null, 15000), 'B startNet resolved');
    log('names:', await A.page.evaluate(() => window.netState.selfName), '/', await B.page.evaluate(() => window.netState.selfName));

    const seeOne = p => waitFor(p, () => window.netState.count === 1 && window.netState.peers.length === 1, null, 60000);
    const [a1, b1] = await Promise.all([seeOne(A.page), seeOne(B.page)]);
    check(a1, 'A sees 1 peer'); check(b1, 'B sees 1 peer');
    if (!a1 || !b1) throw new Error('peers never connected');
    log('connected');

    const nameOk = await Promise.all([
      waitFor(A.page, () => window.netState.peers[0]?.name === 'Bob', null, 10000),
      waitFor(B.page, () => window.netState.peers[0]?.name === 'Alice x', null, 10000),
    ]);
    check(nameOk[0], `A got B's name: ${JSON.stringify(await A.page.evaluate(() => window.netState.peers[0]?.name))}`);
    check(nameOk[1], `B got A's sanitised name: ${JSON.stringify(await B.page.evaluate(() => window.netState.peers[0]?.name))}`);
    const lk = await B.page.evaluate(() => window.netState.peers[0]?.look);
    check(JSON.stringify(lk) === '{"hoodie":3,"skin":1,"hair":2,"pants":4}', `look arrived ${JSON.stringify(lk)}`);

    const snap = p => p.evaluate(() => { const q = window.netState.peers[0]; return q && { x: q.x, y: q.y, z: q.z, yaw: q.yaw, speed: q.speed, phase: q.phase, fly: q.fly, swim: q.swim }; });
    const a0 = await snap(A.page), bb0 = await snap(B.page);
    await sleep(1500);
    const a2 = await snap(A.page), bb2 = await snap(B.page);
    log('A sees B:', JSON.stringify(a0), '->', JSON.stringify(a2));
    log('B sees A:', JSON.stringify(bb0), '->', JSON.stringify(bb2));
    const moved = (p, q) => p && q && Math.hypot(q.x - p.x, q.z - p.z) > 0.5;
    check(moved(a0, a2), 'B moves on A\'s screen');
    check(moved(bb0, bb2), 'A moves on B\'s screen');
    check(a2 && Math.abs(Math.hypot(a2.x, a2.z) - 20) < 0.5 && Math.abs(a2.speed - 12) < 0.1, 'B pose on circle r=20, speed 12');
    check(bb2 && Math.abs(Math.hypot(bb2.x, bb2.z) - 10) < 0.5 && Math.abs(bb2.speed - 6) < 0.1, 'A pose on circle r=10, speed 6');
    check(a2 && a2.phase !== a0.phase, 'walk phase advances');

    await B.page.evaluate(() => window.net.setName('Bobby'));
    check(await waitFor(A.page, () => window.netState.peers[0]?.name === 'Bobby', null, 5000), 'setName re-broadcast reaches A');

    log('freezing B (no update() calls) to test the 15 s silence timeout');
    await B.page.evaluate(() => { window.netPaused = true; });
    const t1 = Date.now();
    const silentDrop = await waitFor(A.page, () => window.netState.count === 0 && window.netState.peers.length === 0, null, 25000);
    check(silentDrop, `A drops silent B after ${((Date.now() - t1) / 1000).toFixed(1)}s`);
    await B.page.evaluate(() => { window.netPaused = false; });
    check(await waitFor(A.page, () => window.netState.count === 1 && window.netState.peers[0]?.name === 'Bobby', null, 10000),
      'B re-appears on A with its name after resuming');

    log('closing B');
    await B.ctx.close();
    const dropped = await waitFor(A.page, () => window.netState.count === 0 && window.netState.peers.length === 0, null, 30000);
    check(dropped, 'A drops B after B closes');
    log('A onChange history:', JSON.stringify(await A.page.evaluate(() => window.netState.changes)));
    await A.ctx.close();
  } catch (e) {
    check(false, 'exception: ' + e.message);
  } finally {
    await browser.close();
    server.kill();
  }
  log(`console errors/warnings (${errors.length}):`);
  errors.slice(0, 20).forEach(e => console.log('   ', e));
  console.log(fails ? `RESULT: ${fails} FAILED` : 'RESULT: ALL PASSED');
  process.exit(fails ? 1 : 0);
})();
