// Popover menus, modal dialogs and the place search box.
import { h, icon, debounce } from './utils.js';
import { coordsFromPlaceKey, placeKey } from './gmaps.js';
import { enhanceDateInput } from './datepicker.js';

// ---------- Menu ----------
let openMenuEl = null, menuBackdrop = null;
function closeMenu() { openMenuEl?.remove(); openMenuEl = null; menuBackdrop?.remove(); menuBackdrop = null; }
const isPhone = () => matchMedia('(max-width: 640px)').matches;
document.addEventListener('pointerdown', (e) => { if (openMenuEl && !openMenuEl.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

// Swipe down to close a bottom sheet (phones only). The drag starts anywhere on the sheet,
// except in text fields, and only while `scroller` is at its top (so scrolling the content
// still works). A long drag, or a quick flick, closes it; a short one snaps back.
// Swipe down to close a bottom sheet. With `handle`, only the handle (the sheet's header) listens:
// a non-passive touchmove on the whole sheet makes every scroll of its content wait for JavaScript,
// which makes long sheets (the calendar, long forms) scroll with lag on phones.
function sheetSwipe(sheet, scroller, onClose, handle = null) {
  let y0 = null, x0 = 0, t0 = 0, dy = 0, dragging = false, startedAtTop = false;
  const zone = handle || sheet;
  zone.addEventListener('touchstart', (e) => {
    if (!isPhone() || e.touches.length !== 1) { y0 = null; return; }
    if (e.target.closest('input, textarea, select, [contenteditable], .leaflet-container')) { y0 = null; return; }
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; t0 = Date.now(); dy = 0; dragging = false;
    startedAtTop = !!handle || !scroller || !scroller.contains(e.target) || scroller.scrollTop <= 0;
  }, { passive: true });
  zone.addEventListener('touchmove', (e) => {
    if (y0 == null) return;
    const ddy = e.touches[0].clientY - y0, ddx = e.touches[0].clientX - x0;
    if (!dragging) {
      if (!startedAtTop || ddy <= 6 || Math.abs(ddx) > ddy) { if (Math.abs(ddy) > 6 || Math.abs(ddx) > 6) y0 = null; return; }
      dragging = true;
      sheet.style.transition = 'none';
    }
    e.preventDefault(); // the sheet moves instead of the content scrolling
    dy = Math.max(0, ddy);
    sheet.style.transform = `translateY(${dy}px)`;
  }, { passive: false });
  const end = () => {
    if (y0 == null) return;
    y0 = null;
    if (!dragging) return;
    dragging = false;
    const fast = dy > 30 && dy / Math.max(1, Date.now() - t0) > 0.6;
    sheet.style.transition = 'transform .2s ease';
    if (dy > 110 || fast) { sheet.style.transform = 'translateY(100%)'; setTimeout(onClose, 180); } else sheet.style.transform = '';
  };
  zone.addEventListener('touchend', end);
  zone.addEventListener('touchcancel', end);
}

// Phones: sheets float above the bottom edge with rounded corners. When the content is longer
// than the screen, the sheet reaches under the bottom edge (its rounded end hidden) and comes up to
// float again once scrolled to the end. "sheet-long" / "sheet-end" on the dialog; a passive
// scroll listener, so scrolling never waits for it.
function floatSheet(dlg, body) {
  const update = () => {
    const long = body.scrollHeight > body.clientHeight + 1;
    dlg.classList.toggle('sheet-long', long);
    dlg.classList.toggle('sheet-end', !long || body.scrollTop + body.clientHeight >= body.scrollHeight - 2);
  };
  body.addEventListener('scroll', update, { passive: true });
  const ro = new ResizeObserver(update);
  ro.observe(body);
  for (const el of body.children) ro.observe(el);
  new MutationObserver(() => { for (const el of body.children) ro.observe(el); update(); }).observe(body, { childList: true, subtree: true });
  update();
}

// items: [{label, icon, onClick, danger, header, disabled}] or null for a divider
// grid: on phones, show the items as a grid of tiles (emoji + label) in the bottom sheet.
export function openMenu(anchor, items, { grid = false } = {}) {
  closeMenu();
  const phone = isPhone();
  const row = (it, tileLook) => h('button', {
    class: `menu-item${it.danger ? ' danger' : ''}${tileLook ? ' tile' : ''}`,
    role: 'menuitem',
    disabled: it.disabled,
    onclick: (e) => { e.stopPropagation(); closeMenu(); it.onClick?.(); },
  }, it.icon && icon(it.icon, 16), it.emoji && h('span', { class: 'menu-emoji', 'aria-hidden': 'true' }, it.emoji), it.swatch && h('span', { class: 'swatch', style: { background: it.swatch } }),
    h('span', null, (grid || tileLook) && phone && it.short ? it.short : it.label));
  // Phones: items marked `tile` go first, as a row of tiles above the list.
  const tiles = phone && !grid ? items.filter((it) => it?.tile) : [];
  const rest = tiles.length ? items.filter((it) => !it?.tile).filter((it, i, a) => it || (i > 0 && a[i - 1])) : items;
  const el = h('div', { class: 'menu', role: 'menu' },
    tiles.length > 0 && h('div', { class: 'menu-tiles', style: { gridTemplateColumns: `repeat(${Math.min(4, tiles.length)}, minmax(0, 1fr))` } }, tiles.map((it) => row(it, true))),
    rest.map((it) => {
      if (!it) return h('div', { class: 'menu-sep' });
      if (it.header) return h('div', { class: 'menu-header' }, it.header);
      return row(it, false);
    }));
  if (phone) {
    // Phones: a bottom sheet over a dimmed page; tap outside (or swipe it down) to close.
    el.classList.add('sheet');
    if (grid) {
      el.classList.add('grid');
      // Up to 4 per row; fewer items share the row instead of leaving empty columns.
      const n = items.filter((it) => it && !it.header).length;
      el.style.gridTemplateColumns = `repeat(${Math.min(4, Math.max(1, n))}, minmax(0, 1fr))`;
    }
    menuBackdrop = h('div', { class: 'menu-backdrop' });
    document.body.append(menuBackdrop, el);
    sheetSwipe(el, el, closeMenu);
    openMenuEl = el;
    return;
  }
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  const mw = el.offsetWidth, mh = el.offsetHeight;
  let left = Math.min(r.right - mw, window.innerWidth - mw - 8);
  left = Math.max(8, left);
  let top = r.bottom + 6;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  openMenuEl = el;
  el.querySelector('button')?.focus({ preventScroll: true });
}

// ---------- Dialog ----------
// actions: [{label, primary, danger, onClick}] ; onClick returning false keeps it open.
// Form fields as boxes (design step 2): the label sits inside the box, small, above the value,
// with an icon on the left when the field's type or label says what it is. Runs on every dialog,
// again whenever its content changes (forms that switch type re-render).
const FIELD_ICONS = [
  [/^(name|title|trip name|where are you going)/i, 'tag'],
  [/address|location|^where|^city|^area/i, 'pin'],
  [/^notes?$|description|what did you/i, 'note'],
  [/cost|price|budget|deposit|total|currency/i, 'wallet'],
  [/link|url|website/i, 'link'],
  [/duration/i, 'clock'],
  [/confirmation|booking code|^code/i, 'ticket'],
  [/flight|airline|aircraft/i, 'plane'],
  [/vehicle/i, 'car'],
  [/^room/i, 'bed'],
];
export function decorateFields(root) {
  for (const f of root.querySelectorAll('label.field:not(.box)')) {
    const ctl = [...f.children].find((c) => (c.matches('input, select, textarea') && !['checkbox', 'radio', 'hidden', 'file'].includes(c.type)) || c.classList.contains('dt-pair'));
    if (!ctl) continue;
    f.classList.add('box');
    const type = ctl.classList.contains('dt-pair') ? 'datetime-local' : ctl.type;
    const label = f.querySelector(':scope > span')?.textContent.trim() || '';
    const ic = { date: 'calendar', 'datetime-local': 'calendar', time: 'clock', url: 'link' }[type] || FIELD_ICONS.find(([re]) => re.test(label))?.[1];
    if (ic) { f.classList.add('has-ic'); f.prepend(h('span', { class: 'field-ic', 'aria-hidden': 'true' }, icon(ic, 20))); }
  }
  // Our calendar instead of the browser's date picker
  for (const inp of root.querySelectorAll('input[type="date"]:not([data-dp])')) enhanceDateInput(inp);
  // Lists of emoji choices (place type, vehicle) open as a grid of tiles
  for (const sel of root.querySelectorAll('select:not([data-tiles-done])')) {
    const opts = [...sel.options].filter((o) => o.value);
    if (opts.length >= 3 && opts.every((o) => EMOJI_START.test(o.textContent))) enhanceSelectTiles(sel);
  }
}

const EMOJI_START = /^\p{Extended_Pictographic}/u;
const splitEmoji = (t) => { const m = String(t).match(/^((?:\p{Extended_Pictographic}|\uFE0F|\u200D)+)\s*(.*)$/u); return m ? { emoji: m[1], label: m[2] } : { emoji: '', label: t }; };

// Choose one option from a grid of square tiles (icon or emoji above a label); the current one is
// filled. options: [{ key, label, icon?, emoji? }]. Picking closes the sheet and calls onPick(key).
export function pickTile({ title, options, value, onPick }) {
  let dlg = null;
  const grid = h('div', { class: 'tile-grid', role: 'listbox', 'aria-label': title }, options.map((o) => h('button', {
    type: 'button', class: `tile-opt${o.key === value ? ' on' : ''}`, role: 'option', 'aria-selected': String(o.key === value),
    onclick: () => { onPick(o.key); dlg?.querySelector('.dialog-x')?.click(); },
  }, o.icon ? h('span', { class: 'tile-ic' }, icon(o.icon, 26)) : h('span', { class: 'tile-emoji' }, o.emoji || '•'), h('span', { class: 'tile-label' }, o.label))));
  dlg = openDialog({ title, body: grid, actions: [{ label: 'Cancel' }] });
  dlg.classList.add('tile-dialog');
  return dlg;
}

// A <select> whose options start with an emoji becomes a button that opens pickTile(). The select
// stays (hidden) and keeps the value; setting .value from code updates the button.
export function enhanceSelectTiles(sel) {
  sel.dataset.tilesDone = '1';
  const btn = h('button', { type: 'button', class: 'dp-value tile-value' });
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const show = () => { const o = sel.selectedOptions[0]; btn.textContent = o ? o.textContent : 'Choose'; btn.classList.toggle('empty', !o?.value); };
  Object.defineProperty(sel, 'value', { configurable: true, get() { return desc.get.call(this); }, set(v) { desc.set.call(this, v); show(); } });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    const title = sel.closest('.field')?.querySelector(':scope > span:not(.field-ic)')?.textContent.trim() || 'Choose';
    pickTile({ title, value: sel.value, options: [...sel.options].filter((o) => o.value).map((o) => ({ key: o.value, ...splitEmoji(o.textContent) })),
      onPick: (k) => { sel.value = k; sel.dispatchEvent(new Event('change', { bubbles: true })); sel.dispatchEvent(new Event('input', { bubbles: true })); } });
  });
  sel.addEventListener('change', show);
  sel.before(btn);
  sel.classList.add('dp-native');
  show();
}

export function openDialog({ title, body, actions = [{ label: 'Close' }], wide = false, headExtra = null }) {
  const dlg = h('dialog', { class: `dialog${wide ? ' wide' : ''}` });
  const close = () => { dlg.close(); dlg.remove(); };
  const run = (a) => async (e) => {
    if (a.onClick) {
      const btn = e.currentTarget;
      btn.disabled = true;
      let keep;
      try { keep = await a.onClick(dlg); } catch (err) { console.error(err); keep = false; } finally { if (dlg.isConnected) btn.disabled = false; }
      if (keep === false) return;
    }
    close();
  };
  // Phones (bottom sheet): round ✕ on the left, title in the middle, the primary action as a pill
  // on the right. A plain "Cancel"/"Close" is dropped (✕, tap outside and swipe close it), and a
  // destructive "left" action (Delete) becomes a link at the end of the form.
  // Desktop: title, round ✕ on the right, buttons at the bottom.
  const phone = isPhone();
  const btn = (a) => h('button', {
    class: `btn${a.primary ? ' primary dlg-primary' : ''}${a.danger ? ' danger' : ''}${a.left ? ' left' : ''}`,
    onclick: run(a),
  }, phone && a.primary ? (a.short || a.label.replace(/^Save changes$/, 'Save')) : a.label);
  const primary = phone ? actions.find((a) => a?.primary) : null;
  const shown = actions.filter((a) => a && a !== primary && !(phone && (!a.onClick || a.left)));
  const bodyEl = h('div', { class: 'dialog-body' }, body,
    phone && actions.filter((a) => a?.left).map((a) => h('button', { type: 'button', class: `sheet-link${a.danger ? ' danger' : ''}`, onclick: run(a) }, a.label)));
  const x = h('button', { class: 'icon-btn dialog-x', 'aria-label': 'Close', onclick: close }, icon('x'));
  dlg.classList.toggle('has-head-action', !!primary);
  dlg.append(
    phone
      ? h('div', { class: 'dialog-head sheet-head' }, x, h('h2', null, title), primary ? btn(primary) : headExtra || h('span', { class: 'head-spacer' }))
      : h('div', { class: 'dialog-head' }, h('h2', null, title), headExtra && h('div', { class: 'head-extra' }, headExtra), x),
    bodyEl,
    ...(shown.length ? [h('div', { class: 'dialog-actions' }, shown.map(btn))] : []),
  );
  decorateFields(bodyEl);
  new MutationObserver(() => decorateFields(bodyEl)).observe(bodyEl, { childList: true, subtree: true });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  // Bottom sheet on phones: swipe down to close.
  sheetSwipe(dlg, dlg.querySelector('.dialog-body'), close, dlg.querySelector('.dialog-head'));
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
  if (phone) floatSheet(dlg, bodyEl);
  // showModal() focuses the first button, the ✕; don't leave a focus ring on it.
  if (document.activeElement?.classList.contains('dialog-x')) document.activeElement.blur();
  return dlg;
}

// ---------- Geocoding ----------
export function parseLocation(q) {
  const s = q.trim();
  const m = s.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/)
    || s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/)
    || s.match(/[?&](?:q|query|ll|destination)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/)
    || s.match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!m) {
    // A Google Maps place link without coordinates: they are in its place id.
    const c = coordsFromPlaceKey(placeKey(s));
    if (!c) return null;
    const nm = s.match(/\/place\/([^/@?]+)/);
    return { name: nm ? decodeURIComponent(nm[1].replace(/\+/g, ' ')) : 'Pinned location', ...c, address: `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`, gmapsUrl: s };
  }
  const lat = +m[1], lng = +m[2];
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const nm = s.match(/\/place\/([^/@?]+)/);
  const name = nm ? decodeURIComponent(nm[1].replace(/\+/g, ' ')) : 'Pinned location';
  return { name, lat, lng, address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, gmapsUrl: /^https?:/.test(s) ? s : undefined };
}

