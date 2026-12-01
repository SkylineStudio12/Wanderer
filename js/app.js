import { h, icon, toast, debounce, slugify, download, pickFile, fmtDayMonthYear, hasLL, LOGO_SVG, addDays, toISO } from './utils.js';
import { Store, blankTrip, normalizeTrip, RES_TYPES, KINDS, kindOf } from './store.js';
import { aircraftUrl } from './flights.js';
import * as sync from './sync.js';
import { TripView, isBookingType } from './tripView.js';
import { openDialog } from './ui.js';
import { orbLoading } from './orb.js';
import { parsePayload, parseBookingsPayload, parsePlacesPayload } from './compare.js';

const app = document.getElementById('app');
const INDEX = 'data/trips/index.json';
const tripPath = (id) => `data/trips/${id}.json`;
const serialize = (t) => `${JSON.stringify(t, null, 2)}\n`;

// ---------------- Trip controller ----------------
const store = new Store();
const ctrl = {
  store,
  id: null,
  baseSha: null,
  status: 'saved',
  view: null,
  rev: 0,
  saving: false,
  pending: false,
  indexKey: null,

  remoteConfigured: () => sync.hasRemote(),
  setStatus(s) { this.status = s; this.view?.updateStatus(s); },

  persistDraft(dirty) {
    if (!sync.setDraft(this.id, { trip: store.trip, baseSha: this.baseSha, dirty })) toast('Local storage is full; save to GitHub.');
  },

  async save({ force = false } = {}) {
    if (!this.id) return;
    if (!sync.hasRemote()) { this.openSettings(); return; }
    if (this.saving) { this.pending = true; return; }
    const id = this.id, rev0 = this.rev, trip = store.trip;
    this.saving = true;
    this.setStatus('saving');
    try {
      if (force) this.baseSha = (await sync.readRemote(tripPath(id)))?.sha || null;
      const sha = await sync.writeRemote(tripPath(id), serialize(trip), this.baseSha, `${this.baseSha ? 'Update' : 'Create'} trip: ${trip.title}`);
      if (this.id !== id) return;
      this.baseSha = sha;
      await this.ensureIndex(trip).catch((e) => toast(`Indexul nu a putut fi actualizat: ${e.message}`));
      if (this.rev === rev0) { this.persistDraft(false); this.setStatus('saved'); }
      else { this.persistDraft(true); this.setStatus('dirty'); this.pending = true; }
    } catch (e) {
      if (e.conflict) this.setStatus('conflict');
      else { this.setStatus('error'); toast(`Save failed: ${e.message}`, 5000); }
    } finally {
      this.saving = false;
      if (this.pending) { this.pending = false; if (this.status === 'dirty') this.scheduleSave(); }
    }
  },

  scheduleSave: debounce(() => ctrl.save(), 4000),

  async ensureIndex(trip) {
    const entry = { id: trip.id, title: trip.title, startDate: trip.startDate, endDate: trip.endDate, ...(trip.cover ? { cover: trip.cover } : {}) };
    const key = JSON.stringify(entry);
    if (key === this.indexKey) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await sync.readRemote(INDEX);
      const idx = r ? JSON.parse(r.text) : { trips: [] };
      idx.trips ||= [];
      const i = idx.trips.findIndex((x) => x.id === trip.id);
      if (i >= 0 && JSON.stringify(idx.trips[i]) === key) { this.indexKey = key; return; }
      if (i >= 0) idx.trips[i] = entry; else idx.trips.push(entry);
      idx.trips.sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''));
      try {
        await sync.writeRemote(INDEX, serialize(idx), r?.sha, `Index: ${trip.title}`);
        this.indexKey = key;
        return;
      } catch (e) { if (!e.conflict || attempt) throw e; }
    }
  },

  async reloadRemote() {
    try {
      const r = await sync.read(tripPath(this.id));
      if (!r) { toast('The file does not exist on GitHub yet.'); return; }
      this.baseSha = r.sha;
      store.set(JSON.parse(r.text));
      this.persistDraft(false);
      this.setStatus(sync.hasRemote() ? 'saved' : 'local');
      this.view.render();
      toast('Loaded from GitHub.');
    } catch (e) { toast(`Could not load: ${e.message}`, 5000); }
  },

  exportJSON() { download(`${this.id}.json`, serialize(store.trip)); },

  async importJSON() {
    const text = await pickFile();
    if (!text) return;
    try {
      const data = JSON.parse(text);
      if (!data.days && !data.places) throw new Error('this does not look like a trip file');
      store.mutate((t) => {
        for (const k of Object.keys(t)) delete t[k];
        Object.assign(t, normalizeTrip({ ...data, id: this.id }));
      });
      this.view.render();
      toast('Imported. Press Ctrl+Z to undo.');
    } catch (e) { toast(`Invalid file: ${e.message}`, 5000); }
  },

  exportKML() {
    const t = store.trip;
    const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const pm = (it) => `<Placemark><name>${esc(it.name)}</name><description>${esc(it.notes || it.address || '')}</description><Point><coordinates>${it.lng},${it.lat},0</coordinates></Point></Placemark>`;
    const folders = [
      ...t.days.map((d) => ({ name: d.date + (d.subtitle ? ` ${d.subtitle}` : ''), items: d.items.filter(hasLL) })),
      { name: 'To visit', items: t.places.filter(hasLL) },
    ].filter((f) => f.items.length);
    const kml = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(t.title)}</name>${folders.map((f) => `<Folder><name>${esc(f.name)}</name>${f.items.map(pm).join('')}</Folder>`).join('')}</Document></kml>\n`;
    download(`${this.id}.kml`, kml, 'application/vnd.google-earth.kml+xml');
  },

  async deleteTrip() {
    const t = store.trip;
    if (!confirm(`Delete the trip “${t.title}” permanently?`)) return;
    try {
      if (sync.hasRemote()) {
        const r = await sync.readRemote(tripPath(t.id));
        if (r) await sync.deleteRemote(tripPath(t.id), r.sha, `Delete trip: ${t.title}`);
        const ir = await sync.readRemote(INDEX);
        if (ir) {
          const idx = JSON.parse(ir.text);
          idx.trips = (idx.trips || []).filter((x) => x.id !== t.id);
          await sync.writeRemote(INDEX, serialize(idx), ir.sha, `Index: remove ${t.title}`);
        }
      }
      sync.clearDraft(t.id);
      this.id = null;
      location.hash = '#/';
      toast('Trip deleted.');
    } catch (e) { toast(`Could not delete: ${e.message}`, 5000); }
  },

  openSettings,
};

store.subscribe((ev) => {
  if (ev.type !== 'change' || !ctrl.id) return;
  ctrl.rev++;
  ctrl.persistDraft(true);
  if (sync.hasRemote()) {
    if (ctrl.status !== 'conflict') ctrl.setStatus('dirty');
    if (sync.getSettings().autosave && ctrl.status !== 'conflict') ctrl.scheduleSave();
  } else ctrl.setStatus('local');
  ctrl.view?.onChange(ev);
});

async function openTrip(id) {
  if (ctrl.id === id && ctrl.view) return;
  ctrl.id = id;
  ctrl.indexKey = null;
  ctrl.view = null;
  app.replaceChildren(orbLoading('Opening the trip…', 'working'));
  let remote = null, err = null;
  try { remote = await sync.read(tripPath(id)); } catch (e) { err = e; }
  if (ctrl.id !== id) return;
  const draft = sync.getDraft(id);
  let trip, dirty = false;
  ctrl.baseSha = remote?.sha || null;

  if (draft?.dirty) {
    const remoteChanged = remote && sync.hasRemote() && draft.baseSha && remote.sha !== draft.baseSha;
    if (remoteChanged && !confirm('You have unsaved changes on this device, but the file also changed on GitHub (for example, edited by Claude).\n\nOK = keep the local changes (they will overwrite GitHub)\nCancel = use the GitHub version')) {
      trip = JSON.parse(remote.text);
    } else { trip = draft.trip; dirty = true; }
  } else if (remote) trip = JSON.parse(remote.text);
  else if (draft) { trip = draft.trip; dirty = !remote; }

  if (!trip) {
    app.replaceChildren(h('div', { class: 'empty-state' },
      h('h2', null, 'Trip not found'),
      h('p', null, err ? `Error: ${err.message}` : `${tripPath(id)} does not exist.`),
      h('a', { class: 'btn', href: '#/' }, 'Back to trips')));
    return;
  }
  trip.id = id;
  store.set(trip);
  ctrl.view = new TripView(app, ctrl);
  ctrl.persistDraft(dirty);
  ctrl.setStatus(dirty ? (sync.hasRemote() ? 'dirty' : 'local') : 'saved');
  ctrl.view.render();
  if (dirty && sync.hasRemote() && sync.getSettings().autosave) ctrl.scheduleSave();
  ctrl.view.checkPendingImport();
}

// Pick up edits made elsewhere (e.g. by Claude committing to the repo).
async function checkRemote() {
  if (!ctrl.id || !ctrl.view || !sync.hasRemote() || ctrl.saving || ctrl.status !== 'saved' || document.hidden) return;
  try {
    const r = await sync.readRemote(tripPath(ctrl.id));
    if (r && r.sha !== ctrl.baseSha && ctrl.status === 'saved' && !ctrl.saving) {
      ctrl.baseSha = r.sha;
      store.set(JSON.parse(r.text));
      ctrl.persistDraft(false);
      ctrl.view.render();
      toast('Loaded the new version from GitHub.');
    }
  } catch { /* offline */ }
}
window.addEventListener('focus', checkRemote);
document.addEventListener('visibilitychange', checkRemote);
setInterval(checkRemote, 60000);

window.addEventListener('beforeunload', (e) => {
  if (ctrl.id && ['dirty', 'saving', 'error', 'conflict'].includes(ctrl.status)) { e.preventDefault(); e.returnValue = ''; }
});

document.addEventListener('keydown', (e) => {
  if (!ctrl.view || !(e.ctrlKey || e.metaKey)) return;
  const tag = document.activeElement?.tagName;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); ctrl.save(); return; }
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); store.undo(); }
  else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); store.redo(); }
});

// ---------------- Settings ----------------
function openSettings() {
  const s = sync.getSettings();
  const owner = h('input', { value: s.owner, placeholder: 'github-user' });
  const repo = h('input', { value: s.repo, placeholder: 'repo-name' });
  const branch = h('input', { value: s.branch });
  const token = h('input', { type: 'password', value: s.token, placeholder: 'github_pat_…', autocomplete: 'off' });
  const autosave = h('input', { type: 'checkbox', checked: s.autosave });
  const msg = h('p', { class: 'hint' });
  const values = () => ({ owner: owner.value.trim(), repo: repo.value.trim(), branch: branch.value.trim() || 'main', token: token.value.trim(), autosave: autosave.checked });
  openDialog({
    title: 'GitHub settings',
    body: h('div', { class: 'form plain-labels' },
      h('p', { class: 'hint' }, 'Trips are JSON files in the repository, under ', h('code', null, 'data/trips/'), '. With a token, the app reads and saves them directly on GitHub (and picks up changes made by Claude right away).'),
      h('div', { class: 'row2 keep' }, h('label', { class: 'field' }, h('span', null, 'Owner'), owner), h('label', { class: 'field' }, h('span', null, 'Repo'), repo)),
      h('label', { class: 'field' }, h('span', null, 'Branch'), branch),
      h('label', { class: 'field' }, h('span', null, 'Personal access token (fine-grained)'), token),
      h('p', { class: 'hint' }, 'Create it in GitHub → Settings → Developer settings → Fine-grained tokens, for this repository only, with the “Contents: Read and write” permission. The token stays in this browser only.'),
      h('label', { class: 'check' }, autosave, ' Save automatically after every change'),
      msg),
    actions: [
      { label: 'Test', onClick: async () => {
        const prev = sync.getSettings();
        sync.saveSettings(values());
        msg.textContent = 'Checking…';
        try { const r = await sync.testConnection(); msg.textContent = `Connected to ${r.full_name}, with write access.`; }
        catch (e) { msg.textContent = `Error: ${e.message}`; }
        sync.saveSettings(prev);
        return false;
      } },
      { label: 'Save', primary: true, onClick: () => {
        sync.saveSettings(values());
        toast('Settings saved.');
        if (ctrl.view) {
          ctrl.setStatus(sync.hasRemote() ? (ctrl.status === 'local' ? 'dirty' : ctrl.status) : 'local');
          if (sync.hasRemote() && ctrl.status === 'dirty') ctrl.save();
        } else route();
      } },
    ],
  });
}

// ---------------- Home ----------------
async function showHome() {
  ctrl.id = null;
  ctrl.view = null;
  document.title = 'Wanderer · Trips';
  const grid = h('div', { class: 'trip-grid' }, orbLoading('Loading your trips…', 'breathing'));
  const rails = h('div', { class: 'home-rails' });
  app.replaceChildren(h('div', { class: 'home' },
    h('header', { class: 'home-top' },
      h('a', { class: 'logo', href: '#/', html: LOGO_SVG }), h('span', { class: 'brand' }, 'Wanderer'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: openSettings, title: 'Settings', 'aria-label': 'Settings' }, icon('settings', 16), h('span', null, 'Settings'))),
    h('main', { class: 'home-main' },
      h('div', { class: 'home-title' }, h('h1', null, 'My trips'),
        h('button', { class: 'new-trip-btn', onclick: newTripDialog, title: 'New trip', 'aria-label': 'New trip' }, icon('plus', 22))),
      !sync.hasRemote() && h('div', { class: 'banner' }, h('div', null, 'Read-only: connect GitHub in Settings to save changes to the repository.')),
      grid, rails)));

  let list = [];
  try { const r = await sync.read(INDEX); if (r) list = JSON.parse(r.text).trips || []; }
  catch (e) { toast(`Could not read the trip list: ${e.message}`, 5000); }
  const seen = new Set(list.map((x) => x.id));
  const drafts = sync.listDrafts();
  for (const d of drafts) if (!seen.has(d.trip.id)) list.push({ ...d.trip, localOnly: true });
  const dirtyIds = new Set(drafts.filter((d) => d.dirty).map((d) => d.trip.id));
  const today = toISO(new Date());
  list.sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));

  grid.replaceChildren(...(list.length ? list.map((t) => {
    const status = t.endDate && t.endDate < today ? 'Finished' : t.startDate && t.startDate <= today ? 'In progress' : 'Upcoming';
    const days = t.startDate && t.endDate ? Math.round((Date.parse(t.endDate) - Date.parse(t.startDate)) / 864e5) + 1 : 0;
    // Photo first: the cover is the card; status and length sit on it, title and dates below.
    return h('a', { class: 'trip-card', href: `#/trip/${t.id}` },
      h('div', { class: 'trip-card-art', style: { '--h': String([...t.id].reduce((s, c) => s + c.charCodeAt(0), 0) % 360) } },
        t.cover ? h('img', { src: t.cover, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(icon('map', 28)) }) : icon('map', 28),
        h('div', { class: 'tags trip-card-tags' },
          h('span', { class: 'tag' }, status),
          t.localOnly && h('span', { class: 'tag warn' }, 'Local only'),
          dirtyIds.has(t.id) && !t.localOnly && h('span', { class: 'tag warn' }, 'Unsaved')),
        days > 0 && h('span', { class: 'trip-card-pill' }, `${days} days`)),
      h('div', { class: 'trip-card-body' },
        h('div', { class: 'overline' }, t.startDate ? `${fmtDayMonthYear(t.startDate)} – ${fmtDayMonthYear(t.endDate)}` : 'No dates'),
        h('div', { class: 'trip-card-title' }, t.title)));
  }) : [h('div', { class: 'empty-state' }, h('p', null, 'No trips yet.'), h('button', { class: 'btn primary', onclick: newTripDialog }, 'Create your first trip'))]));

  // The trip under way (or the next one): what's coming up and what you've seen, as scrolling rows.
  const cur = list.find((t) => t.startDate <= today && (!t.endDate || t.endDate >= today)) || [...list].reverse().find((t) => t.startDate > today);
  if (cur) homeRails(rails, cur, today).catch(() => {});
}

