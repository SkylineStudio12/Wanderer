import { h, icon, toast, debounce, slugify, download, pickFile, fmtDayMonthYear, hasLL, LOGO_SVG, addDays, toISO } from './utils.js';
import { Store, blankTrip, normalizeTrip } from './store.js';
import * as sync from './sync.js';
import { TripView } from './tripView.js';
import { openDialog } from './ui.js';
import { parsePayload } from './compare.js';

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
    if (!sync.setDraft(this.id, { trip: store.trip, baseSha: this.baseSha, dirty })) toast('Spațiul local este plin; salvează pe GitHub.');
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
      const sha = await sync.writeRemote(tripPath(id), serialize(trip), this.baseSha, `${this.baseSha ? 'Actualizează' : 'Creează'} călătoria: ${trip.title}`);
      if (this.id !== id) return;
      this.baseSha = sha;
      await this.ensureIndex(trip).catch((e) => toast(`Indexul nu a putut fi actualizat: ${e.message}`));
      if (this.rev === rev0) { this.persistDraft(false); this.setStatus('saved'); }
      else { this.persistDraft(true); this.setStatus('dirty'); this.pending = true; }
    } catch (e) {
      if (e.conflict) this.setStatus('conflict');
      else { this.setStatus('error'); toast(`Eroare la salvare: ${e.message}`, 5000); }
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
      if (!r) { toast('Fișierul nu există încă pe GitHub.'); return; }
      this.baseSha = r.sha;
      store.set(JSON.parse(r.text));
      this.persistDraft(false);
      this.setStatus(sync.hasRemote() ? 'saved' : 'local');
      this.view.render();
      toast('Încărcat de pe GitHub.');
    } catch (e) { toast(`Nu s-a putut încărca: ${e.message}`, 5000); }
  },

  exportJSON() { download(`${this.id}.json`, serialize(store.trip)); },

  async importJSON() {
    const text = await pickFile();
    if (!text) return;
    try {
      const data = JSON.parse(text);
      if (!data.days && !data.places) throw new Error('nu pare un fișier de călătorie');
      store.mutate((t) => {
        for (const k of Object.keys(t)) delete t[k];
        Object.assign(t, normalizeTrip({ ...data, id: this.id }));
      });
      this.view.render();
      toast('Importat. Poți anula cu Ctrl+Z.');
    } catch (e) { toast(`Fișier invalid: ${e.message}`, 5000); }
  },

  exportKML() {
    const t = store.trip;
    const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const pm = (it) => `<Placemark><name>${esc(it.name)}</name><description>${esc(it.notes || it.address || '')}</description><Point><coordinates>${it.lng},${it.lat},0</coordinates></Point></Placemark>`;
    const folders = [
      ...t.days.map((d) => ({ name: d.date + (d.subtitle ? ` ${d.subtitle}` : ''), items: d.items.filter(hasLL) })),
      { name: 'Locuri de vizitat', items: t.places.filter(hasLL) },
    ].filter((f) => f.items.length);
    const kml = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(t.title)}</name>${folders.map((f) => `<Folder><name>${esc(f.name)}</name>${f.items.map(pm).join('')}</Folder>`).join('')}</Document></kml>\n`;
    download(`${this.id}.kml`, kml, 'application/vnd.google-earth.kml+xml');
  },

  async deleteTrip() {
    const t = store.trip;
    if (!confirm(`Ștergi definitiv călătoria „${t.title}”?`)) return;
    try {
      if (sync.hasRemote()) {
        const r = await sync.readRemote(tripPath(t.id));
        if (r) await sync.deleteRemote(tripPath(t.id), r.sha, `Șterge călătoria: ${t.title}`);
        const ir = await sync.readRemote(INDEX);
        if (ir) {
          const idx = JSON.parse(ir.text);
          idx.trips = (idx.trips || []).filter((x) => x.id !== t.id);
          await sync.writeRemote(INDEX, serialize(idx), ir.sha, `Index: elimină ${t.title}`);
        }
      }
      sync.clearDraft(t.id);
      this.id = null;
      location.hash = '#/';
      toast('Călătoria a fost ștearsă.');
    } catch (e) { toast(`Nu s-a putut șterge: ${e.message}`, 5000); }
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
  app.replaceChildren(h('div', { class: 'loading' }, 'Se încarcă…'));
  let remote = null, err = null;
  try { remote = await sync.read(tripPath(id)); } catch (e) { err = e; }
  if (ctrl.id !== id) return;
  const draft = sync.getDraft(id);
  let trip, dirty = false;
  ctrl.baseSha = remote?.sha || null;

  if (draft?.dirty) {
    const remoteChanged = remote && sync.hasRemote() && draft.baseSha && remote.sha !== draft.baseSha;
    if (remoteChanged && !confirm('Ai modificări nesalvate pe acest dispozitiv, dar fișierul s-a schimbat și pe GitHub (de exemplu editat de Claude).\n\nOK = păstrează modificările locale (vor suprascrie GitHub)\nAnulează = folosește versiunea de pe GitHub')) {
      trip = JSON.parse(remote.text);
    } else { trip = draft.trip; dirty = true; }
  } else if (remote) trip = JSON.parse(remote.text);
  else if (draft) { trip = draft.trip; dirty = !remote; }

  if (!trip) {
    app.replaceChildren(h('div', { class: 'empty-state' },
      h('h2', null, 'Călătoria nu a fost găsită'),
      h('p', null, err ? `Eroare: ${err.message}` : `Nu există ${tripPath(id)}.`),
      h('a', { class: 'btn', href: '#/' }, 'Înapoi la călătorii')));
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
      toast('Am încărcat versiunea nouă de pe GitHub.');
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
  const owner = h('input', { value: s.owner, placeholder: 'utilizator-github' });
  const repo = h('input', { value: s.repo, placeholder: 'nume-repo' });
  const branch = h('input', { value: s.branch });
  const token = h('input', { type: 'password', value: s.token, placeholder: 'github_pat_…', autocomplete: 'off' });
  const autosave = h('input', { type: 'checkbox', checked: s.autosave });
  const msg = h('p', { class: 'hint' });
  const values = () => ({ owner: owner.value.trim(), repo: repo.value.trim(), branch: branch.value.trim() || 'main', token: token.value.trim(), autosave: autosave.checked });
  openDialog({
    title: 'Setări GitHub',
    body: h('div', { class: 'form' },
      h('p', { class: 'hint' }, 'Călătoriile sunt fișiere JSON în repo, în ', h('code', null, 'data/trips/'), '. Cu un token, aplicația le citește și le salvează direct pe GitHub (și vede imediat modificările făcute de Claude).'),
      h('div', { class: 'row2' }, h('label', { class: 'field' }, h('span', null, 'Proprietar'), owner), h('label', { class: 'field' }, h('span', null, 'Repo'), repo)),
      h('label', { class: 'field' }, h('span', null, 'Branch'), branch),
      h('label', { class: 'field' }, h('span', null, 'Token personal (fine-grained)'), token),
      h('p', { class: 'hint' }, 'Creează-l la GitHub → Settings → Developer settings → Fine-grained tokens, doar pentru acest repo, cu permisiunea „Contents: Read and write”. Tokenul rămâne doar în acest browser.'),
      h('label', { class: 'check' }, autosave, ' Salvare automată după fiecare modificare'),
      msg),
    actions: [
      { label: 'Testează', onClick: async () => {
        const prev = sync.getSettings();
        sync.saveSettings(values());
        msg.textContent = 'Se verifică…';
        try { const r = await sync.testConnection(); msg.textContent = `Conectat la ${r.full_name}, cu drept de scriere.`; }
        catch (e) { msg.textContent = `Eroare: ${e.message}`; }
        sync.saveSettings(prev);
        return false;
      } },
      { label: 'Salvează', primary: true, onClick: () => {
        sync.saveSettings(values());
        toast('Setări salvate.');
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
  document.title = 'Hoinar · Călătorii';
  const grid = h('div', { class: 'trip-grid' }, h('div', { class: 'loading' }, 'Se încarcă…'));
  app.replaceChildren(h('div', { class: 'home' },
    h('header', { class: 'home-top' },
      h('a', { class: 'logo', href: '#/', html: LOGO_SVG }), h('span', { class: 'brand' }, 'Hoinar'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: openSettings }, icon('settings', 16), h('span', null, 'Setări')),
      h('button', { class: 'btn primary', onclick: newTripDialog }, icon('plus', 16), h('span', null, 'Călătorie nouă'))),
    h('main', { class: 'home-main' }, h('h1', null, 'Călătoriile mele'),
      !sync.hasRemote() && h('div', { class: 'banner' }, h('div', null, 'Doar citire: conectează GitHub în Setări ca să salvezi modificările în repo.')),
      grid)));

  let list = [];
  try { const r = await sync.read(INDEX); if (r) list = JSON.parse(r.text).trips || []; }
  catch (e) { toast(`Nu s-a putut citi lista: ${e.message}`, 5000); }
  const seen = new Set(list.map((x) => x.id));
  const drafts = sync.listDrafts();
  for (const d of drafts) if (!seen.has(d.trip.id)) list.push({ ...d.trip, localOnly: true });
  const dirtyIds = new Set(drafts.filter((d) => d.dirty).map((d) => d.trip.id));
  const today = toISO(new Date());
  list.sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));

  grid.replaceChildren(...(list.length ? list.map((t) => {
    const status = t.endDate && t.endDate < today ? 'Încheiată' : t.startDate && t.startDate <= today ? 'În desfășurare' : 'Urmează';
    return h('a', { class: 'trip-card', href: `#/trip/${t.id}` },
      h('div', { class: 'trip-card-art', style: { '--h': String([...t.id].reduce((s, c) => s + c.charCodeAt(0), 0) % 360) } }, icon('map', 28)),
      h('div', { class: 'trip-card-body' },
        h('div', { class: 'trip-card-title' }, t.title),
        h('div', { class: 'trip-card-meta' }, t.startDate ? `${fmtDayMonthYear(t.startDate)} – ${fmtDayMonthYear(t.endDate)}` : 'Fără date'),
        h('div', { class: 'tags' },
          h('span', { class: 'tag' }, status),
          t.localOnly && h('span', { class: 'tag warn' }, 'Doar local'),
          dirtyIds.has(t.id) && !t.localOnly && h('span', { class: 'tag warn' }, 'Nesalvat'))));
  }) : [h('div', { class: 'empty-state' }, h('p', null, 'Nicio călătorie încă.'), h('button', { class: 'btn primary', onclick: newTripDialog }, 'Creează prima călătorie'))]));
}

