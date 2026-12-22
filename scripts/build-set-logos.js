// Construit data/set-logos.json : le logo de chaque set TCGdex, pour l'onglet Sets.
// TCGdex n'a pas de logo pour les sets récents (ex. 30ᵉ Anniversaire) : on prend alors
// le logo anglais de TCGdex, puis celui de la base publique pokemontcg.io
// (github.com/PokemonTCG/pokemon-tcg-data), reconnu par le nom anglais ou, à défaut,
// par la date de sortie et la ressemblance du nom.
// Lancé chaque jour par GitHub Actions, avec le catalogue du scellé.

import fs from 'node:fs';
import path from 'node:path';
import { fetchJson } from './net.js';

const TCGDEX = 'https://api.tcgdex.net/v2';
const PTCG = 'https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master/sets/en.json';
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'set-logos.json');

// Sets dont le nom diffère trop entre les deux bases
const PTCG_ID = { svp: 'svp' };

const words = (s) => new Set(String(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
  .filter((w) => w && !['the', 'and', 'pokemon', 'pokémon', 'tcg'].includes(w)));
const same = (a, b) => [...words(a)].sort().join(' ') === [...words(b)].sort().join(' ');
function jaccard(a, b) {
  const x = words(a), y = words(b);
  const inter = [...x].filter((w) => y.has(w)).length;
  return inter / (new Set([...x, ...y]).size || 1);
}

const [fr, en, ptcg, series] = await Promise.all([fetchJson(`${TCGDEX}/fr/sets`), fetchJson(`${TCGDEX}/en/sets`), fetchJson(PTCG), fetchJson(`${TCGDEX}/fr/series`)]);
// Secours : logo McDonald's le plus récent de pokemontcg.io, puis logo de la série TCGdex (ex. Méga-Évolution pour les promos MEP)
const mcdLogo = ptcg.filter((p) => /^mcd\d+$/.test(p.id) && p.images?.logo).sort((a, b) => b.releaseDate.localeCompare(a.releaseDate))[0]?.images.logo;
const serieLogo = new Map(series.filter((x) => x.logo).map((x) => [x.id, `${x.logo}.webp`]));
const enById = new Map(en.map((s) => [s.id, s]));
const logos = {};
const missing = [];
for (const s of fr) {
  const e = enById.get(s.id);
  if (s.logo) { logos[s.id] = `${s.logo}.webp`; continue; }
  if (e?.logo) { logos[s.id] = `${e.logo}.webp`; continue; }
  const name = e?.name ?? s.name;
  let hit = ptcg.find((p) => p.id === PTCG_ID[s.id]) ?? ptcg.find((p) => same(p.name, name));
  if (!hit) {
    // Même date de sortie et nom ressemblant (ex. « 30th Classic Collection » / « 30th Celebration: Classic Collection »)
    const detail = await fetchJson(`${TCGDEX}/en/sets/${encodeURIComponent(s.id)}`).catch(() => null);
    const date = detail?.releaseDate?.replace(/-/g, '/');
    const best = ptcg.filter((p) => date && p.releaseDate === date)
      .map((p) => ({ p, score: jaccard(p.name, name) })).sort((a, b) => b.score - a.score)[0];
    if (best && best.score >= 0.4) hit = best.p;
  }
  if (hit?.images?.logo) { logos[s.id] = hit.images.logo; continue; }
  const serie = (await fetchJson(`${TCGDEX}/en/sets/${encodeURIComponent(s.id)}`).catch(() => null))?.serie?.id;
  const fallback = serie === 'mc' ? mcdLogo : serieLogo.get(serie);
  if (fallback) logos[s.id] = fallback;
  else missing.push(`${s.id} (${name})`);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(logos, null, 0).replace(/,"/g, ',\n"') + '\n');
console.log(`${Object.keys(logos).length} logos sur ${fr.length} sets.${missing.length ? ` Sans logo : ${missing.join(', ')}` : ''}`);
