import { uid, dateRange } from './utils.js';

export const DAY_COLORS = ['#e8554e', '#2f80ed', '#1f9d63', '#ef8a17', '#8e44ad', '#0097a7', '#d6336c', '#6d8a00', '#3f51b5', '#a0522d', '#00897b', '#c2185b'];
export const IDEA_COLOR = '#7c8490';

export const CATEGORIES = {
  food: 'Mâncare', transport: 'Transport', lodging: 'Cazare',
  activities: 'Activități', shopping: 'Cumpărături', other: 'Altele',
};

// Kinds of places, shown as emoji (filter bar in "Locuri de vizitat", place editor).
export const KINDS = {
  temple: { emoji: '🛕', label: 'Temple' },
  historic: { emoji: '🏯', label: 'Monumente' },
  museum: { emoji: '🏛️', label: 'Muzee' },
  art: { emoji: '🎨', label: 'Artă' },
  market: { emoji: '🛍️', label: 'Piețe' },
  restaurant: { emoji: '🍜', label: 'Restaurante' },
  streetfood: { emoji: '🍢', label: 'Street food' },
  cafe: { emoji: '☕', label: 'Cafenele' },
  dessert: { emoji: '🍧', label: 'Deserturi' },
  bar: { emoji: '🍺', label: 'Baruri' },
  mall: { emoji: '🏬', label: 'Mall-uri' },
  nature: { emoji: '🌳', label: 'Natură' },
  viewpoint: { emoji: '🌄', label: 'Priveliști' },
  beach: { emoji: '🏖️', label: 'Plaje' },
  island: { emoji: '🏝️', label: 'Insule' },
  village: { emoji: '🏡', label: 'Sate' },
  spa: { emoji: '💆', label: 'Spa' },
  activity: { emoji: '🎟️', label: 'Activități' },
  hotel: { emoji: '🏨', label: 'Cazare' },
  airport: { emoji: '✈️', label: 'Aeroporturi' },
  transport: { emoji: '🚉', label: 'Transport' },
  other: { emoji: '📍', label: 'Altele' },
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
    [/market|bazaar|walking street|piața|piață|marketplace/, 'market'],
    [/\bmall\b|central festival|department store/, 'mall'],
    [/caf[eé]|coffee|bakery|bake house|cookie|breakfast/, 'cafe'],
    [/mango|dessert|ice cream|gelato|roti|sweet/, 'dessert'],
    [/\bbar\b|\bpub\b|beer|brewery/, 'bar'],
    [/beach|plaja|plajă|\bhaad\b/, 'beach'],
    [/\bkoh\b|\bko\b|island|insula/, 'island'],
    [/viewpoint|view point|belvedere/, 'viewpoint'],
    [/waterfall|falls|national park|\bpark\b|garden|cascad|peak|mountain/, 'nature'],
    [/\bspa\b|massage/, 'spa'],
    [/station|pier|terminal|\bgara\b/, 'transport'],
    [/hotel|resort|hostel|farmstay|guesthouse|guest house/, 'hotel'],
    [/street food|stall|tarab/, 'streetfood'],
    [/restaurant|kitchen|noodle|grill|bbq|som tam|khao|food|fast food/, 'restaurant'],
  ];
  for (const [re, k] of rules) if (re.test(n)) return k;
  return { food: 'restaurant', shopping: 'mall', transport: 'transport', activities: 'activity' }[it.category] || 'other';
}
export const kindOf = (it) => (KINDS[it.kind] ? it.kind : guessKind(it));

// Icons for place categories (filters in "Locuri de vizitat").
export const CATEGORY_ICONS = {
  food: 'food', transport: 'bus', lodging: 'bed', activities: 'ticket', shopping: 'bag', other: 'tag',
};

export const RES_TYPES = {
  flight: { label: 'Zbor', icon: 'plane', cat: 'transport' },
  hotel: { label: 'Cazare', icon: 'bed', cat: 'lodging' },
  car: { label: 'Mașină închiriată', icon: 'car', cat: 'transport' },
  train: { label: 'Tren / autobuz', icon: 'train', cat: 'transport' },
  boat: { label: 'Feribot', icon: 'boat', cat: 'transport' },
  activity: { label: 'Activitate', icon: 'ticket', cat: 'activities' },
  other: { label: 'Altele', icon: 'tag', cat: 'other' },
};

export function blankTrip({ id, title, startDate, endDate, currency = 'EUR' }) {
  return normalizeTrip({ version: 1, id, title, startDate, endDate, currency, notes: '', reservations: [], places: [], days: [] });
}

// Make any trip object (hand-edited JSON included) safe to render.
// Days are regenerated from the date range; items from days that fall outside
// the range are moved to `places` so nothing is lost.
export function normalizeTrip(t) {
  t.version ??= 1;
  t.title ??= 'Călătorie';
  t.currency ||= 'EUR';
  t.notes ??= '';
  t.reservations ||= [];
  t.places ||= [];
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
  };
  t.places.forEach(fix);
  t.days.forEach((d) => d.items.forEach(fix));
  t.reservations.forEach((r) => { r.id ||= uid('r'); r.type ||= 'other'; });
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
