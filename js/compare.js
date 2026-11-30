// Accommodation comparison: data model, import from another Claude, and the
// side-by-side table shown in the trip view.
import { h, icon, uid, toast, fmtMoney, fmtDayMonthYear, autosize } from './utils.js';
import { openDialog, openMenu, modeTabs } from './ui.js';

export const HOTEL_COLOR = '#7b4dff';

const NUM = ['pricePerNight', 'totalPrice', 'rating', 'reviews', 'sizeSqm', 'bedrooms', 'beds', 'bathrooms', 'maxGuests', 'lat', 'lng', 'distanceKm'];
const STR = ['name', 'group', 'badge', 'address', 'area', 'currency', 'checkIn', 'checkOut', 'cancellation', 'description', 'notes', 'source', 'bathroomsText', 'bedsText'];
const URLS = ['url', 'image'];
const BOOL = ['breakfast', 'favorite'];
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
  if (typeof src.id === 'string' && /^[\w-]{1,40}$/.test(src.id)) out.id = src.id;
  return out;
}

const norm = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Accepts: a JSON object/array, JSON inside a ```json fence or surrounded by
// text, URI-encoded JSON, or base64/base64url JSON (from an import link).
export function parsePayload(text) {
  let s = String(text || '').trim();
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
    try {
      const data = JSON.parse(t.slice(start, end + 1));
      const p = Array.isArray(data) ? { hotels: data } : data;
      if (!Array.isArray(p.hotels) && !Array.isArray(p.remove)) continue;
      return {
        trip: typeof p.trip === 'string' ? p.trip : null,
        group: typeof p.group === 'string' ? p.group : null,
        replaceGroup: p.replaceGroup === true,
        hotels: (p.hotels || []).filter((x) => x && typeof x === 'object'),
        remove: (p.remove || []).map(String),
      };
    } catch { /* try next form */ }
  }
  throw new Error('Nu am găsit date de cazări în textul lipit. Verifică să fie JSON-ul primit de la Claude.');
}

export function planImport(trip, payload) {
  const list = trip.compare || [];
  const find = (key) => list.find((x) => x.id === key) || list.find((x) => norm(x.name) === norm(key));
  const adds = [], updates = [], removes = [];
  const touched = new Set();
  for (const raw of payload.hotels) {
    const patch = cleanHotel({ ...(payload.group && !raw.group && !raw.stay ? { group: payload.group } : {}), ...raw }, { partial: true });
    const existing = (patch.id && find(patch.id)) || (patch.name && find(patch.name));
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
      if (v == null || (Array.isArray(v) && !v.length)) delete x[k]; else x[k] = v;
    }
  }
  const gone = new Set(plan.removes.map((x) => x.id));
  trip.compare = trip.compare.filter((x) => !gone.has(x.id));
  trip.compare.push(...plan.adds);
}

export const nights = (x) => (x.checkIn && x.checkOut ? Math.round((Date.parse(x.checkOut) - Date.parse(x.checkIn)) / 864e5) : null);
export const totalOf = (x) => x.totalPrice ?? (x.pricePerNight != null && nights(x) > 0 ? x.pricePerNight * nights(x) : null);

export function appBaseUrl() { return `${location.origin}${location.pathname}`; }

export function claudePrompt(trip, group) {
  const existing = (trip.compare || []).filter((x) => !group || x.group === group)
    .map(({ id, name, group: g, pricePerNight, currency, url }) => ({ id, name, group: g, pricePerNight, currency, url }));
  return `Ajută-mă să compar cazări pentru călătoria mea „${trip.title}” (${trip.startDate} – ${trip.endDate}, moneda ${trip.currency}).
