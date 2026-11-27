#!/usr/bin/env node
// Writes data/sources.json: the numbers shown on the "Fonti" page (fonti.html).
// Run it last, after any import or data tool:
//   import-osm → import-official → infer-periods → apply-official → source-stats
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIndex } from './lib/cells.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const layers = readIndex(ROOT).layers;

const count = (m, k, n = 1) => { m[k] = (m[k] || 0) + n; };
const stats = {
  generated: new Date().toISOString().slice(0, 10),
  total: 0,
  reliability: {},
  periods: { documented: 0, wikidata: 0, official: 0, inferred: 0, unknown: 0 },
  inferredRules: {},
  origin: {},
  countries: {},       // cc → { osm, official, updated }
  registers: {
    nhle: { confirmed: 0, added: 0, periods: 0 },
    flanders: { confirmed: 0, added: 0, periods: 0 },
  },
  visibility: {},
};

for (const l of layers) {
  const fc = JSON.parse(readFileSync(join(ROOT, l.file), 'utf8'));
  for (const f of fc.features) {
    const p = f.properties;
    stats.total++;
    count(stats.reliability, p.reliability);
    count(stats.visibility, p.visibility);
    count(stats.origin, p.origin || 'curated');
    const src = p.period_source || '';
    if (p.period === 'unknown') stats.periods.unknown++;
    else if (src === 'wikidata') stats.periods.wikidata++;
    else if (src.startsWith('official:')) stats.periods.official++;
    else if (src.startsWith('inferred:')) { stats.periods.inferred++; count(stats.inferredRules, src.slice(9)); }
    else stats.periods.documented++;

    if (p.origin === 'osm' || p.origin === 'official') {
      const c = (stats.countries[p.country] ||= { osm: 0, official: 0, updated: null });
      c[p.origin]++;
      if (p.origin === 'osm' && l.updated && (!c.updated || l.updated > c.updated)) c.updated = l.updated;
    }
    const titles = (p.sources || []).map((s) => s.title || '');
    const reg = titles.some((t) => t.startsWith('Historic England – ')) ? 'nhle'
      : titles.some((t) => t.startsWith('Onroerend Erfgoed – ')) ? 'flanders' : null;
    if (reg && p.reliability === 'confirmed') {
      stats.registers[reg].confirmed++;
      if (p.origin === 'official') stats.registers[reg].added++;
      if (reg === 'flanders' && src === 'official:onroerend-erfgoed') stats.registers[reg].periods++;
    }
  }
}
stats.countryCount = Object.keys(stats.countries).filter((c) => stats.countries[c].osm).length;

writeFileSync(join(ROOT, 'data/sources.json'), JSON.stringify(stats, null, 2) + '\n');
console.log(`data/sources.json: ${stats.total.toLocaleString('en')} sites, ${stats.countryCount} countries`);
console.log('reliability', stats.reliability);
console.log('periods', stats.periods);
console.log('registers', stats.registers);
