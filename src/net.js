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
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff<>&"'`\\]/g, '')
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

// --- Signalling -------------------------------------------------------------------------
// Trystero's stock Nostr joinRoom hard-codes a 5.33 s announce interval, and a pending WebRTC
// offer is destroyed 0.9 x that interval (4.8 s) after it is sent. The handshake needs ~15
// main-thread turns per side (SHA/AES/Schnorr via crypto.subtle, set{Local,Remote}Description,
// relay I/O, Trystero's 5 s ICE-gathering timer). When frames take seconds (software GL, weak
// laptop, both peers busy) it cannot finish inside 4.8 s, so every offer is pruned and the pair
// never connects. So we build the same Nostr strategy from Trystero's parts, but:
//  - announce() returns a long interval (>= 45 s, more if the page is stalling), which Trystero
//    uses as the pending-offer lifetime, so a slow handshake is allowed to finish;
//  - we re-announce ourselves every 5.33 s so discovery stays as fast as stock Trystero
//    (peers ignore announces from someone they already have a pending offer for).
// The only cost: a handshake that genuinely fails is retried after ~45 s instead of ~5 s.
const ANNOUNCE_EVERY_MS = 5333, OFFER_LIFE_MIN_MS = 45000, OFFER_LIFE_MAX_MS = 90000, STALL_FACTOR = 25;
let stallMs = 0, stallAt = 0;
function noteStall(ms) { // decaying peak of observed main-thread stalls (half-life 30 s)
  const t = performance.now();
  stallMs *= Math.pow(0.5, Math.max(0, t - stallAt) / 30000);
  stallAt = t;
  if (fin(ms) && ms > stallMs && ms < 8000) stallMs = ms; // > 8 s gaps are hidden tabs / sleep
}
const offerLifeMs = () => { noteStall(0); return clamp(Math.round(stallMs * STALL_FACTOR), OFFER_LIFE_MIN_MS, OFFER_LIFE_MAX_MS); };

// Trystero 0.22 does non-trickle ICE: it sends pc.localDescription once gathering is 'complete'
// or after a fixed 5 s timer. On a busy page the timer wins before a single candidate has been
// delivered to the main thread, so offers/answers go out with zero candidates and ICE never
// even starts (observed: "cands=0" on both sides). This subclass (passed as Trystero's
// rtcPolyfill) makes setLocalDescription() resolve only once the description is worth sending:
// gathering complete, or a server-reflexive/relay candidate + a short grace, or any candidate
// after 2.5 s, capped at 40 s (we saw 25 s for the first host
// candidate on a crawling page); it then reports gathering 'complete' so Trystero sends at once.
// On a healthy page this is also faster than waiting for every STUN server to answer.
function makeRTC(Base) {
  return class extends Base {
    constructor(cfg) {
      super(cfg);
      this.hsCands = 0; this.hsFarAt = 0; this.hsReady = false; this.hsWait = [];
      const wake = () => this.hsCheck();
      this.addEventListener('icecandidate', e => {
        const c = e.candidate && e.candidate.candidate;
        if (c) { this.hsCands++; if (!this.hsFarAt && !/ typ host/.test(c)) this.hsFarAt = performance.now(); }
        wake();
      });
      this.addEventListener('icegatheringstatechange', wake);
    }
    get iceGatheringState() { return this.hsReady ? 'complete' : super.iceGatheringState; }
    hsCheck() {
      const t = performance.now(), base = super.iceGatheringState === 'complete' || this.signalingState === 'closed' ||
        (this.hsFarAt && t - this.hsFarAt >= 250);
      this.hsWait = this.hsWait.filter(w => {
        const el = t - w.t0;
        if (!(base || (this.hsCands && el >= 2500) || el >= 40000)) return true;
        clearInterval(w.iv); w.done();
        return false;
      });
    }
    async setLocalDescription(d) {
      if (d && d.type === 'rollback') return super.setLocalDescription(d);
      this.hsReady = false;
      await (d ? super.setLocalDescription(d) : super.setLocalDescription());
      await new Promise(done => {
        this.hsWait.push({ t0: performance.now(), done, iv: setInterval(() => this.hsCheck(), 250) });
        this.hsCheck();
      });
      this.hsReady = true;
    }
  };
}

