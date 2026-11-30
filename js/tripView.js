/* global Sortable */
import {
  h, icon, parseDate, fmtLong, fmtShort, fmtDM, fmtDuration, fmtDistance, fmtMoney, fmtDateTime,
  hasLL, uid, autosize, toast, LOGO_SVG,
} from './utils.js';
import { DAY_COLORS, IDEA_COLOR, CATEGORIES, KINDS, kindOf, guessKind, RES_TYPES, findItem, listById, normalizeTrip } from './store.js';
import { TripMap } from './map.js';
import { MODES, travel, cachedTravel, defaultMode, directionsUrl, routeUrl, placeUrl, optimizeOrder } from './routing.js';
import { openMenu, openDialog, placeSearch, reverseGeocode, extractJson, modeTabs } from './ui.js';
import { CompareView, parsePayload } from './compare.js';
import { flightCard, loadAirports, airportsReady, airport, route as flightRoute } from './flights.js';

const PLATFORMS = ['Booking.com', 'Agoda', 'Airbnb', 'Hotels.com', 'Expedia', 'Trip.com', 'Direct la hotel'];
const nightsOf = (it) => (it.checkIn && it.checkOut && it.checkOut > it.checkIn ? Math.round((Date.parse(it.checkOut) - Date.parse(it.checkIn)) / 864e5) : 0);

// Known booking fields, as strings (numbers converted when the booking is built).
const RES_FIELDS = ['title', 'start', 'end', 'confirmation', 'cost', 'currency', 'priceNote', 'url', 'notes', 'platform',
  'flightNumber', 'airline', 'from', 'to', 'aircraft', 'aircraftCode', 'seat', 'cabin', 'durationMin'];
function cleanReservation(x) {
  const v = {};
  for (const k of RES_FIELDS) if (x[k] != null && x[k] !== '') v[k] = String(x[k]).trim();
  for (const k of ['from', 'to', 'aircraftCode', 'currency']) if (v[k]) v[k] = v[k].toUpperCase();
  for (const k of ['start', 'end']) if (v[k]) v[k] = v[k].replace(' ', 'T').slice(0, 16);
  if (v.url && !/^https?:\/\//i.test(v.url)) delete v.url;
  return v;
}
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
  if (!okDate(v.start) || !okDate(v.end)) return 'Verifică datele: format AAAA-LL-ZZ, cu anul complet.';
  if (v.start && v.end && v.end < v.start) return 'Sfârșitul este înaintea începutului.';
  if (v.currency && !validCurrency(v.currency)) return `Cod de monedă invalid: ${v.currency}.`;
  if (v.cost && !Number.isFinite(parseAmount(v.cost))) return 'Costul trebuie să fie un număr.';
  const r = { id: uid('r'), type };
  if (type === 'flight') {
    if (!v.flightNumber && !(v.from && v.to)) return 'Completează numărul zborului sau aeroporturile.';
    if (!v.title) {
      const A = airport(v.from), B = airport(v.to);
      const leg = v.from && v.to ? `${A?.city || v.from} (${v.from}) → ${B?.city || v.to} (${v.to})` : '';
      v.title = [v.flightNumber, leg].filter(Boolean).join(' ');
    }
  } else if (!v.title) return 'Completează numele.';
  if (type === 'hotel') { if (v.start) v.start = v.start.slice(0, 10); if (v.end) v.end = v.end.slice(0, 10); }
  for (const [k, val] of Object.entries(v)) r[k] = ['cost', 'durationMin'].includes(k) ? parseAmount(val) : val;
  if (r.currency === tripCur) delete r.currency;
  return r;
}

function reservationPrompt(type, trip) {
  const T = RES_TYPES[type] || RES_TYPES.other;
  const ex = type === 'flight'
    ? '{ "type": "flight", "flightNumber": "TK 1040", "airline": "Turkish Airlines", "from": "OTP", "to": "IST", "start": "2026-11-02T15:35", "end": "2026-11-02T18:05", "durationMin": 90, "aircraft": "Airbus A330", "aircraftCode": "A333", "seat": "11A, 11B", "cabin": "Economy", "confirmation": "ABC123", "cost": 1240, "currency": "EUR", "priceNote": "pentru 2 persoane", "url": "", "notes": "" }'
    : type === 'hotel'
      ? '{ "type": "hotel", "title": "Numele cazării (oraș)", "start": "2026-12-05", "end": "2026-12-12", "platform": "Booking.com", "confirmation": "123456789", "cost": 8400, "currency": "THB", "priceNote": "7 nopți, 2 persoane", "url": "", "notes": "adresa, ora check-in, contact" }'
      : `{ "type": "${type}", "title": "Titlu scurt", "start": "2026-12-05T09:00", "end": "2026-12-05T17:00", "confirmation": "", "cost": 0, "currency": "${trip.currency}", "priceNote": "", "url": "", "notes": "" }`;
  return `Extrage datele rezervării (${T.label.toLowerCase()}) din ce îți trimit mai jos (e-mail de confirmare, PDF, captură) pentru călătoria mea „${trip.title}” (${trip.startDate} – ${trip.endDate}, moneda ${trip.currency}).
Răspunde cu UN SINGUR bloc de cod \`\`\`json care conține o listă cu câte un obiect pentru fiecare rezervare, în acest format:
[ ${ex} ]
Reguli: omite câmpurile pe care nu le știi, nu inventa nimic; datele ca AAAA-LL-ZZ${type === 'hotel' ? '' : ', orele ca AAAA-LL-ZZTHH:MM, ora locală a fiecărui loc'}${type === 'flight' ? '; "from" și "to" sunt coduri IATA; "durationMin" e durata reală a zborului în minute; un obiect pentru fiecare segment de zbor' : ''}; "cost" e un număr, fără simboluri; textele în română.`;
}

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch {
    const ta = h('textarea', { class: 'import-text', rows: 12, value: text, readonly: true });
    openDialog({ title: 'Copiază textul', body: ta, wide: true });
    setTimeout(() => ta.select(), 50);
  }
}

function validCurrency(c) { try { new Intl.NumberFormat('ro-RO', { style: 'currency', currency: c }); return true; } catch { return false; } }

