// Calendar for picking a date or a date range (design step 4). Months scroll vertically under a
// sticky header (range: "Start date → End date", the side being picked is outlined) and the
// weekday row; days are large numbers, the picked days are filled, the days between are tinted.
// enhanceDateInput() swaps an <input type="date"> for a button that opens it; two date fields
// side by side in a .row2 (check-in / check-out, start / end) open as one range.
import { h, icon } from './utils.js';
import { openDialog } from './ui.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const parse = (s) => (/^\d{4}-\d{2}-\d{2}/.test(s || '') ? { y: +s.slice(0, 4), m: +s.slice(5, 7) - 1, d: +s.slice(8, 10) } : null);
const todayIso = () => { const n = new Date(); return iso(n.getFullYear(), n.getMonth(), n.getDate()); };
const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

export function fmtPicked(s) {
  const p = parse(s);
  return p ? `${p.d} ${MONTHS[p.m].slice(0, 3)} ${p.y}` : '';
}

// { range, start, end, focus: 'start'|'end', min, max, title, onSave(start, end) }
export function pickDates({ range = false, start = '', end = '', focus = 'start', min = '', max = '', title, labels = [], onSave }) {
  let s = ok(start) ? start : '', e = ok(end) ? end : '';
  let active = range && focus === 'end' && s ? 'end' : 'start';
  const today = todayIso();
  const anchor = parse((focus === 'end' && e) || s || e || (min > today ? min : '') || today);
  // Months shown: a year before the anchor to two years after, inside min/max.
  const lo = parse(min), hi = parse(max);
  let y = anchor.y - 1, m = anchor.m;
  if (lo && (lo.y > y || (lo.y === y && lo.m > m))) { y = lo.y; m = lo.m; }
  const months = [];
  for (let i = 0; i < 36; i++) {
    if (hi && (y > hi.y || (y === hi.y && m > hi.m))) break;
    months.push({ y, m });
    m++; if (m > 11) { m = 0; y++; }
  }
  const cells = [];
  const disabled = (d) => (min && d < min) || (max && d > max);
  const monthEls = months.map(({ y: yy, m: mm }) => {
    const lead = (new Date(Date.UTC(yy, mm, 1)).getUTCDay() + 6) % 7;
    const count = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
    const grid = h('div', { class: 'dp-grid' });
    for (let i = 0; i < lead; i++) grid.append(h('span', { class: 'dp-blank' }));
    for (let d = 1; d <= count; d++) {
      const v = iso(yy, mm, d);
      const b = h('button', { type: 'button', class: `dp-day${v === today ? ' today' : ''}`, disabled: !!disabled(v), 'data-date': v, onclick: () => pick(v) }, h('span', null, d));
      cells.push(b);
      grid.append(b);
    }
    return h('section', { class: 'dp-month', 'data-month': `${yy}-${pad(mm + 1)}` }, h('h3', null, `${MONTHS[mm]} ${yy}`), grid);
  });

  const box = (side, label) => h('button', { type: 'button', class: `dp-end dp-${side}`, onclick: () => { if (side === 'end' && !s) return; active = side; paint(); } },
    h('small', null, label), h('strong', null));
  const startBox = range ? box('start', labels[0] || 'Start date') : null;
  const endBox = range ? box('end', labels[1] || 'End date') : null;
  const head = h('div', { class: 'dp-head' },
    range && h('div', { class: 'dp-range' }, startBox, h('span', { class: 'dp-arrow', 'aria-hidden': 'true' }, icon('right', 20)), endBox),
    h('div', { class: 'dp-week', 'aria-hidden': 'true' }, ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x) => h('span', null, x))));

  const paint = () => {
    for (const b of cells) {
      const v = b.dataset.date;
      const isS = v === s, isE = range && v === e;
      b.classList.toggle('sel', isS || isE);
      b.classList.toggle('sel-start', range && isS && !!e && e > s);
      b.classList.toggle('sel-end', range && isE && !!s && e > s);
      b.classList.toggle('between', range && !!s && !!e && v > s && v < e);
    }
    if (range) {
      startBox.querySelector('strong').textContent = fmtPicked(s) || 'Select date';
      endBox.querySelector('strong').textContent = fmtPicked(e) || 'Select date';
      startBox.classList.toggle('on', active === 'start');
      endBox.classList.toggle('on', active === 'end');
      startBox.classList.toggle('empty', !s);
      endBox.classList.toggle('empty', !e);
    }
  };
  let dlg = null;
  const pick = (v) => {
    if (!range) { s = v; paint(); onSave(s, ''); dlg?.querySelector('.dialog-x')?.click(); return; }
    if (active === 'start' || !s || v < s) { s = v; if (e && e < s) e = ''; active = 'end'; }
    else { e = v; }
    paint();
  };

  dlg = openDialog({
    title: title || (range ? 'Dates' : 'Date'),
    body: h('div', { class: 'dp' }, head, h('div', { class: 'dp-months' }, monthEls)),
    actions: range
      ? [{ label: 'Clear dates', left: true, onClick: () => { onSave('', ''); } }, { label: 'Cancel' }, { label: 'Save', primary: true, onClick: () => { onSave(s, e); } }]
      : [{ label: 'Clear', left: true, onClick: () => { onSave('', ''); } }, { label: 'Cancel' }],
  });
  dlg.classList.add('dp-dialog');
  paint();
  const at = monthEls[months.findIndex((x) => x.y === anchor.y && x.m === anchor.m)];
  // Open at the month of the date being picked, its title just under the sticky header.
  requestAnimationFrame(() => {
    const body = dlg.querySelector('.dialog-body');
    if (at && body) body.scrollTop = at.offsetTop - body.offsetTop - head.offsetHeight + 4;
  });
  return dlg;
}

// An <input type="date"> becomes a button showing "2 Nov 2026" (or "Select date") that opens the
// calendar. The input stays (hidden) and keeps the value, so forms read it as before; setting
// .value from code updates the button too. Changes fire "input" and "change" on the input.
export function enhanceDateInput(inp) {
  if (inp.dataset.dp) return;
  inp.dataset.dp = '1';
  const btn = h('button', { type: 'button', class: 'dp-value' });
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const show = () => {
    const v = desc.get.call(inp);
    btn.textContent = fmtPicked(v) || 'Select date';
    btn.classList.toggle('empty', !v);
  };
  Object.defineProperty(inp, 'value', { configurable: true, get() { return desc.get.call(this); }, set(v) { desc.set.call(this, v); show(); } });
  const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  btn.addEventListener('click', (ev) => {
    ev.preventDefault();
    // Two date fields side by side in a row = a range (the first is the start).
    const field = inp.closest('.field');
    const row = field?.parentElement;
    const dates = row?.matches('.row2') ? [...row.children].map((f) => f.querySelector?.('input[data-dp]')).filter(Boolean) : [];
    const label = field?.querySelector(':scope > span:not(.field-ic)')?.textContent.trim();
    if (dates.length === 2) {
      const [a, b] = dates;
      const lab = (x) => x.closest('.field')?.querySelector(':scope > span:not(.field-ic)')?.textContent.replace(/\s*\(.*\)$/, '').trim();
      pickDates({ range: true, start: a.value, end: b.value, focus: inp === a ? 'start' : 'end', min: a.min || b.min, max: a.max || b.max, labels: [lab(a), lab(b)],
        onSave: (s, e) => { set(a, s); set(b, e); } });
    } else {
      pickDates({ title: label, start: inp.value, min: inp.min, max: inp.max, onSave: (s) => set(inp, s) });
    }
  });
  inp.before(btn);
  inp.classList.add('dp-native');
  show();
}
