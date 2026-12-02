// Wanderer: price refresh (see background.js). Runs on Agoda pages and Booking.com hotel pages,
// but only does something in the tab the extension opened to update prices: it scrolls the page
// until the room prices have loaded, reads the cheapest one and sends it back. Nothing else.
(async () => {
  let job = null;
  try { job = await chrome.runtime.sendMessage({ type: 'wanderer:job?' }); } catch { return; }
  if (!job) return;
  const { text, parsePrice } = window.wandererKit;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const agoda = location.hostname.includes('agoda.');
  // Room prices on a hotel's own page. Agoda changes its markup between page versions (per-night or
  // total-price views), so several known hooks are tried; the last number of each is the price.
  const SEL = agoda
    ? ['[data-testid="room-offer-final-price"]', '[data-element-name="fpc-room-price"]', '[data-element-name="final-price"]',
      '[data-selenium="display-price"]', '[data-selenium="PriceDisplay"]', '[data-testid="room-offer-price-info"]',
      '[data-element-name="room-offer-price"]', '[data-testid*="final-price" i]', '[data-element-name*="final-price" i]'].join(', ')
    : '.hprt-table .bui-price-display__value, .hprt-table .prco-valign-middle-helper, [data-testid="price-and-discounted-price"], .hprt-price-block .prco-valign-middle-helper';
  // A hotel with nothing left for the dates (not one room type that's gone: those say "of this room").
  const SOLD_OUT = agoda
    ? /(?:we(?:'|’)re|we are) sold out(?! of this)|this property is sold out|no rooms available (?:for|on) your dates/i
    : /no availability on our site|there are no available rooms|we have no availability/i;
  // The room type an offer belongs to: the nearest room name above it on the page.
  const roomOf = (el) => {
    if (agoda) {
      for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
        const n = up.querySelector('[data-testid="room-name"], [data-selenium="masterroom-title-name"]');
        if (n) return text(n).slice(0, 80);
      }
      return '';
    }
    for (let tr = el.closest('tr'); tr; tr = tr.previousElementSibling) {
      const n = tr.querySelector('.hprt-roomtype-icon-link, .hprt-roomtype-link, [data-room-name]');
      if (n) return (n.getAttribute('data-room-name') || text(n)).slice(0, 80);
    }
    return '';
  };
  const read = () => [...document.querySelectorAll(SEL)].map((el) => {
    const t = text(el);
    if (!/\d/.test(t)) return null;
    const p = parsePrice(t);
    if (!p || !(p.amount >= 5)) return null;
    const box = el.closest('[data-testid="room-offer-price-info"], td, .hprt-price-block') || el.parentElement;
    const around = text(box);
    const total = /total|for \d+ nights|\d+ nights|entire stay|incl\. taxes and fees for/i.test(around) && !/per night|\/\s*night/i.test(around);
    const perNight = agoda ? !total : /per night|\/\s*night/i.test(around);
    return { ...p, perNight, room: roomOf(el) };
  }).filter(Boolean);
  // Fallback when none of the known hooks is on the page: short price texts ("€ 35", "35 EUR")
  // inside the room list (any element whose test id or name mentions a room).
  const PRICE_ONLY = /^(?:(?:€|EUR|US\$|USD|THB|฿|RON|lei|£|GBP)\s?\d[\d.,]*|\d[\d.,]*\s?(?:€|EUR|USD|THB|฿|RON|lei|£|GBP))$/i;
  const fallback = () => [...document.querySelectorAll('[data-testid*="room" i] *, [data-element-name*="room" i] *, [data-selenium*="room" i] *, .hprt-table *')]
    .filter((el) => !el.children.length && PRICE_ONLY.test(text(el)))
    .map((el) => { const p = parsePrice(text(el)); return p && p.amount >= 5 ? { ...p, perNight: agoda ? !/total|\d+ nights/i.test(text(el.parentElement?.parentElement)) : false, room: roomOf(el) } : null; })
    .filter(Boolean);
  const deadline = Date.now() + 42000;
  let found = [], y = 0;
  while (Date.now() < deadline) {
    found = read();
    if (!found.length && Date.now() > deadline - 30000) found = fallback(); // give the known hooks 12 s first
    if (found.length) { await sleep(1500); found = read(); if (!found.length) found = fallback(); break; } // let the rest of the rooms load
    y += 700; if (y > document.documentElement.scrollHeight) y = 0;
    window.scrollTo(0, y);
    await sleep(800);
  }
  // Cheapest per night first (a total for the stay is larger than any nightly price, so compare like with like).
  const nightly = found.filter((p) => p.perNight), totals = found.filter((p) => !p.perNight);
  const best = (nightly.length ? nightly : totals).sort((a, b) => a.amount - b.amount)[0] || null;
  const body = document.body.innerText;
  const soldOut = !best && SOLD_OUT.test(body);
  // What the page showed, for "Copy report" in the popup when no price was found.
  const debug = best ? null : {
    url: location.href, title: document.title,
    soldOutText: (body.match(/.{0,60}sold out.{0,60}/i) || [])[0] || null,
    priceLike: [...document.querySelectorAll('[data-testid], [data-element-name], [data-selenium]')]
      .map((el) => [el.getAttribute('data-testid') || el.getAttribute('data-element-name') || el.getAttribute('data-selenium'), text(el).slice(0, 60)])
      .filter(([k, t]) => /price/i.test(k) || /(€|EUR|USD|US\$|THB|฿|RON|lei)\s?\d/.test(t)).slice(0, 25),
  };
  try { await chrome.runtime.sendMessage({ type: 'wanderer:price', price: best, soldOut, debug, url: location.href }); } catch { /* the job was cancelled */ }
})();
