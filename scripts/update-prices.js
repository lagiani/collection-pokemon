// Relevé quotidien des prix : cartes (Cardmarket via TCGdex), scellé (guide de prix
// Cardmarket), cartes gradées PSA (PokemonPriceTracker, si PPT_API_KEY est défini).
// Lancé par GitHub Actions (.github/workflows/prix.yml).
// N'enregistre une nouvelle ligne que si le prix d'une carte a changé.

import { pickPrice, pickGuidePrice, suspectGuidePrice, fetchCard } from '../prix.js';
import fs from 'node:fs';
import { downloadPriceGuide } from './build-sealed.js';
import { fetchPsaPrices, usdPerEur, isPsa } from './psa.js';
import { fetchRetry, fetchJson, apiError } from './net.js';

const URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL || !KEY) {
  console.error('SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY doivent être définis.');
  process.exit(1);
}

// Les nouvelles clés secrètes Supabase (sb_secret_…) passent uniquement dans l'en-tête apikey ;
// l'ancienne clé service_role (JWT) passe aussi en Authorization.
const headers = { apikey: KEY, 'Content-Type': 'application/json' };
if (!KEY.startsWith('sb_')) headers.Authorization = `Bearer ${KEY}`;

async function selectAll(path) {
  const rows = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const res = await fetchRetry(`${URL}/rest/v1/${path}`, {
      headers: { ...headers, Range: `${from}-${from + page - 1}` },
    });
    if (!res.ok) throw new Error(`${path}: ${await apiError(res)}`);
    const batch = await res.json();
    rows.push(...batch);
    if (batch.length < page) return rows;
  }
}

const today = new Date().toISOString().slice(0, 10);

// Cartes : prix TCGdex. Produits scellés : guide de prix Cardmarket.
// Une carte qui a aussi un id Cardmarket est suivie par le guide Cardmarket (prix du jour) plutôt que par
// la moyenne 30 jours de TCGdex : elle garde son lien TCGdex (set, fiche) sans avoir deux prix concurrents.
const items = await selectAll(
  'items?select=id,user_id,tcgdex_id,variant&category=eq.carte&tcgdex_id=not.is.null&cardmarket_id=is.null&order=id'
);
// Les gradées peuvent avoir un id Cardmarket (lien vers la carte brute) mais gardent leur prix PSA ou manuel
const sealed = await selectAll('items?select=id,user_id,name,cardmarket_id&cardmarket_id=not.is.null&category=neq.gradee&order=id').catch((e) => {
  console.log(`Scellé ignoré (colonne cardmarket_id absente ? exécuter le bloc 5 du schéma) : ${e.message}`);
  return [];
});
const latest = new Map(
  (await selectAll('latest_auto_price?select=item_id,value&order=item_id')).map((r) => [r.item_id, Number(r.value)])
);

const ids = [...new Set(items.map((i) => i.tcgdex_id))];
console.log(`${items.length} cartes suivies, ${ids.length} fiches TCGdex à interroger.`);

// Interrogation de TCGdex, 4 requêtes à la fois pour rester raisonnable.
// Les fiches en erreur sont retentées jusqu'à 3 fois, après une pause croissante.
const cards = new Map();
// Fiches Cardmarket séparées des reverses (sets récents comme Héros Transcendants : TCGdex n'en donne pas le prix)
const reverseProducts = new Map();
let failures = ids;
for (const pause of [0, 10000, 30000, 90000]) {
  if (!failures.length) break;
  if (pause) {
    console.log(`${failures.length} fiches TCGdex en erreur, nouvel essai dans ${pause / 1000} s`);
    await new Promise((r) => setTimeout(r, pause));
  }
  const todo = failures;
  failures = [];
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async (id) => {
        try {
          const card = await fetchCard(id);
          cards.set(id, card.pricing?.cardmarket ?? null);
          const rev = (card.variants_detailed ?? []).filter((v) => /^reverse$/i.test(v.type ?? '')).map((v) => v.thirdParty?.cardmarket).filter(Number.isInteger);
          if (rev.length) reverseProducts.set(id, rev);
        } catch (e) {
          failures.push(id);
        }
      })
    );
  }
}

