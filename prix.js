// Logique de prix partagée entre l'application et le relevé quotidien.

export const TCGDEX = 'https://api.tcgdex.net/v2/fr';

// Choisit le prix Cardmarket correspondant à la variante de la carte.
// Dans TCGdex, les champs « -holo » portent le prix de la version brillante
// d'une carte qui existe aussi en version normale, c'est-à-dire la reverse.
// Valeur retenue : la moyenne des ventes sur 30 jours, à défaut la tendance, puis la moyenne.
export function pickPrice(cardmarket, variant) {
  if (!cardmarket) return null;
  const suffix = variant === 'reverse' ? '-holo' : '';
  const get = (k) => {
    const v = cardmarket[k + suffix];
    return typeof v === 'number' && v > 0 ? v : null;
  };
  // Moyenne des ventes sur 30 jours, à défaut la tendance, puis le prix moyen
  const value = get('avg30') ?? get('trend') ?? get('avg');
  if (value == null) return null;
  return {
    value: round2(value),
    low: get('low') != null ? round2(get('low')) : null,
    avg30: get('avg30') != null ? round2(get('avg30')) : null,
    updated: cardmarket.updated ?? null,
  };
}

// Tous les prix Cardmarket d'une carte pour sa variante (affichage de la fiche)
export function cardPriceStats(cardmarket, variant) {
  if (!cardmarket) return null;
  const suffix = variant === 'reverse' ? '-holo' : '';
  const get = (k) => (typeof cardmarket[k + suffix] === 'number' && cardmarket[k + suffix] > 0 ? round2(cardmarket[k + suffix]) : null);
  const s = { avg1: get('avg1'), avg7: get('avg7'), avg30: get('avg30'), trend: get('trend'), low: get('low') };
  return Object.values(s).some((v) => v != null) ? s : null;
}

// Prix d'un produit du guide de prix Cardmarket (produits scellés).
// Prix moyen Cardmarket suspect : une vente isolée sur un produit qui se vend rarement peut faire bondir
// la moyenne (ex. tri-pack à 113 € alors que l'offre la moins chère est à 34 €). On le juge suspect quand
// il s'éloigne de plus de 50 % de la valeur affichée ET qu'il est incohérent avec l'offre la moins chère
// (plus du double, ou moins de la moitié). Renvoie 'hausse', 'baisse' ou null.
export function suspectGuidePrice(price, shown) {
  if (!price?.low || !(shown > 0)) return null;
  const r = price.value / shown;
  if (price.value > 2 * price.low && r >= 1.5) return 'hausse';
  if (price.value < price.low / 2 && r <= 1 / 1.5) return 'baisse';
  return null;
}