${group ? `Grupul de comparat: „${group}”.\n` : ''}
Caută și analizează cazările, apoi răspunde-mi cu UN SINGUR bloc de cod \`\`\`json, în exact acest format (câmpurile lipsă le omiți, nu inventa valori):

{
  "trip": "${trip.id}",
  "group": "${group || 'ex.: Chiang Mai 5-12 dec'}",
  "hotels": [
    {
      "name": "Numele exact al cazării",
      "badge": "o etichetă scurtă, opțional (ex.: Recomandat)",
      "url": "https://link de rezervare sau pagina oficială",
      "image": "https://URL direct către o fotografie (.jpg/.webp), opțional",
      "address": "adresa", "area": "cartierul / zona",
      "lat": 18.79, "lng": 98.98,
      "pricePerNight": 1200, "currency": "${trip.currency}", "totalPrice": 8400,
      "checkIn": "YYYY-MM-DD", "checkOut": "YYYY-MM-DD",
      "rating": 9.1, "reviews": 850,
      "sizeSqm": 35, "bedrooms": 1, "beds": 1, "bathrooms": 1, "maxGuests": 2,
      "breakfast": true, "cancellation": "Anulare gratuită până la ...",
      "amenities": ["piscină", "wifi", "parcare"],
      "pros": ["..."], "cons": ["..."],
      "description": "2-3 propoziții în română",
      "source": "de unde ai luat datele (ex.: Booking.com, 30 nov 2026)"
    }
  ],
  "remove": []
}

Reguli: „rating” pe scara 0-10; prețurile ca numere, fără simboluri; coordonatele reale ale cazării; descrieri, pro și contra în română.
Ca să actualizezi o cazare existentă, trimite același „name” (sau „id”) doar cu câmpurile schimbate. Ca să ștergi, pune numele în „remove”.
${existing.length ? `Cazările pe care le am deja:\n${JSON.stringify(existing)}\n` : ''}
Dacă poți rula cod, adaugă sub bloc și un link: ${appBaseUrl()}#/import/ urmat de encodeURIComponent(JSON-ul de mai sus).`;
}

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch {
    const ta = h('textarea', { class: 'import-text', rows: 12, value: text, readonly: true });
    openDialog({ title: 'Copiază textul', body: ta, wide: true });
    setTimeout(() => ta.select(), 50);
  }
}

// ---------------- View ----------------
export class CompareView {
  constructor(view) {
    this.v = view;
    this.group = null;
    this.sort = 'manual';
  }

  get trip() { return this.v.trip; }

  mutateHotel(id, fn, soft = false) {
    this.v.store.mutate((t) => { const x = (t.compare || []).find((y) => y.id === id); if (x) fn(x, t); }, { soft });
  }

