// Fills the numbers on fonti.html from data/sources.json (tools/source-stats.mjs).
const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('it-IT') : n);
const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);

let regionNames = null;
try { regionNames = new Intl.DisplayNames(['it'], { type: 'region' }); } catch { /* old browser */ }
const countryName = (cc) => { try { return regionNames?.of(cc) || cc; } catch { return cc; } };

async function main() {
  const res = await fetch('data/sources.json');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const s = await res.json();
  for (const el of document.querySelectorAll('[data-stat]')) {
    const v = get(s, el.dataset.stat);
    el.textContent = el.dataset.stat === 'generated'
      ? new Date(v).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })
      : fmt(v ?? 0);
  }
  const list = Object.entries(s.countries)
    .filter(([, c]) => c.osm)
    .map(([cc, c]) => ({ name: countryName(cc), n: c.osm + c.official, updated: c.updated }))
    .sort((a, b) => a.name.localeCompare(b.name, 'it'))
    .map((c) => `${c.name} ${fmt(c.n)}${c.updated ? ` (${new Date(c.updated).toLocaleDateString('it-IT')})` : ''}`);
  document.querySelector('#countries').textContent = list.join(' · ') + '.';
}

main().catch((err) => {
  console.error(err);
  for (const el of document.querySelectorAll('[data-stat]')) el.textContent = '–';
  document.querySelector('#countries').textContent = 'dati non disponibili offline.';
});
