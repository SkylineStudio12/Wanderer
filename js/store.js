import { uid, dateRange } from './utils.js';

export const DAY_COLORS = ['#6d4aff', '#2f80ed', '#1f9d63', '#ef8a17', '#8e44ad', '#0097a7', '#d6336c', '#6d8a00', '#3f51b5', '#a0522d', '#00897b', '#c2185b'];
export const IDEA_COLOR = '#7c8490';
export const VISITED_COLOR = '#16a34a';

export const CATEGORIES = {
  food: 'Food', transport: 'Transport', lodging: 'Stays',
  activities: 'Activities', shopping: 'Shopping', other: 'Other',
};

// Kinds of places, shown as emoji (filter bar in "To visit", place editor).
export const KINDS = {
  temple: { emoji: '🛕', label: 'Temples' },
  historic: { emoji: '🏯', label: 'Landmarks' },
  museum: { emoji: '🏛️', label: 'Museums' },
  art: { emoji: '🎨', label: 'Art' },
  market: { emoji: '🛍️', label: 'Markets' },
  restaurant: { emoji: '🍜', label: 'Restaurants' },
  streetfood: { emoji: '🍢', label: 'Street food' },
  cafe: { emoji: '☕', label: 'Cafés' },
  dessert: { emoji: '🍧', label: 'Desserts' },
  bar: { emoji: '🍺', label: 'Bars' },
  mall: { emoji: '🏬', label: 'Malls' },
  nature: { emoji: '🌳', label: 'Nature' },
  viewpoint: { emoji: '🌄', label: 'Viewpoints' },
  beach: { emoji: '🏖️', label: 'Beaches' },
  island: { emoji: '🏝️', label: 'Islands' },
  village: { emoji: '🏡', label: 'Villages' },
  spa: { emoji: '💆', label: 'Spa' },
  hospital: { emoji: '🏥', label: 'Hospitals' },
  activity: { emoji: '🎟️', label: 'Activities' },
  hotel: { emoji: '🏨', label: 'Stays' },
  airport: { emoji: '✈️', label: 'Airports' },
  transport: { emoji: '🚉', label: 'Transport' },
  other: { emoji: '📍', label: 'Other' },
};

// Places you can't ride to on a scooter: `access` says what it takes to get there.
export const ACCESS = {
  boat: { emoji: '🚤', label: 'Boat only', hint: 'Only by boat or ferry' },
  '4x4': { emoji: '🚙', label: '4x4 only', hint: 'Only by 4x4 / off-road vehicle' },
  hike: { emoji: '🥾', label: 'On foot only', hint: 'Only on foot (trail or steps)' },
};

// Best guess for a place without an explicit `kind` (name, OSM type, cost category).
export function guessKind(it, osmType = '') {
  if (it.category === 'lodging') return 'hotel';
  const n = ` ${it.name || ''} ${osmType} `.toLowerCase();
  const rules = [
    [/airport|aeroport/, 'airport'],
    [/[\s(](wat|temple|templu|pagoda|shrine|chedi|place of worship)[\s)]/, 'temple'],
    [/historical park|ruins|palace|palat|monument|castle|fort\b/, 'historic'],
    [/museum|muzeu|gallery|galerie/, 'museum'],
    [/market|bazaar|walking street|marketplace/, 'market'],
    [/\bmall\b|central festival|department store/, 'mall'],
    [/caf[eé]|coffee|bakery|bake house|cookie|breakfast/, 'cafe'],
    [/mango|dessert|ice cream|gelato|roti|sweet/, 'dessert'],
    [/\bbar\b|\bpub\b|beer|brewery/, 'bar'],
    [/beach|\bhaad\b/, 'beach'],
    [/\bkoh\b|\bko\b|island|insula/, 'island'],
    [/viewpoint|view point|belvedere/, 'viewpoint'],
    [/waterfall|falls|national park|\bpark\b|garden|cascad|peak|mountain/, 'nature'],
    [/\bspa\b|massage/, 'spa'],
    [/hospital|clinic|medical cent|spital|clinic[aă]/, 'hospital'],
    [/station|pier|terminal|\bgara\b/, 'transport'],
    [/hotel|resort|hostel|farmstay|guesthouse|guest house/, 'hotel'],
    [/street food|stall|tarab/, 'streetfood'],
    [/restaurant|kitchen|noodle|grill|bbq|som tam|khao|food|fast food/, 'restaurant'],
  ];
  for (const [re, k] of rules) if (re.test(n)) return k;
  return { food: 'restaurant', shopping: 'mall', transport: 'transport', activities: 'activity' }[it.category] || 'other';
}
export const kindOf = (it) => (KINDS[it.kind] ? it.kind : guessKind(it));