function nostrJoin(nostr, strategy, utils) {
  const clients = {}, handlers = {}, topics = {};
  const beats = new Map(); // relay client -> our own fast re-announce timer
  const join = strategy({
    init: config => config.relayUrls.map(url => {
      const client = utils.makeSocket(url, data => {
        try {
          const [type, subId, ev] = JSON.parse(data);
          if (type === 'EVENT' && ev && typeof ev.content === 'string' && handlers[subId]) handlers[subId](topics[subId], ev.content);
        } catch { /* malformed relay frame */ }
      });
      clients[url] = client;
      return client.ready;
    }),
    subscribe: (client, rootTopic, selfTopic, onMessage) => {
      const ids = [utils.genId(64), utils.genId(64)];
      const signal = async (peerTopic, sig) => client.send(await nostr.createEvent(peerTopic, sig));
      ids.forEach((id, i) => {
        handlers[id] = (topic, data) => { try { Promise.resolve(onMessage(topic, data, signal)).catch(noop); } catch { /* bad payload */ } };
        client.send(nostr.subscribe(id, i ? selfTopic : rootTopic));
        topics[id] = i ? selfTopic : rootTopic;
      });
      return () => ids.forEach(id => { client.send(JSON.stringify(['CLOSE', id])); delete handlers[id]; delete topics[id]; });
    },
    announce: async (client, rootTopic) => {
      const send = async () => {
        try { client.send(await nostr.createEvent(rootTopic, JSON.stringify({ peerId: utils.selfId }))); } catch { /* relay hiccup */ }
      };
      if (!beats.has(client)) beats.set(client, setInterval(send, ANNOUNCE_EVERY_MS));
      await send();
      return offerLifeMs();
    },
  });
  return { join, clients, stop: () => { beats.forEach(clearInterval); beats.clear(); } };
}

export async function startNet(opts = {}) {
  const getLocal = typeof opts.getLocal === 'function' ? opts.getLocal : () => null;
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : noop;
  let look = cleanLook(opts.look), name = cleanName(opts.name);

  const peers = new Map();   // drawable this frame (<= MAX_DRAWN, closest)
  const state = new Map();   // id -> { snaps, name, look, heard, view } for peers heard from recently
  const joined = new Set();  // ids with an open data channel (Trystero onPeerJoin/onPeerLeave)
  let room = null, mod = null, stopped = false, sendPose = null, sendProf = null;
  let lastTry = 0, lastSent = 0, lastCount = 0, last = null, lastFrame = 0, sig = null;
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
      if (lastFrame) noteStall(t - lastFrame);
      lastFrame = t;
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
      if (mod && sig) safe(() => {
        sig.stop();
        mod.pauseRelayReconnection();
        Object.values(sig.clients).forEach(c => { try { c.socket.close(); } catch {} });
      });
    },
  };

  api.debug = () => ({ room: !!room, joined: joined.size, rtc: room ? Object.keys(room.getPeers()).length : 0, heard: api.count(), offerLifeMs: offerLifeMs(), relays: sig ? Object.entries(sig.clients).map(([u, c]) => u.replace('wss://', '') + ':' + c.socket.readyState).join(' ') : '' });

  const connect = async () => {
    if (typeof RTCPeerConnection === 'undefined' || typeof WebSocket === 'undefined' || !globalThis.crypto || !crypto.subtle) return;
    // strategy.js/utils.js are not in Trystero's package "exports"; import them by path (pinned 0.22.x).
    const [nostr, strategy, utils] = await Promise.all([
      import('trystero/nostr'),
      import('../node_modules/trystero/src/strategy.js'),
      import('../node_modules/trystero/src/utils.js'),
    ]);
    if (stopped) return;
    mod = utils;
    sig = nostrJoin(nostr, strategy.default, utils);
    room = sig.join({ appId: APP_ID, relayUrls: RELAYS, rtcPolyfill: makeRTC(RTCPeerConnection) }, ROOM_ID, noop);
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
  };
  // Resolve once joined, or after IMPORT_TIMEOUT_MS with an (empty) working object; a slow chunk
  // load (busy page, bad network) still joins in the background when it lands, unless stop()ped.
  const ready = connect().catch(() => { room = null; sendPose = sendProf = null; });
  let timer;
  await Promise.race([ready, new Promise(res => { timer = setTimeout(res, IMPORT_TIMEOUT_MS); })]);
  clearTimeout(timer);
  return api;
}