const rows = [];
let withoutPrice = 0;
const reverseFallback = [];
for (const item of items) {
  const price = pickPrice(cards.get(item.tcgdex_id), item.variant);
  if (!price) {
    // Reverse sans prix chez TCGdex : on le cherchera dans le guide de prix Cardmarket
    if (item.variant === 'reverse' && reverseProducts.has(item.tcgdex_id)) reverseFallback.push(item);
    else withoutPrice++;
    continue;
  }
  if (latest.get(item.id) === price.value) continue;
  rows.push({
    item_id: item.id,
    user_id: item.user_id,
    date: today,
    value: price.value,
    low: price.low,
    avg30: price.avg30,
    source: 'tcgdex',
  });
}

const guide = sealed.length || reverseFallback.length ? await downloadPriceGuide() : null;

// Reverses : plusieurs fiches possibles (motifs différents) ; on retient la moins chère, par prudence
for (const item of reverseFallback) {
  const prices = reverseProducts.get(item.tcgdex_id).map((id) => pickGuidePrice(guide.get(id))).filter(Boolean);
  if (!prices.length) { withoutPrice++; continue; }
  const price = prices.reduce((a, b) => (b.value < a.value ? b : a));
  if (latest.get(item.id) === price.value) continue;
  rows.push({ item_id: item.id, user_id: item.user_id, date: today, value: price.value, low: price.low, avg30: price.avg30, source: 'cardmarket' });
}
if (reverseFallback.length) console.log(`${reverseFallback.length} reverses prises dans le guide Cardmarket (fiche reverse séparée).`);

// Valeur affichée dans l'appli (valeur manuelle prioritaire), référence du contrôle des prix suspects
const shown = new Map((sealed.length ? await selectAll('item_values?select=item_id,value&order=item_id') : []).map((r) => [r.item_id, Number(r.value)]));
const suspects = [];
const newlyLinked = []; // objets dont c'est le premier prix Cardmarket
if (sealed.length) {
  let sealedWithout = 0;
  for (const item of sealed) {
    const price = pickGuidePrice(guide.get(item.cardmarket_id));
    if (!price) { sealedWithout++; continue; }
    if (latest.get(item.id) === price.value) continue;
    rows.push({ item_id: item.id, user_id: item.user_id, date: today, value: price.value, low: price.low, avg30: price.avg30, source: 'cardmarket' });
    // Prix suspect : on l'enregistre quand même (il ne sera pas resignalé demain), mais une valeur manuelle
    // du même jour garde la valeur affichée jusqu'à ce que Cardmarket publie un nouveau prix moyen.
    const kept = shown.get(item.id);
    let why = suspectGuidePrice(price, kept);
    // Premier prix Cardmarket de l'objet (objet tout juste relié, valeur précédente venue de TCGdex ou saisie) :
    // l'écart vient du changement de source, pas du marché, on l'accepte
    const first = !(await selectAll(`price_history?select=item_id&item_id=eq.${item.id}&source=eq.cardmarket&limit=1`)).length;
    if (first) { why = null; newlyLinked.push(item.id); }
    if (why) {
      rows.push({ item_id: item.id, user_id: item.user_id, date: today, value: kept, low: null, avg30: null, source: 'manuel' });
      suspects.push({ name: item.name, why, value: price.value, low: price.low, kept });
      console.log(`  Prix suspect (${why}) ignoré pour l'objet ${item.id}`);
    }
  }
  console.log(`${sealed.length} produits scellés suivis, ${sealedWithout} sans prix Cardmarket, ${suspects.length} prix suspect(s) écarté(s).`);
}

// Cartes gradées PSA liées à une fiche TCGplayer / PokemonPriceTracker
const PPT_KEY = process.env.PPT_API_KEY;
const graded = (await selectAll('items?select=id,user_id,tcgplayer_id,grader,grade,language&category=eq.gradee&tcgplayer_id=not.is.null&order=id').catch((e) => {
  console.log(`Gradées ignorées (colonne tcgplayer_id absente ? exécuter le bloc 6 du schéma) : ${e.message}`);
  return [];
})).filter(isPsa);
if (graded.length && !PPT_KEY) {
  console.log(`${graded.length} cartes PSA liées, mais le secret PPT_API_KEY n'est pas défini : prix PSA non relevés.`);
} else if (graded.length) {
  let rate = null;
  try { rate = await usdPerEur(); } catch (e) { console.log(`Prix PSA non relevés, taux de change indisponible : ${e.message}`); }
  if (rate) {
    const { prices, skipped, remaining } = await fetchPsaPrices(graded, PPT_KEY, rate);
    for (const item of graded) {
      const p = prices.get(item.id);
      if (!p || latest.get(item.id) === p.value) continue;
      rows.push({ item_id: item.id, user_id: item.user_id, date: today, value: p.value, low: null, avg30: null, source: 'psa', sales: p.sales });
    }
    console.log(`${graded.length} cartes PSA suivies (1 € = ${rate} $), ${prices.size} prix trouvés, crédits restants : ${remaining}.`);
    for (const [item, why] of skipped) console.log(`  PSA ignorée ${item.id} (${item.tcgplayer_id}) : ${why}`);
  }
}

