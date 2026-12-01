// Sky, sun, time of day, season and weather for Cambridge, MA.
const LAT = 42.3744, LON = -71.1169, TZ = 'America/New_York';
const D2R = Math.PI / 180;

// solar position (NOAA low-precision): returns elevation & azimuth (radians, azimuth clockwise from north)
export function sunPos(date) {
  const d = date.getTime() / 86400000 - 10957.5;            // days since J2000
  const g = (357.529 + 0.98560028 * d) * D2R;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * D2R;
  const e = (23.439 - 0.00000036 * d) * D2R;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const ha = (gmst * 15 + LON) * D2R - ra;
  const lat = LAT * D2R;
  const el = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(lat) - Math.sin(lat) * Math.cos(ha));
  return { el, az: (az + 2 * Math.PI) % (2 * Math.PI) };
}

export function bostonParts(date = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour12: false, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const p = Object.fromEntries(f.formatToParts(date).map(x => [x.type, x.value]));
  return { y: +p.year, mo: +p.month - 1, d: +p.day, h: (+p.hour % 24) + (+p.minute) / 60 };
}

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const sm = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

export function createEnv() {
  const env = {
    mode: 'live',          // 'live' or an hour of day (Boston time)
    weatherMode: 'live',   // 'live' | 'clear' | 'cloudy' | 'rain' | 'snow'
    live: null,            // last Open-Meteo reading
    time: 0, snow: 0, wet: 0, cloud: 0.2, precip: null, intensity: 0,
    sun: [0, 1, 0], sunCol: [1, 1, 1], sunLight: [1, 1, 1], skyAmb: [0.5, 0.55, 0.65], groundAmb: [0.3, 0.28, 0.25],
    zenith: [0.2, 0.4, 0.8], horizon: [0.7, 0.8, 0.9], fog: [0.7, 0.8, 0.9], fogD: 0.0012, night: 0,
  };

  env.date = () => {
    const now = new Date();
    if (env.mode === 'live') return now;
    const p = bostonParts(now);
    return new Date(now.getTime() + (env.mode - p.h) * 3600e3);
  };

  env.fetchWeather = async () => {
    try {
      const u = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&current=weather_code,cloud_cover,temperature_2m,precipitation,snowfall&hourly=snow_depth&forecast_days=1&temperature_unit=fahrenheit&timezone=${encodeURIComponent(TZ)}`;
      const r = await fetch(u);
      if (!r.ok) return;
      const j = await r.json();
      const hour = bostonParts().h | 0;
      env.live = { code: j.current.weather_code, cloud: j.current.cloud_cover / 100, temp: j.current.temperature_2m,
        precip: j.current.precipitation, snowfall: j.current.snowfall, depth: j.hourly?.snow_depth?.[hour] ?? 0 };
    } catch { /* offline or blocked: stay with fair weather */ }
  };

  env.describe = () => {
    const w = env.weather();
    const t = env.live ? `${Math.round(env.live.temp)}°F` : '';
    return { kind: w.kind, temp: t };
  };

  env.weather = () => {
    const m = env.weatherMode;
    if (m === 'clear') return { kind: 'clear', cloud: 0.05, precip: null, i: 0, snowDepth: 0 };
    if (m === 'cloudy') return { kind: 'cloudy', cloud: 0.85, precip: null, i: 0, snowDepth: 0 };
    if (m === 'rain') return { kind: 'rain', cloud: 0.95, precip: 'rain', i: 0.7, snowDepth: 0 };
    if (m === 'snow') return { kind: 'snow', cloud: 0.9, precip: 'snow', i: 0.6, snowDepth: 0.1 };
    const L = env.live;
    if (!L) return { kind: 'clear', cloud: 0.25, precip: null, i: 0, snowDepth: 0 };
    const c = L.code;
    const snow = (c >= 71 && c <= 77) || c === 85 || c === 86;
    const rain = (c >= 51 && c <= 67) || (c >= 80 && c <= 82) || c >= 95;
    const fog = c === 45 || c === 48;
    // live weather but a leafy season picked in Settings: real snow would clash with summer trees, so it falls as rain
    if (env.leafy && snow) return { kind: 'rain', cloud: L.cloud, precip: 'rain', i: Math.min(1, 0.35 + L.precip * 0.4), snowDepth: 0, fog };
    return { kind: snow ? 'snow' : rain ? 'rain' : fog ? 'fog' : L.cloud > 0.6 ? 'cloudy' : 'clear', cloud: L.cloud,
      precip: snow ? 'snow' : rain ? 'rain' : null, i: snow || rain ? Math.min(1, 0.35 + L.precip * 0.4) : 0, snowDepth: env.leafy ? 0 : L.depth || 0, fog };
  };

  env.update = (t) => {
    env.time = t;
    const date = env.date();
    const { el, az } = sunPos(date);
    const w = env.weather();
    env.cloud = w.cloud; env.precip = w.precip; env.intensity = w.i;
    env.snow = Math.min(1, (w.snowDepth > 0.01 ? 0.75 : 0) + (w.precip === 'snow' ? 0.35 : 0));
    env.wet = w.precip === 'rain' ? 1 : 0;
    const ce = Math.cos(el);
    // world: x east, z south
    const sx = Math.sin(az) * ce, sy = Math.sin(el), sz = -Math.cos(az) * ce;
    const elD = el / D2R;
    const day = sm(-4, 8, elD), golden = 1 - sm(2, 18, elD), night = 1 - sm(-12, -2, elD);
    env.night = night;
    // when the sun is down, light comes from the moon-ish opposite sky
    env.sun = elD > -2 ? [sx, Math.max(sy, 0.05), sz] : [-sx * 0.6, 0.5, -sz * 0.6];
    const n = Math.hypot(...env.sun); env.sun = env.sun.map(v => v / n);
    const cl = w.cloud, dim = 1 - cl * 0.75;
    let sunL = mix([1.0, 0.95, 0.86], [1.12, 0.74, 0.5], golden * day);
    sunL = mix([0.12, 0.15, 0.24], sunL, day).map(v => v * dim);
    env.sunLight = sunL;
    env.sunCol = mix([1, 0.95, 0.85], [1, 0.6, 0.35], golden);
    let zen = mix([0.16, 0.36, 0.72], [0.28, 0.33, 0.55], golden * day);
    let hor = mix([0.66, 0.78, 0.9], [0.95, 0.68, 0.48], golden * day);
    zen = mix([0.02, 0.03, 0.08], zen, day); hor = mix([0.07, 0.09, 0.16], hor, day);
    const grey = (c, k) => mix(c, [0.55, 0.57, 0.6].map(v => v * (0.25 + 0.75 * day)), k);
    zen = grey(zen, cl * 0.8); hor = grey(hor, cl * 0.7);
    env.zenith = zen; env.horizon = hor;
    env.skyAmb = mix([0.1, 0.11, 0.17], mix([0.36, 0.41, 0.5], [0.5, 0.51, 0.55], cl), day);
    env.groundAmb = mix([0.05, 0.05, 0.06], [0.25, 0.23, 0.2], day);
    if (env.snow > 0) env.groundAmb = mix(env.groundAmb, [0.5, 0.52, 0.56].map(v => v * (0.2 + 0.8 * day)), env.snow * 0.6);
    env.fog = hor;
    env.fogD = 1 / (w.fog ? 260 : w.precip === 'snow' ? 420 : w.precip === 'rain' ? 650 : 1500 - cl * 300);
    env.local = bostonParts(date);
  };
  return env;
}

// screen-space rain / snow on a 2D canvas over the game
export function createPrecip(canvas) {
  const ctx = canvas.getContext('2d');
  let parts = [], kind = null;
  return {
    draw(env, dt, camMove) {
      const w = canvas.width = canvas.clientWidth * Math.min(devicePixelRatio, 1.5), h = canvas.height = canvas.clientHeight * Math.min(devicePixelRatio, 1.5);
      if (!env.precip) { if (parts.length) parts = []; ctx.clearRect(0, 0, w, h); kind = null; return; }
      const want = Math.floor((env.precip === 'snow' ? 500 : 650) * env.intensity * (w * h) / (1600 * 900) + 60);
      if (kind !== env.precip) { parts = []; kind = env.precip; }
      while (parts.length < want) parts.push({ x: Math.random() * w, y: Math.random() * h, z: 0.3 + Math.random() * 0.7, s: Math.random() });
      parts.length = Math.min(parts.length, want);
      ctx.clearRect(0, 0, w, h);
      const sc = h / 900;
      if (kind === 'rain') {
        ctx.strokeStyle = env.night > 0.5 ? 'rgba(170,180,200,0.35)' : 'rgba(210,220,235,0.45)'; ctx.lineWidth = 1.2 * sc; ctx.beginPath();
        for (const p of parts) {
          p.y += dt * 1500 * p.z * sc; p.x += dt * (-120 - camMove * 60) * p.z * sc;
          if (p.y > h) { p.y = -20; p.x = Math.random() * w * 1.2; }
          if (p.x < 0) p.x += w;
          ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - 4 * p.z * sc, p.y + 22 * p.z * sc);
        }
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        for (const p of parts) {
          p.y += dt * 70 * p.z * sc; p.x += dt * (Math.sin(env.time * 0.8 + p.s * 9) * 25 - camMove * 40) * p.z * sc;
          if (p.y > h) { p.y = -5; p.x = Math.random() * w; }
          if (p.x < 0) p.x += w; if (p.x > w) p.x -= w;
          ctx.beginPath(); ctx.arc(p.x, p.y, (1 + p.z * 2.2) * sc, 0, 6.283); ctx.fill();
        }
      }
    },
  };
}
