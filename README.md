# Wanderer

Personal trip planner: day-by-day itinerary, map with routes, travel times, bookings and budget. Runs on GitHub Pages, with no server and no API keys.

## Features

- Day-by-day itinerary, with places numbered and coloured per day, plus notes between places
- Drag and drop to reorder places or move them between days and "To visit"
- Map (OpenStreetMap, street or satellite) highlighting the selected day; right-click the map to add a place
- Travel times and distances between places (walk, car, bike, public transport, plane, boat), with a "Directions" link to Google Maps
- Optimizing the order of a day's places, and opening the day's route in Google Maps
- Place search by name, coordinates or a full Google Maps link
- Bookings (flights, stays, scooter and car rentals, etc.), with flight cards and flight arcs on the map, and a budget by category and by day
- Side-by-side comparison of places to stay (price, rating, size, beds, amenities, pros and cons)
- Every "add" window can take a JSON reply from any Claude conversation: the app gives you the instructions to paste, you paste back the answer, with no manual commits
- Undo / redo, automatic saving, JSON and KML (Google My Maps) export, JSON import
- Works on mobile (List / Map switch)

## How data is saved

Each trip is a file `data/trips/<id>.json` in this repository.

- **Without a token**, the app reads the version published on Pages, and your changes stay in the browser only.
- **With a token**, set in **Settings → GitHub**, the app saves straight to the repository through the GitHub API. You need a fine-grained token, limited to this repository, with the *Contents: Read and write* permission. The token is kept only in `localStorage` on your device.

Because the data is plain files in the repository, Claude can edit it directly: ask, for example, "add a day trip to Ayutthaya on day 4", and it edits the JSON and commits. The app loads the new version by itself. The schema and rules are in [`CLAUDE.md`](CLAUDE.md).

## Publishing

Settings → Pages → *Deploy from a branch* → `main` / `(root)`. The address will be `https://<user>.github.io/<repo>/`.

Locally: `python3 -m http.server`, then open http://localhost:8000.

Checking the data: `node scripts/validate.mjs`.

Maps © OpenStreetMap, Esri. Routing: FOSSGIS OSRM. Search: Nominatim.