// viewbox: [west, north, east, south]; bounded: only results inside it.
export async function geocode(q, viewbox, { bounded = false } = {}) {
  const p = new URLSearchParams({ format: 'jsonv2', q, limit: '8', 'accept-language': 'en' });
  if (viewbox) p.set('viewbox', viewbox.join(','));
  if (viewbox && bounded) p.set('bounded', '1');
  const r = await fetch(`https://nominatim.openstreetmap.org/search?${p}`);
  if (!r.ok) throw new Error(`Search unavailable (${r.status})`);
  const j = await r.json();
  return j.map((x) => ({
    name: x.name || x.display_name.split(',')[0],
    address: x.display_name,
    lat: +x.lat,
    lng: +x.lon,
    kind: (x.type || '').replace(/_/g, ' '),
  }));
}

export async function reverseGeocode(lat, lng) {
  const p = new URLSearchParams({ format: 'jsonv2', lat, lon: lng, 'accept-language': 'en', zoom: '18' });
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?${p}`);
  if (!r.ok) return null;
  const x = await r.json();
  return x.display_name ? { name: x.name || x.display_name.split(',')[0], address: x.display_name } : null;
}

// Search box: type a name, paste coordinates or a Google Maps link.
export function placeSearch({ placeholder = 'Add a place', onPick, getViewbox }) {
  const input = h('input', { type: 'search', class: 'search-input', placeholder, autocomplete: 'off', 'aria-label': placeholder });
  const list = h('div', { class: 'search-results', hidden: true });
  const wrap = h('div', { class: 'search' }, icon('pin', 18), input, list);
  let results = [], sel = 0, seq = 0;

  const show = (rs, msg) => {
    results = rs; sel = 0;
    list.replaceChildren(
      ...(msg ? [h('div', { class: 'search-msg' }, msg)] : []),
      ...rs.map((r, i) => h('button', {
        class: `search-row${i === sel ? ' sel' : ''}`,
        onmousedown: (e) => e.preventDefault(),
        onclick: () => pick(i),
      }, r.manual
        ? [h('div', { class: 'search-name' }, `Add “${r.name}” manually`), h('div', { class: 'search-addr' }, 'Not in the list? Add it and type its address; the map finds it from there.')]
        : [h('div', { class: 'search-name' }, r.name, r.kind && h('span', { class: 'search-kind' }, r.kind)), h('div', { class: 'search-addr' }, r.address)])),
    );
    list.hidden = !rs.length && !msg;
  };
  const pick = (i) => {
    const r = results[i];
    if (!r) return;
    onPick({ ...r });
    input.value = '';
    show([]);
  };
  const run = debounce(async () => {
    const q = input.value.trim();
    const my = ++seq;
    if (q.length < 2) return show([]);
    const loc = parseLocation(q);
    if (loc) return show([loc]);
    if (/maps\.app\.goo\.gl|goo\.gl\/maps/.test(q)) {
      return show([], 'Short Google links cannot be read. Open the link and copy the full address (with @lat,lng) or the coordinates.');
    }
    const manual = { name: q, manual: true };
    show([manual], 'Searching…');
    try {
      const rs = await geocode(q, getViewbox?.());
      if (my === seq) show([...rs, manual], rs.length ? null : 'No results. You can add it manually, or try another name or paste coordinates.');
    } catch (e) { if (my === seq) show([manual], e.message); }
  }, 450);

  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!results.length) return;
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      [...list.querySelectorAll('.search-row')].forEach((b, i) => b.classList.toggle('sel', i === sel));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (results.length) pick(sel);
      else { run.cancel(); run(); }
    } else if (e.key === 'Escape') { show([]); input.blur(); }
  });
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
  input.addEventListener('focus', () => { if (results.length) list.hidden = false; });
  return wrap;
}

// Pull a JSON value out of whatever was pasted: a ```json block, a whole reply with
// text around the JSON, URI-encoded or base64 text. Returns the parsed value or throws.
export function extractJson(text) {
  const s = String(text || '').trim();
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
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* try next form */ }
  }
  throw new Error('No valid JSON found in the pasted text. Copy the whole block you got from Claude.');
}

