// Wanderer: shared part of the extension. Each site file (booking.js, agoda.js) reads the
// results page you are looking at and calls wandererPanel(site); the panel lets you tick hotels
// and sends them to Wanderer's "Compare stays" through the app's #/import/ link.
// Nothing runs in the background and nothing is sent anywhere else.

// Helpers for the site files.
window.wandererKit = (() => {
  const DEFAULT_APP = 'https://skylinestudio12.github.io/Wanderer/';
  const store = {
    async get() {
      try { return await chrome.storage.sync.get({ app: DEFAULT_APP, trip: '', exact: true }); } catch { return { app: DEFAULT_APP, trip: '', exact: true }; }
    },
    async set(v) { try { await chrome.storage.sync.set(v); } catch { /* not in an extension (tests) */ } },
  };

  // ---------- Reading the page ----------
  const $ = (root, sel) => root.querySelector(sel);
  // Text of an element with a space between its parts ("Scored 8.6" + "Fabulous" are separate blocks).
  const text = (el) => {
    if (!el) return '';
    const parts = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) parts.push(walk.currentNode.nodeValue);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const SYMBOLS = [['US$', 'USD'], ['A$', 'AUD'], ['C$', 'CAD'], ['S$', 'SGD'], ['HK$', 'HKD'], ['€', 'EUR'], ['£', 'GBP'], ['฿', 'THB'], ['¥', 'JPY'], ['₫', 'VND'], ['₹', 'INR'], ['lei', 'RON'], ['$', 'USD']];

  // "THB 4,500", "€ 1.234", "US$60", "4 500 lei" → { amount, currency }
  function parsePrice(s) {
    s = String(s || '').replace(/ /g, ' ');
    let currency = (s.match(/\b([A-Z]{3})\b/) || [])[1] || null;
    if (!currency) for (const [sym, code] of SYMBOLS) if (s.includes(sym)) { currency = code; break; }
    const nums = s.match(/\d[\d.,\s]*\d|\d/g);
    if (!nums) return null;
    let n = nums[nums.length - 1].replace(/\s/g, ''); // the last number is the current price (the first may be struck out)
    if (/^\d{1,3}([.,]\d{3})+$/.test(n)) n = n.replace(/[.,]/g, ''); // thousands separators
    else if (/,\d{1,2}$/.test(n)) n = n.replace(/\./g, '').replace(',', '.');
    else n = n.replace(/,/g, '');
    const amount = Number(n);
    return Number.isFinite(amount) ? { amount, currency } : null;
  }

  // "2026-12-5" or "2026-12-05" → "2026-12-05"; anything else → null (Agoda sometimes leaves out the zeros).
  const isoDate = (v) => {
    const m = String(v || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
  };
  const nightsBetween = (a, b) => { const n = a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 864e5) : null; return n > 0 ? n : null; };
  const sourceLabel = (site) => { const d = new Date(); return `${site}, ${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`; };
  // Hostels are never sent: by name ("… Hostel", "Backpackers"), by the property type the site
  // shows, or by dorm beds in the offered room.
  const isHostel = (name, cardText) => /\bhostels?\b|backpacker/i.test(name)
    || /\b(?:hostel|dormitory|dorm room|dorm bed|bed in (?:a |an )?\d*[- ]?(?:bed )?(?:mixed |female |male )?dorm)/i.test(cardText);
  // Exact coordinates from a hotel's own page (same site, so the browser's session is used).
  // Looks for the map pin attribute Booking uses, then "latitude"/"longitude" pairs in the page's
  // data (Agoda, JSON-LD). Returns { lat, lng } or null.
  async function coordsFromPage(url) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const r = await fetch(url, { credentials: 'include', signal: ctrl.signal });
      clearTimeout(timer);
      if (!r.ok) return null;
      const html = await r.text();
      const num = '(-?\\d{1,3}\\.\\d{3,})';
      const pats = [
        new RegExp(`data-atlas-latlng="${num},${num}"`),
        new RegExp(`b_map_center_latitude\\s*[=:]\\s*${num}[\\s\\S]{0,200}?b_map_center_longitude\\s*[=:]\\s*${num}`),
        new RegExp(`"latitude"\\s*:\\s*"?${num}"?\\s*,\\s*"longitude"\\s*:\\s*"?${num}`),
        new RegExp(`"lat(?:itude)?"\\s*:\\s*${num}\\s*,\\s*"(?:lng|lon|longitude)"\\s*:\\s*${num}`),
      ];
      for (const re of pats) {
        const m = html.match(re);
        if (m) { const lat = +m[1], lng = +m[2]; if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) return { lat: +lat.toFixed(5), lng: +lng.toFixed(5) }; }
      }
    } catch { /* timeout or blocked */ }
    return null;
  }
  const clean = (h) => Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined && v !== '' && v !== null && !Number.isNaN(v)));
  return { DEFAULT_APP, store, $, text, MON, parsePrice, isoDate, nightsBetween, sourceLabel, clean, isHostel, coordsFromPage };
})();

