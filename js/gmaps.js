// Google Maps saved lists exported with Google Takeout ("Saved" → one CSV per list:
// Title, Note, URL, Tags, Comment). The CSV has no coordinates column, but each link carries
// Google's place id, which holds the place's position (see coordsFromPlaceKey).

// RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks.
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

// → [{ name, notes, gmapsUrl, placeKey }]; rows without a title (list-level tags) are skipped.
export function parseGoogleList(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const head = rows[0].map((x) => x.trim().toLowerCase());
  const col = (n) => head.indexOf(n);
  const [ti, ni, ui, ci] = [col('title'), col('note'), col('url'), col('comment')];
  if (ti < 0 || ui < 0) throw new Error('This is not a Google Maps list (the CSV needs “Title” and “URL” columns).');
  return rows.slice(1).map((r) => {
    const name = (r[ti] || '').trim();
    if (!name) return null;
    const url = (r[ui] || '').trim();
    return {
      name,
      notes: [r[ni], ci >= 0 ? r[ci] : ''].map((x) => (x || '').trim()).filter(Boolean).join(' · ') || undefined,
      gmapsUrl: /^https?:\/\//.test(url) ? url : undefined,
      placeKey: placeKey(url),
      ...(coordsFromPlaceKey(placeKey(url)) || {}),
    };
  }).filter(Boolean);
}

// Google's id of a place inside its link ("1s0x30da…:0x128c…"), to spot the same place twice.
export const placeKey = (url) => (String(url || '').match(/1s(0x[0-9a-f]+:0x[0-9a-f]+)/i) || [])[1] || null;

// Does a search result's name match what we searched for? Most words of the name must be in it
// (stops "Wat Pha Lad" from landing on "Wat Pha Luang Ta Bua", 600 km away).
export function sameEnough(query, found) {
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const q = fold(query), f = fold(found);
  if (!/[a-z]/.test(q)) return f.includes(q.trim()); // other scripts: as written
  const words = q.split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !['the', 'and', 'restaurant', 'cafe', 'bar'].includes(w));
  if (!words.length) return f.includes(q.trim());
  const hit = words.filter((w) => f.includes(w)).length;
  return hit / words.length >= 0.75;
}

// ---------- Coordinates from Google's place id ----------
// The first half of a Google Maps feature id ("0x30da3a1a20f4a0eb:0x…" in the list's links) is the
// S2 cell of the place, so its coordinates can be read from the link itself, exactly where Google
// shows the pin. Standard S2 cell → point conversion (quadratic projection).
const LOOKUP_IJ = (() => {
  const table = new Array(1024);
  const POS_TO_IJ = [[0, 1, 3, 2], [0, 2, 3, 1], [3, 2, 0, 1], [3, 1, 0, 2]];
  const POS_TO_OR = [1, 0, 0, 3];
  const rec = (level, i, j, orig, pos, orient) => {
    if (level === 4) { table[(pos << 2) + orig] = (((i << 4) + j) << 2) + orient; return; }
    const r = POS_TO_IJ[orient];
    for (let k = 0; k < 4; k++) rec(level + 1, (i << 1) + (r[k] >> 1), (j << 1) + (r[k] & 1), orig, (pos << 2) + k, orient ^ POS_TO_OR[k]);
  };
  for (let o = 0; o < 4; o++) rec(0, 0, 0, o, 0, o);
  return table;
})();

export function coordsFromPlaceKey(key) {
  const m = String(key || '').match(/^0x([0-9a-f]{1,16}):/i);
  if (!m) return null;
  const id = BigInt(`0x${m[1]}`);
  const face = Number(id >> 61n);
  if (face > 5) return null;
  let bits = face & 1, i = 0, j = 0;
  for (let k = 7; k >= 0; k--) {
    const n = k === 7 ? 2 : 4;
    bits += Number((id >> BigInt(k * 8 + 1)) & BigInt((1 << (2 * n)) - 1)) << 2;
    bits = LOOKUP_IJ[bits];
    i += (bits >> 6) * 2 ** (k * 4);
    j += ((bits >> 2) & 15) * 2 ** (k * 4);
    bits &= 3;
  }
  const st2uv = (s) => (s >= 0.5 ? (4 * s * s - 1) / 3 : (1 - 4 * (1 - s) * (1 - s)) / 3);
  const u = st2uv((i + 0.5) / 2 ** 30), v = st2uv((j + 0.5) / 2 ** 30);
  const [x, y, z] = [[1, u, v], [-u, 1, v], [-u, -v, 1], [-1, -v, -u], [v, -1, -u], [v, u, -1]][face];
  const lat = (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI, lng = (Math.atan2(y, x) * 180) / Math.PI;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat: +lat.toFixed(5), lng: +lng.toFixed(5) } : null;
}
