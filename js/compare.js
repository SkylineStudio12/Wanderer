// Accommodation comparison: data model, import from another Claude, and the
// side-by-side table shown in the trip view.
import { h, icon, uid, toast, fmtMoney, fmtDayMonthYear, autosize } from './utils.js';
import { openDialog, openMenu, fixedAnchor, modeTabs, parseLocation } from './ui.js';
import { findAreas, nearby, distKm, rangeOf, areaRadius, RANGE_CHOICES, rideTime } from './areas.js';

export const HOTEL_COLOR = '#7b4dff';

const NUM = ['pricePerNight', 'totalPrice', 'rating', 'reviews', 'sizeSqm', 'bedrooms', 'beds', 'bathrooms', 'maxGuests', 'lat', 'lng', 'distanceKm'];
const STR = ['name', 'group', 'badge', 'address', 'area', 'currency', 'checkIn', 'checkOut', 'cancellation', 'description', 'notes', 'source', 'bathroomsText', 'bedsText', 'nightlyAt'];
const URLS = ['url', 'image'];
const BOOL = ['breakfast', 'favorite', 'approxLocation'];
const ARR = ['amenities', 'pros', 'cons'];
const ALIASES = {
  title: 'name', hotel: 'name', price: 'pricePerNight', pricePerNightTotal: 'totalPrice', nightlyPrice: 'pricePerNight',
  link: 'url', bookingUrl: 'url', photo: 'image', imageUrl: 'image', guests: 'maxGuests', size: 'sizeSqm', sqm: 'sizeSqm',
  neighbourhood: 'area', neighborhood: 'area', location: 'area', stay: 'group', score: 'rating', checkin: 'checkIn', checkout: 'checkOut',
};

const toNum = (v) => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/\s/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.').replace(/[^\d.-]/g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
};
const safeUrl = (v) => (typeof v === 'string' && /^https?:\/\//i.test(v.trim()) ? v.trim().slice(0, 2000) : null);
const toArr = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\n|;|,(?!\d)/) : [])
  .map((x) => String(x).trim()).filter(Boolean).slice(0, 40).map((x) => x.slice(0, 200));
const toDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

// Returns only the known fields, with types fixed. `partial` keeps undefined
// fields out so an update only touches what was sent; null means "clear".
export function cleanHotel(raw, { partial = false } = {}) {
  const src = {};
  for (const [k, v] of Object.entries(raw || {})) src[ALIASES[k] || k] = v;
  const out = {};
  const put = (k, v) => { if (v !== undefined) out[k] = v; };
  for (const k of NUM) if (k in src) put(k, src[k] === null ? null : toNum(src[k]));
  for (const k of STR) if (k in src) put(k, src[k] === null ? null : String(src[k]).trim().slice(0, k === 'description' || k === 'notes' ? 2000 : 300) || null);
  for (const k of URLS) if (k in src) put(k, src[k] === null ? null : safeUrl(src[k]));
  for (const k of BOOL) if (k in src) put(k, src[k] === null ? null : src[k] === true || /^(true|da|yes|1)$/i.test(String(src[k])));
  for (const k of ARR) if (k in src) put(k, src[k] === null ? null : toArr(src[k]));
  if (out.checkIn !== undefined) out.checkIn = out.checkIn && toDate(out.checkIn);
  if (out.checkOut !== undefined) out.checkOut = out.checkOut && toDate(out.checkOut);
  if (out.currency) out.currency = out.currency.toUpperCase().slice(0, 3);
  if (out.lat != null && Math.abs(out.lat) > 90) out.lat = null;
  if (out.lng != null && Math.abs(out.lng) > 180) out.lng = null;
  if (!partial) for (const k of Object.keys(out)) if (out[k] == null || (Array.isArray(out[k]) && !out[k].length)) delete out[k];
  // Night by night (from the extension): { "2026-12-05": { price, currency, room } | { soldOut: true } | { unknown: true } }.
  if (src.nightly && typeof src.nightly === 'object' && !Array.isArray(src.nightly)) {
    const n = {};
    for (const [d, v] of Object.entries(src.nightly)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !v || typeof v !== 'object') continue;
      const price = toNum(v.price);
      if (price != null && price > 0) n[d] = { price, ...(v.currency ? { currency: String(v.currency).toUpperCase().slice(0, 3) } : {}), ...(v.room ? { room: String(v.room).slice(0, 80) } : {}) };
      else if (v.soldOut) n[d] = { soldOut: true };
      else n[d] = { unknown: true };
    }
    if (Object.keys(n).length) out.nightly = n;
  }
  if (typeof src.id === 'string' && /^[\w-]{1,40}$/.test(src.id)) out.id = src.id;
  return out;
}

// The cheapest way through the nights, moving between hotels when it pays: each move costs
// `moveCost` (packing, a taxi). Dynamic programming over (night, hotel); a night no hotel has
// free is a gap (you start again after it, no move cost). Prices in one currency only.
// hotels: [{ id, nightly }] · dates: ['2026-12-05', …] → { blocks: [{ hotel, from, nights, cost, rooms, dates }], total, moves, gaps }
export function planNights(hotels, dates, moveCost = 15) {
  const P = (h, d) => h.nightly?.[d]?.price ?? Infinity;
  const blocks = [], gaps = [];
  let total = 0, moves = 0, i = 0;
  while (i < dates.length) {
    // The next run of nights where at least one hotel is free.
    if (!hotels.some((h) => P(h, dates[i]) < Infinity)) { gaps.push(dates[i]); i++; continue; }
    let j = i;
    while (j < dates.length && hotels.some((h) => P(h, dates[j]) < Infinity)) j++;
    const run = dates.slice(i, j);
    const cost = run.map(() => hotels.map(() => Infinity)), from = run.map(() => hotels.map(() => -1));
    hotels.forEach((h, k) => { cost[0][k] = P(h, run[0]); });
    for (let d = 1; d < run.length; d++) {
      hotels.forEach((h, k) => {
        const p = P(h, run[d]);
        if (p === Infinity) return;
        let best = cost[d - 1][k], arg = k;
        hotels.forEach((_, m) => { if (m !== k && cost[d - 1][m] + moveCost < best) { best = cost[d - 1][m] + moveCost; arg = m; } });
        cost[d][k] = best + p; from[d][k] = arg;
      });
    }
    let k = cost[run.length - 1].indexOf(Math.min(...cost[run.length - 1]));
    total += cost[run.length - 1][k];
    const path = [];
    for (let d = run.length - 1; d >= 0; d--) { path.unshift(k); k = from[d][k]; }
    path.forEach((hk, d) => {
      const last = blocks[blocks.length - 1];
      const n = hotels[hk].nightly[run[d]];
      if (d > 0 && last && last.hotel === hotels[hk]) { last.nights++; last.cost += n.price; last.dates.push(run[d]); if (n.room && !last.rooms.includes(n.room)) last.rooms.push(n.room); }
      else { if (d > 0) moves++; blocks.push({ hotel: hotels[hk], from: run[d], nights: 1, cost: n.price, rooms: n.room ? [n.room] : [], dates: [run[d]] }); }
    });
    i = j;
  }
  return { blocks, total, moves, gaps };
}

