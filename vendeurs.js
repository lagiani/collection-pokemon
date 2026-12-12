// Bilan par vendeur : on retrouve qui a vendu chaque ligne à partir de ses notes d'achat.
// Formats reconnus (un achat par segment, séparés par « ; ») :
//   « Achats : 2026-11-29 Whatnot (kz_tcg) 13,00 € ; 2026-11-29 Whatnot (dropourien) 31,35 € »
//   « Achat : 2026-04-24 Vinted 1× 119,48 € », « 2026-01-30 King Jouet 1× 21,99 € »
// Vendeur : « Whatnot (pseudo) », sinon les mots (commençant par une majuscule) entre la date et le premier nombre.
// Montant du segment : somme des montants en € (« 13,00 / 11,00 € » compte pour 24 €, « 2× 10,00 € » pour 20 €),
// divisée si le segment précise « partagé par N ». Il sert de poids pour répartir la ligne au prorata.
// Un segment sans vendeur reconnaissable compte pour « Vendeur non précisé ».

export const UNKNOWN = 'Vendeur non précisé';

const AMOUNT = /(?:(\d+)\s*×\s*)?((?:\d[\d\u202f\u00a0 ]*,\d{2}\s*\/\s*)*\d[\d\u202f\u00a0 ]*,\d{2})\s*€/g;
const toNum = (s) => Number(s.replace(/[\s\u202f\u00a0]/g, '').replace(',', '.'));

function segmentAmount(seg) {
  let total = 0, found = false;
  // « 45,86 € dont 3,86 € de port » : le détail après « dont » est déjà compris dans le montant
  for (const m of seg.replace(/\bdont\b.*$/i, '').matchAll(AMOUNT)) {
    const sum = m[2].split('/').reduce((s, x) => s + toNum(x), 0);
    total += sum * (m[1] ? Number(m[1]) : 1);
    found = true;
  }
  if (!found) return null;
  const shared = seg.match(/partagé(?:e|s|es)? par (\d+)/i);
  return shared ? total / Number(shared[1]) : total;
}

function segmentSeller(seg) {
  const w = seg.match(/Whatnot\s*\(([^)]+)\)/i);
  if (w) return `Whatnot · ${w[1].trim()}`;
  if (/^whatnot\b/i.test(seg)) return 'Whatnot';
  // Mots commençant par une majuscule en tête du segment : « Vinted », « King Jouet », « Cactus / K Kiosk »
  // (un code de langue final est retiré : « Feidt DE » → « Feidt »). Texte en minuscules (« échangé contre… ») : inconnu.
  const words = [];
  for (const w of seg.split(/\s+/)) {
    if (/^\p{Lu}/u.test(w) || (w === '/' && words.length)) words.push(w); else break;
  }
  while (words.length > 1 && /^(FR|EN|ANG|DE|JP|IT|ES|ALL|CN|KR)$/.test(words.at(-1))) words.pop();
  if (words.at(-1) === '/') words.pop();
  return words.length && words.length <= 4 ? words.join(' ') : null;
}

// Notes → [{ seller, weight }] ; weight null si aucun montant lisible dans le segment
export function purchaseSources(notes) {
  if (!notes) return [];
  const out = [];
  for (const raw of String(notes).split(/\s*;\s*/)) {
    const seg = raw.replace(/^\s*(?:Achats?|Ajout)\s*:\s*/i, '').trim();
    const dated = seg.match(/^(\d{4}-\d{2}-\d{2})\s+(.*)$/);
    if (!dated) continue; // texte libre (« dont un art set complet ») : pas un achat
    out.push({ seller: segmentSeller(dated[2]), weight: segmentAmount(dated[2]) });
  }
  return out;
}

// Part de chaque vendeur dans une ligne : au prorata des montants si tous sont lisibles, à parts égales sinon
export function sellerShares(notes) {
  const src = purchaseSources(notes);
  if (!src.length) return [{ seller: UNKNOWN, share: 1 }];
  const known = src.every((s) => s.weight > 0);
  const total = known ? src.reduce((s, x) => s + x.weight, 0) : src.length;
  const shares = new Map();
  for (const s of src) {
    const k = s.seller ?? UNKNOWN;
    shares.set(k, (shares.get(k) ?? 0) + (known ? s.weight : 1) / total);
  }
  return [...shares].map(([seller, share]) => ({ seller, share }));
}