// Cartes jumbo liées à une fiche TCGplayer : prix de marché TCGplayer (groupe « Jumbo Cards », via tcgcsv.com),
// en dollars, converti en euros au taux BCE. Cardmarket ne cote presque aucune jumbo.
const jumbos = await selectAll('items?select=id,user_id,tcgplayer_id&category=eq.jumbo&tcgplayer_id=not.is.null&order=id').catch((e) => {
  console.log(`Jumbos ignorées : ${e.message}`);
  return [];
});
if (jumbos.length) {
  try {
    const rate = await usdPerEur();
    const prices = new Map();
    for (const x of (await fetchJson('https://tcgcsv.com/tcgplayer/3/1528/prices', { headers: { 'User-Agent': 'collection-pokemon' } })).results) {
      const usd = x.marketPrice ?? x.midPrice;
      if (usd != null && !prices.has(x.productId)) prices.set(x.productId, usd);
    }
    let found = 0;
    for (const item of jumbos) {
      const usd = prices.get(Number(item.tcgplayer_id));
      if (usd == null) continue;
      found++;
      const value = Math.round((usd / rate) * 100) / 100;
      if (latest.get(item.id) === value) continue;
      rows.push({ item_id: item.id, user_id: item.user_id, date: today, value, low: null, avg30: null, source: 'tcgplayer' });
    }
    console.log(`Jumbos : ${jumbos.length} suivie(s), ${found} prix TCGplayer trouvé(s).`);
  } catch (e) {
    console.log(`Prix des jumbos non relevés : ${e.message}`);
  }
}

// Toutes les lignes d'un même envoi doivent avoir les mêmes colonnes (« sales » n'existe qu'après le bloc 6)
if (rows.some((r) => 'sales' in r)) for (const r of rows) if (!('sales' in r)) r.sales = null;

const writePrices = async (list) => {
  for (let i = 0; i < list.length; i += 500) {
    const res = await fetch(`${URL}/rest/v1/price_history?on_conflict=item_id,date,source`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(list.slice(i, i + 500)),
    });
    if (!res.ok) throw new Error(`Écriture des prix : ${await apiError(res)}`);
  }
};
// Prix TCGplayer des jumbos envoyés à part : refusés (bloc 15 du schéma non exécuté), ils ne bloquent pas les autres
const tpRows = rows.filter((r) => r.source === 'tcgplayer');
await writePrices(rows.filter((r) => r.source !== 'tcgplayer'));
if (tpRows.length) {
  try { await writePrices(tpRows); } catch (e) { console.log(`Prix des jumbos non enregistrés (bloc 15 du schéma à exécuter ?) : ${e.message}`); }
}

console.log(`${rows.length} prix modifiés enregistrés.`);

// Objet tout juste relié à Cardmarket : un prix TCGdex du même jour (relevé fait avant la liaison) serait à égalité
// de date avec le prix Cardmarket dans la vue item_values ; on le supprime pour que le prix Cardmarket s'affiche.
if (newlyLinked.length) {
  const res = await fetch(`${URL}/rest/v1/price_history?item_id=in.(${newlyLinked.join(',')})&date=eq.${today}&source=eq.tcgdex`, { method: 'DELETE', headers: { ...headers, Prefer: 'return=minimal' } });
  if (!res.ok) throw new Error(`Nettoyage des prix TCGdex du jour : ${await apiError(res)}`);
  console.log(`${newlyLinked.length} objet(s) relié(s) à Cardmarket aujourd'hui.`);
}