  render() {
    const all = this.trip.compare || [];
    const groups = [...new Set(all.map((x) => x.group).filter(Boolean))];
    if (this.group && !groups.includes(this.group)) this.group = null;
    let list = all.filter((x) => !this.group || x.group === this.group);
    const cur = this.trip.currency;
    if (this.sort === 'price') list = [...list].sort((a, b) => (a.pricePerNight ?? 1e12) - (b.pricePerNight ?? 1e12));
    if (this.sort === 'rating') list = [...list].sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
    if (this.sort === 'fav') list = [...list].sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0));

    const actions = h('div', { class: 'gap' },
      h('button', { class: 'btn small primary', onclick: () => this.openImport() }, icon('download', 16), 'Importă de la Claude'),
      h('button', { class: 'icon-btn', title: 'Mai multe', onclick: (e) => openMenu(e.currentTarget, [
        { label: 'Copiază instrucțiunile pentru Claude', icon: 'copy', onClick: () => this.copyPrompt() },
        { label: 'Adaugă manual o cazare', icon: 'plus', onClick: () => this.editDialog(null) },
        { label: 'Copiază datele ca JSON', icon: 'copy', disabled: !all.length, onClick: () => copyText(JSON.stringify({ trip: this.trip.id, hotels: list }, null, 2), 'JSON copiat.') },
        { label: this.v.layout.classList.contains('no-map') ? 'Arată harta' : 'Ascunde harta (tabel lat)', icon: 'expand', onClick: () => this.v.toggleMapPane() },
        null,
        { label: this.group ? `Șterge toate din „${this.group}”` : 'Șterge toate cazările', icon: 'trash', danger: true, disabled: !list.length, onClick: () => this.removeMany(list) },
      ]) }, icon('more')));

    const body = h('div', { class: 'cmp-wrap' });
    if (!all.length) {
      body.append(h('div', { class: 'cmp-empty' },
        h('p', null, 'Compară cazări una lângă alta: preț, notă, suprafață, paturi, facilități, pro și contra.'),
        h('ol', { class: 'cmp-steps' },
          h('li', null, h('button', { class: 'link-btn', onclick: () => this.copyPrompt() }, icon('copy', 14), 'Copiază instrucțiunile'), ' și lipește-le în orice conversație cu Claude, împreună cu ce cauți (zonă, buget, perioadă).'),
          h('li', null, 'Copiază răspunsul lui Claude (blocul JSON) sau deschide linkul primit.'),
          h('li', null, h('button', { class: 'link-btn', onclick: () => this.openImport() }, icon('download', 14), 'Importă'), ' și confirmă. Aplicația salvează singură pe GitHub.'))));
      return this.v.section('sec-compare', 'Compară cazări', body, { actions });
    }

    if (groups.length) {
      body.append(h('div', { class: 'cmp-groups' },
        h('button', { class: `chip${this.group ? '' : ' on'}`, onclick: () => { this.group = null; this.v.renderContent(); } }, `Toate (${all.length})`),
        groups.map((g) => h('button', { class: `chip${this.group === g ? ' on' : ''}`, onclick: () => { this.group = g; this.v.renderContent(); } }, `${g} (${all.filter((x) => x.group === g).length})`)),
        h('label', { class: 'cmp-sort' }, 'Ordonează: ', h('select', { onchange: (e) => { this.sort = e.target.value; this.v.renderContent(); } },
          [['manual', 'ordinea mea'], ['price', 'preț'], ['rating', 'notă'], ['fav', 'favorite']].map(([k, l]) => h('option', { value: k, selected: this.sort === k }, l))))));
    }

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
    const ROWS = [
      ['Zonă', 'pin', (x) => [x.area, x.address && x.address !== x.area ? h('div', { class: 'muted small' }, x.address) : null, x.distanceKm != null ? h('div', { class: 'muted small' }, `${x.distanceKm} km de centru`) : null]],
      ['Perioadă', 'calendar', (x) => (x.checkIn && x.checkOut ? `${fmtDayMonthYear(x.checkIn)} – ${fmtDayMonthYear(x.checkOut)} (${nights(x)} nopți)` : null)],
      ['Preț total', 'wallet', (x) => (totalOf(x) != null ? h('strong', null, money(x, totalOf(x))) : null)],
      ['Notă', 'check', (x) => (x.rating != null ? h('span', { class: x.rating === bestRating ? 'best' : '' }, `${x.rating}/10`, x.reviews ? h('span', { class: 'muted' }, ` · ${x.reviews} recenzii`) : null) : null)],
      ['Suprafață', 'expand', (x) => (x.sizeSqm != null ? h('span', { class: x.sizeSqm === bestSize ? 'best' : '' }, `${x.sizeSqm} m²`) : null)],
      ['Dormitoare', 'bed', (x) => [x.bedrooms != null ? `${x.bedrooms} ${x.bedrooms === 1 ? 'dormitor' : 'dormitoare'}` : null, x.beds != null || x.bedsText ? h('div', null, x.bedsText || `${x.beds} ${x.beds === 1 ? 'pat' : 'paturi'}`) : null]],
      ['Băi', 'home', (x) => x.bathroomsText || (x.bathrooms != null ? `${x.bathrooms} ${x.bathrooms === 1 ? 'baie' : 'băi'}` : null)],
      ['Persoane', 'walk', (x) => (x.maxGuests != null ? `max. ${x.maxGuests}` : null)],
      ['Mic dejun', 'clock', (x) => (x.breakfast == null ? null : x.breakfast ? 'Inclus' : 'Nu')],
      ['Anulare', 'note', (x) => x.cancellation],
      ['Facilități', 'list', (x) => listCell(x.amenities, 'tags-list')],
      ['Pro', 'plus', (x) => listCell(x.pros, 'pros')],
      ['Contra', 'x', (x) => listCell(x.cons, 'cons')],
      ['Note', 'edit', (x) => (x.notes ? h('div', { class: 'pre' }, x.notes) : null)],
      ['Sursă', 'link', (x) => (x.source ? h('span', { class: 'muted small' }, x.source) : null)],
    ];
    const hasVal = (v) => (Array.isArray(v) ? v.some(hasVal) : v != null && v !== '');

    const table = h('table', { class: 'cmp' },
      h('thead', null, h('tr', null, h('th', { class: 'cmp-label' }, h('button', { class: 'cmp-add', title: 'Adaugă cazări (import de la Claude sau manual)', onclick: (e) => openMenu(e.currentTarget, [{ label: 'Importă de la Claude', icon: 'download', onClick: () => this.openImport() }, { label: 'Copiază instrucțiunile pentru Claude', icon: 'copy', onClick: () => this.copyPrompt() }, { label: 'Adaugă manual', icon: 'edit', onClick: () => this.editDialog(null) }]) }, icon('plus', 26))), list.map((x) => h('th', { class: 'cmp-col', 'data-hotel': x.id }, this.card(x, { cheapest: x.pricePerNight === bestPrice && (x.currency || cur) === mainCur, money }))))),
      h('tbody', null, ROWS.map(([label, ic, fn]) => {
        const cells = list.map(fn);
        if (!cells.some(hasVal)) return null;
        return h('tr', null, h('th', { class: 'cmp-label' }, icon(ic, 15), label), cells.map((c) => h('td', null, c)));
      })));
    body.append(h('div', { class: 'cmp-scroll' }, table));
    return this.v.section('sec-compare', 'Compară cazări', body, { actions });
  }

  card(x, { cheapest, money }) {
    const badges = [x.badge && h('span', { class: 'badge b-custom' }, x.badge), cheapest && h('span', { class: 'badge b-cheap' }, 'Cel mai ieftin'), x.favorite && h('span', { class: 'badge b-fav' }, 'Favorit')].filter(Boolean);
    const img = x.image
      ? h('img', { src: x.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(h('div', { class: 'cmp-ph' }, icon('bed', 34))) })
      : h('div', { class: 'cmp-ph' }, icon('bed', 34));
    const desc = x.description && h('p', { class: 'cmp-desc' }, x.description);
    return h('div', { class: 'cmp-card' },
      h('div', { class: 'cmp-card-head' },
        h('div', { class: 'cmp-name', title: x.name }, x.name),
        h('button', { class: 'icon-btn', title: 'Opțiuni', onclick: (e) => this.hotelMenu(e.currentTarget, x) }, icon('more'))),
      h('div', { class: 'badges' }, badges, x.group && !this.group ? h('span', { class: 'badge' }, x.group) : null),
      h('div', { class: 'cmp-img' }, img,
        h('button', { class: `heart${x.favorite ? ' on' : ''}`, title: x.favorite ? 'Scoate de la favorite' : 'Favorit', onclick: () => this.mutateHotel(x.id, (y) => { y.favorite = !y.favorite; if (!y.favorite) delete y.favorite; }) },
          h('span', { html: `<svg width="18" height="18" viewBox="0 0 24 24" fill="${x.favorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M12 21s-7-4.5-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6C19 16.5 12 21 12 21z"/></svg>` }))),
      h('div', { class: 'cmp-price' },
        h('div', null, x.pricePerNight != null ? [h('strong', null, money(x, x.pricePerNight)), h('span', { class: 'muted' }, '/noapte')] : h('span', { class: 'muted' }, 'Preț necunoscut')),
        x.url && h('a', { class: 'btn small', href: x.url, target: '_blank', rel: 'noopener noreferrer' }, 'Rezervă')),
      desc,
      desc && h('button', { class: 'link-btn more-btn', onclick: (e) => { desc.classList.toggle('open'); e.target.textContent = desc.classList.contains('open') ? 'Mai puțin' : 'Mai multe detalii'; } }, 'Mai multe detalii'));
  }

  hotelMenu(anchor, x) {
    const hasLL = Number.isFinite(x.lat) && Number.isFinite(x.lng);
    openMenu(anchor, [
      { label: 'Editează', icon: 'edit', onClick: () => this.editDialog(x) },
      x.url && { label: 'Deschide pagina de rezervare', icon: 'external', onClick: () => window.open(x.url, '_blank', 'noopener') },
      hasLL && { label: 'Arată pe hartă', icon: 'crosshair', onClick: () => this.v.map.reveal(x.id) },
      { label: 'Adaugă la Rezervări', icon: 'bed', onClick: () => this.toReservation(x) },
      null,
      { label: 'Șterge din comparație', icon: 'trash', danger: true, onClick: () => this.removeMany([x]) },
    ].filter((i) => i !== false && i !== undefined));
  }

  removeMany(list) {
    if (!list.length || !confirm(list.length === 1 ? `Ștergi „${list[0].name}” din comparație?` : `Ștergi ${list.length} cazări din comparație?`)) return;
    const ids = new Set(list.map((x) => x.id));
    this.v.store.mutate((t) => { t.compare = (t.compare || []).filter((x) => !ids.has(x.id)); });
    toast('Șters. Ctrl+Z pentru a anula.');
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
    toast('Adăugată la Rezervări.');
  }

  copyPrompt() { copyText(claudePrompt(this.trip, this.group), 'Instrucțiunile au fost copiate. Lipește-le într-o conversație cu Claude.'); }

  openImport(prefill) {
    const ta = h('textarea', { class: 'import-text', rows: 10, placeholder: 'Lipește aici răspunsul lui Claude (blocul JSON sau linkul de import)…', value: prefill || '' });
    const err = h('p', { class: 'hint err-text' });
    openDialog({
      title: 'Importă cazări de la Claude',
      wide: true,
      body: h('div', { class: 'form' },
        h('p', { class: 'hint' }, 'Poți lipi tot răspunsul: găsesc singur blocul JSON. Cazările cu același nume se actualizează, cele noi se adaugă.'),
        ta,
        h('div', { class: 'gap' },
          h('button', { class: 'btn small', onclick: async () => { try { ta.value = await navigator.clipboard.readText(); } catch { toast('Browserul nu permite citirea clipboard-ului; lipește cu Ctrl+V.'); } } }, icon('copy', 14), 'Lipește din clipboard'),
          h('button', { class: 'link-btn', onclick: () => this.copyPrompt() }, 'Copiază instrucțiunile pentru Claude')),
        err),
      actions: [{ label: 'Renunță' }, {
        label: 'Continuă', primary: true,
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
    if (!n) { toast('Nimic de importat: datele sunt deja la zi sau lipsesc numele cazărilor.'); return; }
    const row = (sign, cls, name, extra) => h('li', { class: cls }, h('strong', null, sign), ' ', name, extra ? h('span', { class: 'muted' }, ` · ${extra}`) : null);
    openDialog({
      title: 'Confirmă importul',
      body: h('div', { class: 'form' },
        plan.otherTrip && h('p', { class: 'hint warn-text' }, `Datele au fost pregătite pentru călătoria „${plan.otherTrip}”. Le import în „${this.trip.title}”.`),
        h('ul', { class: 'import-plan' },
          plan.adds.map((x) => row('+', 'add', x.name, [x.group, x.pricePerNight != null && fmtMoney(x.pricePerNight, x.currency || this.trip.currency)].filter(Boolean).join(' · '))),
          plan.updates.map(({ existing, patch }) => row('~', 'upd', existing.name, `se actualizează: ${Object.keys(patch).filter((k) => k !== 'id' && k !== 'name').join(', ') || 'nimic'}`)),
          plan.removes.map((x) => row('−', 'del', x.name, 'se șterge')))),
      actions: [{ label: 'Renunță' }, {
        label: `Aplică (${n})`, primary: true,
        onClick: () => {
          this.v.store.mutate((t) => applyImport(t, plan));
          const g = plan.adds[0]?.group;
          if (g) this.group = g;
          this.v.renderContent();
          this.v.scrollTo('sec-compare');
          toast(this.v.ctrl.remoteConfigured() ? 'Importat. Se salvează pe GitHub…' : 'Importat (doar în acest browser; conectează GitHub în Setări).');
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
      field('name', 'Nume'),
      h('div', { class: 'row2' }, field('group', 'Grup (ex.: Chiang Mai 5-12 dec)'), field('badge', 'Etichetă')),
      h('div', { class: 'row3' }, field('pricePerNight', 'Preț / noapte', 'number', { step: 'any', min: 0 }), field('currency', 'Monedă', 'text', { placeholder: this.trip.currency, maxlength: 3 }), field('totalPrice', 'Preț total', 'number', { step: 'any', min: 0 })),
      h('div', { class: 'row2' }, field('checkIn', 'Check-in', 'date'), field('checkOut', 'Check-out', 'date')),
      h('div', { class: 'row2' }, field('url', 'Link rezervare', 'url'), field('image', 'Link fotografie', 'url')),
      h('div', { class: 'row2' }, field('area', 'Zonă'), field('address', 'Adresă')),
      h('div', { class: 'row3' }, field('rating', 'Notă (0-10)', 'number', { step: 0.1, min: 0, max: 10 }), field('reviews', 'Nr. recenzii', 'number'), field('sizeSqm', 'Suprafață (m²)', 'number')),
      h('div', { class: 'row3' }, field('bedrooms', 'Dormitoare', 'number'), field('beds', 'Paturi', 'number'), field('bathrooms', 'Băi', 'number')),
      h('div', { class: 'row3' }, field('maxGuests', 'Persoane max.', 'number'), field('lat', 'Lat', 'number', { step: 'any' }), field('lng', 'Lng', 'number', { step: 'any' })),
      field('breakfast', 'Mic dejun inclus', 'checkbox'),
      field('cancellation', 'Anulare'),
      field('amenities', 'Facilități (câte una pe rând)', 'textarea'),
      h('div', { class: 'row2' }, field('pros', 'Pro (câte unul pe rând)', 'textarea'), field('cons', 'Contra (câte unul pe rând)', 'textarea')),
      field('description', 'Descriere', 'textarea'),
      field('notes', 'Notițele mele', 'textarea'));
    // Adding (not editing): a second tab takes the JSON reply from Claude instead.
    let mode = 'manual';
    let tabs = null;
    const ta = h('textarea', { class: 'import-text', rows: 9, placeholder: 'Lipește aici răspunsul lui Claude (blocul JSON sau linkul de import)…' });
    const jerr = h('p', { class: 'hint err-text' });
    if (!x) {
      tabs = modeTabs([
        { key: 'manual', label: 'Manual', icon: 'edit', el: body },
        { key: 'json', label: 'Din Claude (JSON)', icon: 'copy', el: h('div', { class: 'form' },
          h('p', { class: 'hint' }, 'Copiază instrucțiunile, lipește-le într-o conversație cu Claude împreună cu ce cauți (zonă, buget, perioadă), apoi lipește aici răspunsul. Poate conține mai multe cazări.'),
          h('div', { class: 'gap' }, h('button', { type: 'button', class: 'btn small', onclick: () => this.copyPrompt() }, icon('copy', 14), 'Copiază instrucțiunile pentru Claude')),
          ta, jerr) },
      ], (k) => { mode = k; });
    }
    openDialog({
      title: x ? 'Editează cazarea' : 'Adaugă o cazare',
      wide: true,
      body: tabs ? tabs.el : body,
      actions: [{ label: 'Renunță' }, {
        label: x ? 'Salvează' : 'Adaugă', primary: true,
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
          if (!raw.name) { toast('Numele e obligatoriu.'); return false; }
          const patch = cleanHotel(raw, { partial: true });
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