// A hotel's link with other dates (Agoda: checkIn + los; Booking.com: checkin + checkout).
export function linkWithDates(url, checkIn, nights) {
  try {
    const u = new URL(url);
    const out = new Date(`${checkIn}T00:00:00Z`); out.setUTCDate(out.getUTCDate() + nights);
    if (/agoda\./.test(u.hostname)) { u.searchParams.set('checkIn', checkIn); u.searchParams.set('los', String(nights)); u.searchParams.delete('checkOut'); }
    else { u.searchParams.set('checkin', checkIn); u.searchParams.set('checkout', out.toISOString().slice(0, 10)); }
    return u.toString();
  } catch { return url; }
}

const norm = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Names compared without spaces, accents and case; one may be the other plus a place name
// at the end ("Forum House Hotel Krabi"). Names in other scripts (Thai) are compared as written.
const nameKey = (s) => norm(s).replace(/\s+/g, '') || String(s || '').trim().toLowerCase();
const sameName = (a, b) => {
  const x = nameKey(a), y = nameKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return short.length >= 10 && long.startsWith(short);
};
// A booking link without its parameters and language ("hotel/th/farm-bungalow.en-gb.html").
const linkKey = (u) => { try { const x = new URL(u); return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\.[a-z]{2}(-[a-z]{2})?\.html$/i, '.html')}`; } catch { return u; } };

// Accepts: a JSON object/array, JSON inside a ```json fence or surrounded by
// text, URI-encoded JSON, or base64/base64url JSON (from an import link).
// Every JSON value found in pasted text or an import link: raw, URL-encoded or
// base64url, with or without a ```json fence.
function* jsonCandidates(text) {
  const s = String(text || '').trim();
  const tries = [s];
  try { tries.push(decodeURIComponent(s.replace(/\+/g, ' '))); } catch { /* not encoded */ }
  try {
    const b = s.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
    tries.push(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch { /* not base64 */ }
  for (let t of tries) {
    const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) t = fence[1];
    const a = t.indexOf('{'), b = t.indexOf('[');
    const start = a < 0 ? b : b < 0 ? a : Math.min(a, b);
    if (start < 0) continue;
    const end = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
    try { yield JSON.parse(t.slice(start, end + 1)); } catch { /* try next form */ }
  }
}

export function parsePayload(text) {
  for (const data of jsonCandidates(text)) {
    const p = Array.isArray(data) ? { hotels: data } : data;
    if (!p || (!Array.isArray(p.hotels) && !Array.isArray(p.remove))) continue;
    return {
      trip: typeof p.trip === 'string' ? p.trip : null,
      group: typeof p.group === 'string' ? p.group : null,
      replaceGroup: p.replaceGroup === true,
      hotels: (p.hotels || []).filter((x) => x && typeof x === 'object'),
      remove: (p.remove || []).map(String),
    };
  }
  throw new Error('No accommodation data found in the pasted text. Make sure it is the JSON you got from Claude.');
}

// Bookings sent through an import link: a list of objects that carry a booking
// `type`, or { "trip", "reservations": [...] }. Returns null for anything else
// (compare-stay payloads, for example).
// Places for "Visited" or "To visit": { "trip", "visited": [...] } or { "trip", "places": [...] }.
export function parsePlacesPayload(text) {
  for (const data of jsonCandidates(text)) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    const to = Array.isArray(data.visited) ? 'visited' : Array.isArray(data.places) ? 'places' : null;
    if (!to || Array.isArray(data.hotels) || Array.isArray(data.reservations)) continue;
    return { trip: typeof data.trip === 'string' ? data.trip : null, to, items: data[to].filter((x) => x && typeof x === 'object') };
  }
  return null;
}

export function parseBookingsPayload(text, isBookingType) {
  for (const data of jsonCandidates(text)) {
    let list = null, trip = null;
    if (Array.isArray(data)) list = data;
    else if (data && Array.isArray(data.reservations)) { list = data.reservations; trip = typeof data.trip === 'string' ? data.trip : null; }
    else if (data && typeof data === 'object' && !Array.isArray(data.hotels) && isBookingType(data.type)) list = [data];
    if (!list) continue;
    list = list.filter((x) => x && typeof x === 'object');
    if (list.length && list.every((x) => isBookingType(x.type))) return { trip, reservations: list };
  }
  return null;
}

export function planImport(trip, payload) {
  const list = trip.compare || [];
  const byName = (name) => list.find((x) => nameKey(x.name) === nameKey(name)) || list.find((x) => sameName(x.name, name));
  const find = (key) => list.find((x) => x.id === key) || byName(key);
  // The same hotel can come with a slightly different name ("Jingjit Hotel" / "Jing Jit Hotel",
  // "Forumhouse Hotel" / "Forum House Hotel Krabi") or only the same booking link.
  const findHotel = (h) => (h.id && list.find((x) => x.id === h.id))
    || (h.url && list.find((x) => x.url && linkKey(x.url) === linkKey(h.url)))
    || (h.name && byName(h.name));
  const seen = [];
  const adds = [], updates = [], removes = [];
  const touched = new Set();
  for (const raw of payload.hotels) {
    const patch = cleanHotel({ ...(payload.group && !raw.group && !raw.stay ? { group: payload.group } : {}), ...raw }, { partial: true });
    // The same hotel twice in one import (listed twice on the page): keep the first.
    if (seen.some((y) => (y.url && patch.url && linkKey(y.url) === linkKey(patch.url)) || sameName(y.name, patch.name))) continue;
    seen.push(patch);
    const existing = findHotel(patch);
    if (existing) { updates.push({ existing, patch }); touched.add(existing.id); }
    else if (patch.name) adds.push(cleanHotel({ ...patch, id: patch.id || uid('h') }));
  }
  for (const key of payload.remove) { const x = find(key); if (x && !touched.has(x.id)) removes.push(x); }
  if (payload.replaceGroup && payload.group) {
    for (const x of list) if (x.group === payload.group && !touched.has(x.id) && !removes.includes(x)) removes.push(x);
  }
  return { adds, updates, removes, otherTrip: payload.trip && payload.trip !== trip.id ? payload.trip : null };
}

export function applyImport(trip, plan) {
  trip.compare ||= [];
  for (const { existing, patch } of plan.updates) {
    const x = trip.compare.find((y) => y.id === existing.id);
    if (!x) continue;
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'id' || (k === 'name' && norm(v) === norm(x.name))) continue;
      if (k === 'nightly' && v) { x.nightly = { ...(x.nightly || {}), ...v }; continue; } // a new check adds to the nights already known
      if (v == null || (Array.isArray(v) && !v.length)) delete x[k]; else x[k] = v;
    }
    // New coordinates without the "approximate" flag: the position is exact now.
    if ('lat' in patch && 'lng' in patch && !('approxLocation' in patch)) delete x.approxLocation;
  }
  const gone = new Set(plan.removes.map((x) => x.id));
  trip.compare = trip.compare.filter((x) => !gone.has(x.id));
  trip.compare.push(...plan.adds);
}

