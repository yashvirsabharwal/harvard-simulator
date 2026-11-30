// Peer-to-peer presence (no chat, no server): Trystero over Nostr relays for signalling,
// WebRTC data channels for pose/profile. Everything here is best-effort: any failure leaves
// `peers` empty and the single-player game untouched.

const APP_ID = 'harvard-simulator.yashvir.me';
const ROOM_ID = 'campus-v1';
// Open relays that accept ephemeral events from anonymous keys. Trystero announces on all of
// them; peers only need to share one. Unreachable relays retry with backoff (3.3 s, doubling);
// the browser itself logs each failed WebSocket handshake, which cannot be suppressed from JS.
export const RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.nostr.net',
  'wss://nostr.data.haus',
  'wss://relay.snort.social',
  'wss://purplerelay.com',
];

const SEND_MS = 100, KEEPALIVE_MS = 2000, STALE_MS = 15000, DELAY_MS = 120, IMPORT_TIMEOUT_MS = 10000;
const MAX_DRAWN = 40, LIM = 5000, MAX_SPEED = 80, MAX_SNAPS = 12, POSE_BYTES = 24;
const TAU = Math.PI * 2, PHASE_WRAP = TAU * 100;
const noop = () => {};
const fin = v => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const wrapPi = a => a - TAU * Math.floor((a + Math.PI) / TAU);

