// Construit data/series.json : une note S / A / B / C par extension, pour la page « Séries » de l'application.
// Calculée chaque jour à partir des données publiques de Cardmarket (catalogue et guide de prix), sans avis personnel :
//   - cote : prix moyen de vente d'un booster de l'extension ;
//   - cartes phares : valeur des 10 cartes les plus chères de l'extension (moyenne des ventes sur 30 jours) ;
//   - hausse récente : évolution du prix du booster et du display (jour / médiane des 30 derniers jours, relue dans
//     data/scelle.json) et des 10 cartes phares (moyenne 7 jours / moyenne 30 jours).
// Chaque critère est classé de 0 à 100 parmi les extensions de la même époque ; la note est la moyenne des trois rangs.
// Extensions internationales (anglais, français… : même fiche Cardmarket) ayant un booster à l'unité et au moins 50 cartes.
// Lancé chaque jour par GitHub Actions, après le catalogue du scellé.

import fs from 'node:fs';
import path from 'node:path';
import { fetchJson } from './net.js';
import { downloadPriceGuide } from './build-sealed.js';

const CM = 'https://downloads.s3.cardmarket.com/productCatalog';
const TCGDEX = 'https://api.tcgdex.net/v2';
const DATA = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data');
const OUT = path.join(DATA, 'series.json');
const RULES = { minCards: 50, top: 10, refDays: 7 };
// Part des extensions dans chaque note, de la meilleure à la moins bonne
const TIERS = [['S', 0.1], ['A', 0.3], ['B', 0.65], ['C', 1]];
// Les extensions sont notées au sein de leur époque : un booster de 2004 coûte cher par sa rareté, pas par sa demande actuelle.
// Récentes : séries dont le scellé se trouve encore près de son prix de sortie.
// Trois époques : récentes (depuis 2020), intermédiaires (2011-2019), classiques (avant 2011)
const ERAS = ['recente', 'intermediaire', 'classique'];
const RECENT = ['Méga-Évolution', 'Écarlate et Violet', 'Épée et Bouclier'];
const MIDDLE = ['Noir & Blanc', 'XY', 'Soleil et Lune'];
// Série inconnue de TCGdex en français (extensions sorties seulement en anglais) : époque lue dans l'identifiant
const eraOf = (serie, id) => (RECENT.includes(serie) || /^(swsh|sv|me|cel25|30th)/.test(id) ? 'recente'
  : MIDDLE.includes(serie) || /^(bw|xy|g1|sm|det)/.test(id) ? 'intermediaire' : 'classique');
// Produits scellés affichés dans le détail d'une extension : ni cartons, ni mini-boosters, ni cartes code
const NOT_SHOWN = /\b(Case|Fun Pack|Code)\b|\(\d+ Cards?\)/i;

