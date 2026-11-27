#!/usr/bin/env node
// Downloads the official records used to confirm Bunker Atlas sites:
//  - Historic England NHLE (listed building points + scheduled monuments) with military names
//  - Onroerend Erfgoed (Flanders) inventory objects matching "bunker"
// Usage: npm install && node tools/fetch-official.mjs [out-dir]   (default .cache/official)
// Writes nhle.json and flanders.json; then run tools/apply-official.mjs with them.
// Licences: NHLE — Open Government Licence ("Contains Historic England data © Historic
// England"); Onroerend Erfgoed — Modellicentie gratis hergebruik / CC BY-SA 4.0.
// Requests are paced (~3 per second) to be gentle on both services.
import { writeFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const proj4 = require('proj4');
proj4.defs('EPSG:31370', '+proj=lcc +lat_0=90 +lon_0=4.36748666666667 +lat_1=51.1666672333333 +lat_2=49.8333339 +x_0=150000.013 +y_0=5400088.438 +ellps=intl +towgs84=-106.8686,52.2978,-103.7239,0.3366,-0.457,1.8422,-1.2747 +units=m +no_defs');

const DIR = (process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '..', '.cache', 'official')) + '/';
mkdirSync(DIR, { recursive: true });
const UA = 'BunkerAtlasDataCheck/0.7 (open data project)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, headers = {}) {
  for (let a = 0; a < 6; a++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers } });
      if (r.ok) return { json: await r.json(), headers: r.headers };
      if (r.status === 404 || r.status === 416) return null; // 416: asked past the last item
      console.warn(`  HTTP ${r.status} for ${url}`);
    } catch { /* retry */ }
    await sleep(2000 * 2 ** a);
  }
  throw new Error(`failed: ${url}`);
}

// ---------- Historic England ----------
if (!existsSync(DIR + 'nhle.json')) {
  const B = 'https://services-eu1.arcgis.com/ZOdPfBS3aqqDYPUQ/arcgis/rest/services/National_Heritage_List_for_England_NHLE_v02_VIEW/FeatureServer';
  const words = ['PILLBOX', 'BUNKER', 'ROYAL OBSERVER', 'ANTI-TANK', 'ANTI TANK', 'GUN EMPLACEMENT', 'BLOCKHOUSE', 'AIR RAID SHELTER',
    'ANTI-AIRCRAFT', 'ANTI AIRCRAFT', 'SPIGOT', 'SEARCHLIGHT', 'BATTLE HEADQUARTERS', 'COASTAL BATTERY', 'NUCLEAR', 'ALLAN WILLIAMS', 'TYPE 22', 'TYPE 24', 'DEFENCE POST'];
  const where = words.map((w) => `upper(Name) like '%${w}%'`).join(' or ');
  const out = [];
  for (const [layer, kind] of [[0, 'listed building'], [6, 'scheduled monument']]) {
    const q = new URLSearchParams({ where, outFields: '*', returnGeometry: 'true', outSR: '4326', f: 'geojson', resultRecordCount: '2000' });
    const { json } = await getJson(`${B}/${layer}/query?${q}`);
    for (const f of json.features) {
      const g = f.geometry;
      // Points as is; polygons → mean of the outer ring.
      let c = null;
      if (g?.type === 'Point') c = g.coordinates;
      else if (g?.type === 'MultiPoint') c = g.coordinates[0];
      else if (g?.type === 'Polygon' || g?.type === 'MultiPolygon') {
        const ring = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates[0][0];
        c = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
      }
      const p = f.properties;
      out.push({ id: String(p.ListEntry ?? p.LISTENTRY ?? p.ListEntryNumber), name: p.Name ?? p.NAME, kind, grade: p.Grade ?? null,
        url: p.hyperlink ?? p.Hyperlink ?? `https://historicengland.org.uk/listing/the-list/list-entry/${p.ListEntry}`, coords: c });
    }
    console.log(`NHLE layer ${layer} (${kind}): ${json.features.length}`);
  }
  writeFileSync(DIR + 'nhle.json', JSON.stringify(out, null, 1));
}

// ---------- Flanders ----------
const FL = 'https://inventaris.onroerenderfgoed.be/erfgoedobjecten';
let ids = existsSync(DIR + 'flanders-ids.json') ? JSON.parse(readFileSync(DIR + 'flanders-ids.json', 'utf8')) : null;
if (!ids) {
  ids = [];
  for (let start = 0; ; start = ids.length) { // the server caps pages (50), so continue from what we got
    const r = await getJson(`${FL}?tekst=bunker`, { Range: `items=${start}-${start + 99}` });
    if (!r) break;
    const page = r.json;
    ids.push(...page.map((o) => o.id));
    const total = +((r.headers.get('content-range') || '').split('/')[1] || Infinity);
    if (!page.length || ids.length >= total) break;
    await sleep(300);
  }
  ids = [...new Set(ids)]; // pages can overlap while the inventory changes
  writeFileSync(DIR + 'flanders-ids.json', JSON.stringify(ids));
  console.log(`Flanders: ${ids.length} ids`);
}
const done = existsSync(DIR + 'flanders.json') ? JSON.parse(readFileSync(DIR + 'flanders.json', 'utf8')) : [];
const have = new Set(done.map((d) => d.id));
let n = 0;
for (const id of ids) {
  if (have.has(id)) continue;
  const r = await getJson(`${FL}/${id}`);
  if (r) {
    const d = r.json;
    const labels = (kind) => (d.kenmerkgroepen || []).flatMap((g) => (g.thesaurus || []).filter((t) => t.kenmerk?.naam === kind).map((t) => t.label));
    let coords = null;
    const c = d.locatie?.contour;
    if (c?.coordinates) {
      const pts = c.type === 'MultiPolygon' ? c.coordinates.flat(2) : c.type === 'Polygon' ? c.coordinates.flat(1) : [c.coordinates];
      const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length; const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      coords = proj4('EPSG:31370', 'EPSG:4326', [mx, my]);
    }
    done.push({ id, name: d.naam, types: labels('typologie'), dating: labels('datering'), status: d.fysieke_status?.naam ?? null,
      place: d.locatie_samenvatting, url: `https://inventaris.onroerenderfgoed.be/erfgoedobjecten/${id}`, coords });
  }
  if (++n % 100 === 0) { writeFileSync(DIR + 'flanders.json', JSON.stringify(done)); console.log(`Flanders details: ${done.length}/${ids.length}`); }
  await sleep(350);
}
writeFileSync(DIR + 'flanders.json', JSON.stringify(done));
console.log(`Flanders details done: ${done.length}`);
