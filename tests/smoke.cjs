// End-to-end smoke test: node tests/smoke.cjs [url]   (serve dist/ first: npm run build && npm run serve)
// Drives the real game in headless Chromium and checks that nothing is broken.
const { chromium, devices } = require('playwright');
const URL = process.argv[2] || 'http://localhost:8080/';
const ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
let failed = 0;
const ok = (name, cond, info = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); if (!cond) failed++; };

async function boot(browser, opts = {}, hash = '') {
  const page = await browser.newPage(opts);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/429|Failed to load resource|WebSocket connection to 'wss:/.test(m.text())) errors.push(m.text()); });
  await page.goto(URL + hash);
  await page.waitForFunction(() => document.querySelector('.title.live'), null, { timeout: 120000 });
  return { page, errors };
}
// step the simulation deterministically: n frames of dt with a virtual stick [x, forward, run]
const step = (page, n, move, dt = 1 / 30) => page.evaluate(([n, move, dt]) => { for (let i = 0; i < n; i++) hs.player.update(dt, move); return { x: hs.player.x, y: hs.player.y, z: hs.player.z, surf: hs.player.surf }; }, [n, move, dt]);

(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const { page, errors } = await boot(browser, { viewport: { width: 1280, height: 760 } });
  ok('loads to the title screen', true);
  const info = await page.evaluate(() => ({ b: hs.world.stats.buildings, t: hs.world.stats.trees, tiles: hs.world.static.length }));
  ok('world built', info.b > 3500 && info.t > 10000 && info.tiles > 50, JSON.stringify(info));
  await page.evaluate(() => document.querySelector('[data-act=play]').click());
  await page.waitForTimeout(400);
  ok('play starts the game', await page.evaluate(() => document.body.classList.contains('in-game')));

  // walking
  await page.evaluate(() => { hs.env.mode = 12.5; hs.env.weatherMode = 'clear'; hs.player.camYaw = 0; });
  const a = await step(page, 1, null);
  const b = await step(page, 60, [0, 1, false]);
  const walked = Math.hypot(b.x - a.x, b.z - a.z);
  ok('walks forward at walk speed (4.2 m/s)', walked > 6.5 && walked < 10, walked.toFixed(2) + ' m in 2 s');

  // speed setting
  await page.evaluate(() => hs.ctx.setMove('walk', 8));
  const c = await step(page, 1, null), d = await step(page, 30, [0, 1, false]);
  const fast = Math.hypot(d.x - c.x, d.z - c.z);
  ok('walk-speed slider changes speed', fast > 6, fast.toFixed(2) + ' m in 1 s at 8 m/s');
  await page.evaluate(() => hs.ctx.resetMove());

  // jump + jump setting
  const jumpPeak = mult => page.evaluate(mult => {
    hs.ctx.setMove('jump', mult); const p = hs.player; const g0 = p.y; p.input.jump = true; let peak = 0;
    for (let i = 0; i < 120; i++) { p.update(1 / 60, null); peak = Math.max(peak, p.y - g0); }
    return peak;
  }, mult);
  const j1 = await jumpPeak(1), j3 = await jumpPeak(3);
  ok('jumps', j1 > 0.6 && j1 < 1.1, j1.toFixed(2) + ' m');
  ok('jump-height slider works', j3 > 2.2, j3.toFixed(2) + ' m at 3×');
  await page.evaluate(() => hs.ctx.resetMove());

  // collision: run at Widener for 10 s, never end up inside a building
  const inside = await page.evaluate(() => {
    const w = hs.W.pl.find(q => q[0] === 'Widener Library'); hs.ctx.teleport(w[1], w[2]);
    const p = hs.player; p.camYaw = Math.atan2(w[1] - w[3], w[2] - w[4]);
    let bad = 0;
    for (let i = 0; i < 300; i++) { p.update(1 / 30, [0.2, 1, true]); if (hs.physics.insideBuilding(p.x, p.z) && p.y < 20) bad++; }
    return bad;
  });
  ok('walls stop the player', inside === 0, inside + ' frames inside');

  // every teleport lands outside buildings at a sane height
  const tele = await page.evaluate(() => hs.W.pl.map(pl => { hs.ctx.teleport(pl[1], pl[2]); const p = hs.player; return [pl[0], !!hs.physics.insideBuilding(p.x, p.z), Number.isFinite(p.y) && Math.abs(p.y) < 40]; }));
  const badTele = tele.filter(t => t[1] || !t[2]).map(t => t[0]);
  ok(`all ${tele.length} map teleports are valid`, badTele.length === 0, badTele.join(', '));

  // bridge deck + river
  const br = await page.evaluate(() => { const w = hs.W.pl.find(q => q[0] === 'Weeks Footbridge'); hs.ctx.teleport(w[1], w[2]); hs.player.update(1 / 30, null); return { y: hs.player.y, surf: hs.player.surf, water: hs.W.water }; });
  ok('Weeks Footbridge deck is walkable above the water', br.surf === 'bridge' && br.y > br.water + 3, JSON.stringify(br));
  // drop into the middle of the river (a point inside a water polygon, away from any bridge) and walk a little
  const sw = await page.evaluate(() => {
    for (const w of hs.world.col.water) {
      const r = w[0];
      for (let k = 0; k < r.length; k += 2) for (let f = 0.3; f <= 0.7; f += 0.1) {
        const x = r[k] + (r[(k + r.length / 2) % r.length & ~1] - r[k]) * f, z = r[k + 1] + (r[((k + r.length / 2) % r.length & ~1) + 1] - r[k + 1]) * f;
        if (hs.physics.ground(x, z).surf === 'water') { hs.ctx.teleport(x, z); for (let i = 0; i < 30; i++) hs.player.update(1 / 30, [0, 1, false]); return hs.player.surf; }
      }
    }
    return 'no water found';
  });
  ok('stepping off into the Charles means swimming', sw === 'water', sw);

  // Widener steps raise the player
  const steps = await page.evaluate(() => {
    const c = hs.W.lm.find(l => l[0] === 'colonnade'); const s = Math.sin(c[3]), co = Math.cos(c[3]);
    const g = hs.world.H(c[1], c[2]);
    const far = hs.physics.ground(c[1] + s * 14, c[2] + co * 14, 50).g, near = hs.physics.ground(c[1] + s * 0.5, c[2] + co * 0.5, 50).g;
    return near - far;
  });
  ok('Widener steps climb to the portico (LiDAR: ~3.3 m)', steps > 2.5 && steps < 4.5, steps.toFixed(2) + ' m');

  // foot rub
  const rub = await page.evaluate(() => {
    const s = hs.W.lm.find(l => l[0] === 'statue'); hs.ctx.teleport(s[1] + Math.sin(s[3]) * 2, s[2] + Math.cos(s[3]) * 2);
    hs.player.update(1 / 30, null); return true;
  });
  await page.waitForTimeout(300);
  const prompt = await page.evaluate(() => { const e = document.querySelector('.prompt'); return e && !e.hidden ? e.textContent : ''; });
  ok('John Harvard foot prompt appears', /rub/i.test(prompt), prompt);
  await page.keyboard.press('KeyE'); await page.waitForTimeout(200);
  ok('rubbing the foot works', /rubbed/i.test(await page.evaluate(() => document.querySelector('.toast').textContent)));

  // discoveries recorded
  const found = await page.evaluate(() => JSON.parse(localStorage.getItem('hs.found') || '[]').length);
  ok('landmark discoveries are tracked', found >= 1, found + ' found');

  // panels
  await page.keyboard.press('KeyM'); await page.waitForTimeout(300);
  ok('map opens', await page.evaluate(() => !document.querySelector('.pane.map').classList.contains('hidden')));
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  ok('map closes', await page.evaluate(() => document.querySelector('.pane.map').classList.contains('hidden')));
  await page.evaluate(() => document.querySelector('.bar .ib:nth-child(2)').click()); await page.waitForTimeout(200);
  ok('settings has movement sliders', await page.evaluate(() => document.querySelectorAll('.pane.settings input[type=range]').length === 7));
  await page.evaluate(() => hs.ctx.paused(false) || document.querySelector('.pane.settings .x').click());

  // rendering modes + culling
  for (const [mode, w] of [[21, 'clear'], [9, 'snow'], [15, 'rain']]) {
    await page.evaluate(([m, w]) => { hs.env.mode = m; hs.env.weatherMode = w; }, [mode, w]); await page.waitForTimeout(400);
  }
  const st = await page.evaluate(() => ({ ...hs.stat }));
  ok('frustum culling skips tiles', st.drawn < st.tiles, `${st.drawn}/${st.tiles} tiles drawn`);
  ok('shared spawn link format', /#@-?\d+\.\d,-?\d+\.\d,\d+$/.test(await page.evaluate(() => hs.ctx.shareLink())));
  ok('no page errors (desktop)', errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.close();

  // shared link spawns there
  const { page: p2, errors: e2 } = await boot(browser, { viewport: { width: 900, height: 600 } }, '#@-150.0,110.0,90');
  const at = await p2.evaluate(() => [hs.player.x, hs.player.z]);
  ok('a shared link spawns you at that spot', Math.abs(at[0] + 150) < 0.5 && Math.abs(at[1] - 110) < 0.5, at.map(v => v.toFixed(1)).join(','));
  ok('no page errors (link)', e2.length === 0, e2.slice(0, 3).join(' | '));
  await p2.close();

  // phone
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage(); const me = [];
  mp.on('pageerror', e => me.push(e.message));
  await mp.goto(URL);
  await mp.waitForFunction(() => document.querySelector('.title.live'), null, { timeout: 120000 });
  await mp.evaluate(() => document.querySelector('[data-act=play]').click());
  await mp.waitForTimeout(800);
  ok('phone shows touch controls', await mp.evaluate(() => !!document.querySelector('.tbtns')));
  ok('no page errors (phone)', me.length === 0, me.slice(0, 3).join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
