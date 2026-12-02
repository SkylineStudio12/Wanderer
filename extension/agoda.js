// Wanderer: Agoda search results (see common.js). Agoda shows the price per night by default;
// when its "total stay" display is on, the price is taken as the total.
(() => {
  const { $, text, parsePrice, isoDate, nightsBetween, sourceLabel, clean, isHostel } = window.wandererKit;
  const CARD = '[data-selenium="hotel-item"], li[data-hotelid], [data-element-name="property-card"]';

  function search() {
    const q = new URLSearchParams(location.search);
    const checkIn = isoDate(q.get('checkIn') || q.get('checkin'));
    let checkOut = isoDate(q.get('checkOut') || q.get('checkout'));
    const los = Number(q.get('los'));
    if (checkIn && !checkOut && los > 0) {
      const d = new Date(`${checkIn}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + los);
      checkOut = d.toISOString().slice(0, 10);
    }
    const typed = $(document, '#textInput, [data-selenium="textInput"]')?.value || '';
    const dest = q.get('textToSearch') || typed || '';
    return { checkIn, checkOut, nights: nightsBetween(checkIn, checkOut), dest: dest.split(',')[0].trim(), adults: q.get('adults') };
  }

  function cleanUrl(href, s) {
    try {
      const u = new URL(href, location.href);
      const keep = new URLSearchParams();
      if (s.checkIn) keep.set('checkIn', s.checkIn);
      if (s.nights) keep.set('los', String(s.nights));
      if (s.adults) keep.set('adults', s.adults);
      return `${u.origin}${u.pathname}${keep.toString() ? `?${keep}` : ''}`;
    } catch { return href; }
  }

  function readCards() {
    const s = search();
    const source = sourceLabel('Agoda');
    return [...document.querySelectorAll(CARD)].map((card) => {
      const name = text($(card, '[data-selenium="hotel-name"]'));
      if (!name) return null;
      const link = $(card, 'a[data-selenium="hotel-name"]') || $(card, '[data-selenium="hotel-name"]')?.closest('a') || $(card, 'a[href*="/hotel/"], a[href*=".html"]');
      // The hotel's photo, not a promotion badge or an icon (those are small SVGs from /images/icons/).
      const isPhoto = (i) => /^https?:|^\/\//.test(i.getAttribute('src') || '') && !/\.svg(\?|$)|\/images\/(icons|promotions)\//i.test(i.src) && !(i.naturalWidth && i.naturalWidth < 80);
      const img = [...card.querySelectorAll('img[data-selenium="hotel-picture-image"]')].find(isPhoto) || [...card.querySelectorAll('img')].find(isPhoto);
      const cur = text($(card, '[data-selenium="hotel-currency"]'));
      const price = parsePrice(`${cur} ${text($(card, '[data-selenium="display-price"]'))}`);
      const all = text(card);
      // Agoda can show the price per night or for the whole stay. Per night only when the card says so
      // ("per night", "/night"); a card that mentions the nights or a total shows the stay's price.
      const perNightLabel = /per night|\/\s*night|a night|pe noapte|night avg|avg\.? per night/i.test(all);
      const totalLabel = /total|for \d+ nights|\d+ nights|pentru \d+ nopți|\d+ nopți|entire stay|whole stay/i.test(all);
      const isTotal = totalLabel && !perNightLabel ? true : !perNightLabel && !!s.nights;
      const rv = text($(card, '[data-element-name="property-card-review"], [data-selenium="review-score"], [data-component="review-score"]')) || all;
      const score = (rv.match(/\b(10(?:[.,]0)?|\d[.,]\d)\b/) || [])[1];
      const reviews = (rv.match(/([\d.,\s]+)\s*(?:reviews?|recenzii)/i) || [])[1];
      const areaText = text($(card, '[data-selenium="area-city-text"], [data-selenium="area-city"]'));
      const [area, distance] = areaText.split(/\s+-\s+/);
      const perNight = price && !isTotal ? price.amount : price && s.nights ? Math.round(price.amount / s.nights) : undefined;
      return clean({
        name,
        url: link ? cleanUrl(link.href, s) : undefined,
        image: img ? img.src : undefined,
        area: area || undefined,
        description: [distance, text($(card, '[data-selenium="room-name"], [data-element-name="room-name"]'))].filter(Boolean).join(' · ') || undefined,
        rating: score ? Number(score.replace(',', '.')) : undefined,
        reviews: reviews ? Number(reviews.replace(/[^\d]/g, '')) || undefined : undefined,
        currency: price?.currency || undefined,
        pricePerNight: perNight,
        totalPrice: price ? (isTotal ? price.amount : s.nights ? price.amount * s.nights : undefined) : undefined,
        checkIn: s.checkIn || undefined,
        checkOut: s.checkOut || undefined,
        breakfast: /breakfast included|mic dejun inclus/i.test(all) || undefined,
        cancellation: /free cancellation|anulare gratuit/i.test(all) ? 'Free cancellation' : undefined,
        source,
        hostel: isHostel(name, all) || undefined,
      });
    }).filter(Boolean);
  }

  window.wandererPanel({ name: 'Agoda', search, readCards, count: () => document.querySelectorAll(CARD).length });
})();
