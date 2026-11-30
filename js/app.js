import { h, icon, toast, debounce, slugify, download, pickFile, fmtDayMonthYear, hasLL, LOGO_SVG, addDays, toISO } from './utils.js';
import { Store, blankTrip, normalizeTrip, DAY_COLORS, RES_TYPES } from './store.js';
import * as sync from './sync.js';
import { TripView, isBookingType } from './tripView.js';
import { openDialog } from './ui.js';
import { parsePayload, parseBookingsPayload } from './compare.js';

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
    const entry = { id: trip.id, title: trip.title, startDate: trip.startDate, endDate: trip.endDate };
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
  app.replaceChildren(h('div', { class: 'loading' }, 'Loading…'));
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
    body: h('div', { class: 'form' },
      h('p', { class: 'hint' }, 'Trips are JSON files in the repository, under ', h('code', null, 'data/trips/'), '. With a token, the app reads and saves them directly on GitHub (and picks up changes made by Claude right away).'),
      h('div', { class: 'row2' }, h('label', { class: 'field' }, h('span', null, 'Owner'), owner), h('label', { class: 'field' }, h('span', null, 'Repo'), repo)),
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
  const grid = h('div', { class: 'trip-grid' }, h('div', { class: 'loading' }, 'Loading…'));
  app.replaceChildren(h('div', { class: 'home' },
    h('header', { class: 'home-top' },
      h('a', { class: 'logo', href: '#/', html: LOGO_SVG }), h('span', { class: 'brand' }, 'Wanderer'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: openSettings, title: 'Settings', 'aria-label': 'Settings' }, icon('settings', 16), h('span', null, 'Settings'))),
    h('main', { class: 'home-main' },
      h('div', { class: 'home-title' }, h('h1', null, 'My trips'),
        h('button', { class: 'new-trip-btn', onclick: newTripDialog, title: 'New trip', 'aria-label': 'New trip' }, icon('plus', 22))),
      !sync.hasRemote() && h('div', { class: 'banner' }, h('div', null, 'Read-only: connect GitHub in Settings to save changes to the repository.')),
      grid)));

  let list = [];
  try { const r = await sync.read(INDEX); if (r) list = JSON.parse(r.text).trips || []; }
  catch (e) { toast(`Could not read the trip list: ${e.message}`, 5000); }
  const seen = new Set(list.map((x) => x.id));
  const drafts = sync.listDrafts();
  for (const d of drafts) if (!seen.has(d.trip.id)) list.push({ ...d.trip, localOnly: true });
  const dirtyIds = new Set(drafts.filter((d) => d.dirty).map((d) => d.trip.id));
  const today = toISO(new Date());
  list.sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));

  grid.replaceChildren(...(list.length ? list.map((t) => tripCard(t, { today, dirty: dirtyIds.has(t.id) }))
    : [h('div', { class: 'empty-state' }, h('p', null, 'No trips yet.'), h('button', { class: 'btn primary', onclick: newTripDialog }, 'Create your first trip'))]));
}

// ---------- Trip cards on the home page ----------
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const SHORT_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dm = (d) => `${+d.slice(8, 10)} ${SHORT_MON[+d.slice(5, 7) - 1]}`;

