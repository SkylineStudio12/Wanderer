// Travel time/distance between two places. Uses the free FOSSGIS OSRM servers
// (OpenStreetMap data), caches results, and falls back to estimates.
import { haversine } from './utils.js';

// How you get from one stop to the next. Keys are stored in items' travelMode, so never rename
// one ("transit" is the bus, kept for older trips). Order = order of the picker.
export const MODES = {
  walk: { label: 'Walk', icon: 'walk', profile: 'routed-foot', gmaps: 'walking', kmh: 4.5, detour: 1.3 },
  bike: { label: 'Bicycle', icon: 'bike', profile: 'routed-bike', gmaps: 'bicycling', kmh: 15, detour: 1.3 },
  scooter: { label: 'Scooter', icon: 'scooter', profile: 'routed-car', factor: 1.15, gmaps: 'driving', kmh: 35, detour: 1.35 },
  motorbike: { label: 'Motorbike', icon: 'motorbike', profile: 'routed-car', gmaps: 'driving', kmh: 45, detour: 1.35 },
  drive: { label: 'Car', icon: 'car', profile: 'routed-car', gmaps: 'driving', kmh: 45, detour: 1.35 },
  taxi: { label: 'Taxi / Grab', icon: 'taxi', profile: 'routed-car', gmaps: 'driving', kmh: 40, detour: 1.35 },
  tuktuk: { label: 'Tuk-tuk / songthaew', icon: 'tuktuk', profile: 'routed-car', factor: 1.3, gmaps: 'driving', kmh: 30, detour: 1.35 },
  transit: { label: 'Bus', icon: 'bus', profile: 'routed-car', factor: 1.5, gmaps: 'transit', kmh: 25, detour: 1.4 },
  train: { label: 'Train', icon: 'train2', gmaps: 'transit', kmh: 55, detour: 1.2, extraMin: 15 },
  flight: { label: 'Plane', icon: 'plane', kmh: 700, detour: 1, extraMin: 30 },
  boat: { label: 'Ferry', icon: 'boat', kmh: 30, detour: 1.15, extraMin: 15 },
  longtail: { label: 'Longtail boat', icon: 'sailboat', kmh: 25, detour: 1.15 },
  kayak: { label: 'Kayak', icon: 'kayak', kmh: 5, detour: 1.1 },
};

export function defaultMode(a, b) {
  const d = haversine(a, b);
  if (d < 1800) return 'walk';
  if (d > 700000) return 'flight';
  return 'drive';
}

const CKEY = 'hoinar:routes';
let cache = {};
try { cache = JSON.parse(localStorage.getItem(CKEY)) || {}; } catch { cache = {}; }
const saveCache = (() => {
  let t;
  return () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const keys = Object.keys(cache);
      if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete cache[k];
      try { localStorage.setItem(CKEY, JSON.stringify(cache)); } catch { /* full */ }
    }, 500);
  };
})();

const r5 = (n) => n.toFixed(5);
const keyOf = (a, b, mode) => `${mode}|${r5(a.lat)},${r5(a.lng)}|${r5(b.lat)},${r5(b.lng)}`;

function estimate(a, b, mode) {
  const m = MODES[mode] || MODES.drive;
  const distance = haversine(a, b) * m.detour;
  return { distance, duration: (distance / 1000 / m.kmh) * 3600 + (m.extraMin || 0) * 60, estimated: true };
}

// Tiny queue so we never hammer the public routing server.
const queue = [];
let active = 0;
function enqueue(job) {
  return new Promise((res) => { queue.push({ job, res }); pump(); });
}
function pump() {
  while (active < 2 && queue.length) {
    const { job, res } = queue.shift();
    active++;
    job().then(res, () => res(null)).finally(() => { active--; pump(); });
  }
}

const inflight = new Map();

export function cachedTravel(a, b, mode) { return cache[keyOf(a, b, mode)] || null; }

export function travel(a, b, mode) {
  const m = MODES[mode] || MODES.drive;
  const key = keyOf(a, b, mode);
  if (cache[key]) return Promise.resolve(cache[key]);
  if (!m.profile) return Promise.resolve(estimate(a, b, mode));
  if (inflight.has(key)) return inflight.get(key);
  const p = enqueue(async () => {
    const url = `https://routing.openstreetmap.de/${m.profile}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12000);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      const j = await r.json();
      if (j.code !== 'Ok' || !j.routes?.length) return null;
      return { distance: j.routes[0].distance, duration: j.routes[0].duration * (m.factor || 1) };
    } finally { clearTimeout(timer); }
  }).then((res) => {
    inflight.delete(key);
    if (res) { cache[key] = res; saveCache(); return res; }
    return estimate(a, b, mode);
  });
  inflight.set(key, p);
  return p;
}

export function directionsUrl(a, b, mode) {
  const gm = MODES[mode]?.gmaps;
  return `https://www.google.com/maps/dir/?api=1&origin=${a.lat},${a.lng}&destination=${b.lat},${b.lng}${gm ? `&travelmode=${gm}` : ''}`;
}

export function routeUrl(points) {
  return `https://www.google.com/maps/dir/${points.map((p) => `${p.lat},${p.lng}`).join('/')}`;
}

export function placeUrl(p) {
  if (p.gmapsUrl) return p.gmapsUrl;
  const q = encodeURIComponent(p.name ? `${p.name}${p.address ? `, ${p.address}` : ''}` : `${p.lat},${p.lng}`);
  return `https://www.google.com/maps/search/?api=1&query=${q}`;
}

// Reorder places to minimise straight-line travel: nearest neighbour + 2-opt,
// with the first place fixed. Returns the new order of indices.
export function optimizeOrder(points) {
  const n = points.length;
  if (n < 3) return points.map((_, i) => i);
  const d = (i, j) => haversine(points[i], points[j]);
  const order = [0];
  const left = new Set(points.map((_, i) => i).slice(1));
  while (left.size) {
    const last = order[order.length - 1];
    let best = null, bd = Infinity;
    for (const j of left) { const dd = d(last, j); if (dd < bd) { bd = dd; best = j; } }
    order.push(best); left.delete(best);
  }
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 1; i < n - 1; i++) {
      for (let k = i + 1; k < n; k++) {
        const a = order[i - 1], b = order[i], c = order[k], e = order[k + 1];
        const before = d(a, b) + (e != null ? d(c, e) : 0);
        const after = d(a, c) + (e != null ? d(b, e) : 0);
        if (after < before - 1) {
          order.splice(i, k - i + 1, ...order.slice(i, k + 1).reverse());
          improved = true;
        }
      }
    }
  }
  return order;
}
