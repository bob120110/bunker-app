#!/usr/bin/env node
// Adds bunkers from official heritage registers that are missing from the map
// (no site of ours within 100 m). They go straight in at reliability A
// ("confirmed"), with the official name, dating where available, and a link
// to the record. Stored in data/official/<register>/, separate from the
// OpenStreetMap imports, so re-importing a country never removes them.
//
// Usage:
//   node tools/import-official.mjs --nhle nhle.json --flanders flanders.json            dry run
//   node tools/import-official.mjs --nhle nhle.json --flanders flanders.json --apply    write
// Inputs come from tools/fetch-official.mjs. Afterwards run infer-periods.mjs
// (dates English pillboxes etc. by name) and apply-official.mjs.
//
// Licences: NHLE — Open Government Licence; Onroerend Erfgoed — Modellicentie
// gratis hergebruik / CC BY-SA 4.0. Both require attribution (shown on the map).

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIndex, writeCountry } from './lib/cells.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const APPLY = args.includes('--apply');
const MIN_GAP = 100; // metres: closer than this to one of our sites = probably the same bunker

const metres = ([a, b], [c, d]) => {
  const r = (x) => x * Math.PI / 180;
  const h = Math.sin(r(d - b) / 2) ** 2 + Math.cos(r(b)) * Math.cos(r(d)) * Math.sin(r(c - a) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};
const round6 = (n) => Math.round(n * 1e6) / 1e6;

// "PILLBOX AT SOUTH EAST CORNER OF GARSTON LOCK" → "Pillbox at south east corner of Garston Lock"
function tidyName(n) {
  if (n !== n.toUpperCase()) return n;
  const small = new Set(['at', 'of', 'and', 'to', 'the', 'on', 'in', 'near', 'by', 'a']);
  return n.toLowerCase().split(/(\s+)/).map((w, i) => (i === 0 || !small.has(w) ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join('')
    .replace(/\b(Tq|Su|Sp|Sz|Tl|Tg|Tr|Sx|Sy|St|Ss|Sk|Sj|Se|Ta|Nz|Ny|Nu)\s(\d)/g, (_, g, d) => `${g.toUpperCase()} ${d}`) // OS grid refs
    .replace(/\bRoc\b/g, 'ROC').replace(/\bRaf\b/g, 'RAF');
}

function category(name) {
  const n = name.toLowerCase();
  if (/air raid shelter|schuilkelder|schuilplaats/.test(n)) return 'civil_shelter';
  if (/observer|observatie|uitkijk|look-?out/.test(n)) return 'other';
  if (/monitoring post|commandopost|command|headquarters|munitie/.test(n)) return 'underground';
  if (/pillbox|blockhouse|kazemat|anti.?tank|gun emplacement|mitrailleur|geschut|anti.?aircraft|battery|batterij/.test(n)) return 'fortification';
  return 'military';
}

function flandersPeriod(labels) {
  const t = labels.join(' ').toLowerCase().replace(/voor wo i\b/g, ' pre1914 ').replace(/na wo ii\b/g, ' post1945 ');
  const hits = new Set();
  if (/\bwo i\b/.test(t)) hits.add('ww1');
  if (/interbellum/.test(t)) hits.add('interwar');
  if (/\bwo ii\b/.test(t)) hits.add('ww2');
  if (/pre1914|1[3-8]de eeuw|19de eeuw/.test(t)) hits.add('other');
  return hits.size === 1 ? [...hits][0] : null;
}

// ---------- our existing sites (excluding earlier runs of this tool) ----------

const layers = readIndex(ROOT).layers;
const existing = layers.filter((l) => !l.file.startsWith('data/official/'))
  .flatMap((l) => JSON.parse(readFileSync(join(ROOT, l.file), 'utf8')).features);
const grid = new Map();
for (const f of existing) {
  const [x, y] = f.geometry.coordinates;
  const k = `${Math.floor(x * 500)}:${Math.floor(y * 500)}`; // ~200 m cells
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push(f);
}
const nearestExisting = (c) => {
  let bd = Infinity;
  const cx = Math.floor(c[0] * 500); const cy = Math.floor(c[1] * 500);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    for (const f of grid.get(`${cx + dx}:${cy + dy}`) || []) bd = Math.min(bd, metres(c, f.geometry.coordinates));
  }
  return bd;
};

// ---------- build new sites ----------

const out = { nhle: [], flanders: [] };
const skipped = { nhle: { nearExisting: 0, notABunker: 0, noPosition: 0 }, flanders: { nearExisting: 0, notABunker: 0, noPosition: 0 } };

if (opt('--nhle')) {
  for (const r of JSON.parse(readFileSync(opt('--nhle'), 'utf8'))) {
    const s = skipped.nhle;
    if (!r.coords) { s.noPosition++; continue; }
    // Place names that merely contain the word ("BUNKERS FARMHOUSE", a house called "BUNKERS").
    if (/^BUNKERS?$|BUNKERS?'?S? (FARM|HILL|COTTAGE|HOUSE|LANE|INN|BARN)/i.test(r.name)) { s.notABunker++; continue; }
    if (nearestExisting(r.coords) < MIN_GAP) { s.nearExisting++; continue; }
    const name = tidyName(r.name);
    out.nhle.push({ type: 'Feature', geometry: { type: 'Point', coordinates: r.coords.map(round6) }, properties: {
      id: `nhle-${r.id}`, name, alt_names: [], place: '', country: 'GB', builder: '',
      category: category(name), period: 'unknown', built: '', function: r.kind === 'scheduled monument' ? 'Monumento classificato (scheduled monument)' : 'Edificio tutelato (listed building)',
      dimensions: '', status: 'unknown', access: '', visibility: 'public', reliability: 'confirmed', origin: 'official',
      sources: [{ title: `Historic England – List entry ${r.id}: ${r.name}`, url: r.url }],
    } });
  }
}

if (opt('--flanders')) {
  const seenIds = new Set(); // the download can contain a record twice (page overlap)
  for (const r of JSON.parse(readFileSync(opt('--flanders'), 'utf8'))) {
    if (seenIds.has(r.id)) continue;
    seenIds.add(r.id);
    const s = skipped.flanders;
    if (!r.coords) { s.noPosition++; continue; }
    if (!r.types.includes('bunkers')) { s.notABunker++; continue; } // farms, stables… that only mention a bunker
    if (nearestExisting(r.coords) < MIN_GAP) { s.nearExisting++; continue; }
    const period = flandersPeriod(r.dating);
    const town = (r.place || '').match(/\(([^)]+)\)\s*$/)?.[1] || r.place || '';
    out.flanders.push({ type: 'Feature', geometry: { type: 'Point', coordinates: r.coords.map(round6) }, properties: {
      id: `oe-${r.id}`, name: r.name, alt_names: [], place: town, country: 'BE', builder: '',
      category: category(r.name), period: period || 'unknown', ...(period ? { period_source: 'official:onroerend-erfgoed', period_note: `Inventaris Onroerend Erfgoed: ${r.dating.join(', ')}` } : {}),
      built: '', function: '', dimensions: '', status: r.status === 'niet bewaard' ? 'demolished' : 'unknown', access: '',
      visibility: 'public', reliability: 'confirmed', origin: 'official',
      sources: [{ title: `Onroerend Erfgoed – ${r.name} (${r.place})`, url: r.url }],
    } });
  }
}

// NHLE has no town field: borrow the nearest named place from our data (within 10 km).
for (const f of out.nhle) {
  let best = null; let bd = Infinity;
  const [x, y] = f.geometry.coordinates;
  for (const g of existing) {
    if (g.properties.country !== 'GB' || !g.properties.place || g.properties.place === 'Regno Unito') continue;
    const [gx, gy] = g.geometry.coordinates;
    if (Math.abs(gx - x) > 0.2 || Math.abs(gy - y) > 0.1) continue;
    const d = metres([x, y], [gx, gy]);
    if (d < bd) { bd = d; best = g.properties.place; }
  }
  f.properties.place = best && bd < 10000 ? best : 'Regno Unito';
}

// ---------- report ----------

const by = (list, k) => Object.entries(list.reduce((m, f) => ((m[f.properties[k]] = (m[f.properties[k]] || 0) + 1), m), {}))
  .sort((a, b) => b[1] - a[1]).map(([v, n]) => `${v} ${n}`).join(', ');
for (const [src, label] of [['flanders', 'Onroerend Erfgoed (Flanders)'], ['nhle', 'Historic England (NHLE)']]) {
  const list = out[src]; const s = skipped[src];
  console.log(`\n${label}: ${list.length} new sites`);
  console.log(`  skipped: ${s.nearExisting} already on the map (within ${MIN_GAP} m), ${s.notABunker} not a bunker, ${s.noPosition} without a position`);
  if (!list.length) continue;
  console.log(`  category: ${by(list, 'category')}`);
  console.log(`  period:   ${by(list, 'period')}`);
  console.log(`  status:   ${by(list, 'status')}`);
  const step = Math.max(1, Math.floor(list.length / 8));
  for (const f of list.filter((_, i) => i % step === 0).slice(0, 8)) {
    const p = f.properties;
    console.log(`  e.g. ${p.name} — ${p.place} — ${p.period}${p.status === 'demolished' ? ' (demolished)' : ''}`);
  }
}

if (opt('--dump')) { import('node:fs').then((fs) => fs.writeFileSync(opt('--dump'), JSON.stringify(out))); }

if (APPLY) {
  const updated = new Date().toISOString().slice(0, 10);
  if (out.nhle.length) writeCountry(ROOT, 'NHLE', out.nhle, { updated, base: 'data/official', idPrefix: 'official', attribution: 'Contains Historic England data © Historic England' });
  if (out.flanders.length) writeCountry(ROOT, 'OE', out.flanders, { updated, base: 'data/official', idPrefix: 'official', attribution: '© Onroerend Erfgoed (CC BY-SA 4.0)' });
  console.log('\nWritten to data/official/ and data/index.json. Next: infer-periods.mjs, then apply-official.mjs.');
} else {
  console.log('\nDry run: nothing was changed. Add --apply to write.');
}
