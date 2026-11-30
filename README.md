# Hoinar

Planificator personal de călătorii: itinerar pe zile, hartă cu traseu, timpi de deplasare, rezervări și buget. Rulează pe GitHub Pages, fără server și fără chei API.

## Funcții

- Itinerar pe zile, cu locuri numerotate și colorate pe zile, plus note între locuri
- Trage și plasează (drag & drop) pentru reordonare sau mutare între zile și „Locuri de vizitat”
- Hartă (OpenStreetMap / satelit), cu pinii zilei selectate evidențiați. Clic dreapta pe hartă adaugă un loc.
- Timpi și distanțe între locuri (pe jos, mașină, bicicletă, transport public, avion, barcă), cu link „Indicații” spre Google Maps
- Optimizarea ordinii locurilor dintr-o zi și deschiderea traseului zilei în Google Maps
- Căutare de locuri după nume, coordonate sau link lung Google Maps
- Rezervări (zboruri, cazări, mașini etc.) și buget pe categorii și pe zile
- Comparare de cazări una lângă alta (preț, notă, suprafață, paturi, facilități, pro și contra). Le poate adăuga orice conversație cu Claude: aplicația îi dă instrucțiunile, iar tu lipești răspunsul sau deschizi linkul de import, fără commit-uri manuale
- Anulează / Refă, salvare automată, export JSON și KML (Google My Maps), import JSON
- Funcționează pe mobil (comutare Listă / Hartă)

## Cum se salvează datele

Fiecare călătorie este un fișier `data/trips/<id>.json` în acest repo.

- **Fără token**, aplicația citește versiunea publicată pe Pages, iar modificările rămân doar în browser.
- **Cu token**, în **Setări → GitHub**, aplicația salvează direct în repo prin API-ul GitHub. Ai nevoie de un fine-grained token, limitat la acest repo, cu permisiunea *Contents: Read and write*. Tokenul este păstrat doar în `localStorage` pe dispozitivul tău.

Pentru că datele sunt fișiere în repo, Claude le poate edita direct: îi ceri, de exemplu, „adaugă în ziua 4 o excursie la Ayutthaya”, iar el modifică JSON-ul și face commit. Aplicația încarcă singură noua versiune. Schema și regulile sunt în [`CLAUDE.md`](CLAUDE.md).

## Publicare

Settings → Pages → *Deploy from a branch* → `main` / `(root)`. Adresa va fi `https://<utilizator>.github.io/<repo>/`.

Local: `python3 -m http.server`, apoi http://localhost:8000.

Verificarea datelor: `node scripts/validate.mjs`.

Hărți © OpenStreetMap, Esri. Rutare: FOSSGIS OSRM. Căutare: Nominatim.
