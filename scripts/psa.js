// Prix des cartes gradées PSA (anglaises et japonaises) d'après PokemonPriceTracker :
// prix médian des ventes conclues sur 30 jours (eBay et Fanatics Collect, marché
// surtout américain), pour la note de la carte, converti de dollars en euros au
// taux de référence de la Banque centrale européenne.
// Offre gratuite : 100 crédits par jour ; une carte avec ses ventes gradées en coûte 2 à 4.

import { fetchRetry } from './net.js';

const API = 'https://www.pokemonpricetracker.com/api/v2/cards';
const ECB = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const MIN_SALES = 3;          // en dessous, le prix médian ne veut pas dire grand-chose
const MAX_AGE_DAYS = 90;      // dernière vente trop ancienne : on garde la valeur précédente
const CREDIT_RESERVE = 4;     // on s'arrête avant d'épuiser le quota du jour

// Nombre de dollars pour 1 euro, d'après la BCE
export async function usdPerEur() {
  const res = await fetchRetry(ECB);
  if (!res.ok) throw new Error(`Taux BCE : ${res.status}`);
  const m = (await res.text()).match(/currency=['"]USD['"]\s+rate=['"]([\d.]+)['"]/);
  if (!m) throw new Error('Taux BCE : USD introuvable');
  return Number(m[1]);
}

// « 10 » -> psa10 ; « 9.5 » ou « 9,5 » -> psa9_5
export function gradeKey(grade) {
  const g = String(grade ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d)?$/.test(g)) return null;
  return 'psa' + g.replace(/\.0$/, '').replace('.', '_');
}

export const isPsa = (item) => /^psa$/i.test(String(item.grader ?? '').trim());
const apiLanguage = (lang) => (/^(jp|ja|japonais)$/i.test(String(lang ?? '').trim()) ? 'japanese' : 'english');

// items : [{ id, tcgplayer_id, grade, language }] -> Map(item.id -> { value, sales, lastSale, usd })
// Renvoie aussi les cartes ignorées et la raison, pour le journal.
export async function fetchPsaPrices(items, apiKey, rate) {
  const prices = new Map();
  const skipped = [];
  const cache = new Map();
  let remaining = Infinity;
  for (const item of items) {
    const key = gradeKey(item.grade);
    if (!key) { skipped.push([item, `note illisible « ${item.grade} »`]); continue; }
    const lang = apiLanguage(item.language);
    const ck = `${lang}:${item.tcgplayer_id}`;
    if (!cache.has(ck)) {
      if (remaining < CREDIT_RESERVE) { skipped.push([item, 'quota du jour atteint']); continue; }
      const url = `${API}?tcgPlayerId=${encodeURIComponent(item.tcgplayer_id)}&includeEbay=true&language=${lang}`;
      const res = await fetchRetry(url, { headers: { Authorization: `Bearer ${apiKey}` } });
      const left = Number(res.headers.get('x-ratelimit-daily-remaining'));
      if (Number.isFinite(left)) remaining = left;
      if (res.status === 401 || res.status === 403) throw new Error(`PokemonPriceTracker : clé refusée (${res.status})`);
      if (!res.ok) { skipped.push([item, `erreur ${res.status}`]); continue; }
      const body = await res.json();
      cache.set(ck, Array.isArray(body.data) ? body.data[0] : body.data);
    }
    const card = cache.get(ck);
    if (!card) { skipped.push([item, `carte ${item.tcgplayer_id} introuvable (${lang})`]); continue; }
    const s = card.ebay?.salesByGrade?.[key];
    if (!s || !(s.medianPrice > 0)) { skipped.push([item, `aucune vente ${key.toUpperCase()}`]); continue; }
    const age = s.lastSaleDate ? (Date.now() - Date.parse(s.lastSaleDate)) / 864e5 : Infinity;
    if ((s.count ?? 0) < MIN_SALES || age > MAX_AGE_DAYS) {
      skipped.push([item, `trop peu de ventes récentes (${s.count ?? 0}, dernière ${s.lastSaleDate?.slice(0, 10) ?? '?'})`]);
      continue;
    }
    prices.set(item.id, {
      usd: s.medianPrice,
      value: Math.round((s.medianPrice / rate) * 100) / 100,
      sales: s.count ?? null,
      lastSale: s.lastSaleDate?.slice(0, 10) ?? null,
    });
  }
  return { prices, skipped, remaining };
}