const median = (xs) => { const v = [...xs].sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const r2 = (n) => (n == null ? null : Math.round(n * 100) / 100);
// Booster d'extension à l'unité (ni sous blister, ni mini-booster, ni carte code, ni carton…)
const NOT_PACK = /\b(Sleeved|Fun Pack|Code|McDonald|Blister|Case|Jumbo|Collection|Series|Bundle|Box|Display|Tins?|Poster|Lot|Gym|Dollar)\b|\(\d+ Cards?\)/i;
const price = (g) => (g?.avg > 0 ? g.avg : g?.trend > 0 ? g.trend : null);
const cardPrice = (g) => (g?.avg30 > 0 ? g.avg30 : price(g));

async function main() {
  const [singles, nonsingles, guide, enSets, frSets, series] = await Promise.all([
    fetchJson(`${CM}/productList/products_singles_6.json`),
    fetchJson(`${CM}/productList/products_nonsingles_6.json`),
    downloadPriceGuide(),
    fetchJson(`${TCGDEX}/en/sets`),
    fetchJson(`${TCGDEX}/fr/sets`).catch(() => []),
    fetchJson(`${TCGDEX}/fr/series`).catch(() => []),
  ]);
  // Prix des jours précédents du scellé : médiane 30 jours déjà calculée dans data/scelle.json
  const sealed = new Map((readJson(path.join(DATA, 'scelle.json'), { products: [] }).products).map((p) => [p[0], { ref: p[9], days: p[10] ?? 0 }]));
  // Extension Cardmarket de chaque set TCGdex : correspondances déjà trouvées pour les cartes en décote, sinon par le nom du booster
  const cache = readJson(path.join(DATA, 'cartes-correspondances.json'), { sets: {} }).sets;
  const packs = nonsingles.products.filter((p) => p.categoryName === 'Pokémon Booster' && !NOT_PACK.test(p.name));
  const byExp = new Map();
  for (const p of nonsingles.products) byExp.set(p.idExpansion, [...(byExp.get(p.idExpansion) ?? []), p]);
  const cardsByExp = new Map();
  for (const p of singles.products) cardsByExp.set(p.idExpansion, [...(cardsByExp.get(p.idExpansion) ?? []), p]);
  // Série de chaque set (Écarlate et Violet, Épée et Bouclier…)
  const serieOf = new Map();
  for (const s of series) {
    const d = await fetchJson(`${TCGDEX}/fr/series/${encodeURIComponent(s.id)}`).catch(() => null);
    for (const x of d?.sets ?? []) serieOf.set(x.id, s.name);
  }
  const frName = new Map(frSets.map((s) => [s.id, s.name]));
  const names = readJson(path.join(DATA, 'noms-pokemon.json'), {});
  const frCard = (n) => n.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim().split(' ').map((w) => names[w] ?? w).join(' ').replace(/^Mega (\S+)/, (_, n) => `Méga-${names[n] ?? n}`);

  // 1er passage : booster au nom exact de l'extension (« Silver Tempest Booster ») ; 2e : correspondances déjà trouvées.
  // Ainsi l'extension principale passe avant ses sous-séries (Galerie de Dresseurs…) qui partagent sa fiche Cardmarket.
  const found = new Map();
  for (const s of enSets) {
    const pack = packs.find((p) => p.name.toLowerCase() === `${s.name} booster`.toLowerCase());
    if (pack && ![...found.values()].some((f) => f.idExpansion === pack.idExpansion)) found.set(s.id, pack);
  }
  for (const s of enSets) {
    const exp = cache[`en/${s.id}`];
    if (found.has(s.id) || typeof exp !== 'number' || [...found.values()].some((f) => f.idExpansion === exp)) continue;
    const pack = (byExp.get(exp) ?? []).filter((p) => packs.includes(p)).sort((a, b) => a.name.length - b.name.length)[0];
    if (pack) found.set(s.id, pack);
  }
  const rows = [];
  for (const [order, s] of enSets.entries()) {
    const pack = found.get(s.id);
    if (!pack) continue;
    const exp = pack.idExpansion;
    const cards = cardsByExp.get(exp) ?? [];
    const bp = price(guide.get(pack.idProduct));
    if (!bp || cards.length < RULES.minCards) continue;
    const box = (byExp.get(exp) ?? []).filter((p) => p.categoryName === 'Pokémon Display' && /Booster Box$/i.test(p.name) && !/Case|Half|Mini/i.test(p.name))
      .sort((a, b) => a.name.length - b.name.length)[0];
    // Display : prix gardé s'il est plausible (entre 10 et 60 boosters ; le guide a parfois des ventes aberrantes)
    let dp = box ? price(guide.get(box.idProduct)) : null;
    if (dp && (dp < bp * 10 || dp > bp * 60)) dp = null;
    // Cartes phares : les 10 plus chères
    const top = cards.map((c) => ({ c, g: guide.get(c.idProduct) })).map((x) => ({ ...x, v: cardPrice(x.g) })).filter((x) => x.v > 0)
      .sort((a, b) => b.v - a.v).slice(0, RULES.top);
    const topValue = top.reduce((t, x) => t + x.v, 0);
    // Hausse récente : évolution du scellé et des cartes phares.
    // Scellé : comptée seulement si le prix moyen et la tendance Cardmarket vont dans le même sens, et pour le plus petit
    // des deux écarts (sur l'ancien, une seule vente chère fait bondir le prix moyen sans que la tendance suive)
    const moves = [];
    for (const [p, v] of [[pack, bp], [box, dp]]) {
      const h = p && sealed.get(p.idProduct), t = p && guide.get(p.idProduct)?.trend;
      if (!(v && t > 0 && h?.ref > 0 && h.days >= RULES.refDays)) continue;
      const a = v / h.ref - 1, b = t / h.ref - 1;
      // Sens opposés, ou prix inchangé (souvent : aucune vente récente) : pas d'information, le produit est ignoré
      if (a * b > 0) moves.push(Math.sign(a) * Math.min(Math.abs(a), Math.abs(b)));
    }
    // Cartes phares : évolution médiane (une carte isolée qui s'envole sur quelques ventes ne fausse pas le résultat)
    const both = top.filter((x) => x.g?.avg7 > 0 && x.g?.avg30 > 0).map((x) => x.g.avg7 / x.g.avg30 - 1).sort((a, b) => a - b);
    if (both.length >= 3) { const m = both.length >> 1; moves.push(both.length % 2 ? both[m] : (both[m - 1] + both[m]) / 2); }
    rows.push({
      id: s.id, name: frName.get(s.id) ?? s.name, serie: serieOf.get(s.id) ?? '', order,
      era: eraOf(serieOf.get(s.id), s.id),
      // Produits scellés de l'extension (fiche Cardmarket), du moins cher au plus cher : prix et nom lus dans data/scelle.json
      products: (byExp.get(exp) ?? []).filter((p) => !NOT_SHOWN.test(p.name) && price(guide.get(p.idProduct)))
        .sort((a, b) => price(guide.get(a.idProduct)) - price(guide.get(b.idProduct))).map((p) => p.idProduct),
      booster: { id: pack.idProduct, price: r2(bp), ref: r2(sealed.get(pack.idProduct)?.ref ?? null) },
      display: dp ? { id: box.idProduct, price: r2(dp), ref: r2(sealed.get(box.idProduct)?.ref ?? null) } : null,
      cards: cards.length, topValue: r2(topValue),
      // 3 cartes phares de noms différents (une même carte a souvent plusieurs versions : illustration spéciale, gold…)
      top: top.map((x) => [frCard(x.c.name), r2(x.v)]).filter(([n], k, a) => a.findIndex(([m]) => m === n) === k).slice(0, 3),
      // Médiane des évolutions disponibles (booster, display, cartes phares)
      trend: moves.length ? r2(median(moves) * 100) : null,
    });
  }

  // Rang de 0 à 100 de chaque critère au sein de l'époque ; une dynamique inconnue compte pour 50 (neutre)
  for (const era of ERAS) score(rows.filter((r) => r.era === era));
  rows.sort((a, b) => ERAS.indexOf(a.era) - ERAS.indexOf(b.era) || b.score - a.score || b.topValue - a.topValue);

  fs.writeFileSync(OUT, JSON.stringify({ updated: singles.createdAt, tiers: TIERS, sets: rows }));
  for (const era of ERAS) {
    const list = rows.filter((r) => r.era === era);
    console.log(`Époque ${era} : ${list.length} extensions notées (${TIERS.map(([t]) => `${t} : ${list.filter((r) => r.tier === t).length}`).join(', ')}), dont ${list.filter((r) => r.trend != null).length} avec une hausse récente.`);
  }
}

function score(rows) {
  const rank = (key) => {
    const vals = rows.map((r) => key(r)).filter((v) => v != null).sort((a, b) => a - b);
    return (r) => {
      const v = key(r);
      if (v == null || vals.length < 2) return 50;
      const below = vals.filter((x) => x < v).length, same = vals.filter((x) => x === v).length;
      return ((below + (same - 1) / 2) / (vals.length - 1)) * 100;
    };
  };
  const rCote = rank((r) => r.booster.price), rTop = rank((r) => r.topValue), rTrend = rank((r) => r.trend);
  for (const r of rows) {
    r.ranks = [Math.round(rCote(r)), Math.round(rTop(r)), Math.round(rTrend(r))];
    // Avant 2020, trop peu de ventes pour que la hausse récente soit fiable : affichée, mais hors de la note
    r.score = Math.round(r.era === 'recente' ? (r.ranks[0] + r.ranks[1] + r.ranks[2]) / 3 : (r.ranks[0] + r.ranks[1]) / 2);
  }
  rows.sort((a, b) => b.score - a.score || b.topValue - a.topValue);
  rows.forEach((r, k) => { r.tier = TIERS.find(([, share]) => k < Math.ceil(rows.length * share))[0]; });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
