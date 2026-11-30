// Wanderer: reads the hotels of the Booking.com results page you are looking at (with your
// filters) and sends the ones you tick to Wanderer's "Compare stays", through the app's
// #/import/ link. Nothing runs in the background and nothing is sent anywhere else.
(() => {
  if (window.__wandererBooking) return;
  window.__wandererBooking = true;

  const DEFAULT_APP = 'https://skylinestudio12.github.io/Wanderer/';
  const store = {
    async get() {
      try { return await chrome.storage.sync.get({ app: DEFAULT_APP, trip: '' }); } catch { return { app: DEFAULT_APP, trip: '' }; }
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

  function search() {
    const q = new URLSearchParams(location.search);
    let checkIn = q.get('checkin'), checkOut = q.get('checkout');
    if (!checkIn && q.get('checkin_year')) {
      const d = (p) => `${q.get(`${p}_year`)}-${String(q.get(`${p}_month`)).padStart(2, '0')}-${String(q.get(`${p}_monthday`)).padStart(2, '0')}`;
      checkIn = d('checkin'); checkOut = d('checkout');
    }
    const nights = checkIn && checkOut ? Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 864e5) : null;
    const dest = q.get('ss') || text($(document, '[data-testid="destination-container"] input, input[name="ss"]')) || '';
    return { checkIn, checkOut, nights: nights > 0 ? nights : null, dest: dest.split(',')[0].trim(), adults: q.get('group_adults') };
  }

  // A shorter hotel link: the page plus the dates, without tracking parameters.
  function cleanUrl(href, s) {
    try {
      const u = new URL(href, location.href);
      const keep = new URLSearchParams();
      if (s.checkIn) keep.set('checkin', s.checkIn);
      if (s.checkOut) keep.set('checkout', s.checkOut);
      if (s.adults) keep.set('group_adults', s.adults);
      return `${u.origin}${u.pathname}${keep.toString() ? `?${keep}` : ''}`;
    } catch { return href; }
  }

  function readCards() {
    const s = search();
    const cards = [...document.querySelectorAll('[data-testid="property-card"]')];
    const today = new Date();
    const source = `Booking.com, ${today.getDate()} ${MON[today.getMonth()]} ${today.getFullYear()}`;
    return cards.map((card) => {
      const name = text($(card, '[data-testid="title"]'));
      if (!name) return null;
      const link = $(card, 'a[data-testid="title-link"], a[data-testid="property-card-desktop-single-image"], h3 a');
      const img = $(card, 'img[data-testid="image"], img');
      const priceEl = $(card, '[data-testid="price-and-discounted-price"]');
      const price = parsePrice(text(priceEl));
      // Review score block: "Scored 8.6 8.6 Fabulous 1,056 reviews"
      const rv = text($(card, '[data-testid="review-score"]'));
      const score = (rv.match(/\b(10(?:[.,]0)?|\d[.,]\d)\b/) || [])[1];
      const reviews = (rv.match(/([\d.,\s]+)\s*(?:reviews?|recenzii|Bewertungen|avis)/i) || [])[1];
      const all = text(card);
      const h = {
        name,
        url: link ? cleanUrl(link.href, s) : undefined,
        image: /^https?:/.test(img?.getAttribute('src') || '') ? img.src : undefined,
        area: text($(card, '[data-testid="address"]')) || undefined,
        description: [text($(card, '[data-testid="distance"]')), text($(card, '[data-testid="recommended-units"] h4, [data-testid="recommended-units"] [role="link"]'))].filter(Boolean).join(' · ') || undefined,
        rating: score ? Number(score.replace(',', '.')) : undefined,
        reviews: reviews ? Number(reviews.replace(/[^\d]/g, '')) || undefined : undefined,
        currency: price?.currency || undefined,
        totalPrice: price ? price.amount : undefined,
        pricePerNight: price && s.nights ? Math.round(price.amount / s.nights) : undefined,
        checkIn: s.checkIn || undefined,
        checkOut: s.checkOut || undefined,
        breakfast: /breakfast included|mic dejun inclus/i.test(all) || undefined,
        cancellation: /free cancellation|anulare gratuit/i.test(all) ? 'Free cancellation' : undefined,
        source,
      };
      return Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined && v !== ''));
    }).filter(Boolean);
  }

  // ---------- Panel (in a shadow root, so Booking's styles don't apply) ----------
  const host = document.createElement('div');
  host.id = 'wanderer-booking';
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
    const hotels = readCards();
    const s = search();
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
    const boxes = [...panel.querySelectorAll('input[type=checkbox]')];
    const hint = panel.querySelector('.hint');
    const sendBtn = panel.querySelector('.send');
    const update = () => {
      const n = boxes.filter((b) => b.checked).length;
      hint.textContent = `${n} of ${hotels.length} selected`;
      sendBtn.disabled = !n;
      panel.querySelector('.all').textContent = n ? 'Select none' : 'Select all';
    };
    boxes.forEach((b) => b.addEventListener('change', update));
    panel.querySelector('.all').onclick = () => { const on = !boxes.some((b) => b.checked); boxes.forEach((b) => { b.checked = on; }); update(); };
    panel.querySelector('.x').onclick = () => { panel.remove(); panel = null; fab.style.display = ''; };
    const payload = () => {
      const val = (n) => panel.querySelector(`input[name=${n}]`).value.trim();
      const p = { group: val('group') || undefined, hotels: boxes.filter((b) => b.checked).map((b) => hotels[+b.dataset.i]) };
      if (val('trip')) p.trip = val('trip');
      return p;
    };
    const saveCfg = () => {
      const val = (n) => panel.querySelector(`input[name=${n}]`).value.trim();
      return store.set({ app: val('app') || DEFAULT_APP, trip: val('trip') });
    };
    panel.querySelector('.copy').onclick = async () => {
      await saveCfg();
      await navigator.clipboard.writeText(JSON.stringify(payload(), null, 2));
      hint.textContent = 'Copied. Paste it in Wanderer: Compare stays → Import from Claude.';
    };
    sendBtn.onclick = async () => {
      await saveCfg();
      let app = panel.querySelector('input[name=app]').value.trim() || DEFAULT_APP;
      if (!app.endsWith('/')) app += '/';
      window.open(`${app}#/import/${encodeURIComponent(JSON.stringify(payload()))}`, '_blank', 'noopener');
      hint.textContent = 'Opened in Wanderer: check the preview and press Apply.';
    };
    update();
  }

  fab.addEventListener('click', openPanel);
  document.documentElement.append(host);
  // Booking replaces the results without reloading the page: keep the button's count fresh.
  const label = fab.querySelector('span');
  const refresh = () => { const n = document.querySelectorAll('[data-testid="property-card"]').length; label.textContent = n ? `Send ${n} hotels to Wanderer` : 'Send to Wanderer'; };
  refresh();
  new MutationObserver(() => { clearTimeout(refresh.t); refresh.t = setTimeout(refresh, 400); }).observe(document.body, { childList: true, subtree: true });
})();