function newTripDialog() {
  const today = toISO(new Date());
  const title = h('input', { placeholder: 'ex.: Japonia 2027' });
  const start = h('input', { type: 'date', value: addDays(today, 30) });
  const end = h('input', { type: 'date', value: addDays(today, 37) });
  const currency = h('input', { value: 'EUR', maxlength: 3 });
  openDialog({
    title: 'Călătorie nouă',
    body: h('div', { class: 'form' },
      h('label', { class: 'field' }, h('span', null, 'Unde mergi?'), title),
      h('div', { class: 'row2' }, h('label', { class: 'field' }, h('span', null, 'Început'), start), h('label', { class: 'field' }, h('span', null, 'Sfârșit'), end)),
      h('label', { class: 'field' }, h('span', null, 'Monedă'), currency)),
    actions: [{ label: 'Renunță' }, {
      label: 'Creează', primary: true,
      onClick: async () => {
        const name = title.value.trim();
        if (!name) { title.focus(); return false; }
        if (!start.value || !end.value || start.value > end.value) { toast('Verifică datele.'); return false; }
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
  let payload;
  try { payload = parsePayload(raw); } catch (e) { toast(e.message, 6000); location.replace('#/'); return; }
  let id = payload.trip;
  if (!id) {
    try { const r = await sync.read(INDEX); const trips = r ? JSON.parse(r.text).trips || [] : []; if (trips.length === 1) id = trips[0].id; } catch { /* ignore */ }
  }
  if (!id) { toast('Linkul nu spune pentru ce călătorie e. Deschide călătoria și folosește „Importă de la Claude”.', 6000); location.replace('#/'); return; }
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
