#!/usr/bin/env node
// Upgrades Bunker Atlas sites using official heritage registers, following the
// reliability scale in map-ideas.pdf:
//   A confirmed  — matches an official inventory record (within 25 m)
//   B documented — specialist publications / several independent sources
//   C probable   — OpenStreetMap only (crowd-mapped, not yet corroborated)
//   D report     — unverified report
//
// Usage:
//   node tools/apply-official.mjs --nhle nhle.json --flanders flanders.json            dry run
//   node tools/apply-official.mjs --nhle nhle.json --flanders flanders.json --apply    write
// The input files come from tools/fetch-official.mjs (not stored in the repo).
//
// What it changes:
//   - matched sites: reliability "confirmed" + a source link to the official record
//   - Flanders matches: the official dating becomes the period (period_source "official:onroerend-erfgoed")
//   - OpenStreetMap sites without a match: reliability "probable" (C)
//   - curated sites: old labels renamed (verified→confirmed, partial→documented, unverified→report)
// Re-running is safe: earlier official links/periods are removed and recomputed.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIndex } from './lib/cells.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const APPLY = args.includes('--apply');
const RADIUS = 25; // metres

const metres = ([a, b], [c, d]) => {
  const r = (x) => x * Math.PI / 180;
  const h = Math.sin(r(d - b) / 2) ** 2 + Math.cos(r(b)) * Math.cos(r(d)) * Math.sin(r(c - a) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};

// ---------- official records ----------

const SOURCES = {
  nhle: { prefix: 'Historic England – ', label: 'Historic England (NHLE)' },
  flanders: { prefix: 'Onroerend Erfgoed – ', label: 'Onroerend Erfgoed (Vlaanderen)' },
};
const officialTitle = (s) => Object.values(SOURCES).some((x) => s.title?.startsWith(x.prefix));

// Flanders datings → our periods (only unambiguous ones).
function flandersPeriod(labels) {
  const t = labels.join(' ').toLowerCase().replace(/voor wo i\b/g, ' pre1914 ').replace(/na wo ii\b/g, ' post1945 ');
  const hits = new Set();
  if (/\bwo i\b/.test(t)) hits.add('ww1');
  if (/interbellum/.test(t)) hits.add('interwar');
  if (/\bwo ii\b/.test(t)) hits.add('ww2');
  if (/pre1914|1[3-8]de eeuw|19de eeuw/.test(t)) hits.add('other');
  return hits.size === 1 ? [...hits][0] : null;
}

const records = [];
if (opt('--nhle')) {
  for (const r of JSON.parse(readFileSync(opt('--nhle'), 'utf8'))) {
    if (!r.coords || /BUNKERS?'?S? (FARM|HILL|COTTAGE|HOUSE|LANE|INN|BARN)/i.test(r.name)) continue;
    records.push({ src: 'nhle', coords: r.coords, title: `${SOURCES.nhle.prefix}List entry ${r.id}: ${r.name}`, url: r.url, name: r.name });
  }
}
if (opt('--flanders')) {
  const isBunker = (r) => r.types.some((t) => /bunker|kazemat|schuilplaats|observatiepost|blokhuis|mitrailleur|geschut/i.test(t)) || /bunker/i.test(r.name);
  for (const r of JSON.parse(readFileSync(opt('--flanders'), 'utf8'))) {
    if (!r.coords || !isBunker(r)) continue;
    records.push({ src: 'flanders', coords: r.coords, title: `${SOURCES.flanders.prefix}${r.name} (${r.place})`, url: r.url, name: r.name,
      period: flandersPeriod(r.dating), dating: r.dating.join(', ') });
  }
}
if (!records.length) { console.error('Pass --nhle and/or --flanders (from tools/fetch-official.mjs).'); process.exit(2); }

// ---------- our data ----------

const layers = readIndex(ROOT).layers;
const files = layers.map((l) => ({ l, fc: JSON.parse(readFileSync(join(ROOT, l.file), 'utf8')) }));
const all = files.flatMap(({ fc }) => fc.features);
const grid = new Map();
for (const f of all) {
  const [x, y] = f.geometry.coordinates;
  const k = `${Math.floor(x * 1000)}:${Math.floor(y * 1000)}`; // ~100 m cells
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push(f);
}
const nearest = (c) => {
  let best = null; let bd = Infinity;
  const cx = Math.floor(c[0] * 1000); const cy = Math.floor(c[1] * 1000);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    for (const f of grid.get(`${cx + dx}:${cy + dy}`) || []) {
      // Approximate (blurred) positions can't be matched reliably.
      if (f.properties.visibility === 'approximate') continue;
      const d = metres(c, f.geometry.coordinates);
      if (d < bd) { bd = d; best = f; }
    }
  }
  return best && bd <= RADIUS ? { f: best, d: bd } : null;
};

// One official record per site: the closest one wins.
const match = new Map(); // feature → { rec, d }
for (const rec of records) {
  const n = nearest(rec.coords);
  if (!n) continue;
  const prev = match.get(n.f);
  if (!prev || n.d < prev.d) match.set(n.f, { rec, d: n.d });
}

// ---------- plan the changes ----------

const RENAME = { verified: 'confirmed', partial: 'documented', unverified: 'report' };
const stats = { matched: { nhle: 0, flanders: 0 }, reliability: {}, period: {}, periodExamples: [], matchExamples: [] };
const bump = (obj, k) => { obj[k] = (obj[k] || 0) + 1; };

for (const f of all) {
  const p = f.properties;
  const before = { reliability: p.reliability, period: p.period, period_source: p.period_source };
  const isOsm = p.origin === 'osm';

  // Undo what an earlier run did, so the result only depends on the current inputs.
  p.sources = (p.sources || []).filter((s) => !officialTitle(s));
  if ((p.period_source || '').startsWith('official:')) { p.period = 'unknown'; delete p.period_source; delete p.period_note; }

  const m = match.get(f);
  if (m) {
    stats.matched[m.rec.src]++;
    p.reliability = 'confirmed';
    p.sources.push({ title: m.rec.title, url: m.rec.url });
    if (m.rec.period) {
      p.period = m.rec.period;
      p.period_source = 'official:onroerend-erfgoed';
      p.period_note = `Inventaris Onroerend Erfgoed: ${m.rec.dating}`;
    }
    if (stats.matchExamples.length < 6) stats.matchExamples.push(`${p.name} (${p.place}) ↔ ${m.rec.name} — ${Math.round(m.d)} m`);
  } else if (isOsm) {
    p.reliability = 'probable';
  } else {
    p.reliability = RENAME[p.reliability] || p.reliability;
  }

  bump(stats.reliability, `${before.reliability} → ${p.reliability}`);
  if (before.period !== p.period) {
    const from = `${before.period}${before.period_source ? ` (${before.period_source})` : ''}`;
    bump(stats.period, `${from} → ${p.period}`);
    if (before.period !== 'unknown' && stats.periodExamples.length < 10) {
      stats.periodExamples.push(`${p.name} (${p.place}): ${from} → ${p.period} [${p.period_note}]`);
    }
  }
}

// ---------- report ----------

console.log(`Official records with a position: ${records.length} (Historic England ${records.filter((r) => r.src === 'nhle').length}, Flanders ${records.filter((r) => r.src === 'flanders').length})`);
console.log(`Matched to one of our sites within ${RADIUS} m: Historic England ${stats.matched.nhle}, Flanders ${stats.matched.flanders}`);
for (const e of stats.matchExamples) console.log(`  e.g. ${e}`);
console.log('\nReliability changes:');
for (const [k, n] of Object.entries(stats.reliability).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${n.toLocaleString('en')}`);
console.log('\nPeriod changes (from official Flemish datings):');
for (const [k, n] of Object.entries(stats.period).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${n}`);
console.log('\nCorrections of an existing period:');
for (const e of stats.periodExamples) console.log(`  ${e}`);

if (APPLY) {
  for (const { l, fc } of files) {
    let body;
    if (l.id === 'curated') {
      // Keep the hand-written layout: if only reliability labels changed, rename them in place.
      const text = readFileSync(join(ROOT, l.file), 'utf8');
      const onlyRenames = !fc.features.some((f) => match.has(f));
      body = onlyRenames
        ? text.replace(/"reliability": "(verified|partial|unverified)"/g, (_, v) => `"reliability": "${RENAME[v]}"`)
        : JSON.stringify(fc, null, 2) + '\n';
    } else {
      body = '{"type":"FeatureCollection","features":[\n' + fc.features.map((f) => JSON.stringify(f)).join(',\n') + '\n]}\n';
    }
    writeFileSync(join(ROOT, l.file), body);
  }
  console.log(`\nApplied to ${files.length} files.`);
} else {
  console.log('\nDry run: nothing was changed. Add --apply to write.');
}
