// Screenshots of the tree test bench in headless Chromium (software GL, so keep it small).
//   python3 -m http.server 8092 &        (from the repo root)
//   node tests/trees-shot.cjs [outdir] [views,comma,separated] [season] [w] [h]
const { chromium } = require('playwright');
const [OUT = '/tmp/trees', VIEWS = 'yard,species,under,aerial', SEASON = '2', W = '960', H = '540', Q = '1', HOUR = '15.5'] = process.argv.slice(2);
const URL = process.env.TREES_URL || 'http://localhost:8092/tests/trees.html';
const ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
(async () => {
  require('fs').mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ARGS });
  for (const view of VIEWS.split(',')) {
    const page = await browser.newPage({ viewport: { width: +W, height: +H } });
    page.on('pageerror', e => console.log('pageerror', e.message));
    page.on('console', m => { if (m.type() === 'error') console.log('console', m.text()); });
    await page.goto(`${URL}?view=${view}&season=${SEASON}&w=${W}&h=${H}&q=${Q}&hour=${HOUR}`);
    await page.waitForFunction(() => window.T, null, { timeout: 120000 });
    const st = await page.evaluate(async v => { await T.ready; return T.render(v); }, view);
    await page.evaluate(() => document.body.classList.add('shot'));
    const file = `${OUT}/${view}-s${SEASON}.png`;
    await page.screenshot({ path: file, timeout: 180000 });
    console.log(file, JSON.stringify(st));
    await page.close();
  }
  await browser.close();
})();