const MONTH = { format: (d) => ['Ian', 'Feb', 'Mar', 'Apr', 'Mai', 'Iun', 'Iul', 'Aug', 'Sep', 'Oct', 'Noi', 'Dec'][d.getUTCMonth()] };
const WEEKDAY = new Intl.DateTimeFormat('ro-RO', { weekday: 'short', timeZone: 'UTC' });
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
  saved: { label: 'Salvat', cls: 'ok' },
  dirty: { label: 'Modificări nesalvate', cls: 'warn' },
  saving: { label: 'Se salvează…', cls: 'warn' },
  local: { label: 'Doar pe acest dispozitiv', cls: 'muted' },
  error: { label: 'Eroare la salvare', cls: 'err' },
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
    this.undoBtn = h('button', { class: 'hist-btn', onclick: () => this.store.undo(), title: 'Anulează (Ctrl+Z)' }, icon('undo', 16), h('span', null, 'Anulează'));
    this.redoBtn = h('button', { class: 'hist-btn', onclick: () => this.store.redo(), title: 'Refă (Ctrl+Shift+Z)' }, icon('redo', 16), h('span', null, 'Refă'));
    // The trip name lives only in the top bar, where it can be edited in place.
    this.topTitle = h('input', {
      class: 'top-title', 'aria-label': 'Numele călătoriei', title: 'Redenumește călătoria', spellcheck: false,
      oninput: (e) => this.setTrip({ title: e.target.value }, 'title'),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); },
      onblur: (e) => { if (!e.target.value.trim()) { e.target.value = 'Călătorie'; this.setTrip({ title: 'Călătorie' }, 'title', false); } },
    });
    this.saveBtn = h('button', { class: 'btn', onclick: () => this.ctrl.save() }, icon('cloud', 16), h('span', null, 'Salvează'));

    const top = h('header', { class: 'topbar' },
      h('a', { class: 'logo', href: '#/', title: 'Toate călătoriile', html: LOGO_SVG }),
      h('div', { class: 'history' }, this.statusEl, h('div', { class: 'hist-btns' }, this.undoBtn, this.redoBtn)),
      this.topTitle,
      h('div', { class: 'top-actions' },
        this.saveBtn,
        h('button', { class: 'btn dark', onclick: () => this.share() }, icon('share', 16), h('span', null, 'Partajează')),
        h('button', { class: 'icon-btn', title: 'Mai multe', onclick: (e) => this.tripMenu(e.currentTarget) }, icon('more'))));

    this.content = h('main', { class: 'content', tabindex: '-1' });
    this.banner = h('div', { class: 'banner', hidden: true });
    const mapEl = h('div', { class: 'map' });
    this.mapAllBtn = h('button', { class: 'map-chip', hidden: true, onclick: () => this.setMapFocus(null) }, icon('layers', 16), 'Toate zilele');
    this.mapWrap = h('section', { class: 'mapwrap' }, mapEl,
      h('div', { class: 'map-top' },
        this.mapAllBtn,
        h('button', { class: 'map-chip', title: 'Încadrează tot', onclick: () => this.map.fit() }, icon('expand', 16))),
      h('div', { class: 'map-hint' }, 'Clic dreapta (sau apăsare lungă) pe hartă pentru a adăuga un loc'));
    this.layout = h('div', { class: 'trip-layout' },
      top,
      h('div', { class: 'body' }, h('div', { class: 'content-wrap' }, this.banner, this.content), this.mapWrap),
      h('button', { class: 'mobile-toggle', onclick: () => this.toggleMobileMap() }, icon('map', 18), h('span', null, 'Hartă')));
    this.root.replaceChildren(this.layout);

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
    document.title = `${this.trip.title} · Hoinar`;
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
        h('div', null, h('strong', null, 'Fișierul a fost modificat pe GitHub'), ' (de exemplu de Claude sau de pe alt dispozitiv) după ce l-ai deschis aici.'),
        h('div', { class: 'banner-actions' },
          h('button', { class: 'btn', onclick: () => this.ctrl.reloadRemote() }, 'Încarcă versiunea de pe GitHub'),
          h('button', { class: 'btn danger', onclick: () => this.ctrl.save({ force: true }) }, 'Suprascrie cu versiunea mea')));
    } else if (s === 'local' && !this.ctrl.remoteConfigured()) {
      this.banner.hidden = false;
      this.banner.replaceChildren(
        h('div', null, 'Modificările se păstrează doar în acest browser. Conectează GitHub ca să le salvezi în repo.'),
        h('div', { class: 'banner-actions' }, h('button', { class: 'btn', onclick: () => this.ctrl.openSettings() }, icon('settings', 16), 'Setări GitHub')));
    } else {
      this.banner.hidden = true;
    }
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
    try { this.compare.preview(parsePayload(raw)); } catch (e) { toast(e.message, 5000); }
  }

  toggleMobileMap() {
    const on = this.layout.classList.toggle('show-map');
    const btn = this.layout.querySelector('.mobile-toggle');
    btn.replaceChildren(icon(on ? 'list' : 'map', 18), h('span', null, on ? 'Listă' : 'Hartă'));
    setTimeout(() => this.map.map.invalidateSize(), 50);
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

  // With the Flights filter on in Rezervări, the map shows only the flight arcs.
  // An opened flight card zooms the map to that flight (in any filter of Rezervări).
  syncFlightMap() {
    if (this.tab !== 'res') this.focusFlight = null;
    const all = this.tab === 'res' && this.resFilter === 'flight';
    const focus = this.focusFlight && this.trip.reservations.find((r) => r.id === this.focusFlight && r.type === 'flight');
    if (!all && !focus) { if (this.map.flightsShown) this.map.showFlights(null); return; }
    if (!airportsReady()) return; // renderContent() re-runs this once the airports have loaded
    const flights = (all ? this.trip.reservations.filter((r) => r.type === 'flight') : [focus])
      .sort((a, b) => (a.start || '').localeCompare(b.start || ''))
      .map((r) => ({ id: r.id, title: r.flightNumber || r.title, ...flightRoute(r) }));
    this.map.showFlights(flights, focus?.id || null);
  }

  // ---------------- Day strip ----------------
  // Compact calendar column shown inside the Itinerar and Locuri de vizitat tabs: one square per
  // day (weekday above, date below), the month name once above each month. In "Locuri de vizitat"
  // only today and later days are listed, since those are where a place can be dropped.
  renderDayStrip({ futureOnly = false } = {}) {
    const t = this.trip;
    const days = t.days.map((d, i) => ({ d, i })).filter(({ d }) => !futureOnly || !isPastDay(d.date));
    const today = todayISO();
    const strip = h('aside', { class: 'day-strip', 'aria-label': futureOnly ? 'Zilele următoare' : 'Zilele călătoriei' });
    if (!days.length) {
      strip.append(h('p', { class: 'side-hint' }, futureOnly ? 'Nu mai sunt zile viitoare.' : 'Fără zile.'));
      return strip;
    }
    let month = '', year = '';
    for (const { d, i } of days) {
      const dt = parseDate(d.date);
      const m = MONTH.format(dt), y = String(dt.getUTCFullYear());
      if (m !== month) {
        strip.append(h('div', { class: 'ds-month', title: new Intl.DateTimeFormat('ro-RO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(dt) }, m, y !== year ? h('span', null, y) : null));
        month = m; year = y;
      }
      const names = d.items.filter((x) => x.type !== 'note').map((x) => x.name).filter(Boolean);
      const color = DAY_COLORS[i % DAY_COLORS.length];
      strip.append(h('button', {
        class: `side-day${this.map.focus === d.date ? ' focused' : ''}${d.date < today ? ' past' : ''}${d.date === today ? ' today' : ''}`,
        'data-key': d.date,
        title: [fmtLong(d.date), d.subtitle, names.length ? names.join(' • ') : 'Nimic planificat'].filter(Boolean).join('\n'),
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
      this.renderTabs(),
      h('div', { class: 'tab-panel', role: 'tabpanel' }, this.renderPanel()),
      h('div', { class: 'content-end' }),
    );
    this.content.scrollTop = scroll;
    // Flight cards and arcs need the airport list (city names, coordinates): load it once, then redraw.
    if (this.tab === 'res' && !airportsReady() && this.trip.reservations.some((r) => r.type === 'flight')) {
      loadAirports().then(() => { if (this.tab === 'res') this.renderContent(); });
    }
    this.syncFlightMap();
    // Keep the day strip where it was across re-renders; the first time, bring today into view.
    const strip = this.content.querySelector('.day-strip');
    if (strip) {
      const key = `${this.tab}:${window.innerWidth > 900 ? 'v' : 'h'}`;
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
      { key: 'res', label: 'Rezervări', emoji: '🎫' },
      { key: 'places', label: 'Locuri de vizitat', emoji: '📍' },
      { key: 'itinerary', label: 'Itinerar', emoji: '🗓️' },
      { key: 'compare', label: 'Compară cazări', emoji: '🏨' },
      { key: 'budget', label: 'Buget', emoji: '💰' },
    ];
  }

  setTab(key, { scroll = true } = {}) {
    if (this.tab === key) return;
    this.tab = key;
    this.renderContent();
    if (scroll) this.scrollToTabs();
  }

  // Keep the tab bar at the top: scroll so the panel starts right under it.
  scrollToTabs() {
    // The bar is sticky, so its own offset moves with the scroll; measure from the header above it.
    const hero = this.content.querySelector('.hero');
    if (!hero) return;
    const mb = parseFloat(getComputedStyle(hero).marginBottom) || 0;
    const target = this.content.scrollTop + hero.getBoundingClientRect().bottom + mb - this.content.getBoundingClientRect().top;
    if (this.content.scrollTop > target) this.content.scrollTop = target;
  }

  renderTabs() {
    return h('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Secțiunile călătoriei' },
      this.tabs().map((tb) => h('button', {
        class: `tab${this.tab === tb.key ? ' on' : ''}`, role: 'tab', 'aria-selected': String(this.tab === tb.key),
        onclick: () => this.setTab(tb.key),
      }, h('span', { class: 'tab-emoji', 'aria-hidden': 'true' }, tb.emoji), h('span', { class: 'tab-label' }, tb.label))));
  }

  editNotes() {
    const ta = h('textarea', { class: 'notes-area', rows: 8, value: this.trip.notes || '', placeholder: 'Idei, sfaturi, liste de bagaje… Apare sub titlul călătoriei.' });
    openDialog({
      title: 'Nota călătoriei', wide: true, body: ta,
      actions: [{ label: 'Renunță' }, { label: 'Salvează', primary: true, onClick: () => { this.setTrip({ notes: ta.value.trim() }, 'notes', false); } }],
    });
    setTimeout(() => { autosize(ta); ta.focus(); }, 50);
  }

  renderHero() {
    const t = this.trip;
    return h('section', { class: `hero${t.notes ? '' : ' empty'}`, id: 'sec-overview' },
      t.notes && h('div', { class: 'trip-desc', title: 'Clic pentru a edita nota', onclick: () => this.editNotes() }, t.notes));
  }

  // Trip dates, from the ⋯ menu.
  editDates() {
    const t = this.trip;
    const a = h('input', { type: 'date', value: t.startDate || '' });
    const b = h('input', { type: 'date', value: t.endDate || '' });
    const info = h('p', { class: 'hint' });
    const show = () => {
      const n = a.value && b.value && b.value >= a.value ? (Date.parse(b.value) - Date.parse(a.value)) / 864e5 + 1 : 0;
      info.textContent = n ? `${n} ${n === 1 ? 'zi' : 'zile'}` : '';
    };
    a.addEventListener('input', show); b.addEventListener('input', show); show();
    openDialog({
      title: 'Perioada călătoriei',
      body: h('div', { class: 'form' },
        h('div', { class: 'row2' }, h('label', { class: 'field' }, h('span', null, 'Început'), a), h('label', { class: 'field' }, h('span', null, 'Sfârșit'), b)),
        info),
      actions: [{ label: 'Renunță' }, {
        label: 'Salvează', primary: true,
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
    if (!ok(a) || !ok(b)) return bad('Dată invalidă. Scrie anul complet (ex.: 2027).');
    if (a > b) return bad('Data de sfârșit trebuie să fie după data de început.');
    const n = (Date.parse(b) - Date.parse(a)) / 864e5 + 1;
    if (n > 366) return bad('O călătorie poate avea cel mult 366 de zile.');
    if (n > 120 && !confirm(`Călătoria va avea ${n} zile. Continui?`)) { this.renderContent(); return; }
    const lost = this.trip.days.filter((d) => (d.date < a || d.date > b) && d.items.length).length;
    if (lost && !confirm(`${lost} ${lost === 1 ? 'zi cu locuri iese' : 'zile cu locuri ies'} din interval. Locurile vor fi mutate în „Locuri de vizitat”. Continui?`)) { this.renderContent(); return; }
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
      case 'res': return this.section('sec-res', 'Rezervări', this.renderReservations(), {
        actions: h('button', { class: 'btn small', onclick: (e) => this.addReservationMenu(e.currentTarget) }, icon('plus', 16), 'Adaugă'),
      });
      case 'places': return h('div', { class: 'tab-split' }, this.renderDayStrip({ futureOnly: true }), h('div', { class: 'tab-main' }, this.section('sec-places', 'Locuri de vizitat', this.renderPlaces())));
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
      h('p', { class: 'hint' }, 'Idei încă neprogramate. Trage-le într-o zi din itinerar.'),
      places.length > 1 && h('div', { class: 'kind-tabs', role: 'toolbar', 'aria-label': 'Filtrează după tipul locului' },
        tab('all', '🗺️', 'Toate', places.length),
        present.map((k) => tab(k, KINDS[k].emoji, KINDS[k].label, places.filter((x) => kindOf(x) === k).length))),
      this.renderList('places', shown, IDEA_COLOR, false),
      this.addRow('places'));
  }

  // ---------------- Reservations ----------------
  addReservationMenu(anchor) {
    openMenu(anchor, Object.entries(RES_TYPES).map(([k, v]) => ({ label: v.label, icon: v.icon, onClick: () => this.reservationDialog(k) })));
  }

  // New bookings are filled in a modal; nothing is saved until "Adaugă".
  reservationDialog(type) {
    const T = RES_TYPES[type] || RES_TYPES.other;
    let mode = 'manual';
    let pending = null; // bookings parsed from JSON, waiting for "Adaugă"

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
        el.textContent = fields[key].value.trim().length === 3 ? (a ? `${a.name}, ${a.city}` : 'Cod necunoscut') : '';
      };
      loadAirports().then(() => { fields[key].addEventListener('input', show); show(); });
      return el;
    };

    const dateType = type === 'hotel' ? 'date' : 'datetime-local';
    const manual = h('div', { class: 'form' },
      type === 'flight' && [
        h('div', { class: 'row3' },
          f('Zbor', inp('flightNumber', { placeholder: 'TK 1040', autocomplete: 'off' })),
          f('De la (IATA)', upper('from', 'OTP'), aptHint('from')),
          f('La (IATA)', upper('to', 'IST'), aptHint('to'))),
        h('div', { class: 'row2' }, f('Plecare (ora locală)', inp('start', { type: dateType })), f('Sosire (ora locală)', inp('end', { type: dateType }))),
        h('div', { class: 'row3' },
          f('Companie', inp('airline', { placeholder: 'Turkish Airlines' })),
          f('Avion', inp('aircraft', { placeholder: 'Airbus A330' })),
          f('Cod avion (ICAO)', inp('aircraftCode', { placeholder: 'A333', style: { textTransform: 'uppercase' } }))),
        h('div', { class: 'row3' },
          f('Locuri', inp('seat', { placeholder: '11A, 11B' })),
          f('Clasă', inp('cabin', { placeholder: 'Economy' })),
          f('Durată (min)', inp('durationMin', { type: 'number', min: 0, placeholder: 'ex.: 90' })))],
      type !== 'flight' && [
        f(type === 'hotel' ? 'Nume cazare' : 'Titlu', inp('title', { placeholder: T.label })),
        h('div', { class: 'row2' },
          f(type === 'hotel' ? 'Check-in' : 'Început', inp('start', { type: dateType })),
          f(type === 'hotel' ? 'Check-out' : 'Sfârșit', inp('end', { type: dateType })))],
      type === 'hotel' && f('Platformă', inp('platform', { list: 'res-platforms', placeholder: 'Booking.com, Agoda…' })),
      type === 'hotel' && h('datalist', { id: 'res-platforms' }, PLATFORMS.map((p) => h('option', { value: p }))),
      h('div', { class: 'row3' },
        f('Cod rezervare', inp('confirmation', { autocomplete: 'off' })),
        f('Cost', inp('cost', { type: 'number', min: 0, step: 'any' })),
        f('Monedă', inp('currency', { maxlength: 3, placeholder: this.cur, style: { textTransform: 'uppercase' } }))),
      f('Notă la preț', inp('priceNote', { placeholder: 'ex.: pentru 2 persoane' })),
      f('Link', inp('url', { type: 'url', placeholder: 'https://' })),
      f('Notițe', (fields.notes = h('textarea', { rows: 2 }))),
      err);

    // ---- "Din Claude (JSON)" tab ----
    const ta = h('textarea', { class: 'import-text', rows: 9, placeholder: 'Lipește aici răspunsul lui Claude (blocul JSON)…' });
    const jerr = h('p', { class: 'hint err-text' });
    const jlist = h('ul', { class: 'import-plan', hidden: true });
    const json = h('div', { class: 'form' },
      h('p', { class: 'hint' }, 'Dă-i lui Claude confirmarea rezervării (e-mail, PDF, captură) împreună cu instrucțiunile de mai jos, apoi lipește aici răspunsul. Poate conține una sau mai multe rezervări.'),
      h('div', { class: 'gap' },
        h('button', { type: 'button', class: 'btn small', onclick: () => copyText(reservationPrompt(type, this.trip), 'Instrucțiunile au fost copiate. Lipește-le într-o conversație cu Claude.') }, icon('copy', 14), 'Copiază instrucțiunile pentru Claude'),
        h('button', { type: 'button', class: 'btn small', onclick: async () => { try { ta.value = await navigator.clipboard.readText(); readJson(); } catch { toast('Browserul nu permite citirea clipboard-ului; lipește cu Ctrl+V.'); } } }, icon('download', 14), 'Lipește din clipboard')),
      ta, jlist, jerr);
    const readJson = () => {
      jerr.textContent = ''; pending = null; jlist.hidden = true;
      if (!ta.value.trim()) return null;
      try {
        let data = extractJson(ta.value);
        if (data && !Array.isArray(data)) data = Array.isArray(data.reservations) ? data.reservations : [data];
        const items = data.filter((x) => x && typeof x === 'object').map((x) => ({ type: RES_TYPES[x.type] ? x.type : type, v: cleanReservation(x) }));
        if (!items.length) throw new Error('JSON-ul nu conține nicio rezervare.');
        pending = items;
        jlist.replaceChildren(...items.map(({ type: ty, v }) => h('li', { class: 'add' }, h('strong', null, '+'), ' ', (RES_TYPES[ty] || T).label, ': ', v.title || v.flightNumber || [v.from, v.to].filter(Boolean).join(' → ') || '(fără nume)',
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
      { key: 'json', label: 'Din Claude (JSON)', icon: 'copy', el: json },
    ], (k) => { mode = k; });

    const add = (list) => {
      const made = [];
      for (const { type: ty, v } of list) {
        const r = buildReservation(ty, v, this.cur);
        if (typeof r === 'string') return r;
        made.push(r);
      }
      this.store.mutate((t) => t.reservations.push(...made));
      const firstFlight = made.find((r) => r.type === 'flight');
      if (firstFlight) this.focusFlight = firstFlight.id;
      if (this.tab !== 'res') this.setTab('res'); else this.renderContent();
      toast(made.length === 1 ? `${(RES_TYPES[made[0].type] || T).label}: adăugat.` : `${made.length} rezervări adăugate.`);
      return null;
    };

    openDialog({
      title: `Adaugă: ${T.label.toLowerCase()}`,
      wide: true,
      body: tabs.el,
      actions: [{ label: 'Renunță' }, {
        label: 'Adaugă', primary: true,
        onClick: () => {
          if (mode === 'json') {
            const items = pending || readJson();
            if (!items) { jerr.textContent ||= 'Lipește mai întâi JSON-ul de la Claude.'; return false; }
            // One booking of this type: fill the form so you can check it before saving.
            if (items.length === 1 && items[0].type === type) { fill(items[0].v); tabs.set('manual'); toast('Am completat formularul. Verifică și apasă „Adaugă”.'); return false; }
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
    if (!t.reservations.length) return h('p', { class: 'hint' }, 'Zboruri, cazări, mașini închiriate, bilete. Adaugă-le ca să le ai la îndemână și în buget.');
    const sorted = [...t.reservations].sort((a, b) => (a.start || '9').localeCompare(b.start || '9'));
    const { bar, shown } = this.typeFilters({
      state: 'resFilter', items: sorted, typeOf: (r) => (RES_TYPES[r.type] ? r.type : 'other'),
      types: RES_TYPES, allIcon: 'calendar', allLabel: 'Toate, în ordine cronologică', ariaLabel: 'Filtrează rezervările',
    });
    return h('div', null, bar,
      h('div', { class: 'res-list' }, shown.map((r) => this.renderReservation(r))));
  }

  // Icon-only filter buttons: "all" plus one per type that is present.
  typeFilters({ state, items, typeOf, types, allIcon, allLabel, ariaLabel }) {
    const present = Object.keys(types).filter((k) => items.some((x) => typeOf(x) === k));
    if (this[state] !== 'all' && !present.includes(this[state])) this[state] = 'all';
    const btn = (k, ic, label, n) => h('button', {
      class: `res-filter${this[state] === k ? ' on' : ''}`, title: `${label} (${n})`, 'aria-label': `${label} (${n})`,
      'aria-pressed': String(this[state] === k), onclick: () => { this[state] = k; this.renderContent(); },
    }, icon(ic, 18));
    const shown = this[state] === 'all' ? items : items.filter((x) => typeOf(x) === this[state]);
    const bar = items.length > 1 && h('div', { class: 'res-filters', role: 'toolbar', 'aria-label': ariaLabel },
      btn('all', allIcon, allLabel, items.length),
      present.map((k) => btn(k, types[k].icon, types[k].label, items.filter((x) => typeOf(x) === k).length)));
    return { bar, shown };
  }

  renderReservation(r) {
    const type = RES_TYPES[r.type] || RES_TYPES.other;
    const isOpen = this.open.has(r.id);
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
    const when = [fmtDateTime(r.start), fmtDateTime(r.end)].filter(Boolean).join(' → ');
    const flight = r.type === 'flight';
    const toggle = () => {
      if (isOpen) { this.open.delete(r.id); if (this.focusFlight === r.id) this.focusFlight = null; }
      else { this.open.add(r.id); if (flight) this.focusFlight = r.id; }
      this.renderContent();
    };
    const up = (key) => h('input', { value: r[key] || '', maxlength: 3, placeholder: 'OTP', style: { textTransform: 'uppercase' }, oninput: (e) => upd({ [key]: e.target.value.toUpperCase() }, key) });
    return h('div', { class: `res${isOpen ? ' open' : ''}${flight ? ' is-flight' : ''}` },
      flight && flightCard(r, { money: (v) => fmtMoney(v, r.currency || this.cur), onToggle: toggle, open: isOpen }),
      !flight && h('div', { class: 'res-head', onclick: toggle },
        h('span', { class: 'res-icon' }, icon(type.icon, 18)),
        h('div', { class: 'res-main' },
          h('div', { class: 'res-title' }, r.title || type.label),
          h('div', { class: 'res-meta' }, [when, r.platform, r.confirmation && `Cod: ${r.confirmation}`].filter(Boolean).join(' · ') || 'Fără detalii')),
        r.cost ? h('span', { class: 'res-cost' }, fmtMoney(r.cost, r.currency || this.cur)) : null),
      isOpen && h('div', { class: 'editor', onclick: (e) => e.stopPropagation() },
        h('div', { class: 'row2' },
          f('Tip', h('select', { onchange: (e) => upd({ type: e.target.value }, 'type', false) },
            Object.entries(RES_TYPES).map(([k, v]) => h('option', { value: k, selected: k === r.type }, v.label)))),
          f('Titlu', inp('title', 'text', { placeholder: type.label }))),
        flight && [
          h('div', { class: 'row3' }, f('Zbor', inp('flightNumber', 'text', { placeholder: 'TK 1040' })), f('De la (IATA)', up('from')), f('La (IATA)', up('to'))),
          h('div', { class: 'row3' }, f('Companie', inp('airline', 'text', { placeholder: 'Turkish Airlines' })), f('Avion', inp('aircraft', 'text', { placeholder: 'Airbus A330' })), f('Cod avion (ICAO)', inp('aircraftCode', 'text', { placeholder: 'A333' }))),
          h('div', { class: 'row2' }, f('Locuri', inp('seat', 'text', { placeholder: '11A, 11B' })), f('Durată (min)', inp('durationMin', 'number', { min: 0 })))],
        h('div', { class: 'row2' }, f(dateOnly ? 'Check-in' : 'Început', whenInp('start')), f(dateOnly ? 'Check-out' : 'Sfârșit', whenInp('end'))),
        h('div', { class: 'row3' }, f('Cod confirmare', inp('confirmation')), f('Cost', inp('cost', 'number', { min: 0, step: 'any' })),
          f('Monedă', h('input', {
            value: r.currency || '', maxlength: 3, placeholder: this.cur, style: { textTransform: 'uppercase' },
            onchange: (e) => {
              const v = e.target.value.trim().toUpperCase();
              if (v && !validCurrency(v)) { toast('Cod de monedă invalid (ex.: EUR, RON, THB).'); e.target.value = r.currency || ''; return; }
              upd({ currency: v && v !== this.cur ? v : undefined }, 'currency', false);
            },
          }))),
        f('Notă la preț', inp('priceNote', 'text', { placeholder: 'ex.: pentru 2 persoane, include și zborul de legătură' })),
        f('Link', inp('url', 'url', { placeholder: 'https://' })),
        f('Notițe', h('textarea', { rows: 2, value: r.notes || '', oninput: (e) => { autosize(e.target); upd({ notes: e.target.value }, 'notes'); } })),
        h('div', { class: 'editor-foot' },
          r.url ? h('a', { href: r.url, target: '_blank', rel: 'noopener' }, icon('external', 14), 'Deschide linkul') : h('span'),
          h('div', { class: 'gap' },
            h('button', { class: 'btn small danger', onclick: () => { if (confirm('Ștergi rezervarea?')) this.store.mutate((t) => { t.reservations = t.reservations.filter((y) => y.id !== r.id); }); } }, icon('trash', 14), 'Șterge'),
            h('button', { class: 'btn small primary', onclick: () => { this.open.delete(r.id); this.renderContent(); } }, 'Gata')))));
  }

  // ---------------- Itinerary ----------------
  renderItinerary() {
    const t = this.trip;
    if (!t.days.length) return h('section', { class: 'sec', id: 'sec-itinerary' }, h('p', { class: 'hint' }, 'Alege datele călătoriei ca să apară zilele.'));
    return h('section', { id: 'sec-itinerary', class: 'itinerary' },
      h('div', { class: 'itin-head' },
        h('div', { class: 'gap' },
          h('button', { class: 'btn small ghost', onclick: () => { t.days.forEach((d) => this.collapsed.add(`day-${d.date}`)); this.renderContent(); } }, 'Restrânge tot'),
          h('button', { class: 'btn small ghost', onclick: () => { t.days.forEach((d) => this.collapsed.delete(`day-${d.date}`)); this.renderContent(); } }, 'Extinde tot'))),
      t.days.map((d, i) => this.renderDay(d, i)));
  }

  renderDay(day, idx) {
    const color = DAY_COLORS[idx % DAY_COLORS.length];
    const id = `day-${day.date}`;
    const collapsed = this.collapsed.has(id);
    const places = day.items.filter(hasLL);
    const stats = h('span', { class: 'day-stats-text' });
    if (places.length > 1) this.fillDayStats(day, stats);
    else stats.textContent = places.length ? '1 loc' : '';

    return h('section', { class: `day${collapsed ? ' collapsed' : ''}`, id, style: `--c:${color}` },
      h('div', { class: 'day-head' },
        h('button', { class: 'icon-btn chev', 'aria-label': collapsed ? 'Extinde ziua' : 'Restrânge ziua', onclick: () => { collapsed ? this.collapsed.delete(id) : this.collapsed.add(id); this.renderContent(); } }, icon(collapsed ? 'right' : 'down', 20)),
        h('h3', { onclick: () => this.setMapFocus(day.date) }, h('span', { class: 'dot', style: { background: color } }), fmtLong(day.date)),
        h('button', { class: 'icon-btn', title: 'Opțiuni zi', onclick: (e) => this.dayMenu(e.currentTarget, day) }, icon('more'))),
      !collapsed && [
        h('div', { class: 'day-sub' },
          h('input', {
            class: 'subtitle', placeholder: 'Adaugă subtitlu', value: day.subtitle,
            oninput: (e) => this.store.mutate((t) => { const d = t.days.find((x) => x.date === day.date); if (d) d.subtitle = e.target.value; }, { soft: true, coalesce: `${day.date}:subtitle` }),
          }),
          places.length > 1 && h('div', { class: 'day-stats' },
            places.length > 2 && h('button', { class: 'link-btn', onclick: () => this.optimizeDay(day.date) }, icon('route', 16), 'Optimizează'),
            stats,
            h('a', { class: 'link-btn', href: routeUrl(places.slice(0, 10)), target: '_blank', rel: 'noopener', title: 'Deschide traseul zilei în Google Maps' }, icon('external', 14), 'Traseu'))),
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
    el.textContent = `${pts.length} locuri · ${fmtDuration(dur)} pe drum, ${fmtDistance(dist)}`;
  }

  optimizeDay(date) {
    this.store.mutate((t) => {
      const items = listById(t, date);
      const slots = [], pts = [];
      items.forEach((it, i) => { if (hasLL(it)) { slots.push(i); pts.push(it); } });
      const order = optimizeOrder(pts);
      order.forEach((o, k) => { items[slots[k]] = pts[o]; });
    });
    toast('Ordinea locurilor a fost optimizată după distanță. Poți anula cu Ctrl+Z.');
  }

  dayMenu(anchor, day) {
    const pts = day.items.filter(hasLL);
    openMenu(anchor, [
      { label: 'Arată doar ziua pe hartă', icon: 'map', onClick: () => this.setMapFocus(day.date) },
      { label: 'Optimizează traseul', icon: 'route', disabled: pts.length < 3, onClick: () => this.optimizeDay(day.date) },
      { label: 'Deschide traseul în Google Maps', icon: 'external', disabled: pts.length < 2, onClick: () => window.open(routeUrl(pts.slice(0, 10)), '_blank', 'noopener') },
      { label: 'Adaugă notă', icon: 'note', onClick: () => this.addNote(day.date) },
      null,
      { label: 'Mută toate locurile în „Locuri de vizitat”', icon: 'list', disabled: !day.items.length, onClick: () => this.store.mutate((t) => { const d = t.days.find((x) => x.date === day.date); t.places.push(...d.items); d.items = []; }) },
      { label: 'Golește ziua', icon: 'trash', danger: true, disabled: !day.items.length, onClick: () => { if (confirm('Ștergi toate locurile din această zi?')) this.store.mutate((t) => { t.days.find((x) => x.date === day.date).items = []; }); } },
    ]);
  }

  addRow(key) {
    return h('div', { class: 'add-row' },
      placeSearch({
        placeholder: key === 'places' ? 'Adaugă un loc de vizitat' : 'Adaugă un loc',
        getViewbox: () => this.map.boundsBox(),
        onPick: (p) => this.addPlace(key, p),
      }),
      h('button', { class: 'icon-btn', title: 'Adaugă notă', onclick: () => this.addNote(key) }, icon('note')));
  }

  addPlace(key, p) {
    const it = { id: uid(), type: 'place', name: p.name, lat: p.lat, lng: p.lng, address: p.address || '' };
    it.kind = guessKind(it, p.kind || '');
    if (p.gmapsUrl) it.gmapsUrl = p.gmapsUrl;
    this.store.mutate((t) => listById(t, key).push(it));
    this.map.reveal(it.id);
    toast(`„${it.name}” a fost adăugat.`);
  }

  addNote(key) {
    const it = { id: uid(), type: 'note', text: '' };
    this.store.mutate((t) => listById(t, key).push(it));
    this.content.querySelector(`.item[data-id="${it.id}"] textarea`)?.focus();
  }

  async addFromMap(ll) {
    const t = this.trip;
    const name = h('input', { value: 'Se caută numele…' });
    const target = h('select', null,
      h('option', { value: 'places' }, 'Locuri de vizitat'),
      t.days.map((d) => h('option', { value: d.date, selected: this.map.focus === d.date }, fmtLong(d.date))));
    let address = `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
    openDialog({
      title: 'Adaugă locul de pe hartă',
      body: h('div', { class: 'form' },
        h('label', { class: 'field' }, h('span', null, 'Nume'), name),
        h('label', { class: 'field' }, h('span', null, 'Adaugă în'), target),
        h('p', { class: 'hint' }, `Coordonate: ${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`)),
      actions: [{ label: 'Renunță' }, {
        label: 'Adaugă', primary: true,
        onClick: () => this.addPlace(target.value, { name: name.value.trim() || 'Loc nou', lat: ll.lat, lng: ll.lng, address }),
      }],
    });
    const r = await reverseGeocode(ll.lat, ll.lng).catch(() => null);
    if (name.value === 'Se caută numele…') name.value = r?.name || 'Loc nou';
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
    if (!items.length) list.append(h('div', { class: 'drop-hint' }, key === 'places' ? 'Nicio idee încă.' : 'Nimic planificat. Adaugă un loc sau trage unul aici.'));
    return list;
  }

  renderItem(it, { key, color, num, prev }) {
    const wrap = h('div', { class: `item${it.type === 'note' ? ' is-note' : ''}`, 'data-id': it.id });
    if (prev && hasLL(it)) wrap.append(this.renderTravel(prev, it));

    if (it.type === 'note') {
      wrap.append(h('div', { class: 'card note-card' },
        h('span', { class: 'note-ic' }, icon('note', 18)),
        h('textarea', {
          rows: 1, placeholder: 'Scrie o notă…', value: it.text || '',
          oninput: (e) => { autosize(e.target); this.edit(it.id, { text: e.target.value }, 'text'); },
        }),
        h('button', { class: 'icon-btn', title: 'Șterge nota', onclick: () => this.removeItem(it.id) }, icon('x', 16))));
      return wrap;
    }

    const isOpen = this.open.has(it.id);
    const meta = [];
    if (it.category === 'lodging') {
      if (it.checkIn || it.checkOut) meta.push([it.checkIn && fmtDM(it.checkIn), it.checkOut && fmtDM(it.checkOut)].filter(Boolean).join(' – '));
      const n = nightsOf(it);
      if (n) meta.push(`${n} ${n === 1 ? 'noapte' : 'nopți'}`);
      if (it.platform) meta.push(it.platform);
    } else {
      if (it.time) meta.push(it.time);
      if (it.duration) meta.push(fmtDuration(it.duration * 60));
    }
    if (it.cost) meta.push(fmtMoney(it.cost, this.cur));
    const titleEl = h('div', { class: 'card-title' }, it.name || 'Fără nume');
    const toggle = () => { isOpen ? this.open.delete(it.id) : this.open.add(it.id); this.renderContent(); };

    wrap.append(h('div', {
      class: `card${isOpen ? ' open' : ''}`,
      onmouseenter: () => this.map.highlight(it.id, true),
      onmouseleave: () => this.map.highlight(it.id, false),
    },
    h('button', {
      class: `num${hasLL(it) ? '' : ' nopin'}${key === 'places' ? ' emoji-pin' : ''}`, style: `--c:${color}`, title: hasLL(it) ? 'Arată pe hartă' : 'Fără locație',
      onclick: (e) => { e.stopPropagation(); this.map.reveal(it.id); if (this.layout.offsetWidth < 900 && hasLL(it)) this.toggleMobileMap(); },
    }, h('span', null, num ?? (key === 'places' ? KINDS[kindOf(it)].emoji : hasLL(it) ? '' : '?'))),
    h('div', { class: 'card-body' },
      h('div', { class: 'card-head', onclick: toggle }, titleEl,
        meta.length > 0 && h('div', { class: 'card-meta' }, meta.join(' · ')),
        !isOpen && it.notes && h('div', { class: 'card-notes' }, it.notes)),
      isOpen && this.renderEditor(it, titleEl)),
    h('button', { class: 'icon-btn card-more', title: 'Opțiuni', onclick: (e) => this.itemMenu(e.currentTarget, it, key) }, icon('more'))));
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
      class: 'travel-mode', 'aria-label': 'Mod de deplasare',
      onchange: (e) => this.edit(b.id, { travelMode: e.target.value }, 'mode', false),
    }, Object.entries(MODES).map(([k, m]) => h('option', { value: k, selected: k === mode }, m.label)));
    return h('div', { class: 'travel' },
      h('span', { class: 'travel-ic' }, icon(MODES[mode].icon, 16)),
      info,
      h('label', { class: 'travel-sel' }, sel, icon('down', 14)),
      h('a', { href: directionsUrl(a, b, mode), target: '_blank', rel: 'noopener' }, 'Indicații'));
  }

  renderEditor(it, titleEl) {
    const f = (label, el, cls = '') => h('label', { class: `field ${cls}` }, h('span', null, label), el);
    const inp = (key, type = 'text', extra = {}) => h('input', {
      type, value: it[key] ?? '', ...extra,
      oninput: (e) => {
        const v = type === 'number' ? (e.target.value === '' ? null : +e.target.value) : e.target.value;
        if (key === 'name') titleEl.textContent = v || 'Fără nume';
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
    const category = f('Categorie cost', h('select', { onchange: (e) => this.edit(it.id, { category: e.target.value }, 'category', false) },
      h('option', { value: '' }, '—'),
      Object.entries(CATEGORIES).map(([k, v]) => h('option', { value: k, selected: it.category === k }, v))));
    const cost = f(`Cost (${this.cur})`, inp('cost', 'number', { min: 0, step: 'any' }));
    const kind = f('Tip loc', h('select', { onchange: (e) => this.edit(it.id, { kind: e.target.value }, 'kind', false) },
      Object.entries(KINDS).map(([k, v]) => h('option', { value: k, selected: kindOf(it) === k }, `${v.emoji} ${v.label}`))));
    const platforms = h('datalist', { id: `pl-${it.id}` }, PLATFORMS.map((p) => h('option', { value: p })));
    return h('div', { class: 'editor', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'row2 name-row' }, f('Nume', inp('name')), kind),
      lodging
        ? [h('div', { class: 'row2' }, f('Check-in', dateInp('checkIn')), f('Check-out', dateInp('checkOut'))),
          h('div', { class: 'row2' }, f('Platformă', inp('platform', 'text', { list: `pl-${it.id}`, placeholder: 'Booking, Agoda…' })), cost), category, platforms]
        : [h('div', { class: 'row3' },
          f('Ora', inp('time', 'time')),
          f('Durată (min)', inp('duration', 'number', { min: 0, step: 15 })),
          cost),
        h('div', { class: 'row2' }, category, f('Link', inp('url', 'url', { placeholder: 'https://' })))],
      f('Notițe', h('textarea', { rows: 2, value: it.notes || '', placeholder: lodging ? 'Cameră, cod de acces, contact gazdă…' : 'Program, bilete, sfaturi…', oninput: (e) => { autosize(e.target); this.edit(it.id, { notes: e.target.value }, 'notes'); } })),
      f('Adresă', h('textarea', { rows: 2, value: it.address || '', oninput: (e) => { autosize(e.target); this.edit(it.id, { address: e.target.value }, 'address'); } })),
      h('div', { class: 'editor-foot' },
        h('div', { class: 'gap' },
          h('a', { href: placeUrl(it), target: '_blank', rel: 'noopener' }, icon('external', 14), 'Google Maps'),
          !lodging && it.url && h('a', { href: it.url, target: '_blank', rel: 'noopener' }, icon('link', 14), 'Link')),
        h('button', { class: 'btn small primary', onclick: () => { this.open.delete(it.id); this.renderContent(); } }, 'Gata')));
  }

  itemMenu(anchor, it, key) {
    const t = this.trip;
    const move = (to) => this.store.mutate((tr) => { const f = findItem(tr, it.id); const [x] = f.list.splice(f.index, 1); listById(tr, to).push(x); });
    openMenu(anchor, [
      { label: this.open.has(it.id) ? 'Închide editarea' : 'Editează', icon: 'edit', onClick: () => { this.open.has(it.id) ? this.open.delete(it.id) : this.open.add(it.id); this.renderContent(); } },
      hasLL(it) && { label: 'Arată pe hartă', icon: 'crosshair', onClick: () => this.map.reveal(it.id) },
      { label: 'Deschide în Google Maps', icon: 'external', onClick: () => window.open(placeUrl(it), '_blank', 'noopener') },
      { label: 'Duplică', icon: 'copy', onClick: () => this.store.mutate((tr) => { const f = findItem(tr, it.id); f.list.splice(f.index + 1, 0, { ...structuredClone(f.item), id: uid() }); }) },
      null,
      { header: 'Mută în' },
      key !== 'places' && { label: 'Locuri de vizitat', swatch: IDEA_COLOR, onClick: () => move('places') },
      ...t.days.filter((d) => d.date !== key).map((d) => ({ label: fmtShort(d.date) + (d.subtitle ? ` · ${d.subtitle}` : ''), swatch: DAY_COLORS[t.days.indexOf(d) % DAY_COLORS.length], onClick: () => move(d.date) })),
      null,
      { label: 'Șterge', icon: 'trash', danger: true, onClick: () => this.removeItem(it.id) },
    ].filter((x) => x !== false && x !== undefined));
  }

  removeItem(id) {
    this.open.delete(id);
    this.store.mutate((t) => { const f = findItem(t, id); if (f) f.list.splice(f.index, 1); });
    toast('Șters. Ctrl+Z pentru a anula.');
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
      name = x.name || 'Nota';
    });
    this.renderContent();
    if (name) toast(`„${name}” a fost mutat în ${fmtLong(date)}.`);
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
      class: 'cur-input', value: t.currency, maxlength: 3, 'aria-label': 'Monedă',
      onchange: (e) => {
        const v = e.target.value.trim().toUpperCase();
        try { new Intl.NumberFormat('ro-RO', { style: 'currency', currency: v }); this.setTrip({ currency: v }, 'currency', false); }
        catch { toast('Cod de monedă invalid (ex.: EUR, RON, THB, USD).'); e.target.value = t.currency; }
      },
    });
    const limit = h('input', {
      type: 'number', min: 0, step: 'any', class: 'budget-limit', value: t.budget ?? '', placeholder: 'Fără limită',
      onchange: (e) => this.setTrip({ budget: e.target.value === '' ? null : +e.target.value }, 'budget', false),
    });
    return this.section('sec-budget', 'Buget', h('div', { class: 'budget' },
      h('div', { class: 'budget-top' },
        h('div', null, h('div', { class: 'budget-total' }, fmtMoney(total, t.currency)),
          h('div', { class: 'hint' }, t.budget ? `din ${fmtMoney(t.budget, t.currency)} (${Math.round((total / t.budget) * 100)}%)` : 'cheltuieli planificate')),
        h('div', { class: 'budget-settings' },
          h('label', { class: 'field' }, h('span', null, 'Monedă'), curInput),
          h('label', { class: 'field' }, h('span', null, 'Limită buget'), limit))),
      t.budget ? h('div', { class: 'bar big' }, h('div', { class: `fill${total > t.budget ? ' over' : ''}`, style: { width: `${Math.min(100, (total / t.budget) * 100)}%` } })) : null,
      h('div', { class: 'budget-cats' }, Object.entries(byCat).filter(([, v]) => v).map(([k, v]) => h('div', { class: 'cat-row' },
        h('span', { class: 'cat-name' }, CATEGORIES[k]),
        h('div', { class: 'bar' }, h('div', { class: 'fill', style: { width: `${(v / max) * 100}%` } })),
        h('span', { class: 'cat-val' }, fmtMoney(v, t.currency))))),
      total === 0 && !foreign.length ? h('p', { class: 'hint' }, 'Adaugă costuri la locuri (în editorul fiecărui loc) sau la rezervări.') : null,
      foreign.length ? h('div', { class: 'budget-foreign' },
        h('div', { class: 'budget-foreign-head' }, h('strong', null, 'În alte monede'),
          h('span', { class: 'hint' }, `${Object.entries(foreignTotals).map(([c, v]) => fmtMoney(v, c)).join(' + ')}, neconvertite în ${t.currency}`)),
        foreign.map((r) => h('div', { class: 'cat-row' },
          h('span', { class: 'cat-name' }, (RES_TYPES[r.type] || RES_TYPES.other).label),
          h('span', { class: 'foreign-title' }, r.flightNumber || r.title),
          h('span', { class: 'cat-val' }, fmtMoney(r.cost, r.currency))))) : null,
      perDay.some((x) => x.sum) ? h('details', { class: 'per-day' }, h('summary', null, 'Pe zile'),
        perDay.filter((x) => x.sum).map(({ d, sum }) => h('div', { class: 'cat-row' }, h('span', { class: 'cat-name' }, fmtShort(d.date)), h('span'), h('span', { class: 'cat-val' }, fmtMoney(sum, t.currency))))) : null));
  }

  // ---------------- Menus ----------------
  share() {
    const url = location.href;
    const done = () => toast('Linkul a fost copiat. Cine îl deschide vede ultima versiune publicată pe GitHub Pages.');
    if (navigator.share && matchMedia('(pointer: coarse)').matches) navigator.share({ title: this.trip.title, url }).catch(() => {});
    else navigator.clipboard?.writeText(url).then(done, () => prompt('Copiază linkul:', url));
  }

  tripMenu(anchor) {
    openMenu(anchor, [
      { label: 'Reîncarcă de pe GitHub', icon: 'refresh', onClick: () => this.ctrl.reloadRemote() },
      { label: 'Perioada călătoriei', icon: 'calendar', onClick: () => this.editDates() },
      { label: this.trip.notes ? 'Editează nota călătoriei' : 'Adaugă o notă', icon: 'note', onClick: () => this.editNotes() },
      { label: 'Importă cazări de la Claude', icon: 'bed', onClick: () => { this.setTab('compare'); this.compare.openImport(); } },
      { label: 'Exportă JSON', icon: 'download', onClick: () => this.ctrl.exportJSON() },
      { label: 'Importă JSON (înlocuiește)', icon: 'upload', onClick: () => this.ctrl.importJSON() },
      { label: 'Exportă locurile pentru Google My Maps (KML)', icon: 'map', onClick: () => this.ctrl.exportKML() },
      null,
      { label: 'Setări GitHub', icon: 'settings', onClick: () => this.ctrl.openSettings() },
      { label: 'Toate călătoriile', icon: 'home', onClick: () => { location.hash = '#/'; } },
      null,
      { label: 'Șterge călătoria', icon: 'trash', danger: true, onClick: () => this.ctrl.deleteTrip() },
    ]);
  }
}