const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const nights = (x) => (x.checkIn && x.checkOut ? Math.round((Date.parse(x.checkOut) - Date.parse(x.checkIn)) / 864e5) : null);
export const totalOf = (x) => x.totalPrice ?? (x.pricePerNight != null && nights(x) > 0 ? x.pricePerNight * nights(x) : null);

export function appBaseUrl() { return `${location.origin}${location.pathname}`; }

export function claudePrompt(trip, group) {
  const existing = (trip.compare || []).filter((x) => !group || x.group === group)
    .map(({ id, name, group: g, pricePerNight, currency, url }) => ({ id, name, group: g, pricePerNight, currency, url }));
  return `Compare the places to stay from what we discussed above or in this project, in any other chat.
${group ? `Group to compare: "${group}".\n` : ''}
Research and analyse the options, then reply with ONE \`\`\`json code block in exactly this format (leave out fields you don't know, never invent values):

{
  "trip": "${trip.id}",
  "group": "${group || 'e.g. Chiang Mai 5-12 Dec'}",
  "hotels": [
    {
      "name": "Exact name of the property",
      "badge": "a short label, optional (e.g. Recommended)",
      "url": "https://booking link or official page",
      "image": "https://direct URL of a photo (.jpg/.webp), optional",
      "address": "address", "area": "neighbourhood / area",
      "lat": 18.79, "lng": 98.98,
      "pricePerNight": 1200, "currency": "${trip.currency}", "totalPrice": 8400,
      "checkIn": "YYYY-MM-DD", "checkOut": "YYYY-MM-DD",
      "rating": 9.1, "reviews": 850,
      "sizeSqm": 35, "bedrooms": 1, "beds": 1, "bathrooms": 1, "maxGuests": 2,
      "breakfast": true, "cancellation": "Free cancellation until ...",
      "amenities": ["pool", "wifi", "parking"],
      "pros": ["..."], "cons": ["..."],
      "description": "2-3 sentences in English",
      "source": "where the data comes from (e.g. Booking.com, 30 Nov 2026)"
    }
  ],
  "remove": []
}

"lat" / "lng" are REQUIRED for every property: the property's own coordinates in decimal degrees with 4–5 decimals, looked up (web search, Google Maps, the booking page's map) rather than guessed; if you can't find the exact spot, give your best estimate and add "approxLocation": true. Never leave them out.
Rules: "rating" on a 0-10 scale; prices as plain numbers, no symbols; descriptions, pros and cons in English.
To update a property I already have, send the same "name" (or "id") with only the changed fields. To delete one, put its name in "remove".
${existing.length ? `Properties I already have:\n${JSON.stringify(existing)}\n` : ''}
If you can run code, also add a link under the block: ${appBaseUrl()}#/import/ followed by encodeURIComponent(the JSON above).`;
}

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch {
    const ta = h('textarea', { class: 'import-text', rows: 12, value: text, readonly: true });
    openDialog({ title: 'Copy the text', body: ta, wide: true });
    setTimeout(() => ta.select(), 50);
  }
}

// ---------------- View ----------------
export class CompareView {
  constructor(view) {
    this.v = view;
    this.group = null;
    this.sort = 'manual';
    this.near = null; // { name, lat, lng, radiusKm }: only stays in this area ("Find stays here")
    // "list": compact cards that open a details sheet; "table": the stays side by side.
    try { this.view = localStorage.getItem('wanderer:cmpView') || 'list'; } catch { this.view = 'list'; }
  }

  isNear(x) {
    if (!this.near) return true;
    // Same rule as the "Near you" row: a stay is in the area when one of its places is within NEAR_KM.
    const km = rangeOf(this.trip);
    return Number.isFinite(x.lat) && Number.isFinite(x.lng) && this.near.places.some((p) => distKm(x, p) <= km);
  }

  get trip() { return this.v.trip; }

  mutateHotel(id, fn, soft = false) {
    this.v.store.mutate((t) => { const x = (t.compare || []).find((y) => y.id === id); if (x) fn(x, t); }, { soft });
  }

