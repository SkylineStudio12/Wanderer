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

// "To visit": white round marker with the place's emoji and its name underneath.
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
  constructor(el, { onMarkerClick, onMapClick, onMarkerHover, onAreaClick }) {
    this.onMarkerHover = onMarkerHover;
    this.onAreaClick = onAreaClick;
    this.map = L.map(el, { zoomControl: false, worldCopyJump: true }).setView([25, 10], 2);
    const bases = {
      Map: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }),
      Streets: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19, attribution: 'Map &copy; Esri',
      }),
      Satellite: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19, attribution: 'Imagery &copy; Esri',
      }),
    };
    bases.Map.addTo(this.map);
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
        // The day's line runs from the stay it starts at to the one it ends at (set by the trip view).
        line: this.dayRoute?.(d)?.map((p) => [p.lat, p.lng]),
      };
    });
    groups.push({
      key: 'places', color: IDEA_COLOR, label: 'To visit', idea: true,
      pts: trip.places.filter(hasLL).map((it) => ({ id: it.id, name: it.name, lat: it.lat, lng: it.lng, n: '', emoji: KINDS[kindOf(it)].emoji })),
    });
    groups.push({
      key: 'compare', color: HOTEL_COLOR, label: 'Stay to compare', idea: true,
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
      const line = g.line || g.pts.map((p) => [p.lat, p.lng]);
      if (!g.idea && line.length > 1) {
        L.polyline(line, {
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

  // ---------- Tab views ----------
  // Every tab except Itinerary shows its own layer instead of the itinerary markers.
  // spec: { key, flights, focusId, hotels, places, stays, budget }. `key` changes when the
  // content changes; the map only re-frames then, so editing doesn't make it jump around.
  showOverlay(spec) {
    if (!spec) return this.clearOverlay();
    if (!this.overlay && !this.savedView) this.savedView = { center: this.map.getCenter(), zoom: this.map.getZoom() };
    const reframe = !this.overlay || this.overlay.key !== spec.key;
    this.overlay?.layer.remove();
    this.layer.remove();
    const g = L.layerGroup().addTo(this.map);
    this.overlay = { key: spec.key, layer: g };
    this.overlayMarkers = new Map();
    const pts = [];
    let focusPts = null;
    const add = (id, m) => { m.addTo(g); if (id) this.overlayMarkers.set(id, m); };

    // Flight arcs. focusId may list several ids (a trip of connecting flights), comma-separated.
    const focusIds = new Set(String(spec.focusId || '').split(',').filter(Boolean));
    const seen = new Set();
    for (const f of spec.flights || []) {
      const A = airport(f.from), B = airport(f.to);
      if (!A || !B) continue;
      const arc = arcPoints(A, B);
      pts.push(...arc);
      const hot = focusIds.has(f.id);
      if (hot) (focusPts ||= []).push(...arc);
      L.polyline(arc, {
        color: hot ? '#2f66f2' : '#1c2027', weight: hot ? 3.5 : 2.5, opacity: spec.focusId && !hot ? 0.3 : 0.9,
        dashArray: '7 7', interactive: false,
      }).addTo(g);
      const i = Math.floor(arc.length / 2);
      const plane = L.marker(arc[i], {
        icon: L.divIcon({ className: 'fplane-marker', html: `<div>${PLANE_SVG}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
        title: f.title,
      });
      plane.bindPopup(`<strong>${esc(f.title)}</strong><br><span class="muted">${esc(A.city)} (${A.iata}) → ${esc(B.city)} (${B.iata})</span>`);
      plane._arc = [arc[i], arc[i + 1]];
      add(f.id, plane);
      for (const ap of [A, B]) {
        if (seen.has(ap.iata)) continue;
        seen.add(ap.iata);
        add(null, L.marker([ap.lat, ap.lng], {
          icon: L.divIcon({ className: 'apt-wrap', html: `<div class="apt-dot"></div><div class="apt-label"><b>${esc(ap.iata)}</b> ${esc(ap.city)}</div>`, iconSize: [14, 14], iconAnchor: [7, 7] }),
          title: ap.name,
        }).bindPopup(`<strong>${esc(ap.name)}</strong><br><span class="muted">${esc(ap.city)}</span>`));
      }
    }

    // Hotels (bookings) and stays being compared: a labelled bed / H marker
    for (const h of [...(spec.hotels || []), ...(spec.stays || [])]) {
      pts.push([h.lat, h.lng]);
      const m = L.marker([h.lat, h.lng], {
        icon: L.divIcon({
          className: 'epin-wrap',
          html: `<div class="epin hotel${h.compare ? ' cmp' : ''}${h.approx ? ' approx' : ''}"><span>${h.compare ? (h.favorite ? '★' : '🏨') : '🏨'}</span></div><div class="epin-label">${esc(h.label)}${h.sub ? `<small>${esc(h.sub)}</small>` : ''}</div>`,
          iconSize: [36, 36], iconAnchor: [18, 18], popupAnchor: [0, -18],
        }),
        title: h.name,
      });
      m.bindPopup(`<strong>${esc(h.name)}</strong>${h.sub ? `<br><span class="muted">${esc(h.sub)}</span>` : ''}${h.approx ? '<br><span class="muted">📍 Approximate location (area), not the exact spot</span>' : ''}`);
      if (this.onMarkerClick && h.id) m.on('click', () => this.onMarkerClick(h.id));
      if (h.compare && h.id) { m.on('mouseover', () => this.onMarkerHover?.(h.id, true)); m.on('mouseout', () => this.onMarkerHover?.(h.id, false)); }
      add(h.id, m);
    }

    // "To visit" places
    for (const p of spec.places || []) {
      pts.push([p.lat, p.lng]);
      const m = L.marker([p.lat, p.lng], { icon: emojiIcon(p.emoji, p.name), title: p.name, riseOnHover: true });
      m.bindPopup(`<strong>${esc(p.name)}</strong>`);
      m.on('click', () => this.onMarkerClick?.(p.id));
      add(p.id, m);
    }

    // Areas of "To visit": a dashed circle per area, with its name on top. Click one to open it;
    // the open area (a.focus) gets a solid outline and the map zooms to it.
    const anyFocus = (spec.areas || []).some((a) => a.focus);
    for (const a of spec.areas || []) {
      const dLat = a.radiusKm / 111, dLng = a.radiusKm / (111 * Math.cos((a.lat * Math.PI) / 180));
      const corners = [[a.lat - dLat, a.lng - dLng], [a.lat + dLat, a.lng + dLng]];
      pts.push(...corners);
      if (a.focus) focusPts = corners;
      const clickable = !!(this.onAreaClick && a.name);
      const circle = L.circle([a.lat, a.lng], {
        radius: a.radiusKm * 1000, color: a.color, weight: a.focus ? 3 : 2, opacity: anyFocus && !a.focus ? 0.55 : 0.9,
        fillColor: a.color, fillOpacity: a.focus ? 0.05 : anyFocus ? 0.12 : 0.08, dashArray: a.focus ? null : '6 6',
        interactive: clickable, className: clickable ? 'area-circle' : '',
      }).addTo(g);
      const label = L.marker([a.lat + dLat, a.lng], {
        icon: L.divIcon({ className: `area-label${a.focus ? ' focus' : ''}`, html: `<span style="--c:${a.color}">${esc(a.name)}</span>`, iconSize: [0, 0] }),
        interactive: clickable, keyboard: false, zIndexOffset: a.focus ? 500 : -500, title: a.name,
      }).addTo(g);
      if (clickable && !a.focus) { circle.on('click', () => this.onAreaClick(a.name)); label.on('click', () => this.onAreaClick(a.name)); }
    }

    // Budget: one bubble per city, sized by what was spent there
    const max = Math.max(1, ...(spec.budget || []).map((c) => c.total));
    for (const c of spec.budget || []) {
      pts.push([c.lat, c.lng]);
      const size = Math.round(46 + 50 * Math.sqrt(c.total / max));
      const m = L.marker([c.lat, c.lng], {
        icon: L.divIcon({
          className: 'bubble-wrap',
          html: `<div class="bubble" style="width:${size}px;height:${size}px"><span>${esc(c.short)}</span></div><div class="epin-label bubble-label">${esc(c.city)}<small>${esc(c.amount)}</small></div>`,
          iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2],
        }),
        title: `${c.city}: ${c.amount}`,
        zIndexOffset: Math.round(1000 - size),
      });
      m.bindPopup(`<strong>${esc(c.city)}</strong><br>${esc(c.amount)}${c.extra ? `<br><span class="muted">${esc(c.extra)}</span>` : ''}<br><span class="muted">${esc(c.detail)}</span>`);
      add(null, m);
    }

    // Planes follow their arcs; screen angles change with the zoom.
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
    orient();

    const target = focusPts || pts;
    const focusChanged = (this.overlay.focusId || null) !== (spec.focusId || null);
    this.overlay.focusId = spec.focusId || null;
    if ((reframe || focusChanged) && target.length) {
      this.frame(() => {
        if (target.length === 1) this.map.flyTo(target[0], 14, { duration: 0.8 });
        else this.map.flyToBounds(L.latLngBounds(target), { padding: [70, 70], maxZoom: 14, duration: 0.8 });
      });
    }
    this.declutter();
  }

  // Back to the itinerary markers, at the view the map had before.
  clearOverlay() {
    if (!this.overlay) return;
    this.overlay.layer.remove();
    this.overlay = null;
    this.overlayMarkers = null;
    this.map.off('zoomend', this._orient);
    if (!this.map.hasLayer(this.layer)) this.layer.addTo(this.map);
    const v = this.savedView;
    if (v) this.frame(() => this.map.flyTo(v.center, v.zoom, { duration: 0.6 }));
    this.savedView = null;
    this.declutter();
  }

  get flightsShown() { return !!this.overlay; }

  // Moves the view now, or once the map is visible again: a hidden map (the mobile
  // list view) has no size, and Leaflet cannot compute bounds for it.
  frame(fn) {
    const sz = this.map.getSize();
    if (sz.x > 0 && sz.y > 0) { this.pendingFrame = null; fn(); } else this.pendingFrame = fn;
  }
  // Call after the map becomes visible (and after invalidateSize).
  shown() { const fn = this.pendingFrame; this.pendingFrame = null; if (fn) this.frame(fn); }

  fit(key = this.focus) {
    const pts = (this.groups || []).filter((g) => !key || g.key === key).flatMap((g) => g.pts);
    if (!pts.length) return false;
    this.frame(() => {
      if (pts.length === 1) this.map.setView([pts[0].lat, pts[0].lng], 14);
      else this.map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng])), { padding: [50, 50], maxZoom: 15 });
    });
    return true;
  }

  setFocus(key, trip) {
    this.focus = key;
    this.update(trip, true);
    this.fit(key);
  }

  highlight(id, on) {
    const m = this.overlayMarkers?.get(id) || this.markers.get(id);
    const el = m?.getElement();
    if (!el) return;
    el.classList.toggle('hl', on);
    m.setZIndexOffset(on ? 10000 : 0);
  }

  reveal(id) {
    const m = this.overlayMarkers?.get(id) || this.markers.get(id);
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
