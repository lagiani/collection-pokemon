// Construit data/scelle.json : le catalogue Cardmarket des produits scellés Pokémon
// avec leur prix du jour, et une traduction française des noms pour la recherche.
// Sources publiques et gratuites de Cardmarket (mises à jour une fois par jour) :
//   productCatalog/productList/products_nonsingles_6.json  (6 = Pokémon)
//   productCatalog/priceGuide/price_guide_6.json
// Lancé chaque jour par GitHub Actions, avant le relevé des prix.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fetchRetry, fetchJson } from './net.js';

const CM = 'https://downloads.s3.cardmarket.com/productCatalog';
const TCGDEX = 'https://api.tcgdex.net/v2';
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'scelle.json');

export async function downloadPriceGuide() {
  const res = await fetchRetry(`${CM}/priceGuide/price_guide_6.json`);
  if (!res.ok) throw new Error(`Guide de prix Cardmarket : ${res.status}`);
  const data = await res.json();
  return new Map(data.priceGuides.map((g) => [g.idProduct, g]));
}

// Type de produit Cardmarket -> type affiché dans l'application
const CATEGORY_FR = {
  'Pokémon Elite Trainer Boxes': 'Coffret Dresseur d\'Élite',
  'Pokémon Display': 'Display',
  'Pokémon Booster': 'Booster',
  'Pokémon Tins': 'Pokébox / Tin',
  'Pokémon Blisters': 'Blister',
  'Pokémon Box Set': 'Coffret',
  'Pokémon Theme Decks': 'Deck',
  'Pokémon Coins': 'Pièce',
  'Pokémon Trainer Kits': 'Kit du dresseur',
  'Pokémon Lot': 'Lot',
  'PCG Set': 'Coffret',
};

// Expressions anglaises courantes -> [nom français affiché, mots-clés de recherche en plus].
// L'ordre compte : les expressions les plus précises d'abord.
const TERMS_FR = [
  [/Elite Trainer Box/gi, 'Coffret Dresseur d\'Élite', 'ETB'],
  [/Booster Box/gi, 'Display', 'Boîte de boosters'],
  [/Booster Bundle/gi, 'Bundle', 'Lot de boosters'],
  [/3-Pack Blister/gi, 'Tri-pack', 'Blister 3 boosters'],
  [/1-Pack Blister/gi, 'Blister 1 booster', ''],
  [/Sleeved Booster(?! Case)/gi, 'Booster sous blister', 'Sleeved'],
  [/Checklane Blister/gi, 'Blister', ''],
  [/Mini Tins?\b/gi, 'Mini-tin', 'Mini boîte Pokébox'],
  [/Poké Ball Tin/gi, 'Boîte Poké Ball', 'Pokébox Tin'],
  [/(?<![-\w])Tin\b/gi, 'Pokébox', 'Boîte métal Tin'],
  [/Ultra[- ]Premium Collection/gi, 'Coffret Ultra Premium', 'UPC Collection'],
  [/Premium Collection/gi, 'Coffret Premium', 'Collection'],
  [/Special Collection/gi, 'Coffret Spécial', 'Collection'],
  [/Binder Collection/gi, 'Coffret Classeur', 'Collection'],
  [/Pin Collection/gi, 'Coffret Pin\'s', 'Collection'],
  [/Poster Collection/gi, 'Coffret Poster', 'Collection'],
  [/Collection/gi, 'Coffret', 'Collection'],
  [/Build & Battle( Box)?/gi, 'Coffret Avant-première', 'Build & Battle'],
  [/League Battle Deck/gi, 'Deck de combat de Ligue', ''],
  [/Battle Deck/gi, 'Deck de combat', ''],
  [/Theme Deck/gi, 'Deck à thème', ''],
];

// Noms d'extensions anglais -> français, d'après TCGdex
async function setTranslations() {
  const [en, fr] = await Promise.all(
    ['en', 'fr'].map((l) => fetchJson(`${TCGDEX}/${l}/sets`))
  );
  const frById = new Map(fr.map((s) => [s.id, s.name]));
  const pairs = [];
  for (const s of en) {
    const f = frById.get(s.id);
    if (f && s.name && f !== s.name && s.name.length >= 3) pairs.push([s.name, f]);
  }
  // Extensions dont le nom Cardmarket diffère de TCGdex
  pairs.push(['30th Celebration', '30ᵉ Anniversaire'], ['Celebrations', 'Célébrations']);
  // Les noms les plus longs d'abord (« Crown Zenith » avant « Zenith »)
  return pairs.sort((a, b) => b[0].length - a[0].length);
}