  render() {
    const all = this.trip.compare || [];
    const groups = [...new Set(all.map((x) => x.group).filter(Boolean))];
    if (this.group && !groups.includes(this.group)) this.group = null;
    // "To visit" places, for the "Near you" row.
    const ideas = (this.trip.places || []).filter((x) => x.type !== 'note' && Number.isFinite(x.lat) && Number.isFinite(x.lng));
    const NEAR_KM = rangeOf(this.trip);
    const ideaAreas = findAreas(ideas, areaRadius(NEAR_KM));
    let list = all.filter((x) => (!this.group || x.group === this.group) && this.isNear(x));
    const cur = this.trip.currency;
    if (this.sort === 'price') list = [...list].sort((a, b) => (a.pricePerNight ?? 1e12) - (b.pricePerNight ?? 1e12));
    if (this.sort === 'rating') list = [...list].sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
    if (this.sort === 'fav') list = [...list].sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0));
    if (this.sort === 'near') {
      // Most of your "To visit" places nearby first (ties: more hours of visits, then cheaper).
      const score = new Map(list.map((x) => [x, Number.isFinite(x.lat) && Number.isFinite(x.lng) ? nearby(x, ideas, ideaAreas, NEAR_KM) : { count: -1, hours: 0 }]));
      list = [...list].sort((a, b) => score.get(b).count - score.get(a).count || score.get(b).hours - score.get(a).hours || (a.pricePerNight ?? 1e12) - (b.pricePerNight ?? 1e12));
    }

    const needFix = this.needsLocation(all.filter((x) => !this.group || x.group === this.group));
    const seg = (k, label) => h('button', { type: 'button', class: `seg-btn${this.view === k ? ' on' : ''}`, 'aria-pressed': String(this.view === k),
      onclick: () => { this.view = k; try { localStorage.setItem('wanderer:cmpView', k); } catch { /* private mode */ } this.v.renderContent(); } }, label);
    const actions = h('div', { class: 'gap' },
      all.length > 0 && h('div', { class: 'seg', role: 'group', 'aria-label': 'View' }, seg('list', 'List'), seg('table', 'Table')),
      h('button', { class: 'btn small primary', onclick: () => this.openImport() }, icon('download', 16), 'Import from Claude'),
      h('button', { class: 'icon-btn', title: 'More', onclick: (e) => openMenu(e.currentTarget, [
        { label: 'Add a place manually', short: 'Add', icon: 'plus', emoji: '✍️', tile: true, onClick: () => this.editDialog(null) },
        { label: 'Copy instructions for Claude', short: 'Prompt', icon: 'copy', emoji: '📋', tile: true, onClick: () => this.copyPrompt() },
        { label: `Copy prompt to fix locations${needFix.length ? ` (${needFix.length})` : ''}`, icon: 'crosshair', disabled: !needFix.length, onClick: () => this.copyFixPrompt(needFix) },
        { label: 'Copy data as JSON', short: 'JSON', icon: 'copy', emoji: '📄', tile: true, disabled: !all.length, onClick: () => copyText(JSON.stringify({ trip: this.trip.id, hotels: list }, null, 2), 'JSON copied.') },
        { label: this.v.layout.classList.contains('no-map') ? 'Show the map' : 'Hide the map (wide table)', short: 'Map', icon: 'expand', emoji: '🗺️', tile: true, onClick: () => this.v.toggleMapPane() },
        null,
        { label: this.group ? `Delete all in “${this.group}”` : 'Delete all places', icon: 'trash', danger: true, disabled: !list.length, onClick: () => this.removeMany(list) },
      ]) }, icon('more')));

    const body = h('div', { class: 'cmp-wrap' });
    if (!all.length) {
      body.append(h('div', { class: 'cmp-empty' },
        h('p', null, 'Compare places to stay side by side: price, rating, size, beds, amenities, pros and cons.'),
        h('ol', { class: 'cmp-steps' },
          h('li', null, h('button', { class: 'link-btn', onclick: () => this.copyPrompt() }, icon('copy', 14), 'Copy the instructions'), ' and paste them into any conversation with Claude, along with what you are looking for (area, budget, dates).'),
          h('li', null, 'Copy Claude’s reply (the JSON block) or open the link it gives you.'),
          h('li', null, h('button', { class: 'link-btn', onclick: () => this.openImport() }, icon('download', 14), 'Import'), ' and confirm. The app saves to GitHub by itself.'))));
      return this.v.section('sec-compare', 'Compare stays', body, { actions });
    }

    if (this.near) {
      body.append(h('div', { class: 'cmp-near' },
        h('button', { class: 'chip on', title: 'Show all stays', onclick: () => { this.near = null; this.v.renderContent(); } }, `📍 Near ${this.near.name}`, icon('x', 14)),
        h('span', { class: 'hint' }, list.length ? `Stays within ${NEAR_KM} km of a place in this area.` : 'No stays in this area yet. Ask Claude for some with “Import from Claude”, or add one.')));
    }
    if (groups.length) {
      body.append(h('div', { class: 'cmp-groups' },
        h('button', { class: `chip${this.group ? '' : ' on'}`, onclick: () => { this.group = null; this.v.renderContent(); } }, `All (${all.length})`),
        groups.map((g) => h('button', { class: `chip${this.group === g ? ' on' : ''}`, onclick: () => { this.group = g; this.v.renderContent(); } }, `${g} (${all.filter((x) => x.group === g).length})`)),
        this.v.rangeControl(),
        h('label', { class: 'cmp-sort' }, 'Sort: ', h('select', { onchange: (e) => { this.sort = e.target.value; this.v.renderContent(); } },
          [['manual', 'my order'], ['near', 'most places nearby'], ['price', 'price'], ['rating', 'rating'], ['fav', 'favourites']].map(([k, l]) => h('option', { value: k, selected: this.sort === k }, l))))));
    }

    const plan = this.nightPlanner(list);
    if (plan) body.append(plan);

    // Best values (only among hotels priced in the most common currency).
    const curCount = {};
    list.forEach((x) => { const c = x.currency || cur; curCount[c] = (curCount[c] || 0) + 1; });
    const mainCur = Object.entries(curCount).sort((a, b) => b[1] - a[1])[0]?.[0] || cur;
    const best = (key, dir, pool = list) => {
      const vals = pool.map((x) => x[key]).filter((v) => v != null);
      if (vals.length < 2) return null;
      const v = dir > 0 ? Math.max(...vals) : Math.min(...vals);
      return vals.filter((x) => x === v).length === vals.length ? null : v;
    };
    const samePool = list.filter((x) => (x.currency || cur) === mainCur);
    const bestPrice = best('pricePerNight', -1, samePool);
    const bestRating = best('rating', 1);
    const bestSize = best('sizeSqm', 1);

    const money = (x, v) => fmtMoney(v, x.currency || cur);
    const listCell = (arr, cls) => (arr?.length ? h('ul', { class: `cmp-list ${cls || ''}` }, arr.map((a) => h('li', null, a))) : null);
    const hrs = (n) => `${Math.round(n * 2) / 2} h`;
    const ROWS = [
      ['Near you', 'route', (x) => {
        if (!Number.isFinite(x.lat) || !Number.isFinite(x.lng) || !ideas.length) return null;
        const n = nearby(x, ideas, ideaAreas, NEAR_KM);
        if (!n.count) return h('span', { class: 'muted small' }, `None of your places within ${NEAR_KM} km`);
        return [h('div', { class: 'near-count' }, `${n.count} of your places within ${NEAR_KM} km`),
          h('div', { class: 'muted small' }, [n.hours > 0 && `⏱ ${hrs(n.hours)} of visits`, n.area && n.area.name].filter(Boolean).join(' · '))];
      }],
      ['Area', 'pin', (x) => [x.area, x.address && x.address !== x.area ? h('div', { class: 'muted small' }, x.address) : null, x.distanceKm != null ? h('div', { class: 'muted small' }, `${x.distanceKm} km from the centre`) : null]],
      ['Total price', 'wallet', (x) => (totalOf(x) != null ? h('strong', null, money(x, totalOf(x))) : null)],
      ['Rating', 'check', (x) => (x.rating != null ? h('span', { class: x.rating === bestRating ? 'best' : '' }, `${x.rating}/10`, x.reviews ? h('span', { class: 'muted' }, ` · ${x.reviews} reviews`) : null) : null)],
      ['Size', 'expand', (x) => (x.sizeSqm != null ? h('span', { class: x.sizeSqm === bestSize ? 'best' : '' }, `${x.sizeSqm} m²`) : null)],
      ['Bedrooms', 'bed', (x) => [x.bedrooms != null ? `${x.bedrooms} ${x.bedrooms === 1 ? 'bedroom' : 'bedrooms'}` : null, x.beds != null || x.bedsText ? h('div', null, x.bedsText || `${x.beds} ${x.beds === 1 ? 'bed' : 'beds'}`) : null]],
      ['Bathrooms', 'home', (x) => x.bathroomsText || (x.bathrooms != null ? `${x.bathrooms} ${x.bathrooms === 1 ? 'bathroom' : 'bathrooms'}` : null)],
      ['Guests', 'walk', (x) => (x.maxGuests != null ? `up to ${x.maxGuests}` : null)],
      ['Breakfast', 'clock', (x) => (x.breakfast == null ? null : x.breakfast ? 'Included' : 'No')],
      ['Cancellation', 'note', (x) => x.cancellation],
      ['Amenities', 'list', (x) => listCell(x.amenities, 'tags-list')],
      ['Pros', 'plus', (x) => listCell(x.pros, 'pros')],
      ['Cons', 'x', (x) => listCell(x.cons, 'cons')],
      ['Notes', 'edit', (x) => (x.notes ? h('div', { class: 'pre' }, x.notes) : null)],
      ['Source', 'link', (x) => (x.source ? h('span', { class: 'muted small' }, x.source) : null)],
    ];
    const hasVal = (v) => (Array.isArray(v) ? v.some(hasVal) : v != null && v !== '');
    const isCheapest = (x) => x.pricePerNight === bestPrice && (x.currency || cur) === mainCur;

    if (this.view === 'list') {
      const near = (x) => (Number.isFinite(x.lat) && Number.isFinite(x.lng) && ideas.length ? nearby(x, ideas, ideaAreas, NEAR_KM).count : null);
      body.append(h('div', { class: 'vlist cmp-vlist' }, list.map((x) => this.listCard(x, { money, cheapest: isCheapest(x), near: near(x),
        open: () => this.staySheet(x, { money, cheapest: isCheapest(x), rows: ROWS.filter(([label]) => label !== 'Pros' && label !== 'Cons').map(([label, ic, fn]) => [label, ic, fn(x)]).filter(([, , v]) => hasVal(v)), pros: x.pros, cons: x.cons }) }))));
      return this.v.section('sec-compare', 'Compare stays', body, { actions });
    }

    const table = h('table', { class: 'cmp' },
      h('thead', null, h('tr', null, h('th', { class: 'cmp-label' }), list.map((x) => h('th', { class: 'cmp-col', 'data-hotel': x.id, onmouseenter: () => this.v.map.highlight(x.id, true), onmouseleave: () => this.v.map.highlight(x.id, false) }, this.card(x, { cheapest: x.pricePerNight === bestPrice && (x.currency || cur) === mainCur, money }))))),
      h('tbody', null, ROWS.map(([label, ic, fn]) => {
        const cells = list.map(fn);
        if (!cells.some(hasVal)) return null;
        return h('tr', null, h('th', { class: 'cmp-label' }, icon(ic, 15), label), cells.map((c) => h('td', null, c)));
      })));
    body.append(h('div', { class: 'cmp-scroll' }, table));
    return this.v.section('sec-compare', 'Compare stays', body, { actions });
  }

  // Night by night (filled by the extension's "Night by night"): the cheapest plan, moving between
  // hotels when it saves more than the move costs (trip.moveCost, default 15), and every night's
  // price per hotel. Only hotels with nightly prices, in the most common currency among them.
  nightPlanner(list) {
    const withN = list.filter((x) => x.nightly && Object.keys(x.nightly).length);
    if (!withN.length) return null;
    const curOf = (x) => Object.values(x.nightly).find((n) => n.currency)?.currency || x.currency || this.trip.currency;
    const counts = {};
    withN.forEach((x) => { counts[curOf(x)] = (counts[curOf(x)] || 0) + 1; });
    const cur = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    const hotels = withN.filter((x) => curOf(x) === cur);
    const dates = [...new Set(hotels.flatMap((x) => Object.keys(x.nightly)))].sort();
    const moveCost = Number.isFinite(this.trip.moveCost) ? this.trip.moveCost : 15;
    const plan = planNights(hotels, dates, moveCost);
    // Nights no hotel could be read for (the page didn't load or the price wasn't found) aren't "full".
    const state = (d) => (hotels.some((x) => x.nightly[d]?.price != null) ? 'priced' : hotels.some((x) => x.nightly[d]?.soldOut) ? 'full' : 'unread');
    const fullNights = plan.gaps.filter((d) => state(d) === 'full'), unread = plan.gaps.filter((d) => state(d) === 'unread');
    const money = (v) => fmtMoney(Math.round(v), cur);
    const dm = (d) => fmtDayMonthYear(d).replace(/\s\d{4}$/, '');
    // The best single hotel for every night (no moving), to show what the plan saves.
    const whole = hotels.map((x) => ({ x, sum: dates.reduce((t, d) => t + (x.nightly[d]?.price ?? Infinity), 0) })).filter((y) => y.sum < Infinity).sort((a, b) => a.sum - b.sum)[0];
    const at = hotels.map((x) => x.nightlyAt).filter(Boolean).sort().pop();
    const onPlan = new Set(plan.blocks.flatMap((b) => b.dates.map((d) => `${b.hotel.id}|${d}`)));
    const cheapestOn = Object.fromEntries(dates.map((d) => [d, Math.min(...hotels.map((x) => x.nightly[d]?.price ?? Infinity))]));
    const costInput = h('input', { type: 'number', min: 0, step: 1, value: moveCost, class: 'np-cost', 'aria-label': 'Cost of a move',
      onchange: (e) => { const v = Number(e.target.value); this.v.store.mutate((t) => { t.moveCost = Number.isFinite(v) && v >= 0 ? v : 15; }); } });
    const wd = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
    return h('section', { class: 'np' },
      h('div', { class: 'np-head' },
        h('h3', null, 'Night by night'),
        h('p', { class: 'hint' }, `Cheapest room each night${at ? `, checked ${at}` : ''}. A move costs `, costInput, ` ${cur}.`)),
      !plan.blocks.length ? h('p', { class: 'np-gap' }, `No price could be read in the last check${fullNights.length ? ` (${fullNights.length} nights showed as full)` : ''}. Run “Night by night” in the extension again; if it happens again, press “Copy report” there and send it.`) : h('div', { class: 'np-plan' },
        plan.blocks.map((b, i) => h('div', { class: 'np-block' },
          h('span', { class: 'np-step', 'aria-hidden': 'true' }, i + 1),
          h('div', { class: 'np-main' },
            h('strong', null, b.hotel.name),
            h('span', { class: 'hint' }, [`${dm(b.from)} – ${dm(addDays(b.from, b.nights))}`, `${b.nights} ${b.nights === 1 ? 'night' : 'nights'}`, b.rooms.join(' / ')].filter(Boolean).join(' · '))),
          h('div', { class: 'np-side' }, h('strong', null, money(b.cost)),
            b.hotel.url && h('a', { href: linkWithDates(b.hotel.url, b.from, b.nights), target: '_blank', rel: 'noopener', class: 'np-book' }, 'Check & book', icon('external', 13))))),
        fullNights.length > 0 && h('p', { class: 'np-gap' }, `No hotel had a room free on ${fullNights.map(dm).join(', ')}.`),
        unread.length > 0 && h('p', { class: 'np-gap' }, `No price could be read for ${unread.map(dm).join(', ')}: check those nights again.`),
        h('div', { class: 'np-total' },
          h('span', null, `${plan.blocks.reduce((t, b) => t + b.nights, 0)} nights${plan.moves ? ` · ${plan.moves} ${plan.moves === 1 ? 'move' : 'moves'}` : ''}`),
          h('strong', null, money(plan.total - plan.moves * moveCost)),
          whole && plan.moves > 0 && h('span', { class: 'np-save' }, `${money(whole.sum - (plan.total - plan.moves * moveCost))} less than all nights at ${whole.x.name} (${money(whole.sum)})`)),
        h('p', { class: 'hint np-note' }, 'Prices are for one night searched on its own: check each stay with “Check & book”, a longer booking can cost a little more or less.')),
      h('div', { class: 'np-scroll' }, h('table', { class: 'np-grid' },
        h('thead', null, h('tr', null, h('th'), dates.map((d) => h('th', null, h('small', null, wd(d)), h('span', null, +d.slice(8)))))),
        h('tbody', null, hotels.map((x) => h('tr', null, h('th', { scope: 'row' }, x.name), dates.map((d) => {
          const n = x.nightly[d];
          if (!n || n.unknown) return h('td', { class: 'np-unknown', title: 'Not checked' }, '?');
          if (n.soldOut) return h('td', { class: 'np-full', title: 'Full' }, 'full');
          return h('td', { class: `${onPlan.has(`${x.id}|${d}`) ? 'np-on' : ''}${n.price === cheapestOn[d] ? ' np-min' : ''}`, title: n.room || '' }, Math.round(n.price));
        })))))));
  }

  card(x, { cheapest, money }) {
    const badges = [x.badge && h('span', { class: 'badge b-custom' }, x.badge), cheapest && h('span', { class: 'badge b-cheap' }, 'Cheapest'), x.favorite && h('span', { class: 'badge b-fav' }, 'Favourite')].filter(Boolean);
    const img = x.image
      ? h('img', { src: x.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(h('div', { class: 'cmp-ph' }, icon('bed', 34))) })
      : h('div', { class: 'cmp-ph' }, icon('bed', 34));
    const desc = x.description && h('p', { class: 'cmp-desc' }, x.description);
    return h('div', { class: 'cmp-card' },
      h('div', { class: 'cmp-card-head' },
        h('div', { class: 'cmp-name', title: x.name }, x.name),
        h('button', { class: 'icon-btn', title: 'Options', onclick: (e) => this.hotelMenu(e.currentTarget, x) }, icon('more'))),
      h('div', { class: 'badges' }, badges, x.group && !this.group ? h('span', { class: 'badge' }, x.group) : null),
      h('div', { class: 'cmp-img' }, img,
        h('button', { class: 'cmp-remove', type: 'button', title: 'Not for us: remove from the comparison', 'aria-label': `Remove ${x.name}`, onclick: () => this.removeOne(x) }, icon('x', 18)),
        h('button', { class: `heart${x.favorite ? ' on' : ''}`, title: x.favorite ? 'Remove from favourites' : 'Favourite', onclick: () => this.mutateHotel(x.id, (y) => { y.favorite = !y.favorite; if (!y.favorite) delete y.favorite; }) },
          h('span', { html: `<svg width="18" height="18" viewBox="0 0 24 24" fill="${x.favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M12 21s-7-4.5-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6C19 16.5 12 21 12 21z"/></svg>` }))),
      h('div', { class: 'cmp-price' },
        h('div', null, x.pricePerNight != null ? [h('strong', null, money(x, x.pricePerNight)), h('span', { class: 'muted' }, '/night')] : h('span', { class: 'muted' }, 'Price unknown')),
        x.url && h('a', { class: 'btn small', href: x.url, target: '_blank', rel: 'noopener noreferrer' }, 'Book')),
      desc,
      desc && h('button', { class: 'link-btn more-btn', onclick: (e) => { desc.classList.toggle('open'); e.target.textContent = desc.classList.contains('open') ? 'Less' : 'More details'; } }, 'More details'));
  }

  // List view: photo, name (♥ when favourite), area · rating · places nearby, price per night.
  listCard(x, { money, cheapest, near, open }) {
    const sub = [x.area, x.rating != null && `★ ${x.rating}`, near > 0 && `${near} nearby`, cheapest && 'Cheapest'].filter(Boolean).join(' · ');
    return h('div', { class: 'item', 'data-hotel': x.id },
      h('button', { type: 'button', class: 'vcard', onclick: open,
        onmouseenter: () => this.v.map.highlight(x.id, true), onmouseleave: () => this.v.map.highlight(x.id, false) },
      x.image ? h('span', { class: 'vtile photo' }, h('img', { src: x.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(h('span', null, '🏨')) }))
        : h('span', { class: 'vtile', style: '--k:#3d6fe0', 'aria-hidden': 'true' }, '🏨'),
      h('span', { class: 'vcard-main' }, h('span', { class: 'vcard-title' }, x.favorite && h('span', { class: 'fav-dot', 'aria-label': 'Favourite' }, '♥ '), x.name), sub && h('span', { class: 'vcard-sub' }, sub)),
      x.pricePerNight != null ? h('span', { class: 'vcard-cost cmp-cost' }, money(x, x.pricePerNight), h('small', null, 'per night')) : null,
      h('span', { class: 'vcard-chev', 'aria-hidden': 'true' }, icon('right', 18))));
  }

  // Everything about one stay in a sheet: photo, name, price, the comparison rows that are filled
  // in, pros and cons, and Book. Favourite and "Not for us" right under the title.
  staySheet(x, { money, cheapest, rows, pros, cons }) {
    let dlg = null;
    const close = () => dlg?.querySelector('.dialog-x')?.click();
    const more = h('button', { type: 'button', class: 'icon-btn dialog-x sheet-more', title: 'Options', 'aria-label': 'Options', onclick: (ev) => {
      const at = fixedAnchor(ev.currentTarget);
      close(); this.hotelMenu(at, x);
    } }, icon('more', 20));
    const list = (arr, cls, title, ic) => arr?.length ? h('div', { class: 'vsheet-row' }, h('span', { class: 'vsheet-ic' }, icon(ic, 20)), h('div', null, h('strong', null, title), h('ul', { class: `cmp-list ${cls}` }, arr.map((a) => h('li', null, a))))) : null;
    const total = totalOf(x);
    const body = h('div', { class: 'vsheet' },
      x.image ? h('div', { class: 'rsheet-hero' }, h('img', { src: x.image, alt: '', referrerpolicy: 'no-referrer' })) : h('span', { class: 'vtile big', style: '--k:#3d6fe0' }, '🏨'),
      h('div', { class: 'badges' }, x.badge && h('span', { class: 'badge b-custom' }, x.badge), cheapest && h('span', { class: 'badge b-cheap' }, 'Cheapest'), x.group && h('span', { class: 'badge' }, x.group)),
      h('h2', { class: 'vsheet-title' }, x.name),
      h('p', { class: 'vsheet-sub' }, [x.pricePerNight != null && `${money(x, x.pricePerNight)} / night`, total != null && `${money(x, total)} total`].filter(Boolean).join(' · ') || 'Price unknown'),
      h('div', { class: 'gap stay-actions' },
        h('button', { type: 'button', class: `btn small${x.favorite ? ' fav-on' : ''}`, onclick: () => { this.mutateHotel(x.id, (y) => { y.favorite = !y.favorite; if (!y.favorite) delete y.favorite; }); close(); } }, x.favorite ? '♥ Favourite' : '♡ Favourite'),
        h('button', { type: 'button', class: 'btn small danger', onclick: () => { close(); this.removeOne(x); } }, icon('x', 14), 'Not for us')),
      x.description && h('p', { class: 'stay-desc' }, x.description),
      h('div', { class: 'vsheet-rows' },
        rows.map(([label, ic, v]) => h('div', { class: 'vsheet-row' }, h('span', { class: 'vsheet-ic' }, icon(ic, 20)), h('div', null, h('strong', null, label), h('div', null, v)))),
        list(pros, 'pros', 'Pros', 'plus'), list(cons, 'cons', 'Cons', 'x')),
      x.url && h('a', { class: 'btn primary vsheet-cta', href: x.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external', 18), 'Book'));
    dlg = openDialog({ title: '', body, actions: [], headExtra: more });
    dlg.classList.add('vsheet-dialog');
    this.v.map.highlight(x.id, true);
    dlg.addEventListener('close', () => this.v.map.highlight(x.id, false));
  }

  hotelMenu(anchor, x) {
    const hasLL = Number.isFinite(x.lat) && Number.isFinite(x.lng);
    // Same layout as the other ⋯ menus: four tiles on phones, then a list.
    openMenu(anchor, [
      { label: 'Edit', icon: 'edit', emoji: '✏️', tile: true, onClick: () => this.editDialog(x) },
      { label: 'Show on map', short: 'Map', icon: 'crosshair', emoji: '🗺️', tile: true, disabled: !hasLL, onClick: () => { if (this.v.layout.offsetWidth < 900 && !this.v.layout.classList.contains('show-map')) this.v.toggleMobileMap(); this.v.map.reveal(x.id); } },
      { label: 'Open the booking page', short: 'Link', icon: 'external', emoji: '🔗', tile: true, disabled: !x.url, onClick: () => window.open(x.url, '_blank', 'noopener') },
      { label: 'Add to Bookings', short: 'Book', icon: 'bed', emoji: '🏨', tile: true, onClick: () => this.toReservation(x) },
      null,
      { label: 'Remove from comparison', icon: 'trash', danger: true, onClick: () => this.removeOne(x) },
    ]);
  }

  // One click, no question: the toast offers Undo.
  removeOne(x) {
    this.v.store.mutate((t) => { t.compare = (t.compare || []).filter((y) => y.id !== x.id); });
    toast(`Removed “${x.name}”.`, 6000, { label: 'Undo', onClick: () => this.v.store.undo() });
  }

  removeMany(list) {
    if (!list.length || !confirm(list.length === 1 ? `Remove “${list[0].name}” from the comparison?` : `Remove ${list.length} places from the comparison?`)) return;
    const ids = new Set(list.map((x) => x.id));
    this.v.store.mutate((t) => { t.compare = (t.compare || []).filter((x) => !ids.has(x.id)); });
    toast('Deleted. Press Ctrl+Z to undo.');
  }

  toReservation(x) {
    const cur = this.trip.currency;
    const total = totalOf(x);
    const sameCur = (x.currency || cur) === cur;
    const r = {
      id: uid('r'), type: 'hotel', title: x.name,
      start: x.checkIn || '', end: x.checkOut || '', confirmation: '',
      cost: sameCur ? total : null, url: x.url || '',
      notes: [x.address, !sameCur && total != null ? `Cost: ${fmtMoney(total, x.currency)}` : null].filter(Boolean).join('\n'),
    };
    this.v.store.mutate((t) => t.reservations.push(r));
    toast('Added to Bookings.');
  }

  // Stays without an exact position (no pin, or a dashed "approximate" one).
  needsLocation(list) { return list.filter((x) => !Number.isFinite(x.lat) || !Number.isFinite(x.lng) || x.approxLocation); }

  copyFixPrompt(list) {
    const rows = list.map((x) => ({ id: x.id, name: x.name, address: x.address, area: x.area, url: x.url })
      ).map((x) => Object.fromEntries(Object.entries(x).filter(([, v]) => v)));
    const text = `Find the exact location of these places to stay (trip "${this.trip.title}"). For each one, look it up (web search, Google Maps, the booking page's map) and give the coordinates of the property itself, in decimal degrees with 5 decimals.
Reply with ONE \`\`\`json code block in exactly this format, one object per property, keeping each "id" and "name" as given:

{ "trip": "${this.trip.id}", "hotels": [ { "id": "h_x", "name": "…", "lat": 8.03652, "lng": 98.82301 } ] }

If you can't find the exact spot, give your best estimate and add "approxLocation": true to that object. Don't add any other fields.

The properties:
${JSON.stringify(rows, null, 1)}

If you can run code, also add a link under the block: ${appBaseUrl()}#/import/ followed by encodeURIComponent(the JSON above).`;
    copyText(text, `Prompt copied for ${list.length} ${list.length === 1 ? 'stay' : 'stays'}. Paste it into a conversation with Claude or GPT, then import the reply.`);
  }

  copyPrompt() { copyText(claudePrompt(this.trip, this.group), 'Instructions copied. Paste them into a conversation with Claude.'); }

  openImport(prefill) {
    const ta = h('textarea', { class: 'import-text', rows: 10, placeholder: 'Paste Claude’s reply here (the JSON block or the import link)…', value: prefill || '' });
    const err = h('p', { class: 'hint err-text' });
    openDialog({
      title: 'Import places from Claude',
      wide: true,
      body: h('div', { class: 'form' },
        h('p', { class: 'hint' }, 'You can paste the whole reply: the app finds the JSON block itself. Places with the same name are updated, new ones are added.'),
        ta,
        h('div', { class: 'gap' },
          h('button', { class: 'btn small', onclick: async () => { try { ta.value = await navigator.clipboard.readText(); } catch { toast('The browser does not allow reading the clipboard; paste with Ctrl+V.'); } } }, icon('copy', 14), 'Paste from clipboard'),
          h('button', { class: 'link-btn', onclick: () => this.copyPrompt() }, 'Copy instructions for Claude')),
        err),
      actions: [{ label: 'Cancel' }, {
        label: 'Continue', primary: true,
        onClick: () => {
          try { const p = parsePayload(ta.value); setTimeout(() => this.preview(p), 0); return true; }
          catch (e) { err.textContent = e.message; return false; }
        },
      }],
    });
    setTimeout(() => ta.focus(), 50);
  }

  preview(payload) {
    const plan = planImport(this.trip, payload);
    const n = plan.adds.length + plan.updates.length + plan.removes.length;
    if (!n) { toast('Nothing to import: the data is already up to date or the places have no names.'); return; }
    // Each row has an ✕ to leave it out of the import; Apply counts what is left.
    const skip = new Set();
    let dlg = null;
    const left = () => n - skip.size;
    const refresh = () => {
      const btn = dlg?.querySelector('.dlg-primary');
      if (btn) { btn.textContent = `Apply (${left()})`; btn.disabled = !left(); }
    };
    const row = (item, sign, cls, name, extra) => {
      const li = h('li', { class: `${cls} plan-row` },
        h('span', { class: 'plan-text' }, h('strong', null, sign), ' ', name, extra ? h('span', { class: 'muted' }, ` · ${extra}`) : null),
        h('button', { type: 'button', class: 'icon-btn plan-x', title: 'Leave out', 'aria-label': `Leave out ${name}`, onclick: () => { skip.add(item); li.remove(); refresh(); } }, icon('x', 16)));
      return li;
    };
    dlg = openDialog({
      title: 'Confirm import',
      body: h('div', { class: 'form' },
        plan.otherTrip && h('p', { class: 'hint warn-text' }, `The data was prepared for the trip “${plan.otherTrip}”. Importing it into “${this.trip.title}”.`),
        h('ul', { class: 'import-plan' },
          plan.adds.map((x) => row(x, '+', 'add', x.name, [x.group, x.pricePerNight != null && fmtMoney(x.pricePerNight, x.currency || this.trip.currency)].filter(Boolean).join(' · '))),
          plan.updates.map((u) => row(u, '~', 'upd', u.existing.name, `updates: ${Object.keys(u.patch).filter((k) => k !== 'id' && k !== 'name').join(', ') || 'nothing'}`)),
          plan.removes.map((x) => row(x, '−', 'del', x.name, 'removed')))),
      actions: [{ label: 'Cancel' }, {
        label: `Apply (${n})`, primary: true,
        onClick: () => {
          const kept = { ...plan, adds: plan.adds.filter((x) => !skip.has(x)), updates: plan.updates.filter((u) => !skip.has(u)), removes: plan.removes.filter((x) => !skip.has(x)) };
          if (!left()) return false;
          this.v.store.mutate((t) => applyImport(t, kept));
          const g = kept.adds[0]?.group;
          if (g) this.group = g;
          this.v.renderContent();
          this.v.scrollTo('sec-compare');
          toast(this.v.ctrl.remoteConfigured() ? 'Imported. Saving to GitHub…' : 'Imported (in this browser only; connect GitHub in Settings).');
        },
      }],
    });
  }

  editDialog(x) {
    const d = x ? { ...x } : { group: this.group || '' };
    const f = {};
    const field = (key, label, type = 'text', extra = {}) => {
      const val = Array.isArray(d[key]) ? d[key].join('\n') : d[key] ?? '';
      const el = type === 'textarea' ? h('textarea', { rows: 3, value: val, ...extra }) : type === 'checkbox' ? h('input', { type, checked: !!d[key] }) : h('input', { type, value: val, ...extra });
      f[key] = el;
      return h('label', { class: type === 'checkbox' ? 'check' : 'field' }, type === 'checkbox' ? [el, ` ${label}`] : [h('span', null, label), el]);
    };
    const body = h('div', { class: 'form' },
      field('name', 'Name'),
      h('div', { class: 'row2' }, field('group', 'Group (e.g. Chiang Mai 5-12 Dec)'), field('badge', 'Label')),
      h('div', { class: 'row3' }, field('pricePerNight', 'Price / night', 'number', { step: 'any', min: 0 }), field('currency', 'Currency', 'text', { placeholder: this.trip.currency, maxlength: 3 }), field('totalPrice', 'Total price', 'number', { step: 'any', min: 0 })),
      h('div', { class: 'row2' }, field('checkIn', 'Check-in', 'date'), field('checkOut', 'Check-out', 'date')),
      h('div', { class: 'row2' }, field('url', 'Booking link', 'url'), field('image', 'Photo link', 'url')),
      h('div', { class: 'row2' }, field('area', 'Area'), field('address', 'Address')),
      h('div', { class: 'row3' }, field('rating', 'Rating (0-10)', 'number', { step: 0.1, min: 0, max: 10 }), field('reviews', 'Reviews', 'number'), field('sizeSqm', 'Size (m²)', 'number')),
      h('div', { class: 'row3' }, field('bedrooms', 'Bedrooms', 'number'), field('beds', 'Beds', 'number'), field('bathrooms', 'Bathrooms', 'number')),
      h('div', { class: 'row3' }, field('maxGuests', 'Max guests', 'number'), field('lat', 'Lat', 'text', { inputmode: 'decimal', placeholder: 'Paste “lat, lng” or a Google Maps link' }), field('lng', 'Lng', 'text', { inputmode: 'decimal' })),
      field('breakfast', 'Breakfast included', 'checkbox'),
      field('cancellation', 'Cancellation'),
      field('amenities', 'Amenities (one per line)', 'textarea'),
      h('div', { class: 'row2' }, field('pros', 'Pros (one per line)', 'textarea'), field('cons', 'Cons (one per line)', 'textarea')),
      field('description', 'Description', 'textarea'),
      field('notes', 'My notes', 'textarea'));
    // Adding (not editing): a second tab takes the JSON reply from Claude instead.
    let mode = 'manual';
    let tabs = null;
    const ta = h('textarea', { class: 'import-text', rows: 9, placeholder: 'Paste Claude’s reply here (the JSON block or the import link)…' });
    const jerr = h('p', { class: 'hint err-text' });
    // Pasting "8.03307, 98.85634" (or a Google Maps link) into Lat or Lng fills both.
    for (const key of ['lat', 'lng']) {
      f[key].addEventListener('input', () => {
        const loc = /[,\s;]|maps|goo\.gl/.test(f[key].value.trim()) && parseLocation(f[key].value);
        if (loc) { f.lat.value = loc.lat; f.lng.value = loc.lng; }
      });
    }
    if (!x) {
      tabs = modeTabs([
        { key: 'manual', label: 'Manual', icon: 'edit', el: body },
        { key: 'json', label: 'From Claude (JSON)', icon: 'copy', el: h('div', { class: 'form' },
          h('p', { class: 'hint' }, 'Copy the instructions, paste them into a conversation with Claude along with what you are looking for (area, budget, dates), then paste the reply here. It can contain several places.'),
          h('div', { class: 'gap' }, h('button', { type: 'button', class: 'btn small', onclick: () => this.copyPrompt() }, icon('copy', 14), 'Copy instructions for Claude')),
          ta, jerr) },
      ], (k) => { mode = k; });
    }
    openDialog({
      title: x ? 'Edit place' : 'Add a place to stay',
      wide: true,
      body: tabs ? tabs.el : body,
      actions: [{ label: 'Cancel' }, {
        label: x ? 'Save' : 'Add', primary: true,
        onClick: () => {
          if (mode === 'json') {
            try { const pl = parsePayload(ta.value); setTimeout(() => this.preview(pl), 0); return true; }
            catch (e) { jerr.textContent = e.message; return false; }
          }
          const raw = {};
          for (const [k, el] of Object.entries(f)) {
            if (el.type === 'checkbox') raw[k] = el.checked ? true : null;
            else if (['amenities', 'pros', 'cons'].includes(k)) raw[k] = el.value.split('\n');
            else raw[k] = el.value === '' ? null : el.value;
          }
          if (!raw.name) { toast('The name is required.'); return false; }
          const patch = cleanHotel(raw, { partial: true });
          // Coordinates set by hand are exact: no more dashed "approximate" pin.
          if (x && (patch.lat !== x.lat || patch.lng !== x.lng) && patch.lat != null) patch.approxLocation = null;
          if (x) {
            this.mutateHotel(x.id, (y) => { for (const [k, v] of Object.entries(patch)) { if (v == null || (Array.isArray(v) && !v.length)) delete y[k]; else y[k] = v; } });
          } else {
            const hotel = cleanHotel({ ...patch, id: uid('h') });
            this.v.store.mutate((t) => { (t.compare ||= []).push(hotel); });
          }
          return true;
        },
      }],
    });
    body.querySelectorAll('textarea').forEach(autosize);
  }
}
