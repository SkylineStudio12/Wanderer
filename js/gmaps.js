// Google Maps saved lists exported with Google Takeout ("Saved" → one CSV per list:
// Title, Note, URL, Tags, Comment). The CSV has no coordinates: they are found by name later.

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