// A card shows what's in the index at once, then fills in the map cover, progress and
// counts once the trip file has loaded.
function tripCard(t, { today, dirty }) {
  const total = t.startDate && t.endDate ? daysBetween(t.startDate, t.endDate) + 1 : 0;
  const past = t.endDate && t.endDate < today, now = !past && t.startDate && t.startDate <= today;
  const status = past ? 'Finished' : now ? `Day ${daysBetween(t.startDate, today) + 1} of ${total}`
    : t.startDate ? (() => { const n = daysBetween(today, t.startDate); return n === 1 ? 'Tomorrow' : `In ${n} days`; })() : 'No dates';
  const cover = h('div', { class: 'tcard-cover', style: { '--h': String([...t.id].reduce((x, c) => x + c.charCodeAt(0), 0) % 360) } },
    h('span', { class: `tcard-status${now ? ' live' : ''}` }, status));
  const stats = h('div', { class: 'tcard-stats' });
  const next = h('div', { class: 'tcard-next', hidden: true });
  const card = h('a', { class: 'tcard', href: `#/trip/${t.id}` },
    cover,
    h('div', { class: 'tcard-body' },
      h('div', { class: 'tcard-title' }, t.title),
      h('div', { class: 'tcard-dates' }, t.startDate ? `${fmtDayMonthYear(t.startDate)} – ${fmtDayMonthYear(t.endDate)}${total ? ` · ${total} days` : ''}` : 'No dates'),
      now && h('div', { class: 'tcard-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': daysBetween(t.startDate, today) + 1 },
        h('span', { style: { width: `${Math.min(100, ((daysBetween(t.startDate, today) + 1) / total) * 100)}%` } })),
      stats, next,
      (t.localOnly || dirty) && h('div', { class: 'tags' },
        t.localOnly && h('span', { class: 'tag warn' }, 'Local only'),
        dirty && !t.localOnly && h('span', { class: 'tag warn' }, 'Unsaved'))));
  loadTripSummary(t).then((trip) => {
    if (!trip) return;
    const placed = trip.days.flatMap((d, i) => d.items.filter((x) => x.type !== 'note' && hasLL(x)).map((x) => ({ ...x, color: DAY_COLORS[i % DAY_COLORS.length] })));
    const ideas = (trip.places || []).filter((x) => x.type !== 'note' && hasLL(x)).map((x) => ({ ...x, color: '#7c8490' }));
    const pts = [...ideas, ...placed];
    if (pts.length) cover.prepend(staticMap(pts));
    const nPlaces = trip.days.reduce((n, d) => n + d.items.filter((x) => x.type !== 'note').length, 0) + (trip.places || []).filter((x) => x.type !== 'note').length;
    const res = trip.reservations || [];
    const count = (type) => res.filter((r) => r.type === type).length;
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    stats.textContent = [nPlaces && plural(nPlaces, 'place', 'places'), count('flight') && plural(count('flight'), 'flight', 'flights'),
      count('hotel') && plural(count('hotel'), 'stay', 'stays'), count('rental') && plural(count('rental'), 'rental', 'rentals')].filter(Boolean).join(' · ');
    // Next booking from today on (trips not finished).
    if (!past) {
      const up = res.filter((r) => r.start && r.start.slice(0, 10) >= today).sort((a, b) => a.start.localeCompare(b.start))[0];
      if (up) {
        const T = RES_TYPES[up.type] || RES_TYPES.other;
        const name = up.type === 'flight' && up.from && up.to ? `${up.flightNumber || ''} ${up.from} → ${up.to}`.trim()
          : up.type === 'rental' ? (up.vehicle || up.title) : (up.title || T.label).replace(/\s*\([^)]*\)\s*$/, '');
        next.replaceChildren(h('span', { class: 'tcard-next-label' }, 'Next'), `${T.emoji} ${name} · ${dm(up.start)}`);
        next.hidden = false;
      }
    }
  });
  return card;
}

async function loadTripSummary(t) {
  try {
    const d = sync.getDraft(t.id);
    if (d?.trip) return normalizeTrip(structuredClone(d.trip));
    const r = await sync.read(tripPath(t.id));
    return r ? normalizeTrip(JSON.parse(r.text)) : null;
  } catch { return null; }
}

// Map cover from OpenStreetMap tiles, framed on the trip's places, with a dot per place.
function staticMap(pts, W = 640, H = 260) {
  const TS = 256;
  const px = (lng, z) => ((lng + 180) / 360) * TS * 2 ** z;
  const py = (lat, z) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * TS * 2 ** z; };
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
  const [s, n, w, e] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  // The cover is cropped to the card, so frame the places in its middle part.
  let z = 12;
  while (z > 2 && (px(e, z) - px(w, z) > 300 || py(s, z) - py(n, z) > 130)) z--;
  const cx = (px(w, z) + px(e, z)) / 2, cy = (py(n, z) + py(s, z)) / 2;
  const x0 = cx - W / 2, y0 = cy - H / 2, max = 2 ** z;
  const tiles = [];
  for (let tx = Math.floor(x0 / TS); tx <= Math.floor((x0 + W) / TS); tx++) {
    for (let ty = Math.floor(y0 / TS); ty <= Math.floor((y0 + H) / TS); ty++) {
      if (ty < 0 || ty >= max) continue;
      tiles.push(h('img', { src: `https://tile.openstreetmap.org/${z}/${((tx % max) + max) % max}/${ty}.png`, alt: '', loading: 'lazy', referrerpolicy: 'strict-origin-when-cross-origin',
        style: { left: `${tx * TS - x0}px`, top: `${ty * TS - y0}px` } }));
    }
  }
  const dots = pts.map((p) => h('span', { class: 'tcard-dot', style: { left: `${px(p.lng, z) - x0}px`, top: `${py(p.lat, z) - y0}px`, background: p.color } }));
  return h('div', { class: 'tcard-map', 'aria-hidden': 'true' }, h('div', { class: 'tcard-map-inner', style: { width: `${W}px`, height: `${H}px` } }, tiles, dots));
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
  let payload = parseBookingsPayload(raw, isBookingType);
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
