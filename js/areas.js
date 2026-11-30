// Areas: places of "To visit" grouped by where they are, to help choose where to stay.
// Groups are built bottom-up: the two closest groups merge as long as every place stays
// within RADIUS_KM of the group's centre (so a chain of places along a coast doesn't turn
// into one huge area).
import { haversine } from './utils.js';

// The trip's "range" (trip.rangeKm, chosen in the app): how far you're happy to ride from your
// stay. "Near" a stay = within the range; an area = places within ~0.8 × range of its centre.
export const RANGE_DEFAULT = 12;
export const NEAR_DEFAULT = RANGE_DEFAULT;
export const RADIUS_DEFAULT = 10;
export const rangeOf = (trip) => (Number(trip?.rangeKm) > 0 ? Number(trip.rangeKm) : RANGE_DEFAULT);
export const areaRadius = (range) => Math.max(3, Math.round(range * 0.8 * 10) / 10);
// Choices offered in the app, with the time it takes by scooter (~35 km/h on Thai roads).
export const RANGE_CHOICES = [5, 8, 12, 15, 20, 25, 30, 40];
export const rideTime = (km) => { const m = Math.round((km / 35) * 60 / 5) * 5; return m < 60 ? `~${m} min` : `~${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };

export const distKm = (a, b) => haversine(a, b) / 1000;

// "Ko Lanta Yai" and "Ko Lanta District" name the same place: don't join them.
const words = (x) => x.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !['district', 'island', 'islands', 'national', 'park'].includes(w));
const sharesWord = (a, b) => words(a).some((w) => words(b).includes(w));
const centre = (pts) => ({ lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length, lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length });
const spread = (pts, c) => Math.max(0, ...pts.map((p) => distKm(p, c)));

export function findAreas(places, RADIUS_KM = RADIUS_DEFAULT) {
  let groups = places.map((p) => ({ pts: [p], c: { lat: p.lat, lng: p.lng } }));
  for (;;) {
    let best = null;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const d = distKm(groups[i].c, groups[j].c);
        if (d > 2 * RADIUS_KM || (best && d >= best.d)) continue;
        const pts = [...groups[i].pts, ...groups[j].pts];
        const c = centre(pts);
        if (spread(pts, c) <= RADIUS_KM) best = { i, j, d, pts, c };
      }
    }
    if (!best) break;
    groups = groups.filter((_, k) => k !== best.i && k !== best.j);
    groups.push({ pts: best.pts, c: best.c });
  }
  // Names: the most common part of the members' addresses that is specific to this area
  // (a part shared with other areas, like the province, says nothing).
  const partsOf = (p) => String(p.address || '').split(',').map((x) => x.trim()).filter((x) => x && !/^thailand$/i.test(x) && !/\d/.test(x));
  const usedIn = new Map();
  groups.forEach((g, gi) => g.pts.forEach((p) => partsOf(p).forEach((part) => { (usedIn.get(part) || usedIn.set(part, new Set()).get(part)).add(gi); })));
  return groups.map((g, gi) => {
    let name = '';
    if (g.pts.length === 1) name = g.pts[0].name;
    else {
      const count = new Map();
      g.pts.forEach((p) => partsOf(p).forEach((part, k) => {
        if (usedIn.get(part).size > 1) return;
        const e = count.get(part) || { n: 0, pos: 0 };
        e.n++; e.pos += k; count.set(part, e);
      }));
      const ranked = [...count].sort((a, b) => b[1].n - a[1].n || a[1].pos / a[1].n - b[1].pos / b[1].n || a[0].length - b[0].length);
      const town = g.pts.find((p) => / Town$/.test(p.name) && !/Old Town$/.test(p.name));
      if (town) name = town.name;
      else if (ranked[1] && ranked[1][1].n === ranked[0][1].n && !sharesWord(ranked[0][0], ranked[1][0])) name = `${ranked[0][0]} & ${ranked[1][0]}`;
      else name = ranked[0]?.[0] || [...g.pts].sort((a, b) => (b.duration || 0) - (a.duration || 0))[0].name;
    }
    return {
      name,
      places: g.pts,
      lat: g.c.lat, lng: g.c.lng,
      radiusKm: Math.max(1.5, spread(g.pts, g.c) + 1),
      hours: g.pts.reduce((s, p) => s + (p.duration || 0), 0) / 60,
    };
  }).sort((a, b) => b.places.length - a.places.length || b.hours - a.hours);
}

// Places of the list within NEAR_KM of a point, and the area most of them belong to.
export function nearby(point, places, areas, NEAR_KM = NEAR_DEFAULT) {
  const near = places.filter((p) => distKm(point, p) <= NEAR_KM);
  const byArea = new Map();
  for (const p of near) {
    const a = areas.find((x) => x.places.includes(p));
    if (a) byArea.set(a, (byArea.get(a) || 0) + 1);
  }
  const top = [...byArea].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return { count: near.length, hours: near.reduce((s, p) => s + (p.duration || 0), 0) / 60, area: top };
}
