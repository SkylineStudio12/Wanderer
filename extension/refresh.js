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
  // Room prices on a hotel's own page (the last number of each is the current price).
  const SEL = agoda
    ? '[data-testid="room-offer-final-price"], [data-element-name="fpc-room-price"]'
    : '.hprt-table .bui-price-display__value, .hprt-table .prco-valign-middle-helper, [data-testid="price-and-discounted-price"], .hprt-price-block .prco-valign-middle-helper';
  const SOLD_OUT = agoda
    ? /sold out (?:for|on) your dates|no rooms available|this property is sold out|we're sold out/i
    : /no availability on our site|there are no available rooms|we have no availability/i;
  const read = () => [...document.querySelectorAll(SEL)].map((el) => {
    const p = parsePrice(text(el));
    if (!p || !(p.amount > 0)) return null;
    // Per night or for the stay: Agoda says "Per night" next to the price; Booking shows the stay.
    const box = el.closest('[data-testid="room-offer-price-info"], td, .hprt-price-block, [data-testid="property-card"]') || el.parentElement;
    const perNight = /per night|\/\s*night|a night|pe noapte/i.test(text(box)) || (agoda && !/total|for \d+ nights/i.test(text(box)));
    return { ...p, perNight };
  }).filter(Boolean);
  const deadline = Date.now() + 40000;
  let found = [], y = 0;
  while (Date.now() < deadline) {
    found = read();
    if (found.length) { await sleep(1500); found = read(); break; } // let the rest of the rooms load
    if (SOLD_OUT.test(document.body.innerText)) break;
    y += 700; if (y > document.documentElement.scrollHeight) y = 0;
    window.scrollTo(0, y);
    await sleep(800);
  }
  const best = found.sort((a, b) => a.amount - b.amount)[0] || null;
  const soldOut = !best && SOLD_OUT.test(document.body.innerText);
  try { await chrome.runtime.sendMessage({ type: 'wanderer:price', price: best, soldOut, url: location.href }); } catch { /* the job was cancelled */ }
})();
