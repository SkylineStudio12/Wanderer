# Wanderer: personal trip planner

Static web app (no build step) hosted on GitHub Pages. Trip data lives in this repo as JSON, so trips are edited by changing files under `data/trips/` and pushing to `main`. The app picks up the new version on its own: when the window regains focus, and every 60 s.

## Editing trips (the usual task)

- One file per trip: `data/trips/<id>.json`. `data/trips/index.json` lists the trips for the home page (`id`, `title`, `startDate`, `endDate`).
- After every edit, run `node scripts/validate.mjs` (add `--fix` to regenerate `index.json`) and fix any errors before committing.
- Every change you push goes straight to `main` without asking first. If you worked on a branch, merge it into `main` and push right away.
- Commit straight to `main` with a short English message (e.g. `Thailand: add day 4 in Ayutthaya`). Pages redeploys in about 1 min. The app reads through the GitHub API, so the change shows up even sooner.
- Keep the 2-space JSON formatting and the existing `id` values. New ids: any unique string, e.g. `p_<short-slug>`.
- Look up real coordinates for every place (lat/lng in decimal degrees). A place without coordinates doesn't appear on the map and has no travel times.
- The app is in English: write `notes`, `subtitle`, `priceNote` and similar fields in English. Keep place `name` in its usual international form.

### Trip schema

```jsonc
{
  "version": 1,
  "id": "thailanda-2024",            // = file name
  "title": "Thailanda",
  "startDate": "2024-12-20",         // YYYY-MM-DD
  "endDate": "2025-01-11",
  "cover": "assets/covers/<id>.webp", // optional photo for the trip card on the home page (also copied to index.json)
  "currency": "THB",                 // ISO 4217
  "budget": null,                    // optional limit, number
  "rangeKm": 12,                     // optional: how far you ride from your stay (km); sizes the To visit areas and "near a stay"
  "notes": "free text",
  "reservations": [{
    "id": "r_x", "type": "flight|hotel|rental|train|bus|boat|activity|other",
    "title": "", "start": "2024-12-20T08:30", "end": "", "confirmation": "",
    "cost": 0, "currency": "EUR",   // optional; omit when the cost is in the trip currency (not converted, listed separately in Budget)
    "priceNote": "for 2 people", "url": "", "notes": "",
    // flights only: "flightNumber": "TK 64", "airline": "Turkish Airlines", "from": "IST", "to": "BKK" (IATA),
    // "aircraft": "Boeing 787-9", "aircraftCode": "B789" (ICAO, picks the illustration), "seat": "16A, 16B",
    // "durationMin": 535, "cabin": "Economy". start/end are local times at each airport.
    // hotels only: "platform": "Booking.com", "room": "", "image": "https://.../photo.jpg"; start/end are dates.
    // rentals only (scooters, cars...): "vehicleType": "scooter|motorbike|car|bicycle" (default scooter),
    // "vehicle": "Honda Click 160", "company": "Nice Rental", "city": "Chiang Rai", "deposit": 3000 (number),
    // "depositType": "passport copy", "rating": 4 (integer 1-5), "image": photo URL or "assets/vehicles/<file>.webp".
    // start/end are YYYY-MM-DD or YYYY-MM-DDTHH:MM;
    // "cost" is the total for the whole rental (cost per day and number of days are computed, never stored);
    // no confirmation or priceNote. The old type "car" is migrated to "rental" with vehicleType "car".
    // "image" (any type but flights): photo URL or a repo path. Uploads from the Edit modal go to assets/uploads/.
    // Trains and buses without an image use assets/defaults/train.webp / bus.webp (set via "Change image").
  }],
  "places": [ /* items not yet scheduled ("To visit") */ ],
  "days": [                          // exactly one entry per date startDate..endDate, in order
    { "date": "2024-12-20", "subtitle": "", "items": [ /* items, in visiting order */ ],
      "returnMode": "motorbike" }   // optional: how you got back to the stay at the end of the day (travelMode values)
  ]
}
```

Item (`days[].items[]` and `places[]`):

