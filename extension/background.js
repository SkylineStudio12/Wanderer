// Wanderer: updates the prices of the stays in Compare stays. The popup sends the list (id, name,
// link with the dates, nights); each link opens in turn in a separate window, refresh.js reads the
// cheapest room price there, and at the end Wanderer opens with an import of the new prices
// (matched by id, only the price fields change). Progress is kept in chrome.storage.local.
const jobTabs = new Set();
const waiting = new Map(); // tab id → resolve(result)
let running = false, cancelled = false;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const today = () => { const d = new Date(); return `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`; };
const setProgress = (p) => chrome.storage.local.set({ refresh: p });

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === 'wanderer:job?') { reply(!!sender.tab && jobTabs.has(sender.tab.id)); return; }
  if (msg?.type === 'wanderer:price') { waiting.get(sender.tab?.id)?.(msg); return; }
  if (msg?.type === 'wanderer:refresh' || msg?.type === 'wanderer:calendar') {
    if (running) { reply({ ok: false, error: 'Already updating.' }); return; }
    (msg.type === 'wanderer:calendar' ? runCalendar : run)(msg).catch((e) => setProgress({ running: false, error: String(e?.message || e) }));
    reply({ ok: true });
    return;
  }
  if (msg?.type === 'wanderer:cancel') { cancelled = true; for (const r of waiting.values()) r(null); reply({ ok: true }); }
});

// One hotel: load its page in the job tab and wait for refresh.js (at most 50 s).
function priceOf(tabId, url) {
  return new Promise((resolve) => {
    const done = (r) => { clearTimeout(timer); waiting.delete(tabId); resolve(r); };
    const timer = setTimeout(() => done(null), 50000);
    waiting.set(tabId, done);
    chrome.tabs.update(tabId, { url }).catch(() => done(null));
  });
}

// A hotel link with other dates: Agoda takes checkIn + los, Booking.com checkin + checkout.
function withDates(url, checkIn, nights) {
  const u = new URL(url);
  const out = new Date(`${checkIn}T00:00:00Z`); out.setUTCDate(out.getUTCDate() + nights);
  if (/agoda\./.test(u.hostname)) { u.searchParams.set('checkIn', checkIn); u.searchParams.set('los', String(nights)); u.searchParams.delete('checkOut'); }
  else { u.searchParams.set('checkin', checkIn); u.searchParams.set('checkout', out.toISOString().slice(0, 10)); }
  return u.toString();
}
const datesOf = (h) => {
  const out = [];
  if (!h.checkIn || !h.checkOut) return out;
  for (let d = new Date(`${h.checkIn}T00:00:00Z`); d.toISOString().slice(0, 10) < h.checkOut; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};

// Night by night: every night of every hotel searched on its own (1 night), cheapest room or full.
async function runCalendar({ app, trip, hotels }) {
  running = true; cancelled = false;
  const steps = hotels.flatMap((h) => datesOf(h).map((date) => ({ h, date })));
  const nightly = new Map(hotels.map((h) => [h.id, {}]));
  const debugs = []; // the first nights without a price, for "Copy report"
  const results = [];
  await setProgress({ running: true, mode: 'calendar', done: 0, total: steps.length, current: '', results });
  const win = await chrome.windows.create({ url: 'about:blank', focused: false, width: 1100, height: 900, state: 'normal' });
  const tabId = win.tabs[0].id;
  jobTabs.add(tabId);
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    for (const [i, { h, date }] of steps.entries()) {
      if (cancelled) break;
      await setProgress({ running: true, mode: 'calendar', done: i, total: steps.length, current: `${h.name}, night of ${date}`, results });
      const r = await priceOf(tabId, withDates(h.url, date, 1));
      const p = r?.price;
      nightly.get(h.id)[date] = p ? { price: p.amount, currency: p.currency || h.currency, room: p.room || undefined } : r?.soldOut ? { soldOut: true } : { unknown: true };
      if (!p && debugs.length < 4) debugs.push({ hotel: h.name, date, soldOut: !!r?.soldOut, debug: r ? r.debug : { note: 'The page sent nothing within 50 s' } });
    }
  } finally {
    clearInterval(keepAlive);
    jobTabs.delete(tabId);
    chrome.windows.remove(win.id).catch(() => {});
    running = false;
  }
  for (const h of hotels) {
    const n = Object.values(nightly.get(h.id));
    results.push({ id: h.id, name: h.name, ok: n.some((x) => x.price != null), nights: n.length, priced: n.filter((x) => x.price != null).length, full: n.filter((x) => x.soldOut).length });
  }
  await setProgress({ running: false, mode: 'calendar', done: steps.length, total: steps.length, results, debugs, cancelled, finishedAt: Date.now() });
  const now = new Date(), pad = (n) => String(n).padStart(2, '0');
  const at = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`; // local time
  const payload = hotels.filter((h) => Object.keys(nightly.get(h.id)).length).map((h) => ({ id: h.id, name: h.name, nightly: nightly.get(h.id), nightlyAt: at }));
  if (payload.length) {
    let base = app || 'https://skylinestudio12.github.io/Wanderer/';
    if (!base.endsWith('/')) base += '/';
    chrome.tabs.create({ url: `${base}#/import/${encodeURIComponent(JSON.stringify({ trip, hotels: payload }))}` });
  }
}

async function run({ app, trip, hotels }) {
  running = true; cancelled = false;
  const results = [];
  await setProgress({ running: true, done: 0, total: hotels.length, current: hotels[0]?.name || '', results });
  // A separate, unfocused window: the pages render (lazy room lists need it) without taking over yours.
  const win = await chrome.windows.create({ url: 'about:blank', focused: false, width: 1100, height: 900, state: 'normal' });
  const tabId = win.tabs[0].id;
  jobTabs.add(tabId);
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000); // keeps the service worker awake
  try {
    for (const [i, h] of hotels.entries()) {
      if (cancelled) break;
      await setProgress({ running: true, done: i, total: hotels.length, current: h.name, results });
      const r = await priceOf(tabId, h.url);
      const p = r?.price;
      const site = /agoda\./.test(h.url) ? 'Agoda' : 'Booking.com';
      if (p) {
        const total = p.perNight ? (h.nights ? p.amount * h.nights : undefined) : p.amount;
        const perNight = p.perNight ? p.amount : h.nights ? Math.round(p.amount / h.nights) : undefined;
        results.push({ id: h.id, name: h.name, ok: true, old: h.pricePerNight, oldCurrency: h.currency, pricePerNight: perNight, totalPrice: total, currency: p.currency || h.currency, source: `${site}, ${today()}` });
      } else results.push({ id: h.id, name: h.name, ok: false, soldOut: !!r?.soldOut, debug: r ? r.debug : { note: 'The page sent nothing within 50 s', url: h.url } });
    }
  } finally {
    clearInterval(keepAlive);
    jobTabs.delete(tabId);
    chrome.windows.remove(win.id).catch(() => {});
    running = false;
  }
  const updated = results.filter((x) => x.ok).map(({ id, name, pricePerNight, totalPrice, currency, source }) =>
    Object.fromEntries(Object.entries({ id, name, pricePerNight, totalPrice, currency, source }).filter(([, v]) => v !== undefined)));
  await setProgress({ running: false, done: results.length, total: hotels.length, results, cancelled, finishedAt: Date.now() });
  if (updated.length && !cancelled) {
    let base = app || 'https://skylinestudio12.github.io/Wanderer/';
    if (!base.endsWith('/')) base += '/';
    chrome.tabs.create({ url: `${base}#/import/${encodeURIComponent(JSON.stringify({ trip, hotels: updated }))}` });
  }
}
