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
const MODES = ['walk', 'bike', 'motorbike', 'drive', 'taxi', 'tuktuk', 'transit', 'train', 'flight', 'boat'];
const CATS = ['food', 'transport', 'lodging', 'activities', 'shopping', 'other'];
const KINDS = ['temple', 'historic', 'museum', 'art', 'market', 'restaurant', 'streetfood', 'cafe', 'dessert', 'bar', 'mall', 'nature', 'viewpoint', 'beach', 'island', 'village', 'spa', 'hospital', 'activity', 'hotel', 'airport', 'transport', 'other'];
const RES = ['flight', 'hotel', 'rental', 'car', 'train', 'bus', 'boat', 'activity', 'other'];
const VEHICLES = ['scooter', 'motorbike', 'car', 'bicycle'];
const WHEN = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

function addDays(s, n) { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

function checkItem(it, where, ids) {
  const e = (m) => errors.push(`${where}: ${m}`);
  if (!it.id) e('missing "id"'); else if (ids.has(it.id)) e(`duplicate id "${it.id}"`); else ids.add(it.id);
  const type = it.type || 'place';
  if (!['place', 'note'].includes(type)) e(`type invalid "${type}"`);
  if (type === 'note') { if (typeof (it.text ?? '') !== 'string') e('"text" must be a string'); return; }
  if (!it.name) e('missing "name"');
  const hasLat = it.lat != null, hasLng = it.lng != null;
  if (hasLat !== hasLng) e('"lat" and "lng" must be given together');
  if (hasLat && (typeof it.lat !== 'number' || Math.abs(it.lat) > 90)) e(`lat invalid ${it.lat}`);
  if (hasLng && (typeof it.lng !== 'number' || Math.abs(it.lng) > 180)) e(`lng invalid ${it.lng}`);
  if (!hasLat) warnings.push(`${where}: "${it.name}" has no coordinates (not shown on the map)`);
  if (it.time && !TIME.test(it.time)) e(`time invalid "${it.time}" (HH:MM)`);
  if (it.duration != null && !(typeof it.duration === 'number' && it.duration >= 0)) e('duration = minutes (number)');
  if (it.cost != null && typeof it.cost !== 'number') e('cost must be a number');
  if (it.travelMode && !MODES.includes(it.travelMode)) e(`travelMode invalid "${it.travelMode}"`);
  if (it.access && !['boat', '4x4', 'hike'].includes(it.access)) e(`access invalid "${it.access}"`);
  if (it.category && !CATS.includes(it.category)) e(`category invalid "${it.category}"`);
  if (it.kind && !KINDS.includes(it.kind)) e(`kind invalid "${it.kind}"`);
  for (const k of ['checkIn', 'checkOut']) if (it[k] && !DATE.test(it[k])) e(`${k} must be YYYY-MM-DD`);
}

const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json');
const trips = [];
for (const f of files) {
  let t;
  try { t = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (err) { errors.push(`${f}: JSON invalid (${err.message})`); continue; }
  const id = f.replace(/\.json$/, '');
  const e = (m) => errors.push(`${f}: ${m}`);
  if (t.id !== id) e(`"id" (${t.id}) must match the file name (${id})`);
  if (!t.title) e('missing "title"');
  if (!DATE.test(t.startDate || '') || !DATE.test(t.endDate || '')) e('startDate/endDate must be YYYY-MM-DD');
  else if (t.startDate > t.endDate) e('startDate > endDate');
  if (!Array.isArray(t.days)) { e('"days" must be a list'); continue; }
  if (DATE.test(t.startDate || '') && DATE.test(t.endDate || '')) {
    const expected = [];
    for (let d = t.startDate; d <= t.endDate && expected.length < 400; d = addDays(d, 1)) expected.push(d);
    const got = t.days.map((d) => d.date);
    if (JSON.stringify(expected) !== JSON.stringify(got)) e(`"days" must contain exactly one day for each date ${t.startDate}..${t.endDate}, in order`);
  }
  const ids = new Set();
  t.days.forEach((d) => (d.items || []).forEach((it, i) => checkItem(it, `${f} ${d.date} #${i + 1}`, ids)));
  (t.places || []).forEach((it, i) => checkItem(it, `${f} places #${i + 1}`, ids));
  t.days.forEach((d) => { if (d.returnMode && !MODES.includes(d.returnMode)) e(`${d.date}: returnMode invalid "${d.returnMode}"`); });
  t.days.forEach((d) => (d.items || []).forEach((it) => {
    if (it.visited != null && typeof it.visited !== 'boolean') e(`${d.date}: "${it.name}": visited must be true or false`);
    if (it.photos != null && !Array.isArray(it.photos)) e(`${d.date}: "${it.name}": photos must be a list`);
  }));
  (t.visited || []).forEach((it, i) => { // older trips; the app moves these into their days

    checkItem(it, `${f} visited #${i + 1}`, ids);
    if (it.date && !/^\d{4}-\d{2}-\d{2}$/.test(it.date)) e(`visited #${i + 1}: date must be YYYY-MM-DD`);
    if (it.photos != null && !Array.isArray(it.photos)) e(`visited #${i + 1}: photos must be a list`);
  });
  (t.reservations || []).forEach((r, i) => {
    if (!r.id) e(`reservations #${i + 1}: missing "id"`); else if (ids.has(r.id)) e(`duplicate id "${r.id}"`); else ids.add(r.id);
    if (r.type && !RES.includes(r.type)) e(`reservations #${i + 1}: type invalid "${r.type}"`);
    if (r.cost != null && typeof r.cost !== 'number') e(`reservations #${i + 1}: cost must be a number`);
    if (r.type === 'rental' || r.type === 'car') {
      const w = `reservations #${i + 1} (rental)`;
      if (!r.title) e(`${w}: missing "title"`);
      if (!r.start) e(`${w}: missing "start"`);
      for (const k of ['start', 'end']) if (r[k] && !WHEN.test(r[k])) e(`${w}: "${k}" must be YYYY-MM-DD or YYYY-MM-DDTHH:MM`);
      if (r.vehicleType && !VEHICLES.includes(r.vehicleType)) e(`${w}: vehicleType invalid "${r.vehicleType}"`);
      if (r.deposit != null && typeof r.deposit !== 'number') e(`${w}: deposit must be a number`);
      if (r.rating != null && !(Number.isInteger(r.rating) && r.rating >= 1 && r.rating <= 5)) e(`${w}: rating must be a whole number 1-5`);
    }
  });
  (t.compare || []).forEach((x, i) => {
    const w = `compare #${i + 1}`;
    if (!x.id) e(`${w}: missing "id"`); else if (ids.has(x.id)) e(`duplicate id "${x.id}"`); else ids.add(x.id);
    if (!x.name) e(`${w}: missing "name"`);
    for (const k of ['pricePerNight', 'totalPrice', 'rating', 'reviews', 'sizeSqm', 'bedrooms', 'beds', 'bathrooms', 'maxGuests', 'lat', 'lng']) {
      if (x[k] != null && typeof x[k] !== 'number') e(`${w}: "${k}" must be a number`);
    }
    for (const k of ['url', 'image']) if (x[k] && !/^https?:\/\//.test(x[k])) e(`${w}: "${k}" must start with http(s)://`);
    for (const k of ['checkIn', 'checkOut']) if (x[k] && !DATE.test(x[k])) e(`${w}: "${k}" must be YYYY-MM-DD`);
  });
  trips.push({ id: t.id, title: t.title, startDate: t.startDate, endDate: t.endDate, ...(t.cover ? { cover: t.cover } : {}) });
}

const idxPath = join(dir, 'index.json');
let idx = { trips: [] };
try { idx = JSON.parse(readFileSync(idxPath, 'utf8')); } catch { errors.push('index.json is missing or invalid'); }
const want = [...trips].sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''));
const same = JSON.stringify(want) === JSON.stringify([...(idx.trips || [])].sort((a, b) => (a.startDate || '').localeCompare(b.startDate || '')));
if (!same) {
  if (fix) { writeFileSync(idxPath, `${JSON.stringify({ trips: want }, null, 2)}\n`); console.log('index.json regenerated.'); }
  else errors.push('index.json does not match the trip files (run with --fix)');
}

for (const w of warnings) console.log(`warning: ${w}`);
for (const er of errors) console.error(`ERROR: ${er}`);
console.log(errors.length ? `\n${errors.length} errors.` : `OK: ${trips.length} valid trips.`);
process.exit(errors.length ? 1 : 0);
