// Wanderer: Booking.com results page (see common.js).
(() => {
  const { $, text, parsePrice, isoDate, nightsBetween, sourceLabel, clean, isHostel } = window.wandererKit;

  function search() {
    const q = new URLSearchParams(location.search);
    let checkIn = isoDate(q.get('checkin')), checkOut = isoDate(q.get('checkout'));
    if (!checkIn && q.get('checkin_year')) {
      const d = (p) => `${q.get(`${p}_year`)}-${String(q.get(`${p}_month`)).padStart(2, '0')}-${String(q.get(`${p}_monthday`)).padStart(2, '0')}`;
      checkIn = d('checkin'); checkOut = d('checkout');
    }
    const nights = nightsBetween(checkIn, checkOut);
    const dest = q.get('ss') || text($(document, '[data-testid="destination-container"] input, input[name="ss"]')) || '';
    return { checkIn, checkOut, nights, dest: dest.split(',')[0].trim(), adults: q.get('group_adults') };
  }

  // A shorter hotel link: the page plus the dates, without tracking parameters.
  function cleanUrl(href, s) {
    try {
      const u = new URL(href, location.href);
      const keep = new URLSearchParams();
      if (s.checkIn) keep.set('checkin', s.checkIn);
      if (s.checkOut) keep.set('checkout', s.checkOut);
      if (s.adults) keep.set('group_adults', s.adults);
      return `${u.origin}${u.pathname}${keep.toString() ? `?${keep}` : ''}`;
    } catch { return href; }
  }

  function readCards() {
    const s = search();
    const cards = [...document.querySelectorAll('[data-testid="property-card"]')];
    const source = sourceLabel('Booking.com');
    return cards.map((card) => {
      const name = text($(card, '[data-testid="title"]'));
      if (!name) return null;
      const link = $(card, 'a[data-testid="title-link"], a[data-testid="property-card-desktop-single-image"], h3 a');
      const img = $(card, 'img[data-testid="image"], img');
      const priceEl = $(card, '[data-testid="price-and-discounted-price"]');
      const price = parsePrice(text(priceEl));
      // Review score block: "Scored 8.6 8.6 Fabulous 1,056 reviews"
      const rv = text($(card, '[data-testid="review-score"]'));
      const score = (rv.match(/\b(10(?:[.,]0)?|\d[.,]\d)\b/) || [])[1];
      const reviews = (rv.match(/([\d.,\s]+)\s*(?:reviews?|recenzii|Bewertungen|avis)/i) || [])[1];
      const all = text(card);
      const h = {
        name,
        url: link ? cleanUrl(link.href, s) : undefined,
        image: /^https?:/.test(img?.getAttribute('src') || '') ? img.src : undefined,
        area: text($(card, '[data-testid="address"], [data-testid="address-link"], [data-testid="location"]')) || undefined,
        description: [text($(card, '[data-testid="distance"]')), text($(card, '[data-testid="recommended-units"] h4, [data-testid="recommended-units"] [role="link"]'))].filter(Boolean).join(' · ') || undefined,
        rating: score ? Number(score.replace(',', '.')) : undefined,
        reviews: reviews ? Number(reviews.replace(/[^\d]/g, '')) || undefined : undefined,
        currency: price?.currency || undefined,
        totalPrice: price ? price.amount : undefined,
        pricePerNight: price && s.nights ? Math.round(price.amount / s.nights) : undefined,
        checkIn: s.checkIn || undefined,
        checkOut: s.checkOut || undefined,
        breakfast: /breakfast included|mic dejun inclus/i.test(all) || undefined,
        cancellation: /free cancellation|anulare gratuit/i.test(all) ? 'Free cancellation' : undefined,
        source,
        hostel: isHostel(name, all) || undefined,
      };
      return clean(h);
    }).filter(Boolean);
  }

  window.wandererPanel({ name: 'Booking.com', search, readCards, count: () => document.querySelectorAll('[data-testid="property-card"]').length });
})();