// Horizontal rows of photo-first cards on the home page. A card opens the trip at that item.
async function homeRails(box, t, today) {
  const draft = sync.getDraft(t.id);
  let trip = draft?.dirty ? draft.trip : null;
  if (!trip) { const r = await sync.read(tripPath(t.id)); trip = r ? JSON.parse(r.text) : draft?.trip; }
  if (!trip) return;
  const open = (id) => { try { sessionStorage.setItem('wanderer:reveal', id); } catch { /* ignore */ } location.hash = `#/trip/${t.id}`; };
  const card = ({ id, img, emoji, over, title, sub, contain }) => h('button', { type: 'button', class: 'rail-card', onclick: () => open(id) },
    h('div', { class: `rail-card-img${contain ? ' contain' : ''}` }, img ? h('img', { src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(h('span', { class: 'rail-card-emoji' }, emoji)) }) : h('span', { class: 'rail-card-emoji' }, emoji)),
    h('div', { class: 'overline' }, over), h('div', { class: 'rail-card-title' }, title), sub && h('div', { class: 'rail-card-sub' }, sub));
  const rail = (title, cards) => cards.length > 0 && h('section', { class: 'home-rail' },
    h('h2', null, title), h('div', { class: 'carousel' }, cards));
  const fmt = (d) => fmtDayMonthYear(d.slice(0, 10));
  const next = (trip.reservations || []).filter((r) => (r.end || r.start || '').slice(0, 10) >= today)
    .sort((a, b) => (a.start || '').localeCompare(b.start || '')).slice(0, 12)
    .map((r) => {
      const T = RES_TYPES[r.type] || RES_TYPES.other;
      return card({ id: r.id, img: r.type === 'flight' ? aircraftUrl(r) : r.image, contain: r.type === 'flight', emoji: T.emoji,
        over: r.start ? fmt(r.start) : T.label, title: r.title || (r.type === 'flight' ? [r.from, r.to].filter(Boolean).join(' → ') || r.flightNumber : T.label),
        sub: r.type === 'flight' ? [r.flightNumber, r.airline].filter(Boolean).join(' · ') : r.type === 'rental' ? r.city : null });
    });
  // Visits are the itinerary's stops marked visited (older trips: the "visited" list).
  const seen = [...(trip.days || []).flatMap((d) => d.items.filter((x) => x.visited).map((x) => ({ ...x, date: d.date }))), ...(trip.visited || [])].filter((x) => x.type !== 'note')
    .sort((a, b) => `${b.date || ''}${b.time || ''}`.localeCompare(`${a.date || ''}${a.time || ''}`)).slice(0, 12)
    .map((x) => card({ id: x.id, img: x.photos?.[0], emoji: KINDS[kindOf(x)]?.emoji || '📍', over: x.date ? fmt(x.date) : 'Visited', title: x.name, sub: x.rating ? '★'.repeat(x.rating) : null }));
  box.replaceChildren(...[rail('Coming up', next), rail('Recently visited', seen)].filter(Boolean));
}

