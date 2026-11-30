// HUD, title screen, map, settings, touch controls. Plain DOM; styles live in index.html.
import { polys, lines, hex } from './data.js';
import { pipPoly } from './world.js';
import { LOOKS } from './player.js';

const $ = (s, r = document) => r.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const store = {
  get(k, d) { try { const v = localStorage.getItem('hs.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('hs.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
export { store };

// ---------------------------------------------------------------- map rendering (shared by minimap and big map)
export function renderMap(W) {
  const [bx0, bz0, bx1, bz1] = W.bounds;
  const S = 0.6; // px per metre
  const c = document.createElement('canvas');
  c.width = Math.ceil((bx1 - bx0) * S); c.height = Math.ceil((bz1 - bz0) * S);
  const g = c.getContext('2d');
  const X = x => (x - bx0) * S, Z = z => (z - bz0) * S;
  g.fillStyle = '#d9d6c8'; g.fillRect(0, 0, c.width, c.height);
  const path = rings => { g.beginPath(); for (const r of rings) { for (let i = 0; i < r.length; i += 2) (i ? g.lineTo : g.moveTo).call(g, X(r[i]), Z(r[i + 1])); g.closePath(); } };
  const MAPC = { grass: '#b8cf98', garden: '#b2ca92', wood: '#9fbd84', pitch: '#a9cf8a', water: '#8fbcd4', parking: '#c9c6bd', plaza: '#e8e3d8',
    sw_concrete: '#ecebe6', sw_brick: '#e3c9bd', sw_asphalt: '#dcdad5', path: '#efece4', path_dirt: '#e6dccb', island: '#c6d3a8', track: '#d99b85', court: '#a9c3c6', flowerbed: '#b0c48e' };
  const AP = polys(W, 'A'), AK = W.A['A.k'];
  for (let i = 0; i < AP.length; i++) { const k = W.gk[AK[i]]; if (!MAPC[k]) continue; g.fillStyle = MAPC[k]; path(AP[i]); g.fill('evenodd'); }
  const RL = lines(W, 'R'), RW = W.A['R.w'];
  g.lineCap = g.lineJoin = 'round';
  for (let i = 0; i < RL.length; i++) {
    const w = RW[i] / 10, r = RL[i];
    g.strokeStyle = w > 3 ? '#ffffff' : '#f4f1ea'; g.lineWidth = Math.max(1, w * S);
    g.beginPath(); for (let k = 0; k < r.length; k += 2) (k ? g.lineTo : g.moveTo).call(g, X(r[k]), Z(r[k + 1])); g.stroke();
  }
  const BP = polys(W, 'B');
  g.fillStyle = '#9b8f84'; g.strokeStyle = '#857a70'; g.lineWidth = 0.6;
  for (const b of BP) { path(b); g.fill('evenodd'); g.stroke(); }
  // landmarks get a darker crimson so the campus reads at a glance
  g.fillStyle = '#a5413a';
  const named = new Set(['Widener Library', 'Memorial Church', 'Memorial Hall', 'University Hall', 'Massachusetts Hall', 'Harvard Hall', 'Sever Hall']);
  const nm = W.A['B.name'];
  BP.forEach((b, i) => { if (nm[i] >= 0 && named.has(W.names[nm[i]])) { path(b); g.fill('evenodd'); } });
  return { canvas: c, S, X, Z };
}

export function createUI(W, ctx) {
  const map = renderMap(W);
  const ui = {};
  const NA = polys(W, 'NA');

  // ---------------- HUD
  const hud = $('#hud');
  const loc = el('div', 'loc'), locA = el('b'), locB = el('span');
  loc.append(locA, locB); hud.append(loc);
  const clock = el('div', 'clock'); hud.append(clock);
  const mini = el('canvas', 'mini'); hud.append(mini);
  const mg = mini.getContext('2d');
  const bar = el('div', 'bar');
  const btn = (label, title, fn) => { const b = el('button', 'ib', label); b.title = title; b.onclick = e => { e.stopPropagation(); fn(); }; bar.append(b); return b; };
  btn('Map', 'Map & places (M)', () => ui.toggleMap());
  btn('⚙', 'Settings', () => ui.toggleSettings());
  btn('?', 'Controls (H)', () => ui.toggleHelp());
  hud.append(bar);
  const toast = el('div', 'toast'); hud.append(toast);
  let toastT = 0;
  ui.toast = (m, ms = 2600) => { toast.textContent = m; toast.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toast.classList.remove('on'), ms); };

  // where am I?
  let lastLoc = 0;
  ui.updateLocation = (x, z, t) => {
    if (t - lastLoc < 0.35) return; lastLoc = t;
    let area = '';
    for (let i = 0; i < NA.length; i++) if (pipPoly(x, z, NA[i])) { area = W.na[i]; break; }
    let best = null, bd = 30 * 30;
    for (const l of W.lb) { const d = (l[1] - x) ** 2 + (l[2] - z) ** 2; if (d < bd) { bd = d; best = l[0]; } }
    const a = best || area || 'Cambridge, MA', b = best && area && area !== best ? area : '';
    if (locA.textContent !== a) locA.textContent = a;
    if (locB.textContent !== b) locB.textContent = b;
  };
  ui.updateClock = (env) => {
    const h = env.local.h, hh = Math.floor(h), mm = Math.floor((h - hh) * 60);
    const w = env.describe();
    const icon = { clear: env.night > 0.5 ? '☾' : '☀', cloudy: '☁', rain: '☂', snow: '❄', fog: '≋' }[w.kind] || '';
    const txt = `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}  ${icon} ${w.temp}`;
    if (clock.textContent !== txt) clock.textContent = txt;
  };
  ui.drawMini = (p, camYaw) => {
    const s = Math.min(innerWidth, innerHeight) < 600 ? 112 : 150, dpr = Math.min(devicePixelRatio, 2);
    if (mini.width !== s * dpr) { mini.width = mini.height = s * dpr; mini.style.width = mini.style.height = s + 'px'; }
    const g = mg, R = s * dpr / 2, k = 1.4 * dpr;     // map px -> screen px
    g.save(); g.clearRect(0, 0, R * 2, R * 2);
    g.beginPath(); g.arc(R, R, R - 1, 0, 6.283); g.clip();
    g.fillStyle = '#d9d6c8'; g.fillRect(0, 0, R * 2, R * 2);
    g.translate(R, R); g.rotate(camYaw + Math.PI); g.scale(k, k);
    g.drawImage(map.canvas, -map.X(p.x), -map.Z(p.z));
    g.restore();
    g.save(); g.translate(R, R); g.rotate(camYaw + Math.PI - p.yaw + Math.PI);
    g.fillStyle = '#a51c30'; g.strokeStyle = '#fff'; g.lineWidth = 1.5 * dpr;
    g.beginPath(); g.moveTo(0, -8 * dpr); g.lineTo(6 * dpr, 6 * dpr); g.lineTo(0, 3 * dpr); g.lineTo(-6 * dpr, 6 * dpr); g.closePath(); g.fill(); g.stroke();
    g.restore();
    // north marker
    const a = camYaw + Math.PI; g.fillStyle = '#222'; g.font = `600 ${10 * dpr}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('N', R + Math.sin(-a) * (R - 10 * dpr) * -1, R - Math.cos(-a) * (R - 10 * dpr));
    g.beginPath(); g.arc(R, R, R - 1, 0, 6.283); g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 2 * dpr; g.stroke();
  };

  // ---------------- big map + places
  const mapPane = el('div', 'pane map hidden');
  const mapHead = el('div', 'pane-head'); mapHead.append(el('h2', null, 'Map'), el('span', 'muted', 'Click anywhere on the map, or pick a place, to go there.'));
  const close1 = el('button', 'x', '×'); close1.onclick = () => ui.toggleMap(false); mapHead.append(close1);
  const mapWrap = el('div', 'map-wrap'), mapCanvas = el('canvas'), places = el('div', 'places');
  mapWrap.append(mapCanvas); mapPane.append(mapHead, el('div', 'map-body')); mapPane.lastChild.append(mapWrap, places);
  document.body.append(mapPane);
  for (const pl of W.pl) {
    const b = el('button', 'place', pl[0]);
    b.onclick = () => { ctx.teleport(pl[1], pl[2], Math.atan2(pl[3] - pl[1], pl[4] - pl[2])); ui.toggleMap(false); ui.toast(pl[0]); };
    places.append(b);
  }
  let mapView = null;
  const drawBig = () => {
    const r = mapWrap.getBoundingClientRect(), dpr = Math.min(devicePixelRatio, 2);
    mapCanvas.width = r.width * dpr; mapCanvas.height = r.height * dpr;
    const g = mapCanvas.getContext('2d');
    const s = Math.min(mapCanvas.width / map.canvas.width, mapCanvas.height / map.canvas.height);
    const ox = (mapCanvas.width - map.canvas.width * s) / 2, oy = (mapCanvas.height - map.canvas.height * s) / 2;
    g.fillStyle = '#d9d6c8'; g.fillRect(0, 0, mapCanvas.width, mapCanvas.height);
    g.drawImage(map.canvas, ox, oy, map.canvas.width * s, map.canvas.height * s);
    mapView = { s, ox, oy, dpr };
    g.font = `600 ${11 * dpr}px system-ui`; g.textAlign = 'center';
    for (const pl of W.pl) {
      const x = ox + map.X(pl[3]) * s, y = oy + map.Z(pl[4]) * s;
      g.fillStyle = '#1b1b1b'; g.beginPath(); g.arc(x, y, 3 * dpr, 0, 6.283); g.fill();
      g.lineWidth = 3 * dpr; g.strokeStyle = 'rgba(255,255,255,.85)'; g.strokeText(pl[0], x, y - 7 * dpr); g.fillText(pl[0], x, y - 7 * dpr);
    }
    const p = ctx.player;
    const x = ox + map.X(p.x) * s, y = oy + map.Z(p.z) * s;
    g.fillStyle = '#a51c30'; g.strokeStyle = '#fff'; g.lineWidth = 2 * dpr;
    g.beginPath(); g.arc(x, y, 6 * dpr, 0, 6.283); g.fill(); g.stroke();
  };
  mapCanvas.onclick = e => {
    if (!mapView) return;
    const r = mapCanvas.getBoundingClientRect(), { s, ox, oy, dpr } = mapView;
    const px = ((e.clientX - r.left) * dpr - ox) / s, py = ((e.clientY - r.top) * dpr - oy) / s;
    const x = px / map.S + W.bounds[0], z = py / map.S + W.bounds[1];
    ctx.teleport(x, z); ui.toggleMap(false);
  };
  ui.toggleMap = (on = mapPane.classList.contains('hidden')) => {
    closeAll(); mapPane.classList.toggle('hidden', !on); ctx.paused(on);
    if (on) requestAnimationFrame(drawBig);
  };

  // ---------------- settings
  const setPane = el('div', 'pane settings hidden');
  const sh = el('div', 'pane-head'); sh.append(el('h2', null, 'Settings'));
  const close2 = el('button', 'x', '×'); close2.onclick = () => ui.toggleSettings(false); sh.append(close2);
  setPane.append(sh);
  const row = (label, opts, get, set) => {
    const r = el('div', 'row'); r.append(el('label', null, label));
    const seg = el('div', 'seg');
    for (const [v, t] of opts) {
      const b = el('button', null, t);
      b.onclick = () => { set(v); [...seg.children].forEach(c => c.classList.toggle('on', c === b)); };
      if (get() === v) b.classList.add('on');
      seg.append(b);
    }
    r.append(seg); setPane.append(r);
  };
  row('Time', [['live', 'Now'], [7, 'Morning'], [12.5, 'Noon'], [16.3, 'Golden'], [21, 'Night']], () => ctx.env.mode, v => { ctx.env.mode = v; });
  row('Weather', [['live', 'Live'], ['clear', 'Clear'], ['cloudy', 'Cloudy'], ['rain', 'Rain'], ['snow', 'Snow']], () => ctx.env.weatherMode, v => { ctx.env.weatherMode = v; });
  row('Season', [['live', 'Today'], [1, 'Spring'], [2, 'Summer'], [3, 'Autumn'], [0, 'Winter']], () => ctx.seasonMode, v => ctx.setSeason(v));
  row('Quality', [[0, 'Fast'], [1, 'Balanced'], [2, 'Sharp']], () => ctx.quality, v => ctx.setQuality(v));
  setPane.append(el('p', 'muted small', W.credit + '. Unofficial fan project — not affiliated with or endorsed by Harvard University.'));
  document.body.append(setPane);
  ui.toggleSettings = (on = setPane.classList.contains('hidden')) => { closeAll(); setPane.classList.toggle('hidden', !on); ctx.paused(on); };

  // ---------------- help
  const helpPane = el('div', 'pane help hidden');
  const hh = el('div', 'pane-head'); hh.append(el('h2', null, 'Controls'));
  const close3 = el('button', 'x', '×'); close3.onclick = () => ui.toggleHelp(false); hh.append(close3);
  helpPane.append(hh);
  const keys = [['W A S D / arrows', 'walk'], ['Shift', 'run'], ['Space', 'jump'], ['Mouse / drag', 'look around'], ['Scroll', 'zoom'],
    ['V', 'first person'], ['F', 'fly (Space up, C down)'], ['M', 'map & places'], ['H', 'this help']];
  const kl = el('div', 'keys');
  for (const [k, d] of keys) { kl.append(el('kbd', null, k), el('span', null, d)); }
  helpPane.append(kl, el('p', 'muted small', 'On a phone: left thumb walks, right thumb looks. Every building height, tree and tower is measured from the 2021 USGS LiDAR survey; sidewalks, crosswalks, fences, street trees and lights come from the City of Cambridge survey; names and paths from OpenStreetMap.'));
  document.body.append(helpPane);
  ui.toggleHelp = (on = helpPane.classList.contains('hidden')) => { closeAll(); helpPane.classList.toggle('hidden', !on); ctx.paused(on); };
  const closeAll = () => { for (const p of [mapPane, setPane, helpPane]) p.classList.add('hidden'); ctx.paused(false); };
  ui.anyOpen = () => [mapPane, setPane, helpPane].some(p => !p.classList.contains('hidden'));
  ui.closeAll = closeAll;
  addEventListener('keydown', e => {
    if (!ctx.playing()) return;
    if (e.code === 'KeyM') ui.toggleMap();
    if (e.code === 'KeyH') ui.toggleHelp();
    if (e.code === 'Escape' && ui.anyOpen()) closeAll();
  });

  // ---------------- touch controls
  const coarse = matchMedia('(pointer: coarse)').matches;
  ui.touch = { move: null };
  if (coarse) {
    const stick = el('div', 'stick'), knob = el('div', 'knob'); stick.append(knob); hud.append(stick);
    const tb = el('div', 'tbtns');
    const jump = el('button', 'tb', 'Jump'), run = el('button', 'tb', 'Run'), fly = el('button', 'tb', 'Fly');
    tb.append(fly, run, jump); hud.append(tb);
    let running = false;
    jump.ontouchstart = e => { e.preventDefault(); ctx.player.input.jump = true; };
    run.ontouchstart = e => { e.preventDefault(); running = !running; run.classList.toggle('on', running); };
    fly.ontouchstart = e => { e.preventDefault(); ctx.player.fly = !ctx.player.fly; fly.classList.toggle('on', ctx.player.fly); };
    let sid = null, sx = 0, sy = 0, lid = null, lx = 0, ly = 0;
    const cv = $('#gl');
    cv.addEventListener('touchstart', e => {
      for (const t of e.changedTouches) {
        if (t.clientX < innerWidth * 0.45 && sid === null) { sid = t.identifier; sx = t.clientX; sy = t.clientY; stick.style.left = sx - 55 + 'px'; stick.style.top = sy - 55 + 'px'; stick.classList.add('on'); }
        else if (lid === null) { lid = t.identifier; lx = t.clientX; ly = t.clientY; }
      }
      e.preventDefault();
    }, { passive: false });
    cv.addEventListener('touchmove', e => {
      for (const t of e.changedTouches) {
        if (t.identifier === sid) {
          let dx = (t.clientX - sx) / 50, dy = (t.clientY - sy) / 50; const m = Math.hypot(dx, dy);
          if (m > 1) { dx /= m; dy /= m; }
          knob.style.transform = `translate(${dx * 38}px, ${dy * 38}px)`;
          ui.touch.move = [dx, -dy, running || m > 1.6];
        } else if (t.identifier === lid) { ctx.player.look((t.clientX - lx) * 1.4, (t.clientY - ly) * 1.4); lx = t.clientX; ly = t.clientY; }
      }
      e.preventDefault();
    }, { passive: false });
    const end = e => {
      for (const t of e.changedTouches) {
        if (t.identifier === sid) { sid = null; ui.touch.move = null; knob.style.transform = ''; stick.classList.remove('on'); }
        if (t.identifier === lid) lid = null;
      }
    };
    cv.addEventListener('touchend', end); cv.addEventListener('touchcancel', end);
  }
  ui.coarse = coarse;
  return ui;
}

// ---------------------------------------------------------------- title screen + character
export function createTitle(onPlay, look, onLook) {
  const t = $('#title');
  const menu = $('#title-menu'), custom = $('#title-custom');
  menu.querySelector('[data-act=play]').onclick = () => onPlay();
  menu.querySelector('[data-act=look]').onclick = () => { t.classList.add('sub'); custom.classList.add('on'); };
  for (const k of ['hoodie', 'skin', 'hair', 'pants']) {
    const r = el('div', 'crow'); r.append(el('span', null, k === 'hoodie' ? 'Hoodie' : k[0].toUpperCase() + k.slice(1)));
    const sw = el('div', 'swatches');
    LOOKS[k].forEach((c, i) => {
      const b = el('button', 'sw'); b.style.background = c; b.setAttribute('aria-label', `${k} ${i + 1}`);
      if (look[k] === i) b.classList.add('on');
      b.onclick = () => { look[k] = i; [...sw.children].forEach(x => x.classList.toggle('on', x === b)); onLook(look); };
      sw.append(b);
    });
    r.append(sw); custom.insertBefore(r, custom.lastElementChild);
  }
  custom.querySelector('[data-act=done]').onclick = () => { t.classList.remove('sub'); custom.classList.remove('on'); };
  return {
    ready() { t.classList.add('live'); },
    hide() { t.classList.add('off'); setTimeout(() => t.remove(), 800); },
  };
}
