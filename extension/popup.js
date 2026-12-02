// Wanderer popup: pick the trip, tick the stays and update their prices (background.js does the
// work, so the popup can be closed). Reads the trip from the Wanderer site (the version saved to
// GitHub); only stays with an Agoda or Booking.com link that has the dates can be updated.
const DEFAULT_APP = 'https://skylinestudio12.github.io/Wanderer/';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (n, c) => (n == null ? '' : `${c === 'EUR' ? '€' : c ? `${c} ` : ''}${Math.round(n).toLocaleString('en-US')}`);
let cfg = { app: DEFAULT_APP, trip: '' }, stays = [];

const base = () => { let a = $('app').value.trim() || DEFAULT_APP; if (!a.endsWith('/')) a += '/'; return a; };
const nightsOf = (x) => (x.checkIn && x.checkOut ? Math.round((Date.parse(x.checkOut) - Date.parse(x.checkIn)) / 864e5) || null : null);
// A link the refresh can use: Agoda hotel page or Booking.com hotel page, with the dates in it.
const usable = (x) => /^https:\/\/www\.agoda\.com\/.+\/hotel\//.test(x.url || '') && /checkIn=/i.test(x.url)
  || /^https:\/\/[a-z.]*booking\.com\/hotel\//.test(x.url || '') && /checkin=/i.test(x.url);

async function getJSON(path) {
  const r = await fetch(`${base()}${path}?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${r.status} for ${path}`);
  return r.json();
}

async function loadTrips() {
  try {
    const list = await getJSON('data/trips/index.json');
    const trips = Array.isArray(list) ? list : list.trips || [];
    const now = new Date().toISOString().slice(0, 10);
    const pick = cfg.trip && trips.some((t) => t.id === cfg.trip) ? cfg.trip
      : (trips.find((t) => t.startDate <= now && now <= t.endDate) || trips[0])?.id;
    $('trip').innerHTML = trips.map((t) => `<option value="${esc(t.id)}"${t.id === pick ? ' selected' : ''}>${esc(t.title || t.id)}</option>`).join('');
    await loadStays();
  } catch (e) { $('list').innerHTML = `<div class="empty">Couldn't read the trips from ${esc(base())} (${esc(e.message)}). Check the address in Settings.</div>`; }
}

async function loadStays() {
  const id = $('trip').value;
  if (!id) return;
  const t = await getJSON(`data/trips/${encodeURIComponent(id)}.json`);
  stays = (t.compare || []).filter((x) => !x.rejected);
  const st = (await chrome.storage.local.get('refresh')).refresh;
  paint(st);
}

function paint(st) {
  const res = new Map((st?.mode === 'calendar' ? [] : st?.results || []).map((r) => [r.id, r]));
  if (!stays.length) { $('list').innerHTML = '<div class="empty">No stays in Compare stays for this trip.</div>'; $('go').disabled = true; return; }
  const groups = [...new Set(stays.map((x) => x.group || ''))];
  $('list').innerHTML = groups.map((g) => `${g ? `<div class="group">${esc(g)}</div>` : ''}${stays.filter((x) => (x.group || '') === g).map((x) => {
    const ok = usable(x), r = res.get(x.id);
    let right = money(x.pricePerNight, x.currency) && `${money(x.pricePerNight, x.currency)}/night`;
    if (r?.ok) {
      const same = (r.currency || '') === (x.currency || ''); // compare only in the same currency
      const cls = !same ? '' : r.pricePerNight > x.pricePerNight ? 'up' : r.pricePerNight < x.pricePerNight ? 'down' : '';
      right = `<span class="miss">${money(x.pricePerNight, x.currency)} →</span> <span class="new ${cls}">${money(r.pricePerNight, r.currency)}</span>/night`;
    } else if (r) right = `<span class="miss">${r.soldOut ? 'sold out' : 'price not found'}</span>`;
    return `<label class="row"><input type="checkbox" data-id="${esc(x.id)}" ${ok ? 'checked' : 'disabled'}>
      <span><div class="name">${esc(x.name)}</div><div class="meta">${ok ? esc(/agoda/.test(x.url) ? 'Agoda' : 'Booking.com') : 'No Agoda or Booking.com link with dates'}</div></span>
      <span class="price">${right}</span></label>`;
  }).join('')}`).join('');
  $('list').querySelectorAll('input').forEach((b) => b.addEventListener('change', count));
  count(); progress(st);
}