// site = { name, search() → { checkIn, checkOut, nights, dest, adults }, readCards() → hotels[], count() → number }
window.wandererPanel = (site) => {
  if (window.__wandererPanel) return;
  window.__wandererPanel = true;
  const { DEFAULT_APP, store, MON, coordsFromPage } = window.wandererKit;

  // ---------- Panel (in a shadow root, so the site's styles don't apply) ----------
  const host = document.createElement('div');
  host.id = 'wanderer-panel';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    .fab { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; display: flex; align-items: center; gap: 8px;
      padding: 12px 18px; border: 0; border-radius: 999px; background: #2f66f2; color: #fff; font-size: 15px; font-weight: 600;
      box-shadow: 0 8px 24px rgba(0,0,0,.25); cursor: pointer; }
    .fab img { width: 22px; height: 22px; border-radius: 6px; }
    .panel { position: fixed; right: 20px; bottom: 20px; z-index: 2147483001; width: min(440px, calc(100vw - 40px)); max-height: calc(100vh - 40px);
      display: flex; flex-direction: column; background: #fff; color: #1c2027; border-radius: 16px; box-shadow: 0 16px 48px rgba(0,0,0,.3); overflow: hidden; }
    .head { display: flex; align-items: center; gap: 10px; padding: 14px 16px; border-bottom: 1px solid #e4e6ea; }
    .head h2 { flex: 1; margin: 0; font-size: 16px; }
    .x { border: 0; background: none; font-size: 20px; cursor: pointer; color: #6b7280; }
    .opts { padding: 10px 16px; display: grid; gap: 8px; border-bottom: 1px solid #e4e6ea; }
    label { display: grid; gap: 4px; font-size: 12px; color: #6b7280; }
    label.check { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: #1c2027; }
    input[type=text] { width: 100%; padding: 8px 10px; border: 1px solid #e4e6ea; border-radius: 8px; font-size: 14px; color: #1c2027; }
    .list { overflow: auto; padding: 6px 8px; flex: 1; }
    .row { display: grid; grid-template-columns: 20px 56px 1fr; gap: 10px; align-items: center; padding: 8px; border-radius: 10px; cursor: pointer; }
    .row:hover { background: #f4f5f7; }
    .row img { width: 56px; height: 42px; object-fit: cover; border-radius: 6px; background: #eceef1; }
    .name { font-size: 14px; font-weight: 600; line-height: 1.25; }
    .meta { font-size: 12.5px; color: #6b7280; margin-top: 2px; }
    .foot { display: flex; gap: 8px; align-items: center; padding: 12px 16px; border-top: 1px solid #e4e6ea; }
    .foot .hint { flex: 1; font-size: 12px; color: #6b7280; }
    .btn { padding: 9px 14px; border-radius: 999px; border: 1px solid #e4e6ea; background: #fff; font-size: 14px; font-weight: 600; cursor: pointer; color: #1c2027; }
    .btn.primary { background: #2f66f2; border-color: #2f66f2; color: #fff; }
    .btn:disabled { opacity: .5; cursor: default; }
    .all { font-size: 13px; color: #2f66f2; background: none; border: 0; cursor: pointer; padding: 0; }
    .empty { padding: 20px; font-size: 14px; color: #6b7280; }
  </style>
  <button class="fab" type="button"><img alt=""><span>Send to Wanderer</span></button>`;
  const fab = shadow.querySelector('.fab');
  try { fab.querySelector('img').src = chrome.runtime.getURL('icons/icon-48.png'); } catch { fab.querySelector('img').remove(); }

  let panel = null;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = (h) => (h.totalPrice != null ? `${h.currency || ''} ${h.totalPrice.toLocaleString('en-US')}`.trim() : '');

  async function openPanel() {
    const read = site.readCards();
    const hotels = read.filter((h) => !h.hostel);
    const skipped = read.length - hotels.length;
    const s = site.search();
    const cfg = await store.get();
    const dm = (d) => (d ? `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}` : '');
    const groupDefault = [s.dest, s.checkIn && `${dm(s.checkIn)}–${dm(s.checkOut)}`].filter(Boolean).join(' ');
    panel?.remove();
    panel = document.createElement('div');
    panel.className = 'panel';
    panel.innerHTML = `
      <div class="head"><h2>Send to Wanderer</h2><button class="all" type="button">Select none</button><button class="x" type="button" aria-label="Close">×</button></div>
      <div class="opts">
        <label>Group in Compare stays<input type="text" name="group" value="${esc(groupDefault)}"></label>
        <label class="check"><input type="checkbox" name="exact" ${cfg.exact === false ? '' : 'checked'}> Exact locations (opens each hotel's page in the background, a few seconds each)</label>
      </div>
      <div class="list">${hotels.length ? hotels.map((h, i) => `
        <label class="row"><input type="checkbox" data-i="${i}" checked>
          ${h.image ? `<img src="${esc(h.image)}" alt="">` : '<img alt="">'}
          <span><div class="name">${esc(h.name)}</div>
          <div class="meta">${esc([money(h) && `${money(h)}${s.nights ? ` · ${s.nights} nights` : ''}`, h.rating && `★ ${h.rating}${h.reviews ? ` (${h.reviews})` : ''}`, h.area].filter(Boolean).join(' · '))}</div></span>
        </label>`).join('') : '<div class="empty">No hotels found on this page. Wait until the results have loaded, then try again.</div>'}</div>
      <details class="opts"><summary style="font-size:12px;color:#6b7280;cursor:pointer">Settings</summary>
        <label>Wanderer address<input type="text" name="app" value="${esc(cfg.app)}"></label>
        <label>Trip id (empty: the trip open in Wanderer, or the only one)<input type="text" name="trip" value="${esc(cfg.trip)}"></label>
      </details>
      <div class="foot"><span class="hint"></span><button class="btn copy" type="button">Copy JSON</button><button class="btn primary send" type="button">Send</button></div>`;
    shadow.append(panel);
    fab.style.display = 'none';
    const boxes = [...panel.querySelectorAll('input[data-i]')];
    const hint = panel.querySelector('.hint');
    const sendBtn = panel.querySelector('.send');
    const update = () => {
      const n = boxes.filter((b) => b.checked).length;
      hint.textContent = `${n} of ${hotels.length} selected${skipped ? ` · ${skipped} hostel${skipped === 1 ? '' : 's'} left out` : ''}`;
      sendBtn.disabled = !n;
      panel.querySelector('.all').textContent = n ? 'Select none' : 'Select all';
    };
    boxes.forEach((b) => b.addEventListener('change', update));
    panel.querySelector('.all').onclick = () => { const on = !boxes.some((b) => b.checked); boxes.forEach((b) => { b.checked = on; }); update(); };
    panel.querySelector('.x').onclick = () => { panel.remove(); panel = null; fab.style.display = ''; };
    const payload = () => {
      const val = (n) => panel.querySelector(`input[name=${n}]`).value.trim();
      const p = { group: val('group') || undefined, hotels: boxes.filter((b) => b.checked).map((b) => { const { hostel, ...h } = hotels[+b.dataset.i]; return h; }) };
      if (val('trip')) p.trip = val('trip');
      return p;
    };
    const saveCfg = () => {
      const val = (n) => panel.querySelector(`input[name=${n}]`).value.trim();
      return store.set({ app: val('app') || DEFAULT_APP, trip: val('trip'), exact: panel.querySelector('input[name=exact]').checked });
    };
    panel.querySelector('.copy').onclick = async () => {
      await saveCfg();
      busy(true);
      const p = payload();
      await locate(p.hotels);
      busy(false);
      await navigator.clipboard.writeText(JSON.stringify(p, null, 2));
      hint.textContent = 'Copied. Paste it in Wanderer: Compare stays → Import from Claude.';
    };
    // Exact coordinates for the ticked hotels, 3 pages at a time.
    const locate = async (list) => {
      if (!panel.querySelector('input[name=exact]').checked) return;
      let done = 0, found = 0;
      const queue = list.filter((h) => h.url && h.lat == null);
      const work = async () => {
        while (queue.length) {
          const h = queue.shift();
          const c = await coordsFromPage(h.url);
          if (c) { h.lat = c.lat; h.lng = c.lng; found++; }
          hint.textContent = `Getting exact locations… ${++done} of ${done + queue.length}`;
        }
      };
      hint.textContent = 'Getting exact locations…';
      await Promise.all([work(), work(), work()]);
      hint.textContent = `Exact location found for ${found} of ${list.length}.`;
    };
    const busy = (on) => { sendBtn.disabled = on; panel.querySelector('.copy').disabled = on; };
    sendBtn.onclick = async () => {
      await saveCfg();
      let app = panel.querySelector('input[name=app]').value.trim() || DEFAULT_APP;
      if (!app.endsWith('/')) app += '/';
      // Open the tab now (a tab opened after waiting would be blocked), fill it in when ready.
      const tab = window.open('about:blank', '_blank');
      busy(true);
      const p = payload();
      await locate(p.hotels);
      busy(false);
      const url = `${app}#/import/${encodeURIComponent(JSON.stringify(p))}`;
      if (tab) { tab.opener = null; tab.location.href = url; } else window.open(url, '_blank', 'noopener');
      hint.textContent += ' Opened in Wanderer: check the preview and press Apply.';
    };
    update();
  }

  fab.addEventListener('click', openPanel);
  document.documentElement.append(host);
  // The sites replace the results without reloading the page: keep the button's count fresh.
  const label = fab.querySelector('span');
  const refresh = () => { const n = site.readCards().filter((h) => !h.hostel).length; label.textContent = `Send ${n} hotels to Wanderer`; host.style.display = n ? '' : 'none'; };
  refresh();
  new MutationObserver(() => { clearTimeout(refresh.t); refresh.t = setTimeout(refresh, 400); }).observe(document.body, { childList: true, subtree: true });
};