// Icons for place categories.
export const CATEGORY_ICONS = {
  food: 'food', transport: 'bus', lodging: 'bed', activities: 'ticket', shopping: 'bag', other: 'tag',
};

export const RES_TYPES = {
  flight: { label: 'Flight', plural: 'Flights', emoji: '✈️', icon: 'plane', cat: 'transport' },
  hotel: { label: 'Stay', plural: 'Stays', emoji: '🏨', icon: 'bed', cat: 'lodging' },
  rental: { label: 'Rental', plural: 'Rentals', emoji: '🛵', icon: 'car', cat: 'transport' },
  train: { label: 'Train', plural: 'Trains', emoji: '🚆', icon: 'train', cat: 'transport' },
  bus: { label: 'Bus', plural: 'Buses', emoji: '🚌', icon: 'bus', cat: 'transport' },
  boat: { label: 'Ferry', plural: 'Ferries', emoji: '⛴️', icon: 'boat', cat: 'transport' },
  activity: { label: 'Activity', plural: 'Activities', emoji: '🎟️', icon: 'ticket', cat: 'activities' },
  other: { label: 'Other', plural: 'Other', emoji: '📌', icon: 'tag', cat: 'other' },
};

// Vehicle rentals (type "rental"). A rental without vehicleType is shown as a scooter.
export const VEHICLE_TYPES = {
  scooter: { label: 'Scooter', emoji: '🛵' },
  motorbike: { label: 'Motorbike', emoji: '🏍️' },
  car: { label: 'Car', emoji: '🚗' },
  bicycle: { label: 'Bicycle', emoji: '🚲' },
};
export const vehicleOf = (r) => (VEHICLE_TYPES[r.vehicleType] ? r.vehicleType : 'scooter');

// Booking type of imported JSON: the legacy "car" (car rental) and vehicle names
// ("scooter", "motorbike"…) become a rental with that vehicleType.
export function importedType(t) {
  const k = String(t || '').toLowerCase().trim();
  if (k === 'car' || k === 'car rental' || k === 'car_rental') return { type: 'rental', vehicleType: 'car' };
  if (VEHICLE_TYPES[k]) return { type: 'rental', vehicleType: k };
  return RES_TYPES[k] ? { type: k } : null;
}

// Rental length: dates only → end minus start (22–28 Nov = 6 days); with times → started
// 24-hour periods. Same day or no end → 1 day. Returns null without a start.
export function rentalDays(r) {
  if (!r.start) return null;
  if (!r.end) return 1;
  const a = r.start, b = r.end;
  if (a.length > 10 && b.length > 10) {
    const h = (Date.parse(`${b}:00Z`) - Date.parse(`${a}:00Z`)) / 3600000;
    return Number.isFinite(h) ? Math.max(1, Math.ceil(h / 24 - 1e-9)) : null;
  }
  const d = Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 864e5);
  return Number.isFinite(d) ? Math.max(1, d) : null;
}

export function blankTrip({ id, title, startDate, endDate, currency = 'EUR' }) {
  return normalizeTrip({ version: 1, id, title, startDate, endDate, currency, notes: '', reservations: [], places: [], days: [] });
}

// Make any trip object (hand-edited JSON included) safe to render.
// Days are regenerated from the date range; items from days that fall outside
// the range are moved to `places` so nothing is lost.
// A day in time order: the stops with a time are put in order of their time, in the slots the
// timed stops already hold; stops and notes without a time stay where they are.
export function sortDayByTime(items) {
  const slots = [], timed = [];
  items.forEach((x, i) => { if (x.type !== 'note' && /^\d{1,2}:\d{2}/.test(x.time || '')) { slots.push(i); timed.push(x); } });
  const sorted = [...timed].sort((a, b) => a.time.padStart(5, '0').localeCompare(b.time.padStart(5, '0')));
  if (sorted.every((x, i) => x === timed[i])) return false;
  slots.forEach((i, k) => { items[i] = sorted[k]; });
  return true;
}