```jsonc
{ "id": "p_x", "type": "place", "name": "Wat Arun", "lat": 13.7437, "lng": 100.4888,
  "address": "", "time": "09:00", "duration": 90,       // minutes
  "travelMode": "walk|bike|motorbike|drive|taxi|tuktuk|transit|train|flight|boat",  // how you get here from the previous place (motorbike = scooter too, transit = bus, boat = ferry); omit = motorbike (plane beyond 700 km)
  "cost": 200, "category": "food|transport|lodging|activities|shopping|other",
  "notes": "", "url": "", "gmapsUrl": "",
  "checkIn": "2026-11-14", "checkOut": "2026-11-21", "platform": "Booking.com" }  // lodging items (category "lodging") use these instead of time/duration/url
// "kind": what the place is, shown as an emoji and used by the filter bar in "To visit".
// One of: temple historic museum art market restaurant streetfood cafe dessert bar mall nature viewpoint
// beach island village spa hospital activity hotel airport transport other (see KINDS in js/store.js). Always set it.
// "visited": true on a day's stop you went to; with it "rating" (1-5) and "photos" (["assets/uploads/visited/<file>.webp" or URLs]).
// There is no separate Visited list: an older trip's top-level "visited" array is moved into its days on load.
// "access": only for places you can't reach on a scooter or by car: "boat" | "4x4" | "hike" (on foot only).
// Shown as a small badge next to the name. Leave it out for places reachable by road.
{ "id": "n_x", "type": "note", "text": "free text between places" }
```

Every day starts and ends at its stay on its own (`dayEnds`, `dayLegs`, `stayStop` in js/tripView.js): the lodging item (category `lodging` with `checkIn`/`checkOut`) you slept in the night before is the start, the one you sleep in that night the end; they are not stored as items. The leg from the start stay to the first stop is that stop's `travelMode`; the leg back is the day's `returnMode`. A day with nothing planned shows its stay, and the travel times, Route and the map line include these legs.

A day's stops that have a `time` are kept in time order (`sortDayByTime` in js/store.js, on load and after every change); stops without a time and notes keep their place.

All fields except `id`, `type` and `name` (or `text` for notes) are optional. When you change the date range, add or remove `days` entries to match. The app moves items from out-of-range days to `places`.

### Accommodation comparison (`compare`)

The optional top-level `compare` array feeds the "Compare stays" tab. Each entry describes one hotel or apartment; only `id` and `name` are required:

```jsonc
{ "id": "h_x", "name": "Tamarind Village", "group": "Chiang Mai 5-12 dec", "badge": "Recomandat",
  "url": "https://...", "image": "https://.../photo.jpg", "address": "", "area": "Old City", "lat": 18.79, "lng": 98.99,
  "pricePerNight": 4200, "currency": "THB", "totalPrice": 29400, "checkIn": "2026-12-05", "checkOut": "2026-12-12",
  "rating": 9.2, "reviews": 2100, "sizeSqm": 36, "bedrooms": 1, "beds": 1, "bathrooms": 1, "maxGuests": 2,
  "breakfast": true, "cancellation": "", "amenities": [], "pros": [], "cons": [], "description": "", "notes": "",
  "source": "Booking.com, 30 nov 2026", "favorite": true,
  "nightly": { "2026-12-05": { "price": 31, "currency": "EUR", "room": "Deluxe Double" }, "2026-12-06": { "soldOut": true } },
  "nightlyAt": "2026-12-02 15:30" }   // from the extension's "Night by night"; a new check merges into it
```

