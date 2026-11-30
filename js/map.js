/* global L */
import { DAY_COLORS, IDEA_COLOR, KINDS, kindOf } from './store.js';
import { HOTEL_COLOR } from './compare.js';
import { airport, arcPoints, PLANE_SVG } from './flights.js';
import { hasLL, fmtShort } from './utils.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function pinIcon(color, label, small) {
  return L.divIcon({
    className: 'pin-wrap',
    html: `<div class="pin${small ? ' small' : ''}" style="--c:${color}"><span>${esc(label)}</span></div>`,
    iconSize: small ? [22, 22] : [30, 30],
    iconAnchor: small ? [11, 22] : [15, 30],
    popupAnchor: [0, small ? -22 : -30],
  });
}

// "Locuri de vizitat": white round marker with the place's emoji and its name underneath.
function emojiIcon(emoji, name) {
  return L.divIcon({
    className: 'epin-wrap',
    html: `<div class="epin"><span>${esc(emoji)}</span></div><div class="epin-label">${esc(name)}</div>`,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    popupAnchor: [0, -18],
  });
}

export class TripMap {
  constructor(el, { onMarkerClick, onMapClick }) {
    this.map = L.map(el, { zoomControl: false, worldCopyJump: true }).setView([25, 10], 2);
    const bases = {
      Hartă: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }),
      Stradal: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19, attribution: 'Hartă &copy; Esri',
      }),
      Satelit: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19, attribution: 'Imagini &copy; Esri',
      }),
    };
    bases.Hartă.addTo(this.map);
    L.control.layers(bases, null, { position: 'topright' }).addTo(this.map);
    L.control.zoom({ position: 'bottomright' }).addTo(this.map);
    this.layer = L.layerGroup().addTo(this.map);
    this.markers = new Map();
    this.sig = '';
    this.focus = null;
    this.fitted = false;
    this.onMarkerClick = onMarkerClick;
    if (onMapClick) this.map.on('contextmenu', (e) => onMapClick(e.latlng));
    new ResizeObserver(() => { this.map.invalidateSize(); this.declutter(); }).observe(el);
    this.map.on('zoomend moveend', () => this.declutter());
  }

  collect(trip) {
    const groups = trip.days.map((d, i) => {
      let n = 0;
      return {
        key: d.date, color: DAY_COLORS[i % DAY_COLORS.length], label: fmtShort(d.date),
        pts: d.items.filter(hasLL).map((it) => ({ id: it.id, name: it.name, lat: it.lat, lng: it.lng, n: ++n })),
      };
    });
    groups.push({
      key: 'places', color: IDEA_COLOR, label: 'Locuri de vizitat', idea: true,
      pts: trip.places.filter(hasLL).map((it) => ({ id: it.id, name: it.name, lat: it.lat, lng: it.lng, n: '', emoji: KINDS[kindOf(it)].emoji })),
    });
    groups.push({
      key: 'compare', color: HOTEL_COLOR, label: 'Cazare de comparat', idea: true,
      pts: (trip.compare || []).filter(hasLL).map((x) => ({ id: x.id, name: x.name, lat: x.lat, lng: x.lng, n: x.favorite ? '★' : 'H', big: true })),
    });
    return groups;
  }

  update(trip, force = false) {
    this.groups = this.collect(trip);
    const sig = JSON.stringify([this.groups, this.focus]);
    if (sig === this.sig && !force) return;
    this.sig = sig;
    this.layer.clearLayers();
    this.markers.clear();
    for (const g of this.groups) {
      const dim = this.focus && this.focus !== g.key;
      if (!g.idea && g.pts.length > 1) {
        L.polyline(g.pts.map((p) => [p.lat, p.lng]), {
          color: g.color, weight: 3, opacity: dim ? 0.15 : 0.75, dashArray: '6 7',
        }).addTo(this.layer);
      }
      for (const p of g.pts) {
        const m = L.marker([p.lat, p.lng], {
          icon: p.emoji ? emojiIcon(p.emoji, p.name) : pinIcon(g.color, p.n, g.idea && !p.big),
          opacity: dim ? 0.35 : 1,
          zIndexOffset: dim ? -500 : 0,
          title: p.name,
          riseOnHover: true,
        });
        m.bindPopup(`<strong>${esc(p.name)}</strong><br><span class="muted">${esc(g.label)}${p.n ? ` · #${p.n}` : ''}</span>`);
        m.on('click', () => this.onMarkerClick?.(p.id));
        m.addTo(this.layer);
        this.markers.set(p.id, m);
      }
    }
    if (!this.fitted) { this.fitted = this.fit(); }
    this.declutter();
  }

  // Hide name labels that would overlap a label already shown (like a map's own label declutter).
  declutter() {
    cancelAnimationFrame(this.declutterRaf);
    this.declutterRaf = requestAnimationFrame(() => {
      const labels = [...this.map.getContainer().querySelectorAll('.epin-label')];
      const hit = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      const shown = [];
      for (const el of labels) {
        el.classList.remove('hidden');
        const r = el.getBoundingClientRect();
        const clash = shown.some((s) => hit(r, s));
        if (clash) el.classList.add('hidden'); else shown.push(r);
      }
    });
  }

  // Flights view: replace the trip's markers with dashed arcs between airports.
  showFlights(list, focusId = null) {
    this.flightLayer?.remove();
    this.flightLayer = null;
    if (!list) {
      if (!this.map.hasLayer(this.layer)) this.layer.addTo(this.map);
      this.flightsShown = false;
      this.fit();
      return;
    }
    this.flightsShown = true;
    this.layer.remove();
    const g = L.layerGroup().addTo(this.map);
    this.flightLayer = g;
    const all = [];
    let focusPts = null;
    const seen = new Set();
    for (const f of list) {
      const a = airport(f.from), b = airport(f.to);
      if (!a || !b) continue;
      const pts = arcPoints(a, b);
      all.push(...pts);
      const hot = focusId === f.id;
      if (hot) focusPts = pts;
      L.polyline(pts, {
        color: hot ? '#e8554e' : '#1c2027', weight: hot ? 3.5 : 2.5, opacity: focusId && !hot ? 0.3 : 0.9,
        dashArray: '7 7', interactive: false,
      }).addTo(g);
      const i = Math.floor(pts.length / 2);
      const plane = L.marker(pts[i], {
        icon: L.divIcon({ className: 'fplane-marker', html: `<div>${PLANE_SVG}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
        title: f.title,
      }).addTo(g);
      plane.bindPopup(`<strong>${esc(f.title)}</strong><br><span class="muted">${esc(a.city)} (${a.iata}) → ${esc(b.city)} (${b.iata})</span>`);
      plane._arc = [pts[i], pts[i + 1]];
      for (const ap of [a, b]) {
        if (seen.has(ap.iata)) continue;
        seen.add(ap.iata);
        L.marker([ap.lat, ap.lng], {
          icon: L.divIcon({ className: 'apt-wrap', html: `<div class="apt-dot"></div><div class="apt-label"><b>${esc(ap.iata)}</b> ${esc(ap.city)}</div>`, iconSize: [14, 14], iconAnchor: [7, 7] }),
          title: ap.name,
        }).bindPopup(`<strong>${esc(ap.name)}</strong><br><span class="muted">${esc(ap.city)}</span>`).addTo(g);
      }
    }
    // Point each plane along its arc, using screen coordinates (they change with the zoom).
    const orient = () => g.eachLayer((m) => {
      if (!m._arc) return;
      const p1 = this.map.latLngToLayerPoint(m._arc[0]), p2 = this.map.latLngToLayerPoint(m._arc[1]);
      const el = m.getElement()?.firstElementChild;
      if (el) el.style.transform = `rotate(${Math.atan2(p2.y - p1.y, p2.x - p1.x)}rad)`;
    });
    this.map.off('zoomend', this._orient);
    this._orient = orient;
    this.map.on('zoomend', orient);
    this.map.once('moveend', orient);
    const target = focusPts || all;
    if (target.length) this.map.flyToBounds(L.latLngBounds(target), { padding: [70, 70], maxZoom: 9, duration: 0.8 });
    orient();
  }

  fit(key = this.focus) {
    const pts = (this.groups || []).filter((g) => !key || g.key === key).flatMap((g) => g.pts);
    if (!pts.length) return false;
    if (pts.length === 1) this.map.setView([pts[0].lat, pts[0].lng], 14);
    else this.map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng])), { padding: [50, 50], maxZoom: 15 });
    return true;
  }

  setFocus(key, trip) {
    this.focus = key;
    this.update(trip, true);
    this.fit(key);
  }

  highlight(id, on) {
    const el = this.markers.get(id)?.getElement();
    if (el) el.classList.toggle('hl', on);
  }

  reveal(id) {
    const m = this.markers.get(id);
    if (!m) return;
    this.map.setView(m.getLatLng(), Math.max(this.map.getZoom(), 14));
    m.openPopup();
  }

  boundsBox() {
    const pts = (this.groups || []).flatMap((g) => g.pts);
    if (!pts.length) {
      const b = this.map.getBounds();
      return this.map.getZoom() >= 5 ? [b.getWest(), b.getNorth(), b.getEast(), b.getSouth()] : null;
    }
    const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
    const pad = 1;
    return [Math.min(...lngs) - pad, Math.max(...lats) + pad, Math.max(...lngs) + pad, Math.min(...lats) - pad];
  }
}
