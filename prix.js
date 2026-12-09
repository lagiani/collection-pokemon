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
export const fetchCard = (id, delays) => fetchTcgdex('cards', id, delays);
export const fetchSet = (id, delays) => fetchTcgdex('sets', id, delays);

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
