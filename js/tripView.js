/* global Sortable */
import {
  h, icon, chevBtn, pickImage, pickImages, parseDate, fmtDayMonthYear, fmtLong, fmtShort, fmtDM, fmtDuration, fmtDistance, fmtMoney, fmtDateTime,
  hasLL, haversine, uid, autosize, toast, LOGO_SVG,
} from './utils.js';
import { DAY_COLORS, IDEA_COLOR, VISITED_COLOR, CATEGORIES, KINDS, ACCESS, kindOf, guessKind, RES_TYPES, VEHICLE_TYPES, vehicleOf, rentalDays, importedType, findItem, listById, normalizeTrip } from './store.js';
import { TripMap } from './map.js';
import { orb } from './orb.js';
import { pickDates } from './datepicker.js';
import { findAreas, rangeOf, areaRadius, RANGE_CHOICES, rideTime } from './areas.js';
import { parseGoogleList, placeKey, sameEnough, coordsFromPlaceKey } from './gmaps.js';
import { hasRemote, writeRemoteFile } from './sync.js';
import { MODES, travel, cachedTravel, defaultMode, directionsUrl, routeUrl, placeUrl, optimizeOrder } from './routing.js';
import { openMenu, openDialog, fixedAnchor, pickTile, glassGlare, attachSuggest, placeSearch, reverseGeocode, geocode, locateAddress, extractJson, modeTabs } from './ui.js';
import { CompareView, parsePayload, parseBookingsPayload, parsePlacesPayload, appBaseUrl } from './compare.js';
import { loadAirports, airportsReady, airport, airportsList, route as flightRoute, airlineCode, logoUrl, aircraftUrl, durationMin } from './flights.js';

const nightsOf = (it) => (it.checkIn && it.checkOut && it.checkOut > it.checkIn ? Math.round((Date.parse(it.checkOut) - Date.parse(it.checkIn)) / 864e5) : 0);

// Known booking fields, as strings (numbers converted when the booking is built).
const RES_FIELDS = ['title', 'start', 'end', 'confirmation', 'cost', 'currency', 'priceNote', 'url', 'notes', 'platform', 'image', 'room',
  'flightNumber', 'airline', 'from', 'to', 'aircraft', 'aircraftCode', 'seat', 'cabin', 'durationMin',
  'vehicleType', 'vehicle', 'company', 'city', 'deposit', 'depositType', 'rating'];
function cleanReservation(x) {
  const v = {};
  for (const k of RES_FIELDS) if (x[k] != null && x[k] !== '') v[k] = String(x[k]).trim();
  for (const k of ['from', 'to', 'aircraftCode', 'currency']) if (v[k]) v[k] = v[k].toUpperCase();
  for (const k of ['start', 'end']) if (v[k]) v[k] = v[k].replace(' ', 'T').slice(0, 16);
  if (v.vehicleType) v.vehicleType = v.vehicleType.toLowerCase();
  if (v.url && !/^https?:\/\//i.test(v.url)) delete v.url;
  return v;
}
// One imported object → { type, v }. Unknown types fall back to `fallback`.
function importReservation(x, fallback) {
  const v = cleanReservation(x);
  const t = importedType(x.type);
  if (t?.vehicleType && !VEHICLE_TYPES[v.vehicleType]) v.vehicleType = t.vehicleType;
  return { type: t ? t.type : fallback, v };
}
export const isBookingType = (t) => !!importedType(t);
// "4,500" → 4500, "4.500,50" → 4500.5, "4500,5" → 4500.5
function parseAmount(s) {
  let t = String(s).replace(/[\s\u00a0]/g, '').replace(/[^\d.,-]/g, '');
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(',', '.');
  return t === '' ? NaN : Number(t);
}

// Returns the booking object, or an error message.
function buildReservation(type, v, tripCur) {
  const okDate = (d) => !d || (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(d) && d.slice(0, 4) >= '1950' && d.slice(0, 4) <= '2150');
  if (!okDate(v.start) || !okDate(v.end)) return 'Check the dates: YYYY-MM-DD format, with the full year.';
  if (v.start && v.end && v.end < v.start) return 'The end is before the start.';
  if (v.currency && !validCurrency(v.currency)) return `Invalid currency code: ${v.currency}.`;
  if (v.cost && !Number.isFinite(parseAmount(v.cost))) return 'The cost must be a number.';
  const r = { id: uid('r'), type };
  if (type === 'flight') {
    if (!v.flightNumber && !(v.from && v.to)) return 'Enter the flight number or the airports.';
    if (!v.title) {
      const A = airport(v.from), B = airport(v.to);
      const leg = v.from && v.to ? `${A?.city || v.from} (${v.from}) → ${B?.city || v.to} (${v.to})` : '';
      v.title = [v.flightNumber, leg].filter(Boolean).join(' ');
    }
  } else if (type === 'rental') {
    if (!v.start) return 'Enter the pick-up date.';
    if (!VEHICLE_TYPES[v.vehicleType]) v.vehicleType = 'scooter';
    if (v.deposit && !Number.isFinite(parseAmount(v.deposit))) return 'The deposit must be a number.';
    if (v.rating != null) { const n = Number(v.rating); if (Number.isInteger(n) && n >= 1 && n <= 5) v.rating = n; else delete v.rating; }
    if (!v.title) v.title = [v.vehicle || VEHICLE_TYPES[v.vehicleType].label, v.company].filter(Boolean).join(' · ');
  } else if (!v.title) return 'Enter a name.';
  if (type === 'hotel') { if (v.start) v.start = v.start.slice(0, 10); if (v.end) v.end = v.end.slice(0, 10); }
  for (const [k, val] of Object.entries(v)) r[k] = ['cost', 'durationMin', 'deposit'].includes(k) ? parseAmount(val) : val;
  if (r.currency === tripCur) delete r.currency;
  return r;
}

function reservationPrompt(type, trip) {
  const T = RES_TYPES[type] || RES_TYPES.other;
  const head = `Extract the booking details (${T.label.toLowerCase()}) from what we discussed above or in this project, in any other chat.
Reply with ONE \`\`\`json code block containing a list with one object per booking, in this format:`;
  if (type === 'rental') {
    return `${head}
[ { "type": "rental", "vehicleType": "scooter", "vehicle": "Honda Click 160", "company": "Nice Rental", "city": "Chiang Rai", "start": "2026-11-22", "end": "2026-11-28", "cost": 1500, "currency": "${trip.currency}", "deposit": 3000, "depositType": "passport copy", "rating": 4, "url": "", "notes": "" } ]
Fields:
- "vehicleType": one of "scooter", "motorbike", "car", "bicycle"
- "vehicle": make and model, e.g. "Honda Click 160"
- "company": the rental shop or company
- "city": where the vehicle is picked up
- "start" / "end": pick-up and return, as YYYY-MM-DD, or YYYY-MM-DDTHH:MM when the time is known (local time)
- "cost": total price for the whole rental, a plain number without symbols (not per day)
- "currency": ISO code, e.g. ${trip.currency}
- "deposit": the deposit amount, a plain number; "depositType": what was left as deposit (cash, passport, passport copy, card hold)
- "rating": my verdict from 1 to 5, only if I gave one
- "url": the shop's website or Google Maps link
- "notes": one short line about the vehicle or the experience
Rules: leave out fields you don't know, never invent anything; no booking codes or price notes; no phone numbers, addresses or contract details in "notes" unless I ask; texts in English.`;
  }
  const ex = type === 'flight'
    ? '{ "type": "flight", "flightNumber": "TK 1040", "airline": "Turkish Airlines", "from": "OTP", "to": "IST", "start": "2026-11-02T15:35", "end": "2026-11-02T18:05", "durationMin": 90, "aircraft": "Airbus A330", "aircraftCode": "A333", "seat": "11A, 11B", "cabin": "Economy", "confirmation": "ABC123", "cost": 1240, "currency": "EUR", "priceNote": "for 2 people", "url": "", "notes": "" }'
    : type === 'hotel'
      ? '{ "type": "hotel", "title": "Property name (city)", "start": "2026-12-05", "end": "2026-12-12", "platform": "Booking.com", "confirmation": "123456789", "cost": 8400, "currency": "THB", "priceNote": "7 nights, 2 people", "url": "", "notes": "address, check-in time, contact" }'
      : `{ "type": "${type}", "title": "Short title", "start": "2026-12-05T09:00", "end": "2026-12-05T17:00", "confirmation": "", "cost": 0, "currency": "${trip.currency}", "priceNote": "", "url": "", "notes": "" }`;
  return `${head}
[ ${ex} ]
Rules: leave out fields you don't know, never invent anything; dates as YYYY-MM-DD${type === 'hotel' ? '' : ', times as YYYY-MM-DDTHH:MM, in the local time of each place'}${type === 'flight' ? '; "from" and "to" are IATA codes; "durationMin" is the actual flight time in minutes; one object per flight segment' : ''}; "cost" is a plain number, no symbols; texts in English.`;
}

// Date plus an optional time. Its value is YYYY-MM-DD or YYYY-MM-DDTHH:MM.
// Exposes value/type like an input so the add dialog can treat it as one.
function dateTimeInput(value, onChange) {
  const d = h('input', { type: 'date', 'aria-label': 'Date' });
  const t = h('input', { type: 'time', 'aria-label': 'Time (optional)', title: 'Time (optional)' });
  const set = (v) => { d.value = String(v || '').slice(0, 10); t.value = String(v || '').slice(11, 16); };
  const get = () => (d.value ? (t.value ? `${d.value}T${t.value}` : d.value) : '');
  set(value);
  const changed = () => {
    const v = get();
    if (v && !(v.slice(0, 4) >= '1950' && v.slice(0, 4) <= '2150')) return;
    onChange?.(v);
  };
  d.addEventListener('change', changed);
  t.addEventListener('change', changed);
  return { el: h('div', { class: 'dt-pair' }, d, t), type: 'pair', get value() { return get(); }, set value(v) { set(v); }, dispatchEvent() { changed(); } };
}
const stars = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
const ratingOptions = (cur) => [h('option', { value: '' }, 'No rating'),
  ...[5, 4, 3, 2, 1].map((n) => h('option', { value: String(n), selected: Number(cur) === n }, `${stars(n)}  ${n}/5`))];
const vehicleOptions = (cur) => Object.entries(VEHICLE_TYPES).map(([k, x]) => h('option', { value: k, selected: k === cur }, `${x.emoji} ${x.label}`));
// "6 days · 250 THB/day" for a rental, from start/end/cost.
function rentalSummary(r, cur) {
  const n = rentalDays(r);
  if (!n) return '';
  const cost = parseAmount(r.cost ?? '');
  return [`${n} ${n === 1 ? 'day' : 'days'}`, Number.isFinite(cost) && cost > 0 && `${fmtMoney(cost / n, cur)} per day`].filter(Boolean).join(' · ');
}

// Picture used by a booking card when the booking has no photo of its own.
// The file may not exist yet (it is set with "Change image"); the card then shows the emoji.
const DEFAULT_IMAGES = { train: 'assets/defaults/train.webp', bus: 'assets/defaults/bus.webp' };
// Images uploaded in this session, shown from memory until GitHub Pages serves them.
const freshImages = new Map();
const imgSrc = (path) => freshImages.get(path) || path;

// "3–7 Nov 2026", "29 Nov – 5 Dec 2026", "29 Dec 2026 – 3 Jan 2027".
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtRange(a, b) {
  const [y1, m1, d1] = a.slice(0, 10).split('-').map(Number);
  if (!b) return `${d1} ${MON[m1 - 1]} ${y1}`;
  const [y2, m2, d2] = b.slice(0, 10).split('-').map(Number);
  if (y1 !== y2) return `${d1} ${MON[m1 - 1]} ${y1} – ${d2} ${MON[m2 - 1]} ${y2}`;
  if (m1 !== m2) return `${d1} ${MON[m1 - 1]} – ${d2} ${MON[m2 - 1]} ${y2}`;
  return `${d1}–${d2} ${MON[m2 - 1]} ${y2}`;
}

// Booking platform: one-tap chips for the usual ones, the text field for anything else.
const PLATFORM_CHIPS = ['Booking.com', 'Agoda', 'Airbnb', 'Direct with the hotel'];
function platformField(input) {
  let other = false;
  const pick = (v) => { input.value = v; other = false; sync(); input.dispatchEvent(new Event('input', { bubbles: true })); };
  const chips = PLATFORM_CHIPS.map((p) => h('button', { type: 'button', class: 'chip-opt', onclick: () => pick(input.value === p ? '' : p) }, p === 'Direct with the hotel' ? 'Direct' : p));
  const otherChip = h('button', { type: 'button', class: 'chip-opt', onclick: () => { other = true; if (PLATFORM_CHIPS.includes(input.value)) input.value = ''; sync(); input.focus(); } }, 'Other');
  // The text field only shows for a platform that isn't one of the chips.
  const sync = () => {
    const known = PLATFORM_CHIPS.includes(input.value);
    chips.forEach((c, i) => c.classList.toggle('on', input.value === PLATFORM_CHIPS[i]));
    const showInput = other || (input.value && !known);
    otherChip.classList.toggle('on', !!showInput);
    input.hidden = !showInput;
  };
  input.addEventListener('input', () => { if (!PLATFORM_CHIPS.includes(input.value)) other = true; sync(); });
  // Values set by the form's fill() don't fire events; re-check once the dialog is shown.
  setTimeout(sync, 0);
  return h('div', { class: 'field' }, h('span', null, 'Platform'), h('div', { class: 'chip-opts' }, chips, otherChip), input);
}

// Small badge for places a scooter can't reach (boat, 4x4, on foot).
function accessBadge(it) {
  const a = ACCESS[it.access];
  return a ? h('span', { class: 'access-badge', title: a.hint, 'aria-label': a.hint }, a.emoji) : null;
}

// "Getting there": chips for the ways a scooter can't do; none picked = reachable by road.
function accessField(input) {
  const keys = Object.keys(ACCESS);
  const chips = keys.map((k) => h('button', { type: 'button', class: 'chip-opt', onclick: () => { input.value = input.value === k ? '' : k; sync(); } }, `${ACCESS[k].emoji} ${ACCESS[k].label}`));
  const sync = () => chips.forEach((c, i) => c.classList.toggle('on', input.value === keys[i]));
  setTimeout(sync, 0);
  return h('div', { class: 'field' }, h('span', null, 'Getting there'), h('div', { class: 'chip-opts' }, chips), input,
    h('small', { class: 'hint' }, 'Pick one only if you can’t get there on a scooter.'));
}

// A place from Claude's JSON, cleaned: null without a name.
function cleanPlace(x) {
  if (!x || typeof x !== 'object' || !String(x.name || '').trim()) return null;
  const p = { name: String(x.name).trim() };
  if (typeof x.id === 'string' && /^[\w-]{1,40}$/.test(x.id)) p.id = x.id;
  const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(',', '.')));
  const lat = num(x.lat), lng = num(x.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) { p.lat = +lat.toFixed(6); p.lng = +lng.toFixed(6); }
  for (const k of ['address', 'notes', 'time']) if (x[k] != null && String(x[k]).trim()) p[k] = String(x[k]).trim();
  if (p.time && !/^\d{1,2}:\d{2}$/.test(p.time)) delete p.time;
  if (p.time) p.time = p.time.padStart(5, '0');
  if (x.url && /^https?:\/\//i.test(String(x.url).trim())) p.url = String(x.url).trim();
  for (const k of ['duration', 'cost']) { const v = num(x[k]); if (Number.isFinite(v) && v >= 0) p[k] = v; }
  if (CATEGORIES[x.category]) p.category = x.category;
  if (p.lat != null && (x.approx === true || x.approx === 'true')) p.notes = [p.notes, '(Approximate location)'].filter(Boolean).join(' ');
  p.kind = KINDS[x.kind] ? x.kind : guessKind(p);
  if (ACCESS[x.access]) p.access = x.access;
  // Visited: the day, a 1-5 rating and photo links.
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(x.date || '').trim())) p.date = String(x.date).trim();
  const r = Math.round(num(x.rating));
  if (r >= 1 && r <= 5) p.rating = r;
  const photos = (Array.isArray(x.photos) ? x.photos : []).map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u));
  if (photos.length) p.photos = photos;
  return p;
}

function placesPrompt(trip) {
  return `List the places I want to visit from what we discussed above or in this project, in any other chat (trip "${trip.title}", ${trip.startDate} – ${trip.endDate}).
Reply with ONE \`\`\`json code block containing a list with one object per place, in this format:
[ { "name": "Wat Arun", "lat": 13.7437, "lng": 100.4888, "address": "158 Thanon Wang Doem, Bangkok", "kind": "temple", "category": "activities", "duration": 90, "cost": 200, "notes": "Go at sunset", "url": "" } ]
Fields:
- "name": the usual international name
- "lat" / "lng": REQUIRED for every place. The coordinates of the place itself, in decimal degrees with 4–5 decimals (e.g. 13.74372, 100.48881). Look them up (web search, Google Maps, Wikipedia) rather than guessing; for an island, beach or park, give its middle. If you can't find the exact spot, give your best estimate and add "approx": true. Never leave them out
- "address": area, district and province (helps place the pin)
- "kind": one of ${Object.keys(KINDS).map((k) => `"${k}"`).join(', ')}
- "category" (cost category): one of ${Object.keys(CATEGORIES).map((k) => `"${k}"`).join(', ')}
- "duration": minutes to spend there; "cost": price for us, a plain number in ${trip.currency}
- "notes": one short line (opening hours, tickets, tips)
- "access": only when the place can't be reached on a scooter or by car: "boat" (islands, boat-only beaches, boat tours), "4x4" (off-road tracks only), "hike" (trail or steps only). Leave it out otherwise
Rules: apart from the coordinates, leave out fields you don't know and never invent anything; texts in English.`;
}

function visitedPrompt(trip) {
  return `List the places we've already visited on this trip, from what we discussed above or in this project, in any other chat (trip "${trip.title}", ${trip.startDate} – ${trip.endDate}).
Reply with ONE \`\`\`json code block in exactly this format:
{ "trip": "${trip.id}", "visited": [ { "name": "Wat Arun", "date": "2026-11-04", "time": "17:30", "lat": 13.7437, "lng": 100.4888, "address": "Bangkok Yai, Bangkok", "kind": "temple", "rating": 5, "cost": 200, "notes": "Went at sunset, very crowded but worth it", "photos": [] } ] }
Fields:
- "name": the usual international name
- "date": REQUIRED, the day of the visit (YYYY-MM-DD); "time": when we got there (HH:MM), only if known
- "lat" / "lng": REQUIRED for every place. The coordinates of the place itself, in decimal degrees with 4–5 decimals. Look them up (web search, Google Maps, Wikipedia) rather than guessing; for an island, beach or park, give its middle. If you can't find the exact spot, give your best estimate and add "approx": true
- "address": area, district and province
- "kind": one of ${Object.keys(KINDS).map((k) => `"${k}"`).join(', ')}
- "access": only when it can't be reached on a scooter or by car: "boat", "4x4" or "hike"
- "rating": 1–5, only if we said how much we liked it; "cost": what we paid, a plain number in ${trip.currency}
- "notes": what we did and thought there, in our words, short (1–3 sentences)
- "photos": links to photos (https://…), only if I gave you some; otherwise leave it out
Rules: apart from the date and coordinates, leave out fields you don't know and never invent anything; texts in English.
If you can run code, also add a link under the block: ${appBaseUrl()}#/import/ followed by encodeURIComponent(the JSON above). Opening it adds the places to the app.`;
}

// "Restaurant", "Beach"… (KINDS labels are plural)
function kindName(it) {
  const k = kindOf(it);
  return { activity: 'Activity', beach: 'Beach', cafe: 'Café', hotel: 'Stay', other: 'Place' }[k] || KINDS[k].label.replace(/s$/, '');
}
// A colour per kind for the soft tile behind its emoji
const KIND_TINT = {
  nature: '#4c9a2a', viewpoint: '#e0782f', beach: '#1d8fd1', island: '#1d8fd1', restaurant: '#ef8a2b', streetfood: '#ef8a2b',
  cafe: '#a0703f', dessert: '#e0558a', bar: '#d9a400', temple: '#d99a00', historic: '#7d5fc4', museum: '#7d5fc4', art: '#c050b0',
  market: '#1f9d84', hospital: '#e04848', mall: '#4f74c4', village: '#6f9a2a', spa: '#9a6ad0', activity: '#e04848', hotel: '#3d6fe0', airport: '#3d6fe0', transport: '#3d6fe0',
};

const BUDGET_EMOJI = { food: '🍜', transport: '🚆', lodging: '🏨', activities: '🎟️', shopping: '🛍️', other: '📦' };
const BUDGET_TINT = { food: '#ef8a2b', transport: '#3d6fe0', lodging: '#7d5fc4', activities: '#e04848', shopping: '#1f9d84', other: '#627d98' };

// "Tue, 1 Dec"
const shortDate = (d) => { const x = parseDate(d); return `${WEEKDAY.format(x)}, ${x.getUTCDate()} ${MONTH.format(x)}`; };

const listName = (to) => (to === 'places' ? '“To visit”' : to === 'visited' ? 'the itinerary (visited)' : fmtLong(to));

const foldText = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch {
    const ta = h('textarea', { class: 'import-text', rows: 12, value: text, readonly: true });
    openDialog({ title: 'Copy the text', body: ta, wide: true });
    setTimeout(() => ta.select(), 50);
  }
}

function validCurrency(c) { try { new Intl.NumberFormat('en-GB', { style: 'currency', currency: c }); return true; } catch { return false; } }

const MONTH = { format: (d) => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()] };
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
function todayISO() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

// Days before today (local time) are read-only targets: nothing can be moved into them.
function isPastDay(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key || '')) return false;
  return key < todayISO();
}

const STATUS = {
  saved: { label: 'Saved', cls: 'ok' },
  dirty: { label: 'Unsaved changes', cls: 'warn' },
  saving: { label: 'Saving…', cls: 'warn' },
  local: { label: 'On this device only', cls: 'muted' },
  error: { label: 'Save failed', cls: 'err' },
  conflict: { label: 'Conflict', cls: 'err' },
};

export class TripView {
  constructor(root, ctrl) {
    this.root = root;
    this.ctrl = ctrl;
    this.store = ctrl.store;
    this.open = new Set();
    this.collapsed = new Set();
    this.resFilter = 'all';
    this.placeFilter = 'all';
    try { this.placesView = localStorage.getItem('wanderer:placesView') === 'areas' ? 'areas' : 'list'; } catch { this.placesView = 'list'; }
    this.tab = 'itinerary';
    this.compare = new CompareView(this);
    this.build();
  }

  get trip() { return this.store.trip; }
  get cur() { return this.trip.currency; }

