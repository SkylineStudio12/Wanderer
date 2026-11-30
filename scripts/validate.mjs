#!/usr/bin/env node
// Validates every trip in data/trips and the index. Run: node scripts/validate.mjs
// Exit code 1 on errors. Use --fix to rewrite index.json from the trip files.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'trips');
const fix = process.argv.includes('--fix');
const errors = [], warnings = [];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const MODES = ['walk', 'drive', 'bike', 'transit', 'flight', 'boat'];
const CATS = ['food', 'transport', 'lodging', 'activities', 'shopping', 'other'];
const KINDS = ['temple', 'historic', 'museum', 'art', 'market', 'restaurant', 'streetfood', 'cafe', 'dessert', 'bar', 'mall', 'nature', 'viewpoint', 'beach', 'island', 'village', 'spa', 'activity', 'hotel', 'airport', 'transport', 'other'];
const RES = ['flight', 'hotel', 'car', 'train', 'boat', 'activity', 'other'];

function addDays(s, n) { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

function checkItem(it, where, ids) {
  const e = (m) => errors.push(`${where}: ${m}`);
  if (!it.id) e('lipsește "id"'); else if (ids.has(it.id)) e(`id duplicat "${it.id}"`); else ids.add(it.id);
  const type = it.type || 'place';
  if (!['place', 'note'].includes(type)) e(`type invalid "${type}"`);
  if (type === 'note') { if (typeof (it.text ?? '') !== 'string') e('"text" trebuie să fie text'); return; }
  if (!it.name) e('lipsește "name"');
  const hasLat = it.lat != null, hasLng = it.lng != null;
  if (hasLat !== hasLng) e('"lat" și "lng" trebuie date împreună');
  if (hasLat && (typeof it.lat !== 'number' || Math.abs(it.lat) > 90)) e(`lat invalid ${it.lat}`);
  if (hasLng && (typeof it.lng !== 'number' || Math.abs(it.lng) > 180)) e(`lng invalid ${it.lng}`);
  if (!hasLat) warnings.push(`${where}: "${it.name}" nu are coordonate (nu apare pe hartă)`);
  if (it.time && !TIME.test(it.time)) e(`time invalid "${it.time}" (HH:MM)`);
  if (it.duration != null && !(typeof it.duration === 'number' && it.duration >= 0)) e('duration = minute (număr)');
  if (it.cost != null && typeof it.cost !== 'number') e('cost trebuie să fie număr');
  if (it.travelMode && !MODES.includes(it.travelMode)) e(`travelMode invalid "${it.travelMode}"`);
  if (it.category && !CATS.includes(it.category)) e(`category invalid "${it.category}"`);
  if (it.kind && !KINDS.includes(it.kind)) e(`kind invalid "${it.kind}"`);
  for (const k of ['checkIn', 'checkOut']) if (it[k] && !DATE.test(it[k])) e(`${k} trebuie YYYY-MM-DD`);
}

const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json');
const trips = [];
for (const f of files) {
  let t;
  try { t = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (err) { errors.push(`${f}: JSON invalid (${err.message})`); continue; }
  const id = f.replace(/\.json$/, '');
  const e = (m) => errors.push(`${f}: ${m}`);
  if (t.id !== id) e(`"id" (${t.id}) trebuie să fie egal cu numele fișierului (${id})`);
  if (!t.title) e('lipsește "title"');
  if (!DATE.test(t.startDate || '') || !DATE.test(t.endDate || '')) e('startDate/endDate trebuie YYYY-MM-DD');
  else if (t.startDate > t.endDate) e('startDate > endDate');
  if (!Array.isArray(t.days)) { e('"days" trebuie să fie listă'); continue; }
  if (DATE.test(t.startDate || '') && DATE.test(t.endDate || '')) {
    const expected = [];
    for (let d = t.startDate; d <= t.endDate && expected.length < 400; d = addDays(d, 1)) expected.push(d);
    const got = t.days.map((d) => d.date);
    if (JSON.stringify(expected) !== JSON.stringify(got)) e(`"days" trebuie să conțină exact o zi pentru fiecare dată ${t.startDate}..${t.endDate}, în ordine`);
  }
  const ids = new Set();
  t.days.forEach((d) => (d.items || []).forEach((it, i) => checkItem(it, `${f} ${d.date} #${i + 1}`, ids)));
  (t.places || []).forEach((it, i) => checkItem(it, `${f} places #${i + 1}`, ids));
  (t.reservations || []).forEach((r, i) => {
    if (!r.id) e(`reservations #${i + 1}: lipsește "id"`); else if (ids.has(r.id)) e(`id duplicat "${r.id}"`); else ids.add(r.id);
    if (r.type && !RES.includes(r.type)) e(`reservations #${i + 1}: type invalid "${r.type}"`);
    if (r.cost != null && typeof r.cost !== 'number') e(`reservations #${i + 1}: cost trebuie număr`);
  });
  (t.compare || []).forEach((x, i) => {
    const w = `compare #${i + 1}`;
    if (!x.id) e(`${w}: lipsește "id"`); else if (ids.has(x.id)) e(`id duplicat "${x.id}"`); else ids.add(x.id);
    if (!x.name) e(`${w}: lipsește "name"`);
    for (const k of ['pricePerNight', 'totalPrice', 'rating', 'reviews', 'sizeSqm', 'bedrooms', 'beds', 'bathrooms', 'maxGuests', 'lat', 'lng']) {
      if (x[k] != null && typeof x[k] !== 'number') e(`${w}: "${k}" trebuie să fie număr`);
    }
    for (const k of ['url', 'image']) if (x[k] && !/^https?:\/\//.test(x[k])) e(`${w}: "${k}" trebuie să înceapă cu http(s)://`);
    for (const k of ['checkIn', 'checkOut']) if (x[k] && !DATE.test(x[k])) e(`${w}: "${k}" trebuie YYYY-MM-DD`);
  });
  trips.push({ id: t.id, title: t.title, startDate: t.startDate, endDate: t.endDate });
}

const idxPath = join(dir, 'index.json');
let idx = { trips: [] };
try { idx = JSON.parse(readFileSync(idxPath, 'utf8')); } catch { errors.push('index.json lipsește sau e invalid'); }
const want = [...trips].sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''));
const same = JSON.stringify(want) === JSON.stringify([...(idx.trips || [])].sort((a, b) => (a.startDate || '').localeCompare(b.startDate || '')));
if (!same) {
  if (fix) { writeFileSync(idxPath, `${JSON.stringify({ trips: want }, null, 2)}\n`); console.log('index.json a fost regenerat.'); }
  else errors.push('index.json nu corespunde fișierelor (rulează cu --fix)');
}

for (const w of warnings) console.log(`atenție: ${w}`);
for (const er of errors) console.error(`EROARE: ${er}`);
console.log(errors.length ? `\n${errors.length} erori.` : `OK: ${trips.length} călătorii valide.`);
process.exit(errors.length ? 1 : 0);
