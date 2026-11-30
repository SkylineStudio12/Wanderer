/* global Sortable */
import {
  h, icon, chevBtn, pickImage, parseDate, fmtDayMonthYear, fmtLong, fmtShort, fmtDM, fmtDuration, fmtDistance, fmtMoney, fmtDateTime,
  hasLL, haversine, uid, autosize, toast, LOGO_SVG,
} from './utils.js';
import { DAY_COLORS, IDEA_COLOR, CATEGORIES, KINDS, kindOf, guessKind, RES_TYPES, VEHICLE_TYPES, vehicleOf, rentalDays, importedType, findItem, listById, normalizeTrip } from './store.js';
import { TripMap } from './map.js';
import { hasRemote, writeRemoteFile } from './sync.js';
import { MODES, travel, cachedTravel, defaultMode, directionsUrl, routeUrl, placeUrl, optimizeOrder } from './routing.js';
import { openMenu, openDialog, placeSearch, reverseGeocode, geocode, locateAddress, extractJson, modeTabs } from './ui.js';
import { CompareView, parsePayload, parseBookingsPayload } from './compare.js';
import { loadAirports, airportsReady, airport, airportsList, route as flightRoute, airlineCode, logoUrl, aircraftUrl, durationMin } from './flights.js';

const PLATFORMS = ['Booking.com', 'Agoda', 'Airbnb', 'Hotels.com', 'Expedia', 'Trip.com', 'Direct with the hotel'];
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
const groupTitle = (text) => h('div', { class: 'form-group-title' }, text);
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
      h('button', { class: 'mobile-toggle', onclick: () => this.toggleMobileMap() }, icon('map', 18), h('span', null, 'Map')));
    this.root.replaceChildren(this.layout);
    this.initMapResizer();

    this.map = new TripMap(mapEl, {
      onMarkerClick: (id) => this.revealItem(id),
      onMapClick: (ll) => this.addFromMap(ll),
    });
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
    this.statusEl.textContent = st.label;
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

  toggleMapPane() {
    this.layout.classList.toggle('no-map');
    setTimeout(() => this.map.map.invalidateSize(), 50);
  }

  // An import waiting from a #/import/... link (see app.js).
  checkPendingImport() {
    let raw = null;
    try { raw = sessionStorage.getItem('hoinar:pendingImport'); sessionStorage.removeItem('hoinar:pendingImport'); } catch { /* ignore */ }
    if (!raw) return;
    const bookings = parseBookingsPayload(raw, isBookingType);
    if (bookings) { this.previewBookings(bookings.reservations); return; }
    try { this.compare.preview(parsePayload(raw)); } catch (e) { toast(e.message, 5000); }
  }

  toggleMobileMap() {
    const on = this.layout.classList.toggle('show-map');
    const btn = this.layout.querySelector('.mobile-toggle');
    btn.replaceChildren(icon(on ? 'list' : 'map', 18), h('span', null, on ? 'List' : 'Map'));
    setTimeout(() => { this.map.map.invalidateSize(); if (on) this.map.shown(); }, 50);
  }

  setMapFocus(key) {
    this.map.setFocus(key, this.trip);
    this.mapAllBtn.hidden = !key;
    this.content.querySelectorAll('.side-day').forEach((el) => el.classList.toggle('focused', el.dataset.key === key));
  }

  scrollTo(id) {
    const tab = { 'sec-res': 'res', 'sec-places': 'places', 'sec-compare': 'compare', 'sec-budget': 'budget' }[id] || (id === 'sec-itinerary' || id.startsWith('day-') ? 'itinerary' : null);
    if (tab && tab !== this.tab) { this.tab = tab; this.renderContent(); }
    if (id.startsWith('sec-')) { this.scrollToTabs(); return; }
    const el = this.content.querySelector(`#${CSS.escape(id)}`);
    if (!el) return;
    if (this.layout.classList.contains('show-map')) this.toggleMobileMap();
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  revealItem(id) {
    const where = (this.trip.compare || []).some((x) => x.id === id) ? 'compare' : findItem(this.trip, id)?.day ? 'itinerary' : findItem(this.trip, id) ? 'places' : null;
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
      col?.querySelector('.cmp-card')?.classList.add('flash-card');
      setTimeout(() => col?.querySelector('.cmp-card')?.classList.remove('flash-card'), 1500);
      return;
    }
    const f = findItem(this.trip, id);
    if (f?.day && this.collapsed.has(f.day.date)) { this.collapsed.delete(f.day.date); this.renderContent(); }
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
    if (this.tab === 'itinerary') { this.map.clearOverlay(); return; }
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
      const places = t.places.filter(hasLL).filter((x) => this.placeFilter === 'all' || kindOf(x) === this.placeFilter)
        .map((x) => ({ id: x.id, name: x.name, lat: x.lat, lng: x.lng, emoji: KINDS[kindOf(x)].emoji }));
      spec = { key: `places:${this.placeFilter}:${places.map((x) => x.id)}`, places };
    } else if (this.tab === 'compare') {
      const g = this.compare.group;
      this.locateCompared(g);
      const stays = (t.compare || []).filter((x) => hasLL(x) && (!g || x.group === g)).map((x) => ({
        id: x.id, name: x.name, lat: x.lat, lng: x.lng, label: x.name, compare: true, favorite: x.favorite,
        sub: x.pricePerNight != null ? `${fmtMoney(x.pricePerNight, x.currency || t.currency)}/night` : '',
      }));
      spec = { key: `compare:${g}:${stays.map((x) => x.id)}`, stays };
    } else if (this.tab === 'budget') {
      const budget = this.spendingByCity();
      spec = { key: `budget:${budget.map((c) => c.city)}`, budget };
    }
    this.map.showOverlay(spec);
  }

  // Compared stays without coordinates: find them from the address (one request per second,
  // as OpenStreetMap's search asks), then store them so the map can show them.
  async locateCompared(group) {
    if (this.locating) return;
    const todo = (this.trip.compare || []).filter((x) => !hasLL(x) && (x.address || x.name) && (!group || x.group === group) && !this.geoTried?.has(x.id));
    if (!todo.length) return;
    this.locating = true;
    this.geoTried ||= new Set();
    try {
      for (const x of todo) {
        this.geoTried.add(x.id);
        const queries = [x.address, `${x.name}, ${x.area || ''}`].filter(Boolean);
        let hit = null;
        for (const q of queries) {
          hit = (await geocode(q).catch(() => []))[0];
          await new Promise((r) => setTimeout(r, 1100));
          if (hit) break;
        }
        if (hit) this.store.mutate((t) => { const y = t.compare.find((z) => z.id === x.id); if (y) { y.lat = +hit.lat.toFixed(5); y.lng = +hit.lng.toFixed(5); } }, { soft: true });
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

  // Booking.com-style card for a stay: photo, name, area and map link, room and booking details,
  // price for the whole stay on the right. Address, platform and cost fall back to the matching
  // accommodation place in the itinerary.
  // Vehicle rental, same layout as the stay cards: photo, vehicle, company and city,
  // dates and days, price. Deposit, rating and notes live in "Details".
  rentalCard(r, { toggle, open, details = null }) {
    const V = VEHICLE_TYPES[vehicleOf(r)];
    const cur = r.currency || this.cur;
    const n = rentalDays(r);
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    const ph = () => h('div', { class: 'scard-emoji', 'aria-hidden': 'true' }, V.emoji);
    return h('div', { class: `scard is-vehicle${open ? ' open' : ''}`, onclick: toggle },
      h('div', { class: 'scard-img' },
        r.image ? h('img', { src: imgSrc(r.image), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(ph()) }) : ph()),
      h('div', { class: 'scard-main' },
        h('div', { class: 'scard-title' }, r.vehicle || r.title || V.label),
        h('div', { class: 'scard-loc' }, [r.company, r.city].filter(Boolean).join(' · ') || V.label),
        h('div', { class: 'scard-dates' }, r.start ? [fmtRange(r.start, r.end), n && `${n} ${n === 1 ? 'day' : 'days'}`].filter(Boolean).join(' · ') : 'No dates yet')),
      h('div', { class: 'scard-aside' },
        r.cost != null ? h('div', { class: 'scard-price' }, fmtMoney(r.cost, cur)) : h('div', { class: 'scard-sub' }, 'Price not added yet'),
        r.cost != null && n > 1 && h('div', { class: 'scard-sub' }, `${fmtMoney(r.cost / n, cur)} per day`),
        chevBtn(open, toggle)),
      details);
  }

  // Flight, same layout as the stay cards: aircraft, route, flight number and airline,
  // date, times and duration, price. Booking code, seats and notes live in the details.
  flightCard(r, { toggle, open, details = null }) {
    const { from, to } = flightRoute(r);
    const A = airport(from), B = airport(to);
    const code = airlineCode(r);
    const logo = logoUrl(code);
    const img = aircraftUrl(r);
    const dur = durationMin(r);
    const number = r.flightNumber || (r.title || '').match(/^[A-Z0-9]{2}\s?\d{1,4}/)?.[0] || '';
    const place = (c, ap) => (ap?.city ? `${ap.city} (${c})` : c);
    const title = from && to ? `${place(from, A)} → ${place(to, B)}` : (r.title || number || 'Flight');
    const time = (x) => (x && x.length > 10 ? x.slice(11, 16) : '');
    const t1 = time(r.start), t2 = time(r.end);
    const days = r.start && r.end ? Math.round((Date.parse(r.end.slice(0, 10)) - Date.parse(r.start.slice(0, 10))) / 864e5) : 0;
    const times = t1 && t2 ? `${t1} → ${t2}${days > 0 ? ` (+${days})` : ''}` : t1 || '';
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    const ph = () => h('div', { class: 'scard-emoji', 'aria-hidden': 'true' }, logo ? h('img', { src: logo, alt: '', class: 'scard-logo' }) : '✈️');
    return h('div', { class: `scard is-vehicle is-transit${open ? ' open' : ''}`, onclick: toggle },
      h('div', { class: 'scard-img' }, img ? h('img', { src: img, alt: r.aircraft || '', loading: 'lazy', onerror: (e) => e.target.replaceWith(ph()) }) : ph()),
      h('div', { class: 'scard-main' },
        h('div', { class: 'scard-title' }, title),
        h('div', { class: 'scard-loc' },
          logo && h('img', { src: logo, alt: '', class: 'scard-airline' }),
          [number, r.airline].filter(Boolean).join(' · ') || 'Flight'),
        h('div', { class: 'scard-dates' }, [r.start ? fmtRange(r.start) : 'No date yet', times, dur && fmtDuration(dur * 60)].filter(Boolean).join(' · '))),
      h('div', { class: 'scard-aside' },
        r.cost != null ? h('div', { class: 'scard-price' }, fmtMoney(r.cost, r.currency || this.cur)) : h('div', { class: 'scard-sub' }, 'Price not added yet'),
        chevBtn(open, toggle)),
      details);
  }

  // Train, bus, ferry and other bookings, same layout as the stay cards: route, times, date and
  // duration, price. Booking code, price note and notes live in "Details".
  transitCard(r, { toggle, open, details = null }) {
    const T = RES_TYPES[r.type];
    const cur = r.currency || this.cur;
    const time = (x) => (x && x.length > 10 ? x.slice(11, 16) : '');
    const t1 = time(r.start), t2 = time(r.end);
    // Trains, buses and ferries travel (wide side-view tile, "Departs"); activities and
    // other bookings happen somewhere (square photo, "Starts").
    const moving = ['train', 'bus', 'boat'].includes(r.type);
    const times = t1 && t2 ? `${t1} → ${t2}` : t1 ? `${moving ? 'Departs' : 'Starts'} ${t1}` : t2 ? `${moving ? 'Arrives' : 'Ends'} ${t2}` : (moving ? T.label : 'All day');
    const mins = t1 && t2 ? (Date.parse(`${r.end}:00Z`) - Date.parse(`${r.start}:00Z`)) / 60000 : NaN;
    const sameDay = !r.end || r.end.slice(0, 10) === r.start?.slice(0, 10);
    const date = r.start ? fmtRange(r.start, sameDay ? null : r.end) : '';
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    const ph = () => h('div', { class: 'scard-emoji', 'aria-hidden': 'true' }, T.emoji);
    const image = r.image || DEFAULT_IMAGES[r.type];
    return h('div', { class: `scard${moving ? ' is-vehicle is-transit' : ''}${open ? ' open' : ''}`, onclick: toggle },
      h('div', { class: 'scard-img' },
        image ? h('img', { src: imgSrc(image), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(ph()) }) : ph()),
      h('div', { class: 'scard-main' },
        h('div', { class: 'scard-title' }, r.title || T.label),
        h('div', { class: 'scard-loc' }, times),
        h('div', { class: 'scard-dates' }, [date || 'No date yet', mins > 0 && fmtDuration(mins * 60)].filter(Boolean).join(' · '))),
      h('div', { class: 'scard-aside' },
        r.cost != null ? h('div', { class: 'scard-price' }, fmtMoney(r.cost, cur)) : h('div', { class: 'scard-sub' }, 'Price not added yet'),
        chevBtn(open, toggle)),
      details);
  }

  // Accommodation card: photo, name, city + map link, dates and nights, price.
  // Everything else (room, platform, code, notes) lives in "Details".
  stayCard(r, { toggle, open, details = null }) {
    const b = this.bookedStays().find((x) => x.id === r.id);
    const p = b?.place || {};
    const cityM = (r.title || '').match(/\(([^)]+)\)\s*$/);
    const name = (r.title || 'Stay').replace(/\s*\([^)]*\)\s*$/, '');
    // City: the one in brackets in the title, else the city of the nearest airport.
    let city = cityM?.[1] || '';
    if (!city && hasLL(p) && airportsReady()) {
      let best = null, bd = Infinity;
      for (const a of airportsList()) { const d = haversine(p, a); if (d < bd) { bd = d; best = a; } }
      if (best && bd < 120000) city = best.city;
    }
    const n = r.start && r.end ? Math.round((Date.parse(r.end.slice(0, 10)) - Date.parse(r.start.slice(0, 10))) / 864e5) : 0;
    const cost = r.cost ?? p.cost;
    const cur = r.cost != null ? (r.currency || this.cur) : this.cur;
    const image = r.image || p.image;
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    const ph = () => h('div', { class: 'cmp-ph' }, icon('bed', 30));
    return h('div', { class: `scard${open ? ' open' : ''}`, onclick: toggle },
      h('div', { class: 'scard-img' },
        image ? h('img', { src: imgSrc(image), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(ph()) }) : ph()),
      h('div', { class: 'scard-main' },
        h('div', { class: 'scard-title' }, name),
        (city || b) && h('div', { class: 'scard-loc' },
          city && h('span', null, city),
          city && b && h('span', { 'aria-hidden': 'true' }, '·'),
          b && h('button', { class: 'link-btn', onclick: stop(() => this.map.reveal(r.id)) }, 'Map')),
        r.start && h('div', { class: 'scard-dates' }, [fmtRange(r.start, r.end), n && `${n} ${n === 1 ? 'night' : 'nights'}`].filter(Boolean).join(' · '))),
      h('div', { class: 'scard-aside' },
        cost != null ? h('div', { class: 'scard-price' }, fmtMoney(cost, cur)) : h('div', { class: 'scard-sub' }, 'Price not added yet'),
        cost != null && n > 1 && h('div', { class: 'scard-sub' }, `${fmtMoney(cost / n, cur)} per night`),
        chevBtn(open, toggle)),
      details);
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
        class: `side-day${this.map.focus === d.date ? ' focused' : ''}${d.date < today ? ' past' : ''}${d.date === today ? ' today' : ''}`,
        'data-key': d.date,
        title: [fmtLong(d.date), d.subtitle, names.length ? names.join(' • ') : 'Nothing planned'].filter(Boolean).join('\n'),
        style: `--c:${color}`,
        onclick: () => { this.scrollTo(`day-${d.date}`); this.setMapFocus(d.date); },
      },
      h('span', { class: 'ds-wd' }, WEEKDAY.format(dt).replace('.', '')),
      h('span', { class: 'ds-num' }, dt.getUTCDate()),
      h('span', { class: `ds-bar${names.length ? ' on' : ''}` })));
    }
    return strip;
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
      { key: 'res', label: 'Bookings', icon: 'ticket' },
      { key: 'places', label: 'To visit', icon: 'pin' },
      { key: 'itinerary', label: 'Itinerary', icon: 'calendar' },
      { key: 'compare', label: 'Compare stays', icon: 'bed' },
      { key: 'budget', label: 'Budget', icon: 'wallet' },
    ];
  }

  setTab(key, { scroll = true } = {}) {
    if (this.tab === key) return;
    this.tab = key;
    this.renderContent();
    if (scroll) this.content.scrollTop = 0;
  }

  // Keep the section's start in view (used when jumping to a section).
  scrollToTabs() { this.content.scrollTop = 0; }

  // The trip's menu: a vertical rail of icons on the left; the name appears on hover.
  renderTabs() {
    this.rail.replaceChildren(...this.tabs().map((tb) => h('button', {
      class: `rail-btn${this.tab === tb.key ? ' on' : ''}`, 'aria-label': tb.label, 'aria-current': this.tab === tb.key ? 'page' : null,
      onclick: () => this.setTab(tb.key),
    }, icon(tb.icon, 22), h('span', { class: 'rail-tip', role: 'tooltip' }, tb.label))));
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
      actions && h('div', { class: 'sec-head' }, actions),
      body);
  }

  renderPanel() {
    switch (this.tab) {
      case 'res': return this.section('sec-res', 'Bookings', this.renderReservations(), {
        actions: h('button', { class: 'btn small', onclick: (e) => this.addReservationMenu(e.currentTarget) }, icon('plus', 16), 'Add'),
      });
      case 'places': return h('div', { class: 'tab-split' }, this.renderDayStrip({ futureOnly: true }), h('div', { class: 'tab-main' }, this.section('sec-places', 'To visit', this.renderPlaces())));
      case 'compare': return this.compare.render();
      case 'budget': return this.renderBudget();
      default: return h('div', { class: 'tab-split' }, this.renderDayStrip(), h('div', { class: 'tab-main' }, this.renderItinerary()));
    }
  }

  renderPlaces() {
    const t = this.trip;
    const items = t.places;
    const places = items.filter((x) => x.type !== 'note');
    const present = Object.keys(KINDS).filter((k) => places.some((x) => kindOf(x) === k));
    if (this.placeFilter !== 'all' && !present.includes(this.placeFilter)) this.placeFilter = 'all';
    const shown = this.placeFilter === 'all' ? items : places.filter((x) => kindOf(x) === this.placeFilter);
    const tab = (k, emoji, label, n) => h('button', {
      class: `kind-tab${this.placeFilter === k ? ' on' : ''}`, title: `${label} (${n})`,
      'aria-pressed': String(this.placeFilter === k),
      onclick: () => { this.placeFilter = k; this.renderContent(); },
    }, h('span', { class: 'kind-emoji', 'aria-hidden': 'true' }, emoji), h('span', { class: 'kind-label' }, label));
    return h('div', null,
      h('p', { class: 'hint' }, 'Ideas not scheduled yet. Drag them onto a day of the itinerary.'),
      places.length > 1 && h('div', { class: 'kind-tabs', role: 'toolbar', 'aria-label': 'Filter by type of place' },
        tab('all', '🗺️', 'All', places.length),
        present.map((k) => tab(k, KINDS[k].emoji, KINDS[k].label, places.filter((x) => kindOf(x) === k).length))),
      this.renderList('places', shown, IDEA_COLOR, false),
      this.addRow('places'));
  }

  // ---------------- Reservations ----------------
  addReservationMenu(anchor) {
    openMenu(anchor, Object.entries(RES_TYPES).map(([k, v]) => ({ label: v.label, icon: v.icon, onClick: () => this.reservationDialog(k) })));
  }

  // Validates and saves a list of { type, v }. Returns an error message, or null when saved.
  addReservations(list) {
    const made = [];
    for (const [i, { type: ty, v }] of list.entries()) {
      const r = buildReservation(ty, { ...v }, this.cur);
      if (typeof r === 'string') return list.length > 1 ? `Booking ${i + 1}: ${r}` : r;
      made.push(r);
    }
    this.store.mutate((t) => t.reservations.push(...made));
    const firstFlight = made.find((r) => r.type === 'flight');
    if (firstFlight) this.focusFlight = firstFlight.id;
    if (this.tab !== 'res') this.setTab('res'); else this.renderContent();
    toast(made.length === 1 ? `${(RES_TYPES[made[0].type] || RES_TYPES.other).label} added.` : `${made.length} bookings added.`);
    return null;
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

  // New bookings are filled in a modal; nothing is saved until "Add".
  reservationDialog(type) {
    const T = RES_TYPES[type] || RES_TYPES.other;
    let mode = 'manual';
    let pending = null; // bookings parsed from JSON, waiting for "Add"

    const fields = {};
    const f = (label, el, hint) => h('label', { class: 'field' }, h('span', null, label), el, hint);
    const inp = (key, attrs = {}) => (fields[key] = h('input', { ...attrs }));
    const upper = (key, ph) => inp(key, { maxlength: 3, placeholder: ph, style: { textTransform: 'uppercase' }, autocomplete: 'off' });
    const err = h('p', { class: 'hint err-text' });

    // Airport codes: show the airport name as you type (needs the airport list).
    const aptHint = (key) => {
      const el = h('small', { class: 'apt-hint' });
      const show = () => {
        const a = airport(fields[key].value.trim());
        el.textContent = fields[key].value.trim().length === 3 ? (a ? `${a.name}, ${a.city}` : 'Unknown code') : '';
      };
      loadAirports().then(() => { fields[key].addEventListener('input', show); show(); });
      return el;
    };

    const dateType = type === 'hotel' ? 'date' : 'datetime-local';
    const rental = type === 'rental';
    const calc = h('small', { class: 'hint' });
    const recalc = () => {
      const cur = (fields.currency?.value.trim().toUpperCase() || this.cur);
      calc.textContent = rentalSummary({ start: fields.start.value, end: fields.end.value, cost: fields.cost.value }, validCurrency(cur) ? cur : this.cur);
    };
    const pair = (key) => { const x = dateTimeInput('', recalc); fields[key] = x; return x.el; };
    const manual = h('div', { class: 'form' },
      rental && [
        groupTitle('What & where'),
        h('div', { class: 'row3' },
          f('Vehicle type', (fields.vehicleType = h('select', null, vehicleOptions('scooter')))),
          f('Vehicle', inp('vehicle', { placeholder: 'Honda Click 160' })),
          f('Company', inp('company', { placeholder: 'Nice Rental' }))),
        h('div', { class: 'row2' },
          f('City', inp('city', { placeholder: 'Chiang Rai' })),
          f('Link', inp('url', { type: 'url', placeholder: 'https://' }))),
        h('div', { class: 'row2' },
          f('Title (optional)', inp('title', { placeholder: 'Built from the vehicle and company when empty' })),
          f('Photo link', inp('image', { type: 'url', placeholder: 'https://…/photo.jpg' }))),
        groupTitle('When'),
        h('div', { class: 'row2' }, f('Pick-up (time optional)', pair('start')), f('Return (time optional)', pair('end'))),
        groupTitle('Money'),
        h('div', { class: 'row2' },
          f('Total cost', inp('cost', { type: 'number', min: 0, step: 'any', oninput: recalc })),
          f('Currency', inp('currency', { maxlength: 3, placeholder: this.cur, style: { textTransform: 'uppercase' }, oninput: recalc }))),
        h('div', { class: 'row2' },
          f('Deposit', inp('deposit', { type: 'number', min: 0, step: 'any' })),
          f('Deposit type', inp('depositType', { placeholder: 'cash, passport, passport copy…' }))),
        calc,
        groupTitle('Verdict'),
        f('Rating', (fields.rating = h('select', null, ratingOptions('')))),
        f('Notes', (fields.notes = h('textarea', { rows: 2, placeholder: 'One short line about the vehicle or the shop' }))),
        err],
      !rental && [
      type === 'flight' && [
        h('div', { class: 'row3' },
          f('Flight', inp('flightNumber', { placeholder: 'TK 1040', autocomplete: 'off' })),
          f('From (IATA)', upper('from', 'OTP'), aptHint('from')),
          f('To (IATA)', upper('to', 'IST'), aptHint('to'))),
        h('div', { class: 'row2' }, f('Departure (local time)', inp('start', { type: dateType })), f('Arrival (local time)', inp('end', { type: dateType }))),
        h('div', { class: 'row3' },
          f('Airline', inp('airline', { placeholder: 'Turkish Airlines' })),
          f('Aircraft', inp('aircraft', { placeholder: 'Airbus A330' })),
          f('Aircraft code (ICAO)', inp('aircraftCode', { placeholder: 'A333', style: { textTransform: 'uppercase' } }))),
        h('div', { class: 'row3' },
          f('Seats', inp('seat', { placeholder: '11A, 11B' })),
          f('Cabin', inp('cabin', { placeholder: 'Economy' })),
          f('Duration (min)', inp('durationMin', { type: 'number', min: 0, placeholder: 'e.g. 90' })))],
      type !== 'flight' && [
        f(type === 'hotel' ? 'Property name' : 'Title', inp('title', { placeholder: T.label })),
        h('div', { class: 'row2' },
          f(type === 'hotel' ? 'Check-in' : 'Start', inp('start', { type: dateType })),
          f(type === 'hotel' ? 'Check-out' : 'End', inp('end', { type: dateType })))],
      type === 'hotel' && f('Platform', inp('platform', { list: 'res-platforms', placeholder: 'Booking.com, Agoda…' })),
      type === 'hotel' && h('datalist', { id: 'res-platforms' }, PLATFORMS.map((p) => h('option', { value: p }))),
      h('div', { class: 'row3' },
        f('Booking code', inp('confirmation', { autocomplete: 'off' })),
        f('Cost', inp('cost', { type: 'number', min: 0, step: 'any' })),
        f('Currency', inp('currency', { maxlength: 3, placeholder: this.cur, style: { textTransform: 'uppercase' } }))),
      f('Price note', inp('priceNote', { placeholder: 'e.g. for 2 people' })),
      f('Link', inp('url', { type: 'url', placeholder: 'https://' })),
      f('Notes', (fields.notes = h('textarea', { rows: 2 }))),
      err]);

    // ---- "From Claude (JSON)" tab ----
    const ta = h('textarea', { class: 'import-text', rows: 9, placeholder: 'Paste Claude’s reply here (the JSON block)…' });
    const jerr = h('p', { class: 'hint err-text' });
    const jlist = h('ul', { class: 'import-plan', hidden: true });
    const json = h('div', { class: 'form' },
      h('p', { class: 'hint' }, 'Give Claude the booking confirmation (email, PDF, screenshot) together with the instructions below, then paste the reply here. It can contain one or more bookings.'),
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

    const fill = (v) => {
      for (const [k, el] of Object.entries(fields)) {
        if (v[k] == null) continue;
        el.value = el.type === 'date' ? String(v[k]).slice(0, 10) : el.type === 'datetime-local' && String(v[k]).length === 10 ? `${v[k]}T00:00` : v[k];
        el.dispatchEvent(new Event('input'));
      }
    };
    const tabs = modeTabs([
      { key: 'manual', label: 'Manual', icon: 'edit', el: manual },
      { key: 'json', label: 'From Claude (JSON)', icon: 'copy', el: json },
    ], (k) => { mode = k; });

    const add = (list) => this.addReservations(list);

    openDialog({
      title: `Add: ${T.label.toLowerCase()}`,
      wide: true,
      body: tabs.el,
      actions: [{ label: 'Cancel' }, {
        label: 'Add', primary: true,
        onClick: () => {
          if (mode === 'json') {
            const items = pending || readJson();
            if (!items) { jerr.textContent ||= 'Paste the JSON from Claude first.'; return false; }
            // One booking of this type: fill the form so you can check it before saving.
            if (items.length === 1 && items[0].type === type) { fill(items[0].v); tabs.set('manual'); toast('The form has been filled in. Check it and press “Add”.'); return false; }
            const e = add(items);
            if (e) { jerr.textContent = e; return false; }
            return true;
          }
          const v = Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value.trim()]));
          const e = add([{ type, v: cleanReservation(v) }]);
          if (e) { err.textContent = e; return false; }
          return true;
        },
      }],
    });
    setTimeout(() => manual.querySelector('input')?.focus(), 50);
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
      h('div', { class: 'res-list' }, shown.map((r) => this.renderReservation(r))));
  }

  renderReservation(r) {
    const isOpen = this.open.has(r.id);
    const flight = r.type === 'flight', stay = r.type === 'hotel', rental = r.type === 'rental';
    const other = !flight && !stay && !rental; // trains, ferries, activities, other
    const toggle = () => {
      if (isOpen) { this.open.delete(r.id); if (this.focusFlight === r.id) this.focusFlight = null; }
      else { this.open.add(r.id); if (flight) this.focusFlight = r.id; }
      this.renderContent();
    };
    const details = isOpen ? this.resDetails(r) : null;
    const opts = { toggle, open: isOpen, details };
    return h('div', { class: `res is-card${isOpen ? ' open' : ''}${flight ? ' is-flight' : ''}` },
      flight && this.flightCard(r, opts),
      stay && this.stayCard(r, opts),
      rental && this.rentalCard(r, opts),
      other && this.transitCard(r, opts));
  }

  // The expanded part of a booking card: the details as a list, and an Edit button (modal).
  resDetails(r) {
    const cur = r.currency || this.cur;
    const rows = [];
    const row = (label, ...value) => { if (value[0] == null || value[0] === '') return; rows.push(h('div', { class: 'rd-label' }, label), h('div', { class: 'rd-value' }, ...value)); };
    const copyBtn = (text) => h('button', { class: 'icon-btn rd-copy', type: 'button', title: 'Copy', 'aria-label': 'Copy', onclick: () => copyText(text, 'Copied.') }, icon('copy', 15));
    row('Booking code', r.confirmation, r.confirmation && copyBtn(r.confirmation));
    if (r.type === 'flight') { row('Seats', r.seat); row('Cabin', r.cabin); row('Aircraft', r.aircraft); }
    if (r.type === 'hotel') {
      const p = this.bookedStays().find((x) => x.id === r.id)?.place || {};
      row('Platform', r.platform || p.platform);
      row('Room', r.room);
    }
    if (r.type === 'rental') {
      if (r.deposit != null) row('Deposit', `${fmtMoney(r.deposit, cur)}${r.depositType ? ` (${r.depositType})` : ''}`);
      else row('Deposit', r.depositType);
      if (Number.isInteger(r.rating)) row('Rating', h('span', { class: 'rd-stars' }, stars(r.rating)));
    }
    row('Price note', r.priceNote);
    if (r.url) { let host = r.url; try { host = new URL(r.url).hostname.replace(/^www\./, ''); } catch { /* keep */ } row('Link', h('a', { href: r.url, target: '_blank', rel: 'noopener' }, host, icon('external', 13))); }
    row('Notes', r.notes);
    return h('div', { class: 'res-details', onclick: (e) => e.stopPropagation() },
      rows.length ? h('div', { class: 'rd-grid' }, rows) : h('div', { class: 'rd-empty' }, 'No other details yet.'),
      h('button', { class: 'icon-btn rd-edit', type: 'button', title: 'Edit booking', 'aria-label': 'Edit booking', onclick: () => this.editReservation(r.id) }, icon('edit', 18)));
  }

  // Photo of a booking in the Edit modal: preview, "Change image" (upload), photo link, remove.
  imageField(r, upd) {
    const def = DEFAULT_IMAGES[r.type];
    const preview = h('div', { class: 'img-field-preview' });
    const link = h('input', { type: 'url', value: r.image && !r.image.startsWith('data:') ? r.image : '', placeholder: 'or paste a photo link: https://…/photo.jpg' });
    const show = () => {
      const src = r.image || def;
      preview.replaceChildren(src
        ? h('img', { src: imgSrc(src), alt: '', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(h('span', { class: 'img-field-ph' }, (RES_TYPES[r.type] || RES_TYPES.other).emoji)) })
        : h('span', { class: 'img-field-ph' }, r.type === 'rental' ? VEHICLE_TYPES[vehicleOf(r)].emoji : (RES_TYPES[r.type] || RES_TYPES.other).emoji));
      remove.hidden = !r.image;
      note.textContent = !r.image && def ? `Default ${RES_TYPES[r.type].label.toLowerCase()} image` : '';
    };
    const set = (v) => { upd({ image: v || undefined }, 'image', true); r.image = v || undefined; show(); };
    const asDefault = def ? h('label', { class: 'check' }, h('input', { type: 'checkbox' }), `Use it for all ${RES_TYPES[r.type].plural.toLowerCase()} without their own image`) : null;
    const change = h('button', { class: 'btn small', type: 'button', onclick: async () => {
      let img;
      try { img = await pickImage(720); } catch { toast('This image could not be read.'); return; }
      if (!img) return;
      const forAll = asDefault?.querySelector('input').checked;
      if (!hasRemote()) {
        if (forAll) toast('Connect GitHub (Settings) to change the default image. Saved for this booking only.', 5000);
        set(img.dataUrl);
        return;
      }
      const path = forAll ? def : `assets/uploads/${r.id}-${Date.now().toString(36)}.webp`;
      change.disabled = true;
      try {
        await writeRemoteFile(path, img.base64, forAll ? `Default ${r.type} image` : `Image for ${r.title || r.id}`);
        freshImages.set(path, img.dataUrl);
        set(forAll ? undefined : path);
        toast(forAll ? 'Default image saved. It shows everywhere in about a minute.' : 'Image saved.');
      } catch (e) { toast(`Upload failed: ${e.message}`, 5000); }
      change.disabled = false;
    } }, icon('upload', 14), 'Change image');
    const remove = h('button', { class: 'btn small ghost', type: 'button', onclick: () => { link.value = ''; set(undefined); } }, icon('trash', 14), 'Remove');
    const note = h('small', { class: 'hint' });
    link.addEventListener('change', () => { const v = link.value.trim(); if (v && !/^https?:\/\//i.test(v)) { toast('The link must start with https://'); return; } set(v); });
    show();
    return h('div', { class: 'img-field' }, preview,
      h('div', { class: 'img-field-side' }, h('div', { class: 'gap' }, change, remove), asDefault, link, note));
  }

  // Edit a booking in a modal. Changes apply as you type; the list re-renders on close.
  editReservation(id) {
    const r = this.trip.reservations.find((x) => x.id === id);
    if (!r) return;
    let dlg = null, reopening = false;
    const rebuild = () => { reopening = true; dlg?.close(); dlg?.remove(); this.editReservation(id); };
    dlg = openDialog({
      title: `Edit: ${(RES_TYPES[r.type] || RES_TYPES.other).label.toLowerCase()}`,
      wide: true,
      body: this.reservationEditor(r, rebuild),
      actions: [
        { label: 'Delete', danger: true, onClick: () => {
          if (!confirm('Delete this booking?')) return false;
          this.open.delete(id);
          this.store.mutate((t) => { t.reservations = t.reservations.filter((y) => y.id !== id); });
          return true;
        } },
        { label: 'Done', primary: true },
      ],
    });
    dlg.addEventListener('close', () => { if (!reopening) this.renderContent(); });
  }

  reservationEditor(r, rebuild) {
    const type = RES_TYPES[r.type] || RES_TYPES.other;
    const upd = (patch, key, soft = true) => this.store.mutate((t) => { const x = t.reservations.find((y) => y.id === r.id); if (x) Object.assign(x, patch); }, { soft, coalesce: soft ? `${r.id}:${key}` : null });
    const inp = (key, type2 = 'text', extra = {}) => h('input', {
      type: type2, value: r[key] ?? '', ...extra,
      oninput: (e) => upd({ [key]: type2 === 'number' ? (e.target.value === '' ? null : +e.target.value) : e.target.value }, key),
    });
    // Accommodation uses whole dates; everything else (flights, trains…) a date and time.
    // Values may be stored either way ("2026-11-28" or "2026-11-28T14:00"), so adapt them to the input.
    const dateOnly = r.type === 'hotel';
    const whenInp = (key) => {
      const v = r[key] || '';
      return h('input', {
        type: dateOnly ? 'date' : 'datetime-local',
        value: dateOnly ? v.slice(0, 10) : (v.length === 10 ? `${v}T00:00` : v),
        onchange: (e) => {
          const nv = e.target.value;
          if (nv && !(nv.slice(0, 4) >= '1950' && nv.slice(0, 4) <= '2150')) return;
          upd({ [key]: nv }, key);
        },
      });
    };
    const f = (label, el) => h('label', { class: 'field' }, h('span', null, label), el);
    const curInp = () => h('input', {
      value: r.currency || '', maxlength: 3, placeholder: this.cur, style: { textTransform: 'uppercase' },
      onchange: (e) => {
        const v = e.target.value.trim().toUpperCase();
        if (v && !validCurrency(v)) { toast('Invalid currency code (e.g. EUR, USD, THB).'); e.target.value = r.currency || ''; return; }
        upd({ currency: v && v !== this.cur ? v : undefined }, 'currency');
      },
    });
    const rental = r.type === 'rental';
    const flight = r.type === 'flight';
    const up = (key) => h('input', { value: r[key] || '', maxlength: 3, placeholder: 'OTP', style: { textTransform: 'uppercase' }, oninput: (e) => upd({ [key]: e.target.value.toUpperCase() }, key) });
    const stay = r.type === 'hotel';
    return h('div', { class: 'editor res-editor' },
        h('div', { class: 'row2' },
          f('Type', h('select', { onchange: (e) => { upd({ type: e.target.value }, 'type', false); rebuild(); } },
            Object.entries(RES_TYPES).map(([k, v]) => h('option', { value: k, selected: k === r.type }, v.label)))),
          f('Title', inp('title', 'text', { placeholder: type.label }))),
        !flight && this.imageField(r, upd),
        rental && [
          groupTitle('What & where'),
          h('div', { class: 'row3' },
            f('Vehicle type', h('select', { onchange: (e) => upd({ vehicleType: e.target.value }, 'vehicleType', true) }, vehicleOptions(vehicleOf(r)))),
            f('Vehicle', inp('vehicle', 'text', { placeholder: 'Honda Click 160' })),
            f('Company', inp('company', 'text', { placeholder: 'Nice Rental' }))),
          h('div', { class: 'row2' }, f('City', inp('city', 'text', { placeholder: 'Chiang Rai' })), f('Link', inp('url', 'url', { placeholder: 'https://' }))),
          groupTitle('When'),
          h('div', { class: 'row2' },
            f('Pick-up (time optional)', dateTimeInput(r.start, (v) => upd({ start: v }, 'start', false)).el),
            f('Return (time optional)', dateTimeInput(r.end, (v) => upd({ end: v }, 'end', false)).el)),
          groupTitle('Money'),
          h('div', { class: 'row2' }, f('Total cost', inp('cost', 'number', { min: 0, step: 'any' })), f('Currency', curInp())),
          h('div', { class: 'row2' }, f('Deposit', inp('deposit', 'number', { min: 0, step: 'any' })), f('Deposit type', inp('depositType', 'text', { placeholder: 'cash, passport, passport copy…' }))),
          r.priceNote && h('div', { class: 'field' }, h('span', null, 'Earlier price note'), h('div', { class: 'readonly-note' }, r.priceNote)),
          groupTitle('Verdict'),
          f('Rating', h('select', { onchange: (e) => upd({ rating: e.target.value ? +e.target.value : undefined }, 'rating') }, ratingOptions(r.rating)))],
        flight && [
          h('div', { class: 'row3' }, f('Flight', inp('flightNumber', 'text', { placeholder: 'TK 1040' })), f('From (IATA)', up('from')), f('To (IATA)', up('to'))),
          h('div', { class: 'row3' }, f('Airline', inp('airline', 'text', { placeholder: 'Turkish Airlines' })), f('Aircraft', inp('aircraft', 'text', { placeholder: 'Airbus A330' })), f('Aircraft code (ICAO)', inp('aircraftCode', 'text', { placeholder: 'A333' }))),
          h('div', { class: 'row2' }, f('Seats', inp('seat', 'text', { placeholder: '11A, 11B' })), f('Duration (min)', inp('durationMin', 'number', { min: 0 })))],
        !rental && [
          h('div', { class: 'row2' }, f(dateOnly ? 'Check-in' : 'Start', whenInp('start')), f(dateOnly ? 'Check-out' : 'End', whenInp('end'))),
          h('div', { class: 'row3' }, f('Booking code', inp('confirmation')), f('Cost', inp('cost', 'number', { min: 0, step: 'any' })), f('Currency', curInp())),
          f('Price note', inp('priceNote', 'text', { placeholder: 'e.g. for 2 people, includes the connecting flight' })),
          f('Link', inp('url', 'url', { placeholder: 'https://' }))],
        stay && f('Platform', inp('platform', 'text', { list: 'res-platforms-edit', placeholder: 'Booking.com, Agoda…' })),
        stay && h('datalist', { id: 'res-platforms-edit' }, PLATFORMS.map((x) => h('option', { value: x }))),
        stay && f('Room', inp('room', 'text', { placeholder: 'e.g. Capsule cabin, 1 double bed' })),
        f('Notes', h('textarea', { rows: 2, value: r.notes || '', oninput: (e) => { autosize(e.target); upd({ notes: e.target.value }, 'notes'); } })));
  }

  // ---------------- Itinerary ----------------
  renderItinerary() {
    const t = this.trip;
    if (!t.days.length) return h('section', { class: 'sec', id: 'sec-itinerary' }, h('p', { class: 'hint' }, 'Set the trip dates to see the days.'));
    return h('section', { id: 'sec-itinerary', class: 'itinerary' },
      h('div', { class: 'itin-head' },
        h('div', { class: 'gap' },
          h('button', { class: 'btn small ghost', onclick: () => { t.days.forEach((d) => this.collapsed.add(`day-${d.date}`)); this.renderContent(); } }, 'Collapse all'),
          h('button', { class: 'btn small ghost', onclick: () => { t.days.forEach((d) => this.collapsed.delete(`day-${d.date}`)); this.renderContent(); } }, 'Expand all'))),
      t.days.map((d, i) => this.renderDay(d, i)));
  }

  renderDay(day, idx) {
    const color = DAY_COLORS[idx % DAY_COLORS.length];
    const id = `day-${day.date}`;
    const collapsed = this.collapsed.has(id);
    const places = day.items.filter(hasLL);
    const stats = h('span', { class: 'day-stats-text' });
    if (places.length > 1) this.fillDayStats(day, stats);
    else stats.textContent = places.length ? '1 place' : '';

    return h('section', { class: `day${collapsed ? ' collapsed' : ''}`, id, style: `--c:${color}` },
      h('div', { class: 'day-head' },
        h('button', { class: 'icon-btn chev', 'aria-label': collapsed ? 'Expand day' : 'Collapse day', onclick: () => { collapsed ? this.collapsed.delete(id) : this.collapsed.add(id); this.renderContent(); } }, icon(collapsed ? 'right' : 'down', 20)),
        h('h3', { onclick: () => this.setMapFocus(day.date) }, h('span', { class: 'dot', style: { background: color } }), fmtLong(day.date)),
        h('button', { class: 'icon-btn', title: 'Day options', onclick: (e) => this.dayMenu(e.currentTarget, day) }, icon('more'))),
      !collapsed && [
        h('div', { class: 'day-sub' },
          h('input', {
            class: 'subtitle', placeholder: 'Add a subtitle', value: day.subtitle,
            oninput: (e) => this.store.mutate((t) => { const d = t.days.find((x) => x.date === day.date); if (d) d.subtitle = e.target.value; }, { soft: true, coalesce: `${day.date}:subtitle` }),
          }),
          places.length > 1 && h('div', { class: 'day-stats' },
            places.length > 2 && h('button', { class: 'link-btn', onclick: () => this.optimizeDay(day.date) }, icon('route', 16), 'Optimize'),
            stats,
            h('a', { class: 'link-btn', href: routeUrl(places.slice(0, 10)), target: '_blank', rel: 'noopener', title: 'Open the day’s route in Google Maps' }, icon('external', 14), 'Route'))),
        this.renderList(day.date, day.items, color, true),
        this.addRow(day.date),
      ]);
  }

  async fillDayStats(day, el) {
    const pts = day.items.filter(hasLL);
    const segs = [];
    for (let i = 1; i < pts.length; i++) segs.push(travel(pts[i - 1], pts[i], pts[i].travelMode || defaultMode(pts[i - 1], pts[i])));
    el.textContent = '…';
    const rs = await Promise.all(segs);
    const dur = rs.reduce((s, r) => s + r.duration, 0), dist = rs.reduce((s, r) => s + r.distance, 0);
    el.textContent = `${pts.length} places · ${fmtDuration(dur)} travelling, ${fmtDistance(dist)}`;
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

  dayMenu(anchor, day) {
    const pts = day.items.filter(hasLL);
    openMenu(anchor, [
      { label: 'Show only this day on the map', icon: 'map', onClick: () => this.setMapFocus(day.date) },
      { label: 'Optimize the route', icon: 'route', disabled: pts.length < 3, onClick: () => this.optimizeDay(day.date) },
      { label: 'Open the route in Google Maps', icon: 'external', disabled: pts.length < 2, onClick: () => window.open(routeUrl(pts.slice(0, 10)), '_blank', 'noopener') },
      { label: 'Add a note', icon: 'note', onClick: () => this.addNote(day.date) },
      null,
      { label: 'Move all places to “To visit”', icon: 'list', disabled: !day.items.length, onClick: () => this.store.mutate((t) => { const d = t.days.find((x) => x.date === day.date); t.places.push(...d.items); d.items = []; }) },
      { label: 'Clear the day', icon: 'trash', danger: true, disabled: !day.items.length, onClick: () => { if (confirm('Delete all places from this day?')) this.store.mutate((t) => { t.days.find((x) => x.date === day.date).items = []; }); } },
    ]);
  }

  addRow(key) {
    return h('div', { class: 'add-row' },
      placeSearch({
        placeholder: key === 'places' ? 'Add a place to visit' : 'Add a place',
        getViewbox: () => this.map.boundsBox(),
        onPick: (p) => this.addPlace(key, p),
      }),
      h('button', { class: 'icon-btn', title: 'Add a note', onclick: () => this.addNote(key) }, icon('note')));
  }

  addPlace(key, p) {
    if (p.manual) {
      // Not found by the search: add it without a location and open it, so the address can be typed.
      const it = { id: uid(), type: 'place', name: p.name, address: '' };
      it.kind = guessKind(it);
      this.open.add(it.id);
      this.store.mutate((t) => listById(t, key).push(it));
      this.content.querySelector(`.item[data-id="${CSS.escape(it.id)}"] .addr-input`)?.focus();
      toast('Added. Type its address and the map will find it.');
      return;
    }
    const it = { id: uid(), type: 'place', name: p.name, lat: p.lat, lng: p.lng, address: p.address || '' };
    it.kind = guessKind(it, p.kind || '');
    if (p.gmapsUrl) it.gmapsUrl = p.gmapsUrl;
    this.store.mutate((t) => listById(t, key).push(it));
    this.map.reveal(it.id);
    toast(`“${it.name}” added.`);
  }

  // Move a place's pin to the address typed for it.
  async placeFromAddress(id, address) {
    if (!address?.trim()) return;
    toast('Looking up the address…', 8000);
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

  async addFromMap(ll) {
    const t = this.trip;
    const name = h('input', { value: 'Looking up the name…' });
    const target = h('select', null,
      h('option', { value: 'places' }, 'To visit'),
      t.days.map((d) => h('option', { value: d.date, selected: this.map.focus === d.date }, fmtLong(d.date))));
    let address = `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
    openDialog({
      title: 'Add the place from the map',
      body: h('div', { class: 'form' },
        h('label', { class: 'field' }, h('span', null, 'Name'), name),
        h('label', { class: 'field' }, h('span', null, 'Add to'), target),
        h('p', { class: 'hint' }, `Coordonate: ${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`)),
      actions: [{ label: 'Cancel' }, {
        label: 'Add', primary: true,
        onClick: () => this.addPlace(target.value, { name: name.value.trim() || 'New place', lat: ll.lat, lng: ll.lng, address }),
      }],
    });
    const r = await reverseGeocode(ll.lat, ll.lng).catch(() => null);
    if (name.value === 'Looking up the name…') name.value = r?.name || 'New place';
    if (r) address = r.address;
    name.select();
  }

  // ---------------- Items ----------------
  renderList(key, items, color, numbered) {
    const list = h('div', { class: `items${items.length ? '' : ' empty'}`, 'data-list': key });
    let n = 0, prev = null;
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

    const isOpen = this.open.has(it.id);
    const meta = [];
    if (it.category === 'lodging') {
      if (it.checkIn || it.checkOut) meta.push([it.checkIn && fmtDM(it.checkIn), it.checkOut && fmtDM(it.checkOut)].filter(Boolean).join(' – '));
      const n = nightsOf(it);
      if (n) meta.push(`${n} ${n === 1 ? 'night' : 'nights'}`);
      if (it.platform) meta.push(it.platform);
    } else {
      if (it.time) meta.push(it.time);
      if (it.duration) meta.push(fmtDuration(it.duration * 60));
    }
    if (it.cost) meta.push(fmtMoney(it.cost, this.cur));
    const titleEl = h('div', { class: 'card-title' }, it.name || 'No name');
    const toggle = () => { isOpen ? this.open.delete(it.id) : this.open.add(it.id); this.renderContent(); };

    wrap.append(h('div', {
      class: `card${isOpen ? ' open' : ''}`,
      onmouseenter: () => this.map.highlight(it.id, true),
      onmouseleave: () => this.map.highlight(it.id, false),
    },
    h('button', {
      class: `num${hasLL(it) ? '' : ' nopin'}${key === 'places' ? ' emoji-pin' : ''}`, style: `--c:${color}`, title: hasLL(it) ? 'Show on map' : 'No location',
      onclick: (e) => { e.stopPropagation(); this.map.reveal(it.id); if (this.layout.offsetWidth < 900 && hasLL(it)) this.toggleMobileMap(); },
    }, h('span', null, num ?? (key === 'places' ? KINDS[kindOf(it)].emoji : hasLL(it) ? '' : '?'))),
    h('div', { class: 'card-body' },
      h('div', { class: 'card-head', onclick: toggle }, titleEl,
        meta.length > 0 && h('div', { class: 'card-meta' }, meta.join(' · ')),
        !isOpen && it.notes && h('div', { class: 'card-notes' }, it.notes)),
      isOpen && this.renderEditor(it, titleEl)),
    h('button', { class: 'icon-btn card-more', title: 'Options', onclick: (e) => this.itemMenu(e.currentTarget, it, key) }, icon('more'))));
    return wrap;
  }

  renderTravel(a, b) {
    const mode = b.travelMode || defaultMode(a, b);
    const info = h('span', { class: 'travel-info' });
    const show = (r) => { info.textContent = `${r.estimated ? '~' : ''}${fmtDuration(r.duration)} · ${fmtDistance(r.distance)}`; };
    const c = cachedTravel(a, b, mode);
    if (c) show(c);
    else { info.textContent = '…'; travel(a, b, mode).then(show); }
    const sel = h('select', {
      class: 'travel-mode', 'aria-label': 'Travel mode',
      onchange: (e) => this.edit(b.id, { travelMode: e.target.value }, 'mode', false),
    }, Object.entries(MODES).map(([k, m]) => h('option', { value: k, selected: k === mode }, m.label)));
    return h('div', { class: 'travel' },
      h('span', { class: 'travel-ic' }, icon(MODES[mode].icon, 16)),
      info,
      h('label', { class: 'travel-sel' }, sel, icon('down', 14)),
      h('a', { href: directionsUrl(a, b, mode), target: '_blank', rel: 'noopener' }, 'Directions'));
  }

  renderEditor(it, titleEl) {
    const f = (label, el, cls = '') => h('label', { class: `field ${cls}` }, h('span', null, label), el);
    const inp = (key, type = 'text', extra = {}) => h('input', {
      type, value: it[key] ?? '', ...extra,
      oninput: (e) => {
        const v = type === 'number' ? (e.target.value === '' ? null : +e.target.value) : e.target.value;
        if (key === 'name') titleEl.textContent = v || 'No name';
        this.edit(it.id, { [key]: v }, key);
      },
    });
    const lodging = it.category === 'lodging';
    // Date fields: keep only complete, plausible dates (typing the year fires partial values).
    const dateInp = (key) => h('input', {
      type: 'date', value: it[key] || '',
      onchange: (e) => {
        const v = e.target.value;
        if (v && !(/^\d{4}-\d{2}-\d{2}$/.test(v) && v >= '1950-01-01' && v <= '2150-12-31')) return;
        this.edit(it.id, { [key]: v || null }, key);
      },
    });
    const category = f('Cost category', h('select', { onchange: (e) => this.edit(it.id, { category: e.target.value }, 'category', false) },
      h('option', { value: '' }, '—'),
      Object.entries(CATEGORIES).map(([k, v]) => h('option', { value: k, selected: it.category === k }, v))));
    const cost = f(`Cost (${this.cur})`, inp('cost', 'number', { min: 0, step: 'any' }));
    const kind = f('Place type', h('select', { onchange: (e) => this.edit(it.id, { kind: e.target.value }, 'kind', false) },
      Object.entries(KINDS).map(([k, v]) => h('option', { value: k, selected: kindOf(it) === k }, `${v.emoji} ${v.label}`))));
    const platforms = h('datalist', { id: `pl-${it.id}` }, PLATFORMS.map((p) => h('option', { value: p })));
    return h('div', { class: 'editor', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'row2 name-row' }, f('Name', inp('name')), kind),
      lodging
        ? [h('div', { class: 'row2' }, f('Check-in', dateInp('checkIn')), f('Check-out', dateInp('checkOut'))),
          h('div', { class: 'row2' }, f('Platform', inp('platform', 'text', { list: `pl-${it.id}`, placeholder: 'Booking, Agoda…' })), cost), category, platforms]
        : [h('div', { class: 'row3' },
          f('Time', inp('time', 'time')),
          f('Duration (min)', inp('duration', 'number', { min: 0, step: 15 })),
          cost),
        h('div', { class: 'row2' }, category, f('Link', inp('url', 'url', { placeholder: 'https://' })))],
      f('Notes', h('textarea', { rows: 2, value: it.notes || '', placeholder: lodging ? 'Room, access code, host contact…' : 'Opening hours, tickets, tips…', oninput: (e) => { autosize(e.target); this.edit(it.id, { notes: e.target.value }, 'notes'); } })),
      f('Address', h('textarea', {
        class: 'addr-input', rows: 2, value: it.address || '', placeholder: 'Street, area, city',
        oninput: (e) => { autosize(e.target); this.edit(it.id, { address: e.target.value }, 'address'); },
        onchange: (e) => this.placeFromAddress(it.id, e.target.value), // when you leave the field
      })),
      h('div', { class: 'editor-foot' },
        h('div', { class: 'gap' },
          h('a', { href: placeUrl(it), target: '_blank', rel: 'noopener' }, icon('external', 14), 'Google Maps'),
          it.address && h('button', { type: 'button', class: 'link-btn', onclick: () => this.placeFromAddress(it.id, this.trip && findItem(this.trip, it.id)?.item.address) }, icon('crosshair', 14), 'Find address on map'),
          !lodging && it.url && h('a', { href: it.url, target: '_blank', rel: 'noopener' }, icon('link', 14), 'Link')),
        h('button', { class: 'btn small primary', onclick: () => { this.open.delete(it.id); this.renderContent(); } }, 'Done')));
  }

  itemMenu(anchor, it, key) {
    const t = this.trip;
    const move = (to) => this.store.mutate((tr) => { const f = findItem(tr, it.id); const [x] = f.list.splice(f.index, 1); listById(tr, to).push(x); });
    openMenu(anchor, [
      { label: this.open.has(it.id) ? 'Close editor' : 'Edit', icon: 'edit', onClick: () => { this.open.has(it.id) ? this.open.delete(it.id) : this.open.add(it.id); this.renderContent(); } },
      hasLL(it) && { label: 'Show on map', icon: 'crosshair', onClick: () => this.map.reveal(it.id) },
      { label: 'Open in Google Maps', icon: 'external', onClick: () => window.open(placeUrl(it), '_blank', 'noopener') },
      { label: 'Duplicate', icon: 'copy', onClick: () => this.store.mutate((tr) => { const f = findItem(tr, it.id); f.list.splice(f.index + 1, 0, { ...structuredClone(f.item), id: uid() }); }) },
      null,
      { header: 'Move to' },
      key !== 'places' && { label: 'To visit', swatch: IDEA_COLOR, onClick: () => move('places') },
      ...t.days.filter((d) => d.date !== key).map((d) => ({ label: fmtShort(d.date) + (d.subtitle ? ` · ${d.subtitle}` : ''), swatch: DAY_COLORS[t.days.indexOf(d) % DAY_COLORS.length], onClick: () => move(d.date) })),
      null,
      { label: 'Delete', icon: 'trash', danger: true, onClick: () => this.removeItem(it.id) },
    ].filter((x) => x !== false && x !== undefined));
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
  renderBudget() {
    const t = this.trip;
    const byCat = Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, 0]));
    const add = (cat, v) => { if (v) byCat[cat in byCat ? cat : 'other'] += v; };
    // Costs in another currency are not converted: they are listed separately.
    const foreign = t.reservations.filter((r) => r.cost && r.currency && r.currency !== t.currency);
    t.reservations.filter((r) => !foreign.includes(r)).forEach((r) => add((RES_TYPES[r.type] || RES_TYPES.other).cat, r.cost));
    const foreignTotals = {};
    foreign.forEach((r) => { foreignTotals[r.currency] = (foreignTotals[r.currency] || 0) + r.cost; });
    const perDay = t.days.map((d) => ({ d, sum: d.items.reduce((s, it) => s + (it.cost || 0), 0) }));
    t.days.forEach((d) => d.items.forEach((it) => add(it.category || 'activities', it.cost)));
    t.places.forEach((it) => add(it.category || 'activities', it.cost));
    const total = Object.values(byCat).reduce((a, b) => a + b, 0);
    const max = Math.max(1, ...Object.values(byCat));
    const curInput = h('input', {
      class: 'cur-input', value: t.currency, maxlength: 3, 'aria-label': 'Currency',
      onchange: (e) => {
        const v = e.target.value.trim().toUpperCase();
        try { new Intl.NumberFormat('en-GB', { style: 'currency', currency: v }); this.setTrip({ currency: v }, 'currency', false); }
        catch { toast('Invalid currency code (e.g. EUR, USD, THB).'); e.target.value = t.currency; }
      },
    });
    const limit = h('input', {
      type: 'number', min: 0, step: 'any', class: 'budget-limit', value: t.budget ?? '', placeholder: 'No limit',
      onchange: (e) => this.setTrip({ budget: e.target.value === '' ? null : +e.target.value }, 'budget', false),
    });
    return this.section('sec-budget', 'Budget', h('div', { class: 'budget' },
      h('div', { class: 'budget-top' },
        h('div', null, h('div', { class: 'budget-total' }, fmtMoney(total, t.currency)),
          h('div', { class: 'hint' }, t.budget ? `of ${fmtMoney(t.budget, t.currency)} (${Math.round((total / t.budget) * 100)}%)` : 'planned spending')),
        h('div', { class: 'budget-settings' },
          h('label', { class: 'field' }, h('span', null, 'Currency'), curInput),
          h('label', { class: 'field' }, h('span', null, 'Budget limit'), limit))),
      t.budget ? h('div', { class: 'bar big' }, h('div', { class: `fill${total > t.budget ? ' over' : ''}`, style: { width: `${Math.min(100, (total / t.budget) * 100)}%` } })) : null,
      h('div', { class: 'budget-cats' }, Object.entries(byCat).filter(([, v]) => v).map(([k, v]) => h('div', { class: 'cat-row' },
        h('span', { class: 'cat-name' }, CATEGORIES[k]),
        h('div', { class: 'bar' }, h('div', { class: 'fill', style: { width: `${(v / max) * 100}%` } })),
        h('span', { class: 'cat-val' }, fmtMoney(v, t.currency))))),
      total === 0 && !foreign.length ? h('p', { class: 'hint' }, 'Add costs to places (in each place’s editor) or to bookings.') : null,
      foreign.length ? h('div', { class: 'budget-foreign' },
        h('div', { class: 'budget-foreign-head' }, h('strong', null, 'In other currencies'),
          h('span', { class: 'hint' }, `${Object.entries(foreignTotals).map(([c, v]) => fmtMoney(v, c)).join(' + ')}, not converted to ${t.currency}`)),
        foreign.map((r) => h('div', { class: 'cat-row' },
          h('span', { class: 'cat-name' }, (RES_TYPES[r.type] || RES_TYPES.other).label),
          h('span', { class: 'foreign-title' }, r.flightNumber || r.title),
          h('span', { class: 'cat-val' }, fmtMoney(r.cost, r.currency))))) : null,
      perDay.some((x) => x.sum) ? h('details', { class: 'per-day' }, h('summary', null, 'By day'),
        perDay.filter((x) => x.sum).map(({ d, sum }) => h('div', { class: 'cat-row' }, h('span', { class: 'cat-name' }, fmtShort(d.date)), h('span'), h('span', { class: 'cat-val' }, fmtMoney(sum, t.currency))))) : null));
  }

  // ---------------- Menus ----------------
  share() {
    const url = location.href;
    const done = () => toast('Link copied. Anyone who opens it sees the latest version published on GitHub Pages.');
    if (navigator.share && matchMedia('(pointer: coarse)').matches) navigator.share({ title: this.trip.title, url }).catch(() => {});
    else navigator.clipboard?.writeText(url).then(done, () => prompt('Copy the link:', url));
  }

  tripMenu(anchor) {
    openMenu(anchor, [
      { label: 'Reload from GitHub', icon: 'refresh', onClick: () => this.ctrl.reloadRemote() },
      { label: 'Trip dates', icon: 'calendar', onClick: () => this.editDates() },
      { label: this.trip.notes ? 'Edit the trip note' : 'Add a note', icon: 'note', onClick: () => this.editNotes() },
      { label: 'Import stays from Claude', icon: 'bed', onClick: () => { this.setTab('compare'); this.compare.openImport(); } },
      { label: 'Export JSON', icon: 'download', onClick: () => this.ctrl.exportJSON() },
      { label: 'Import JSON (replaces the trip)', icon: 'upload', onClick: () => this.ctrl.importJSON() },
      { label: 'Export places for Google My Maps (KML)', icon: 'map', onClick: () => this.ctrl.exportKML() },
      null,
      { label: 'GitHub settings', icon: 'settings', onClick: () => this.ctrl.openSettings() },
      { label: 'All trips', icon: 'home', onClick: () => { location.hash = '#/'; } },
      null,
      { label: 'Delete the trip', icon: 'trash', danger: true, onClick: () => this.ctrl.deleteTrip() },
    ]);
  }
}