  // ---------------- Layout ----------------
  build() {
    this.statusEl = h('div', { class: 'status' });
    this.undoBtn = h('button', { class: 'hist-btn', onclick: () => this.store.undo(), title: 'Undo (Ctrl+Z)' }, icon('undo', 16), h('span', null, 'Undo'));
    this.redoBtn = h('button', { class: 'hist-btn', onclick: () => this.store.redo(), title: 'Redo (Ctrl+Shift+Z)' }, icon('redo', 16), h('span', null, 'Redo'));
    // The trip name lives only in the top bar, where it can be edited in place.
    this.topTitle = h('input', {
      class: 'top-title', 'aria-label': 'Trip name', title: 'Rename the trip', spellcheck: false,
      oninput: (e) => this.setTrip({ title: e.target.value }, 'title'),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); },
      onblur: (e) => { if (!e.target.value.trim()) { e.target.value = 'Trip'; this.setTrip({ title: 'Trip' }, 'title', false); } },
    });
    this.saveBtn = h('button', { class: 'btn', onclick: () => this.ctrl.save() }, icon('cloud', 16), h('span', null, 'Save'));

    const top = h('header', { class: 'topbar' },
      h('a', { class: 'logo', href: '#/', title: 'All trips', html: LOGO_SVG }),
      this.topTitle,
      h('div', { class: 'top-actions' },
        h('div', { class: 'history' }, this.statusEl, this.undoBtn, this.redoBtn),
        this.saveBtn,
        h('button', { class: 'icon-btn share-btn', title: 'Share', 'aria-label': 'Share', onclick: () => this.share() }, icon('share', 18)),
        h('button', { class: 'icon-btn', title: 'More', onclick: (e) => this.tripMenu(e.currentTarget) }, icon('more'))));

    this.content = h('main', { class: 'content', tabindex: '-1' });
    // Phones: the floating Map button hides while scrolling down and comes back when scrolling up.
    let lastY = 0;
    this.content.addEventListener('scroll', () => {
      const y = this.content.scrollTop, dy = y - lastY;
      if (Math.abs(dy) < 6) return;
      this.layout?.classList.toggle('fab-hidden', dy > 0 && y > 60);
      lastY = y;
    }, { passive: true });
    this.banner = h('div', { class: 'banner', hidden: true });
    const mapEl = h('div', { class: 'map' });
    this.mapAllBtn = h('button', { class: 'map-chip', hidden: true, onclick: () => this.setMapFocus(null) }, icon('layers', 16), 'All days');
    this.mapWrap = h('section', { class: 'mapwrap' }, mapEl,
      h('div', { class: 'map-top' },
        this.mapAllBtn,
        h('button', { class: 'map-chip', title: 'Fit all', onclick: () => this.map.fit() }, icon('expand', 16))),
      h('div', { class: 'map-hint' }, 'Right-click (or long-press) the map to add a place'),
      (this.mapResizer = h('div', {
        class: 'map-resizer', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the map', tabindex: '0',
        title: 'Drag to resize the map (double-click to reset)',
      })));
    this.layout = h('div', { class: 'trip-layout' },
      top,
      h('div', { class: 'body' }, (this.rail = h('nav', { class: 'rail', 'aria-label': 'Trip sections' })), h('div', { class: 'content-wrap' }, this.banner, this.content), this.mapWrap),
      h('button', { class: 'mobile-toggle', 'aria-label': 'Show the map', onclick: () => this.toggleMobileMap() }, icon('map', 18), h('span', null, 'Map')),
      // Phones: floating "+" for the current section (bottom right), the map button stacked above it.
      h('button', { class: 'fab-add', 'aria-label': 'Add', title: 'Add', onclick: (e) => this.fabAdd(e.currentTarget) }, icon('plus', 24)));
    this.root.replaceChildren(this.layout);
    this.initMapResizer();

    this.map = new TripMap(mapEl, {
      onMarkerClick: (id) => this.revealItem(id),
      onMarkerHover: (id, on) => this.hoverStay(id, on),
      onAreaClick: (name) => this.openArea(name),
      onMapClick: (ll) => this.addFromMap(ll),
    });
    this.map.dayRoute = (d) => this.dayRoute(d);
  }

  render() {
    this.renderContent();
    this.map.update(this.trip);
    this.updateChrome();
  }

  onChange(ev) {
    if (!ev.soft) this.renderContent();
    this.map.update(this.trip);
    this.updateChrome();
  }

  updateChrome() {
    this.undoBtn.disabled = !this.store.past.length;
    this.redoBtn.disabled = !this.store.future.length;
    if (document.activeElement !== this.topTitle) this.topTitle.value = this.trip.title;
    document.title = `${this.trip.title} · Wanderer`;
    this.updateStatus(this.ctrl.status);
  }

  updateStatus(s) {
    const st = STATUS[s] || STATUS.saved;
    this.statusEl.className = `status ${st.cls}`;
    this.statusEl.replaceChildren(...(s === 'saving' ? [orb('working', 20, { label: 'Saving…' })] : []), st.label);
    this.saveBtn.hidden = !(s === 'dirty' || s === 'error' || s === 'local');
    if (s === 'conflict') {
      this.banner.hidden = false;
      this.banner.replaceChildren(
        h('div', null, h('strong', null, 'The file was changed on GitHub'), ' (for example by Claude or from another device) after you opened it here.'),
        h('div', { class: 'banner-actions' },
          h('button', { class: 'btn', onclick: () => this.ctrl.reloadRemote() }, 'Load the GitHub version'),
          h('button', { class: 'btn danger', onclick: () => this.ctrl.save({ force: true }) }, 'Overwrite with my version')));
    } else if (s === 'local' && !this.ctrl.remoteConfigured()) {
      this.banner.hidden = false;
      this.banner.replaceChildren(
        h('div', null, 'Changes are kept in this browser only. Connect GitHub to save them to the repository.'),
        h('div', { class: 'banner-actions' }, h('button', { class: 'btn', onclick: () => this.ctrl.openSettings() }, icon('settings', 16), 'GitHub settings')));
    } else {
      this.banner.hidden = true;
    }
  }

  // Drag the map's left edge to resize it, between 1/3 and 2/3 of the area under the top bar.
  // The width is remembered on this device; double-click the edge to go back to the default.
  initMapResizer() {
    const MIN = 1 / 3, MAX = 2 / 3;
    const body = this.layout.querySelector('.body');
    const apply = (frac, save) => {
      if (frac == null) { this.layout.style.removeProperty('--map-w'); }
      else {
        frac = Math.min(MAX, Math.max(MIN, frac));
        this.layout.style.setProperty('--map-w', `${(frac * 100).toFixed(2)}%`);
        this.mapResizer.setAttribute('aria-valuenow', String(Math.round(frac * 100)));
      }
      if (save) { try { frac == null ? localStorage.removeItem('wanderer:mapWidth') : localStorage.setItem('wanderer:mapWidth', String(frac)); } catch { /* ignore */ } }
    };
    let saved = null;
    try { saved = parseFloat(localStorage.getItem('wanderer:mapWidth')); } catch { /* ignore */ }
    if (Number.isFinite(saved)) apply(saved, false);
    this.mapResizer.setAttribute('aria-valuemin', '33');
    this.mapResizer.setAttribute('aria-valuemax', '67');

    const fracAt = (x) => { const r = body.getBoundingClientRect(); return (r.right - x) / r.width; };
    this.mapResizer.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.mapResizer.setPointerCapture(e.pointerId);
      this.layout.classList.add('resizing');
      const move = (ev) => apply(fracAt(ev.clientX), false);
      const up = (ev) => {
        this.mapResizer.removeEventListener('pointermove', move);
        this.mapResizer.removeEventListener('pointerup', up);
        this.layout.classList.remove('resizing');
        apply(fracAt(ev.clientX), true);
        this.map.map.invalidateSize();
      };
      this.mapResizer.addEventListener('pointermove', move);
      this.mapResizer.addEventListener('pointerup', up);
    });
    this.mapResizer.addEventListener('dblclick', () => { apply(null, true); setTimeout(() => this.map.map.invalidateSize(), 50); });
    this.mapResizer.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const cur = this.mapWrap.getBoundingClientRect().width / body.getBoundingClientRect().width;
      apply(cur + (e.key === 'ArrowLeft' ? 0.02 : -0.02), true);
    });
  }

  // Hovering a compared stay's pin: highlight its card, and scroll the comparison sideways if
  // the card is out of view.
  hoverStay(id, on) {
    if (this.tab !== 'compare') return;
    const col = this.content.querySelector(`[data-hotel="${CSS.escape(id)}"]`);
    const card = col?.querySelector('.cmp-card, .vcard');
    if (!card) return;
    if (card.classList.contains('vcard')) { card.classList.toggle('hover-hl', on); if (on) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
    if (on === card.classList.contains('hover-hl')) return; // the pin fires mouseover again for its children
    card.classList.toggle('hover-hl', on);
    if (!on) return;
    const sc = col.closest('.cmp-scroll');
    if (!sc) return;
    // The row labels stay stuck on the left: keep the card clear of them (scroll-padding).
    sc.style.scrollPaddingLeft = `${(sc.querySelector('.cmp-label')?.getBoundingClientRect().width || 0) + 8}px`;
    const box = sc.getBoundingClientRect(), r = col.getBoundingClientRect();
    if (r.left < box.left + parseFloat(sc.style.scrollPaddingLeft) || r.right > box.right) col.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
  }

  toggleMapPane() {
    this.layout.classList.toggle('no-map');
    setTimeout(() => this.map.map.invalidateSize(), 50);
  }

  // An import waiting from a #/import/... link (see app.js).
  checkPendingImport() {
    // A card on the home page asked to show one item (place, visited place or booking).
    let rid = null;
    try { rid = sessionStorage.getItem('wanderer:reveal'); sessionStorage.removeItem('wanderer:reveal'); } catch { /* ignore */ }
    if (rid) {
      if (this.trip.reservations.some((r) => r.id === rid)) { this.setTab('res');
        // after the airports load (the list renders again then)
        setTimeout(() => {
          const el = this.content.querySelector(`[data-res~="${CSS.escape(rid)}"]`)?.firstElementChild;
          el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          el?.classList.add('flash');
          setTimeout(() => el?.classList.remove('flash'), 1600);
        }, 700); }
      else requestAnimationFrame(() => this.revealItem(rid));
    }
    let raw = null;
    try { raw = sessionStorage.getItem('hoinar:pendingImport'); sessionStorage.removeItem('hoinar:pendingImport'); } catch { /* ignore */ }
    if (!raw) return;
    const bookings = parseBookingsPayload(raw, isBookingType);
    if (bookings) { this.previewBookings(bookings.reservations); return; }
    const places = parsePlacesPayload(raw);
    if (places) { this.previewPlaces(places.items, places.to); return; }
    try { this.compare.preview(parsePayload(raw)); } catch (e) { toast(e.message, 5000); }
  }

  // What the floating "+" adds in each section (null: no button).
  fabAction() {
    const t = this.trip;
    switch (this.tab) {
      case 'res': return (anchor) => this.addReservationMenu(anchor);
      case 'places': return () => this.placeDialog({ type: 'place', name: '', address: '' }, { addTo: 'places', withClaude: true });
      case 'itinerary': {
        const day = t.days.find((d) => d.date === this.currentDay());
        return day ? () => this.placeDialog({ type: 'place', name: '', address: '' }, { addTo: day.date, withClaude: true }) : null;
      }
      case 'compare': return () => this.compare.editDialog(null);
      default: return null;
    }
  }

  fabAdd(anchor) { this.fabAction()?.(anchor); }

  toggleMobileMap() {
    this.layout.classList.remove('fab-hidden');
    const on = this.layout.classList.toggle('show-map');
    const btn = this.layout.querySelector('.mobile-toggle');
    btn.replaceChildren(icon(on ? 'list' : 'map', 18), h('span', null, on ? 'List' : 'Map'));
    btn.setAttribute('aria-label', on ? 'Show the list' : 'Show the map');
    setTimeout(() => { this.map.map.invalidateSize(); if (on) this.map.shown(); }, 50);
  }

  setMapFocus(key) {
    this.map.setFocus(key, this.trip);
    this.mapAllBtn.hidden = !key;
    this.content.querySelectorAll('.side-day').forEach((el) => el.classList.toggle('focused', el.dataset.key === key));
  }

  scrollTo(id) {
    if (id.startsWith('day-')) { this.selectDay(id.slice(4)); return; }
    const tab = { 'sec-res': 'res', 'sec-places': 'places', 'sec-visited': 'visited', 'sec-compare': 'compare', 'sec-budget': 'budget' }[id] || (id === 'sec-itinerary' || id.startsWith('day-') ? 'itinerary' : null);
    if (tab && tab !== this.tab) { this.tab = tab; this.renderContent(); }
    if (id.startsWith('sec-')) { this.scrollToTabs(); return; }
    const el = this.content.querySelector(`#${CSS.escape(id)}`);
    if (!el) return;
    if (this.layout.classList.contains('show-map')) this.toggleMobileMap();
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  revealItem(id) {
    const where = (this.trip.compare || []).some((x) => x.id === id) ? 'compare' : findItem(this.trip, id)?.day ? 'itinerary' : findItem(this.trip, id)?.visited ? 'visited' : findItem(this.trip, id) ? 'places' : null;
    if (where && where !== this.tab) {
      if (where === 'places') this.placeFilter = 'all';
      this.tab = where; this.renderContent();
    }
    if (id.startsWith('h_') || (this.trip.compare || []).some((x) => x.id === id)) {
      const hotel = this.trip.compare.find((x) => x.id === id);
      if (hotel?.group && this.compare.group && this.compare.group !== hotel.group) { this.compare.group = null; this.renderContent(); }
      if (this.collapsed.has('sec-compare')) { this.collapsed.delete('sec-compare'); this.renderContent(); }
      const col = this.content.querySelector(`[data-hotel="${CSS.escape(id)}"]`);
      if (this.layout.classList.contains('show-map')) this.toggleMobileMap();
      col?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      col?.querySelector('.cmp-card, .vcard')?.classList.add('flash-card');
      setTimeout(() => col?.querySelector('.cmp-card, .vcard')?.classList.remove('flash-card'), 1500);
      return;
    }
    const f = findItem(this.trip, id);
    if (f?.day && f.day.date !== this.day) { this.day = f.day.date; this.renderContent(); }
    if (f?.visited && this.visitedDay != null && (f.item.date || '') !== this.visitedDay) { this.visitedDay = null; this.renderContent(); }
    const el = this.content.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
    if (!el) return;
    if (this.layout.classList.contains('show-map')) this.toggleMobileMap();
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }

  // The map follows the tab: Itinerary = day pins; Bookings = stays + flight arcs; To visit = only those
  // places; Compare stays = the stays of the selected group; Budget = spending per city.
  syncMap() {
    const t = this.trip;
    if (this.tab !== 'res') this.focusFlight = null;
    if (this.tab === 'itinerary') {
      this.map.clearOverlay();
      // The map shows the selected day (once per day; "All days" stays until another day is picked).
      if (this._mapDay !== this.currentDay()) { this._mapDay = this.day; this.setMapFocus(this.day); }
      return;
    }
    if (['res', 'budget'].includes(this.tab) && !airportsReady()) return; // renderContent() runs this again once loaded
    let spec;
    if (this.tab === 'res') {
      const f = this.resFilter;
      const flights = (f === 'all' || f === 'flight') ? t.reservations.filter((r) => r.type === 'flight')
        .sort((a, b) => (a.start || '').localeCompare(b.start || ''))
        .map((r) => ({ id: r.id, title: r.flightNumber || r.title, ...flightRoute(r) })) : [];
      const hotels = (f === 'all' || f === 'hotel') ? this.bookedStays() : [];
      spec = { key: `res:${f}:${flights.map((x) => x.id)}:${hotels.map((x) => x.id)}`, flights, hotels, focusId: this.focusFlight };
    } else if (this.tab === 'places') {
      const all = this.allAreas();
      const open = all.find((a) => a.name === this.placeArea);
      // An area's page: its pins, its circle solid; "All": every pin, the areas as circles to click.
      const shown = (open ? open.places : t.places.filter(hasLL)).filter((x) => this.placeFilter === 'all' || kindOf(x) === this.placeFilter);
      const places = shown.map((x) => ({ id: x.id, name: x.name, lat: x.lat, lng: x.lng, emoji: KINDS[kindOf(x)].emoji }));
      const areas = all.map((a, i) => ({ name: a.name, lat: a.lat, lng: a.lng, radiusKm: a.radiusKm, color: DAY_COLORS[i % DAY_COLORS.length], focus: a === open }));
      spec = { key: `places:${this.placeFilter}:${open?.name || ''}:${places.map((x) => x.id)}`, places, areas, focusId: open?.name };
    } else if (this.tab === 'visited') {
      const places = (t.visited || []).filter(hasLL).filter((x) => this.visitedDay == null || (x.date || '') === this.visitedDay).map((x) => ({ id: x.id, name: x.name, lat: x.lat, lng: x.lng, emoji: KINDS[kindOf(x)].emoji }));
      spec = { key: `visited:${this.visitedDay ?? ''}:${places.map((x) => x.id)}`, places };
    } else if (this.tab === 'compare') {
      const g = this.compare.group;
      this.locateCompared(g);
      const near = this.compare.near;
      const stays = (t.compare || []).filter((x) => hasLL(x) && (!g || x.group === g) && this.compare.isNear(x)).map((x) => ({
        id: x.id, name: x.name, lat: x.lat, lng: x.lng, label: x.name, compare: true, favorite: x.favorite, approx: x.approxLocation,
        sub: x.pricePerNight != null ? `${fmtMoney(x.pricePerNight, x.currency || t.currency)}/night` : '',
      }));
      spec = { key: `compare:${g}:${near?.name || ''}:${stays.map((x) => x.id)}`, stays, areas: near ? [{ ...near, color: '#2f66f2' }] : [] };
    } else if (this.tab === 'budget') {
      const budget = this.spendingByCity();
      spec = { key: `budget:${budget.map((c) => c.city)}`, budget };
    }
    this.map.showOverlay(spec);
  }

  // Compared stays without coordinates: find them from the address (one request per second,
  // as OpenStreetMap's search asks), then store them so the map can show them.
  // The region of the trip: every place with a location, padded by ~1° (about 100 km).
  // Hotel searches are limited to it, so a "Farm Bungalow" doesn't land in England.
  tripRegion() {
    const t = this.trip;
    const pts = [...t.places, ...t.days.flatMap((d) => d.items)].filter(hasLL);
    if (!pts.length) return null;
    const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
    return { w: Math.min(...lngs) - 1, e: Math.max(...lngs) + 1, s: Math.min(...lats) - 1, n: Math.max(...lats) + 1 };
  }

  // Compared stays without coordinates (or with coordinates outside the trip's region): find
  // them from their name and area within the region, one request per second as OpenStreetMap
  // asks, then store them so the map can show them.
  async locateCompared(group) {
    if (this.locating) return;
    const R = this.tripRegion();
    const inRegion = (p) => !R || (p.lat >= R.s && p.lat <= R.n && p.lng >= R.w && p.lng <= R.e);
    const misplaced = (this.trip.compare || []).filter((x) => hasLL(x) && !inRegion(x));
    if (misplaced.length) {
      const ids = new Set(misplaced.map((x) => x.id));
      this.store.mutate((t) => { for (const y of t.compare || []) if (ids.has(y.id)) { delete y.lat; delete y.lng; } }, { soft: true });
      misplaced.forEach((x) => this.geoTried?.delete(x.id));
    }
    const todo = (this.trip.compare || []).filter((x) => !hasLL(x) && (x.address || x.name) && (!group || x.group === group) && !this.geoTried?.has(x.id));
    if (!todo.length) return;
    this.locating = true;
    this.geoTried ||= new Set();
    const box = R ? [R.w, R.n, R.e, R.s] : null;
    try {
      for (const x of todo) {
        this.geoTried.add(x.id);
        // The group usually names the place ("Krabi 5-12 Dec" → "Krabi").
        const town = (x.group || '').replace(/\s*\d.*$/, '').trim();
        const where = x.area || town;
        // The hotel itself: by name in its area, by address, by name alone.
        const queries = [...new Set([[x.name, where].filter(Boolean).join(', '), x.address, x.name].filter(Boolean))];
        let hit = null, approx = false;
        for (const q of queries) {
          hit = (await geocode(q, box, { bounded: !!box }).catch(() => [])).find(inRegion);
          await new Promise((r) => setTimeout(r, 1100));
          if (hit) break;
        }
        // Not on the map: the middle of your own places in that area (an area's official centre
        // can be in the sea, as Ao Nang's is), else the area from the map. Marked approximate.
        if (!hit && where) {
          approx = true;
          const word = foldText(where.split(',')[0]);
          const mine = [...this.trip.places, ...this.trip.days.flatMap((d) => d.items)]
            .filter((p) => hasLL(p) && word && foldText(`${p.address || ''} ${p.name}`).includes(word));
          if (mine.length) hit = { lat: mine.reduce((s, p) => s + p.lat, 0) / mine.length, lng: mine.reduce((s, p) => s + p.lng, 0) / mine.length };
          else {
            hit = (await geocode(where, box, { bounded: !!box }).catch(() => [])).find(inRegion);
            await new Promise((r) => setTimeout(r, 1100));
          }
        }
        if (hit) this.store.mutate((t) => { const y = t.compare.find((z) => z.id === x.id); if (y) { y.lat = +hit.lat.toFixed(5); y.lng = +hit.lng.toFixed(5); if (approx) y.approxLocation = true; else delete y.approxLocation; } }, { soft: true });
      }
    } finally {
      this.locating = false;
      if (this.tab === 'compare') this.syncMap();
    }
  }

  // Booked stays with a location: the accommodation places in the itinerary, matched to hotel bookings.
  lodgingPlaces() {
    return this.trip.days.flatMap((d) => d.items).filter((it) => hasLL(it) && (it.category === 'lodging' || it.kind === 'hotel'));
  }

  // The stays around a day: `from` is where you woke up (slept there the night before), `to` where
  // you sleep that night. Each day starts and ends at them on its own (no stop to add): a day with
  // nothing planned still shows the hotel, and the legs to and from it carry a transport. A stay
  // already first / last on the day (the check-in day's own hotel stop) isn't repeated.
  dayEnds(day) {
    const stays = this.lodgingPlaces().filter((s) => s.checkIn && s.checkOut);
    const from = stays.find((s) => s.checkIn < day.date && day.date <= s.checkOut) || null;
    const to = stays.find((s) => s.checkIn <= day.date && day.date < s.checkOut) || null;
    const pts = day.items.filter(hasLL);
    return { start: from && pts[0]?.id !== from.id ? from : null, end: to && pts.at(-1)?.id !== to.id ? to : null, pts };
  }

  // Every leg of a day, the stays at its ends included: [{ a, b, mode }].
  dayLegs(day) {
    const { start, end, pts } = this.dayEnds(day);
    const chain = [start, ...pts].filter(Boolean);
    const legs = [];
    for (let i = 1; i < chain.length; i++) legs.push({ a: chain[i - 1], b: chain[i], mode: chain[i].travelMode || defaultMode(chain[i - 1], chain[i]) });
    const last = chain.at(-1);
    if (end && last && last.id !== end.id) legs.push({ a: last, b: end, mode: day.returnMode || defaultMode(last, end) });
    return legs;
  }

  // The day's points in order, from the stay it starts at to the one it ends at.
  dayRoute(day) {
    const legs = this.dayLegs(day);
    return legs.length ? [legs[0].a, ...legs.map((l) => l.b)] : day.items.filter(hasLL);
  }

  bookedStays() {
    const norm = (s) => (s || '').toLowerCase().replace(/\s*\(.*\)\s*$/, '').trim();
    const lodging = this.lodgingPlaces();
    const short = (d) => (d ? fmtDM(d.slice(0, 10)) : '');
    const out = [], used = new Set();
    for (const r of this.trip.reservations.filter((x) => x.type === 'hotel')) {
      const name = norm(r.title);
      const p = lodging.find((it) => !used.has(it.id) && (norm(it.name).startsWith(name.slice(0, 12)) || name.startsWith(norm(it.name).slice(0, 12))));
      if (!p) continue;
      used.add(p.id);
      out.push({ id: r.id, name: r.title, label: p.name, lat: p.lat, lng: p.lng, place: p, sub: [short(r.start), short(r.end)].filter(Boolean).join(' – ') });
    }
    return out;
  }

  // What a booking card shows: picture (photo, aircraft or emoji), title, a short line and the price.
  // Stays fall back to the matching accommodation place in the itinerary for photo and price.
  resInfo(r) {
    const T = RES_TYPES[r.type] || RES_TYPES.other;
    const time = (x) => (x && x.length > 10 ? x.slice(11, 16) : '');
    const cur = r.currency || this.cur;
    const price = r.cost != null ? fmtMoney(r.cost, cur) : '';
    if (r.type === 'flight') {
      const { from, to } = flightRoute(r);
      const place = (c) => (airport(c)?.city ? `${airport(c).city} (${c})` : c);
      const t1 = time(r.start), t2 = time(r.end);
      const plus = r.start && r.end ? Math.round((Date.parse(r.end.slice(0, 10)) - Date.parse(r.start.slice(0, 10))) / 864e5) : 0;
      const number = r.flightNumber || (r.title || '').match(/^[A-Z0-9]{2}\s?\d{1,4}/)?.[0] || '';
      return { img: aircraftUrl(r) || logoUrl(airlineCode(r)), contain: true, emoji: '✈️', tint: '#3d6fe0',
        title: from && to ? `${place(from)} → ${place(to)}` : (r.title || number || 'Flight'),
        sub: [r.start ? fmtRange(r.start) : 'No date yet', t1 && t2 ? `${t1} → ${t2}${plus > 0 ? ` (+${plus})` : ''}` : t1, number].filter(Boolean).join(' · '), price };
    }
    if (r.type === 'hotel') {
      const b = this.bookedStays().find((x) => x.id === r.id);
      const pl = b?.place || {};
      const cityM = (r.title || '').match(/\(([^)]+)\)\s*$/);
      let city = cityM?.[1] || '';
      if (!city && hasLL(pl) && airportsReady()) {
        let best = null, bd = Infinity;
        for (const ap of airportsList()) { const d = haversine(pl, ap); if (d < bd) { bd = d; best = ap; } }
        if (best && bd < 120000) city = best.city;
      }
      const n = r.start && r.end ? Math.round((Date.parse(r.end.slice(0, 10)) - Date.parse(r.start.slice(0, 10))) / 864e5) : 0;
      const cost = r.cost ?? pl.cost;
      return { img: r.image || pl.image, emoji: '🏨', tint: '#3d6fe0', title: (r.title || 'Stay').replace(/\s*\([^)]*\)\s*$/, ''),
        sub: [city, r.start && fmtRange(r.start, r.end), n && `${n} ${n === 1 ? 'night' : 'nights'}`].filter(Boolean).join(' · ') || 'No dates yet',
        price: cost != null ? fmtMoney(cost, r.cost != null ? cur : this.cur) : '' };
    }
    if (r.type === 'rental') {
      const V = VEHICLE_TYPES[vehicleOf(r)];
      const n = rentalDays(r);
      return { img: r.image, contain: /^assets\/vehicles\//.test(r.image || ''), emoji: V.emoji, tint: '#1f9d84', title: r.vehicle || r.title || V.label,
        sub: [r.city || r.company, r.start ? fmtRange(r.start, r.end) : 'No dates yet', n && `${n} ${n === 1 ? 'day' : 'days'}`].filter(Boolean).join(' · '), price };
    }
    const moving = ['train', 'bus', 'boat'].includes(r.type);
    const t1 = time(r.start), t2 = time(r.end);
    const when = t1 && t2 ? `${t1} → ${t2}` : t1 ? `${moving ? 'Departs' : 'Starts'} ${t1}` : t2 ? `${moving ? 'Arrives' : 'Ends'} ${t2}` : '';
    const sameDay = !r.end || r.end.slice(0, 10) === r.start?.slice(0, 10);
    return { img: r.image || DEFAULT_IMAGES[r.type], contain: moving && !r.image, emoji: T.emoji, tint: '#e0782f', title: r.title || T.label,
      sub: [r.start ? fmtRange(r.start, sameDay ? null : r.end) : 'No date yet', when].filter(Boolean).join(' · '), price };
  }

  // A booking (or connecting flights) as a compact card; a tap opens resSheet().
  resCard(info, onOpen) {
    const ph = () => h('span', { class: 'vtile', style: `--k:${info.tint}`, 'aria-hidden': 'true' }, info.emoji);
    return h('button', { type: 'button', class: 'vcard', onclick: onOpen },
      info.img ? h('span', { class: `vtile photo${info.contain ? ' contain' : ''}`, style: `--k:${info.tint}` }, h('img', { src: imgSrc(info.img), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.parentNode.replaceWith(ph()) })) : ph(),
      h('span', { class: 'vcard-main' }, h('span', { class: 'vcard-title' }, info.title), info.sub && h('span', { class: 'vcard-sub' }, info.sub)),
      info.price ? h('span', { class: 'vcard-cost' }, info.price) : null,
      h('span', { class: 'vcard-chev', 'aria-hidden': 'true' }, icon('right', 18)));
  }

  // Details of a booking in a sheet: the picture, title, summary line, then the details (flights:
  // the legs on a timeline), and the booking link. ⋯ has Edit, Map, Copy code, Duplicate, Delete.
  resSheet(r, legs = null) {
    const info = legs ? this.groupInfo(legs) : this.resInfo(r);
    const flight = r.type === 'flight';
    let dlg = null;
    const more = h('button', { type: 'button', class: 'icon-btn dialog-x sheet-more', title: 'Options', 'aria-label': 'Options', onclick: (ev) => {
      const at = fixedAnchor(ev.currentTarget);
      dlg?.querySelector('.dialog-x')?.click(); this.resMenu(at, r);
    } }, icon('more', 20));
    const hero = info.img
      ? h('div', { class: `rsheet-hero${info.contain ? ' contain' : ''}`, style: `--k:${info.tint}` }, h('img', { src: imgSrc(info.img), alt: '', referrerpolicy: 'no-referrer' }))
      : h('span', { class: 'vtile big', style: `--k:${info.tint}`, 'aria-hidden': 'true' }, info.emoji);
    const link = (legs || [r]).find((l) => l.url)?.url;
    const body = h('div', { class: 'vsheet' }, hero,
      h('h2', { class: 'vsheet-title' }, info.title),
      h('p', { class: 'vsheet-sub' }, [info.sub, info.price].filter(Boolean).join(' · ')),
      flight ? h('div', { class: 'rsheet-flight' }, this.flightDetails(legs || [r], (l, at) => { dlg?.querySelector('.dialog-x')?.click(); this.resMenu(at, l); })) : this.resRows(r),
      !flight && link && h('a', { class: 'btn primary vsheet-cta', href: link, target: '_blank', rel: 'noopener' }, icon('external', 18), 'Open the booking'));
    dlg = openDialog({ title: '', body, actions: [], headExtra: more });
    dlg.classList.add('vsheet-dialog');
    // The map shows this booking meanwhile: the flight arcs, or the stay's pin.
    if (flight) { this.focusFlight = (legs || [r]).map((l) => l.id).join(','); this.syncMap(); }
    else this.map.highlight(r.id, true);
    dlg.addEventListener('close', () => { if (flight) { this.focusFlight = null; this.syncMap(); } else this.map.highlight(r.id, false); });
  }

  // The filled-in details of a booking, as labelled rows with icons.
  resRows(r) {
    const cur = r.currency || this.cur;
    const rows = [];
    const row = (ic, label, ...value) => { if (value[0] == null || value[0] === '' || value[0] === false) return; rows.push(h('div', { class: 'vsheet-row' }, h('span', { class: 'vsheet-ic' }, icon(ic, 20)), h('div', null, h('strong', null, label), h('div', null, ...value)))); };
    const copyBtn = (text) => h('button', { class: 'icon-btn rd-copy', type: 'button', title: 'Copy', 'aria-label': 'Copy', onclick: () => copyText(text, 'Copied.') }, icon('copy', 15));
    row('ticket', 'Booking code', r.confirmation, r.confirmation && copyBtn(r.confirmation));
    if (r.type === 'hotel') {
      const pl = this.bookedStays().find((x) => x.id === r.id)?.place || {};
      row('tag', 'Platform', r.platform || pl.platform);
      row('bed', 'Room', r.room);
      row('pin', 'Address', pl.address);
    }
    if (r.type === 'rental') {
      row('tag', 'Company', [r.company, r.city].filter(Boolean).join(' · '));
      if (r.deposit != null) row('wallet', 'Deposit', `${fmtMoney(r.deposit, cur)}${r.depositType ? ` (${r.depositType})` : ''}`);
      else row('wallet', 'Deposit', r.depositType);
      if (Number.isInteger(r.rating)) row('check', 'Rating', h('span', { class: 'rd-stars' }, stars(r.rating)));
      const n = rentalDays(r);
      if (r.cost != null && n > 1) row('wallet', 'Per day', fmtMoney(r.cost / n, cur));
    }
    if (r.type === 'hotel' && r.cost != null && r.start && r.end) {
      const n = Math.round((Date.parse(r.end.slice(0, 10)) - Date.parse(r.start.slice(0, 10))) / 864e5);
      if (n > 1) row('wallet', 'Per night', fmtMoney(r.cost / n, cur));
    }
    row('wallet', 'Price note', r.priceNote);
    row('note', 'Notes', r.notes);
    return rows.length ? h('div', { class: 'vsheet-rows' }, rows) : null;
  }

  // Connecting flights as one booking: route from the first departure to the last arrival.
  groupInfo(legs) {
    const first = legs[0], last = legs[legs.length - 1];
    const R1 = flightRoute(first), R2 = flightRoute(last);
    const place = (c) => (airport(c)?.city ? `${airport(c).city} (${c})` : c || '?');
    const time = (x) => (x && x.length > 10 ? x.slice(11, 16) : '');
    const t1 = time(first.start), t2 = time(last.end);
    const plus = first.start && last.end ? Math.round((Date.parse(last.end.slice(0, 10)) - Date.parse(first.start.slice(0, 10))) / 864e5) : 0;
    const vias = legs.slice(0, -1).map((l) => airport(flightRoute(l).to)?.city || flightRoute(l).to);
    const sums = new Map();
    for (const l of legs) if (l.cost != null) { const c = l.currency || this.cur; sums.set(c, (sums.get(c) || 0) + l.cost); }
    const longest = [...legs].sort((a, b) => (durationMin(b) || 0) - (durationMin(a) || 0))[0];
    return { img: aircraftUrl(longest) || legs.map(aircraftUrl).find(Boolean) || logoUrl(airlineCode(first)), contain: true, emoji: '✈️', tint: '#3d6fe0',
      title: `${place(R1.from)} → ${place(R2.to)}`,
      sub: [first.start ? fmtRange(first.start) : 'No date yet', t1 && t2 ? `${t1} → ${t2}${plus > 0 ? ` (+${plus})` : ''}` : '', `${vias.length} ${vias.length === 1 ? 'stop' : 'stops'}`].filter(Boolean).join(' · '),
      price: [...sums].map(([c, v]) => fmtMoney(v, c)).join(' + ') };
  }

  // Spending per city: each day's costs go to the city of the stay you were in that night
  // (day trips count for the base city); hotel bookings go to their own city. Only the trip's
  // currency is added up; other currencies are listed apart, like in the budget.
  spendingByCity() {
    const t = this.trip;
    const stays = this.lodgingPlaces().filter((it) => it.checkIn && it.checkOut);
    if (!stays.length) return [];
    const cityOf = (p) => {
      if (p._city) return p._city;
      let best = null, bd = Infinity;
      for (const a of airportsList()) { const dd = haversine(p, a); if (dd < bd) { bd = dd; best = a; } }
      return best && bd < 120000 ? best.city : p.name;
    };
    const stayOn = (date) => stays.find((s) => s.checkIn <= date && date < s.checkOut) || stays.find((s) => s.checkOut === date);
    const cities = new Map();
    const bucket = (stay) => {
      const city = cityOf(stay);
      if (!cities.has(city)) cities.set(city, { city, total: 0, foreign: {}, items: 0, nights: 0, pts: [] });
      const c = cities.get(city);
      if (!c.pts.includes(stay)) c.pts.push(stay);
      return c;
    };
    for (const s of stays) bucket(s).nights += Math.max(0, Math.round((Date.parse(s.checkOut) - Date.parse(s.checkIn)) / 864e5));
    for (const d of t.days) {
      const s = stayOn(d.date);
      if (!s) continue;
      for (const it of d.items) if (it.cost) { const c = bucket(s); c.total += it.cost; c.items++; }
    }
    const booked = this.bookedStays();
    for (const r of t.reservations) {
      if (!r.cost) continue;
      let s = null;
      if (r.type === 'hotel') {
        const b = booked.find((x) => x.id === r.id);
        s = b && stays.reduce((best, x) => (haversine(x, b) < haversine(best, b) ? x : best), stays[0]);
      } else if (r.type !== 'flight' && r.start) s = stayOn(r.start.slice(0, 10));
      if (!s) continue;
      const c = bucket(s);
      if (r.currency && r.currency !== t.currency) c.foreign[r.currency] = (c.foreign[r.currency] || 0) + r.cost;
      else c.total += r.cost;
      c.items++;
    }
    const compact = new Intl.NumberFormat('en-GB', { notation: 'compact', maximumFractionDigits: 1 });
    return [...cities.values()].filter((c) => c.total || Object.keys(c.foreign).length).map((c) => ({
      city: c.city,
      lat: c.pts.reduce((a, p) => a + p.lat, 0) / c.pts.length,
      lng: c.pts.reduce((a, p) => a + p.lng, 0) / c.pts.length,
      total: c.total,
      short: compact.format(c.total),
      amount: fmtMoney(c.total, t.currency),
      extra: Object.entries(c.foreign).map(([cur, v]) => `+ ${fmtMoney(v, cur)}`).join(', '),
      detail: `${c.nights} ${c.nights === 1 ? 'night' : 'nights'} · ${c.items} ${c.items === 1 ? 'cost' : 'costs'}`,
    }));
  }

  // ---------------- Day strip ----------------
  // Compact calendar column shown inside the Itinerary and To visit tabs: one square per
  // day (weekday above, date below), the month name once above each month. In "To visit"
  // only today and later days are listed, since those are where a place can be dropped.
  renderDayStrip({ futureOnly = false } = {}) {
    const t = this.trip;
    const days = t.days.map((d, i) => ({ d, i })).filter(({ d }) => !futureOnly || !isPastDay(d.date));
    const today = todayISO();
    const strip = h('aside', { class: 'day-strip', 'aria-label': futureOnly ? 'Upcoming days' : 'Trip days' });
    if (!days.length) {
      strip.append(h('p', { class: 'side-hint' }, futureOnly ? 'No upcoming days left.' : 'No days.'));
      return strip;
    }
    let month = '', year = '';
    for (const { d, i } of days) {
      const dt = parseDate(d.date);
      const m = MONTH.format(dt), y = String(dt.getUTCFullYear());
      if (m !== month) {
        strip.append(h('div', { class: 'ds-month', title: new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(dt) }, m, y !== year ? h('span', null, y) : null));
        month = m; year = y;
      }
      const names = d.items.filter((x) => x.type !== 'note').map((x) => x.name).filter(Boolean);
      const color = DAY_COLORS[i % DAY_COLORS.length];
      strip.append(h('button', {
        class: `side-day${d.date === this.currentDay() ? ' focused' : ''}${d.date < today ? ' past' : ''}${d.date === today ? ' today' : ''}`,
        'data-key': d.date,
        title: [fmtLong(d.date), d.subtitle, names.length ? names.join(' • ') : 'Nothing planned'].filter(Boolean).join('\n'),
        style: `--c:${color}`,
        onclick: () => this.selectDay(d.date),
      },
      h('span', { class: 'ds-wd' }, WEEKDAY.format(dt).replace('.', '')),
      h('span', { class: 'ds-num' }, dt.getUTCDate()),
      h('span', { class: `ds-bar${names.length ? ' on' : ''}` })));
    }
    // The month of the first day in view, above the strip (updated while it scrolls).
    const label = h('div', { class: 'ds-label' });
    const LONG = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    strip.updateMonth = (initial = false) => {
      const first = (initial && strip.querySelector('.side-day.focused'))
        || [...strip.querySelectorAll('.side-day')].find((b) => b.offsetLeft + b.offsetWidth / 2 >= strip.scrollLeft) || strip.querySelector('.side-day');
      if (first) label.textContent = LONG.format(parseDate(first.dataset.key));
    };
    // Until the strip is scrolled by hand, the label shows the selected day's month.
    for (const ev of ['touchstart', 'wheel', 'pointerdown']) strip.addEventListener(ev, () => { strip.byUser = true; }, { passive: true });
    strip.addEventListener('scroll', () => strip.updateMonth(!strip.byUser), { passive: true });
    return h('div', { class: 'ds-wrap' }, label, strip);
  }

  // ---------------- Content ----------------
  renderContent() {
    const scroll = this.content.scrollTop;
    this.sortables?.forEach((s) => s.destroy());
    this.content.replaceChildren(
      this.renderHero(),
      h('div', { class: 'tab-panel', role: 'tabpanel', 'aria-label': this.tabs().find((x) => x.key === this.tab)?.label }, this.renderPanel()),
      h('div', { class: 'content-end' }),
    );
    this.content.scrollTop = scroll;
    this.renderTabs();
    // Flight cards and arcs need the airport list (city names, coordinates): load it once, then redraw.
    if (['res', 'budget'].includes(this.tab) && !airportsReady()) {
      loadAirports().then(() => { if (['res', 'budget'].includes(this.tab)) this.renderContent(); });
    }
    this.syncMap();
    // Keep the day strip where it was across re-renders; the first time, bring today into view.
    const strip = this.content.querySelector('.day-strip');
    if (strip) {
      const key = this.tab;
      if (this.stripScroll?.key === key) { strip.scrollTop = this.stripScroll.top; strip.scrollLeft = this.stripScroll.left; }
      else {
        const target = strip.querySelector('.side-day.today') || strip.querySelector('.side-day:not(.past)');
        if (target) { strip.scrollTop = target.offsetTop - 60; strip.scrollLeft = target.offsetLeft - 60; }
      }
      strip.addEventListener('scroll', () => { this.stripScroll = { key, top: strip.scrollTop, left: strip.scrollLeft }; }, { passive: true });
      strip.updateMonth?.(true);
    }
    this.content.querySelectorAll('textarea').forEach(autosize);
    this.initSortables();
  }

  edit(id, patch, key, soft = true) {
    this.store.mutate((t) => { const f = findItem(t, id); if (f) Object.assign(f.item, patch); }, { soft, coalesce: soft ? `${id}:${key}` : null });
  }

  setTrip(patch, key, soft = true) {
    this.store.mutate((t) => Object.assign(t, patch), { soft, coalesce: soft ? `trip:${key}` : null });
  }

  tabs() {
    return [
      { key: 'res', label: 'Bookings', icon: 'ticket', emoji: '🎫' },
      { key: 'places', label: 'To visit', icon: 'pin', emoji: '📍' },
      { key: 'itinerary', label: 'Itinerary', icon: 'calendar', emoji: '🗓️' },
      { key: 'compare', label: 'Compare stays', short: 'Stays', icon: 'bed', emoji: '🏨' },
      { key: 'budget', label: 'Budget', icon: 'wallet', emoji: '💰' },
    ];
  }

  setTab(key, { scroll = true } = {}) {
    if (this.tab === key) return;
    this.tab = key;
    this.layout?.classList.remove('fab-hidden');
    this.renderContent();
    if (scroll) this.content.scrollTop = 0;
  }

  // Keep the section's start in view (used when jumping to a section).
  scrollToTabs() { this.content.scrollTop = 0; }

  // The trip's menu: a vertical rail of icons on the left; the name appears on hover.
  // Section menu. Desktop: a vertical icon rail with labels on hover. Phones: a floating bar where
  // the current section shows its label; sections that don't fit move into the ☰ menu at the end.
  renderTabs() {
    const tabs = this.tabs();
    const btns = tabs.map((tb) => h('button', {
      class: `rail-btn${this.tab === tb.key ? ' on' : ''}`, 'aria-label': tb.label, 'aria-current': this.tab === tb.key ? 'page' : null,
      'data-key': tb.key, onclick: () => this.setTab(tb.key),
    }, icon(tb.icon, 22), h('span', { class: 'rail-label' }, tb.short || tb.label), h('span', { class: 'rail-tip', role: 'tooltip' }, tb.label)));
    const more = h('button', {
      class: 'rail-btn rail-more', 'aria-label': 'More sections', hidden: true,
      onclick: (e) => openMenu(e.currentTarget, tabs.filter((tb) => btns.find((b) => b.dataset.key === tb.key).hidden)
        .map((tb) => ({ label: tb.label, short: tb.short, icon: tb.icon, emoji: tb.emoji, onClick: () => this.setTab(tb.key) })), { grid: true }),
    }, icon('menu', 22), h('span', { class: 'rail-label' }, 'More'));
    this.rail.replaceChildren(...btns, more);
    this.layout?.classList.toggle('no-add', !this.fabAction());
    this.layout?.classList.toggle('on-itinerary', this.tab === 'itinerary');
    this.fitRail();
    requestAnimationFrame(() => this.fitRail()); // once the bar is laid out
    document.fonts?.ready.then(() => this.fitRail()); // labels change width once Figtree loads
    for (const el of [this.rail, this.layout?.querySelector('.fab-add'), this.layout?.querySelector('.mobile-toggle')]) glassGlare(el);
    if (!this._railResize) { this._railResize = () => this.fitRail(); window.addEventListener('resize', this._railResize); }
  }

  fitRail() {
    const btns = [...this.rail.querySelectorAll('.rail-btn:not(.rail-more)')];
    const more = this.rail.querySelector('.rail-more');
    btns.forEach((b) => { b.hidden = false; });
    more.hidden = true;
    if (getComputedStyle(this.rail).flexDirection !== 'row') return; // desktop rail: everything fits
    const fits = () => this.rail.scrollWidth <= this.rail.clientWidth + 1;
    if (fits()) return;
    more.hidden = false;
    // Hide sections from the end (never the current one) until the bar fits.
    for (const b of [...btns].reverse()) {
      if (fits()) break;
      if (!b.classList.contains('on')) b.hidden = true;
    }
  }

  editNotes() {
    const ta = h('textarea', { class: 'notes-area', rows: 8, value: this.trip.notes || '', placeholder: 'Ideas, tips, packing lists… Shown at the top of the trip.' });
    openDialog({
      title: 'Trip note', wide: true, body: ta,
      actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: () => { this.setTrip({ notes: ta.value.trim() }, 'notes', false); } }],
    });
    setTimeout(() => { autosize(ta); ta.focus(); }, 50);
  }

  renderHero() {
    const t = this.trip;
    return h('section', { class: `hero${t.notes ? '' : ' empty'}`, id: 'sec-overview' },
      t.notes && h('div', { class: 'trip-desc', title: 'Click to edit the note', onclick: () => this.editNotes() }, t.notes));
  }

  // Trip dates, from the ⋯ menu.
  editDates() {
    const t = this.trip;
    const a = h('input', { type: 'date', value: t.startDate || '' });
    const b = h('input', { type: 'date', value: t.endDate || '' });
    const info = h('p', { class: 'hint' });
    const show = () => {
      const n = a.value && b.value && b.value >= a.value ? (Date.parse(b.value) - Date.parse(a.value)) / 864e5 + 1 : 0;
      info.textContent = n ? `${n} ${n === 1 ? 'day' : 'days'}` : '';
    };
    a.addEventListener('input', show); b.addEventListener('input', show); show();
    openDialog({
      title: 'Trip dates',
      body: h('div', { class: 'form' },
        h('div', { class: 'row2' }, h('label', { class: 'field' }, h('span', null, 'Start'), a), h('label', { class: 'field' }, h('span', null, 'End'), b)),
        info),
      actions: [{ label: 'Cancel' }, {
        label: 'Save', primary: true,
        onClick: () => {
          if (a.value === t.startDate && b.value === t.endDate) return true;
          this.setDates(a.value, b.value);
          return this.trip.startDate === a.value && this.trip.endDate === b.value ? true : false;
        },
      }],
    });
  }

  setDates(a, b) {
    const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && s >= '1950-01-01' && s <= '2150-12-31';
    const bad = (msg) => { toast(msg); };
    if (!ok(a) || !ok(b)) return bad('Invalid date. Type the full year (e.g. 2027).');
    if (a > b) return bad('The end date must be after the start date.');
    const n = (Date.parse(b) - Date.parse(a)) / 864e5 + 1;
    if (n > 366) return bad('A trip can have at most 366 days.');
    if (n > 120 && !confirm(`The trip will have ${n} days. Continue?`)) { this.renderContent(); return; }
    const lost = this.trip.days.filter((d) => (d.date < a || d.date > b) && d.items.length).length;
    if (lost && !confirm(`${lost} ${lost === 1 ? 'day with places falls' : 'days with places fall'} outside the new dates. Their places will be moved to “To visit”. Continue?`)) { this.renderContent(); return; }
    this.store.mutate((t) => { t.startDate = a; t.endDate = b; normalizeTrip(t); });
  }

  // Each section lives in its own tab, so the tab is its title; only the actions remain.
  section(id, title, body, { actions = null } = {}) {
    return h('section', { class: 'sec', id, 'aria-label': title },
      h('div', { class: 'sec-head' }, h('h2', null, title), actions),
      body);
  }

  renderPanel() {
    switch (this.tab) {
      case 'res': return this.section('sec-res', 'Bookings', this.renderReservations(), {
        actions: h('button', { class: 'btn small desk-only', onclick: (e) => this.addReservationMenu(e.currentTarget) }, icon('plus', 16), 'Add'),
      });
      case 'places': return h('div', { class: 'tab-split' }, h('div', { class: 'tab-main' }, this.section('sec-places', 'To visit', this.renderPlaces(), {
        actions: h('button', { class: 'btn small desk-only', onclick: () => this.fabAdd() }, icon('plus', 16), 'Add'),
      })));
      case 'compare': return this.compare.render();
      case 'budget': return this.renderBudget();
      default: return h('div', { class: 'tab-split' }, this.renderDayStrip(), h('div', { class: 'tab-main' }, this.renderItinerary()));
    }
  }

  // Places you've been to, newest first, grouped by the day of the visit.
  // Swipe left / right on a page: step(1) / step(-1). Passive listeners, so scrolling stays smooth.
  swipePages(el, step) {
    let x0 = null, y0 = 0;
    el.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || e.target.closest('.kind-tabs, .area-tabs, .day-strip, input, textarea, select')) { x0 = null; return; }
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (x0 == null || this.dragFrom) { x0 = null; return; }
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.6) step(dx < 0 ? 1 : -1);
    }, { passive: true });
    return el;
  }

  // A place in a list (To visit, a day, Visited): kind tile (or its first photo), name, a short
  // line (kind, time, length of the visit or of the stay…), cost. A tap opens placeSheet().
  placeCard(it, key, num = null) {
    const k = kindOf(it);
    let sub;
    if (it.category === 'lodging') {
      const n = nightsOf(it);
      sub = ['Stay', (it.checkIn || it.checkOut) && [it.checkIn && fmtDM(it.checkIn), it.checkOut && fmtDM(it.checkOut)].filter(Boolean).join(' – '), n && `${n} ${n === 1 ? 'night' : 'nights'}`].filter(Boolean).join(' · ');
    } else if (it.visited) sub = [kindName(it), it.time, it.rating && '★'.repeat(it.rating)].filter(Boolean).join(' · ');
    else sub = [kindName(it), it.time, it.duration && `⏱ ${fmtDuration(it.duration * 60)}`].filter(Boolean).join(' · ');
    // A day that has begun: a stop is done (✓) or, once the day is over, missed (dashed, faded).
    const day = /^\d{4}-/.test(key) ? key : null;
    const state = day && day <= todayISO() ? (it.visited ? 'done' : day < todayISO() ? 'missed' : '') : '';
    return h('button', { type: 'button', class: `vcard${state ? ` is-${state}` : ''}`, onclick: () => this.placeSheet(it.id, key),
      onmouseenter: () => this.map.highlight(it.id, true), onmouseleave: () => this.map.highlight(it.id, false) },
    it.photos?.length ? h('span', { class: 'vtile photo' }, h('img', { src: imgSrc(it.photos[0]), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }))
      : h('span', { class: 'vtile', style: `--k:${KIND_TINT[k] || 'var(--color-primary)'}`, 'aria-hidden': 'true' }, KINDS[k].emoji),
    // The stop's number (same as on the map), small on the tile; phones show it here instead of the pin.
    num != null && num !== '' && h('span', { class: 'vtile-num', 'aria-label': `Stop ${num}` }, num),
    it.visited && h('span', { class: 'vtile-done', title: 'Visited', 'aria-label': 'Visited' }, icon('check', 14)),
    h('span', { class: 'vcard-main' }, h('span', { class: 'vcard-title' }, it.name || 'No name', accessBadge(it)), sub && h('span', { class: 'vcard-sub' }, sub)),
    // A day's stops leave the price to the sheet and the day total.
    it.cost && num == null ? h('span', { class: 'vcard-cost' }, fmtMoney(it.cost, this.cur)) : null,
    h('span', { class: 'vcard-chev', 'aria-hidden': 'true' }, icon('right', 18)));
  }


  // Details of a place in a sheet: photos (or the kind tile), name, a summary line, the fields that
  // are filled in, and Open in Google Maps. ⋯ has Edit, Move, Delete…
  placeSheet(id, key = 'visited') {
    const it = findItem(this.trip, id)?.item;
    if (!it) return;
    const k = kindOf(it);
    let dlg = null;
    const close = () => dlg?.querySelector('.dialog-x')?.click();
    const more = h('button', { type: 'button', class: 'icon-btn dialog-x sheet-more', title: 'Options', 'aria-label': 'Options', onclick: (ev) => {
      const at = fixedAnchor(ev.currentTarget);
      close(); this.itemMenu(at, it, key);
    } }, icon('more', 20));
    const money = it.cost ? [fmtMoney(it.cost, this.cur), CATEGORIES[it.category]].filter(Boolean).join(' · ') : null;
    const row = (ic, label, ...value) => value[0] ? h('div', { class: 'vsheet-row' }, h('span', { class: 'vsheet-ic' }, typeof ic === 'string' ? icon(ic, 20) : ic), h('div', null, h('strong', null, label), h('div', null, ...value))) : null;
    let host = '';
    if (it.url) { host = it.url; try { host = new URL(it.url).hostname.replace(/^www\./, ''); } catch { /* keep */ } }
    const rows = [
      row('pin', 'Address', it.address),
      row('note', 'Notes', it.notes),
      ACCESS[it.access] && row(h('span', { class: 'pd-emoji' }, ACCESS[it.access].emoji), 'Getting there', ACCESS[it.access].hint),
      host && row('link', 'Link', h('a', { href: it.url, target: '_blank', rel: 'noopener' }, host)),
    ].filter(Boolean);
    // Directions: from the stop before it on the same day (with that leg's travel mode), else from here.
    let dirs = null;
    const f = findItem(this.trip, it.id);
    // To visit: "Plan for a day" (a calendar of the trip's days) takes the place of Directions.
    const plan = key === 'places' && this.trip.days.length > 0;
    // A stop on a day that has begun: mark it visited, or send it back to To visit ("Didn't go").
    const begun = !!f?.day && f.day.date <= todayISO();
    if (hasLL(it) && !plan) {
      const prev = f?.day ? f.day.items.slice(0, f.index).filter(hasLL).at(-1) : null;
      if (prev) { const mode = it.travelMode || defaultMode(prev, it); dirs = { url: directionsUrl(prev, it, mode), label: 'Directions', from: `from ${prev.name || 'the previous stop'}` }; }
      else dirs = { url: `https://www.google.com/maps/dir/?api=1&destination=${it.lat},${it.lng}`, label: 'Directions' };
    }
    const body = h('div', { class: 'vsheet' },
      it.photos?.length
        ? h('div', { class: 'vsheet-photos' }, it.photos.map((src, i) => h('button', { type: 'button', onclick: () => this.viewPhotos(it, i), 'aria-label': 'View photo' }, h('img', { src: imgSrc(src), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }))))
        : h('span', { class: 'vtile big', style: `--k:${KIND_TINT[k] || 'var(--color-primary)'}`, 'aria-hidden': 'true' }, KINDS[k].emoji),
      h('h2', { class: 'vsheet-title' }, it.name || 'No name'),
      h('p', { class: 'vsheet-sub' }, (it.category === 'lodging'
        ? ['Stay', (it.checkIn || it.checkOut) && [it.checkIn && fmtDM(it.checkIn), it.checkOut && fmtDM(it.checkOut)].filter(Boolean).join(' – '), nightsOf(it) && `${nightsOf(it)} nights`, it.platform, money]
        : [kindName(it), it.time, !it.visited && it.duration && `⏱ ${fmtDuration(it.duration * 60)} visit`, money]).filter(Boolean).join(' · ')),
      it.rating ? h('p', { class: 'vsheet-stars', 'aria-label': `${it.rating} of 5` }, '★'.repeat(it.rating), h('span', null, '★'.repeat(5 - it.rating))) : null,
      rows.length ? h('div', { class: 'vsheet-rows' }, rows) : null,
      begun && h('div', { class: 'visit-actions' },
        it.visited
          ? [h('button', { type: 'button', class: 'btn vsheet-cta visited-on', onclick: () => { close(); this.setVisited(it.id, false); } }, icon('check', 18), 'Visited'),
            h('button', { type: 'button', class: 'btn vsheet-cta secondary', onclick: () => { close(); this.editPlace(it.id); } }, icon('edit', 18), 'Notes, rating & photos')]
          : [h('button', { type: 'button', class: 'btn primary vsheet-cta', onclick: () => { close(); this.setVisited(it.id, true); } }, icon('check', 18), 'Mark as visited'),
            h('button', { type: 'button', class: 'btn vsheet-cta secondary', onclick: () => { close(); this.moveTo(it.id, 'places', f.day.date); toast(`“${it.name}” is back in To visit.`, 6000, { label: 'Undo', onClick: () => this.store.undo() }); } }, icon('x', 18), 'Didn’t go')]),
      plan && h('button', { type: 'button', class: 'btn primary vsheet-cta', onclick: () => {
        dlg?.querySelector('.dialog-x')?.click();
        const t = this.trip, today = todayISO();
        pickDates({ title: `Plan “${it.name || 'place'}” for`, start: today >= t.startDate && today <= t.endDate ? today : t.startDate, min: t.startDate, max: t.endDate,
          onSave: (d) => { if (d) { this.moveTo(it.id, d, 'places'); } } });
      } }, icon('calendar', 18), 'Plan for a day'),
      dirs && h('a', { class: `btn ${begun ? 'secondary' : 'primary'} vsheet-cta`, href: dirs.url, target: '_blank', rel: 'noopener' }, icon('directions', 18), h('span', { class: 'cta-text' }, dirs.label, dirs.from && h('small', null, dirs.from))),
      h('a', { class: `btn vsheet-cta${dirs || plan ? ' secondary' : ' primary'}`, href: placeUrl(it), target: '_blank', rel: 'noopener' }, icon('external', 18), 'Open in Google Maps'));
    dlg = openDialog({ title: '', body, actions: [], headExtra: more });
    dlg.classList.add('vsheet-dialog');
    this.map.highlight(it.id, true);
    dlg.addEventListener('close', () => this.map.highlight(it.id, false));
  }

  // Photos of a visited place, large, in a sheet; opens at photo `i`.
  viewPhotos(it, i = 0) {
    const imgs = (it.photos || []).map((src) => h('img', { src: imgSrc(src), alt: it.name || '', loading: 'lazy', referrerpolicy: 'no-referrer' }));
    openDialog({ title: it.name || 'Photos', body: h('div', { class: 'photo-view' }, imgs), wide: true });
    setTimeout(() => imgs[i]?.scrollIntoView({ block: 'start' }), 80);
  }

  // To visit, one area per page like the itinerary's days: the areas are tabs ("All" first), swipe
  // left / right or ‹ › for the next / previous one; the map shows the area. Areas come from all
  // the places (the type filter only narrows the list on the page).
  allAreas() { return findAreas(this.trip.places.filter((x) => x.type !== 'note' && hasLL(x)), areaRadius(rangeOf(this.trip))); }

  selectArea(name, dir = 0) {
    this.placeArea = name || null;
    this.slideDir = dir;
    this.placeFilter = 'all';
    if (this.tab !== 'places') this.tab = 'places';
    this.renderContent();
    this.content.scrollTop = 0;
    this.content.querySelector('.area-tab.on')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: dir ? 'smooth' : 'auto' });
  }

  stepArea(dir) {
    const names = [null, ...this.allAreas().map((a) => a.name)];
    const i = names.indexOf(this.placeArea ?? null);
    if (i + dir >= 0 && i + dir < names.length) this.selectArea(names[i + dir], dir);
  }

  renderPlaces() {
    const t = this.trip;
    const areas = this.allAreas();
    if (this.placeArea && !areas.some((a) => a.name === this.placeArea)) this.placeArea = null;
    const ai = areas.findIndex((a) => a.name === this.placeArea);
    const area = ai >= 0 ? areas[ai] : null;
    const color = area ? DAY_COLORS[ai % DAY_COLORS.length] : IDEA_COLOR;
    const pagePlaces = area ? area.places : t.places.filter((x) => x.type !== 'note');
    const present = Object.keys(KINDS).filter((k) => pagePlaces.some((x) => kindOf(x) === k));
    if (this.placeFilter !== 'all' && !present.includes(this.placeFilter)) this.placeFilter = 'all';
    const ids = new Set(pagePlaces.map((x) => x.id));
    const shown = t.places.filter((x) => (area ? ids.has(x.id) : true) && (this.placeFilter === 'all' || (x.type !== 'note' && kindOf(x) === this.placeFilter)));
    const kindTab = (k, emoji, label, n) => h('button', {
      class: `kind-tab${this.placeFilter === k ? ' on' : ''}`, title: `${label} (${n})`, 'aria-pressed': String(this.placeFilter === k),
      onclick: () => { this.placeFilter = k; this.renderContent(); },
    }, h('span', { class: 'kind-emoji', 'aria-hidden': 'true' }, emoji), h('span', { class: 'kind-label' }, label));
    const all = t.places.filter((x) => x.type !== 'note');
    const noPin = all.filter((x) => !hasLL(x));
    const hours = (n) => (n >= 1 ? `${Math.round(n * 2) / 2} h` : `${Math.round(n * 60)} min`);
    const names = [null, ...areas.map((a) => a.name)];
    const pi = names.indexOf(this.placeArea ?? null);
    const arrow = (dir, ic, label) => h('button', { type: 'button', class: 'icon-btn day-step', title: label, 'aria-label': label, disabled: !(pi + dir >= 0 && pi + dir < names.length), onclick: () => this.stepArea(dir) }, icon(ic, 20));

    const tabs = areas.length > 1 && h('div', { class: 'area-tabs', role: 'tablist', 'aria-label': 'Areas' },
      h('button', { type: 'button', class: `area-tab${area ? '' : ' on'}`, role: 'tab', 'aria-selected': String(!area), onclick: () => this.selectArea(null) }, 'All', h('small', null, all.length)),
      areas.map((a, i) => h('button', { type: 'button', class: `area-tab${a === area ? ' on' : ''}`, role: 'tab', 'aria-selected': String(a === area), style: `--c:${DAY_COLORS[i % DAY_COLORS.length]}`, onclick: () => this.selectArea(a.name) },
        h('span', { class: 'area-dot', 'aria-hidden': 'true' }), a.name, h('small', null, a.places.length))));

    const head = area
      ? h('div', { class: 'day-hd area-hd' },
        h('div', { class: 'day-hd-top' }, h('h3', { class: 'day-hd-title' }, area.name), arrow(-1, 'left', 'Previous area'), arrow(1, 'right', 'Next area')),
        h('div', { class: 'day-hd-stats' }, h('span', null, [`${area.places.length} ${area.places.length === 1 ? 'place' : 'places'}`, area.hours > 0 && `⏱ ${hours(area.hours)} of visits`, area.places.length > 1 && `within ${Math.ceil(area.radiusKm)} km`].filter(Boolean).join(' · '))),
        h('div', { class: 'gap area-actions' },
          h('button', { type: 'button', class: 'btn small primary', onclick: () => { this.compare.near = { name: area.name, lat: area.lat, lng: area.lng, radiusKm: area.radiusKm, places: area.places.map((p) => ({ lat: p.lat, lng: p.lng })) }; this.setTab('compare'); } }, icon('bed', 15), 'Find stays here'),
          h('button', { type: 'button', class: 'icon-btn', title: 'Area options', 'aria-label': 'Area options', onclick: (e) => this.areaMenu(e.currentTarget, area) }, icon('more'))))
      : h('div', { class: 'day-hd area-hd' },
        h('div', { class: 'day-hd-top' }, h('h3', { class: 'day-hd-title' }, 'All places'), areas.length > 1 && arrow(-1, 'left', 'Previous area'), areas.length > 1 && arrow(1, 'right', 'Next area')),
        h('div', { class: 'day-hd-stats' }, h('span', null, [`${all.length} ${all.length === 1 ? 'idea' : 'ideas'}`, areas.length > 1 && `${areas.length} areas`].filter(Boolean).join(' · ')), this.rangeControl()),
        h('p', { class: 'hint' }, 'Ideas not scheduled yet. Drag them onto a day in the strip above.'));

    const page = h('div', { class: `area-page${this.slideDir > 0 ? ' slide-next' : this.slideDir < 0 ? ' slide-prev' : ''}`, style: `--c:${color}` },
      head,
      present.length > 1 && h('div', { class: 'kind-tabs', role: 'toolbar', 'aria-label': 'Filter by type of place' },
        kindTab('all', '🗺️', 'All', pagePlaces.length),
        present.map((k) => kindTab(k, KINDS[k].emoji, KINDS[k].label, pagePlaces.filter((x) => kindOf(x) === k).length))),
      this.renderList('places', shown, IDEA_COLOR, false),
      !area && this.addRow('places'));
    this.slideDir = 0;
    let x0 = null, y0 = 0;
    page.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || e.target.closest('.kind-tabs, .area-tabs, input, textarea, select')) { x0 = null; return; }
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    }, { passive: true });
    page.addEventListener('touchend', (e) => {
      if (x0 == null || this.dragFrom) { x0 = null; return; }
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.6) this.stepArea(dx < 0 ? 1 : -1);
    }, { passive: true });
    return h('div', null,
      noPin.length > 0 && h('p', { class: 'hint fix-hint' }, `${noPin.length} ${noPin.length === 1 ? 'place has' : 'places have'} no location on the map. `,
        h('button', { type: 'button', class: 'link-btn', onclick: () => this.copyPlacesFixPrompt(noPin) }, icon('crosshair', 14), 'Copy prompt to fix locations')),
      tabs, page);
  }

  // List view of To visit: the areas as a scrolling row of cards; one opens that area in Areas.
  areaRail() {
    const areas = this.placeAreas().filter((a) => a.places.length > 1).slice(0, 12);
    if (areas.length < 2) return null;
    const hours = (n) => (n >= 1 ? `${Math.round(n * 2) / 2} h` : `${Math.round(n * 60)} min`);
    return h('section', { class: 'home-rail in-tab' },
      h('h2', null, 'Areas'),
      h('div', { class: 'carousel' }, areas.map((a, i) => {
        const kinds = [...new Set(a.places.map((p) => kindOf(p)))].slice(0, 3);
        return h('button', { type: 'button', class: 'rail-card', style: `--c:${DAY_COLORS[i % DAY_COLORS.length]}`, onclick: () => {
          this.placesView = 'areas';
          try { localStorage.setItem('wanderer:placesView', 'areas'); } catch { /* private mode */ }
          this.openArea(a.name);
        } },
        h('div', { class: 'rail-card-img area-tile' }, h('span', { class: 'rail-card-emoji' }, kinds.map((k) => KINDS[k].emoji).join(''))),
        h('div', { class: 'overline' }, `${a.places.length} places`),
        h('div', { class: 'rail-card-title' }, a.name),
        a.hours > 0 && h('div', { class: 'rail-card-sub' }, `⏱ ${hours(a.hours)} of visits`));
      })));
  }

  // "Range": how far you'd ride from your stay. Sets the size of the areas in To visit and what
  // counts as "near" a stay in Compare stays. Saved with the trip.
  rangeControl() {
    const cur = rangeOf(this.trip);
    const opts = [...new Set([...RANGE_CHOICES, cur])].sort((a, b) => a - b);
    return h('label', { class: 'range-ctl', title: 'How far you’re happy to ride from your stay. Sets the size of the areas and what counts as near a stay.' },
      icon('route', 15), 'Range ',
      h('select', { onchange: (e) => { this.closeAreas(false); this.store.mutate((t) => { t.rangeKm = +e.target.value; }); } },
        opts.map((km) => h('option', { value: km, selected: km === cur }, `${km} km · ${rideTime(km)}`))));
  }

  // One area open at a time: the map zooms to it and shows only its places.
  openArea(name) { this.selectArea(name); }

  closeAreas(render = true) {
    this.placeArea = null;
    if (render) this.renderContent();
  }

  // "To visit" places (with the current type filter) grouped into areas, see areas.js.
  placeAreas() {
    const pts = this.trip.places.filter((x) => x.type !== 'note' && hasLL(x) && (this.placeFilter === 'all' || kindOf(x) === this.placeFilter));
    return findAreas(pts, areaRadius(rangeOf(this.trip)));
  }

  renderAreas() {
    const areas = this.placeAreas();
    const noLoc = this.trip.places.filter((x) => x.type !== 'note' && !hasLL(x)).length;
    if (!areas.length) return h('p', { class: 'hint' }, 'No places with a location yet.');
    const hours = (n) => (n >= 1 ? `${Math.round(n * 2) / 2} h` : `${Math.round(n * 60)} min`);
    return h('div', { class: 'areas' }, areas.map((a, i) => {
      const color = DAY_COLORS[i % DAY_COLORS.length];
      const key = `area:${a.name}`;
      const isOpen = this.open.has(key);
      const toggle = () => (isOpen ? this.closeAreas() : this.openArea(a.name));
      const kinds = [...new Set(a.places.map((p) => kindOf(p)))].slice(0, 8);
      return h('div', { class: `area-card${isOpen ? ' open' : ''}`, style: `--c:${color}`, 'data-area': a.name },
        h('div', { class: 'area-head', onclick: toggle },
          h('span', { class: 'area-dot' }),
          h('div', { class: 'area-main' },
            h('div', { class: 'area-name' }, a.name),
            h('div', { class: 'area-meta' }, [`${a.places.length} ${a.places.length === 1 ? 'place' : 'places'}`, a.hours > 0 && `⏱ ${hours(a.hours)} of visits`, a.places.length > 1 && `within ${Math.ceil(a.radiusKm)} km`].filter(Boolean).join(' · ')),
            h('div', { class: 'area-kinds', 'aria-hidden': 'true' }, kinds.map((k) => KINDS[k].emoji).join(' '))),
          h('button', { type: 'button', class: 'icon-btn area-more', title: 'Area options', 'aria-label': `Options for ${a.name}`, onclick: (e) => { e.stopPropagation(); this.areaMenu(e.currentTarget, a); } }, icon('more')),
          chevBtn(isOpen, toggle)),
        isOpen && h('div', { class: 'area-body', onclick: (e) => e.stopPropagation() },
          h('ul', { class: 'area-places' }, [...a.places].sort((x, y) => (y.duration || 0) - (x.duration || 0)).map((p) => h('li', null,
            h('button', { type: 'button', class: 'link-btn area-place', onclick: () => { if (this.layout.offsetWidth < 900 && !this.layout.classList.contains('show-map')) this.toggleMobileMap(); this.map.reveal(p.id); } },
              h('span', { 'aria-hidden': 'true' }, KINDS[kindOf(p)].emoji), p.name, accessBadge(p)),
            p.duration ? h('span', { class: 'muted' }, ` ⏱ ${fmtDuration(p.duration * 60)}`) : null,
            h('button', { type: 'button', class: 'icon-btn area-x', title: `Delete ${p.name}`, 'aria-label': `Delete ${p.name}`, onclick: () => this.removePlaces([p.id]) }, icon('x', 15))))),
          h('button', { type: 'button', class: 'btn small primary', onclick: () => {
            this.compare.near = { name: a.name, lat: a.lat, lng: a.lng, radiusKm: a.radiusKm, places: a.places.map((p) => ({ lat: p.lat, lng: p.lng })) };
            this.setTab('compare');
          } }, icon('bed', 15), 'Find stays here')));
    }), noLoc > 0 && h('p', { class: 'hint' }, `${noLoc} ${noLoc === 1 ? 'place has' : 'places have'} no location and ${noLoc === 1 ? 'is' : 'are'} not in any area.`));
  }

  // ---------------- Reservations ----------------
  addReservationMenu(anchor) {
    openMenu(anchor, Object.entries(RES_TYPES).map(([k, v]) => ({ label: v.label, short: k === 'hotel' ? 'Stay' : null, icon: v.icon, emoji: v.emoji, onClick: () => this.reservationDialog(k) })), { grid: true });
  }

  // Validates and saves a list of { type, v }. Returns an error message, or null when saved.
  addReservations(list) {
    const made = [];
    for (const [i, { type: ty, v, id }] of list.entries()) {
      const r = buildReservation(ty, { ...v }, this.cur);
      if (typeof r === 'string') return list.length > 1 ? `Booking ${i + 1}: ${r}` : r;
      if (id) r.id = id;
      made.push(r);
    }
    this.store.mutate((t) => t.reservations.push(...made));
    const firstFlight = made.find((r) => r.type === 'flight');
    if (firstFlight) this.focusFlight = firstFlight.id;
    if (this.tab !== 'res') this.setTab('res'); else this.renderContent();
    toast(made.length === 1 ? `${(RES_TYPES[made[0].type] || RES_TYPES.other).label} added.` : `${made.length} bookings added.`);
    return null;
  }

  // Places that arrived through a #/import/ link (Visited or To visit): show them, add on "Add".
  // The same place again (same name; in Visited also the same day) updates it instead of a copy.
  previewPlaces(raw, to) {
    const dayOf = new Map(this.trip.days.flatMap((d) => d.items.map((x) => [x.id, d.date])));
    const list = to === 'visited' ? this.trip.days.flatMap((d) => d.items) : (listById(this.trip, to) || []);
    // The same place twice in the link (same name and day) is imported once, fields merged.
    const once = [];
    for (const x of raw.map(cleanPlace).filter(Boolean)) {
      const d = once.find((y) => foldText(y.name) === foldText(x.name) && (y.date || '') === (x.date || ''));
      if (d) { for (const [k, v] of Object.entries(x)) d[k] ??= v; } else once.push(x);
    }
    const items = once.map((x) => {
      const old = (x.id && list.find((y) => y.id === x.id))
        || list.find((y) => y.type !== 'note' && foldText(y.name) === foldText(x.name) && (to !== 'visited' || !x.date || dayOf.get(y.id) === x.date));
      return old ? { ...x, id: old.id } : x;
    });
    if (!items.length) { toast('The link contains no places with a name.', 5000); return; }
    const skip = new Set();
    const btn = { label: '', primary: true, onClick: () => {
      const keep = items.filter((x) => !skip.has(x));
      if (!keep.length) return true;
      this.addPlaces(keep, to);
      if (to === 'visited') { const d = keep.find((x) => x.date)?.date; if (d) this.selectDay(d); else this.setTab('itinerary'); } else if (this.tab !== to) this.setTab(to);
      return true;
    } };
    const where = to === 'visited' ? 'the itinerary, as visited' : '“To visit”';
    const label = () => { const n = items.length - skip.size; btnEl().textContent = n ? `Add (${n})` : 'Nothing to add'; };
    let dlg = null;
    const btnEl = () => dlg?.querySelector('.dlg-primary') || { set textContent(v) {} };
    const rows = items.map((x) => {
      const upd = !!(x.id && list.some((y) => y.id === x.id));
      const li = h('li', { class: `${upd ? 'upd' : 'add'} plan-row` },
        h('span', { class: 'plan-text' }, h('strong', null, upd ? '~' : '+'), ' ', `${KINDS[x.kind].emoji} ${x.name}`, accessBadge(x),
          h('span', { class: 'muted' }, [x.date && ` · ${fmtLong(x.date)}`, x.time && `, ${x.time}`, x.rating && ` · ${'★'.repeat(x.rating)}`, x.photos && ` · ${x.photos.length} photo${x.photos.length === 1 ? '' : 's'}`, upd ? ' · update' : hasLL(x) ? '' : ' · no location'].filter(Boolean).join(''))),
        h('button', { type: 'button', class: 'icon-btn plan-x', title: 'Leave out', onclick: () => { skip.add(x); li.remove(); label(); } }, icon('x', 16)));
      return li;
    });
    dlg = openDialog({
      title: items.length === 1 ? `Add to ${where}` : `Add ${items.length} places to ${where}`,
      body: h('div', { class: 'form' },
        h('p', { class: 'hint' }, `From Claude, for “${this.trip.title}”. Remove what you don’t want with ✕.`),
        h('ul', { class: 'import-plan' }, rows)),
      actions: [{ label: 'Cancel' }, btn],
    });
    label();
  }

  // Bookings that arrived through a #/import/ link: show them, save on "Add".
  previewBookings(raw) {
    const items = raw.map((x) => importReservation(x, 'other'));
    const err = h('p', { class: 'hint err-text' });
    const label = ({ type, v }) => {
      if (type === 'rental') {
        const days = rentalDays(v);
        return [`${VEHICLE_TYPES[v.vehicleType]?.emoji || '🛵'} ${v.title || [v.vehicle || VEHICLE_TYPES[v.vehicleType]?.label || 'Scooter', v.company].filter(Boolean).join(' · ')}`,
          v.city, days && `${days} day${days === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
      }
      return `${RES_TYPES[type].emoji} ${v.title || v.flightNumber || [v.from, v.to].filter(Boolean).join(' → ') || '(no name)'}`;
    };
    openDialog({
      title: items.length === 1 ? 'Import a booking' : `Import ${items.length} bookings`,
      body: h('div', { class: 'form' },
        h('p', { class: 'hint' }, `These bookings will be added to “${this.trip.title}”.`),
        h('ul', { class: 'import-plan' }, items.map((it) => h('li', { class: 'add' }, h('strong', null, '+'), ' ', label(it),
          it.v.start ? h('span', { class: 'muted' }, ` · ${[it.v.start, it.v.end].filter(Boolean).join(' → ').replace(/T/g, ' ')}`) : null,
          it.v.cost ? h('span', { class: 'muted' }, ` · ${fmtMoney(parseAmount(it.v.cost), (it.v.currency || this.cur).toUpperCase())}`) : null))),
        err),
      actions: [{ label: 'Cancel' }, {
        label: 'Add', primary: true,
        onClick: () => { const e = this.addReservations(items); if (e) { err.textContent = e; return false; } return true; },
      }],
    });
  }

  // Add a booking: the shared booking form (Manual) or a reply from Claude (JSON).
  // `draft` keeps the typed values when the booking type is changed.
  reservationDialog(type, draft = null) {
    const T = RES_TYPES[type] || RES_TYPES.other;
    let mode = 'manual';
    let pending = null; // bookings parsed from JSON, waiting for "Add"
    const newId = uid('r');
    let dlg = null;
    const form = this.reservationForm(type, newId, (t, v) => { dlg?.close(); dlg?.remove(); this.reservationDialog(t, v); });
    if (draft) form.fill(draft);

    // ---- "From Claude (JSON)" tab ----
    const ta = h('textarea', { class: 'import-text', rows: 9, placeholder: 'Paste Claude’s reply here (the JSON block)…' });
    const jerr = h('p', { class: 'hint err-text' });
    const jlist = h('ul', { class: 'import-plan', hidden: true });
    const json = h('div', { class: 'form' },
      h('p', { class: 'hint' }, 'Give Claude the instructions below in the conversation where you discussed the booking, then paste the reply here. It can contain one or more bookings.'),
      h('div', { class: 'gap' },
        h('button', { type: 'button', class: 'btn small', onclick: () => copyText(reservationPrompt(type, this.trip), 'Instructions copied. Paste them into a conversation with Claude.') }, icon('copy', 14), 'Copy instructions for Claude'),
        h('button', { type: 'button', class: 'btn small', onclick: async () => { try { ta.value = await navigator.clipboard.readText(); readJson(); } catch { toast('The browser does not allow reading the clipboard; paste with Ctrl+V.'); } } }, icon('download', 14), 'Paste from clipboard')),
      ta, jlist, jerr);
    const readJson = () => {
      jerr.textContent = ''; pending = null; jlist.hidden = true;
      if (!ta.value.trim()) return null;
      try {
        let data = extractJson(ta.value);
        if (data && !Array.isArray(data)) data = Array.isArray(data.reservations) ? data.reservations : [data];
        const items = data.filter((x) => x && typeof x === 'object').map((x) => importReservation(x, type));
        if (!items.length) throw new Error('The JSON contains no bookings.');
        pending = items;
        jlist.replaceChildren(...items.map(({ type: ty, v }) => h('li', { class: 'add' }, h('strong', null, '+'), ' ', (RES_TYPES[ty] || T).label, ': ', v.title || v.flightNumber || [v.from, v.to].filter(Boolean).join(' → ') || '(no name)',
          v.start ? h('span', { class: 'muted' }, ` · ${v.start.replace('T', ' ')}`) : null)));
        jlist.hidden = false;
        return items;
      } catch (e) { jerr.textContent = e.message; return null; }
    };
    ta.addEventListener('input', () => readJson());

    const tabs = modeTabs([
      { key: 'manual', label: 'Manual', icon: 'edit', el: form.el },
      { key: 'json', label: 'From Claude (JSON)', icon: 'copy', el: json },
    ], (k) => { mode = k; });

    dlg = openDialog({
      title: `Add ${T.label.toLowerCase()}`,
      wide: true,
      body: tabs.el,
      actions: [{ label: 'Cancel' }, {
        label: 'Add', primary: true,
        onClick: () => {
          if (mode === 'json') {
            const items = pending || readJson();
            if (!items) { jerr.textContent ||= 'Paste the JSON from Claude first.'; return false; }
            // One booking of this type: fill the form so you can check it before saving.
            if (items.length === 1 && items[0].type === type) { form.fill(items[0].v); tabs.set('manual'); toast('The form has been filled in. Check it and press “Add”.'); return false; }
            const e = this.addReservations(items);
            if (e) { jerr.textContent = e; return false; }
            return true;
          }
          const e = this.addReservations([{ type, v: cleanReservation(form.values()), id: newId }]);
          if (e) { form.error(e); return false; }
          return true;
        },
      }],
    });
    setTimeout(() => form.el.querySelector('input')?.focus(), 50);
  }

  // The booking form shared by "Add" and "Edit": the main fields in sections, the less
  // used ones in collapsible rows with a one-line summary. Values are buffered; nothing is
  // saved until the dialog's button. `onType(newType, values)` rebuilds it for another type.
  reservationForm(type, id, onType) {
    const T = RES_TYPES[type] || RES_TYPES.other;
    const fields = {};
    const summaries = [];
    let calc = null;
    const refresh = () => {
      for (const fn of summaries) fn();
      if (calc) calc.textContent = rentalSummary({ start: fields.start.value, end: fields.end.value, cost: fields.cost.value }, cur());
    };
    const cur = () => { const c = fields.currency?.value.trim().toUpperCase(); return c && validCurrency(c) ? c : this.cur; };
    const f = (label, el, hint) => h('label', { class: 'field' }, h('span', null, label), el, hint);
    const inp = (key, attrs = {}) => (fields[key] = h('input', { autocomplete: 'off', oninput: refresh, ...attrs }));
    const upper = (key, ph, len = 3) => inp(key, { maxlength: len, placeholder: ph, style: { textTransform: 'uppercase' } });
    const area = (key, ph = '') => (fields[key] = h('textarea', { rows: 3, placeholder: ph, oninput: refresh }));
    const sel = (key, opts) => (fields[key] = h('select', { onchange: refresh }, opts));
    const pair = (key) => { const x = dateTimeInput('', refresh); fields[key] = x; return x.el; };
    const row = (n, ...kids) => h('div', { class: `row${n}` }, ...kids);
    const sec = (title, ...kids) => h('section', { class: 'rf-sec' }, title && h('h3', null, title), ...kids);
    const more = (title, summary, ...kids) => {
      const sum = h('span', { class: 'rf-sum' });
      summaries.push(() => { sum.textContent = summary(); });
      return h('details', { class: 'rf-more' },
        h('summary', null, h('span', { class: 'rf-more-title' }, title), sum, h('span', { class: 'rf-chev' }, icon('right', 18))),
        h('div', { class: 'rf-more-body' }, ...kids));
    };
    const val = (k) => fields[k]?.value.trim() || '';
    // Airport codes: show the airport name as you type (needs the airport list).
    const aptHint = (key) => {
      const el = h('small', { class: 'apt-hint' });
      const show = () => { const c = val(key); const a = airport(c); el.textContent = c.length === 3 ? (a ? `${a.name}, ${a.city}` : 'Unknown code') : ''; };
      loadAirports().then(() => { fields[key].addEventListener('input', show); show(); });
      summaries.push(show);
      return el;
    };
    const priceNotes = (withNote = true) => more('Price and notes',
      () => [val('cost') && Number.isFinite(parseAmount(val('cost'))) ? fmtMoney(parseAmount(val('cost')), cur()) : '', withNote && val('priceNote'), val('notes') && 'Notes added'].filter(Boolean).join(' · '),
      row(2, f('Cost', inp('cost', { type: 'number', min: 0, step: 'any' })), f('Currency', upper('currency', this.cur))),
      withNote && f('Price note', inp('priceNote', { placeholder: 'e.g. for 2 people' })),
      f('Link', inp('url', { type: 'url', placeholder: 'https://' })),
      f('Notes', area('notes')));
    const photo = () => more('Photo', () => (val('image') ? 'Photo added' : DEFAULT_IMAGES[type] ? 'Default image' : ''), this.imageField(type, id, fields, refresh));
    const typeRow = more('Booking type', () => T.label,
      f('Type', h('select', { onchange: (e) => onType(e.target.value, values()) },
        Object.entries(RES_TYPES).map(([k, x]) => h('option', { value: k, selected: k === type }, `${x.emoji} ${x.label}`)))));
    const moving = ['train', 'bus', 'boat'].includes(type);
    // Two short fields that stay side by side even on phones.
    const pairRow = (...kids) => h('div', { class: 'row2 keep' }, ...kids);
    // Title built automatically (flights, rentals): tucked away in its own collapsible row.
    const titleRow = (ph) => more('Title', () => val('title') || 'Automatic', f('Title', inp('title', { placeholder: ph })));
    let body;
    if (type === 'flight') {
      body = [
        sec('Flight and schedule',
          f('Flight number', inp('flightNumber', { placeholder: 'TK 1040' })),
          pairRow(f('From', upper('from', 'OTP'), aptHint('from')), f('To', upper('to', 'IST'), aptHint('to'))),
          row(2, f('Departure (local time)', pair('start')), f('Arrival (local time)', pair('end')))),
        sec('Booking', pairRow(f('Booking code', inp('confirmation')), f('Seats', inp('seat', { placeholder: '11A, 11B' })))),
        h('div', { class: 'rf-rows' },
          priceNotes(),
          more('Additional flight info', () => [val('airline'), val('aircraft'), val('durationMin') && `${val('durationMin')} min`].filter(Boolean).join(' · '),
            row(2, f('Airline', inp('airline', { placeholder: 'Turkish Airlines' })), f('Cabin', inp('cabin', { placeholder: 'Economy' }))),
            row(2, f('Aircraft', inp('aircraft', { placeholder: 'Airbus A330' })), f('Aircraft code (ICAO)', upper('aircraftCode', 'A333', 4))),
            f('Flight time (min)', inp('durationMin', { type: 'number', min: 0, placeholder: 'e.g. 90' }))),
          titleRow('Built from the flight number and airports when empty'),
          typeRow),
      ];
    } else if (type === 'hotel') {
      body = [
        sec(null, f('Property name', inp('title', { placeholder: 'e.g. Tamarind Village (Chiang Mai)' }))),
        sec('Stay',
          pairRow(f('Check-in', inp('start', { type: 'date' })), f('Check-out', inp('end', { type: 'date' }))),
          platformField(inp('platform', { placeholder: 'Other platform' }))),
        sec('Booking', row(2, f('Booking code', inp('confirmation')), f('Room', inp('room', { placeholder: 'e.g. Deluxe King Room' })))),
        h('div', { class: 'rf-rows' }, priceNotes(), photo(), typeRow),
      ];
    } else if (type === 'rental') {
      calc = h('small', { class: 'hint' });
      body = [
        sec('Vehicle',
          row(3, f('Type', sel('vehicleType', vehicleOptions('scooter'))), f('Vehicle', inp('vehicle', { placeholder: 'Honda Click 160' })), f('Company', inp('company', { placeholder: 'Nice Rental' }))),
          row(2, f('City', inp('city', { placeholder: 'Chiang Rai' })), f('Link', inp('url', { type: 'url', placeholder: 'https://' })))),
        sec('When', row(2, f('Pick-up (time optional)', pair('start')), f('Return (time optional)', pair('end')))),
        sec('Money',
          row(2, f('Total cost', inp('cost', { type: 'number', min: 0, step: 'any' })), f('Currency', upper('currency', this.cur))),
          row(2, f('Deposit', inp('deposit', { type: 'number', min: 0, step: 'any' })), f('Deposit type', inp('depositType', { placeholder: 'cash, passport, passport copy…' }))),
          calc),
        h('div', { class: 'rf-rows' },
          more('Verdict and notes', () => [val('rating') && stars(+val('rating')), val('notes') && 'Notes added'].filter(Boolean).join(' · '),
            f('Rating', sel('rating', ratingOptions(''))),
            f('Notes', area('notes', 'One short line about the vehicle or the shop'))),
          photo(), titleRow('Built from the vehicle and company when empty'), typeRow),
      ];
    } else {
      body = [
        sec(null, f('Title', inp('title', { placeholder: moving ? 'e.g. Bangkok to Chiang Mai' : T.label }))),
        sec(moving ? 'Schedule' : 'When', row(2, f(moving ? 'Departure (time optional)' : 'Start (time optional)', pair('start')), f(moving ? 'Arrival (time optional)' : 'End (time optional)', pair('end')))),
        sec('Booking', f('Booking code', inp('confirmation'))),
        h('div', { class: 'rf-rows' }, priceNotes(), photo(), typeRow),
      ];
    }
    const err = h('p', { class: 'hint err-text' });
    const el = h('div', { class: 'form rform' }, body, err);
    const values = () => Object.fromEntries(Object.entries(fields).map(([k, x]) => [k, String(x.value ?? '').trim()]));
    const fill = (v) => {
      for (const [k, x] of Object.entries(fields)) {
        let nv = v[k] == null ? '' : String(v[k]);
        if (x.type === 'date') nv = nv.slice(0, 10);
        x.value = nv;
      }
      if (fields.vehicleType && !VEHICLE_TYPES[fields.vehicleType.value]) fields.vehicleType.value = 'scooter';
      if (type === 'rental' && v.priceNote) {
        err.before(h('div', { class: 'field' }, h('span', null, 'Earlier price note'), h('div', { class: 'readonly-note' }, v.priceNote)));
      }
      refresh();
    };
    refresh();
    return { el, fields, values, fill, error: (m) => { err.textContent = m; } };
  }

  renderReservations() {
    const t = this.trip;
    if (!t.reservations.length) return h('p', { class: 'hint' }, 'Flights, stays, scooter and car rentals, tickets. Add them to keep them at hand and in the budget.');
    const sorted = [...t.reservations].sort((a, b) => (a.start || '9').localeCompare(b.start || '9'));
    const typeOf = (r) => (RES_TYPES[r.type] ? r.type : 'other');
    const count = (k) => sorted.filter((r) => typeOf(r) === k).length;
    // Pill chips, one per type. Click to show only that type, click again to show everything.
    const bar = h('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Filter bookings' },
      Object.entries(RES_TYPES).map(([k, T]) => {
        const n = count(k), on = this.resFilter === k;
        return h('button', {
          class: `chip-pill${on ? ' on' : ''}${n ? '' : ' empty'}`, 'aria-pressed': String(on),
          title: on ? 'Show all bookings' : `Show only ${T.plural.toLowerCase()}`,
          onclick: () => { this.resFilter = on ? 'all' : k; this.renderContent(); },
        }, h('span', { class: 'chip-emoji', 'aria-hidden': 'true' }, T.emoji), h('span', null, T.plural), h('span', { class: 'chip-count' }, n));
      }));
    const shown = this.resFilter === 'all' ? sorted : sorted.filter((r) => typeOf(r) === this.resFilter);
    return h('div', null, bar,
      !shown.length && h('p', { class: 'hint' }, `No ${(RES_TYPES[this.resFilter]?.plural || 'bookings').toLowerCase()} yet. Use “Add” to create one.`),
      h('div', { class: 'res-list' }, this.groupFlights(shown).map((x) => h('div', { class: 'res-slot', 'data-res': (Array.isArray(x) ? x.map((y) => y.id) : [x.id]).join(' ') }, Array.isArray(x) ? this.renderFlightGroup(x) : this.renderReservation(x)))));
  }

  // Flights with the same booking code (connecting flights bought together, one price)
  // become one entry: an array of legs, placed where the first leg is.
  groupFlights(list) {
    const code = (r) => (r.type === 'flight' && r.confirmation ? r.confirmation.trim().toUpperCase() : null);
    const groups = new Map();
    for (const r of list) { const k = code(r); if (k) groups.set(k, [...(groups.get(k) || []), r]); }
    const out = [], done = new Set();
    for (const r of list) {
      const k = code(r), g = k && groups.get(k);
      if (g && g.length > 1) { if (!done.has(k)) { done.add(k); out.push(g); } } else out.push(r);
    }
    return out;
  }

  // The ⋯ menu of a booking (same layout as the other ⋯ menus: four tiles on phones, then a list).
  resMenu(anchor, r) {
    const onMap = r.type === 'flight' || this.bookedStays().some((x) => x.id === r.id);
    const showOnMap = () => {
      if (r.type === 'flight') { this.focusFlight = r.id; this.renderContent(); } else this.map.reveal(r.id);
      if (this.layout.offsetWidth < 900 && !this.layout.classList.contains('show-map')) this.toggleMobileMap();
    };
    openMenu(anchor, [
      { label: 'Edit', icon: 'edit', emoji: '✏️', tile: true, onClick: () => this.editReservation(r.id) },
      { label: 'Show on map', short: 'Map', icon: 'crosshair', emoji: '🗺️', tile: true, disabled: !onMap, onClick: showOnMap },
      { label: 'Open the link', short: 'Link', icon: 'external', emoji: '🔗', tile: true, disabled: !r.url, onClick: () => window.open(r.url, '_blank', 'noopener') },
      { label: 'Copy the booking code', short: 'Code', icon: 'copy', emoji: '📋', tile: true, disabled: !r.confirmation, onClick: () => copyText(r.confirmation, 'Booking code copied.') },
      null,
      { label: 'Duplicate', icon: 'copy', onClick: () => this.store.mutate((t) => { const i = t.reservations.findIndex((y) => y.id === r.id); if (i >= 0) t.reservations.splice(i + 1, 0, { ...structuredClone(t.reservations[i]), id: uid('r') }); }) },
      { label: 'Delete', icon: 'trash', danger: true, onClick: () => { if (!confirm('Delete this booking?')) return; this.open.delete(r.id); this.store.mutate((t) => { t.reservations = t.reservations.filter((y) => y.id !== r.id); }); } },
    ]);
  }

  // Expanded flight card: the legs on a timeline (route, times, aircraft, seats, each with
  // its own Edit button), connections between them, and the booking code at the bottom.
  flightDetails(legs, onLegMenu = null) {
    const cityOf = (c) => airport(c)?.city || c || '?';
    const place = (c) => (airport(c)?.city ? `${airport(c).city} (${c})` : c || '?');
    const numberOf = (r) => r.flightNumber || (r.title || '').match(/^[A-Z0-9]{2}\s?\d{1,4}/)?.[0] || '';
    const time = (x) => (x && x.length > 10 ? x.slice(11, 16) : '');
    const day = (x) => (x ? `${+x.slice(8, 10)} ${MON[+x.slice(5, 7) - 1]}` : '');
    const mins = (x) => (x && x.length > 10 ? Date.parse(`${x}:00Z`) / 60000 : NaN);
    const when = (l) => {
      if (!l.start) return '';
      const sameDay = !l.end || l.end.slice(0, 10) === l.start.slice(0, 10);
      const t1 = time(l.start), t2 = time(l.end);
      if (sameDay) return `${day(l.start)} · ${[t1, t2].filter(Boolean).join(' → ')}`.replace(/ · $/, '');
      return `${day(l.start)}${t1 ? `, ${t1}` : ''} → ${day(l.end)}${t2 ? `, ${t2}` : ''}`;
    };
    const code = legs[0].confirmation;
    const notes = [...new Set(legs.map((l) => l.priceNote).filter(Boolean))].join(' · ');
    const link = legs.find((l) => l.url)?.url;
    const items = [];
    legs.forEach((l, i) => {
      const R = flightRoute(l), d = durationMin(l);
      if (i > 0) {
        const lay = mins(l.start) - mins(legs[i - 1].end);
        items.push(h('div', { class: 'tl-row tl-stop' },
          h('span', { class: 'tl-mark' }, icon('clock', 16)),
          h('div', { class: 'tl-body' }, `${lay >= 0 ? `${fmtDuration(lay * 60)} layover` : 'Layover'} in ${place(R.from)}`)));
      }
      items.push(h('div', { class: 'tl-row' },
        h('span', { class: 'tl-mark' }, h('span', { class: 'tl-dot' })),
        h('div', { class: 'tl-body' },
          h('div', { class: 'tl-title' }, `${place(R.from)} → ${place(R.to)}`, numberOf(l) && h('span', { class: 'tl-num' }, numberOf(l))),
          h('div', { class: 'tl-when' }, [when(l), d && fmtDuration(d * 60)].filter(Boolean).join(' · ')),
          [l.aircraft, l.cabin, l.seat && `Seats ${l.seat}`].some(Boolean) && h('div', { class: 'tl-meta' }, [l.aircraft, l.cabin, l.seat && `Seats ${l.seat}`].filter(Boolean).join(' · '))),
        h('button', { class: 'icon-btn rd-edit', type: 'button', title: `Options for ${numberOf(l) || 'this flight'}`, 'aria-label': `Options for ${numberOf(l) || 'this flight'}`, onclick: (e) => (onLegMenu ? onLegMenu(l, fixedAnchor(e.currentTarget)) : this.resMenu(e.currentTarget, l)) }, icon('more', 18))));
    });
    return h('div', { class: 'res-details flight-details', onclick: (e) => e.stopPropagation() },
      h('div', { class: `timeline${legs.length > 1 ? ' multi' : ''}` }, items),
      (code || notes || link) && h('div', { class: 'fd-foot' },
        code && h('div', { class: 'fd-code' }, h('span', { class: 'rd-label' }, 'Booking code'), h('span', { class: 'fd-code-val' }, code),
          h('button', { class: 'icon-btn rd-copy', type: 'button', title: 'Copy', 'aria-label': 'Copy', onclick: () => copyText(code, 'Copied.') }, icon('copy', 15))),
        h('div', { class: 'fd-extra' }, notes, link && h('a', { href: link, target: '_blank', rel: 'noopener' }, 'Booking', icon('external', 13)))));
  }

  // One card for connecting flights: the whole journey, one total price; the sheet lists the legs.
  renderFlightGroup(legs) {
    return h('div', { class: 'res' }, this.resCard(this.groupInfo(legs), () => this.resSheet(legs[0], legs)));
  }

  renderReservation(r) {
    return h('div', { class: 'res' }, this.resCard(this.resInfo(r), () => this.resSheet(r)));
  }

  // Photo of a booking in the booking form: preview, "Change image" (upload), photo link, remove.
  // The value lives in fields.image (buffered with the rest of the form).
  imageField(type, id, fields, refresh) {
    const def = DEFAULT_IMAGES[type];
    const T = RES_TYPES[type] || RES_TYPES.other;
    const state = (fields.image = { value: '' });
    const preview = h('div', { class: 'img-field-preview' });
    const link = h('input', { type: 'url', placeholder: 'or paste a photo link: https://…/photo.jpg' });
    const note = h('small', { class: 'hint' });
    const emoji = () => (type === 'rental' ? VEHICLE_TYPES[fields.vehicleType?.value]?.emoji || '🛵' : T.emoji);
    const show = () => {
      const src = state.value || def;
      preview.replaceChildren(src
        ? h('img', { src: imgSrc(src), alt: '', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(h('span', { class: 'img-field-ph' }, emoji())) })
        : h('span', { class: 'img-field-ph' }, emoji()));
      remove.hidden = !state.value;
      if (document.activeElement !== link) link.value = state.value.startsWith('data:') ? '' : state.value;
      note.textContent = !state.value && def ? `Default ${T.label.toLowerCase()} image` : '';
    };
    const set = (v) => { state.value = v || ''; show(); refresh(); };
    const asDefault = def ? h('label', { class: 'check' }, h('input', { type: 'checkbox' }), `Use it for all ${T.plural.toLowerCase()} without their own image`) : null;
    const change = h('button', { class: 'btn small', type: 'button', onclick: async () => {
      let img;
      try { img = await pickImage(720); } catch { toast('This image could not be read.'); return; }
      if (!img) return;
      const forAll = asDefault?.querySelector('input').checked;
      if (!hasRemote()) {
        if (forAll) toast('Connect GitHub (Settings) to change the default image. Used for this booking only.', 5000);
        set(img.dataUrl);
        return;
      }
      const path = forAll ? def : `assets/uploads/${id}-${Date.now().toString(36)}.webp`;
      change.disabled = true;
      try {
        await writeRemoteFile(path, img.base64, forAll ? `Default ${type} image` : `Image for booking ${id}`);
        freshImages.set(path, img.dataUrl);
        set(forAll ? '' : path);
        toast(forAll ? 'Default image saved. It shows everywhere in about a minute.' : 'Image uploaded. Save the booking to keep it.');
      } catch (e) { toast(`Upload failed: ${e.message}`, 5000); }
      change.disabled = false;
    } }, icon('upload', 14), 'Change image');
    const remove = h('button', { class: 'btn small ghost', type: 'button', onclick: () => set('') }, icon('trash', 14), 'Remove');
    link.addEventListener('change', () => { const v = link.value.trim(); if (v && !/^https?:\/\//i.test(v)) { toast('The link must start with https://'); return; } set(v); });
    // fill() assigns state.value directly; redraw the preview when that happens.
    Object.defineProperty(fields, 'image', { value: { get value() { return state.value; }, set value(v) { state.value = v || ''; show(); } }, enumerable: true, configurable: true });
    show();
    return h('div', { class: 'img-field' }, preview,
      h('div', { class: 'img-field-side' }, h('div', { class: 'gap' }, change, remove), asDefault, link, note));
  }

  // Photos of a visit, the Polarsteps way. None yet: a fan of cards with "Add photos". Some: a
  // dashed + tile beside them fanned out with "N photos" (an orb while uploading); a tap on the fan
  // opens photoManager(). Photos go to the repository (assets/uploads/visited/) as soon as they're
  // picked; without GitHub they stay in this browser. `photos.value` is what the form saves.
  photoField(photos, { pid, nameOf }) {
    const box = h('div', { class: 'media-field' });
    let pending = []; // data URLs still uploading
    const field = { pending: () => pending, onDraw: null };
    field.upload = async () => {
      const imgs = await pickImages(1600);
      if (!imgs.length) return;
      if (!hasRemote()) {
        photos.value.push(...imgs.map((x) => x.dataUrl)); draw();
        toast('Connect GitHub (Settings) to keep photos in the repository. Until then they stay in this browser only.', 6000);
        return;
      }
      pending.push(...imgs.map((x) => x.dataUrl)); draw();
      let done = 0;
      for (const [i, img] of imgs.entries()) {
        const path = `assets/uploads/visited/${pid}-${Date.now().toString(36)}${i}.webp`;
        try { await writeRemoteFile(path, img.base64, `Photo of ${nameOf()}`); freshImages.set(path, img.dataUrl); photos.value.push(path); done++; }
        catch (e) { toast(`Upload failed: ${e.message}`, 5000); break; }
        finally { pending = pending.filter((x) => x !== img.dataUrl); draw(); }
      }
      pending = pending.filter((x) => !imgs.some((y) => y.dataUrl === x)); draw();
      if (done) toast(`${done} ${done === 1 ? 'photo' : 'photos'} uploaded. Save to keep ${done === 1 ? 'it' : 'them'}.`);
    };
    const FAN = [['🌅', '#ef8a2b'], ['🛕', '#e0782f'], ['📸', '#3d6fe0'], ['🍜', '#e04848'], ['🌴', '#1f9d84']];
    const draw = () => {
      const all = [...photos.value, ...pending];
      const n = photos.value.length;
      if (!all.length) {
        box.replaceChildren(h('button', { type: 'button', class: 'media-empty', onclick: field.upload },
          h('span', { class: 'media-fan', 'aria-hidden': 'true' }, FAN.map(([e, c], i) => h('span', { class: `media-card c${i}`, style: `--k:${c}` }, e)),
            h('span', { class: 'media-fab' }, icon('image-plus', 26))),
          h('strong', null, 'Add photos'), h('small', null, 'From your library or camera')));
      } else {
        const shown = all.slice(0, 3);
        box.replaceChildren(
          h('button', { type: 'button', class: 'media-add', title: 'Add photos', 'aria-label': 'Add photos', onclick: field.upload }, icon('image-plus', 28)),
          h('button', { type: 'button', class: `media-stack n${shown.length}`, 'aria-label': `${n} ${n === 1 ? 'photo' : 'photos'}: reorder or remove`, onclick: () => this.photoManager(photos, field) },
            shown.map((src, i) => h('span', { class: `media-thumb t${i}` }, h('img', { src: imgSrc(src), alt: '', referrerpolicy: 'no-referrer' }))).reverse(),
            h('span', { class: 'media-pill' }, pending.length && !n ? 'Uploading' : `${n} ${n === 1 ? 'photo' : 'photos'}`, pending.length ? orb('working', 20, { label: 'Uploading…' }) : null)));
      }
      field.onDraw?.();
    };
    field.draw = draw;
    draw();
    return box;
  }

  // The photos of a visit in a sheet (like Polarsteps' "Step media"): a grid, the first one is the
  // cover, drag to reorder, ✕ removes one, "Add photos" at the bottom. Changes apply to the form
  // right away (it still needs Save); ✓ closes.
  photoManager(photos, field) {
    let dlg = null;
    const close = () => dlg?.querySelector('.dialog-x')?.click();
    const sub = h('p', { class: 'media-sub' });
    const grid = h('div', { class: 'media-grid' });
    const paint = () => {
      const n = photos.value.length;
      sub.textContent = `${n} ${n === 1 ? 'photo' : 'photos'}`;
      grid.replaceChildren(
        ...photos.value.map((src, i) => h('div', { class: 'media-cell' },
          h('img', { src: imgSrc(src), alt: '', referrerpolicy: 'no-referrer', draggable: 'false' }),
          i === 0 && h('span', { class: 'media-cover' }, 'Cover'),
          h('button', { type: 'button', class: 'photo-x', title: 'Remove photo', 'aria-label': 'Remove photo', onclick: () => { photos.value.splice(i, 1); field.draw(); } }, icon('x', 14)))),
        ...field.pending().map((src) => h('div', { class: 'media-cell busy' }, h('img', { src, alt: '' }), h('span', { class: 'media-busy' }, orb('working', 20, { label: 'Uploading…' })))));
    };
    field.onDraw = paint;
    paint();
    if (window.Sortable) new Sortable(grid, { animation: 160, draggable: '.media-cell:not(.busy)', delay: 120, delayOnTouchOnly: true,
      onEnd: (e) => { if (e.oldIndex === e.newIndex) return; const [m] = photos.value.splice(e.oldIndex, 1); photos.value.splice(e.newIndex, 0, m); field.draw(); } });
    const done = h('button', { type: 'button', class: 'icon-btn leg-save', title: 'Done', 'aria-label': 'Done', onclick: close }, icon('check', 22));
    const body = h('div', { class: 'media-sheet' }, sub,
      h('p', { class: 'media-info' }, icon('info', 20), 'Drag to reorder your photos. The first one is the cover.'),
      grid,
      h('div', { class: 'media-foot' }, h('button', { type: 'button', class: 'btn media-add-pill', onclick: field.upload }, icon('plus', 20), 'Add photos')));
    dlg = openDialog({ title: 'Photos', body, actions: [], headExtra: done });
    dlg.classList.add('vsheet-dialog', 'media-dialog');
    dlg.addEventListener('close', () => { field.onDraw = null; });
  }

  // "Visited" part of the place form: date, rating and photos. Photos are uploaded to the
  // repository (assets/uploads/visited/) right away; without GitHub they stay in this browser.
  visitedFields(it, pid, fields, inp, sec, row, f, refresh, adding, costEl) {
    const rating = (fields.rating = h('input', { type: 'hidden', value: it.rating || '' }));
    const stars = [1, 2, 3, 4, 5].map((n) => h('button', { type: 'button', class: 'star-opt', 'aria-label': `${n} of 5`, onclick: () => { rating.value = +rating.value === n ? '' : n; paint(); } }, '★'));
    const paint = () => stars.forEach((b, i) => b.classList.toggle('on', i < +rating.value));
    paint();
    const photos = (fields.photos = { value: [...(it.photos || [])] });
    const grid = this.photoField(photos, { pid, nameOf: () => fields.name?.value.trim() || 'a visited place' });
    fields.vtime = h('input', { type: 'time', value: it.time || '' });
    return sec('Visit', row(2, f('Time', fields.vtime), costEl),
      h('div', { class: 'field' }, h('span', null, 'Rating'), h('div', { class: 'stars' }, stars), rating),
      h('div', { class: 'field' }, h('span', null, 'Photos'), grid));
  }

  // Edit a booking in a modal; nothing changes until "Save changes".
  editReservation(id, typeOverride = null, draft = null) {
    const r = this.trip.reservations.find((x) => x.id === id);
    if (!r) return;
    const type = typeOverride || (RES_TYPES[r.type] ? r.type : 'other');
    let dlg = null;
    const form = this.reservationForm(type, id, (t, v) => { dlg?.close(); dlg?.remove(); this.editReservation(id, t, v); });
    form.fill(draft ? { ...draft, priceNote: draft.priceNote ?? r.priceNote } : r);
    dlg = openDialog({
      title: `Edit ${(RES_TYPES[type] || RES_TYPES.other).label.toLowerCase()}`,
      wide: true,
      body: form.el,
      actions: [
        { label: 'Delete', danger: true, left: true, onClick: () => {
          if (!confirm('Delete this booking?')) return false;
          this.open.delete(id);
          this.store.mutate((t) => { t.reservations = t.reservations.filter((y) => y.id !== id); });
          return true;
        } },
        { label: 'Cancel' },
        { label: 'Save changes', primary: true, onClick: () => {
          const built = buildReservation(type, cleanReservation(form.values()), this.cur);
          if (typeof built === 'string') { form.error(built); return false; }
          const managed = [...Object.keys(form.fields), 'currency', 'title'];
          this.store.mutate((t) => {
            const x = t.reservations.find((y) => y.id === id);
            if (!x) return;
            for (const k of managed) delete x[k];
            const { id: _id, ...rest } = built;
            Object.assign(x, rest, { type });
          });
          return true;
        } },
      ],
    });
  }

  // ---------------- Itinerary ----------------
  // The selected day of the itinerary (one day at a time): today when the trip is under way, else the
  // first day still to come, else the first day.
  currentDay() {
    const days = this.trip.days;
    if (!days.length) return null;
    if (!days.some((d) => d.date === this.day)) {
      const today = todayISO();
      this.day = (days.find((d) => d.date === today) || days.find((d) => d.date > today) || days[0]).date;
    }
    return this.day;
  }

  // Show another day: the strip, the page and the map follow. dir (-1/1) slides the page in.
  selectDay(date, dir = 0) {
    if (!this.trip.days.some((d) => d.date === date)) return;
    this.day = date;
    this._mapDay = date;
    this.slideDir = dir;
    if (this.tab !== 'itinerary') { this.tab = 'itinerary'; this.layout?.classList.remove('fab-hidden'); }
    this.renderContent();
    this.content.scrollTop = 0;
    this.setMapFocus(date);
    const btn = this.content.querySelector(`.side-day[data-key="${CSS.escape(date)}"]`);
    btn?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: dir ? 'smooth' : 'auto' });
  }

  stepDay(dir) {
    const days = this.trip.days;
    const i = days.findIndex((d) => d.date === this.currentDay());
    const next = days[i + dir];
    if (next) this.selectDay(next.date, dir);
  }

  renderItinerary() {
    const t = this.trip;
    if (!t.days.length) return h('section', { class: 'sec', id: 'sec-itinerary' }, h('p', { class: 'hint' }, 'Set the trip dates to see the days.'));
    const date = this.currentDay();
    const idx = t.days.findIndex((d) => d.date === date);
    const page = h('section', { id: 'sec-itinerary', class: `itinerary one-day${this.slideDir > 0 ? ' slide-next' : this.slideDir < 0 ? ' slide-prev' : ''}` }, this.renderDay(t.days[idx], idx));
    this.slideDir = 0;
    // Swipe left / right: the next / previous day. Passive listeners only (scrolling stays smooth);
    // a drag of a card (Sortable) or a swipe that starts in the day strip doesn't count.
    let x0 = null, y0 = 0;
    page.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || e.target.closest('.day-strip, input, textarea, .sortable-chosen')) { x0 = null; return; }
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    }, { passive: true });
    page.addEventListener('touchend', (e) => {
      if (x0 == null || this.dragFrom) { x0 = null; return; }
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.6) this.stepDay(dx < 0 ? 1 : -1);
    }, { passive: true });
    return page;
  }

  renderDay(day, idx) {
    const color = DAY_COLORS[idx % DAY_COLORS.length];
    const id = `day-${day.date}`;
    const places = day.items.filter(hasLL);
    const { start, end } = this.dayEnds(day);
    const legs = this.dayLegs(day);
    const stats = h('span', { class: 'day-stats-text' });
    if (legs.length) this.fillDayStats(day, stats);
    else stats.textContent = places.length ? '1 place' : '';
    const cost = day.items.reduce((a, it) => a + (it.cost || 0), 0);
    const days = this.trip.days;
    // Empty: nothing but blank notes.
    const empty = !day.items.some((x) => x.type !== 'note' || (x.text || '').trim());
    const arrow = (dir, ic, label) => h('button', { type: 'button', class: 'icon-btn day-step', title: label, 'aria-label': label, disabled: !days[idx + dir], onclick: () => this.stepDay(dir) }, icon(ic, 20));
    const add = () => this.placeDialog({ type: 'place', name: '', address: '' }, { addTo: day.date, withClaude: true });
    // Header: the date large (a tap opens daySheet()), previous / next day; the subtitle when
    // there is one, then the day's stats with its cost on the right.
    return h('section', { class: 'day', id, style: `--c:${color}` },
      h('div', { class: 'day-hd' },
        h('div', { class: 'day-hd-top' },
          // The day's own title (its "subtitle" field), typed in place; empty shows the short date.
          h('input', {
            class: 'day-hd-title day-title-input', value: day.subtitle || '', placeholder: shortDate(day.date), 'aria-label': `Title of ${fmtLong(day.date)}`,
            enterkeyhint: 'done', maxlength: 80,
            oninput: (e) => this.store.mutate((t) => { const x = t.days.find((y) => y.date === day.date); if (x) x.subtitle = e.target.value; }, { soft: true, coalesce: `${day.date}:subtitle` }),
            onkeydown: (e) => { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); },
          }),
          h('button', { type: 'button', class: 'icon-btn day-map', title: 'Show this day on the map', 'aria-label': 'Show this day on the map', onclick: () => { this.setMapFocus(day.date); if (this.layout.offsetWidth < 900 && !this.layout.classList.contains('show-map')) this.toggleMobileMap(); else this.map.shown?.(); } }, icon('map', 20)),
          // Phones: the day sheet; desktop: straight to the day's menu at the button.
          h('button', { type: 'button', class: 'icon-btn day-more', title: 'Day options', 'aria-label': 'Day options', onclick: (e) => (this.layout.offsetWidth < 900 ? this.daySheet(day.date) : this.dayMenu(e.currentTarget, day)) }, icon('more', 20)),
          arrow(-1, 'left', 'Previous day'), arrow(1, 'right', 'Next day')),
        (places.length > 0 || legs.length > 0 || cost > 0) && h('div', { class: 'day-hd-stats' }, h('span', null, (places.length > 0 || legs.length > 0) && stats, (places.length > 0 || legs.length > 0) && cost ? ' · ' : '', cost ? fmtMoney(cost, this.cur) : ''))),
      empty && (start || end)
        // Nothing planned, but you stayed somewhere: the hotel (or the move from one to the next).
        ? h('div', null,
          h('div', { class: 'day-chain' }, start && end && start.id !== end.id
            ? [this.stayStop(start, 'start', color), this.stayStop(end, 'end', color, start, day)]
            : this.stayStop(start || end, 'all', color)),
          h('div', { class: 'day-empty-mini' }, h('p', { class: 'hint' }, isPastDay(day.date) ? 'Nothing else added for this day.' : 'Nothing else planned yet.'),
            h('button', { type: 'button', class: 'btn', onclick: add }, icon('plus', 18), 'Add something')),
          h('div', { class: 'items empty-drop', 'data-list': day.date }))
        : empty
        ? h('div', { class: 'day-empty' },
          h('span', { class: 'vtile big date-tile', style: `--k:${color}`, 'aria-hidden': 'true' }, h('small', null, WEEKDAY.format(parseDate(day.date))), h('strong', null, parseDate(day.date).getUTCDate())),
          h('h3', null, 'Nothing planned yet'),
          h('p', { class: 'hint' }, isPastDay(day.date) ? 'This day has passed. You can still add what you did.' : 'Add a place, or drag one from To visit onto this day in the strip above.'),
          h('button', { type: 'button', class: 'btn primary', onclick: add }, icon('plus', 18), 'Add something'),
          h('div', { class: 'items empty-drop', 'data-list': day.date }))
        : h('div', { class: `day-chain${start ? ' has-start' : ''}${end ? ' has-end' : ''}` },
          start && this.stayStop(start, 'start', color),
          this.renderList(day.date, day.items, color, true, start),
          end && this.stayStop(end, 'end', color, legs.at(-1)?.a, day)));
  }

  // The stay a day starts or ends at: a bed in the timeline's circle, the hotel's card (its sheet
  // on tap) and, at the end, the leg back to it (its transport is the day's returnMode).
  stayStop(stay, which, color, prev = null, day = null) {
    const key = this.trip.days.find((d) => d.items.includes(stay))?.date || 'places';
    const label = { start: 'Start of the day', end: 'Back for the night', all: 'Stayed here' }[which];
    const wrap = h('div', { class: `items stay-list ${which}` }, h('div', { class: 'item stay-item' },
      prev && day && this.renderTravel(prev, stay, { mode: day.returnMode, onSave: (m) => this.store.mutate((t) => { const d = t.days.find((x) => x.date === day.date); if (d) d.returnMode = m; }) }),
      h('div', { class: 'prow has-pin' },
        h('span', { class: 'num stay-pin', style: `--c:${color}`, 'aria-hidden': 'true' }, icon('bed', 16)),
        h('button', { type: 'button', class: 'vcard stay-card', onclick: () => this.placeSheet(stay.id, key),
          onmouseenter: () => this.map.highlight(stay.id, true), onmouseleave: () => this.map.highlight(stay.id, false) },
        h('span', { class: 'vtile', style: `--k:${KIND_TINT.hotel || 'var(--color-primary)'}`, 'aria-hidden': 'true' }, KINDS.hotel.emoji),
        h('span', { class: 'vcard-main' }, h('span', { class: 'vcard-title' }, stay.name || 'Stay'), h('span', { class: 'vcard-sub' }, label)),
        h('span', { class: 'vcard-chev', 'aria-hidden': 'true' }, icon('right', 18))))));
    return wrap;
  }

  async fillDayStats(day, el) {
    const pts = day.items.filter(hasLL);
    const segs = this.dayLegs(day).map((l) => travel(l.a, l.b, l.mode));
    el.replaceChildren(orb('solving', 20, { label: 'Working out the travel times…' }));
    const rs = await Promise.all(segs);
    const dur = rs.reduce((s, r) => s + r.duration, 0), dist = rs.reduce((s, r) => s + r.distance, 0);
    el.textContent = [pts.length && `${pts.length} ${pts.length === 1 ? 'place' : 'places'}`, fmtDuration(dur), fmtDistance(dist)].filter(Boolean).join(' · ');
  }

  optimizeDay(date) {
    this.store.mutate((t) => {
      const items = listById(t, date);
      const slots = [], pts = [];
      items.forEach((it, i) => { if (hasLL(it)) { slots.push(i); pts.push(it); } });
      const order = optimizeOrder(pts);
      order.forEach((o, k) => { items[slots[k]] = pts[o]; });
    });
    toast('Places reordered by distance. Press Ctrl+Z to undo.');
  }

  // A day in a sheet: date, subtitle (editable), what the day holds, and its actions.
  daySheet(date) {
    const day = this.trip.days.find((x) => x.date === date);
    if (!day) return;
    const idx = this.trip.days.indexOf(day);
    const color = DAY_COLORS[idx % DAY_COLORS.length];
    const d = parseDate(date);
    const pts = day.items.filter(hasLL);
    const places = day.items.filter((x) => x.type !== 'note');
    const cost = day.items.reduce((a, it) => a + (it.cost || 0), 0);
    let dlg = null;
    const close = () => dlg?.querySelector('.dialog-x')?.click();
    const more = h('button', { type: 'button', class: 'icon-btn dialog-x sheet-more', title: 'Options', 'aria-label': 'Options', onclick: (ev) => {
      const at = fixedAnchor(ev.currentTarget);
      close(); this.dayMenu(at, day);
    } }, icon('more', 20));
    const subtitle = h('input', { value: day.subtitle || '', placeholder: 'e.g. Arrival in Bangkok, Ari',
      oninput: (e) => this.store.mutate((t) => { const x = t.days.find((y) => y.date === date); if (x) x.subtitle = e.target.value; }, { soft: true, coalesce: `${date}:subtitle` }) });
    const hasLegs = this.dayLegs(day).length > 0;
    const stats = h('span', null, hasLegs ? '' : `${places.length} ${places.length === 1 ? 'place' : 'places'}`);
    if (hasLegs) this.fillDayStats(day, stats);
    const action = (ic, label, fn, disabled) => h('button', { type: 'button', class: 'tile-opt day-act', disabled: !!disabled, onclick: () => { close(); fn(); } }, h('span', { class: 'tile-ic' }, icon(ic, 24)), h('span', { class: 'tile-label' }, label));
    const body = h('div', { class: 'vsheet' },
      h('span', { class: 'vtile big date-tile', style: `--k:${color}`, 'aria-hidden': 'true' }, h('small', null, WEEKDAY.format(d)), h('strong', null, d.getUTCDate())),
      h('h2', { class: 'vsheet-title' }, fmtLong(date)),
      h('p', { class: 'vsheet-sub' }, [`Day ${idx + 1} of ${this.trip.days.length}`, cost && fmtMoney(cost, this.cur)].filter(Boolean).join(' · ')),
      h('div', { class: 'form day-form' }, h('label', { class: 'field' }, h('span', null, 'Subtitle'), subtitle)),
      h('div', { class: 'vsheet-rows' }, h('div', { class: 'vsheet-row' }, h('span', { class: 'vsheet-ic' }, icon('route', 20)), h('div', null, h('strong', null, 'The day'), h('div', null, stats)))),
      h('div', { class: 'tile-grid day-acts' },
        action('map', 'Show on map', () => { this.setMapFocus(date); if (this.layout.offsetWidth < 900 && !this.layout.classList.contains('show-map')) this.toggleMobileMap(); }),
        action('route', 'Optimize', () => this.optimizeDay(date), pts.length < 3),
        action('external', 'Route', () => window.open(routeUrl(this.dayRoute(day).slice(0, 10)), '_blank', 'noopener'), this.dayRoute(day).length < 2),
        action('note', 'Add a note', () => this.addNote(date))));
    dlg = openDialog({ title: '', body, actions: [], headExtra: more });
    dlg.classList.add('vsheet-dialog');
    const before = day.subtitle || '';
    dlg.addEventListener('close', () => { if (subtitle.value !== before) this.renderContent(); });
  }

  dayMenu(anchor, day) {
    const pts = day.items.filter(hasLL);
    openMenu(anchor, [
      { label: 'Show only this day on the map', short: 'Map', icon: 'map', emoji: '🗺️', tile: true, onClick: () => { this.setMapFocus(day.date); if (this.layout.offsetWidth < 900 && !this.layout.classList.contains('show-map')) this.toggleMobileMap(); } },
      { label: 'Optimize the route', short: 'Optimize', icon: 'route', emoji: '🔀', tile: true, disabled: pts.length < 3, onClick: () => this.optimizeDay(day.date) },
      { label: 'Open the route in Google Maps', short: 'Route', icon: 'external', emoji: '🧭', tile: true, disabled: this.dayRoute(day).length < 2, onClick: () => window.open(routeUrl(this.dayRoute(day).slice(0, 10)), '_blank', 'noopener') },
      { label: 'Add a note', short: 'Note', icon: 'note', emoji: '📝', tile: true, onClick: () => this.addNote(day.date) },
      null,
      { label: 'Move all places to “To visit”', icon: 'list', disabled: !day.items.length, onClick: () => this.store.mutate((t) => { const d = t.days.find((x) => x.date === day.date); t.places.push(...d.items); d.items = []; }) },
      { label: 'Clear the day', icon: 'trash', danger: true, disabled: !day.items.length, onClick: () => { if (confirm('Delete all places from this day?')) this.store.mutate((t) => { t.days.find((x) => x.date === day.date).items = []; }); } },
    ]);
  }

  addRow(key) {
    return h('div', { class: 'add-row' },
      placeSearch({
        placeholder: key === 'places' ? 'Add a place to visit' : key === 'visited' ? 'Add a place you’ve been to' : 'Add a place',
        getViewbox: () => this.map.boundsBox(),
        onPick: (p) => this.addPlace(key, p),
      }),
      key !== 'visited' && h('button', { class: 'icon-btn', title: 'Add a note', onclick: () => this.addNote(key) }, icon('note')));
  }

  addPlace(key, p) {
    if (p.manual) {
      // Not found by the search: add it without a location and open it, so the address can be typed.
      this.placeDialog({ type: 'place', name: p.name, address: '' }, { addTo: key, focus: 'address' });
      return;
    }
    const it = { id: uid(), type: 'place', name: p.name, lat: p.lat, lng: p.lng, address: p.address || '' };
    it.kind = guessKind(it, p.kind || '');
    if (p.gmapsUrl) it.gmapsUrl = p.gmapsUrl;
    if (key === 'visited') it.date = todayISO();
    this.store.mutate((t) => listById(t, key).push(it));
    this.map.reveal(it.id);
    if (key === 'visited') toast(`“${it.name}” added.`, 6000, { label: 'Add notes & photos', onClick: () => this.editPlace(it.id) });
    else toast(`“${it.name}” added.`);
  }

  // Move a place's pin to the address typed for it.
  async placeFromAddress(id, address) {
    if (!address?.trim()) return;
    toast(h('span', { class: 'toast-orb' }, orb('searching', 20), 'Looking up the address…'), 8000);
    const r = await locateAddress(address, this.map.boundsBox());
    if (!r) { toast('Address not found on the map. Try a simpler form (area, city) or paste coordinates in the search.', 6000); return; }
    this.store.mutate((t) => { const f = findItem(t, id); if (f) { f.item.lat = +r.lat.toFixed(5); f.item.lng = +r.lng.toFixed(5); } });
    this.map.reveal(id);
    toast(r.approx ? `Exact address not found; placed at “${r.matched}”. Add more detail to the address for a more precise spot.` : 'Placed on the map from the address.', 6000);
  }

  addNote(key) {
    const it = { id: uid(), type: 'note', text: '' };
    this.store.mutate((t) => listById(t, key).push(it));
    this.content.querySelector(`.item[data-id="${it.id}"] textarea`)?.focus();
  }

  // Right-click on the map: the "Add a place" modal, with the name and address looked up.
  async addFromMap(ll) {
    const draft = { type: 'place', name: '', lat: +ll.lat.toFixed(5), lng: +ll.lng.toFixed(5), address: '' };
    const dlg = this.placeDialog(draft, { addTo: this.map.focus && this.trip.days.some((d) => d.date === this.map.focus) ? this.map.focus : 'places', namePlaceholder: 'Looking up the name…' });
    const r = await reverseGeocode(ll.lat, ll.lng).catch(() => null);
    dlg.prefill({ name: r?.name || '', address: r?.address || '' });
  }

  // ---------------- Items ----------------
  renderList(key, items, color, numbered, first = null) {
    const list = h('div', { class: `items${items.length ? '' : ' empty'}`, 'data-list': key });
    let n = 0, prev = first; // first: the stay the day starts at
    for (const it of items) {
      const num = hasLL(it) && numbered ? ++n : null;
      list.append(this.renderItem(it, { key, color, num, prev: numbered ? prev : null }));
      if (hasLL(it)) prev = it;
    }
    if (!items.length) list.append(h('div', { class: 'drop-hint' }, key === 'places' ? 'No ideas yet.' : 'Nothing planned. Add a place or drag one here.'));
    return list;
  }

  renderItem(it, { key, color, num, prev }) {
    const wrap = h('div', { class: `item${it.type === 'note' ? ' is-note' : ''}`, 'data-id': it.id });
    if (prev && hasLL(it)) wrap.append(this.renderTravel(prev, it));

    if (it.type === 'note') {
      wrap.append(h('div', { class: 'card note-card' },
        h('span', { class: 'note-ic' }, icon('note', 18)),
        h('textarea', {
          rows: 1, placeholder: 'Write a note…', value: it.text || '',
          oninput: (e) => { autosize(e.target); this.edit(it.id, { text: e.target.value }, 'text'); },
        }),
        h('button', { class: 'icon-btn', title: 'Delete note', onclick: () => this.removeItem(it.id) }, icon('x', 16))));
      return wrap;
    }

    // Itinerary: the numbered pin (same number as on the map) beside the card; To visit and
    // Visited: the kind tile on the card is enough.
    const pin = /^\d{4}-/.test(key) && h('button', {
      class: `num${hasLL(it) ? '' : ' nopin'}`, style: `--c:${color}`, title: hasLL(it) ? 'Show on map' : 'No location',
      onclick: (e) => { e.stopPropagation(); this.map.reveal(it.id); if (this.layout.offsetWidth < 900 && hasLL(it)) this.toggleMobileMap(); },
    }, h('span', null, num ?? (hasLL(it) ? '' : '?')));
    wrap.append(h('div', { class: `prow${pin ? ' has-pin' : ''}` }, pin, this.placeCard(it, key, pin ? (num ?? (hasLL(it) ? '' : '?')) : null)));
    return wrap;
  }

  // { mode, onSave(mode) } for a leg whose transport isn't b's travelMode (the way back to the stay).
  renderTravel(a, b, { mode: fixed, onSave } = {}) {
    const mode = (onSave ? fixed : b.travelMode) || defaultMode(a, b);
    const info = h('span', { class: 'travel-info' });
    const show = (r) => { info.textContent = `${r.estimated ? '~' : ''}${fmtDuration(r.duration)} · ${fmtDistance(r.distance)}`; };
    const c = cachedTravel(a, b, mode);
    if (c) show(c);
    else { info.replaceChildren(orb('connecting', 20, { label: 'Working out the travel time…' })); travel(a, b, mode).then(show); }
    // A shaded row on the timeline: mode icon ⌄ · time · distance (no mode name; the aria-label has it). A tap opens the leg: change the
    // transport or get directions.
    return h('button', { type: 'button', class: 'travel', 'aria-label': `${MODES[mode].label} from ${a.name || 'the previous stop'} to ${b.name || 'this stop'}`, onclick: () => this.legSheet(a, b, mode, onSave) },
      h('span', { class: 'travel-ic' }, icon(MODES[mode].icon, 18)),
      h('span', { class: 'travel-text' },
        h('span', { class: 'travel-sel' }, icon('down', 14)),
        h('span', { class: 'travel-dot', 'aria-hidden': 'true' }, ' · '), info));
  }

  // One leg of the day ("Change transport"): from → to, every way of travelling as an icon tile in
  // two scrolling rows (the picked one filled, its name, time and distance below), Directions,
  // and ✓ to keep the choice.
  legSheet(a, b, mode, onSave = null) {
    let dlg = null, pick = mode;
    const close = () => dlg?.querySelector('.dialog-x')?.click();
    const info = h('p', { class: 'leg-pick' });
    const paint = () => {
      tiles.forEach((t) => t.classList.toggle('on', t.dataset.mode === pick));
      const m = MODES[pick];
      const line = (r) => [m.label, r && `${r.estimated ? '~' : ''}${fmtDuration(r.duration)}`, r && fmtDistance(r.distance)].filter(Boolean).join(' · ');
      const c = cachedTravel(a, b, pick);
      info.replaceChildren(c ? line(c) : m.label);
      if (!c) travel(a, b, pick).then((r) => { if (pick === m.key || MODES[pick] === m) info.textContent = line(r); });
    };
    const tiles = Object.entries(MODES).map(([k, m]) => h('button', {
      type: 'button', class: 'leg-tile', 'data-mode': k, title: m.label, 'aria-label': m.label, onclick: () => { pick = k; paint(); },
    }, icon(m.icon, 26)));
    const end = (letter, p) => h('div', { class: 'leg-end' }, h('span', { class: 'leg-letter' }, letter), h('span', { class: 'leg-name' }, p.name || 'Stop'));
    const save = h('button', { type: 'button', class: 'icon-btn leg-save', title: 'Save', 'aria-label': 'Save', onclick: () => { close(); if (pick === mode) return; if (onSave) onSave(pick); else this.edit(b.id, { travelMode: pick }, 'mode', false); } }, icon('check', 22));
    const body = h('div', { class: 'leg-sheet' },
      h('div', { class: 'leg-ends' }, end('A', a), end('B', b)),
      h('div', { class: 'leg-grid', role: 'listbox', 'aria-label': 'How do you get there?' }, tiles),
      info);
    dlg = openDialog({ title: 'Change transport', body, actions: [], headExtra: save });
    dlg.classList.add('vsheet-dialog');
    paint();
    requestAnimationFrame(() => tiles.find((t) => t.dataset.mode === pick)?.scrollIntoView({ inline: 'center', block: 'nearest' }));
  }



  // Expanded place card: what the card face doesn't show, as a list, and an Edit button (modal).
  placeDetails(it, key) {
    const rows = [];
    const row = (label, ...value) => { if (value[0] == null || value[0] === '') return; rows.push(h('div', { class: 'rd-label' }, label), h('div', { class: 'rd-value' }, ...value)); };
    const K = KINDS[kindOf(it)];
    row('Type', `${K.emoji} ${K.label}`);
    row('Cost category', CATEGORIES[it.category]);
    if (key === 'visited') { row('Visited', [it.date && fmtLong(it.date), it.time].filter(Boolean).join(', ')); row('Rating', it.rating ? `${'★'.repeat(it.rating)}${'☆'.repeat(5 - it.rating)}` : null); }
    if (ACCESS[it.access]) row('Getting there', `${ACCESS[it.access].emoji} ${ACCESS[it.access].hint}`);
    row('Address', it.address);
    if (it.url && it.category !== 'lodging') { let host = it.url; try { host = new URL(it.url).hostname.replace(/^www\./, ''); } catch { /* keep */ } row('Link', h('a', { href: it.url, target: '_blank', rel: 'noopener' }, host, icon('external', 13))); }
    row('Notes', it.notes);
    row('Map', h('a', { href: placeUrl(it), target: '_blank', rel: 'noopener' }, 'Open in Google Maps', icon('external', 13)));
    const menuBtn = (cls) => h('button', { class: `icon-btn ${cls}`, type: 'button', title: 'Options', 'aria-label': 'Options', onclick: (e) => this.itemMenu(e.currentTarget, it, key) }, icon('more', 18));
    // Narrow screens: icon rows without labels (type and category on one line), menu on the last row.
    const one = { activity: 'Activity', beach: 'Beach', cafe: 'Café', hotel: 'Stay' }[kindOf(it)] || K.label.replace(/s$/, '');
    const irow = (ic, ...value) => h('div', { class: 'pd-row' }, h('span', { class: 'pd-ic' }, ic), h('div', { class: 'pd-val' }, ...value));
    let host = '';
    if (it.url && it.category !== 'lodging') { host = it.url; try { host = new URL(it.url).hostname.replace(/^www\./, ''); } catch { /* keep */ } }
    const mob = h('div', { class: 'pd-mob' },
      irow(h('span', { class: 'pd-emoji' }, K.emoji), [one, CATEGORIES[it.category]].filter(Boolean).join(' · ')),
      key === 'visited' && (it.date || it.rating) && irow(icon('check', 18), [it.date && fmtLong(it.date), it.time, it.rating && '★'.repeat(it.rating)].filter(Boolean).join(' · ')),
      ACCESS[it.access] && irow(h('span', { class: 'pd-emoji' }, ACCESS[it.access].emoji), ACCESS[it.access].hint),
      it.address && irow(icon('pin', 18), it.address),
      it.notes && irow(icon('note', 18), it.notes),
      host && irow(icon('link', 18), h('a', { href: it.url, target: '_blank', rel: 'noopener' }, host)),
      h('div', { class: 'pd-row pd-last' }, h('span', { class: 'pd-ic' }, icon('external', 18)),
        h('div', { class: 'pd-val' }, h('a', { href: placeUrl(it), target: '_blank', rel: 'noopener' }, 'Open in Google Maps')),
        menuBtn('pd-more')));
    return h('div', { class: 'res-details place-details', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'rd-grid pd-desk' }, rows),
      h('div', { class: 'pd-desk-menu' }, menuBtn('rd-edit')),
      mob);
  }

  // Edit a place in a modal; nothing changes until "Save changes". A changed address moves the pin.
  editPlace(id, opts = {}) {
    const found = findItem(this.trip, id);
    if (found) this.placeDialog(found.item, { ...opts, id });
  }

  // The place form, for "Edit place" (id) and "Add a place" (addTo = day date or 'places').
  // Returns { prefill(values) } to fill fields the user hasn't typed in yet.
  placeDialog(it, { id = null, addTo = null, focus = null, namePlaceholder = '', withClaude = false } = {}) {
    const adding = !id;
    const fields = {};
    const summaries = [];
    // Visit details (rating, photos) for a stop that's visited, or one added to a day that has begun.
    const isVis = () => (adding ? (target?.value === 'visited' || (/^\d{4}-/.test(target?.value || '') && target.value <= todayISO())) : !!findItem(this.trip, id)?.item.visited);
    const refresh = () => { for (const fn of summaries) fn(); stay.hidden = fields.category.value !== 'lodging'; visit.hidden = !stay.hidden || isVis(); if (visitedSec) visitedSec.hidden = !isVis() || !stay.hidden; };
    let visitedSec = null;
    const f = (label, el) => h('label', { class: 'field' }, h('span', null, label), el);
    const inp = (key, attrs = {}) => (fields[key] = h('input', { autocomplete: 'off', value: it[key] ?? '', oninput: refresh, ...attrs }));
    const sel = (key, opts) => (fields[key] = h('select', { onchange: refresh }, opts));
    const area = (key, ph) => (fields[key] = h('textarea', { rows: 3, placeholder: ph, value: it[key] || '', oninput: refresh }));
    const row = (n, ...kids) => h('div', { class: `row${n}` }, ...kids);
    const sec = (title, ...kids) => h('section', { class: 'rf-sec' }, title && h('h3', null, title), ...kids);
    const more = (title, summary, ...kids) => {
      const sum = h('span', { class: 'rf-sum' });
      summaries.push(() => { sum.textContent = summary(); });
      return h('details', { class: 'rf-more' },
        h('summary', null, h('span', { class: 'rf-more-title' }, title), sum, h('span', { class: 'rf-chev' }, icon('right', 18))),
        h('div', { class: 'rf-more-body' }, ...kids));
    };
    const val = (k) => fields[k].value.trim();
    const cost = () => f(`Cost (${this.cur})`, h('input', { type: 'number', min: 0, step: 'any', value: it.cost ?? '', oninput: (e) => { costs.forEach((c) => { if (c !== e.target) c.value = e.target.value; }); } }));
    const costA = cost(), costB = cost(), costC = cost();
    const costs = [costA.querySelector('input'), costB.querySelector('input'), costC.querySelector('input')];
    const kindSel = sel('kind', Object.entries(KINDS).map(([k, x]) => h('option', { value: k, selected: kindOf(it) === k }, `${x.emoji} ${x.label}`)));
    const catSel = sel('category', [h('option', { value: '' }, '—'), ...Object.entries(CATEGORIES).map(([k, x]) => h('option', { value: k, selected: it.category === k }, x))]);
    const visit = sec('Visit', row(3, f('Time', inp('time', { type: 'time' })), f('Duration (min)', inp('duration', { type: 'number', min: 0, step: 15 })), costA));
    const stay = sec('Stay',
      h('div', { class: 'row2 keep' }, f('Check-in', inp('checkIn', { type: 'date' })), f('Check-out', inp('checkOut', { type: 'date' }))),
      platformField(inp('platform', { placeholder: 'Other platform' })),
      costB);
    const addr = area('address', 'Street, area, city');
    const err = h('p', { class: 'hint err-text' });
    const t0 = this.trip;
    const target = adding ? h('select', { onchange: () => refresh() },
      h('option', { value: 'places', selected: addTo === 'places' }, 'To visit (not scheduled)'),
      t0.days.map((d) => h('option', { value: d.date, selected: addTo === d.date }, `${fmtLong(d.date)}${d.subtitle ? ` · ${d.subtitle}` : ''}`))) : null;
    const coords = h('small', { class: 'hint' }, hasLL(it) ? `Pin at ${it.lat.toFixed(5)}, ${it.lng.toFixed(5)}.` : '');
    // New place: suggestions under Name; a pick fills the name, type, address and the pin.
    if (adding) {
      const getBias = () => { try { const c = this.map.map.getCenter(); return { lat: c.lat, lng: c.lng }; } catch { return null; } };
      // Places entered before (anywhere in the trip, with their details): matched on the name.
      const getLocal = (q) => {
        const f = foldText(q);
        const t = this.trip, seen = new Set(), out = [];
        const lists = [['To visit', t.places], ...t.days.map((d) => [fmtDM(d.date), d.items])];
        for (const [where, list] of lists) for (const x of list) {
          if (x.type === 'note' || !x.name) continue;
          const n = foldText(x.name);
          if (!n.includes(f) || seen.has(n)) continue;
          seen.add(n);
          out.push({ saved: true, where, item: x, name: x.name, address: x.address || '', lat: x.lat, lng: x.lng, kind: kindOf(x), starts: n.startsWith(f) });
        }
        return out.sort((a, b) => b.starts - a.starts);
      };
      setTimeout(() => attachSuggest(fields.name, { getBias, getLocal, onPick: (r) => {
        if (r.saved) {
          // Copy what was filled in before; the date, rating and photos of a visit stay behind.
          const x = r.item;
          for (const k of ['name', 'address', 'notes', 'url', 'duration', 'time', 'platform']) if (fields[k] && x[k] != null && x[k] !== '') fields[k].value = x[k];
          if (x.cost != null) costs.forEach((c) => { c.value = x.cost; });
          if (x.category && fields.category) fields.category.value = x.category;
          if (fields.access) fields.access.value = x.access || '';
          if (hasLL(x)) { it.lat = x.lat; it.lng = x.lng; coords.textContent = `Pin at ${it.lat.toFixed(5)}, ${it.lng.toFixed(5)}.`; }
          if (x.gmapsUrl) it.gmapsUrl = x.gmapsUrl;
          fields.kind.value = kindOf(x);
          for (const k of Object.keys(fields)) touched.add(k);
          refresh();
          return;
        }
        fields.name.value = r.name || fields.name.value;
        if (r.address) fields.address.value = r.address;
        if (Number.isFinite(r.lat)) { it.lat = +(+r.lat).toFixed(6); it.lng = +(+r.lng).toFixed(6); coords.textContent = `Pin at ${it.lat.toFixed(5)}, ${it.lng.toFixed(5)}.`; }
        fields.kind.value = guessKind({ name: r.name }, r.kind || '');
        for (const k of ['name', 'address', 'kind']) touched.add(k);
        refresh();
      } }), 0);
    }
    const newId = adding ? uid() : id;
    visitedSec = this.visitedFields(it, newId, fields, inp, sec, row, f, refresh, adding, costC);
    const body = h('div', { class: 'form rform' },
      sec(null, row(2, f('Name', inp('name', { placeholder: namePlaceholder })), f('Place type', kindSel)), adding && f('Add to', target)),
      visitedSec, visit, stay,
      sec('Location', f('Address', addr), accessField(fields.access = h('input', { type: 'hidden', value: it.access || '' })), coords, h('small', { class: 'hint' }, adding ? (hasLL(it) ? '' : 'The pin is placed at this address when you add the place.') : 'When the address changes, the pin moves to it on save.')),
      h('div', { class: 'rf-rows' },
        more('Notes', () => val('notes').split('\n')[0], f('Notes', area('notes', 'Opening hours, tickets, tips…'))),
        more('Category and link', () => [CATEGORIES[val('category')], val('url') && 'Link added'].filter(Boolean).join(' · '),
          row(2, f('Cost category', catSel), f('Link', inp('url', { type: 'url', placeholder: 'https://' }))))),
      err);
    refresh();
    const okDate = (d) => !d || (/^\d{4}-\d{2}-\d{2}$/.test(d) && d >= '1950-01-01' && d <= '2150-12-31');
    const touched = new Set();

    // "From Claude (JSON)": one or more places from another conversation.
    let mode = 'manual', tabs = null, readPlaces = null, readGoogle = null;
    const jerr = h('p', { class: 'hint err-text' });
    if (adding && withClaude) {
      const ta = h('textarea', { class: 'import-text', rows: 9, placeholder: 'Paste Claude’s reply here (the JSON block)…' });
      const jlist = h('ul', { class: 'import-plan', hidden: true });
      const jtarget = h('select', null,
        h('option', { value: 'places', selected: addTo === 'places' }, 'To visit (not scheduled)'),
        h('option', { value: 'visited', selected: addTo === 'visited' }, 'Visited (each on its day)'),
        t0.days.map((d) => h('option', { value: d.date, selected: addTo === d.date }, `${fmtLong(d.date)}${d.subtitle ? ` · ${d.subtitle}` : ''}`)));
      readPlaces = () => {
        jerr.textContent = ''; jlist.hidden = true;
        if (!ta.value.trim()) return null;
        try {
          let data = extractJson(ta.value);
          if (data && !Array.isArray(data)) {
            if (Array.isArray(data.visited)) { jtarget.value = 'visited'; data = data.visited; }
            else data = Array.isArray(data.places) ? data.places : [data];
          }
          const items = data.map(cleanPlace).filter(Boolean);
          if (!items.length) throw new Error('The JSON contains no places with a name.');
          jlist.replaceChildren(...items.map((x) => {
            const old = x.id && findItem(t0, x.id);
            return h('li', { class: old ? 'upd' : 'add' }, h('strong', null, old ? '~' : '+'), ' ', `${KINDS[x.kind].emoji} ${x.name}`,
              h('span', { class: 'muted' }, old ? (hasLL(x) ? ' · new location' : ' · update') : hasLL(x) ? ' · on the map' : x.address ? ' · placed from the address' : ' · no location'));
          }));
          jlist.hidden = false;
          return { items, to: jtarget.value };
        } catch (e) { jerr.textContent = e.message; return null; }
      };
      ta.addEventListener('input', () => readPlaces());
      const json = h('div', { class: 'form' },
        h('p', { class: 'hint' }, 'Give Claude the instructions below in the conversation where you talked about these places, then paste the reply here. It can contain one or more places.'),
        h('div', { class: 'gap' },
          h('button', { type: 'button', class: 'btn small', onclick: () => copyText(jtarget.value === 'visited' ? visitedPrompt(t0) : placesPrompt(t0), 'Instructions copied. Paste them into a conversation with Claude.') }, icon('copy', 14), 'Copy instructions for Claude'),
          h('button', { type: 'button', class: 'btn small', onclick: async () => { try { ta.value = await navigator.clipboard.readText(); readPlaces(); } catch { toast('The browser does not allow reading the clipboard; paste with Ctrl+V.'); } } }, icon('download', 14), 'Paste from clipboard')),
        ta, h('label', { class: 'field plain-label' }, h('span', null, 'Add to'), jtarget), jlist, jerr);
      // "Google Maps list": the CSV of a saved list from Google Takeout.
      let gm = [];
      const gskip = new Set();
      const glist = h('ul', { class: 'import-plan', hidden: true });
      const gerr = h('p', { class: 'hint err-text' });
      const gtarget = jtarget.cloneNode(true);
      const known = [...t0.places, ...t0.days.flatMap((d) => d.items)].filter((x) => x.type !== 'note');
      // Same Google place: skipped. Same name only: listed, marked (two "Wat Pho" can be 700 km apart).
      const isKnown = (x) => !!x.placeKey && known.some((k) => placeKey(k.gmapsUrl) === x.placeKey);
      const sameName = (x) => known.some((k) => foldText(k.name) === foldText(x.name));
      const showList = () => {
        const fresh = gm.filter((x) => !x.known);
        glist.replaceChildren(
          ...fresh.map((x) => { const li = h('li', { class: 'add plan-row' },
            h('span', { class: 'plan-text' }, h('strong', null, '+'), ' ', `${KINDS[x.kind].emoji} ${x.name}`, x.notes ? h('span', { class: 'muted' }, ` · ${x.notes}`) : null,
              sameName(x) ? h('span', { class: 'warn-text' }, ' · you already have a place with this name') : null),
            h('button', { type: 'button', class: 'icon-btn plan-x', title: 'Leave out', onclick: () => { gskip.add(x); li.remove(); count(); } }, icon('x', 16))); return li; }),
          gm.some((x) => x.known) && h('li', { class: 'muted' }, `Already in your places, skipped: ${gm.filter((x) => x.known).map((x) => x.name).join(', ')}`));
        glist.hidden = !gm.length;
        count();
      };
      const count = () => {
        const n = gm.filter((x) => !x.known && !gskip.has(x)).length;
        gerr.textContent = !gm.length ? '' : n ? `${n} new places, placed exactly where Google shows them.` : 'All the places of this list are already in your trip: nothing to add.';
        gerr.className = 'hint';
      };
      const readCsv = (text) => {
        gskip.clear();
        try {
          gm = parseGoogleList(text).map((x) => ({ ...x, kind: guessKind({ name: x.name }), known: false }));
          gm.forEach((x) => { x.known = isKnown(x); });
          if (!gm.length) throw new Error('No places found in this file.');
          showList();
        } catch (e) { gm = []; glist.hidden = true; gerr.className = 'hint err-text'; gerr.textContent = e.message; }
      };
      const file = h('input', { type: 'file', accept: '.csv,text/csv', onchange: async (e) => { const f = e.target.files[0]; if (f) readCsv(await f.text()); } });
      const gpanel = h('div', { class: 'form' },
        h('p', { class: 'hint' }, 'Export your saved lists with Google Takeout (takeout.google.com → only “Saved”), unzip, and pick a list’s CSV file here.'),
        file, glist, h('label', { class: 'field plain-label' }, h('span', null, 'Add to'), gtarget), gerr);
      readGoogle = () => ({ items: gm.filter((x) => !x.known && !gskip.has(x)).map(({ known, placeKey: _k, ...x }) => x), to: gtarget.value, total: gm.length, known: gm.filter((x) => x.known).length });
      tabs = modeTabs([
        { key: 'manual', label: 'Manual', icon: 'edit', el: body },
        { key: 'json', label: 'From Claude (JSON)', icon: 'copy', el: json },
        { key: 'gmaps', label: 'Google Maps list', icon: 'map', el: gpanel },
      ], (k) => { mode = k; });
    }
    body.addEventListener('input', (e) => { for (const [k, x] of Object.entries(fields)) if (x === e.target) touched.add(k); });
    openDialog({
      title: adding ? 'Add a place' : 'Edit place',
      wide: true,
      body: tabs ? tabs.el : body,
      actions: [
        !adding && { label: 'Delete', danger: true, left: true, onClick: () => { if (!confirm('Delete this place?')) return false; this.removeItem(id); return true; } },
        { label: 'Cancel' },
        { label: adding ? 'Add' : 'Save changes', primary: true, onClick: () => {
          if (mode === 'gmaps') {
            const r = readGoogle();
            if (!r.items.length) {
              toast(r.total ? (r.known === r.total ? 'All the places of this list are already in your trip.' : 'Nothing left to add: you left out all the new places.') : 'Pick a Google Maps list (CSV) first.', 5000);
              return false;
            }
            this.addPlaces(r.items, r.to);
            return true;
          }
          if (mode === 'json') {
            const r = readPlaces();
            if (!r) { jerr.textContent ||= 'Paste the JSON from Claude first.'; return false; }
            // One place: fill the form so it can be checked before adding.
            if (r.items.length === 1 && !(r.items[0].id && findItem(t0, r.items[0].id))) {
              const x = r.items[0];
              if (hasLL(x)) { it.lat = x.lat; it.lng = x.lng; }
              for (const [k, el] of Object.entries(fields)) if (x[k] != null) el.value = x[k];
              costs.forEach((c) => { c.value = x.cost ?? ''; });
              target.value = r.to;
              refresh();
              tabs.set('manual');
              toast('The form has been filled in. Check it and press “Add”.');
              return false;
            }
            this.addPlaces(r.items, r.to);
            return true;
          }
          const lodging = val('category') === 'lodging';
          if (lodging && (!okDate(val('checkIn')) || !okDate(val('checkOut')))) { err.textContent = 'Check the dates: use the full year.'; return false; }
          if (lodging && val('checkIn') && val('checkOut') && val('checkOut') < val('checkIn')) { err.textContent = 'Check-out is before check-in.'; return false; }
          const num = (v) => (v === '' ? null : Number(v));
          const costV = (lodging ? costs[1] : isVis() ? costs[2] : costs[0]).value.trim();
          if (costV !== '' && !Number.isFinite(Number(costV))) { err.textContent = 'The cost must be a number.'; return false; }
          const patch = {
            name: val('name') || 'No name', kind: val('kind'), category: val('category'),
            time: lodging ? '' : val('time'), duration: lodging ? null : num(val('duration')), cost: num(costV),
            checkIn: lodging ? val('checkIn') : '', checkOut: lodging ? val('checkOut') : '', platform: lodging ? val('platform') : '',
            url: val('url'), notes: val('notes'), address: val('address'), access: val('access'),
          };
          if (isVis()) Object.assign(patch, { visited: true, time: lodging ? '' : val('vtime'), rating: num(val('rating')) || null, photos: fields.photos.value.length ? [...fields.photos.value] : null });
          const newAddress = patch.address && (adding ? !hasLL(it) : patch.address !== (it.address || ''));
          let pid = id;
          if (adding) {
            const x = { id: newId, type: 'place' };
            if (hasLL(it)) { x.lat = it.lat; x.lng = it.lng; }
            if (it.gmapsUrl) x.gmapsUrl = it.gmapsUrl;
            for (const [k, v] of Object.entries(patch)) if (v !== '' && v != null) x[k] = v;
            pid = x.id;
            this.store.mutate((t) => listById(t, target.value).push(x));
            if (hasLL(x)) this.map.reveal(x.id);
            toast(`“${x.name}” added.`);
          } else {
            this.store.mutate((t) => {
              const x = findItem(t, id)?.item;
              if (!x) return;
              for (const [k, v] of Object.entries(patch)) { if (v === '' || v == null) delete x[k]; else x[k] = v; }
            });
          }
          if (newAddress) this.placeFromAddress(pid, patch.address);
          return true;
        } },
      ].filter(Boolean),
    });
    setTimeout(() => { const el = focus === 'address' ? addr : fields.name; el.focus(); if (el.select && !adding) el.select(); }, 50);
    return {
      // Values found later (reverse geocoding); fields the user already typed in are kept.
      prefill: (v) => {
        for (const [k, x] of Object.entries(v)) if (fields[k] && !touched.has(k) && x) fields[k].value = x;
        if (v.name && !touched.has('kind')) fields.kind.value = guessKind({ name: v.name });
        fields.name.placeholder = '';
        refresh();
      },
    };
  }

  // Several places at once (from Claude). Those with only an address are looked up one by one.
  // Several places at once (from Claude, or a Google Maps list). An item whose id is already a
  // place updates it (e.g. coordinates from "fix locations"); the others are added. Places without
  // coordinates are looked up, one per second: by address, else by name (kept only if it matches).
  async addPlaces(items, to) {
    const exists = (x) => x.id && findItem(this.trip, x.id);
    const upd = items.filter(exists), add = items.filter((x) => !exists(x));
    if (to !== 'visited') for (const x of items) { delete x.date; delete x.rating; delete x.photos; }
    const made = add.map((x) => ({ type: 'place', ...x, id: uid() }));
    this.store.mutate((t) => {
      if (to === 'visited') {
        // Visits go to their day, marked visited (no day for that date: today, else To visit).
        for (const x of made) {
          const d = t.days.find((y) => y.date === x.date) || t.days.find((y) => y.date === todayISO());
          delete x.date; x.visited = true;
          (d ? d.items : t.places).push(x);
        }
        for (const x of upd) { x.visited = true; delete x.date; }
      } else listById(t, to).push(...made);
      for (const x of upd) {
        const f = findItem(t, x.id);
        for (const [k, v] of Object.entries(x)) if (k !== 'id' && k !== 'name' && v != null && v !== '') f.item[k] = v;
      }
    });
    toast([made.length && `${made.length} places added to ${listName(to)}`, upd.length && `${upd.length} updated`].filter(Boolean).join(', ') + '.');
    const R = this.tripRegion();
    const box = R ? [R.w - 2, R.n + 2, R.e + 2, R.s - 2] : null;
    let found = 0, tried = 0;
    for (const x of made.filter((y) => !hasLL(y))) {
      if (x.address) { await this.placeFromAddress(x.id, x.address); await new Promise((r) => setTimeout(r, 1100)); continue; }
      tried++;
      const hit = (await geocode(x.name, box, { bounded: !!box }).catch(() => [])).find((g) => sameEnough(x.name, g.address));
      await new Promise((r) => setTimeout(r, 1100)); // the geocoder allows one request per second
      if (hit) { found++; this.store.mutate((t) => { const f = findItem(t, x.id); if (f) { f.item.lat = +hit.lat.toFixed(5); f.item.lng = +hit.lng.toFixed(5); if (!f.item.address) f.item.address = hit.address.split(',').slice(1, 4).join(',').trim(); } }, { soft: true }); }
    }
    if (tried) toast(`Found ${found} of ${tried} on the map. For the rest: “Copy prompt to fix locations” in To visit.`, 7000);
  }

  // Places in "To visit" without a pin: a prompt for Claude/GPT that returns their coordinates.
  copyPlacesFixPrompt(list) {
    const rows = list.map((x) => Object.fromEntries(Object.entries({ id: x.id, name: x.name, address: x.address, notes: x.notes, google_maps: x.gmapsUrl }).filter(([, v]) => v)));
    const text = `Find the exact location of these places in Thailand (trip "${this.trip.title}"). For each one, look it up (web search, Google Maps; the google_maps link opens the exact place) and give its coordinates in decimal degrees with 5 decimals.
Reply with ONE \`\`\`json code block in exactly this format, one object per place, keeping each "id" and "name" as given:

[ { "id": "i_x", "name": "…", "lat": 13.74372, "lng": 100.48881, "address": "district, province" } ]

If you can't find the exact spot, give your best estimate and add "approx": true. Don't add other fields.

The places:
${JSON.stringify(rows, null, 1)}`;
    copyText(text, `Prompt copied for ${list.length} ${list.length === 1 ? 'place' : 'places'}. Paste it into Claude or GPT, then import the reply in To visit → Add → From Claude (JSON).`);
  }

  itemMenu(anchor, it, key) {
    // On phones the four `tile` actions show as tiles at the top of the sheet.
    openMenu(anchor, [
      { label: 'Edit', icon: 'edit', emoji: '✏️', tile: true, onClick: () => this.editPlace(it.id) },
      { label: 'Move…', short: 'Move', icon: 'right', emoji: '📦', tile: true, onClick: () => this.moveDialog(it, key) },
      { label: 'Show on map', short: 'Map', icon: 'crosshair', emoji: '🗺️', tile: true, disabled: !hasLL(it), onClick: () => { if (this.layout.offsetWidth < 900 && !this.layout.classList.contains('show-map')) this.toggleMobileMap(); this.map.reveal(it.id); } },
      { label: 'Open in Google Maps', short: 'Google Maps', icon: 'external', emoji: '🧭', tile: true, onClick: () => window.open(placeUrl(it), '_blank', 'noopener') },
      null,
      ...(this.canVisit(it) ? [{ label: it.visited ? 'Not visited' : 'Mark as visited', icon: 'check', onClick: () => this.setVisited(it.id, !it.visited) }] : []),
      { label: 'Duplicate', icon: 'copy', onClick: () => this.store.mutate((tr) => { const f = findItem(tr, it.id); f.list.splice(f.index + 1, 0, { ...structuredClone(f.item), id: uid() }); }) },
      { label: 'Delete', icon: 'trash', danger: true, onClick: () => this.removeItem(it.id) },
    ]);
  }

  // Pick where a place goes: "To visit" or a day. Past days are listed but greyed out.
  moveDialog(it, key) {
    const t = this.trip;
    let dlg = null;
    const move = (to) => {
      this.moveTo(it.id, to, key);
      dlg?.close(); dlg?.remove();
    };
    const opt = (to, swatch, label, sub, disabled) => h('button', {
      type: 'button', class: `move-opt${to === key ? ' current' : ''}`, disabled: disabled || to === key, onclick: () => move(to),
    }, h('span', { class: 'move-swatch', style: { background: swatch } }), h('span', { class: 'move-label' }, label, sub && h('small', null, sub)),
      to === key && h('small', { class: 'move-here' }, 'Here now'));
    dlg = openDialog({
      title: `Move “${it.name || 'place'}”`,
      body: h('div', { class: 'move-list' },
        opt('places', IDEA_COLOR, 'To visit', 'Not scheduled yet'),
        t.days.map((d, i) => opt(d.date, DAY_COLORS[i % DAY_COLORS.length], fmtLong(d.date), d.subtitle, isPastDay(d.date)))),
      actions: [{ label: 'Cancel' }],
    });
    const firstFuture = [...dlg.querySelectorAll('.move-opt')].find((b) => !b.disabled && b !== dlg.querySelector('.move-opt'));
    firstFuture?.scrollIntoView({ block: 'center' });
  }

  // A place can be marked visited when it sits on a day that has begun, or (from To visit) when the
  // trip is under way: it then goes to today.
  canVisit(it) {
    const f = findItem(this.trip, it.id);
    const today = todayISO();
    if (f?.day) return f.day.date <= today;
    return this.trip.days.some((d) => d.date === today);
  }

  setVisited(id, on = true) {
    const today = todayISO();
    let name = '';
    this.store.mutate((t) => {
      const f = findItem(t, id);
      if (!f) return;
      name = f.item.name;
      if (!f.day && on) { // To visit → today's day
        const d = t.days.find((x) => x.date === today);
        if (!d) return;
        const [x] = f.list.splice(f.index, 1);
        delete x.travelMode;
        d.items.push(x);
      }
      const x = findItem(t, id).item;
      if (on) x.visited = true; else delete x.visited;
    });
    if (on) toast(`“${name}” marked as visited.`, 6000, { label: 'Add notes & photos', onClick: () => this.editPlace(id) });
    else toast(`“${name}” is no longer marked as visited.`, 4000, { label: 'Undo', onClick: () => this.store.undo() });
  }

  // Move a place to "To visit" or a day ("visited" = mark it visited, see setVisited).
  moveTo(id, to, from) {
    if (to === 'visited') { this.setVisited(id, true); return; }
    this.store.mutate((tr) => {
      const f = findItem(tr, id);
      if (!f) return;
      const [x] = f.list.splice(f.index, 1);
      if (to === 'places') delete x.visited;
      listById(tr, to).push(x);
    });
    if (/^\d{4}-/.test(to) && from === 'places') toast(`Planned for ${fmtLong(to)}.`, 6000, { label: 'Show the day', onClick: () => this.selectDay(to) });
    else toast(`Moved to ${listName(to)}.`);
  }

  // Delete places at once, with Undo in the toast.
  removePlaces(ids) {
    const set = new Set(ids);
    ids.forEach((id) => this.open.delete(id));
    this.store.mutate((t) => {
      t.places = t.places.filter((x) => !set.has(x.id));
      if (t.visited) t.visited = t.visited.filter((x) => !set.has(x.id));
      for (const d of t.days) d.items = d.items.filter((x) => !set.has(x.id));
    });
    toast(ids.length === 1 ? 'Place deleted.' : `${ids.length} places deleted.`, 6000, { label: 'Undo', onClick: () => this.store.undo() });
  }

  areaMenu(anchor, a) {
    const showMap = () => { this.openArea(a.name); if (this.layout.offsetWidth < 900 && !this.layout.classList.contains('show-map')) this.toggleMobileMap(); };
    openMenu(anchor, [
      { label: 'Show on map', short: 'Map', icon: 'map', emoji: '🗺️', tile: true, onClick: showMap },
      { label: 'Find stays here', short: 'Stays', icon: 'bed', emoji: '🏨', tile: true, onClick: () => {
        this.compare.near = { name: a.name, lat: a.lat, lng: a.lng, radiusKm: a.radiusKm, places: a.places.map((p) => ({ lat: p.lat, lng: p.lng })) };
        this.setTab('compare');
      } },
      null,
      { label: `Delete all ${a.places.length} ${a.places.length === 1 ? 'place' : 'places'} in ${a.name}`, icon: 'trash', danger: true, onClick: () => {
        if (!confirm(`Delete the ${a.places.length} places of “${a.name}” from To visit?`)) return;
        this.closeAreas(false);
        this.removePlaces(a.places.map((p) => p.id));
      } },
    ]);
  }

  removeItem(id) {
    this.open.delete(id);
    this.store.mutate((t) => { const f = findItem(t, id); if (f) f.list.splice(f.index, 1); });
    toast('Deleted. Press Ctrl+Z to undo.');
  }

  // While dragging: grey out everything that can't take the item, and let the
  // sidebar's day list act as drop targets (drop = append to that day).
  startDrag(fromKey) {
    this.dragFrom = fromKey;
    this.sideTarget = null;
    this.layout.classList.add('dragging');
    window.getSelection?.()?.removeAllRanges();
    const mark = (el, key) => el.classList.toggle('no-drop', isPastDay(key) && key !== fromKey);
    this.content.querySelectorAll('.side-day').forEach((el) => mark(el, el.dataset.key));
    this.content.querySelectorAll('.day').forEach((el) => mark(el, el.id.slice(4)));
    this.onDragMove = (e) => {
      const pt = e.touches ? e.touches[0] : e;
      const el = document.elementFromPoint(pt.clientX, pt.clientY)?.closest('.side-day');
      const ok = el && !el.classList.contains('no-drop') ? el : null;
      if (this.sideHover !== ok) {
        this.sideHover?.classList.remove('drop-hover');
        ok?.classList.add('drop-hover');
        this.sideHover = ok;
      }
      this.sideTarget = ok?.dataset.key || null;
    };
    document.addEventListener('pointermove', this.onDragMove, true);
    document.addEventListener('mousemove', this.onDragMove, true);
    document.addEventListener('touchmove', this.onDragMove, { capture: true, passive: true });
  }

  endDrag() {
    document.removeEventListener('pointermove', this.onDragMove, true);
    document.removeEventListener('mousemove', this.onDragMove, true);
    document.removeEventListener('touchmove', this.onDragMove, { capture: true });
    this.layout.classList.remove('dragging');
    this.sideHover?.classList.remove('drop-hover');
    this.sideHover = null;
    document.querySelectorAll('.no-drop').forEach((el) => el.classList.remove('no-drop'));
    const target = this.sideTarget;
    this.sideTarget = null;
    return target;
  }

  moveToDay(id, date) {
    let name = '';
    this.store.mutate((t) => {
      const f = findItem(t, id);
      const day = t.days.find((d) => d.date === date);
      if (!f || !day) return;
      const [x] = f.list.splice(f.index, 1);
      if (f.list !== day.items) delete x.travelMode;
      day.items.push(x);
      name = x.name || 'The note';
    });
    this.renderContent();
    if (name) toast(`“${name}” moved to ${fmtLong(date)}.`);
  }

  initSortables() {
    this.sortables = [...this.content.querySelectorAll('.items[data-list]')].map((el) => new Sortable(el, {
      // Nothing can be moved into a past day (reordering inside it is still allowed).
      group: { name: 'items', pull: true, put: (to) => !isPastDay(to.el.dataset.list) },
      scroll: true,
      bubbleScroll: true,
      animation: 150,
      draggable: '.item',
      filter: 'input, textarea, select, a, .card-more, .num, .travel, .editor',
      preventOnFilter: false,
      delay: 200,
      delayOnTouchOnly: true,
      forceFallback: true,
      fallbackTolerance: 4,
      ghostClass: 'ghost',
      chosenClass: 'chosen',
      onStart: (evt) => this.startDrag(evt.from.dataset.list),
      // Uses ids and the dropped item's visible neighbours, so it also works when a list is filtered.
      onEnd: (evt) => {
        const sideTarget = this.endDrag();
        if (sideTarget) { this.moveToDay(evt.item.dataset.id, sideTarget); return; }
        const from = evt.from.dataset.list, to = evt.to.dataset.list;
        if (from === to && evt.oldIndex === evt.newIndex) return;
        const sib = (el, dir) => { let n = el[dir]; while (n && !n.classList?.contains('item')) n = n[dir]; return n?.dataset.id; };
        const id = evt.item.dataset.id, nextId = sib(evt.item, 'nextElementSibling'), prevId = sib(evt.item, 'previousElementSibling');
        this.store.mutate((t) => {
          const f = findItem(t, id);
          if (!f) return;
          const [x] = f.list.splice(f.index, 1);
          if (from !== to) delete x.travelMode;
          const b = listById(t, to);
          let i = nextId ? b.findIndex((y) => y.id === nextId) : -1;
          if (i < 0 && prevId) { const p = b.findIndex((y) => y.id === prevId); i = p < 0 ? -1 : p + 1; }
          if (i < 0) b.push(x); else b.splice(i, 0, x);
        });
      },
    }));
  }

  // ---------------- Budget ----------------
  // Every cost of the trip as one entry: bookings and places (itinerary, To visit, Visited).
  budgetEntries() {
    const t = this.trip;
    const out = [];
    for (const r of t.reservations) {
      if (!r.cost) continue;
      const T = RES_TYPES[r.type] || RES_TYPES.other;
      const info = this.resInfo(r);
      out.push({ kind: 'res', id: r.id, cat: T.cat, name: info.title, emoji: T.emoji, cost: r.cost, cur: r.currency || t.currency, date: (r.start || '').slice(0, 10) });
    }
    const place = (it, date) => { if (it.type !== 'note' && it.cost) out.push({ kind: 'place', id: it.id, cat: CATEGORIES[it.category] ? it.category : 'activities', name: it.name || 'Place', emoji: KINDS[kindOf(it)].emoji, cost: it.cost, cur: t.currency, date }); };
    t.days.forEach((d) => d.items.forEach((it) => place(it, d.date)));
    t.places.forEach((it) => place(it, ''));
    return out;
  }

  // Budget: a summary card (total, limit and progress), then the categories, other currencies and
  // the days as compact cards; each opens a sheet with what makes it up, and an entry opens its own sheet.
  renderBudget() {
    const t = this.trip;
    const all = this.budgetEntries();
    const main = all.filter((e) => e.cur === t.currency);
    const foreign = all.filter((e) => e.cur !== t.currency);
    const total = main.reduce((a, e) => a + e.cost, 0);
    const sum = (list) => list.reduce((a, e) => a + e.cost, 0);
    const money = (v, c = t.currency) => fmtMoney(v, c);
    const cats = Object.keys(CATEGORIES).map((k) => ({ k, list: main.filter((e) => e.cat === k) })).filter((c) => c.list.length).sort((a, b) => sum(b.list) - sum(a.list));
    const pct = t.budget ? Math.round((total / t.budget) * 100) : null;

    const openEntry = (e) => (e.kind === 'res' ? this.resSheet(this.trip.reservations.find((r) => r.id === e.id)) : this.placeSheet(e.id, findItem(this.trip, e.id)?.visited ? 'visited' : findItem(this.trip, e.id)?.day?.date || 'places'));
    const entriesSheet = (title, list, cur = t.currency) => {
      let dlg = null;
      const sorted = [...list].sort((a, b) => b.cost - a.cost);
      const body = h('div', { class: 'vsheet' },
        h('span', { class: 'vtile big', style: `--k:${BUDGET_TINT[list[0]?.cat] || '#3d6fe0'}`, 'aria-hidden': 'true' }, BUDGET_EMOJI[list[0]?.cat] || '💰'),
        h('h2', { class: 'vsheet-title' }, title),
        h('p', { class: 'vsheet-sub' }, `${money(sum(list), cur)} · ${list.length} ${list.length === 1 ? 'item' : 'items'}`),
        h('div', { class: 'vsheet-rows budget-entries' }, sorted.map((e) => h('button', { type: 'button', class: 'bentry', onclick: () => { dlg?.querySelector('.dialog-x')?.click(); setTimeout(() => openEntry(e), 50); } },
          h('span', { class: 'bentry-emoji', 'aria-hidden': 'true' }, e.emoji),
          h('span', { class: 'bentry-main' }, h('span', { class: 'bentry-name' }, e.name), e.date && h('span', { class: 'bentry-sub' }, fmtDM(e.date))),
          h('span', { class: 'bentry-cost' }, money(e.cost, e.cur)), h('span', { class: 'vcard-chev' }, icon('right', 16))))));
      dlg = openDialog({ title: '', body, actions: [] });
      dlg.classList.add('vsheet-dialog');
    };
    const card = ({ emoji, tint, title, sub, value, share, onOpen }) => h('button', { type: 'button', class: 'vcard', onclick: onOpen },
      h('span', { class: 'vtile', style: `--k:${tint}`, 'aria-hidden': 'true' }, emoji),
      h('span', { class: 'vcard-main' }, h('span', { class: 'vcard-title' }, title), sub && h('span', { class: 'vcard-sub' }, sub),
        share != null && h('span', { class: 'bshare' }, h('span', { style: { width: `${Math.max(2, share)}%`, background: tint } }))),
      h('span', { class: 'vcard-cost' }, value),
      h('span', { class: 'vcard-chev', 'aria-hidden': 'true' }, icon('right', 18)));

    const summary = h('div', { class: 'budget-hero' },
      h('div', { class: 'overline' }, t.budget ? 'Planned of your budget' : 'Planned spending'),
      h('div', { class: 'budget-total' }, money(total)),
      t.budget ? [h('div', { class: 'bar big' }, h('div', { class: `fill${total > t.budget ? ' over' : ''}`, style: { width: `${Math.min(100, pct)}%` } })),
        h('div', { class: 'budget-hero-sub' }, `${pct}% of ${money(t.budget)} · ${total > t.budget ? `${money(total - t.budget)} over` : `${money(t.budget - total)} left`}`)]
        : h('div', { class: 'budget-hero-sub' }, 'No limit set'),
      foreign.length > 0 && h('div', { class: 'budget-hero-sub' }, `+ ${[...new Set(foreign.map((e) => e.cur))].map((c) => money(sum(foreign.filter((e) => e.cur === c)), c)).join(' + ')} in other currencies`),
      h('button', { type: 'button', class: 'btn small budget-edit', onclick: () => this.budgetSettings() }, icon('edit', 14), 'Currency and limit'));

    const days = t.days.map((d) => ({ d, list: main.filter((e) => e.date === d.date && e.kind === 'place') })).filter((x) => x.list.length);
    const body = h('div', { class: 'budget-v2' }, summary,
      !all.length && h('p', { class: 'hint' }, 'Add costs to places (in each place’s editor) or to bookings.'),
      cats.length > 0 && h('div', { class: 'budget-group' }, h('h3', { class: 'visited-date' }, 'By category'),
        h('div', { class: 'vlist' }, cats.map(({ k, list }) => card({ emoji: BUDGET_EMOJI[k], tint: BUDGET_TINT[k], title: CATEGORIES[k],
          sub: `${list.length} ${list.length === 1 ? 'item' : 'items'} · ${total ? Math.round((sum(list) / total) * 100) : 0}%`, value: money(sum(list)), share: total ? (sum(list) / total) * 100 : 0,
          onOpen: () => entriesSheet(CATEGORIES[k], list) })))),
      foreign.length > 0 && h('div', { class: 'budget-group' }, h('h3', { class: 'visited-date' }, 'Other currencies'),
        h('p', { class: 'hint' }, `Not converted to ${t.currency}.`),
        h('div', { class: 'vlist' }, [...new Set(foreign.map((e) => e.cur))].map((c) => { const list = foreign.filter((e) => e.cur === c); return card({ emoji: '💱', tint: '#7d5fc4', title: c,
          sub: list.map((e) => e.name).slice(0, 2).join(', ') + (list.length > 2 ? '…' : ''), value: money(sum(list), c), onOpen: () => entriesSheet(`In ${c}`, list, c) }); }))),
      days.length > 0 && h('div', { class: 'budget-group' }, h('h3', { class: 'visited-date' }, 'By day'),
        h('div', { class: 'vlist' }, days.map(({ d, list }) => card({ emoji: '📅', tint: '#3d6fe0', title: fmtLong(d.date), sub: [d.subtitle, `${list.length} ${list.length === 1 ? 'item' : 'items'}`].filter(Boolean).join(' · '),
          value: money(sum(list)), onOpen: () => entriesSheet(fmtLong(d.date), list) })))));
    return this.section('sec-budget', 'Budget', body);
  }

  // Currency and spending limit, in a sheet.
  budgetSettings() {
    const t = this.trip;
    const cur = h('input', { value: t.currency, maxlength: 3, style: { textTransform: 'uppercase' } });
    const limit = h('input', { type: 'number', min: 0, step: 'any', value: t.budget ?? '', placeholder: 'No limit' });
    const err = h('p', { class: 'hint err-text' });
    openDialog({
      title: 'Budget',
      body: h('div', { class: 'form' }, h('div', { class: 'row2 keep' }, h('label', { class: 'field' }, h('span', null, 'Currency'), cur), h('label', { class: 'field' }, h('span', null, `Limit (${t.currency})`), limit)),
        h('small', { class: 'hint' }, 'Costs in other currencies are listed apart, not converted.'), err),
      actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: () => {
        const c = cur.value.trim().toUpperCase();
        if (!validCurrency(c)) { err.textContent = 'Invalid currency code (e.g. EUR, USD, THB).'; return false; }
        this.setTrip({ currency: c, budget: limit.value === '' ? null : +limit.value }, 'budget', false);
        return true;
      } }],
    });
  }

  // ---------------- Menus ----------------
  share() {
    const url = location.href;
    const done = () => toast('Link copied. Anyone who opens it sees the latest version published on GitHub Pages.');
    if (navigator.share && matchMedia('(pointer: coarse)').matches) navigator.share({ title: this.trip.title, url }).catch(() => {});
    else navigator.clipboard?.writeText(url).then(done, () => prompt('Copy the link:', url));
  }

  tripMenu(anchor) {
    // On phones the four `tile` actions show as tiles at the top of the sheet.
    const phone = this.layout.offsetWidth < 900;
    const st = this.store;
    openMenu(anchor, [
      ...(phone ? [
        { label: 'Undo', icon: 'undo', disabled: !(st.canUndo?.() ?? st.past?.length), onClick: () => st.undo() },
        { label: 'Redo', icon: 'redo', disabled: !(st.canRedo?.() ?? st.future?.length), onClick: () => st.redo() },
        null] : []),
      { label: 'Trip dates', short: 'Dates', icon: 'calendar', emoji: '🗓️', tile: true, onClick: () => this.editDates() },
      { label: this.trip.notes ? 'Edit the trip note' : 'Add a note', short: 'Note', icon: 'note', emoji: '📝', tile: true, onClick: () => this.editNotes() },
      { label: 'Reload from GitHub', short: 'Reload', icon: 'refresh', emoji: '🔄', tile: true, onClick: () => this.ctrl.reloadRemote() },
      { label: 'All trips', icon: 'home', emoji: '🏠', tile: true, onClick: () => { location.hash = '#/'; } },
      null,
      { label: 'Import stays from Claude', icon: 'bed', onClick: () => { this.setTab('compare'); this.compare.openImport(); } },
      { label: 'Export JSON', icon: 'download', onClick: () => this.ctrl.exportJSON() },
      { label: 'Import JSON (replaces the trip)', icon: 'upload', onClick: () => this.ctrl.importJSON() },
      { label: 'Export for Google My Maps (KML)', icon: 'map', onClick: () => this.ctrl.exportKML() },
      { label: 'GitHub settings', icon: 'settings', onClick: () => this.ctrl.openSettings() },
      null,
      { label: 'Delete the trip', icon: 'trash', danger: true, onClick: () => this.ctrl.deleteTrip() },
    ]);
  }
}
