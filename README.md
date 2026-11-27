# Bunker Atlas

An open world map of bunkers, air-raid shelters and fortifications, built from the brief in `Silly Project.pdf`.

This is the **static first version**: a map with no backend. It's plain HTML, CSS and JS with no build step, so it can be uploaded to any static host, including the Aruba plan that runs misere.it.

## What it does
- A world map built with MapLibre GL JS. Base maps: OpenFreeMap streets (vector, free, no API key), OpenTopoMap terrain and Esri satellite. If OpenFreeMap is unreachable, the app falls back to openstreetmap.org tiles.
- One colour per category. Nearby points group into clusters until you zoom in.
- Filters by category, period and status. The search box finds bunkers by name, alternate name, nearest town or country, and also suggests places (regions, valleys, towns) via [Photon](https://photon.komoot.io), moving the map there. Only the search text and map centre are sent to Photon; place search needs a connection.
- A detail card for each structure, with a reliability label and sources.
- **Map pins:** a solid pin means the period is documented (or not given). A hollow ring means the period is a "probabile" estimate.
- **"Vicino a me"** (near me) uses the browser's location (it asks permission first) and sorts the bunkers in view by distance from you.
- **"Scarica i dati"** (download) exports the bunkers in the current view, with active filters applied, as GeoJSON or CSV (UTF-8 with BOM, opens in Excel). The license (ODbL for imported data) is stated in the dialog and in the GeoJSON.
- Link to a single structure with `#<id>`, for example `index.html#it-soratte`.
- Publication levels from the brief:
  - `public`: shown at its exact position.
  - `approximate`: snapped to a grid of about 5 km and labelled as approximate.
  - `hidden`: never published.

## Run locally
```bash
python3 -m http.server 8000
```
Then open http://localhost:8000. Opening the file directly with `file://` won't work, because the data is loaded with `fetch`.

## Installable app (PWA)
The site can be installed on a phone or computer as an app.
- **Android / Chrome / Edge:** tap the **Installa** button in the top bar, or use "Install app" in the browser menu.
- **iPhone / iPad (Safari):** tap **Share**, then **Add to Home Screen**. The app shows a one-time hint about this.

Offline, the app still opens, with the bunker data and any map areas already viewed (up to about 3,000 map tiles are kept). `sw.js` handles this.

**On every deploy, bump `VERSION` in `sw.js`.** Otherwise installed copies keep serving the old files. Installing needs HTTPS (or `localhost`). `.htaccess` sets the right file type for the manifest and stops browsers caching `sw.js`.

To rebuild the PNG icons after changing `icons/icon.svg`, re-render it at 192, 512 and 180 (Apple) pixels, plus a 512 "maskable" version with the artwork scaled to about 72%.

## Data
The data is split into layers listed in `data/index.json`:
- `data/bunkers.geojson`: the curated list, written by hand. It is always loaded.
- `data/official/<register>/<square>.geojson`: bunkers from official registers that OpenStreetMap lacks (Historic England, Flemish inventory), at level A.
- `data/osm/<country>/<square>.geojson`: bunkers imported from OpenStreetMap, split into 2°×2° map squares (about 200 km), e.g. `data/osm/fr/e6n48.geojson`. Each square is listed in the index with its box, centre and count.

When zoomed out (below zoom 5) the app downloads no squares. It draws one count bubble per square instead. Zooming in downloads only the squares on screen. Turning on a filter or typing a search downloads all squares once, since a filter must see every site. Downloaded squares stay available offline.

To re-split already imported countries without downloading them again (e.g. after changing the square size in `tools/lib/cells.mjs`):

```bash
node tools/resplit.mjs
```

Run the validator after every change. It checks every layer:

```bash
node tools/validate.mjs
```

The validator checks required fields and allowed values, and that every entry has at least one source. It also enforces the safety rules. Anyone can download the raw files, so:
- `hidden` entries and active installations must not be in the files at all.
- `approximate` entries must be **stored** with at most 2 decimal places. Blurring the position only in the browser would not protect anything.

### Importing from OpenStreetMap
```bash
node tools/import-osm.mjs IT
```
This downloads every bunker-type object in the country from the Overpass API. That means `military=bunker`, `building=bunker`, `historic=bunker`, and disused or abandoned bunkers. It then:
- **drops anything inside a `landuse=military` area**, which is likely still in use
- stores bunkers with `access=private/no` only approximately
- names each bunker after the nearest town, and replaces junk names such as "14-18" or "Entrata"
- maps OSM tags onto our categories, periods and statuses
- links every entry back to its OSM object (and to Wikipedia or Wikidata if tagged)
- skips anything within 150 m of a curated site
- skips objects on a border that another country's file already has
- refuses to write anything if Overpass returns an error, a partial answer or no results
- sets reliability to `partial` ("documentato ma incompleto")

If the public Overpass server is busy, save the query results yourself and pass them in with `--bunkers file.json --places file.json`.

### Filling in periods
Most OpenStreetMap bunkers have no date. `tools/infer-periods.mjs` fills in the period of undated sites and marks every guess:

```bash
node tools/infer-periods.mjs --coast ne_10m_coastline.geojson --borders ne_10m_admin_0_boundary_lines_land.geojson          # dry run: counts + examples
node tools/infer-periods.mjs --coast ne_10m_coastline.geojson --borders ne_10m_admin_0_boundary_lines_land.geojson --apply  # write
```

- **Wikidata:** a construction or opening date on the linked Wikidata item. The app shows "Fonte: Wikidata".
- **Name rules:** words that identify a fortification line or building type, e.g. "Opera 205" (Vallo Alpino), "Hollandstellung", "Hochbunker", "Tobruk".
- **Location rules:** within 2 km of the coast in mainland France and Benelux (Atlantic Wall / Südwall). Within 25 km of Germany's western border, south of Kleve (Westwall). Within 15 km of France's border with Germany and Luxembourg (Maginot Line). Named older forts are never dated by location.

Name and location guesses get `period_source: "inferred:<rule>"` and a `period_note`. The app shows them as "probabile", with the reason. Sites that already had a period are never changed.

The location rules need the Natural Earth 10m coastline and land boundary lines (public domain, from [natural-earth-vector](https://github.com/nvkelso/natural-earth-vector/tree/master/geojson)). They aren't stored in this repo. **Re-importing a country resets its periods, so run this tool again after any import.**

### Reliability and official registers
Reliability follows the A–D scale proposed in `map-ideas.pdf`:

| Level | Value | Meaning |
|---|---|---|
| A — Confermato | `confirmed` | matches a record in an official heritage register (within 25 m) |
| B — Documentato | `documented` | specialist publications or several independent sources |
| C — Probabile | `probable` | OpenStreetMap only: crowd-mapped, not yet corroborated |
| D — Segnalazione | `report` | unverified report (e.g. the hand-picked list until checked) |

Official registers used so far, both with open data:
- **Historic England, National Heritage List for England (NHLE):** listed and scheduled pillboxes, bunkers, ROC posts and similar. Open Government Licence: *Contains Historic England data © Historic England*.
- **Onroerend Erfgoed, Flemish heritage inventory:** about 1,700 bunkers, with official datings. Modellicentie gratis hergebruik / CC BY-SA 4.0.

```bash
npm install                                   # proj4, to convert Belgian coordinates
node tools/fetch-official.mjs                 # downloads into .cache/official/ (paced, ~20 min)
node tools/apply-official.mjs --nhle .cache/official/nhle.json --flanders .cache/official/flanders.json           # dry run
node tools/apply-official.mjs --nhle .cache/official/nhle.json --flanders .cache/official/flanders.json --apply   # write
```

A match sets `reliability: "confirmed"` and adds a source link to the official record. Flemish matches also take the official dating as their period (`period_source: "official:onroerend-erfgoed"`). Official periods are never overwritten by `infer-periods.mjs`. The map shows the attribution for both registers.

Official bunkers that aren't on the map yet (no site within 100 m) can be added directly at level A:

```bash
node tools/import-official.mjs --nhle .cache/official/nhle.json --flanders .cache/official/flanders.json           # dry run
node tools/import-official.mjs --nhle .cache/official/nhle.json --flanders .cache/official/flanders.json --apply   # write
```

They're stored in `data/official/<register>/`, in the same map squares as the OpenStreetMap data, so re-importing a country never removes them. Flemish ones keep their official dating. English ones get their period from the name rules.

**Order after any import:** `import-osm.mjs` → `import-official.mjs` → `infer-periods.mjs` → `apply-official.mjs` → `source-stats.mjs`.

`source-stats.mjs` writes `data/sources.json`, the figures shown on the **Fonti e metodo** page (`fonti.html`). That page explains where the data comes from, the A–D levels, how periods are estimated, the sources reviewed but not used, and the safety rules.

**License:** imported data is © OpenStreetMap contributors under the ODbL. The map shows that attribution, and the data files must stay open under the same license.

| Field | Values |
|---|---|
| `category` | `military`, `civil_shelter`, `fortification`, `underground`, `other` |
| `period` | `ww1`, `interwar`, `ww2`, `cold_war`, `other`, `unknown` |
| `status` | `museum`, `abandoned`, `reconverted`, `demolished`, `unknown` (`active` is not allowed) |
| `visibility` | `public`, `approximate` |
| `reliability` | `confirmed` (A), `documented` (B), `probable` (C), `report` (D), see below |

The 29 sample entries are well-known public sites, written from general knowledge. Their coordinates and sources still need checking, so they are all marked `report` (D).

## Roadmap
1. Static map with sample data (this version).
2. A bigger dataset: OpenStreetMap import (done: Italy, France, Switzerland, Austria, Slovenia, Germany, Netherlands, Belgium, Luxembourg, Poland, Czechia, Slovakia, Estonia, Latvia, Lithuania, Greece, Albania, Croatia, Bosnia and Herzegovina, Serbia, Montenegro, North Macedonia, Kosovo, United Kingdom, Ireland, Denmark, Norway, Sweden, Finland, Spain, Portugal) and a catalogue of other sources.
3. A backend for submissions with review, edit history and photo uploads. This needs hosting beyond Aruba static/PHP, or a PHP + MariaDB version of the API.
4. Downloadable public datasets.