// Two-tab body for "add" dialogs: manual form or JSON pasted from Claude.
export function modeTabs(panels, onChange) {
  const bar = h('div', { class: 'mode-tabs', role: 'tablist' });
  const set = (key) => {
    for (const p of panels) {
      p.btn.classList.toggle('on', p.key === key);
      p.btn.setAttribute('aria-selected', String(p.key === key));
      p.el.hidden = p.key !== key;
    }
    onChange?.(key);
  };
  for (const p of panels) {
    p.btn = h('button', { type: 'button', class: 'mode-tab', role: 'tab', onclick: () => set(p.key) }, icon(p.icon, 16), p.label);
    bar.append(p.btn);
  }
  set(panels[0].key);
  return { el: h('div', null, bar, panels.map((p) => p.el)), set };
}

// Find coordinates for a typed address. Tries the whole address, then drops the most specific
// parts one by one (house number, street…), also without non-Latin script. `approx` says
// whether only a broader area was found.
export async function locateAddress(address, viewbox) {
  const clean = String(address || '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const parts = clean.split(',').map((x) => x.trim()).filter(Boolean);
  const latin = (x) => x.replace(/[^\p{Script=Latin}\p{N}\s,.'-]/gu, ' ').replace(/\s+/g, ' ').trim();
  const tries = [];
  const push = (q, approx) => { if (q && !tries.some((t) => t.q === q)) tries.push({ q, approx }); };
  push(clean, false);
  push(latin(clean), false);
  for (let i = 1; i < parts.length; i++) { push(parts.slice(i).join(', '), true); push(latin(parts.slice(i).join(', ')), true); }
  for (const { q, approx } of tries.slice(0, 6)) {
    const r = (await geocode(q, viewbox).catch(() => []))[0];
    if (r) return { lat: r.lat, lng: r.lng, approx, matched: q };
    await new Promise((res) => setTimeout(res, 1100)); // OpenStreetMap search: max 1 request per second
  }
  return null;
}

// Liquid glass glare: a light spot that follows the pointer or the finger over the element.
export function glassGlare(el) {
  if (!el || el.dataset.glare) return;
  el.dataset.glare = '1';
  const move = (e) => {
    const r = el.getBoundingClientRect();
    el.style.setProperty('--x', `${((e.clientX - r.left) / r.width) * 100}%`);
    el.style.setProperty('--y', `${((e.clientY - r.top) / r.height) * 100}%`);
    el.classList.add('glare');
  };
  const leave = () => { el.classList.remove('glare'); el.style.setProperty('--x', '50%'); el.style.setProperty('--y', '50%'); };
  el.addEventListener('pointermove', move, { passive: true });
  el.addEventListener('pointerdown', move, { passive: true });
  for (const ev of ['pointerleave', 'pointerup', 'pointercancel']) el.addEventListener(ev, leave, { passive: true });
}

// Place suggestions while typing a name: Photon (https://photon.komoot.io, OpenStreetMap data, made
// for search-as-you-type), biased towards `bias` ({lat, lng}). Returns [{ name, address, lat, lng, kind }].
export async function suggestPlaces(q, bias) {
  const p = new URLSearchParams({ q, limit: '7', lang: 'en' });
  if (bias && Number.isFinite(bias.lat)) { p.set('lat', bias.lat.toFixed(3)); p.set('lon', bias.lng.toFixed(3)); }
  const r = await fetch(`https://photon.komoot.io/api/?${p}`);
  if (!r.ok) throw new Error(`Search unavailable (${r.status})`);
  const j = await r.json();
  const seen = new Set();
  return (j.features || []).map((f) => {
    const x = f.properties || {};
    const [lng, lat] = f.geometry?.coordinates || [];
    const parts = [x.street && [x.street, x.housenumber].filter(Boolean).join(' '), x.district || x.locality, x.city || x.county, x.state, x.country].filter(Boolean);
    return { name: x.name || parts[0] || q, address: [...new Set(parts)].join(', '), lat, lng, kind: String(x.osm_value || '').replace(/_/g, ' ') };
  }).filter((x) => Number.isFinite(x.lat) && !seen.has(`${x.name}|${x.address}`) && seen.add(`${x.name}|${x.address}`));
}

// Suggestions under a form field (the Name of a new place): type and pick, or paste coordinates or a
// Google Maps link. onPick({ name, address, lat, lng, kind }).
export function attachSuggest(input, { getBias, getLocal, onPick }) {
  const list = h('div', { class: 'suggest-list', role: 'listbox', hidden: true });
  input.closest('.field')?.append(list);
  input.setAttribute('autocomplete', 'off');
  let results = [], sel = 0, seq = 0, picked = '';
  const show = (rs, msg) => {
    results = rs; sel = 0;
    list.replaceChildren(...(msg ? [h('div', { class: 'search-msg' }, msg)] : []),
      ...rs.map((r, i) => h('button', { type: 'button', class: `search-row${i === sel ? ' sel' : ''}`, role: 'option',
        onmousedown: (e) => e.preventDefault(), onclick: (e) => { e.preventDefault(); pick(i); } },
      h('div', { class: 'search-name' }, r.name, r.saved ? h('span', { class: 'search-kind saved' }, r.where || 'In your trip') : r.kind && h('span', { class: 'search-kind' }, r.kind)), h('div', { class: 'search-addr' }, r.address))));
    list.hidden = !rs.length && !msg;
  };
  const pick = (i) => { const r = results[i]; if (!r) return; picked = r.name; onPick({ ...r }); show([]); };
  const run = debounce(async () => {
    const q = input.value.trim();
    const my = ++seq;
    if (q.length < 3 || q === picked) return show([]);
    const loc = parseLocation(q);
    if (loc) return show([loc]);
    // Places already in the trip come first (with all their details), then Photon's.
    const local = (getLocal?.(q) || []).slice(0, 4);
    if (local.length) show(local);
    try {
      const rs = await suggestPlaces(q, getBias?.());
      const fold = (x) => String(x || '').toLowerCase();
      const more = rs.filter((r) => !local.some((l) => fold(l.name) === fold(r.name) && Math.abs(l.lat - r.lat) < 0.01 && Math.abs(l.lng - r.lng) < 0.01));
      if (my === seq) show([...local, ...more], local.length || more.length ? null : 'No matches. Keep typing, or fill the details yourself.');
    } catch (e) { if (my === seq) show(local, local.length ? null : e.message); }
  }, 350);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !results.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      [...list.querySelectorAll('.search-row')].forEach((b, i) => b.classList.toggle('sel', i === sel));
    } else if (e.key === 'Enter') { e.preventDefault(); pick(sel); } else if (e.key === 'Escape') show([]);
  });
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
  return list;
}

// An anchor for openMenu() that keeps an element's position after the element goes away (e.g. the ⋯
// of a sheet that closes before its menu opens).
export function fixedAnchor(el) {
  const r = el.getBoundingClientRect();
  return { getBoundingClientRect: () => r };
}
