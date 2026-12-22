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
// (McDonald's 2017 : logo aux arches, sans le thème d'une année comme « Match Battle » en 2022)
const mcdLogo = ptcg.find((p) => p.id === 'mcd17')?.images?.logo;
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
  const serie = (await fetchJson(`${TCGDEX}/en/sets/${encodeURIComponent(s.id)}`).catch(() => null))?.serie?.id
    ?? (await fetchJson(`${TCGDEX}/fr/sets/${encodeURIComponent(s.id)}`).catch(() => null))?.serie?.id;
  // Kits du dresseur (série « tk » sans logo) : logo de leur époque, lu dans l'identifiant (tk-sm-r : Soleil et Lune)
  const tkEra = { dp: 'dp', hs: 'hgss', bw: 'bw', xy: 'xy', sm: 'sm' }[/^tk-([a-z]+)-/.exec(s.id)?.[1]];
  const fallback = serie === 'mc' ? mcdLogo : serieLogo.get(serie) ?? serieLogo.get(tkEra);
  if (fallback) logos[s.id] = fallback;
  else missing.push(`${s.id} (${name})`);
}

// Sets présents seulement en anglais (ex. Arceus, pl4) : logo anglais TCGdex, sinon pokemontcg.io par le nom
for (const e of en) {
  if (logos[e.id]) continue;
  if (e.logo) { logos[e.id] = `${e.logo}.webp`; continue; }
  const hit = ptcg.find((p) => same(p.name, e.name));
  if (hit?.images?.logo) logos[e.id] = hit.images.logo;
}

// Logo de secours de pokemontcg.io pour les sets déjà couverts par TCGdex (certains logos TCGdex annoncés
// n'existent pas sur leur serveur, ex. Nuit Noire) : ajouté après une espace, essayé si le premier échoue
for (const s of fr) {
  const name = enById.get(s.id)?.name;
  const hit = name && ptcg.find((p) => same(p.name, name));
  if (logos[s.id] && hit?.images?.logo && !logos[s.id].includes(hit.images.logo)) logos[s.id] += ` ${hit.images.logo}`;
}

// Sets japonais : TCGdex n'a aucun logo japonais. On affiche celui du set international équivalent
// (même contenu de base ; le logo japonais lui-même diffère).
const JA_EQUIV = {
  SV1S: 'sv01', SV1V: 'sv01', SV2P: 'sv02', SV2D: 'sv02', SV3: 'sv03', SV2a: 'sv03.5', SV4K: 'sv04', SV4M: 'sv04',
  SV4a: 'sv04.5', SV5K: 'sv05', SV5M: 'sv05', SV6: 'sv06', SV6a: 'sv06.5', SV7: 'sv07', SV8: 'sv08', SV8a: 'sv08.5',
  SV9: 'sv09', SV10: 'sv10', SV11B: 'sv10.5b', SV11W: 'sv10.5w', 'SV-P': 'svp',
  M1L: 'me01', M1S: 'me01', M2: 'me02', M2a: 'me02.5', M3: 'me03', M4: 'me04', M5: 'me05', M6: 'me06', M6a: '30th', 'M-P': 'mep',
};
for (const [ja, intl] of Object.entries(JA_EQUIV)) if (!logos[ja] && logos[intl]) logos[ja] = logos[intl];

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(logos, null, 0).replace(/,"/g, ',\n"') + '\n');
console.log(`${Object.keys(logos).length} logos sur ${fr.length} sets.${missing.length ? ` Sans logo : ${missing.join(', ')}` : ''}`);