// Scellé sans extension saisie : extension du catalogue Cardmarket (data/scelle.json, construit juste avant)
try {
  const catalog = new Map(JSON.parse(fs.readFileSync('data/scelle.json', 'utf8')).products.map((p) => [p[0], p[4]]));
  const noSet = await selectAll('items?select=id,cardmarket_id&category=eq.scelle&cardmarket_id=not.is.null&or=(set_name.is.null,set_name.eq.)&order=id');
  let filled = 0;
  for (const it of noSet) {
    const set = catalog.get(Number(it.cardmarket_id));
    if (!set) continue;
    const res = await fetch(`${URL}/rest/v1/items?id=eq.${it.id}`, {
      method: 'PATCH', headers: { ...headers, Prefer: 'return=minimal' }, body: JSON.stringify({ set_name: set }),
    });
    if (res.ok) filled++; else console.log(`  Extension non écrite ${it.id} : ${res.status}`);
  }
  console.log(`${filled} produit(s) scellé(s) sans extension complété(s) d'après Cardmarket (${noSet.length - filled} sans correspondance).`);
} catch (e) { console.log(`Extensions du scellé non complétées : ${e.message}`); }
// Cartes sans image enregistrée (TCGdex n'en a pas pour certaines promos et éditions spéciales) : image officielle
// de TCGplayer, trouvée par le lien de la fiche TCGdex, sinon par la série et le numéro (tcgcsv.com, miroir public de TCGplayer).
// Sans cela, l'application affiche une image de secours : la même carte dans une autre édition.
try {
  const noImg = await selectAll('items?select=id,tcgdex_id&category=in.(carte,gradee)&tcgdex_id=not.is.null&image_url=is.null&photo_path=is.null&order=id');
  const tpImg = (id) => `https://tcgplayer-cdn.tcgplayer.com/product/${id}_in_400x400.jpg`;
  let groups = null;
  const byGroup = new Map();
  const viaNumber = async (id) => {
    const en = await fetchJson(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(id)}`).catch(() => null);
    const set = en?.set?.name, num = String(en?.localId ?? '').replace(/^0+(?=\d)/, '');
    if (!set || !num) return null;
    groups ??= (await fetchJson('https://tcgcsv.com/tcgplayer/3/groups', { headers: { 'User-Agent': 'collection-pokemon' } })).results;
    const low = set.toLowerCase();
    const g = groups.find((x) => x.name.toLowerCase() === low) ?? groups.find((x) => x.name.toLowerCase().endsWith(`: ${low}`) || x.name.toLowerCase().endsWith(` - ${low}`));
    if (!g) return null;
    if (!byGroup.has(g.groupId)) byGroup.set(g.groupId, (await fetchJson(`https://tcgcsv.com/tcgplayer/3/${g.groupId}/products`, { headers: { 'User-Agent': 'collection-pokemon' } })).results);
    const hits = byGroup.get(g.groupId).filter((p) => {
      const n = (p.extendedData ?? []).find((e) => e.name === 'Number')?.value;
      return n && String(n).split('/')[0].replace(/^0+(?=\d)/, '').toLowerCase() === num.toLowerCase();
    });
    return hits.length === 1 ? tpImg(hits[0].productId) : null; // plusieurs cartes au même numéro : ambigu, rien
  };
  let filled = 0;
  for (const id of [...new Set(noImg.map((i) => i.tcgdex_id))].slice(0, 80)) {
    const card = await fetchCard(id, []).catch(() => null);
    const tp = (card?.variants_detailed ?? []).map((v) => v.thirdParty?.tcgplayer).find(Number.isInteger);
    const url = card?.image ?? (tp ? tpImg(tp) : await viaNumber(id).catch(() => null));
    if (!url) continue;
    const res = await fetch(`${URL}/rest/v1/items?tcgdex_id=eq.${encodeURIComponent(id)}&image_url=is.null&photo_path=is.null`, {
      method: 'PATCH', headers: { ...headers, Prefer: 'return=minimal' }, body: JSON.stringify({ image_url: url }),
    });
    if (res.ok) filled++;
  }
  console.log(`Images : ${filled} fiche(s) de carte complétée(s) sur ${new Set(noImg.map((i) => i.tcgdex_id)).size} sans image.`);
} catch (e) { console.log(`Images des cartes non complétées : ${e.message}`); }
// Lu par notify.js (même job GitHub Actions)
fs.writeFileSync('prix-suspects.json', JSON.stringify(suspects));
console.log(`${withoutPrice} cartes sans prix Cardmarket dans TCGdex.`);
if (failures.length) {
  console.log(`${failures.length} fiches TCGdex en erreur : ${failures.join(', ')}`);
  if (failures.length === ids.length && ids.length > 0) process.exit(1);
}