function newTripDialog() {
  const today = toISO(new Date());
  const title = h('input', { placeholder: 'e.g. Japan 2027' });
  const start = h('input', { type: 'date', value: addDays(today, 30) });
  const end = h('input', { type: 'date', value: addDays(today, 37) });
  const currency = h('input', { value: 'EUR', maxlength: 3 });
  openDialog({
    title: 'New trip',
    body: h('div', { class: 'form' },
      h('label', { class: 'field' }, h('span', null, 'Where are you going?'), title),
      h('div', { class: 'row2' }, h('label', { class: 'field' }, h('span', null, 'Start'), start), h('label', { class: 'field' }, h('span', null, 'End'), end)),
      h('label', { class: 'field' }, h('span', null, 'Currency'), currency)),
    actions: [{ label: 'Cancel' }, {
      label: 'Create', primary: true,
      onClick: async () => {
        const name = title.value.trim();
        if (!name) { title.focus(); return false; }
        if (!start.value || !end.value || start.value > end.value) { toast('Check the dates.'); return false; }
        const year = start.value.slice(0, 4);
        const slug = slugify(name);
        let id = slug.endsWith(year) ? slug : `${slug}-${year}`;
        let exists = sync.getDraft(id);
        try { exists ||= await sync.read(tripPath(id)); } catch { /* ignore */ }
        if (exists) id = `${id}-${Math.random().toString(36).slice(2, 5)}`;
        const trip = blankTrip({ id, title: name, startDate: start.value, endDate: end.value, currency: currency.value.trim().toUpperCase() || 'EUR' });
        sync.setDraft(id, { trip, baseSha: null, dirty: true });
        location.hash = `#/trip/${id}`;
        return true;
      },
    }],
  });
  setTimeout(() => title.focus(), 50);
}