export function normalizeTrip(t) {
  t.version ??= 1;
  t.title ??= 'Trip';
  t.currency ||= 'EUR';
  t.notes ??= '';
  t.reservations ||= [];
  t.places ||= [];
  t.visited ||= [];
  t.compare ||= [];
  t.days ||= [];
  const byDate = new Map(t.days.map((d) => [d.date, d]));
  const days = dateRange(t.startDate, t.endDate).map((date) => {
    const d = byDate.get(date) || { date };
    byDate.delete(date);
    d.subtitle ??= '';
    d.items ||= [];
    return d;
  });
  for (const d of byDate.values()) if (d.items?.length) t.places.push(...d.items);
  t.days = days;
  const fix = (it) => {
    it.id ||= uid();
    it.type ||= 'place';
    if (it.lat != null) it.lat = Number(it.lat);
    if (it.lng != null) it.lng = Number(it.lng);
    // Travel modes that were dropped: their nearest kept one.
    const OLD_MODES = { scooter: 'motorbike', longtail: 'boat', kayak: 'boat' };
    if (OLD_MODES[it.travelMode]) it.travelMode = OLD_MODES[it.travelMode];
  };
  // The old "Visited" list: each visit goes to its day (marked visited); without a day, To visit.
  for (const x of t.visited || []) {
    fix(x);
    const d = t.days.find((y) => y.date === x.date);
    x.visited = true;
    delete x.date;
    const list = d ? d.items : t.places;
    // Already planned on that day under the same name: merge into it instead of a copy.
    const key = (n) => String(n || '').normalize('NFD').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const old = list.find((y) => y.type !== 'note' && key(y.name) && key(y.name) === key(x.name));
    if (old) { for (const [k, v] of Object.entries(x)) if (k !== 'id' && k !== 'type' && (old[k] == null || old[k] === '')) old[k] = v; old.visited = true; } else list.push(x);
  }
  delete t.visited;
  t.places.forEach(fix);
  t.days.forEach((d) => d.items.forEach(fix));
  t.days.forEach((d) => sortDayByTime(d.items));
  t.reservations.forEach((r) => {
    r.id ||= uid('r');
    r.type ||= 'other';
    // Old rental bookings were stored as type "car".
    if (r.type === 'car') { r.type = 'rental'; r.vehicleType ||= 'car'; }
  });
  t.compare = t.compare.filter((x) => x && x.name);
  t.compare.forEach((x) => { x.id ||= uid('h'); });
  return t;
}

export function findItem(trip, id) {
  for (const d of trip.days) {
    const i = d.items.findIndex((x) => x.id === id);
    if (i >= 0) return { list: d.items, index: i, day: d, item: d.items[i] };
  }
  const i = trip.places.findIndex((x) => x.id === id);
  if (i >= 0) return { list: trip.places, index: i, day: null, item: trip.places[i] };
  return null;
}

export const listById = (trip, key) => (key === 'places' ? trip.places : trip.days.find((d) => d.date === key)?.items);

export class Store {
  constructor() {
    this.trip = null;
    this.past = [];
    this.future = [];
    this.subs = new Set();
  }

  set(trip) {
    this.trip = normalizeTrip(trip);
    this.past = [];
    this.future = [];
    this._lastKey = null;
    this.emit({ type: 'load' });
  }

  subscribe(f) { this.subs.add(f); return () => this.subs.delete(f); }
  emit(ev) { for (const f of this.subs) f(ev); }

  // soft: the DOM already shows the change (typing), so views skip a full re-render.
  // coalesce: consecutive edits with the same key within 1.5 s form one undo step.
  mutate(fn, { soft = false, coalesce = null } = {}) {
    const now = Date.now();
    if (!(coalesce && this._lastKey === coalesce && now - this._lastT < 1500)) {
      this.past.push(JSON.stringify(this.trip));
      if (this.past.length > 200) this.past.shift();
    }
    this._lastKey = coalesce;
    this._lastT = now;
    this.future = [];
    fn(this.trip);
    for (const d of this.trip.days || []) sortDayByTime(d.items); // stops with a time stay in time order
    this.emit({ type: 'change', soft });
  }

  undo() { this._swap(this.past, this.future); }
  redo() { this._swap(this.future, this.past); }
  _swap(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(this.trip));
    this.trip = JSON.parse(from.pop());
    this._lastKey = null;
    this.emit({ type: 'change', soft: false });
  }
}