The top-level `moveCost` (number, default 15, in the hotels' currency) is what a move between hotels costs in the "Night by night" plan (`nightPlanner` and `planNights` in `js/compare.js`: dynamic programming over nights and hotels, a night with nothing free is a gap).

Claudes without repo access don't edit this file. They reply with a JSON payload `{ "trip", "group", "hotels": [...], "remove": [names or ids] }`, and the user pastes it into the app ("Import from Claude") or opens `<app>/#/import/<encodeURIComponent(JSON)>`. Hotels are matched by `id`, by booking link, or by name (ignoring case, accents and spaces; a name may also be another plus a suffix such as "Krabi"), and only the fields sent are updated; the same hotel twice in one payload is imported once. The app shows a preview and then saves to GitHub itself. "Copy instructions for Claude" in the app generates the full prompt (`claudePrompt` in `js/compare.js`).

The same `#/import/` link also takes bookings: a JSON list of reservations that each carry a booking `type` (`"car"` and vehicle names count as rentals), or `{ "trip": "<id>", "reservations": [...] }`. Without `trip` it goes to the open trip, or the only one. The app shows a preview and adds them on "Add". The per-type extraction prompts are `reservationPrompt` in `js/tripView.js`.

And places: `{ "trip": "<id>", "visited": [...] }` (or `"places"` for To visit), items as above plus `date`, `time`, `rating`, `photos` (https links) for visits: each goes to its day of the itinerary, marked visited (a stop with the same name on that day is updated instead). The prompt is `visitedPrompt` in `js/tripView.js` (Add → From Claude → Add to "Visited" → Copy instructions for Claude).

## Design system

The UI follows **shadcn/ui** (https://ui.shadcn.com, "new-york" style), ported to plain CSS because the app has no React or Tailwind. `css/shadcn.css` (loaded after `css/app.css`) is the source: the shadcn color tokens as `--color-*` (background, foreground, card, popover, primary, secondary, muted, accent, destructive, border, input, ring), `--radius`, the shadows, and the look of Button, Input/Label, Card, Badge, Tabs, Toggle group, Dropdown menu, Dialog/Sheet and Sonner toast. Primary is the app icon's blue instead of shadcn's near-black. For new UI, start from the matching shadcn component (sizes, radius, states) and use the tokens; don't hard-code colors. The app's older variables (`--bg`, `--text`, `--muted`, `--panel`, `--accent`…) are mapped to the tokens in the same file.

On top of shadcn, the look follows a travel-app philosophy (inspired by Polarsteps, not copied): Figtree font; navy text (`#102a43`) and blue-grey neutrals instead of black and zinc; radius scale `--radius` 14 (fields), `--radius-card` 20, `--radius-photo` 24, `--radius-sheet` 28, `--radius-pill` (buttons, tabs, badges); 1.5px hairlines (`--border-w`); no shadow on resting cards, `--shadow-float` only on floating things (bottom bar, round buttons, menus, dialogs); type scale `--text-display` 30, `--text-title` 24, `--text-section` 20, `--text-card` 17, `--text-body` 15, `--text-small` 13, `--text-overline` 12 (uppercase, 600), with 700 for titles, 600 for names and labels, 400 for values; spacing only from `--space-1`…`--space-10` (4/8/12/16/20/24/32/40). Form fields are boxes: write `<label class="field"><span>Label</span><input></label>` as usual; in dialogs `decorateFields()` (js/ui.js) turns it into a box with the label inside and an icon picked from the input type or the label text (`FIELD_ICONS`). Dialogs (`openDialog`): on phones they are floating bottom sheets (`floatSheet` in js/ui.js: a `--sheet-gap` from the sides and the bottom, all corners rounded; a sheet longer than the screen reaches under the bottom edge until scrolled to the end, then floats up: classes `sheet-long` / `sheet-end`, moved with the `translate` property so it doesn't fight the swipe's `transform`; menus as sheets float the same way) with a round ✕ on the left, the title centred and the primary action as a pill on the right (`short` label, or "Save changes" → "Save"); a plain Cancel/Close is dropped and a `left` action (Delete) becomes a link at the end. On desktop: title, round ✕ on the right, buttons at the bottom. The primary button has the class `dlg-primary`. Swipe-to-close on dialog sheets listens on the header only: never add a non-passive touch listener to a scrolling area (every scroll would wait for JavaScript and lag on phones). The top bars (`.topbar`, `.home-top`) are `position: fixed`, opaque and padded by `env(safe-area-inset-top)`: Safari 26 then extends their colour under the status bar instead of drawing its blurred gradient; keep any new top bar the same way. Dates: `js/datepicker.js` replaces every `<input type="date">` in a dialog with a button that opens our calendar (`pickDates`); the input stays hidden and keeps the value, so forms read `.value` as before. Two date fields side by side in a `.row2` open as one range (start/end). Hierarchy: each tab section opens with its title (`section()` in tripView, `--text-display`), groups are 32–40px apart, a title is 20px above its content. Photos lead: the home trip card is the cover photo (status and length on it, dates and title below) and a Visited place with photos opens with the first one large. Choices are tiles: `pickTile({ title, options, value, onPick })` (js/ui.js) opens a grid of square tiles (icon or emoji above a label, the current one filled); travel modes use it, and in dialogs any `<select>` whose options all start with an emoji (place type, vehicle) opens as tiles automatically (`enhanceSelectTiles`). Filters are outlined chips with emoji and label (the selected one filled). Horizontal rows (`.home-rail` > `.carousel` > `.rail-card`): square photo or emoji tile, overline, title; the home page shows "Coming up" (bookings) and "Recently visited" for the trip under way, and To visit works like the itinerary: one area per page (`allAreas`, `selectArea`, `stepArea`; areas as tabs with "All" first, swipe or ‹ › to change, the map shows the area; an area page has its stats, Find stays here and ⋯ = `areaMenu`; "All" has the Range control and the add row; the type filter narrows the page; no day strip here: a place's sheet has "Plan for a day", a calendar of the trip's days, instead of Directions). There is no Visited tab: what you did is the itinerary's past. On a day that has begun a stop is visited (✓ on its tile, `visited: true`) or, once the day is over, missed (faded, dashed tile); its sheet has Mark as visited / Didn't go (back to To visit), and "Notes, rating & photos" once visited (`setVisited`, `canVisit`); visit photos work like Polarsteps (`photoField`: none = a fan of cards with "Add photos", some = a dashed + tile beside the photos fanned out with "N photos", an orb while uploading; a tap on the fan opens `photoManager`: grid, the first is the cover, drag to reorder, ✕ removes, "Add photos" pill at the bottom, ✓ closes); a place added to a past day is added as visited. Swiping is shared: `swipePages(el, step)`; swipe pages have a min height so a swipe below short content still counts. A home card opens the trip at that item through `sessionStorage['wanderer:reveal']` (read in `checkPendingImport`). Navigation on phones: a glass bottom bar (every section shows its icon above its label and is its label plus the pill radius on each side, so the rounding starts where the label ends; the current one inverted, dark pill with light icon and label; the rest in "More" when they don't fit), the bar takes the full width, the section's "+" floats above it on the right and the map button above "+"; "More" is an icon-only circle; these three are liquid glass on phones (translucent surface with blur, inner gloss `::before`, a glare `::after` that follows the pointer or finger via `glassGlare()` in js/ui.js, shrink to 95% when pressed); on desktop the left rail marks the current section with a tinted square. Places (To visit, itinerary days, Visited) are compact cards (`placeCard`: kind tile tinted by `KIND_TINT` or the first photo, name, kind · time · visit length or stay dates, cost; a day adds its numbered pin beside the card) that open a details sheet on tap (`placeSheet`: tile or photos, name, summary, only the filled fields, Open in Google Maps; ⋯ = Edit, Move, Delete…); cards still drag between lists; bookings use the same cards (`resInfo` → `resCard`; connecting flights as one card via `groupInfo`) and open `resSheet` (photo, aircraft or emoji, summary with price, the details as rows or the flight timeline, Open the booking; ⋯ = `resMenu`); Compare stays has a List view (default; `listCard` → `staySheet` with the comparison rows, pros/cons, Favourite, Not for us, Book) and the Table view side by side (`localStorage['wanderer:cmpView']`); Budget: a summary card (total, limit, progress; "Currency and limit" opens `budgetSettings`), then compact cards by category, other currency and day (`budgetEntries` collects every cost: bookings, itinerary, To visit, Visited); a card opens a sheet listing its entries and an entry opens its own booking or place sheet; Itinerary: one day per page (`currentDay`, `selectDay`, `stepDay`): the day strip is its tabs (the selected day filled blue with white text, today only blue text, a blue edge and a dot; the month above it), swipe left/right (passive touch listeners) or the strip change the day (the ‹ › buttons only on desktop), and the map follows the day; a day with nothing planned shows an empty state with "Add something"; the header is the day's title typed in place (the day's `subtitle`; empty shows "Tue, 1 Dec"), ⋯ opening `daySheet` on phones and `dayMenu` on desktop, and one stats line ending with the day's cost; no add field (the floating + adds); a round map icon button beside the title shows the day on the map (on phones it replaces the floating map button here; undo/redo move into the trip ⋯ menu); stops are one continuous numbered timeline (round numbers on a line in the day colour, stops without a card box, no price) and each travel leg is a shaded row on the line ("mode icon ⌄ · time · distance", no mode name); a tap on a leg opens `legSheet` ("Change transport": A → B, the ten modes of `MODES` in js/routing.js as icon tiles in a grid, the picked one named with its time and distance, ✓ is the only save; Directions live in the stop's sheet); a stop's sheet also has Directions from the previous stop. `daySheet` (subtitle field, the day's stats, Show on map / Optimize / Route / Add a note; ⋯ = `dayMenu`); `openDialog({ headExtra })` puts a button in the sheet header. Accessibility rules (checked in the final pass): body text ≥ 4.5:1 contrast (muted text `#52708f` on white is 5.2:1); filled blue surfaces with white text use `--color-primary-fill` (the deeper blue in dark mode); on phones small text buttons get a 44px touch area through `::after`; every icon-only button has an `aria-label` or `title`.