// ---------------- Router ----------------
// #/import/<payload>: hotels sent by another Claude as a link.
async function handleImportLink(raw) {
  // Bookings (a list with booking types, or { trip, reservations }) or compare stays.
  let payload = parseBookingsPayload(raw, isBookingType) || parsePlacesPayload(raw);
  if (!payload) {
    try { payload = parsePayload(raw); } catch (e) { toast(e.message, 6000); location.replace('#/'); return; }
  }
  let id = payload.trip || (ctrl.id && ctrl.view ? ctrl.id : null);
  if (!id) {
    try { const r = await sync.read(INDEX); const trips = r ? JSON.parse(r.text).trips || [] : []; if (trips.length === 1) id = trips[0].id; } catch { /* ignore */ }
  }
  if (!id) { toast('The link does not say which trip it is for. Open the trip and use “Import from Claude”.', 6000); location.replace('#/'); return; }
  try { sessionStorage.setItem('hoinar:pendingImport', raw); } catch { /* ignore */ }
  if (ctrl.id === id && ctrl.view) { location.replace(`#/trip/${id}`); ctrl.view.checkPendingImport(); return; }
  location.replace(`#/trip/${id}`);
}

function route() {
  const imp = location.hash.match(/^#\/import\/(.+)$/s);
  if (imp) { handleImportLink(imp[1]); return; }
  const m = location.hash.match(/^#\/trip\/([\w-]+)/);
  if (m) openTrip(m[1]);
  else showHome();
}
window.addEventListener('hashchange', route);
route();
