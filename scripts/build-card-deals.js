// Construit data/cartes-decotes.json : les cartes Pokémon (tout le marché Cardmarket) dont la moyenne des ventes
// sur 7 jours est nettement sous celle sur 30 jours. Utilisé par la page « Opportunités d'achat » de l'application.
// Sources publiques et gratuites : catalogue et guide de prix Cardmarket (une mise à jour par jour), TCGdex pour
// l'extension, le numéro et l'image de chaque carte retenue.
//
// Langues : seules les cartes des extensions internationales (anglais, français et autres langues européennes, qui partagent
// la même fiche Cardmarket) et japonaises sont gardées ; les extensions chinoises, coréennes… (absentes de TCGdex) sont écartées.
// États : le guide gratuit de Cardmarket mélange tous les états, sans prix par état. Pour approcher l'Excellent / Near Mint,
// on écarte les cartes dont l'offre la moins chère est très en dessous de la moyenne (signe d'exemplaires abîmés en vente),
// et les baisses de plus de 60 % (presque toujours un mélange d'états).

import fs from 'node:fs';
import path from 'node:path';
import { fetchJson } from './net.js';
import { downloadPriceGuide } from './build-sealed.js';

const CM = 'https://downloads.s3.cardmarket.com/productCatalog';
const TCGDEX = 'https://api.tcgdex.net/v2';
const DATA = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data');
const OUT = path.join(DATA, 'cartes-decotes.json');
// Correspondances déjà trouvées (extension Cardmarket <-> set TCGdex, carte Cardmarket <-> carte TCGdex), gardées d'un jour à l'autre
const CACHE = path.join(DATA, 'cartes-correspondances.json');

// Corrections à la main, vérifiées sur la fiche Cardmarket :
// cartes d'une autre langue rangées dans une extension japonaise (Cardmarket y mêle des promos coréennes)
const EXCLUDE = new Set([824122 /* Métamorph SV-P 173, coréen */]);
// photos absentes de TCGdex et de TCGplayer, prises sur la fiche Cardmarket : data/img/cartes/<idProduct>.jpg
const LOCAL_IMG = new Set([567901 /* Cryptéro BW8s 057 */]);
const RULES = { min: 0.15, max: 0.6, priceMin: 30, lowMin: 0.4, keep: 80, lookupBudget: 3000 };

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const strip = (name) => name.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim().toLowerCase();

let budget = RULES.lookupBudget;
async function tcgdex(lang, kind, id) {
  if (budget-- <= 0) throw new Error('budget');
  return fetchJson(`${TCGDEX}/${lang}/${kind}/${encodeURIComponent(id)}`, undefined).catch((e) => {
    if (/budget/.test(e.message)) throw e;
    return null;
  });
}
async function pool(list, n, fn) {
  const queue = [...list];
  await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await fn(queue.shift()); }));
}