## Code map

- `index.html`: shell. Leaflet 1.9.4 and SortableJS 1.15.2 load from cdnjs.
- `js/app.js`: routing (`#/`, `#/trip/<id>`), load/save controller, GitHub sync, settings, home page.
- `js/tripView.js`: trip screen (sidebar, overview, reservations, itinerary days, budget).
- `js/store.js`: state, undo/redo, `normalizeTrip`, constants.
- `js/sync.js`: GitHub Contents API, static reads, local drafts in localStorage.
- `js/map.js`: Leaflet map (OSM tiles, Esri street and satellite).
- `js/routing.js`: travel times via routing.openstreetmap.de (OSRM), with caching and estimated fallbacks; route optimizer.
- `js/ui.js`: menus, dialogs, form field boxes, place search (Nominatim, coordinates, Google Maps links), and search-as-you-type suggestions (`suggestPlaces` via Photon, photon.komoot.io; `attachSuggest` under the Name of a new place: places already in the trip come first, marked with where they are, and a pick copies all their details; a Photon pick fills name, type, address and pin).
- `js/datepicker.js`: calendar sheet for dates and date ranges, and `enhanceDateInput`.
- Icons: Lucide (https://lucide.dev, ISC, licence in `js/vendor/LICENSE-lucide`), inlined as the `ICONS` map in `js/utils.js` (key → Lucide name in a comment); `icon(name, size)` draws one. Add new icons by copying the inner SVG of the Lucide icon into `ICONS`; don't draw icons by hand.
- `js/orb.js`: loading indicators, `orb(state, size)` and `orbLoading(text)`: the thinking-orbs engine (https://libraries.dev/orbs, MIT, vendored unchanged in `js/vendor/thinking-orbs/`) driven without React. Use it for every loading state instead of "…" or a spinner: 64 px for pages, 20 px inline.
- `js/flights.js`: flight cards, airports (`data/airports.json`), airline logos and aircraft illustrations (`assets/`, from the Airlog flight log).
- `js/areas.js`: groups "To visit" places into areas (within ~10 km of a centre) and counts places near a stay; used by the Areas view and the "Near you" row in Compare stays.
- `js/gmaps.js`: Google Maps saved lists (Takeout CSV: Title, Note, URL…) for To visit → Add → "Google Maps list". The CSV has no coordinates column, but each link holds Google's place id (`1s0x…:0x…`), whose first half is the S2 cell of the place: `coordsFromPlaceKey` turns it into exact lat/lng. Use it whenever you have a Google Maps place link.
- `js/compare.js`: accommodation comparison (data cleanup, import parsing and preview, the prompt for other Claudes, the comparison table).
- `css/app.css`: layout and app-specific styles. `css/shadcn.css`: design system tokens and base components (see above). Light and dark themes come from CSS variables.
- `extension/`: Chrome extension (load unpacked) that sends the hotels of a Booking.com or Agoda results page to Compare stays through `#/import/`, and updates the prices of the saved stays from its toolbar popup (`popup.js` → `background.js` opens each hotel's link in a separate window, `refresh.js` reads the cheapest room, then `#/import/` with id, prices, currency and source) (see `extension/README.md`).
- `sw.js`: service worker; loads the app's own files network-first (revalidated on every load), so updates show immediately and the last version works offline.

No dependencies to install. To try it locally: `python3 -m http.server` in the repo root, then open http://localhost:8000.
