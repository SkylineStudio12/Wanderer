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
  if (msg?.type === 'wanderer:refresh') {
    if (running) { reply({ ok: false, error: 'Already updating.' }); return; }
    run(msg).catch((e) => setProgress({ running: false, error: String(e?.message || e) }));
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