async function main() {
  const [catalog, guide] = await Promise.all([
    fetchJson(`${CM}/productList/products_singles_6.json`),
    downloadPriceGuide(),
  ]);
  const cache = readJson(CACHE, { sets: {}, cards: {} });
  // cache.sets : « lang/setId » -> idExpansion Cardmarket (ou null) ; cache.cards : idProduct -> [lang, id TCGdex, set, numéro, image]

  // 1. Décotes : moyenne 7 jours sous la moyenne 30 jours, confirmée par la vente d'hier et la tendance, avec une offre en vente
  const deals = [];
  for (const p of catalog.products) {
    const g = guide.get(p.idProduct);
    const { avg1, avg7, avg30, trend, low } = g ?? {};
    if (!(avg1 > 0 && avg7 > 0 && avg30 >= RULES.priceMin && trend > 0 && low >= avg30 * RULES.lowMin)) continue;
    const drop = 1 - avg7 / avg30;
    if (drop < RULES.min || drop > RULES.max) continue; // au-delà de 60 %, presque toujours un mélange d'états ou une erreur
    if (trend > avg30 * (1 - RULES.min) || trend < avg7 * 0.6 || avg1 > avg30 * (1 - RULES.min)) continue;
    deals.push({ p, drop, avg1, avg7, avg30, trend, low });
  }
  deals.sort((a, b) => b.drop - a.drop);

  // 2. Extension de chaque carte : on relie les extensions Cardmarket aux sets TCGdex (anglais et japonais)
  // grâce à l'idProduct de la première carte de chaque set.
  // Un set sans correspondance (prix pas encore publiés chez TCGdex) est retenté au bout de 7 jours
  const today = new Date().toISOString().slice(0, 10);
  const retry = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const byExp = new Map();
  for (const [key, exp] of Object.entries(cache.sets)) {
    if (typeof exp === 'number') byExp.set(exp, key);
    else if (!exp || exp < retry) delete cache.sets[key];
  }
  for (const [exp, key] of Object.entries(cache.tp ?? {})) if (key.includes('/')) byExp.set(Number(exp), key);
  const wanted = new Set(deals.map((d) => d.p.idExpansion).filter((e) => !byExp.has(e)));
  const setDetails = new Map();
  if (wanted.size) {
    const lists = await Promise.all(['en', 'ja'].map((l) => fetchJson(`${TCGDEX}/${l}/sets`).then((s) => s.map((x) => ({ ...x, lang: l }))).catch(() => [])));
    // Les sets les plus récents d'abord (fin de liste TCGdex) : ce sont eux que les nouvelles cartes concernent
    const todo = lists.flatMap((l) => [...l].reverse()).filter((s) => !(`${s.lang}/${s.id}` in cache.sets));
    try {
      await pool(todo, 6, async (s) => {
        if (![...wanted].some((e) => !byExp.has(e))) return;
        const set = await tcgdex(s.lang, 'sets', s.id);
        if (!set) return;
        setDetails.set(`${s.lang}/${s.id}`, set);
        let exp = null;
        // Quelques cartes réparties dans le set : les premières n'ont pas toujours de prix (Gym Heroes, promos…)
        const cs = set.cards ?? [];
        const sample = [...new Set([0, 1, 2, 5, 10, 20, 40, 60].filter((n) => n < cs.length))].map((n) => cs[n]);
        for (const c of sample) {
          const card = await tcgdex(s.lang, 'cards', c.id);
          const id = card?.pricing?.cardmarket?.idProduct;
          const prod = id && catalog.products.find((x) => x.idProduct === id);
          if (prod) { exp = prod.idExpansion; break; }
        }
        cache.sets[`${s.lang}/${s.id}`] = exp ?? today;
        if (exp != null && !byExp.has(exp)) byExp.set(exp, `${s.lang}/${s.id}`);
      });
    } catch (e) { if (!/budget/.test(e.message)) throw e; }
  }

  // 2 bis. Extensions sans correspondance TCGdex : comparaison de leur contenu (noms des cartes) avec les séries TCGplayer.
  // - série japonaise TCGplayer nettement plus proche que toute série anglaise, et extension Cardmarket créée avant mi-2023
  //   (après, les séries chinoises reprennent le contenu des séries japonaises) -> japonaise ;
  // - série anglaise d'avant 2004 : extension d'origine du catalogue -> anglaise ; ajoutée depuis 2021 -> autre langue
  //   du même contenu, en pratique l'édition japonaise du vintage (déduction, signalée comme telle dans le nom de l'extension).
  try { await tcgplayerMapping(catalog, deals, byExp, cache, today, retry); } catch (e) { console.log(`Séries TCGplayer indisponibles : ${e.message}`); }

  // Seules les cartes d'extensions anglaises (internationales) ou japonaises reliées sont gardées
  const inLang = deals.filter((d) => byExp.has(d.p.idExpansion) && !EXCLUDE.has(d.p.idProduct));
  const kept = inLang.slice(0, RULES.keep);

  // 3. Carte TCGdex correspondante (numéro, image) : par le nom dans le set anglais, sinon carte par carte (japonais)
  const getSet = async (key) => {
    if (!setDetails.has(key)) {
      const [l, id] = key.split('/');
      setDetails.set(key, id.startsWith('tp-') ? await tcgplayerSet(id, cache) : await tcgdex(l, 'sets', id));
    }
    return setDetails.get(key);
  };
  try {
    for (const d of kept) {
      const pid = d.p.idProduct;
      if (cache.cards[pid] || !byExp.has(d.p.idExpansion)) continue;
      const key = byExp.get(d.p.idExpansion), [lang, setId] = key.split('/');
      const set = await getSet(key);
      if (!set?.cards) continue;
      if (setId.startsWith('tp-')) {
        // Série TCGplayer : carte retenue seulement si son nom est unique dans la série (pas d'identifiant commun pour vérifier)
        const same = set.cards.filter((c) => c.name === strip(d.p.name));
        if (same.length === 1) cache.cards[pid] = [lang, null, set.name, same[0].localId, same[0].image];
        continue;
      }
      const byName = set.cards.filter((c) => c.name?.toLowerCase() === strip(d.p.name));
      const candidates = lang === 'en' ? byName : set.cards;
      for (const c of candidates) {
        const card = await tcgdex(lang, 'cards', c.id);
        if (card?.pricing?.cardmarket?.idProduct === pid) {
          cache.cards[pid] = [lang, c.id, set.name, c.localId, c.image ?? null];
          break;
        }
      }
    }
  } catch (e) { if (!/budget/.test(e.message)) throw e; }

  // Sets reliés mais carte introuvable : au moins le nom de l'extension
  const setName = async (exp) => (byExp.has(exp) ? (await getSet(byExp.get(exp)).catch(() => null))?.name ?? null : null);
  // 4. Photo manquante (TCGdex sans image, ou carte non retrouvée) : la carte TCGplayer de la même série,
  // par son numéro, à défaut par son nom ; entre plusieurs cartes du même nom, celle dont le prix est le plus proche.
  cache.img ??= {};
  for (const [k, v] of Object.entries(cache.img)) if (v.startsWith('20') && v < retry) delete cache.img[k];
  let groupLists = null;
  const groupFor = async (key, setNameValue) => {
    const [lang, id] = key.split('/');
    if (id.startsWith('tp-')) { const [, cat, g] = id.split('-'); return { cat, g }; }
    groupLists ??= { 3: await tpGroupList(3).catch(() => []), 85: await tpGroupList(85).catch(() => []) };
    const norm = (x) => String(x ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    if (lang === 'ja') {
      // Séries japonaises TCGplayer : « SV2a: Pokemon Card 151 » -> code de série TCGdex « SV2a »
      // (ou « SV-P Promotional Cards » pour les promos « SV-P »)
      const code = id.toLowerCase();
      const g = groupLists[85].find((x) => x.name.split(':')[0].trim().toLowerCase() === code)
        ?? groupLists[85].find((x) => x.name.toLowerCase().startsWith(`${code} `));
      return g && { cat: 85, g: g.groupId };
    }
    // Noms de séries TCGdex -> TCGplayer : « 151 » = « SV: Scarlet & Violet 151 », « XY Black Star Promos » = « XY Promos »…
    const PROMOS = { 'xy black star promos': 'xy promos', 'sm black star promos': 'sm promos', 'swsh black star promos': 'swsh sword shield promo cards',
      'svp black star promos': 'sv scarlet violet promo cards', 'mep black star promos': 'me mega evolution promo', 'bw black star promos': 'black and white promos',
      'hgss black star promos': 'hgss promos', 'dp black star promos': 'diamond and pearl promos', 'wizards black star promos': 'wotc promo' };
    const n = PROMOS[norm(setNameValue)] ?? norm(setNameValue);
    const tests = [(x) => norm(x.name) === n, (x) => norm(x.name.split(':').slice(1).join(':')) === n, (x) => norm(x.name).endsWith(` ${n}`)];
    for (const t of tests) {
      const gs = groupLists[3].filter(t);
      // Celebrations : la série et sa « Classic Collection » sont deux séries TCGplayer
      if (gs.length) return { cat: 3, g: gs[0].groupId, more: groupLists[3].filter((x) => norm(x.name).startsWith(`${norm(gs[0].name)} `)).map((x) => x.groupId) };
    }
    return null;
  };
  const groupCards = new Map(), groupPrices = new Map();
  for (const d of kept) {
    const pid = d.p.idProduct, c = cache.cards[pid];
    if (c?.[4] || cache.img[pid] || !byExp.has(d.p.idExpansion)) continue;
    try {
      const key = byExp.get(d.p.idExpansion);
      const grp = await groupFor(key, c?.[2] ?? (await getSet(key).catch(() => null))?.name);
      if (!grp) { cache.img[pid] = today; continue; }
      const gk = `${grp.cat}/${grp.g}`;
      if (!groupCards.has(gk)) {
        const all = await Promise.all([grp.g, ...(grp.more ?? [])].map((g) => tpCards(grp.cat, g).then((cs) => cs.map((x) => ({ ...x, g }))).catch(() => [])));
        groupCards.set(gk, all.flat());
      }
      const cards = groupCards.get(gk);
      const numOf = (x) => String(x ?? '').split('/')[0].replace(/^0+(?=\d)/, '').toLowerCase();
      const same = (x) => x.name.replace(/\s+/g, '') === strip(d.p.name).replace(/\s+/g, ''); // « MRayquaza EX » = « M Rayquaza EX »
      let cand = c?.[3] ? cards.filter((x) => numOf(x.localId) === numOf(c[3]) && same(x)) : [];
      if (!cand.length && c?.[3]) cand = cards.filter((x) => numOf(x.localId) === numOf(c[3]));
      if (!cand.length) cand = cards.filter(same);
      if (cand.length > 1) {
        if (!groupPrices.has(gk)) {
          const pr = (await Promise.all([grp.g, ...(grp.more ?? [])].map((g) => fetchJson(`${TCGCSV}/${grp.cat}/${g}/prices`, UA).then((x) => x.results).catch(() => [])))).flat();
          const m = new Map();
          for (const x of pr) if (x.marketPrice > 0) m.set(x.productId, Math.max(m.get(x.productId) ?? 0, x.marketPrice));
          groupPrices.set(gk, m);
        }
        const m = groupPrices.get(gk), target = d.avg30 * 1.07; // prix TCGplayer en dollars
        cand = cand.filter((x) => m.has(x.id)).sort((a, b) => Math.abs(Math.log(m.get(a.id) / target)) - Math.abs(Math.log(m.get(b.id) / target)));
      }
      const hit = cand[0];
      cache.img[pid] = hit ? `https://tcgplayer-cdn.tcgplayer.com/product/${hit.id}_in_400x400.jpg` : today;
    } catch { cache.img[pid] = today; }
  }

  const rows = [];
  for (const d of kept) {
    const c = cache.cards[d.p.idProduct];
    const img = (LOCAL_IMG.has(d.p.idProduct) ? `data/img/cartes/${d.p.idProduct}.jpg` : null) ?? c?.[4] ?? (cache.img[d.p.idProduct]?.startsWith('http') ? cache.img[d.p.idProduct] : null);
    const r2 = (v) => Math.round(v * 100) / 100;
    // [idProduct, nom Cardmarket, langue (en/ja/null), extension, numéro, image TCGdex, moy. 1 j, moy. 7 j, moy. 30 j, tendance, plus bas]
    rows.push([d.p.idProduct, d.p.name, c?.[0] ?? byExp.get(d.p.idExpansion)?.split('/')[0] ?? null,
      c?.[2] ?? await setName(d.p.idExpansion).catch(() => null), c?.[3] ?? null, img,
      r2(d.avg1), r2(d.avg7), r2(d.avg30), r2(d.trend), r2(d.low)]);
  }
  fs.writeFileSync(OUT, JSON.stringify({ updated: catalog.createdAt, total: inLang.length, rules: RULES, cards: rows }));
  fs.writeFileSync(CACHE, JSON.stringify(cache));
  console.log(`Cartes en décote : ${deals.length}, dont ${inLang.length} anglaises ou japonaises (${rows.length} gardées), ${rows.filter((r) => r[5]).length} avec image, ${rows.filter((r) => r[3]).length} avec extension ; requêtes TCGdex restantes : ${Math.max(budget, 0)}.`);
}

// --- Séries TCGplayer (tcgcsv.com) -----------------------------------------------------------------------------------
const TCGCSV = 'https://tcgcsv.com/tcgplayer';
const UA = { headers: { 'User-Agent': 'collection-pokemon' } };
const tpName = (s) => s.replace(/\s*\[[^\]]*\]/g, '').replace(/\s*\([^)]*\)/g, '').replace(/\s+-\s*\S*\d\S*$/, '').replace(/’/g, "'").trim().toLowerCase();
const cmName = (s) => tpName(s);
const tpGroups = {};
async function tpGroupList(cat) {
  tpGroups[cat] ??= fetchJson(`${TCGCSV}/${cat}/groups`, UA).then((d) => d.results);
  return tpGroups[cat];
}
async function tpCards(cat, groupId) {
  const d = await fetchJson(`${TCGCSV}/${cat}/${groupId}/products`, UA);
  return d.results.flatMap((p) => {
    const num = (p.extendedData ?? []).find((e) => e.name === 'Number')?.value;
    return num ? [{ id: p.productId, name: tpName(p.name), localId: num, image: p.imageUrl ? p.imageUrl.replace(/_200w\.jpg$/, '_in_400x400.jpg') : null }] : [];
  });
}
async function tcgplayerSet(id, cache) {
  const [, cat, groupId] = id.split('-');
  const cards = await tpCards(cat, groupId).catch(() => null);
  return cards && { name: cache.tpNames?.[id] ?? '', cards };
}
async function tcgplayerMapping(catalog, deals, byExp, cache, today, retry) {
  cache.tp ??= {};
  cache.tpNames ??= {};
  for (const [exp, v] of Object.entries(cache.tp)) if (typeof v === 'string' && v < retry) delete cache.tp[exp];
  const todo = new Set(deals.map((d) => d.p.idExpansion).filter((e) => !byExp.has(e) && !(e in cache.tp)));
  if (!todo.size) return;
  const byExpCards = new Map();
  for (const p of catalog.products) if (todo.has(p.idExpansion)) byExpCards.set(p.idExpansion, [...(byExpCards.get(p.idExpansion) ?? []), p]);
  // Toutes les séries TCGplayer anglaises (3) et japonaises (85) avec le nom de leurs cartes
  const groups = [];
  for (const cat of [3, 85]) {
    const list = await tpGroupList(cat);
    for (let k = 0; k < list.length; k += 8) {
      const part = await Promise.all(list.slice(k, k + 8).map((g) => tpCards(cat, g.groupId).then((cards) => ({ cat, g, cards })).catch(() => null)));
      groups.push(...part.filter((x) => x?.cards.length));
    }
  }
  const counts = (names) => names.reduce((m, n) => m.set(n, (m.get(n) ?? 0) + 1), new Map());
  const gCounts = groups.map((x) => ({ ...x, c: counts(x.cards.map((c) => c.name)), n: x.cards.length }));
  // Séries anglaises déjà couvertes par une extension reliée par TCGdex : leur meilleure série TCGplayer anglaise
  const score = (a, total, b) => { let inter = 0; for (const [n, k] of a) inter += Math.min(k, b.c.get(n) ?? 0); return inter / Math.max(total, b.n); };
  const bestOf = (products, cat) => {
    const a = counts(products.map((p) => cmName(p.name)));
    let best = { s: 0 };
    for (const g of gCounts) if (g.cat === cat) { const s = score(a, products.length, g); if (s > best.s) best = { s, g }; }
    return best;
  };
  for (const exp of todo) {
    const ps = byExpCards.get(exp) ?? [];
    if (ps.length < 8) { cache.tp[exp] = today; continue; }
    const ja = bestOf(ps, 85), en = bestOf(ps, 3);
    const added = ps.map((p) => p.dateAdded).sort()[0];
    let key = null, name = null;
    if (ja.s >= 0.7 && ja.s - en.s >= 0.2 && added < '2023-06-01') {
      key = `ja/tp-85-${ja.g.g.groupId}`; name = ja.g.g.name;
    } else if (en.s >= 0.7 && (en.g.g.publishedOn ?? '') < '2004-01-01') {
      // Extension présente dès l'origine du catalogue Cardmarket (date « 0000 ») : la version anglaise (ex. Gym Heroes,
      // sans prix chez TCGdex) ; ajoutée à partir de 2021 : une autre langue du même contenu, en pratique le japonais.
      if (added < '2005') { key = `en/tp-3-${en.g.g.groupId}`; name = en.g.g.name; }
      else { key = `ja/tp-3-${en.g.g.groupId}`; name = `${en.g.g.name} (édition japonaise, déduite)`; }
    }
    if (key) { cache.tp[exp] = key; cache.tpNames[key.split('/')[1]] = name; byExp.set(Number(exp), key); } else cache.tp[exp] = today;
  }
}

if (process.argv[1] && process.argv[1].endsWith('build-card-deals.js')) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
