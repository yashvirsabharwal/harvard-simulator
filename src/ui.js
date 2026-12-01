// HUD, title screen, map, settings, touch controls. Plain DOM; styles live in index.html.
import { polys, lines, hex } from './data.js';
import { pipPoly } from './world.js';
import { LOOKS } from './player.js';
import { createBigMap, MAPC } from './map.js';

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
  const S = 0.9; // px per metre
  const c = document.createElement('canvas');
  c.width = Math.ceil((bx1 - bx0) * S); c.height = Math.ceil((bz1 - bz0) * S);
  const g = c.getContext('2d');
  const X = x => (x - bx0) * S, Z = z => (z - bz0) * S;
  g.fillStyle = '#e4e1d6'; g.fillRect(0, 0, c.width, c.height);
  const path = rings => { g.beginPath(); for (const r of rings) { for (let i = 0; i < r.length; i += 2) (i ? g.lineTo : g.moveTo).call(g, X(r[i]), Z(r[i + 1])); g.closePath(); } };
  const AP = polys(W, 'A'), AK = W.A['A.k'];
  for (let i = 0; i < AP.length; i++) { const k = W.gk[AK[i]]; if (!MAPC[k]) continue; g.fillStyle = MAPC[k]; path(AP[i]); g.fill('evenodd'); }
  const RL = lines(W, 'R'), RW = W.A['R.w'];
  g.lineCap = g.lineJoin = 'round';
  for (let i = 0; i < RL.length; i++) {
    const w = RW[i] / 10, r = RL[i];
    g.strokeStyle = w > 3 ? '#ffffff' : '#f7f4ee'; g.lineWidth = Math.max(1, w * S);
    g.beginPath(); for (let k = 0; k < r.length; k += 2) (k ? g.lineTo : g.moveTo).call(g, X(r[k]), Z(r[k + 1])); g.stroke();
  }
  const BP = polys(W, 'B'), RC = W.A['B.rc'];
  g.strokeStyle = 'rgba(70,60,55,.45)'; g.lineWidth = 0.7;
  BP.forEach((b, i) => {
    const q = RC[i], l = v => Math.round(v * 0.75 + 70);
    g.fillStyle = `rgb(${l(((q >> 11) & 31) * 8.2)},${l(((q >> 5) & 63) * 4.05)},${l((q & 31) * 8.2)})`;
    path(b); g.fill('evenodd'); g.stroke();
  });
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
  const online = el('div', 'online'); online.hidden = true; hud.append(online);
  ui.setOnline = n => { online.hidden = n < 0; online.textContent = n === 0 ? 'Online · just you' : `Online · ${n + 1} here`; };
  const prompt = el('button', 'prompt'); prompt.hidden = true; hud.append(prompt);
  prompt.onclick = e => { e.stopPropagation(); ui.onInteract?.(); };
  ui.prompt = t => { if (prompt.textContent !== t) prompt.textContent = t; prompt.hidden = !t; };
  const tags = el('div', 'tags'); hud.append(tags);
  const tagEls = new Map();
  ui.drawTags = (peers, VP, cam, cv) => {
    const W2 = cv.clientWidth, H2 = cv.clientHeight, seen = new Set();
    for (const [id, p] of peers) {
      const x = p.x - cam[0], y = p.y + 2.15 - cam[1], z = p.z - cam[2];
      const cx = VP[0] * x + VP[4] * y + VP[8] * z + VP[12], cy = VP[1] * x + VP[5] * y + VP[9] * z + VP[13], cw = VP[3] * x + VP[7] * y + VP[11] * z + VP[15];
      const d = Math.hypot(x, z);
      if (cw <= 0.1 || d > 120) continue;
      let t = tagEls.get(id);
      if (!t) { t = el('span', 'tag'); tags.append(t); tagEls.set(id, t); }
      if (t.textContent !== p.name) t.textContent = p.name;
      t.style.transform = `translate(${((cx / cw) * 0.5 + 0.5) * W2}px, ${(0.5 - (cy / cw) * 0.5) * H2}px) translate(-50%, -100%)`;
      t.style.opacity = d > 60 ? String(Math.max(0, 1 - (d - 60) / 60)) : '1';
      seen.add(id);
    }
    for (const [id, t] of tagEls) if (!seen.has(id)) { t.remove(); tagEls.delete(id); }
  };
  let toastT = 0;
  ui.toast = (m, ms = 2600) => { toast.textContent = m; toast.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toast.classList.remove('on'), ms); };

  // where am I? (+ landmark discoveries)
  let lastLoc = 0;
  const found = new Set(store.get('found', []));
  ui.found = found;
  ui.updateLocation = (x, z, t) => {
    if (t - lastLoc < 0.35) return; lastLoc = t;
    for (const pl of W.pl) {
      if (found.has(pl[0])) continue;
      if (Math.hypot(pl[3] - x, pl[4] - z) < 45 || Math.hypot(pl[1] - x, pl[2] - z) < 12) {
        found.add(pl[0]); store.set('found', [...found]);
        ui.toast(found.size === W.pl.length ? `Discovered ${pl[0]} — all ${W.pl.length} landmarks found!` : `Discovered ${pl[0]} · ${found.size}/${W.pl.length}`, 3000);
        ui.refreshPlaces?.();
      }
    }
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
    g.fillStyle = '#e4e1d6'; g.fillRect(0, 0, R * 2, R * 2);
    g.translate(R, R); g.rotate(camYaw + Math.PI); g.scale(k / 1.5, k / 1.5);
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
  const mapHead = el('div', 'pane-head'); mapHead.append(el('h2', null, 'Map'), el('span', 'muted', 'Drag to pan, scroll or pinch to zoom, click to go there.'));
  const close1 = el('button', 'x', '×'); close1.onclick = () => ui.toggleMap(false); mapHead.append(close1);
  const mapWrap = el('div', 'map-wrap'), mapCanvas = el('canvas'), places = el('div', 'places');
  mapWrap.append(mapCanvas); mapPane.append(mapHead, el('div', 'map-body')); mapPane.lastChild.append(mapWrap, places);
  document.body.append(mapPane);
  const progress = el('p', 'muted small progress');
  const share = el('button', 'place share', 'Copy link to where I am');
  share.onclick = async () => {
    const link = ctx.shareLink();
    try { await navigator.clipboard.writeText(link); share.textContent = 'Link copied'; } catch { share.textContent = link; }
    setTimeout(() => { share.textContent = 'Copy link to where I am'; }, 2500);
  };
  places.append(share, progress);
  const placeBtns = W.pl.map(pl => {
    const b = el('button', 'place', pl[0]);
    b.onclick = () => { ctx.teleport(pl[1], pl[2], Math.atan2(pl[3] - pl[1], pl[4] - pl[2])); ui.toggleMap(false); ui.toast(pl[0]); };
    places.append(b);
    return b;
  });
  ui.refreshPlaces = () => {
    placeBtns.forEach((b, i) => b.classList.toggle('found', found.has(W.pl[i][0])));
    progress.textContent = `Landmarks discovered: ${found.size} of ${W.pl.length}. Walk up to one to tick it off.`;
  };
  const big = createBigMap(W, ctx, mapCanvas, (x, z) => { ctx.teleport(x, z); ui.toggleMap(false); });
  const mc = el('div', 'map-ctrl');
  const mb = (t, title, fn) => { const b = el('button', null, t); b.title = title; b.onclick = e => { e.stopPropagation(); fn(b); }; mc.append(b); return b; };
  mb('+', 'Zoom in', () => big.zoom(1.6)); mb('−', 'Zoom out', () => big.zoom(1 / 1.6)); mb('◎', 'Centre on me', () => big.center());
  mb('Satellite', 'Show the 2025 aerial photo', b => { big.setPhoto(!big.photo); b.textContent = big.photo ? 'Map' : 'Satellite'; });
  mapWrap.append(mc);
  addEventListener('resize', () => { if (!mapPane.classList.contains('hidden')) big.resize(); });
  ui.toggleMap = (on = mapPane.classList.contains('hidden')) => {
    closeAll(); mapPane.classList.toggle('hidden', !on); ctx.paused(on);
    if (on) { ui.refreshPlaces(); requestAnimationFrame(() => big.open()); }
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
  row('Season', [[2, 'Summer'], [1, 'Spring'], ['live', 'Today'], [3, 'Autumn'], [0, 'Winter']], () => ctx.seasonMode, v => ctx.setSeason(v));
  row('Quality', [[0, 'Fast'], [1, 'Balanced'], [2, 'Sharp']], () => ctx.quality, v => ctx.setQuality(v));
  const slider = (id, label, key, min, max, step, fmt) => {
    const r = el('div', 'row slider'), lab = el('label', null, label), out = el('output');
    lab.htmlFor = id;
    const inp = el('input'); Object.assign(inp, { type: 'range', id, min, max, step, value: ctx.cfg[key] });
    const show = () => { out.textContent = fmt(+inp.value); };
    inp.oninput = () => { ctx.setMove(key, +inp.value); show(); };
    show();
    const head = el('div', 'slider-head'); head.append(lab, out);
    r.append(head, inp); setPane.append(r);
    return inp;
  };
  setPane.append(el('h3', null, 'Movement'));
  const sliders = [
    slider('s-walk', 'Walk speed', 'walk', 1, 12, 0.1, v => `${v.toFixed(1)} m/s`),
    slider('s-run', 'Run speed (Shift)', 'run', 3, 30, 0.5, v => `${v.toFixed(1)} m/s`),
    slider('s-jump', 'Jump height', 'jump', 0.3, 12, 0.1, v => `${(0.85 * v).toFixed(1)} m`),
    slider('s-grav', 'Gravity', 'gravity', 3, 40, 0.5, v => `${v.toFixed(1)} m/s²`),
    slider('s-fly', 'Fly speed (F)', 'fly', 5, 150, 1, v => `${v} m/s`),
    slider('s-sens', 'Look sensitivity', 'sens', 0.3, 3, 0.05, v => `${v.toFixed(2)}×`),
    slider('s-fov', 'Field of view', 'fov', 45, 100, 1, v => `${v}°`),
  ];
  const reset = el('button', 'place', 'Reset movement');
  reset.onclick = () => { ctx.resetMove(); sliders.forEach(s2 => { const k = { 's-walk': 'walk', 's-run': 'run', 's-jump': 'jump', 's-grav': 'gravity', 's-fly': 'fly', 's-sens': 'sens', 's-fov': 'fov' }[s2.id]; s2.value = ctx.cfg[k]; s2.oninput(); }); };
  setPane.append(reset);
  setPane.append(el('h3', null, 'Multiplayer'));
  row('Others on campus', [[true, 'Show'], [false, 'Hide']], () => store.get('mp', true), v => ctx.setMultiplayer(v));
  const nr = el('div', 'row'), nl = el('label', null, 'Your name tag'), ni = el('input');
  nl.htmlFor = 'name-in';
  Object.assign(ni, { id: 'name-in', type: 'text', maxLength: 20, placeholder: 'Visitor', value: store.get('name', ''), autocomplete: 'off' });
  ni.onchange = () => ctx.setName(ni.value.trim().slice(0, 20));
  ni.onkeydown = e => e.stopPropagation();
  nr.append(nl, ni); setPane.append(nr);
  setPane.append(el('p', 'muted small', 'Players connect to each other directly (peer to peer). Only your position, outfit and name tag are shared.'));
  setPane.append(el('p', 'muted small', W.credit + '. Unofficial fan project — not affiliated with or endorsed by Harvard University.'));
  document.body.append(setPane);
  ui.toggleSettings = (on = setPane.classList.contains('hidden')) => { closeAll(); setPane.classList.toggle('hidden', !on); ctx.paused(on); };

  // ---------------- help
  const helpPane = el('div', 'pane help hidden');
  const hh = el('div', 'pane-head'); hh.append(el('h2', null, 'Controls'));
  const close3 = el('button', 'x', '×'); close3.onclick = () => ui.toggleHelp(false); hh.append(close3);
  helpPane.append(hh);
  const keys = [['W A S D / arrows', 'walk'], ['Shift', 'run'], ['Space', 'jump'], ['Mouse / drag', 'look around'], ['Scroll', 'zoom'],
    ['V', 'first person'], ['F', 'fly (Space up, C down)'], ['M', 'map, places & share link'], ['E', 'interact (try the statue)'], ['P', 'photo mode (hide the HUD)'], ['H', 'this help']];
  const kl = el('div', 'keys');
  for (const [k, d] of keys) { kl.append(el('kbd', null, k), el('span', null, d)); }
  helpPane.append(kl, el('p', 'muted small', 'On a phone: left thumb walks, right thumb looks. Buildings are the City of Cambridge 3D models (photogrammetry, ~10 cm), checked against the 2021 USGS LiDAR survey; ground and roofs carry the 2025 MassGIS aerial photos; sidewalks, crosswalks, fences, street trees and lights come from the City of Cambridge survey; names and paths from OpenStreetMap.'));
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
