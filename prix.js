// Logique de prix partagée entre l'application et le relevé quotidien.

export const TCGDEX = 'https://api.tcgdex.net/v2/fr';

// Choisit le prix Cardmarket correspondant à la variante de la carte.
// Dans TCGdex, les champs « -holo » portent le prix de la version brillante
// d'une carte qui existe aussi en version normale, c'est-à-dire la reverse.
// Valeur retenue : la tendance Cardmarket, à défaut la moyenne 30 jours, puis la moyenne.
export function pickPrice(cardmarket, variant) {
  if (!cardmarket) return null;
  const suffix = variant === 'reverse' ? '-holo' : '';
  const get = (k) => {
    const v = cardmarket[k + suffix];
    return typeof v === 'number' && v > 0 ? v : null;
  };
  const value = get('trend') ?? get('avg30') ?? get('avg');
  if (value == null) return null;
  return {
    value: round2(value),
    low: get('low') != null ? round2(get('low')) : null,
    avg30: get('avg30') != null ? round2(get('avg30')) : null,
    updated: cardmarket.updated ?? null,
  };
}

// Prix d'un produit du guide de prix Cardmarket (produits scellés) : tendance, à défaut moyenne.
export function pickGuidePrice(g) {
  if (!g) return null;
  const pos = (v) => (typeof v === 'number' && v > 0 ? round2(v) : null);
  const value = pos(g.trend) ?? pos(g.avg);
  if (value == null) return null;
  return { value, low: pos(g.low), avg30: pos(g.avg30) };
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

export async function fetchCard(id) {
  const res = await fetch(`${TCGDEX}/cards/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`TCGdex ${res.status} pour ${id}`);
  return res.json();
}
