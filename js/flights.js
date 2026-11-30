// Flight helpers: airport lookup, airline logos and aircraft illustrations
// (both taken from the Airlog flight log), and the flight card in "Bookings".
import { h } from './utils.js';

// ---------- Airports (data/airports.json, loaded once on demand) ----------
let airports = null;
let loading = null;
const CITY_FIX = { OTP: 'Bucharest', BBU: 'Bucharest', IST: 'Istanbul', SAW: 'Istanbul' };

export function loadAirports() {
  if (airports) return Promise.resolve(airports);
  loading ||= fetch('data/airports.json').then((r) => r.json()).then((j) => {
    airports = new Map(j.airports.map(([iata, city, name, country, lat, lng]) => [iata, { iata, city: CITY_FIX[iata] || city, name, country, lat, lng }]));
    return airports;
  }).catch(() => { airports = new Map(); return airports; });
  return loading;
}
export const airport = (code) => (airports && code ? airports.get(String(code).toUpperCase()) : null);
export const airportsReady = () => !!airports;
export const airportsList = () => (airports ? [...airports.values()] : []);

// ---------- Airlines and aircraft ----------
const LOGOS = {
  TK: 'tk.png', SL: 'sl.png', FR: 'fr.png', W4: 'w4.png', W6: 'w4.png', LX: 'lx.png', QZ: 'qz.svg', OS: 'os.svg',
  '0B': '0b.svg', V7: 'v7.svg', JU: 'ju.svg', TF: 'tf.svg', BT: 'bt.png', DN: 'dn.png', A2: 'a2.png', O8: 'marathon.svg',
};
const AIRCRAFT = {
  'TK:A333': 'tk-a333', 'TK:A332': 'tk-a333', 'TK:A330': 'tk-a333', 'TK:B77W': 'tk-b77w',
  'TK:B789': 'tk-b789', 'SL:B739': 'sl-b739', 'SL:B73J': 'sl-b739',
  'FR:B738': 'fr-b738', 'FR:B38M': 'fr-b38m', '0B:B733': '0b-b733', 'A2:A320': 'a2-a320',
  'JU:A319': 'ju-a319', 'JU:E190': 'ju-e190', 'JU:E195': 'ju-e195', 'LX:BCS1': 'lx-a221', 'LX:BCS3': 'lx-a223',
  'OS:A320': 'os-a320', 'QZ:A320': 'qz-a320', 'TF:AT76': 'bra-at76', 'W4:A21N': 'wizz-a21n', 'W6:A21N': 'wizz-a21n',
};

export const airlineCode = (r) => (r.airlineCode || (r.flightNumber || r.title || '').trim().match(/^([A-Z0-9]{2})\s?\d/)?.[1] || '').toUpperCase();
export const logoUrl = (code) => (LOGOS[code] ? `assets/logos/${LOGOS[code]}` : null);
export const aircraftUrl = (r) => {
  const key = `${airlineCode(r)}:${(r.aircraftCode || '').toUpperCase()}`;
  return AIRCRAFT[key] ? `assets/aircraft/${AIRCRAFT[key]}.webp` : null;
};

// From/to airports: explicit fields, or "(OTP) → … (IST)" in the title.
export function route(r) {
  let from = r.from, to = r.to;
  if (!from || !to) {
    const codes = [...(r.title || '').matchAll(/\(([A-Z]{3})\)/g)].map((m) => m[1]);
    from ||= codes[0]; to ||= codes[1];
  }
  return { from: from?.toUpperCase(), to: to?.toUpperCase() };
}

// Duration: stored minutes (the times are local, in different time zones), else the naive difference.
export function durationMin(r) {
  if (r.durationMin) return r.durationMin;
  if (!r.start || !r.end || r.start.length < 16 || r.end.length < 16) return null;
  const d = (Date.parse(`${r.end}:00Z`) - Date.parse(`${r.start}:00Z`)) / 60000;
  return d > 0 ? d : null;
}

export const PLANE_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" transform="rotate(90 12 12)"/></svg>';

// Points of a gentle arc between two airports (quadratic curve, bent to the left of the route).
export function arcPoints(a, b, n = 48) {
  const dx = b.lng - a.lng, dy = b.lat - a.lat;
  const len = Math.hypot(dx, dy) || 1;
  const k = Math.min(0.22, 6 / len + 0.12);
  const cx = (a.lng + b.lng) / 2 - dy * k, cy = (a.lat + b.lat) / 2 + dx * k;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push([u * u * a.lat + 2 * u * t * cy + t * t * b.lat, u * u * a.lng + 2 * u * t * cx + t * t * b.lng]);
  }
  return pts;
}