// Prix des jours précédents, relus dans l'historique git de data/scelle.json (le workflow le publie chaque jour ;
// un jour sans commit = prix inchangés). On garde le dernier relevé de chaque jour, hors aujourd'hui.
// Sert de référence aux « opportunités » de l'application : prix du jour nettement sous la médiane récente.
export function pastPrices(days = 30) {
  const root = path.join(path.dirname(OUT), '..');
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  let log;
  try { log = git(['log', `--since=${days} days ago`, '--format=%H %cs', '--', 'data/scelle.json']); } catch { return []; }
  const today = new Date().toISOString().slice(0, 10);
  const byDate = new Map(); // git log : du plus récent au plus ancien, donc le premier vu est le dernier du jour
  for (const line of log.split('\n').filter(Boolean)) {
    const [hash, date] = line.split(' ');
    if (date < today && !byDate.has(date)) byDate.set(date, hash);
  }
  const out = [];
  for (const [date, hash] of byDate) {
    try {
      const data = JSON.parse(git(['show', `${hash}:data/scelle.json`]));
      out.push({ date, prices: new Map(data.products.map((p) => [p[0], p[5]])) });
    } catch { /* version illisible : ignorée */ }
  }
  return out;
}

// Images : le catalogue Cardmarket n'en fournit pas. On relie chaque produit au produit scellé TCGplayer
// du même nom (tcgcsv.com, miroir public du catalogue TCGplayer), dont l'image est publique.
// Appariement par mots communs ; il faut les mêmes nombres (années, nombre de boosters) et un écart net avec le 2e candidat.
// xy, bw… : TCGplayer préfixe les anciennes extensions de leur série (« XY BREAKthrough »), pas Cardmarket
const TP_STOP = new Set(['pokemon', 'the', 'of', 'and', 'tcg', 'card', 'cards', 'sealed', 'set', 'pack', 'xy', 'bw', 'hgss', 'dp']);
// Produits que l'appariement par le nom ne relie pas : id Cardmarket -> id TCGplayer, vérifiés à la main
const TP_MANUAL = { 905506: 190360 /* General Mills 2018 Sun & Moon */,
  720978: 520353 /* Evolving Powers Premium Collection (Target Exclusive) */, 568812: 565344 /* Towering Perfection = S7D Skyscraping Perfection, display japonais */,
  719694: 504467 /* 151 Booster (ambigu avec « Code Card - 151 Booster Pack ») */ };
// Produits absents de TCGplayer : photo prise sur leur fiche Cardmarket, rangée dans data/img/scelle/<id>.jpg
const LOCAL_IMG = new Set([287086 /* Platinum Poster Pack */, 829963 /* Adventure Collection Gift Box: Blastoise */,
  903877 /* 30th Celebration Simplified Chinese Coin Set */, 862201 /* CSV7C: Blade Awakening Coin Set */,
  829949 /* 151C: Collect 151 Gathering Booster */, 915907 /* Paldea Magnetic Coin Set Part 2 */,
  895624 /* CSVH5C: Happy Set Mewtwo & Dragonite & Camerupt & Sinistcha Box Set */, 804177 /* Sword & Shield Trainer Collection Gift Box */,
  295484 /* SM Trainer Kit: Lycanroc & Alolan Raichu */,
  895484 /* CSV10C: Chasing Glory Together Booster */, 918516 /* CSV10.5C: Black Bolt S-Ch Booster */]);