export function pickGuidePrice(g) {
  if (!g) return null;
  const pos = (v) => (typeof v === 'number' && v > 0 ? round2(v) : null);
  // Prix moyen de vente, à défaut tendance : le guide public ne publie pas les moyennes 1, 7 et 30 jours du scellé
  const value = pos(g.avg) ?? pos(g.trend);
  if (value == null) return null;
  return { value, low: pos(g.low), avg30: pos(g.avg30) };
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

// TCGdex a parfois des pannes de quelques secondes (« no available server ») :
// on retente jusqu'à 3 fois, sauf si la carte n'existe pas (404).
// Carte sans fiche française (promo anglaise) : fiche anglaise, mêmes identifiants
export const fetchCard = (id, delays) => fetchTcgdex('cards', id, delays).catch(async (e) => {
  if (!/ 404 /.test(e.message)) throw e;
  const res = await fetch(`${TCGDEX.replace(/\/fr$/, '/en')}/cards/${encodeURIComponent(id)}`).catch(() => null);
  if (!res?.ok) throw e;
  return res.json();
});
// Promos sorties seulement en anglais, regroupées par époque (set « en-<id> ») : rangées à part des extensions
export const EN_PROMOS = { basep: 'Black Star Promos Wizards', np: 'Promos Nintendo', dpp: 'Promos DP', swshp: 'Promos SWSH', svp: 'Promos SV', mep: 'Promos ME' };
async function fetchEnPromos(id, delays) {
  const base = id.slice(3);
  const [fr, res] = await Promise.all([fetchTcgdex('sets', base, delays), fetch(`${TCGDEX.replace(/\/fr$/, '/en')}/sets/${encodeURIComponent(base)}`)]);
  if (!res.ok) throw new Error(`TCGdex ${res.status} pour ${id}`);
  const en = await res.json(), frIds = new Set((fr.cards ?? []).map((c) => c.id));
  return { ...en, id, base, name: `${EN_PROMOS[base]} anglaises`, cards: (en.cards ?? []).filter((c) => !frIds.has(c.id)) };
}
// Quelques sets anciens n'ont pas de fiche française chez TCGdex (ex. Arceus, pl4) alors que leurs cartes en ont une :
// on prend alors la fiche anglaise (mêmes identifiants de cartes) pour que la page Sets puisse les compter.
export const fetchSet = (id, delays) => (id.startsWith('en-') ? fetchEnPromos(id, delays) : fetchTcgdex('sets', id, delays)).catch(async (e) => {
  if (id.startsWith('en-')) throw e;
  if (!/ 404 /.test(e.message)) throw e;
  const res = await fetch(`${TCGDEX.replace(/\/fr$/, '/en')}/sets/${encodeURIComponent(id)}`).catch(() => null);
  if (!res?.ok) throw e;
  return res.json();
});

async function fetchTcgdex(kind, id, delays = [1500, 4000, 10000]) {
  for (let attempt = 0; ; attempt++) {
    let res = null;
    try { res = await fetch(`${TCGDEX}/${kind}/${encodeURIComponent(id)}`); } catch (e) { if (attempt >= delays.length) throw e; }
    if (res?.ok) return res.json();
    if (res && res.status < 500 && res.status !== 429) throw new Error(`TCGdex ${res.status} pour ${id}`);
    if (attempt >= delays.length) throw new Error(`TCGdex ${res?.status ?? 'injoignable'} pour ${id}`);
    await new Promise((r) => setTimeout(r, delays[attempt]));
  }
}

// ---------------------------------------------------------------------------
// Variations et alertes : mêmes règles dans l'application et dans les notifications du relevé.
// Le 9 décembre 2026, la base des prix a changé (prix moyen pour le scellé, moyenne 30 jours pour les cartes) :
// on ne compare jamais à un prix automatique antérieur, le saut viendrait du changement de méthode et non du marché.
export const PRICE_BASIS_DATE = '2026-12-09';
// Alerte : au moins 15 % en 7 jours, et au moins 1 € l'unité pour ignorer les petits prix
export const ALERT = { pct: 15, minEur: 1, days: 7 };
export const isAlert = (m) => Math.abs(m.pct) >= ALERT.pct && Math.abs(m.unit) >= ALERT.minEur;

const shiftDate = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const adjusted = (h, adj) => (h.source === 'manuel' ? Number(h.value) : round2(Number(h.value) * (1 + (Number(adj) || 0) / 100)));

// Variation de chaque élément entre la date de référence (asOf − days, jamais avant PRICE_BASIS_DATE) et asOf.
// hist : lignes { item_id, date, value, source } ; valeur manuelle prioritaire le même jour ; ajustement appliqué aux prix automatiques.
// Renvoie { ref, moves: [{ i, before, now, unit, delta, pct }] }, ou moves: null s'il n'y a pas encore d'historique comparable.
export function movesAt(items, hist, asOf, days) {
  const ref = [shiftDate(asOf, -days), PRICE_BASIS_DATE].sort()[1];
  if (ref >= asOf) return { ref, moves: null };
  // Même jour : la valeur manuelle l'emporte, sinon la ligne la plus récente (hist trié par id)
  const pick = (b, h) => !b || h.date > b.date || (h.date === b.date && (h.source === 'manuel' || b.source !== 'manuel'));
  const atRef = new Map(), atNow = new Map();
  for (const h of hist) {
    if (h.date <= ref && pick(atRef.get(h.item_id), h)) atRef.set(h.item_id, h);
    if (h.date <= asOf && pick(atNow.get(h.item_id), h)) atNow.set(h.item_id, h);
  }
  const moves = items.filter((i) => !(i.sold_date && i.sold_date <= asOf)).map((i) => {
    const r = atRef.get(i.id), n = atNow.get(i.id);
    if (!r || !n || (r.date < PRICE_BASIS_DATE && r.source !== 'manuel')) return null;
    const before = adjusted(r, i.price_adjust), now = adjusted(n, i.price_adjust);
    if (!before || Math.abs(now - before) < 0.005) return null;
    return { i, before, now, unit: now - before, delta: (now - before) * i.quantity, pct: ((now - before) / before) * 100 };
  }).filter(Boolean);
  return { ref, moves };
}
