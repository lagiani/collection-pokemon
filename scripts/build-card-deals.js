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
        for (const c of (set.cards ?? []).slice(0, 3)) {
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

  // Seules les cartes d'extensions anglaises (internationales) ou japonaises reliées à TCGdex sont gardées
  const inLang = deals.filter((d) => byExp.has(d.p.idExpansion));
  const kept = inLang.slice(0, RULES.keep);

  // 3. Carte TCGdex correspondante (numéro, image) : par le nom dans le set anglais, sinon carte par carte (japonais)
  const getSet = async (key) => {
    if (!setDetails.has(key)) { const [l, id] = key.split('/'); setDetails.set(key, await tcgdex(l, 'sets', id)); }
    return setDetails.get(key);
  };
  try {
    for (const d of kept) {
      const pid = d.p.idProduct;
      if (cache.cards[pid] || !byExp.has(d.p.idExpansion)) continue;
      const key = byExp.get(d.p.idExpansion), [lang] = key.split('/');
      const set = await getSet(key);
      if (!set?.cards) continue;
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
  const rows = [];
  for (const d of kept) {
    const c = cache.cards[d.p.idProduct];
    const r2 = (v) => Math.round(v * 100) / 100;
    // [idProduct, nom Cardmarket, langue (en/ja/null), extension, numéro, image TCGdex, moy. 1 j, moy. 7 j, moy. 30 j, tendance, plus bas]
    rows.push([d.p.idProduct, d.p.name, c?.[0] ?? byExp.get(d.p.idExpansion)?.split('/')[0] ?? null,
      c?.[2] ?? await setName(d.p.idExpansion).catch(() => null), c?.[3] ?? null, c?.[4] ?? null,
      r2(d.avg1), r2(d.avg7), r2(d.avg30), r2(d.trend), r2(d.low)]);
  }
  fs.writeFileSync(OUT, JSON.stringify({ updated: catalog.createdAt, total: inLang.length, rules: RULES, cards: rows }));
  fs.writeFileSync(CACHE, JSON.stringify(cache));
  console.log(`Cartes en décote : ${deals.length}, dont ${inLang.length} anglaises ou japonaises (${rows.length} gardées), ${rows.filter((r) => r[5]).length} avec image, ${rows.filter((r) => r[3]).length} avec extension ; requêtes TCGdex restantes : ${Math.max(budget, 0)}.`);
}

if (process.argv[1] && process.argv[1].endsWith('build-card-deals.js')) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