function words(s) {
  const t = s.replace(/[’']/g, '')
    // Traductions divergentes des titres japonais (Cardmarket / TCGplayer)
    .replace(/\btriplet\b/gi, 'triple').replace(/\btransfiguration\b/gi, 'transformation').replace(/\btowering\b/gi, 'skyscraping')
    .replace(/\bmatchless\b/gi, 'peerless').replace(/\bshocking volt\b/gi, 'amazing volt').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\bbooster pack\b/g, 'booster').replace(/\b(\d+)[- ]pack\b/g, '$1pack');
  // pluriels ramenés au singulier (« Tins » = « Tin », « Legends » = « Legend »)
  return new Set(t.split(/[^a-z0-9]+/).filter((w) => w && !TP_STOP.has(w)).map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)));
}
async function tcgplayerSealed() {
  const opts = { headers: { 'User-Agent': 'collection-pokemon' } };
  // 3 = Pokémon (anglais), 85 = Pokémon Japon
  const groups = (await Promise.all([3, 85].map((c) => fetchJson(`https://tcgcsv.com/tcgplayer/${c}/groups`, opts)
    .then((d) => d.results.map((g) => ({ ...g, cat: c })))))).flat();
  const out = [];
  for (let k = 0; k < groups.length; k += 8) {
    const lists = await Promise.all(groups.slice(k, k + 8).map((g) =>
      fetchJson(`https://tcgcsv.com/tcgplayer/${g.cat}/${g.groupId}/products`, opts).then((d) => d.results).catch(() => [])));
    for (const [gi, list] of lists.entries()) for (const p of list.map((x) => ({ ...x, g: groups[k + gi] }))) {
      // Les cartes ont un numéro ou une rareté ; le reste est du scellé
      if ((p.extendedData ?? []).some((e) => e.name === 'Number' || e.name === 'Rarity')) continue;
      out.push({ id: p.productId, w: words(p.name), jp: p.g.cat === 85 });
    }
  }
  const index = new Map();
  out.forEach((p, n) => p.w.forEach((w) => index.set(w, [...(index.get(w) ?? []), n])));
  const digits = (ws) => [...ws].filter((w) => /^\d+$/.test(w)).sort().join(' ');
  // Scellé japonais : même titre (hors mots de format) et même format (booster, display, carton), sinon rien
  const FILLER = new Set(['booster', 'box', 'pack', 'jp', 'japanese', 'high', 'class', 'master', 'enhanced', 'expansion']);
  const kind = (ws) => (ws.has('case') ? 'case' : ws.has('box') && ws.has('booster') ? 'box' : ws.has('booster') ? 'pack' : null);
  const core = (ws) => [...ws].filter((w) => !FILLER.has(w)).sort().join(' ');
  const jpByCore = new Map();
  for (const p of out.filter((x) => x.jp && kind(x.w))) {
    const k = `${kind(p.w)}|${core(p.w)}`;
    jpByCore.set(k, jpByCore.has(k) ? null : p.id); // deux produits pour la même clé : ambigu, ignoré
  }
  const match = (name, jpOnly = false) => {
    if (jpOnly) { const a = words(name); return kind(a) ? jpByCore.get(`${kind(a)}|${core(a)}`) ?? null : null; }
    const a = words(name), da = digits(a);
    const scores = [...new Set([...a].flatMap((w) => index.get(w) ?? []))].map((n) => out[n])
      .filter((p) => digits(p.w) === da)
      .map((p) => {
        const common = [...a].filter((w) => p.w.has(w)).length;
        return { id: p.id, s: common / (a.size + p.w.size - common) };
      }).sort((x, y) => y.s - x.s);
    return scores[0]?.s >= 0.65 && !(scores[1]?.s > scores[0].s - 0.1) ? scores[0].id : null;
  };
  match.jpIds = new Set(out.filter((p) => p.jp).map((p) => p.id));
  return match;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function escapeRx(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function main() {
  const [catalog, guide, sets] = await Promise.all([
    fetchJson(`${CM}/productList/products_nonsingles_6.json`),
    downloadPriceGuide(),
    setTranslations(),
  ]);

  // Noms de Pokémon anglais -> français (table issue de PokéAPI, data/noms-pokemon.json)
  const names = JSON.parse(fs.readFileSync(path.join(path.dirname(OUT), 'noms-pokemon.json'), 'utf8'));
  const nameRx = new RegExp(`(^|[^\\w])(${Object.keys(names).sort((a, b) => b.length - a.length).map(escapeRx).join('|')})(?=$|[^\\w])`, 'g');

  // Extension TCGdex du produit (toutes, y compris celles au nom identique en français) : son logo sert d'image à défaut
  const setIds = (await fetchJson(`${TCGDEX}/en/sets`).catch(() => [])).filter((s) => s.name?.length >= 4)
    .sort((a, b) => b.name.length - a.name.length).map((s) => [new RegExp(`(^|[^\\w])${escapeRx(s.name)}(?=$|[^\\w])`, 'i'), s.id]);
  const setRx = sets.map(([en, fr]) => [new RegExp(`(^|[^\\w])${escapeRx(en)}(?=$|[^\\w])`, 'i'), en, fr]);
  const history = pastPrices(30);
  const tcgplayerFor = await tcgplayerSealed().catch((e) => { console.log(`Images TCGplayer indisponibles : ${e.message}`); return Object.assign(() => null, { jpIds: new Set() }); });
  // Extensions japonaises côté Cardmarket : celles dont un produit est déjà relié à du scellé japonais TCGplayer
  const jpExp = new Set(catalog.products.filter((p) => tcgplayerFor.jpIds.has(TP_MANUAL[p.idProduct] ?? tcgplayerFor(p.name))).map((p) => p.idExpansion));
  let jpExtra = 0;
  let withImage = 0;
  const products = [];
  for (const p of catalog.products) {
    if (p.categoryName === 'Pokémon Coins') continue; // pièces : peu utiles, alourdissent le fichier
    const g = guide.get(p.idProduct);
    let setFr = '';
    let alias = p.name;
    for (const [rx, en, fr] of setRx) {
      if (rx.test(p.name)) {
        setFr = fr;
        alias = alias.replace(new RegExp(escapeRx(en), 'i'), fr);
        break;
      }
    }
    const keywords = new Set();
    for (const [rx, fr, kw] of TERMS_FR) {
      if (rx.test(alias)) {
        alias = alias.replace(rx, fr);
        if (kw) keywords.add(kw);
      }
      rx.lastIndex = 0;
    }
    alias = alias.replace(nameRx, (_, pre, n) => pre + names[n]);
    // Prix retenu : prix moyen de vente, à défaut la tendance (sur le scellé récent, la tendance suit mal les ventes)
    const trend = g?.avg > 0 ? g.avg : g?.trend > 0 ? g.trend : null;
    // Référence : médiane des prix des 30 derniers jours (hors aujourd'hui), et nombre de jours relevés
    const past = history.map((h) => h.prices.get(p.idProduct)).filter((v) => v > 0);
    const ref = past.length ? Math.round(median(past) * 100) / 100 : null;
    // [idProduct, nom Cardmarket, nom français, type, extension FR, prix (moyen de vente, à défaut tendance), plus bas, mots-clés, tendance,
    //  médiane 30 jours, jours relevés, id produit TCGplayer (image), extension TCGdex (logo, image de secours)]
    let tp = LOCAL_IMG.has(p.idProduct) ? `data/img/scelle/${p.idProduct}.jpg` : TP_MANUAL[p.idProduct] ?? tcgplayerFor(p.name);
    if (!tp && jpExp.has(p.idExpansion) && (tp = tcgplayerFor(p.name, true))) jpExtra++;
    // Extension aussi pour les produits avec photo : son logo remplace une photo TCGplayer introuvable
    const setId = setIds.find(([rx]) => rx.test(p.name))?.[1] ?? null;
    if (tp) withImage++;
    products.push([p.idProduct, p.name, alias === p.name ? '' : alias, (/Sleeved Booster(?! Case)/i.test(p.name) ? 'Blister' : CATEGORY_FR[p.categoryName] ?? 'Autre'), setFr,
      trend != null ? Math.round(trend * 100) / 100 : null, g?.low > 0 ? g.low : null, [...keywords].join(' '), g?.trend > 0 ? g.trend : null,
      ref, past.length || null, tp, setId]);
  }
  products.sort((a, b) => b[0] - a[0]); // les plus récents d'abord

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ updated: catalog.createdAt, products }));
  console.log(`Images : ${withImage} produits reliés à TCGplayer (dont ${jpExtra} par les extensions japonaises).`);
  console.log(`Historique : ${history.length} jour(s) de prix relus (${history.map((h) => h.date).join(', ') || 'aucun'}).`);
  console.log(`${products.length} produits scellés écrits dans data/scelle.json (${Math.round(fs.statSync(OUT).size / 1024)} Ko).`);
}

if (process.argv[1] && process.argv[1].endsWith('build-sealed.js')) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