function count() {
  const n = [...$('list').querySelectorAll('input:checked')].length;
  $('go').textContent = n ? `Update ${n}` : 'Update';
  $('go').disabled = !n || $('go').dataset.busy === '1';
  const nights = stays.filter((x) => [...$('list').querySelectorAll('input:checked')].some((b) => b.dataset.id === x.id)).reduce((t, x) => t + (nightsOf(x) || 0), 0);
  $('cal').textContent = nights ? `Night by night (${nights})` : 'Night by night';
  $('cal').disabled = !nights || $('go').dataset.busy === '1';
}

function progress(st) {
  const busy = !!st?.running;
  $('go').dataset.busy = busy ? '1' : '';
  $('cancel').hidden = !busy;
  $('progress').hidden = !busy;
  if (busy) {
    $('ptext').textContent = st.mode === 'calendar'
      ? `${st.done + 1} of ${st.total}: ${st.current}. About ${Math.ceil(((st.total - st.done) * 20) / 60)} min left. You can close this.`
      : `${st.done + 1} of ${st.total}: ${st.current}. You can close this; a window opens each hotel in turn.`;
    $('pbar').style.width = `${Math.round((st.done / st.total) * 100)}%`;
  }
  if (st && !busy && st.results?.length) {
    if (st.mode === 'calendar') {
      $('hint').textContent = st.results.map((r) => `${r.name}: ${r.priced} of ${r.nights} nights priced${r.full ? `, ${r.full} full` : ''}`).join(' · ') + (st.cancelled ? '. Stopped.' : '. Wanderer opened: press Apply, then see Night by night in Compare stays.');
      if (st.debugs?.length) {
        const a = document.createElement('a');
        a.href = '#'; a.textContent = ' Copy report'; a.style.color = '#2f66f2';
        a.onclick = async (e) => { e.preventDefault(); await navigator.clipboard.writeText(JSON.stringify({ version: chrome.runtime.getManifest().version, mode: 'calendar', failed: st.debugs }, null, 2)); a.textContent = ' Report copied'; };
        $('hint').append(a);
      }
      count(); return;
    }
    const ok = st.results.filter((r) => r.ok).length;
    $('hint').textContent = st.error ? `Stopped: ${st.error}` : `${ok} of ${st.results.length} updated${ok && !st.cancelled ? '. Wanderer opened: press Apply.' : '.'}`;
    const failed = st.results.filter((r) => !r.ok);
    if (failed.length) {
      const a = document.createElement('a');
      a.href = '#'; a.textContent = ' Copy report'; a.style.color = '#2f66f2';
      a.onclick = async (e) => { e.preventDefault(); await navigator.clipboard.writeText(JSON.stringify({ version: chrome.runtime.getManifest().version, failed }, null, 2)); a.textContent = ' Report copied'; };
      $('hint').append(a);
    }
  } else $('hint').textContent = busy ? '' : 'Opens each hotel’s page in a separate window and reads the cheapest room.';
  count();
}

async function start(type) {
  const ids = new Set([...$('list').querySelectorAll('input:checked')].map((b) => b.dataset.id));
  const hotels = stays.filter((x) => ids.has(x.id)).map((x) => ({ id: x.id, name: x.name, url: x.url, nights: nightsOf(x), pricePerNight: x.pricePerNight, currency: x.currency, checkIn: x.checkIn, checkOut: x.checkOut }));
  await chrome.storage.sync.set({ app: base(), trip: $('trip').value });
  const r = await chrome.runtime.sendMessage({ type, app: base(), trip: $('trip').value, hotels });
  if (!r?.ok) $('hint').textContent = r?.error || 'Could not start.';
}
$('go').addEventListener('click', () => start('wanderer:refresh'));
$('cal').addEventListener('click', () => start('wanderer:calendar'));
$('cancel').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'wanderer:cancel' }));
$('trip').addEventListener('change', loadStays);
$('app').addEventListener('change', loadTrips);
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.refresh) paint(ch.refresh.newValue); });

(async () => {
  try { cfg = await chrome.storage.sync.get({ app: DEFAULT_APP, trip: '' }); } catch { /* defaults */ }
  $('app').value = cfg.app || DEFAULT_APP;
  loadTrips();
})();
