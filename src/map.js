// Full-screen map: crisp vector drawing at any zoom (buildings in their measured roof colours, paths, water,
// trees, names), pan/zoom by mouse, wheel or pinch, optional 2025 aerial photo underlay, click to teleport.
import { polys, lines } from './data.js';

export const MAPC = {
  grass: '#b9d09a', garden: '#b2ca92', wood: '#9fbd84', pitch: '#a9cf8a', water: '#8fbcd4', parking: '#d3d0c8', plaza: '#ebe6dc',
  sw_concrete: '#eeede8', sw_brick: '#e5cabd', sw_asphalt: '#dedcd7', path: '#f1eee6', path_dirt: '#e6dccb', island: '#c9d6ac',
  track: '#dba08a', court: '#acc6c9', flowerbed: '#b3c690', construction: '#ddd0bb', playground: '#e6d2b4', sand: '#eadcb3',
};
const PHOTO = 'https://tiles.arcgis.com/tiles/hGdibHYSPO59RG1h/arcgis/rest/services/Massachusetts_Aerial_Imagery_2025/MapServer/tile/';

export function createBigMap(W, ctx, canvas, onPick) {
  const g = canvas.getContext('2d');
  const R = 6378137, [LAT0, LON0] = W.origin;
  const KX = Math.cos(LAT0 * Math.PI / 180) * R * Math.PI / 180, KY = R * Math.PI / 180;
  // ---- geometry, built once
  const AP = polys(W, 'A'), AK = W.A['A.k'];
  const areaPaths = [];
  for (let i = 0; i < AP.length; i++) {
    const k = W.gk[AK[i]]; if (!MAPC[k]) continue;
    const p = new Path2D();
    for (const r of AP[i]) { for (let j = 0; j < r.length; j += 2) j ? p.lineTo(r[j], r[j + 1]) : p.moveTo(r[j], r[j + 1]); p.closePath(); }
    areaPaths.push([MAPC[k], p, k === 'water']);
  }
  const RL = lines(W, 'R'), RW = W.A['R.w'];
  const roads = RL.map((r, i) => { const p = new Path2D(); for (let j = 0; j < r.length; j += 2) j ? p.lineTo(r[j], r[j + 1]) : p.moveTo(r[j], r[j + 1]); return [RW[i] / 10, p]; })
    .sort((a, b) => a[0] - b[0]);
  const BP = polys(W, 'B'), RC = W.A['B.rc'], BN = W.A['B.name'];
  const blds = BP.map((rings, i) => {
    const p = new Path2D();
    let cx = 0, cz = 0, n = 0, x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (const r of rings) { for (let j = 0; j < r.length; j += 2) { j ? p.lineTo(r[j], r[j + 1]) : p.moveTo(r[j], r[j + 1]); } p.closePath(); }
    const o = rings[0];
    for (let j = 0; j < o.length; j += 2) { cx += o[j]; cz += o[j + 1]; n++; x0 = Math.min(x0, o[j]); x1 = Math.max(x1, o[j]); z0 = Math.min(z0, o[j + 1]); z1 = Math.max(z1, o[j + 1]); }
    const q = RC[i];
    // roof colour from the photo, lifted a little so the map reads light
    const r8 = ((q >> 11) & 31) * 8.2, g8 = ((q >> 5) & 63) * 4.05, b8 = (q & 31) * 8.2;
    const lift = v => Math.round(v * 0.75 + 70);
    return { p, fill: `rgb(${lift(r8)},${lift(g8)},${lift(b8)})`, cx: cx / n, cz: cz / n, w: Math.max(x1 - x0, z1 - z0), name: BN[i] >= 0 ? W.names[BN[i]] : null, bb: [x0, z0, x1, z1] };
  });
  const tx = W.A['T.x'], tz = W.A['T.z'], tr = W.A['T.r'];

  // ---- view
  const [bx0, bz0, bx1, bz1] = W.bounds;
  const view = { cx: 0, cz: 0, s: 1 };        // s = screen px per metre (CSS px)
  let photo = false, dpr = 1, Wd = 0, Hd = 0;
  const tiles = new Map();
  const fit = () => {
    const r = canvas.getBoundingClientRect();
    Wd = r.width; Hd = r.height; dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(Wd * dpr); canvas.height = Math.round(Hd * dpr);
  };
  const toScreen = (x, z) => [(x - view.cx) * view.s + Wd / 2, (z - view.cz) * view.s + Hd / 2];
  const toWorld = (sx, sy) => [(sx - Wd / 2) / view.s + view.cx, (sy - Hd / 2) / view.s + view.cz];
  const clampView = () => {
    view.s = Math.min(12, Math.max(Math.min(Wd / (bx1 - bx0), Hd / (bz1 - bz0)) * 0.9, view.s));
    view.cx = Math.min(bx1, Math.max(bx0, view.cx)); view.cz = Math.min(bz1, Math.max(bz0, view.cz));
  };

  function drawPhoto() {
    const [wx0, wz0] = toWorld(0, 0), [wx1, wz1] = toWorld(Wd, Hd);
    const mPerPx = 1 / (view.s * dpr);
    const lat = LAT0 * Math.PI / 180;
    const z = Math.max(14, Math.min(20, Math.round(Math.log2(156543.03 * Math.cos(lat) / mPerPx))));
    const n = 2 ** z;
    const tileX = x => ((LON0 + x / KX) + 180) / 360 * n;
    const tileY = zz => { const la = (LAT0 - zz / KY) * Math.PI / 180; return (1 - Math.asinh(Math.tan(la)) / Math.PI) / 2 * n; };
    const worldX = t => (t / n * 360 - 180 - LON0) * KX;
    const worldZ = t => { const la = Math.atan(Math.sinh(Math.PI * (1 - 2 * t / n))) * 180 / Math.PI; return -(la - LAT0) * KY; };
    let pending = false;
    for (let ty = Math.floor(tileY(wz0)); ty <= Math.floor(tileY(wz1)); ty++)
      for (let txi = Math.floor(tileX(wx0)); txi <= Math.floor(tileX(wx1)); txi++) {
        const key = `${z}/${ty}/${txi}`;
        let im = tiles.get(key);
        if (!im) {
          im = new Image(); im.decoding = 'async'; im.src = PHOTO + key; im.onload = () => draw(); tiles.set(key, im);
          if (tiles.size > 600) tiles.delete(tiles.keys().next().value);
        }
        const [sx0, sy0] = toScreen(worldX(txi), worldZ(ty)), [sx1, sy1] = toScreen(worldX(txi + 1), worldZ(ty + 1));
        if (im.complete && im.naturalWidth) g.drawImage(im, sx0, sy0, sx1 - sx0 + 0.5, sy1 - sy0 + 0.5);
        else pending = true;
      }
    return pending;
  }

  function draw() {
    if (!Wd) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#e4e1d6'; g.fillRect(0, 0, Wd, Hd);
    const s = view.s;
    if (photo) drawPhoto();
    g.save();
    g.translate(Wd / 2 - view.cx * s, Hd / 2 - view.cz * s); g.scale(s, s);
    if (!photo) {
      for (const [c, p] of areaPaths) { g.fillStyle = c; g.fill(p, 'evenodd'); }
      g.lineCap = g.lineJoin = 'round';
      for (const [w, p] of roads) { g.strokeStyle = w > 3 ? '#ffffff' : '#f7f4ee'; g.lineWidth = Math.max(w, 1.2 / s); g.stroke(p); }
      if (s > 1.2) {   // trees
        g.fillStyle = 'rgba(92,140,72,0.55)';
        for (let i = 0; i < tx.length; i++) { g.beginPath(); g.arc(tx[i] / 10, tz[i] / 10, Math.max(tr[i] / 10 * 0.8, 1.2), 0, 6.283); g.fill(); }
      }
    }
    g.lineWidth = 0.9 / s; g.strokeStyle = photo ? 'rgba(255,255,255,.55)' : 'rgba(70,60,55,.45)';
    for (const b of blds) { if (!photo) { g.fillStyle = b.fill; g.fill(b.p, 'evenodd'); } g.stroke(b.p); }
    g.restore();
    // names: big buildings first, skip overlaps
    g.font = '600 11px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineJoin = 'round';
    const used = [];
    const label = (t, x, z, prio) => {
      const [sx, sy] = toScreen(x, z);
      if (sx < -50 || sy < -20 || sx > Wd + 50 || sy > Hd + 20) return;
      const w = g.measureText(t).width + 8, box = [sx - w / 2, sy - 9, sx + w / 2, sy + 9];
      if (used.some(u => box[0] < u[2] && box[2] > u[0] && box[1] < u[3] && box[3] > u[1])) return;
      used.push(box);
      g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,.9)'; g.fillStyle = prio ? '#7a1424' : '#2a2522';
      g.strokeText(t, sx, sy); g.fillText(t, sx, sy);
    };
    for (const pl of W.pl) label(pl[0], pl[3], pl[4], true);
    for (const b of [...blds].sort((a, c) => c.w - a.w)) if (b.name && b.w * s > Math.max(36, b.name.length * 4.5)) label(b.name, b.cx, b.cz, false);
    // people
    if (ctx.net) for (const q of ctx.net.peers.values()) {
      const [sx, sy] = toScreen(q.x, q.z);
      g.fillStyle = '#2f6fb0'; g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath(); g.arc(sx, sy, 4.5, 0, 6.283); g.fill(); g.stroke();
    }
    const p = ctx.player, [px, py] = toScreen(p.x, p.z);
    g.save(); g.translate(px, py); g.rotate(-p.yaw + Math.PI);
    g.fillStyle = '#a51c30'; g.strokeStyle = '#fff'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, -10); g.lineTo(7, 7); g.lineTo(0, 3); g.lineTo(-7, 7); g.closePath(); g.fill(); g.stroke();
    g.restore();
    // scale bar
    const m = [10, 20, 50, 100, 200, 500, 1000].find(v => v * s > 70) || 1000;
    g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(12, Hd - 30, m * s + 16, 20);
    g.fillStyle = '#222'; g.fillRect(20, Hd - 18, m * s, 3); g.font = '600 10px system-ui'; g.textAlign = 'left';
    g.fillText(m >= 1000 ? '1 km' : m + ' m', 20, Hd - 24);
    if (photo) { g.font = '10px system-ui'; g.textAlign = 'right'; g.fillStyle = 'rgba(255,255,255,.9)'; g.fillText('Imagery: MassGIS 2025', Wd - 10, Hd - 10); }
  }

  // ---- interaction: drag to pan, wheel/pinch to zoom, click (no drag) to teleport
  const pts = new Map(); let moved = 0, pinch = null;
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: view.s }; } });
  canvas.addEventListener('pointermove', e => {
    const prev = pts.get(e.pointerId); if (!prev) return;
    const dx = e.clientX - prev[0], dy = e.clientY - prev[1]; pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2 && pinch) { const [a, b] = [...pts.values()]; view.s = pinch.s * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d; moved += 10; }
    else { view.cx -= dx / view.s; view.cz -= dy / view.s; moved += Math.abs(dx) + Math.abs(dy); }
    clampView(); draw();
  });
  const up = e => {
    if (pts.size === 1 && moved < 6 && e.type === 'pointerup') {
      const r = canvas.getBoundingClientRect(), [x, z] = toWorld(e.clientX - r.left, e.clientY - r.top);
      onPick(x, z);
    }
    pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
  };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top, [wx, wz] = toWorld(sx, sy);
    view.s *= Math.exp(-e.deltaY * 0.0015); clampView();
    const [nx, nz] = toWorld(sx, sy); view.cx += wx - nx; view.cz += wz - nz; clampView(); draw();
  }, { passive: false });

  return {
    open() { fit(); view.cx = ctx.player.x; view.cz = ctx.player.z; if (view.s < 0.5) view.s = 1.2; clampView(); draw(); },
    zoom(k) { view.s *= k; clampView(); draw(); },
    center() { view.cx = ctx.player.x; view.cz = ctx.player.z; clampView(); draw(); },
    setPhoto(v) { photo = v; draw(); },
    get photo() { return photo; },
    resize() { fit(); clampView(); draw(); },
  };
}