export function cleanName(s, fallback) {
  s = String(s == null ? '' : s)
    .replace(/<[^>]*>?/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿<>&"'`\\]/g, '')
    .replace(/\s+/g, ' ').trim();
  s = Array.from(s).slice(0, 20).join('').trim();
  return s || fallback || 'Visitor ' + String(1000 + Math.floor(Math.random() * 9000));
}

function cleanLook(l) {
  const o = {}, src = l && typeof l === 'object' ? l : {};
  for (const k of ['hoodie', 'skin', 'hair', 'pants']) { const v = src[k]; o[k] = fin(v) ? clamp(Math.round(v), 0, 255) : 0; }
  return o;
}
const lookArr = l => [l.hoodie, l.skin, l.hair, l.pants];

function safe(fn, ...args) {
  try { const p = fn && fn(...args); if (p && typeof p.catch === 'function') p.catch(noop); return p; } catch { return undefined; }
}

export async function startNet(opts = {}) {
  const getLocal = typeof opts.getLocal === 'function' ? opts.getLocal : () => null;
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : noop;
  let look = cleanLook(opts.look), name = cleanName(opts.name);

  const peers = new Map();   // drawable this frame (<= MAX_DRAWN, closest)
  const state = new Map();   // id -> { snaps, name, look, heard, view } for peers heard from recently
  const joined = new Set();  // ids with an open data channel (Trystero onPeerJoin/onPeerLeave)
  let room = null, mod = null, stopped = false, sendPose = null, sendProf = null;
  let lastTry = 0, lastSent = 0, lastCount = 0, last = null;
  const buf = new DataView(new ArrayBuffer(POSE_BYTES));

  const now = () => performance.now();
  const notify = () => { if (state.size !== lastCount) { lastCount = state.size; safe(onChange, lastCount); } };
  const profile = q => (q ? { n: name, l: lookArr(look), q: 1 } : { n: name, l: lookArr(look) });
  const fallbackName = id => 'Visitor ' + String(1000 + ([...String(id)].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0) % 9000);

  const entry = id => {
    let e = state.get(id);
    if (!e) {
      e = { snaps: [], name: fallbackName(id), look: cleanLook(null), heard: now(), view: null };
      state.set(id, e);
      notify();
    }
    return e;
  };
  const drop = id => { state.delete(id); peers.delete(id); notify(); };
  const connected = id => joined.has(id);

  const readLocal = () => {
    let p;
    try { p = getLocal(); } catch { return null; }
    if (!p || !fin(p.x) || !fin(p.y) || !fin(p.z)) return null;
    return {
      x: clamp(p.x, -LIM, LIM), y: clamp(p.y, -LIM, LIM), z: clamp(p.z, -LIM, LIM),
      yaw: fin(p.yaw) ? wrapPi(p.yaw) : 0, speed: fin(p.speed) ? clamp(p.speed, 0, MAX_SPEED) : 0,
      flags: (p.fly ? 1 : 0) | (p.surf === 'water' ? 2 : 0) | (p.run ? 4 : 0),
    };
  };
  const packPose = p => {
    [p.x, p.y, p.z, p.yaw, p.speed, p.flags].forEach((v, i) => buf.setFloat32(i * 4, v, true));
    return new Uint8Array(buf.buffer.slice(0));
  };
  const changed = (a, b) => !b || a.flags !== b.flags || Math.abs(a.x - b.x) > 0.01 || Math.abs(a.y - b.y) > 0.01 ||
    Math.abs(a.z - b.z) > 0.01 || Math.abs(wrapPi(a.yaw - b.yaw)) > 0.005 || Math.abs(a.speed - b.speed) > 0.05;

  const onPose = (data, id) => {
    try {
      if (stopped || !joined.has(id) || !(data instanceof Uint8Array) || data.byteLength !== POSE_BYTES) return;
      const dv = new DataView(data.buffer, data.byteOffset, POSE_BYTES);
      const v = [0, 1, 2, 3, 4, 5].map(i => dv.getFloat32(i * 4, true));
      if (!v.every(Number.isFinite) || Math.abs(v[0]) >= LIM || Math.abs(v[1]) >= LIM || Math.abs(v[2]) >= LIM) return;
      const isNew = !state.has(id);
      const e = entry(id), t = now(), s = e.snaps, prev = s[s.length - 1];
      // After a pause (peer was idle / keepalive gap), hold the old pose until just before this one
      // so the avatar doesn't slide across the whole gap.
      if (prev && t - prev.t > SEND_MS * 1.8) s.push({ ...prev, t: t - SEND_MS });
      s.push({ t, x: v[0], y: v[1], z: v[2], yaw: wrapPi(v[3]), speed: clamp(v[4], 0, MAX_SPEED), flags: v[5] | 0 });
      if (s.length > MAX_SNAPS) s.splice(0, s.length - MAX_SNAPS);
      e.heard = t;
      if (isNew && sendProf && connected(id)) safe(sendProf, profile(true), id); // re-appeared after going stale
    } catch { /* drop */ }
  };

  const onProf = (data, id) => {
    try {
      if (stopped || !joined.has(id) || !data || typeof data !== 'object' || Array.isArray(data)) return;
      const e = entry(id);
      if (typeof data.n === 'string') e.name = cleanName(data.n.slice(0, 200), fallbackName(id));
      if (Array.isArray(data.l) && data.l.length === 4) {
        const [hoodie, skin, hair, pants] = data.l;
        e.look = cleanLook({ hoodie, skin, hair, pants });
      }
      e.heard = now();
      if (e.view) { e.view.name = e.name; e.view.look = e.look; }
      if (data.q === 1 && sendProf && connected(id)) safe(sendProf, profile(false), id);
    } catch { /* drop */ }
  };

  const interp = (e, rt) => {
    const s = e.snaps;
    if (!s.length) return null;
    let i = 0;
    while (i + 1 < s.length && s[i + 1].t <= rt) i++;
    if (i > 0) { s.splice(0, i); i = 0; }
    const a = s[0], b = s[1];
    if (!b || rt <= a.t) return a;
    const span = b.t - a.t, k = span > 0 ? clamp((rt - a.t) / span, 0, 1) : 1;
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    if (dx * dx + dy * dy + dz * dz > (MAX_SPEED * span / 1000 + 10) ** 2) return k < 1 ? a : b; // teleport: no slide
    return {
      x: a.x + dx * k, y: a.y + dy * k, z: a.z + dz * k, yaw: wrapPi(a.yaw + wrapPi(b.yaw - a.yaw) * k),
      speed: a.speed + (b.speed - a.speed) * k, flags: (k < 0.5 ? a : b).flags,
    };
  };

  function update(dt) {
    if (stopped) return;
    try {
      dt = fin(dt) ? clamp(dt, 0, 0.25) : 0;
      const t = now();
      const me = readLocal();
      if (sendPose && me && joined.size > 0 && t - lastTry >= SEND_MS) {
        lastTry = t;
        if (changed(me, last) || t - lastSent >= KEEPALIVE_MS) { safe(sendPose, packPose(me)); last = me; lastSent = t; }
      }
      const rt = t - DELAY_MS, live = [];
      for (const [id, e] of state) {
        if (t - e.heard > STALE_MS) { drop(id); continue; }
        const p = interp(e, rt);
        if (!p) continue;
        const v = e.view || (e.view = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, fly: false, swim: false, look: e.look, name: e.name, phase: Math.random() * TAU });
        v.x = p.x; v.y = p.y; v.z = p.z; v.yaw = p.yaw; v.speed = p.speed;
        v.fly = !!(p.flags & 1); v.swim = !!(p.flags & 2); v.look = e.look; v.name = e.name;
        v.phase = (v.phase + dt * (v.speed > 4.5 ? 11 : 7.5) * (v.speed > 0.2 ? 1 : 0)) % PHASE_WRAP;
        live.push(id);
      }
      let keep = live;
      if (live.length > MAX_DRAWN && me) {
        const d = id => { const v = state.get(id).view; return (v.x - me.x) ** 2 + (v.z - me.z) ** 2 + (v.y - me.y) ** 2; };
        keep = live.map(id => [d(id), id]).sort((a, b) => a[0] - b[0]).slice(0, MAX_DRAWN).map(x => x[1]);
      } else if (live.length > MAX_DRAWN) keep = live.slice(0, MAX_DRAWN);
      const ks = new Set(keep);
      for (const id of peers.keys()) if (!ks.has(id)) peers.delete(id);
      for (const id of keep) if (!peers.has(id)) peers.set(id, state.get(id).view);
    } catch { /* never break the frame loop */ }
  }

  const api = {
    peers,
    update,
    setLook(l) { look = cleanLook(l); if (sendProf && !stopped) safe(sendProf, profile(false)); },
    setName(n) { name = cleanName(n); if (sendProf && !stopped) safe(sendProf, profile(false)); return name; },
    count: () => state.size,
    get name() { return name; },
    get selfId() { return mod ? mod.selfId : null; },
    stop() {
      if (stopped) return;
      stopped = true;
      state.clear(); peers.clear(); joined.clear(); notify();
      if (room) safe(() => room.leave());
      if (mod) safe(() => {
        mod.pauseRelayReconnection();
        Object.values(mod.getRelaySockets()).forEach(s => { try { s.close(); } catch {} });
      });
    },
  };

  api.debug = () => ({ room: !!room, joined: joined.size, rtc: room ? Object.keys(room.getPeers()).length : 0, heard: api.count(), relays: mod ? Object.entries(mod.getRelaySockets()).map(([u, s]) => u.replace('wss://', '') + ':' + s.readyState).join(' ') : '' });

  try {
    if (typeof RTCPeerConnection === 'undefined' || typeof WebSocket === 'undefined' || !globalThis.crypto || !crypto.subtle) return api;
    let timer;
    const load = import('trystero/nostr');
    load.catch(noop);
    mod = await Promise.race([load, new Promise(res => { timer = setTimeout(() => res(null), IMPORT_TIMEOUT_MS); })]);
    clearTimeout(timer);
    if (!mod || stopped) { mod = null; return api; }
    room = mod.joinRoom({ appId: APP_ID, relayUrls: RELAYS }, ROOM_ID, noop);
    const pose = room.makeAction('pose'), prof = room.makeAction('prof');
    pose[1](onPose); prof[1](onProf);
    sendPose = pose[0]; sendProf = prof[0];
    room.onPeerJoin(id => {
      try {
        if (stopped) return;
        joined.add(id);
        entry(id).heard = now();
        safe(sendProf, profile(false), id);
        const me = readLocal();
        if (me) safe(sendPose, packPose(me), id);
      } catch { /* ignore */ }
    });
    room.onPeerLeave(id => { try { joined.delete(id); drop(id); } catch { /* ignore */ } });
  } catch {
    room = null; sendPose = sendProf = null;
  }
  return api;
}
