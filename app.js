import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { TCGDEX, pickPrice, cardPriceStats, fetchCard, fetchSet, EN_PROMOS, round2, PRICE_BASIS_DATE, ALERT, isAlert, movesAt } from './prix.js';
import { lineChart, donutChart } from './chart.js';
import { sellerShares, UNKNOWN } from './vendeurs.js';

// ---------------------------------------------------------------------------
// Outils
// ---------------------------------------------------------------------------
const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Mode discret : montants masqués à l'écran (les exports et la base ne changent pas)
const MASK = '•••• €';
const isDiscret = () => document.documentElement.classList.contains('discret');
const eur = (n) => (n == null || isNaN(n) ? '—' : isDiscret() ? MASK : Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }));
// Montant arrondi à l'euro, pour les petites tuiles
// Montants écrits dans un texte libre (notes d'achat) : masqués aussi en mode discret
const maskText = (t) => (isDiscret() ? String(t).split(/(\d{4}-\d{2}-\d{2})/).map((x, k) => (k % 2 ? x : x.replace(/\d+(?:[\s\u202f.,]\d+)*(?:\s?€)?/g, '•••'))).join('') : t);
const eur0 = (n) => (n == null || isNaN(n) ? '—' : isDiscret() ? MASK : Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }));
const signed0 = (n) => `${n >= 0 ? '+' : '−'}${eur0(Math.abs(n))}`;
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(',', '.')));

// À changer avec CACHE dans sw.js à chaque mise à jour : affiché dans Données
const APP_VERSION = 148;
// Jumbo : cartes géantes (ETB, coffrets, promos). Hors sets et sans fiche TCGdex ; cotées par Cardmarket seulement
// si elles y sont reliées (cardmarket_id, rare), sinon valeur manuelle.
const CATEGORIES = { carte: 'Carte', gradee: 'Gradée', scelle: 'Scellé', jumbo: 'Jumbo' };
const VARIANTS = { normal: 'Normale', reverse: 'Reverse', holo: 'Holo', 'holo cosmos': 'Holo cosmos', firstEdition: '1re édition' };
const LANGUAGES = ['FR', 'EN', 'JP', 'DE', 'IT', 'ES', 'CN', 'KR', 'Autre'];
const FLAGS = { FR: '🇫🇷', EN: '🇬🇧', JP: '🇯🇵', DE: '🇩🇪', IT: '🇮🇹', ES: '🇪🇸', CN: '🇨🇳', KR: '🇰🇷', Autre: '🏳️' };
const flag = (lang) => `<span class="flag" role="img" title="${esc(lang ?? 'FR')}" aria-label="${esc(lang ?? 'FR')}">${FLAGS[lang ?? 'FR'] ?? FLAGS.Autre}</span>`;
const LANG_LABELS = Object.fromEntries(LANGUAGES.map((l) => [l, `${FLAGS[l]} ${l}`]));
const CONDITIONS = ['Mint', 'Near Mint', 'Excellent', 'Good', 'Light Played', 'Played', 'Poor'];
const GRADERS = ['PSA', 'CGC', 'PCA', 'Collect Aura', 'BGS', 'Autre'];
// Blister : un seul booster sous blister (avec ou sans carte promo) ; Duo-pack et Tri-pack : 2 ou 3 boosters
const PRODUCT_TYPES = ['Coffret Dresseur d\'Élite', 'UPC', 'Display', 'Bundle', 'Coffret', 'Booster', 'Blister', 'Duo-pack', 'Tri-pack', 'Pokébox / Tin', 'Mini-tin', 'Kit du dresseur', 'Deck', 'Lot', 'Autre'];

function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

// Images TCGdex : adresse de base sans extension, à compléter ; toute autre image
// (TCGplayer, adresse collée par l'utilisateur) : adresse complète, utilisée telle quelle.
const isTcgdexImage = (u) => /^https:\/\/assets\.tcgdex\.net\//.test(u ?? '') && !/\.(jpe?g|png|webp)(\?|$)/i.test(u);
const isAutoImage = (u) => isTcgdexImage(u) || /tcgplayer-cdn\.tcgplayer\.com/.test(u ?? '');
function imgUrl(base, quality = 'low') {
  if (!base) return null;
  return isTcgdexImage(base) ? `${base}/${quality}.webp` : base;
}
// Adresse d'image collée : https uniquement (une image http ne s'afficherait pas dans l'application)
function parseImageUrl(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch { u = null; }
  if (!u || u.protocol !== 'https:') throw new Error('adresse de l\'image illisible : elle doit commencer par https://');
  return u.href;
}
// Vignette dont l'image ne s'affiche pas (site qui bloque, image supprimée) : photo personnelle, sinon case vide
// Tuile : image en échec → logo de secours (data-alt), sinon le nom du produit
window.tileImgFail = (el) => {
  const alt = (el.dataset.alt ?? '').split(' ').filter(Boolean);
  if (alt.length) { el.dataset.alt = alt.slice(1).join(' '); el.classList.add('logoimg'); el.src = alt[0]; return; }
  el.onerror = null;
  el.replaceWith(Object.assign(document.createElement('span'), { className: 'thumb', textContent: el.dataset.name ?? '' }));
};
window.thumbFail = async (el) => {
  el.onerror = null;
  const path = el.dataset.photo;
  const url = (path ? await photoUrl(path) : null) ?? (el.dataset.card ? await altImage(el.dataset.card) : null);
  if (url && el.isConnected) { el.onerror = () => el.replaceWith(Object.assign(document.createElement('span'), { className: 'thumb', textContent: el.dataset.name ?? '' })); el.src = imgUrl(url); return; }
  el.replaceWith(Object.assign(document.createElement('span'), { className: 'thumb', textContent: el.dataset.name ?? '' }));
};

// Image de secours commune à toute l'appli (sets, souhaits, catalogue, fiches, opportunités) :
// carte sans image chez TCGdex ni TCGplayer (kits du dresseur, McDonald's…) → même carte dans une autre édition de la même époque.
// Résultat gardé sur le téléphone (clé partagée avec la page d'un set).
const cardAttr = (x) => (x?.tcgdex_id && x.category !== 'scelle' && x.kind !== 'scelle' ? ` data-card="${esc(x.tcgdex_id)}" data-name="${esc(x.name ?? '')}"` : '');
const altEra = (setId) => (String(setId).match(/^(?:tk-|\d{4})?([a-z]+)/i)?.[1] ?? '').toLowerCase();
const altPending = new Map();
async function altImageByName(name, setId) {
  const key = `altimg:${altEra(setId)}:${name}`;
  try { const c = localStorage.getItem(key); if (c != null) return c || null; } catch { /* stockage indisponible */ }
  if (!altPending.has(key)) altPending.set(key, (async () => {
    // Apostrophe droite ou typographique selon les fiches : les deux sont cherchées
    const names = [...new Set([name, name.replace(/'/g, '’'), name.replace(/’/g, "'")])];
    const lists = await Promise.all(names.map((n) => fetch(`${TCGDEX}/cards?name=eq:${encodeURIComponent(n)}`).then((r) => (r.ok ? r.json() : [])).catch(() => null)));
    if (lists.every((l) => !l)) return null; // hors ligne : on réessaiera
    const era = altEra(setId), nat = (a, b) => a.id.localeCompare(b.id, 'en', { numeric: true });
    // Même époque d'abord (sm1 avant sm2…), jamais Pocket (cartes numériques A1, B1…)
    const cands = lists.flatMap((l) => l ?? []).filter((x) => x.image && !/^[AB]\d|^P-A/.test(x.id));
    const url = (cands.filter((x) => era && x.id.toLowerCase().startsWith(era)).sort(nat)[0] ?? cands.sort(nat)[0])?.image ?? '';
    try { localStorage.setItem(key, url); } catch { /* stockage plein */ }
    return url || null;
  })().finally(() => altPending.delete(key)));
  return altPending.get(key);
}
// Par identifiant de carte : nom TCGdex pris dans la fiche du set (gardée sur le téléphone), sinon dans la fiche de la carte
async function altImage(cardId) {
  // 1) la même carte en anglais (même illustration, même numéro), 2) la même carte chez TCGplayer, 3) une autre édition
  const key = `altimg:id:${cardId}`;
  let same = null;
  try { same = localStorage.getItem(key); } catch { /* stockage indisponible */ }
  if (same == null) {
    const en = await fetch(`${TCGDEX.replace(/\/fr$/, '/en')}/cards/${encodeURIComponent(cardId)}`).then((r) => (r.ok ? r.json() : null)).catch(() => undefined);
    if (en !== undefined) {
      const tp = (en?.variants_detailed ?? []).map((v) => v?.thirdParty?.tcgplayer).find(Boolean);
      same = en?.image ?? (tp ? `https://tcgplayer-cdn.tcgplayer.com/product/${tp}_in_400x400.jpg` : '');
      try { localStorage.setItem(key, same); } catch { /* stockage plein */ }
    }
  }
  if (same) return same;
  const setId = setIdOf(cardId);
  const set = await getSet(setId).catch(() => null);
  const name = set?.cards?.find((c) => c.id === cardId)?.name ?? (await fetchCard(cardId).catch(() => null))?.name;
  return name ? altImageByName(name, setId) : null;
}

// Fiche TCGplayer (= PokemonPriceTracker) : accepte un numéro ou une adresse …/product/123456
const parseTcgplayerId = (v) => {
  const s = String(v ?? '').trim();
  const m = s.match(/product\/(\d+)/) ?? s.match(/^(\d+)$/);
  return m ? Number(m[1]) : null;
};
const tcgplayerImage = (id) => (id ? `https://tcgplayer-cdn.tcgplayer.com/product/${id}_in_400x400.jpg` : null);

// ---------------------------------------------------------------------------
// Supabase
// ---------------------------------------------------------------------------
if (SUPABASE_URL.startsWith('A_REMPLACER')) {
  app.innerHTML = '<div class="notice">Configuration manquante : renseigne SUPABASE_URL et SUPABASE_ANON_KEY dans <code>config.js</code>.</div>';
  throw new Error('config.js non renseigné');
}
// Lien « Mot de passe oublié » reçu par e-mail : à lire avant que Supabase ne nettoie l'adresse
let recovering = /type=recovery/.test(location.hash);
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
let user = null;

async function selectAll(build) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

// Cache du catalogue avec la valeur actuelle de chaque élément
let cache = null;
// Premier affichage de la session : la copie gardée sur le téléphone sert tout de suite, puis les données fraîches
// la remplacent dès qu'elles arrivent (la page se redessine si elle ne contient pas de formulaire en cours).
let warmStart = true;
const LIVE_ROUTES = new Set(['', 'catalogue', 'sets', 'set', 'item', 'vendeurs', 'acompleter']);
async function loadItems(force = false) {
  if (cache && !force) return cache;
  if (warmStart && !force) {
    warmStart = false;
    const snap = readSnapshot();
    if (snap && snap.user && snap.user === user?.id) {
      cache = snap.items;
      fetchItems().then((fresh) => {
        if (JSON.stringify(fresh) === JSON.stringify(snap.items)) return;
        const name = location.hash.replace(/^#\/?/, '').split('/')[0];
        if (LIVE_ROUTES.has(name)) rerender();
      }).catch(() => {});
      return cache;
    }
  }
  warmStart = false;
  return fetchItems();
}
async function fetchItems() {
  const gen = cacheGen;
  let items, values;
  try {
    [items, values] = await Promise.all([
      selectAll(() => sb.from('items').select('*').order('created_at', { ascending: false })),
      selectAll(() => sb.from('item_values').select('*')),
    ]);
  } catch (e) {
    // Pas de réseau : dernière copie gardée sur le téléphone, en lecture seule
    const snap = (isNetErr(e) || !navigator.onLine) && readSnapshot();
    if (!snap) throw e;
    setOffline(snap.saved_at);
    cache = snap.items;
    return cache;
  }
  const byId = new Map(values.map((v) => [v.item_id, v]));
  const fresh = items.map((i) => ({ ...i, current: byId.get(i.id) ?? null }));
  setOffline(null);
  if (gen !== cacheGen) return fresh;
  cache = fresh;
  saveSnapshot(cache);
  return cache;
}

// Hors ligne : copie de la collection (éléments et valeurs actuelles) gardée sur le téléphone à chaque chargement,
// pour consulter et chercher sans réseau. Effacée à la déconnexion.
const SNAPSHOT_KEY = 'collection-hors-ligne';
function saveSnapshot(items) {
  try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ user: user?.id, saved_at: new Date().toISOString(), items })); } catch { /* stockage plein : tant pis */ }
}
function readSnapshot() {
  try {
    const snap = JSON.parse(localStorage.getItem(SNAPSHOT_KEY));
    return snap && Array.isArray(snap.items) && (!user || snap.user === user.id) ? snap : null;
  } catch { return null; }
}
let offlineSince = null;
function setOffline(savedAt) {
  offlineSince = savedAt;
  const el = document.getElementById('offline');
  if (!el) return;
  el.hidden = !savedAt;
  if (savedAt) {
    const d = new Date(savedAt);
    el.textContent = `Hors ligne : collection du ${d.toLocaleDateString('fr-FR')} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}, en lecture seule.`;
  }
}
// Retour du réseau : on recharge les données fraîches
window.addEventListener('online', () => {
  if (!offlineSince) return;
  invalidate();
  historyCache = null;
  route();
});
// Génération : une réponse partie avant une modification ne doit pas remplacer les données d'après
let cacheGen = 0;
const invalidate = () => { cache = null; cacheGen++; };

const photoUrls = new Map();
async function photoUrl(path) {
  if (!path) return null;
  if (photoUrls.has(path)) return photoUrls.get(path);
  const { data } = await sb.storage.from('photos').createSignedUrl(path, 3600);
  const url = data?.signedUrl ?? null;
  photoUrls.set(path, url);
  return url;
}

async function uploadPhoto(file) {
  const blob = await resizeImage(file, 1400);
  const path = `${user.id}/${crypto.randomUUID()}.jpg`;
  const { error } = await sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg' });
  if (error) throw error;
  return path;
}

function resizeImage(file, max) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Image illisible'))), 'image/jpeg', 0.82);
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => reject(new Error('Image illisible'));
    img.src = URL.createObjectURL(file);
  });
}

// ---------------------------------------------------------------------------
// TCGdex
// ---------------------------------------------------------------------------
let setNames = null;
async function getSetNames() {
  if (setNames) return setNames;
  try {
    const sets = await (await fetch(`${TCGDEX}/sets`)).json();
    setNames = new Map(sets.map((s) => [s.id, setLabel(s.name)]));
  } catch {
    setNames = new Map();
  }
  return setNames;
}
const setIdOf = (cardId) => cardId.slice(0, cardId.lastIndexOf('-'));

// « Pikachu 173 » ou « Pikachu 173/165 » : le dernier mot s'il contient un chiffre est le numéro
async function searchCards(query) {
  const q = query.trim();
  if (q.length < 2) return [];
  let name = q, number = null;
  const m = q.match(/^(.*\S)\s+([A-Za-z]{0,4}\d+[A-Za-z]?)(?:\/\S+)?$/);
  if (m) { name = m[1]; number = m[2]; }
  const params = new URLSearchParams({ name });
  if (number) params.set('localId', number);
  let res = await (await fetch(`${TCGDEX}/cards?${params}`)).json();
  // Les numéros à zéros (006) : on retente sans les zéros, puis par nom seul
  if (number && (!Array.isArray(res) || !res.length)) {
    params.set('localId', number.replace(/^0+(?=\d)/, ''));
    res = await (await fetch(`${TCGDEX}/cards?${params}`)).json();
  }
  return Array.isArray(res) ? res.slice(0, 60) : [];
}

// ---------------------------------------------------------------------------
// Catalogue Cardmarket du scellé (data/scelle.json, mis à jour chaque jour)
// ---------------------------------------------------------------------------
// Libellés d'extension harmonisés : nom TCGdex → libellé utilisé dans la collection
const SET_LABELS = {
  'Collection Classique 30ᵉ Anniversaire': '30ᵉ Anniversaire — Collection Classique',
  'MEP Black Star Promos': 'Promo MEP',
  'SVP Black Star Promos': 'Promo SVP',
  'Majesté Des Dragons': 'Majesté des Dragons',
  'Célébrations Collection Classique': 'Célébrations — Collection Classique',
};
const setLabel = (n) => (n ? SET_LABELS[n] ?? n : n);
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// Recherche par mots : sans accents ni majuscules, tiret et apostrophe comptent comme des espaces
// (« Pikachu ex » trouve « Pikachu-ex », et un espace en trop ne change rien)
const searchNorm = (s) => norm(s).replace(/[-‐–'’]/g, ' ');
const queryWords = (q) => searchNorm(q).split(/\s+/).filter(Boolean);
let sealedCatalog = null;
async function getSealedCatalog() {
  if (sealedCatalog) return sealedCatalog;
  const data = await (await fetch('data/scelle.json', { cache: 'no-cache' })).json();
  // price : prix moyen de vente Cardmarket, à défaut tendance
  // ref : médiane du prix sur les 30 derniers jours (hors aujourd'hui), refDays : nombre de jours relevés
  // tp : produit TCGplayer du même nom (image) ; setId : extension TCGdex, dont le logo sert d'image à défaut
  const products = data.products.map(([id, en, fr, type, set, price, low, kw, trend, ref, refDays, tp, setId]) => ({ setId,
    id, en, fr: fr || en, type, set, price, low, trend, ref: ref ?? null, refDays: refDays ?? 0, img: typeof tp === 'string' ? tp : tcgplayerImage(tp), hay: norm(`${en} ${fr} ${type} ${set} ${kw ?? ''}`),
  }));
  sealedCatalog = { updated: data.updated, products, byId: new Map(products.map((p) => [p.id, p])) };
  return sealedCatalog;
}
async function searchSealed(query) {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length || query.trim().length < 2) return [];
  const { products } = await getSealedCatalog();
  return products.filter((p) => words.every((w) => p.hay.includes(w))).slice(0, 40);
}
// Type affiché d'un produit du catalogue (Cardmarket classe les tri-packs et mini-tins plus largement)
function sealedType(p) {
  if (/ultra.?premium/i.test(`${p.en} ${p.fr}`)) return 'UPC';
  if (/Tri-pack|3-Pack/i.test(`${p.en} ${p.fr}`)) return 'Tri-pack';
  if (p.type === 'Blister' && /2-Pack|Duo|Klappblister/i.test(`${p.en} ${p.fr}`)) return 'Duo-pack';
  if (/Mini-tin/.test(p.fr)) return 'Mini-tin';
  if (/Bundle/i.test(`${p.en} ${p.fr}`)) return 'Bundle';
  return PRODUCT_TYPES.includes(p.type) ? p.type : 'Autre';
}
// Ajustement en % du prix automatique (langue, état) : -90 à +500
function parseAdjust(v) {
  const s = String(v ?? '').trim().replace(/\s|%/g, '').replace('−', '-').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= -90 || n > 500) throw new Error('ajustement : un pourcentage entre −90 et +500');
  return n === 0 ? null : Math.round(n * 100) / 100;
}
const applyAdjust = (value, adj) => round2(Number(value) * (1 + (Number(adj) || 0) / 100));
const fmtAdjust = (adj) => `${adj > 0 ? '+' : ''}${String(adj).replace('.', ',')} %`;
// Coût de revient d'une ligne : prix d'achat × quantité + frais d'achat (port, commission)
const costOf = (i) => (i.purchase_price == null && i.purchase_fees == null ? null : Number(i.purchase_price ?? 0) * i.quantity + Number(i.purchase_fees ?? 0));
// Vente : prix unitaire × quantité − frais de vente
const isSold = (i) => !!i.sold_date;
// Scellé ouvert : sort de la collection comme un objet vendu, sans montant de vente
const isOpened = (i) => !!i.opened_date;
const isOut = (i) => isSold(i) || isOpened(i);
// Bilan d'une ouverture : cartes tirées de ce produit (opened_from), valeur actuelle ou montant de vente
const pullsOf = (o, items) => items.filter((x) => x.opened_from === o.id);
const pullValue = (x) => (isSold(x) ? proceedsOf(x) : x.current ? Number(x.current.value) * x.quantity : 0);
const openingLabel = (o) => `${o.name} — ouvert le ${frDate(o.opened_date)}${o.quantity > 1 ? ` (${o.quantity})` : ''}`;
const proceedsOf = (i) => Number(i.sold_price ?? 0) * i.quantity - Number(i.sold_fees ?? 0);
const sealedPrice = (p) => (p?.price ? { value: p.price, low: p.low ?? null, avg30: null } : null);
const SOURCE_LABEL = { tcgdex: 'Cardmarket', cardmarket: 'Cardmarket', psa: 'Ventes PSA (eBay US)', manuel: 'Manuel' };

// ---------------------------------------------------------------------------
// Routeur
// ---------------------------------------------------------------------------
const routes = {
  '': viewDashboard,
  catalogue: viewCatalogue,
  sets: viewSets,
  set: viewSet,
  ajouter: viewAdd,
  item: viewItem,
  modifier: viewEdit,
  donnees: viewData,
  souhaits: viewWishlist,
  opportunites: viewOpportunities,
  series: viewSeries,
  vendeurs: viewSellers,
  acompleter: viewTodo,
  lot: viewBulk,
  assurance: viewInsurance,
  recherche: viewSearch, motdepasse: viewNewPassword,
};

// ---------------------------------------------------------------------------
// Recherche globale (loupe de l'en-tête) : ma collection, mes souhaits, toutes les cartes (TCGdex), le scellé (Cardmarket)
// ---------------------------------------------------------------------------
let searchQ = '';
async function viewSearch() {
  app.innerHTML = `
    <h2>Rechercher</h2>
    <input id="gq" type="search" placeholder="Nom, extension ou numéro (ex. Dracaufeu, Pikachu 173, Célébrations)" autocomplete="off" value="${esc(searchQ)}">
    <div id="gres"><p class="muted small">Cherche à la fois dans ta collection, tes souhaits, toutes les cartes et le scellé Cardmarket.</p></div>`;
  const input = document.getElementById('gq'), out = document.getElementById('gres');
  input.focus();
  let [items, wishes] = await Promise.all([loadItems(), loadWishes().catch(() => [])]);
  const has = (hay, words) => words.every((w) => hay.includes(w));
  const wishedCard = (id) => wishes.find((w) => w.kind !== 'scelle' && w.tcgdex_id === id);
  const wishedCm = (id) => wishes.find((w) => w.kind === 'scelle' && Number(w.cardmarket_id) === id);
  const wishBtn = (w, attr) => `<button type="button" class="link wishbtn${w ? ' on' : ''}" ${attr}>${w ? '♥ Dans mes souhaits' : '♡ Souhait'}</button>`;
  // Ajout ou retrait d'un souhait depuis les résultats (cartes : fiche TCGdex pour l'extension et le numéro)
  out.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-wcard], [data-wcm]');
    if (!b) return;
    e.preventDefault();
    b.disabled = true;
    const isCard = 'wcard' in b.dataset;
    const cur = isCard ? wishedCard(b.dataset.wcard) : wishedCm(Number(b.dataset.wcm));
    if (cur) {
      const { error } = await sb.from('wishlist').delete().eq('id', cur.id);
      if (error) { b.disabled = false; return toast('Erreur : ' + error.message); }
      wishes = wishes.filter((w) => w !== cur);
      toast('Retiré de tes souhaits');
    } else {
      let row;
      if (isCard) {
        const c = await fetchCard(b.dataset.wcard).catch(() => null);
        if (!c) { b.disabled = false; return toast('TCGdex ne répond pas : réessaie plus tard.'); }
        const tp = (c.variants_detailed ?? []).map((v) => v.thirdParty?.tcgplayer).find(Boolean);
        row = { kind: 'carte', name: c.name, tcgdex_id: c.id, variant: null, set_name: setLabel(c.set?.name) ?? null,
          card_number: `${c.localId}${c.set?.cardCount?.official ? '/' + c.set.cardCount.official : ''}`,
          image_url: c.image ?? (tp ? tcgplayerImage(tp) : null), language: 'FR', target_price: null, notes: null };
      } else {
        const p = (await getSealedCatalog()).byId.get(Number(b.dataset.wcm));
        row = { kind: 'scelle', name: p.fr, cardmarket_id: p.id, set_name: p.set || null, language: 'FR', target_price: null, notes: null };
      }
      const { data, error } = await sb.from('wishlist').insert(row).select('*').single();
      if (error) { b.disabled = false; return toast('Erreur : ' + error.message); }
      wishes.unshift(data);
      toast('Ajouté à tes souhaits');
    }
    const w = isCard ? wishedCard(b.dataset.wcard) : wishedCm(Number(b.dataset.wcm));
    b.outerHTML = wishBtn(w, isCard ? `data-wcard="${esc(b.dataset.wcard)}"` : `data-wcm="${b.dataset.wcm}"`);
  });
  let seq = 0, timer = null;
  const run = async () => {
    const q = input.value.trim(), me = ++seq;
    searchQ = q;
    if (q.length < 2) { out.innerHTML = '<p class="muted small">Tape au moins 2 caractères.</p>'; return; }
    const words = queryWords(q);
    const mine = items.filter((i) => has(searchNorm(`${i.name} ${i.set_name ?? ''} ${i.card_number ?? ''} ${i.product_type ?? ''} ${i.tcgdex_id ?? ''}`), words))
      .sort((a, b) => (b.current?.value ?? 0) * b.quantity - (a.current?.value ?? 0) * a.quantity);
    const wish = wishes.filter((w) => has(searchNorm(`${w.name} ${w.set_name ?? ''} ${w.card_number ?? ''}`), words));
    const section = (title, n, body, more = '') => `<section class="gsec"><h3>${title} <span class="muted small">${n}</span></h3>${body}${more}</section>`;
    const head = () => `
      ${section('Ma collection', mine.length, mine.length ? itemList(mine.slice(0, 20)) : '<p class="muted small">Rien dans ta collection.</p>',
        mine.length > 20 ? '<p class="muted small">Les 20 plus précieux ; affine ta recherche ou utilise le Catalogue pour tout voir.</p>' : '')}
      ${section('Mes souhaits', wish.length, wish.length ? `<ul class="list">${wish.slice(0, 10).map((w) => `<li><a href="#/souhaits">
        ${w.image_url ? `<img class="thumb" loading="lazy" referrerpolicy="no-referrer"${cardAttr(w)} onerror="thumbFail(this)" alt="" src="${esc(imgUrl(w.image_url))}">` : `<span class="thumb"${cardAttr(w)}></span>`}
        <span><span class="name">${flag(w.language)} ${esc(w.name)}</span><br><span class="sub">${esc([w.set_name, w.card_number].filter(Boolean).join(' · '))}</span></span>
        <span class="price"><span class="sub">cible</span><br>${w.target_price != null ? eur(w.target_price) : '—'}</span></a></li>`).join('')}</ul>` : '<p class="muted small">Aucun souhait.</p>')}`;
    out.innerHTML = head() + section('Toutes les cartes', '…', skeleton('list')) + section('Scellé Cardmarket', '…', skeleton('list'));
    hydrateThumbs();
    const ownedIds = new Set(items.filter((i) => !isOut(i)).map((i) => i.tcgdex_id).filter(Boolean));
    const ownedCm = new Set(items.filter((i) => !isOut(i) && i.category === 'scelle').map((i) => i.cardmarket_id));
    const [cards, sealedRaw, logos] = await Promise.all([searchCards(q).catch(() => null), searchSealed(q).catch(() => []), getSetLogos().catch(() => ({}))]);
    const logoOf = (p) => String((p.setId && logos[p.setId]) ?? '').split(' ').filter(Boolean).map(imgUrl);
    // Scellé : produits rattachés à une extension (éditions européennes) d'abord, puis du plus cher au moins cher
    // Langues suivies : français, anglais, japonais, chinois. Le coréen, le thaï et l'indonésien sont signalés dans le nom Cardmarket.
    const sealed = sealedRaw.filter((p) => !/\b(korean|thai|indonesian)\b/i.test(p.en)).sort((a, b) => (!!b.set - !!a.set) || (b.price ?? 0) - (a.price ?? 0));
    if (me !== seq || !out.isConnected) return;
    const cardHtml = cards == null ? '<p class="muted small">TCGdex ne répond pas : réessaie plus tard.</p>' : cards.length ? `<div class="results">${cards.slice(0, 24).map((c) => `
      <div class="rtile"><a href="#/ajouter/${encodeURIComponent(c.id)}" title="Ajouter cette carte">
        ${c.image ? `<img loading="lazy" alt="" src="${esc(imgUrl(c.image))}" onerror="thumbFail(this)" data-card="${esc(c.id)}" data-name="${esc(c.name)}">` : `<span class="noimg" data-card="${esc(c.id)}" data-name="${esc(c.name)}">${esc(c.name)}</span>`}
        <div class="cap">${esc(c.name)}<br><span class="muted">${esc(c.localId)} · ${esc(setIdOf(c.id))}</span>${ownedIds.has(c.id) ? '<br><strong class="up">✓ possédée</strong>' : ''}</div></a>
        ${wishBtn(wishedCard(c.id), `data-wcard="${esc(c.id)}"`)}</div>`).join('')}</div>
      ${cards.length > 24 ? '<p class="muted small">Les 24 premières : ajoute un numéro (ex. « Pikachu 173 ») pour affiner.</p>' : ''}
      <p class="muted small">Touche une carte pour l'ajouter à ta collection, ou « ♡ Souhait » pour la mettre dans tes souhaits.</p>` : '<p class="muted small">Aucune carte trouvée.</p>';
    const sealedHtml = sealed.length ? `<ul class="list">${sealed.slice(0, 15).map((p) => `<li><a href="${esc(cardmarketUrl(p.id))}" target="_blank" rel="noopener">
        ${p.img ? `<img class="thumb" loading="lazy" referrerpolicy="no-referrer" onerror="tileImgFail(this)" alt="" data-name="${esc(sealedType(p))}" data-alt="${esc(logoOf(p).join(' '))}" src="${esc(imgUrl(p.img))}">`
          : logoOf(p).length ? `<span class="thumb logo"><img loading="lazy" referrerpolicy="no-referrer" onerror="tileImgFail(this)" alt="" data-name="${esc(sealedType(p))}" data-alt="${esc(logoOf(p).slice(1).join(' '))}" src="${esc(logoOf(p)[0])}"></span>`
          : `<span class="thumb">${esc(sealedType(p))}</span>`}
        <span><span class="name">${esc(p.fr)}</span><br><span class="sub">${esc([sealedType(p), p.set, ownedCm.has(p.id) ? '✓ tu en possèdes' : null].filter(Boolean).join(' · '))}</span></span>
        <span class="price">${p.price != null ? eur(p.price) : '—'}<br><span class="sub">Cardmarket ›</span></span></a>
        <div class="sacts"><a href="#/ajouter/scelle:${p.id}">+ Ajouter à ma collection</a>${wishBtn(wishedCm(p.id), `data-wcm="${p.id}"`)}</div></li>`).join('')}</ul>` : '<p class="muted small">Aucun produit scellé trouvé.</p>';
    out.innerHTML = head() + section('Toutes les cartes', cards?.length ?? '', cardHtml) + section('Scellé Cardmarket', sealed.length, sealedHtml);
    hydrateThumbs();
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 350); });
  if (searchQ.length >= 2) run();
}

// Emplacements gris animés pendant un chargement, à la forme de la page attendue
const skBox = (h, w = '100%', more = '') => `<div class="sk" style="height:${h};width:${w}${more}"></div>`;
const skRep = (n, f) => Array.from({ length: n }, f).join('');
function skeleton(kind) {
  const inner = {
    dash: skBox('14px', '50%') + skBox('40px', '62%', ';margin:8px 0 6px') + skBox('12px', '38%')
      + `<div class="skgrid c3">${skRep(9, () => skBox('62px'))}</div>` + skBox('24px', '55%', ';margin:22px 0 10px') + skBox('230px'),
    grid: skBox('44px') + `<div class="skrow">${skRep(4, () => skBox('32px', '68px', ';border-radius:999px'))}</div>`
      + `<div class="skgrid c3">${skRep(9, () => `<div class="skcard">${skBox('auto', '100%', ';aspect-ratio:63/88')}${skBox('10px', '80%')}${skBox('10px', '50%')}</div>`)}</div>`,
    item: skBox('auto', '62%', ';max-width:260px;aspect-ratio:63/88;margin:4px auto 12px;border-radius:14px') + skBox('22px', '58%', ';margin:0 auto 10px')
      + `<div class="skrow center">${skRep(3, () => skBox('22px', '72px', ';border-radius:999px'))}</div>`
      + `<div class="skgrid c2">${skRep(4, () => skBox('70px'))}</div>` + skBox('200px', '100%', ';margin-top:18px'),
    sets: skBox('24px', '40%', ';margin-bottom:12px') + `<div class="skgrid c2">${skRep(6, () => skBox('150px'))}</div>`,
    list: skRep(6, () => `<div class="skline">${skBox('66px', '48px', ';border-radius:4px')}<div>${skBox('12px', '70%')}${skBox('10px', '45%', ';margin-top:8px')}</div>${skBox('14px', '54px')}</div>`),
    chart: skBox('100%', '100%', ';min-height:200px'),
  }[kind] ?? '';
  return `<div class="skel" aria-busy="true"><span class="sr">Chargement…</span>${inner}</div>`;
}
const SK_ROUTE = { recherche: 'list', '': 'dash', catalogue: 'grid', item: 'item', sets: 'sets', set: 'grid', opportunites: 'list', series: 'list', souhaits: 'list', acompleter: 'list', vendeurs: 'list' };

async function route(keepScroll = false) {
  if (!user) return viewLogin();
  if (recovering && !user.offline) return viewNewPassword();
  const [name, arg] = location.hash.replace(/^#\/?/, '').split('/');
  // Page lente à venir : la forme de la page remplace l'ancienne si rien n'a changé après 150 ms
  const before = app.firstElementChild;
  const skTimer = keepScroll === true ? null : setTimeout(() => {
    if (app.firstElementChild === before) app.innerHTML = skeleton(SK_ROUTE[name] ?? 'list');
  }, 150);
  document.querySelectorAll('nav.bottom a').forEach((a) => a.classList.toggle('active', a.dataset.route === (name === 'set' ? 'sets' : ['souhaits', 'vendeurs', 'acompleter', 'opportunites', 'series'].includes(name) ? '' : name === 'lot' ? 'catalogue' : name === 'assurance' ? 'donnees' : name)));
  const view = routes[name] ?? viewDashboard;
  try {
    await view(arg ? decodeURIComponent(arg) : undefined);
    clearTimeout(skTimer);
  } catch (e) {
    clearTimeout(skTimer);
    console.error(e);
    app.innerHTML = `<div class="notice">Erreur : ${esc(e.message ?? e)}</div>`;
  }
  if (keepScroll !== true) window.scrollTo(0, 0);
}
// Données fraîches arrivées : on redessine la page sans remonter en haut
function rerender() {
  const y = window.scrollY;
  route(true).then(() => window.scrollTo(0, y));
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------------------
// Connexion
// ---------------------------------------------------------------------------
function viewLogin() {
  document.getElementById('nav').hidden = true;
  document.getElementById('logout').hidden = true;
  app.innerHTML = `
    <form id="login" class="card stack">
      <h2>Connexion</h2>
      <div><label for="email">E-mail</label><input id="email" type="email" autocomplete="email" required></div>
      <div><label for="pw">Mot de passe</label><input id="pw" type="password" autocomplete="current-password" minlength="8" required></div>
      <button class="primary" type="submit">Se connecter</button>
      <button class="secondary" type="button" id="forgot">Mot de passe oublié ?</button>
      <button class="secondary" type="button" id="signup">Créer mon compte (première fois)</button>
      <p class="muted small">Une fois ton compte créé, désactive les inscriptions dans Supabase (voir le guide d'installation).</p>
    </form>`;
  const form = document.getElementById('login');
  const creds = () => ({ email: form.email.value.trim(), password: form.pw.value });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { error } = await sb.auth.signInWithPassword(creds());
    if (error) toast('Connexion impossible : ' + error.message);
  });
  document.getElementById('forgot').addEventListener('click', async () => {
    const email = form.email.value.trim();
    if (!email || !form.email.checkValidity()) { form.email.focus(); return toast('Écris d\'abord ton e-mail, puis touche « Mot de passe oublié ? ».', 5000); }
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    if (error) return toast('Envoi impossible : ' + error.message, 6000);
    toast('E-mail envoyé. Ouvre le lien reçu sur ce téléphone pour choisir un nouveau mot de passe.', 8000);
  });
  document.getElementById('signup').addEventListener('click', async () => {
    if (!form.reportValidity()) return;
    const { data, error } = await sb.auth.signUp(creds());
    if (error) return toast('Création impossible : ' + error.message);
    if (!data.session) toast('Compte créé. Valide l\'e-mail reçu, puis connecte-toi.', 6000);
  });
}

// Arrivée par le lien de l'e-mail : choix du nouveau mot de passe
function viewNewPassword() {
  app.innerHTML = `
    <form id="newpw" class="card stack">
      <h2>Nouveau mot de passe</h2>
      <div><label for="pw1">Nouveau mot de passe (8 caractères minimum)</label><input id="pw1" type="password" autocomplete="new-password" minlength="8" required></div>
      <div><label for="pw2">Répète-le</label><input id="pw2" type="password" autocomplete="new-password" minlength="8" required></div>
      <button class="primary" type="submit">Enregistrer</button>
    </form>`;
  const form = document.getElementById('newpw');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (form.pw1.value !== form.pw2.value) return toast('Les deux mots de passe sont différents.');
    const { error } = await sb.auth.updateUser({ password: form.pw1.value });
    if (error) return toast('Changement impossible : ' + error.message, 6000);
    recovering = false;
    toast('Mot de passe changé. Pense à l\'enregistrer dans ton téléphone.', 6000);
    location.hash = '#/';
    route();
  });
}

// ---------------------------------------------------------------------------
// Accueil
// ---------------------------------------------------------------------------
const RANGES = { '30 j': [30, 1], '90 j': [90, 1], '1 an': [365, 7], '3 ans': [1095, 14] };
let currentRange = '90 j';

// Regroupements possibles pour l'anneau de répartition. Au-delà de 7 parts,
// les plus petites sont réunies dans « Autres » (gris) : couleurs jamais réutilisées.
function groupValues(items, keyOf) {
  const sums = new Map();
  for (const i of items) {
    if (!i.current) continue;
    const k = keyOf(i) || 'Non renseigné';
    sums.set(k, (sums.get(k) ?? 0) + i.quantity * Number(i.current.value));
  }
  const sorted = [...sums].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  if (sorted.length <= 8) return sorted;
  const rest = sorted.slice(7).reduce((s, d) => s + d.value, 0);
  return [...sorted.slice(0, 7), { label: `Autres (${sorted.length - 7})`, value: rest, color: 'var(--cat-other)' }];
}
const SPLITS = {
  'Catégorie': (items) => {
    // Ordre et couleurs fixes par catégorie, quel que soit leur poids
    const by = groupValues(items, (i) => CATEGORIES[i.category]);
    return Object.values(CATEGORIES).map((l, n) => ({ label: l, value: by.find((d) => d.label === l)?.value ?? 0, color: `var(--cat-${n + 1})` }));
  },
  'Extension': (items) => groupValues(items, (i) => i.set_name),
  'Type': (items) => groupValues(items, (i) => (i.category === 'scelle' ? i.product_type || 'Scellé' : CATEGORIES[i.category])),
};
let currentSplit = 'Catégorie';

async function viewDashboard() {
  const everything = await loadItems();
  const items = everything.filter((i) => !isOut(i));
  const sold = everything.filter(isSold);
  const soldCosted = sold.filter((i) => costOf(i) != null);
  const realized = soldCosted.reduce((s, i) => s + proceedsOf(i) - costOf(i), 0);
  const soldUnits = sold.reduce((s, i) => s + i.quantity, 0);
  let total = 0, cost = 0, costCovered = 0, count = 0, unvalued = 0;
  const byCat = Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, 0]));
  for (const i of items) {
    count += i.quantity;
    if (i.current) {
      const v = i.quantity * Number(i.current.value);
      total += v;
      byCat[i.category] += v;
      if (costOf(i) != null) { cost += costOf(i); costCovered += v; }
    } else unvalued++;
  }
  // Produits ouverts : leur coût reste payé (les cartes tirées, à 0 €, en sont la contrepartie)
  const openedCost = everything.filter((i) => isOpened(i) && costOf(i) != null).reduce((s, i) => s + costOf(i), 0);
  cost += openedCost;
  const gain = costCovered - cost;
  const stale = items.filter((i) => i.current && staleNote(i)).sort((a, b) => (a.current?.date ?? '') .localeCompare(b.current?.date ?? ''));
  // Top 5 à l'unité : un objet en double ne passe pas devant une pièce plus chère, et sa valeur s'affiche pour un exemplaire
  const top = items.filter((i) => i.current).sort((a, b) => b.current.value - a.current.value).slice(0, 5).map((i) => ({ ...i, quantity: 1 }));

  app.innerHTML = `
    <section class="stack">
      <div>
        <div class="muted small">Valeur estimée de la collection</div>
        <div class="hero">${eur(total)}</div>
        <div class="muted small">${count} élément${count > 1 ? 's' : ''}${unvalued ? ` · ${unvalued} sans valeur` : ''}</div>
      </div>
      <div class="tiles${Object.keys(CATEGORIES).length > 3 ? ' cats4' : ''}">
        ${Object.entries(CATEGORIES).map(([k, l]) => `<a class="tile" href="#/catalogue/${k}"><div class="label">${l} ›</div><div class="val">${Object.keys(CATEGORIES).length > 3 ? eur0(byCat[k]) : eur(byCat[k])}</div></a>`).join('')}
      </div>
    </section>
    <div class="tiles mini">
      <a class="tile" href="#/vendeurs" title="Plus-value latente sur les éléments dont tu as saisi le prix d'achat, frais inclus, coût des produits scellés ouverts compris ; détail par vendeur">
        <div class="label">Plus-value ›</div>
        <div class="val ${cost > 0 ? (gain >= 0 ? 'up' : 'down') : ''}">${cost > 0 ? signed0(gain) : '—'}</div>
        <div class="sub">${cost > 0 ? `payé ${eur0(cost)}` : 'aucun prix d\'achat'}</div>
        ${cost > 0 && total > 0 && costCovered / total < 0.995 ? `<div class="sub" title="Part de la valeur de la collection dont le prix d'achat est connu : le reste n'entre pas dans la plus-value">sur ${Math.round((costCovered / total) * 100)} % valeur</div>` : ''}</a>
      ${sold.length ? `<a class="tile" href="#/catalogue/vendus" title="Ventes : montant net ; plus-value réalisée sur celles dont tu as saisi le prix d'achat">
        <div class="label">Ventes ›</div>
        <div class="val ${soldCosted.length ? (realized >= 0 ? 'up' : 'down') : ''}">${soldCosted.length ? signed0(realized) : eur0(sold.reduce((t, i) => t + proceedsOf(i), 0))}</div>
        <div class="sub">${soldUnits} vendu${soldUnits > 1 ? 's' : ''}</div></a>` : ''}
      <a class="tile" href="#/souhaits" id="wishtile">
        <div class="label">Souhaits ›</div>
        <div class="val">…</div>
        <div class="sub">&nbsp;</div></a>
      <a class="tile" href="#/acompleter">
        <div class="label">À compléter ›</div>
        <div class="val" id="todoval">${todoCount(items)}</div>
        <div class="sub" id="todosub">élément${todoCount(items) > 1 ? 's' : ''}</div></a>
      <a class="tile" href="#/opportunites" id="opptile" title="Produits et cartes nettement sous leur prix habituel">
        <div class="label">Opportunités ›</div>
        <div class="val">…</div>
        <div class="sub">&nbsp;</div></a>
      <a class="tile" href="#/series" title="Note S / A / B / C de chaque extension, calculée chaque jour sur les prix Cardmarket">
        <div class="label">Séries ›</div>
        <div class="val">S → C</div>
        <div class="sub">note du marché</div></a>
      <a class="tile" href="#" id="vartile" title="Variations de plus de ${ALERT.pct} % en ${ALERT.days} jours : touche pour afficher la liste">
        <div class="label">Variations ›</div>
        <div class="val">…</div>
        <div class="sub">&gt; ${ALERT.pct} % en ${ALERT.days} j</div></a>
      <a class="tile" href="#" id="trendtile" title="Effet des prix sur 30 jours, achats et ventes de la période exclus : touche pour voir le détail">
        <div class="label">Marché 30 j ›</div>
        <div class="val">…</div>
        <div class="sub">&nbsp;</div></a>
    </div>
    <div id="alerts" hidden></div>
    ${stale.length ? `<details class="card reminder">
      <summary><strong>${stale.length} valeur${stale.length > 1 ? 's' : ''} à mettre à jour</strong>
        <span class="muted small">: saisie${stale.length > 1 ? 's' : ''} à la main il y a plus de 3 mois</span></summary>
      ${itemList(stale, staleNote)}
    </details>` : ''}
    <h2>Répartition de la valeur</h2>
    <div class="seg" id="splits">${Object.keys(SPLITS).map((k) => `<button aria-pressed="${k === currentSplit}">${k}</button>`).join('')}</div>
    <div class="card" id="donut"></div>
    <h2>Évolution de la valeur totale</h2>
    <div class="seg" id="ranges">${Object.keys(RANGES).map((r) => `<button aria-pressed="${r === currentRange}">${r}</button>`).join('')}</div>
    <div class="card"><div class="chart" id="chart">${skeleton('chart')}</div></div>
    <h2 id="moves-title">Ce qui bouge</h2>
    <div class="seg" id="moves-range">${Object.keys(MOVE_RANGES).map((r) => `<button aria-pressed="${r === currentMove}">${r}</button>`).join('')}</div>
    <div id="moves">${skeleton('list')}</div>
    <div id="topobj"><details class="card fold"><summary><strong>Top 5 objets</strong><span class="muted small">sur ${items.filter((i) => i.current).length}</span></summary>
    ${top.length ? itemList(top) : '<p class="muted">Ajoute des éléments pour commencer.</p>'}</details></div>
    <div id="setrank"></div>
    <div class="tiles opptiles" id="movetiles"></div>
    <div id="movebody"></div>
    <details class="howto small muted"><summary>ⓘ D'où viennent les valeurs ?</summary><p>Valeurs : moyenne des ventes Cardmarket sur 30 jours via TCGdex pour les cartes, prix moyen de vente du guide de prix Cardmarket pour le scellé associé à un produit, avec ton ajustement éventuel (langue, état), prix médian des ventes PSA pour les gradées PSA liées à TCGplayer, valeur saisie à la main sinon.</p></details>
    <p class="lastrun small" id="lastrun">Dernier relevé des prix : …</p>`;
  hydrateThumbs();
  // Compteur « À compléter » recalculé une fois le catalogue scellé connu (photos du catalogue)
  getSealedCatalog().then(() => {
    const v = document.getElementById('todoval'), n = todoCount(items);
    if (v) { v.textContent = n; document.getElementById('todosub').textContent = `élément${n > 1 ? 's' : ''}`; }
  }).catch(() => {});
  showAlerts(items);
  showTrend(items, total);
  showSetRank(items);
  showWishSummary();
  showOppSummary();
  document.getElementById('vartile').addEventListener('click', (e) => {
    e.preventDefault();
    const el = document.getElementById('alerts');
    el.hidden = !el.hidden;
  });
  showLastRun();

  const drawDonut = () => donutChart(document.getElementById('donut'), SPLITS[currentSplit](items));
  document.getElementById('splits').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    currentSplit = e.target.textContent;
    document.querySelectorAll('#splits button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    drawDonut();
  });
  drawDonut();

  const drawChart = async () => {
    const [days, step] = RANGES[currentRange];
    let { data, error } = await sb.rpc('collection_history', { p_from: daysAgo(days), p_step: step });
    const el = document.getElementById('chart');
    if (!el) return;
    // Courbe gardée sur le téléphone, pour l'afficher hors ligne
    const key = `courbe:${currentRange}`;
    if (!error) { try { localStorage.setItem(key, JSON.stringify(data)); } catch { /* stockage plein */ } }
    else if (isNetErr(error)) {
      try { data = JSON.parse(localStorage.getItem(key)); } catch { data = null; }
      if (!data) { el.innerHTML = '<p class="muted small">Courbe indisponible hors ligne : elle s\'affichera au retour du réseau.</p>'; return; }
      error = null;
    }
    if (error) { el.innerHTML = `<p class="muted small">${esc(error.message)}</p>`; return; }
    // On ignore les jours précédant le premier relevé
    const pts = data.map((r) => ({ d: r.d, v: Number(r.total) }));
    const first = pts.findIndex((p) => p.v > 0);
    lineChart(el, first < 0 ? [] : pts.slice(first), { label: 'Valeur totale' });
  };
  refreshMoveTiles('topobj');
  document.getElementById('movetiles').addEventListener('click', (e) => {
    const t = e.target.closest('[data-key]');
    if (!t) return;
    const open = t.getAttribute('aria-pressed') !== 'true';
    document.querySelectorAll('#movebody details').forEach((d) => { d.open = open && d.dataset.key === t.dataset.key; });
    syncMoveTiles();
  });
  showMoves(items);
  // Tuile « Marché 30 j » : ouvre le détail des hausses et baisses sur 30 jours
  document.getElementById('trendtile').addEventListener('click', async (e) => {
    e.preventDefault();
    currentMove = '30 jours';
    document.querySelectorAll('#moves-range button').forEach((b) => b.setAttribute('aria-pressed', b.textContent === currentMove));
    await showMoves(items);
    document.querySelectorAll('#movebody details').forEach((d) => { d.open = ['Hausses', 'Baisses'].includes(d.dataset.key); });
    syncMoveTiles();
    document.getElementById('moves-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('moves-range').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    currentMove = e.target.textContent;
    document.querySelectorAll('#moves-range button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    showMoves(items);
  });
  document.getElementById('ranges').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    currentRange = e.target.textContent;
    document.querySelectorAll('#ranges button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    drawChart();
  });
  drawChart();
}

// Variations : valeur actuelle comparée à celle d'il y a N jours (règles dans prix.js : movesAt).
const MOVE_RANGES = { '7 jours': 7, '30 jours': 30 };
let currentMove = '7 jours';
let historyCache = null;
function loadHistory() {
  historyCache ??= selectAll(() => sb.from('price_history').select('item_id,date,value,source').order('id'));
  return historyCache.catch((e) => { historyCache = null; throw e; });
}
const computeMoves = (items, hist, days) => movesAt(items, hist, today(), days);
const moveRow = (m) => `<li><a href="#/item/${m.i.id}"><span>${flag(m.i.language)} ${esc(m.i.name)}${m.i.quantity > 1 ? ` <span class="muted">×${m.i.quantity}</span>` : ''}<br><span class="sub">${esc(describe(m.i))}</span></span>
    <span class="price ${m.delta > 0 ? 'up' : 'down'}">${m.delta > 0 ? '+' : ''}${eur(m.delta)}<br><span class="sub">${m.pct > 0 ? '+' : ''}${m.pct.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %</span></span></a></li>`;
async function showMoves(items) {
  const el = document.getElementById('moves');
  if (!el) return;
  let hist;
  try { hist = await loadHistory(); } catch (e) {
    el.innerHTML = `<p class="muted small">${isNetErr(e) ? 'Variations indisponibles hors ligne : elles s\'afficheront au retour du réseau.' : esc(e.message ?? e)}</p>`;
    refreshMoveTiles('moves');
    return;
  }
  const { ref, moves } = computeMoves(items, hist, MOVE_RANGES[currentMove]);
  if (!moves) { el.innerHTML = `<p class="muted small">Pas encore d'historique comparable : la méthode de prix a changé le ${frDate(PRICE_BASIS_DATE)}. Les variations apparaîtront dès demain.</p>`; refreshMoveTiles('moves'); return; }
  const row = moveRow;
  const up = moves.filter((m) => m.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 5);
  const down = moves.filter((m) => m.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 5);
  const net = moves.reduce((s, m) => s + m.delta, 0);
  el.innerHTML = moves.length ? `
    <p class="small">Depuis le ${frDate(ref)} : <strong class="${net >= 0 ? 'up' : 'down'}">${net >= 0 ? '+' : ''}${eur(net)}</strong> sur ${moves.length} élément${moves.length > 1 ? 's' : ''} dont la valeur a changé.</p>
    ${up.length ? `<details class="card fold"><summary><strong>Hausses</strong><span class="small up">${up.length} élément${up.length > 1 ? 's' : ''}</span></summary><ul class="list moves">${up.map(row).join('')}</ul></details>` : ''}
    ${down.length ? `<details class="card fold"><summary><strong>Baisses</strong><span class="small down">${down.length} élément${down.length > 1 ? 's' : ''}</span></summary><ul class="list moves">${down.map(row).join('')}</ul></details>` : ''}`
    : `<p class="muted small">Aucune variation depuis le ${frDate(ref)}.</p>`;
  refreshMoveTiles('moves');
}

// « Ce qui bouge » en tuiles : Hausses, Baisses, Top 5 objets, Top 10 extensions.
// Les volets sont déplacés sous les tuiles ; une tuile ouvre son volet (un seul à la fois).
const MOVE_ORDER = ['Hausses', 'Baisses', 'Top 5 objets', 'Top 10 extensions'];
function refreshMoveTiles(src) {
  const from = document.getElementById(src), body = document.getElementById('movebody');
  if (!from || !body) return;
  body.querySelectorAll(`details[data-src="${src}"]`).forEach((d) => d.remove());
  for (const d of from.querySelectorAll('details.fold')) {
    d.dataset.src = src;
    d.dataset.key = d.querySelector('summary strong')?.textContent ?? '';
    d.classList.add('astile');
    body.append(d);
  }
  [...body.children].sort((a, b) => MOVE_ORDER.indexOf(a.dataset.key) - MOVE_ORDER.indexOf(b.dataset.key)).forEach((d) => body.append(d));
  syncMoveTiles();
}
function syncMoveTiles() {
  const tiles = document.getElementById('movetiles');
  if (!tiles) return;
  tiles.innerHTML = [...document.querySelectorAll('#movebody details')].map((d) => {
    const sub = d.querySelector('summary span');
    return `<button class="tile" type="button" data-key="${esc(d.dataset.key)}" aria-pressed="${d.open}">
      <div class="label">${esc(d.dataset.key)}</div><div class="val ${sub?.classList.contains('up') ? 'up' : sub?.classList.contains('down') ? 'down' : ''}">${esc(sub?.textContent ?? '')}</div></button>`;
  }).join('');
}

// Top extensions : valeur détenue par extension. Scellé sans extension saisie : celle du catalogue Cardmarket.
async function showSetRank(items) {
  const el = document.getElementById('setrank');
  if (!el) return;
  const cat = items.some((i) => i.category === 'scelle' && !i.set_name && i.cardmarket_id) ? await getSealedCatalog().catch(() => null) : null;
  const bySet = new Map();
  for (const i of items) {
    const name = i.set_name || (i.category === 'scelle' && cat?.byId.get(Number(i.cardmarket_id))?.set) || null;
    if (!i.current || !name) continue;
    const s = bySet.get(name) ?? { name, value: 0, n: 0 };
    s.value += i.quantity * Number(i.current.value); s.n += i.quantity;
    bySet.set(name, s);
  }
  const sets = [...bySet.values()].sort((a, b) => b.value - a.value);
  if (!sets.length || !document.body.contains(el)) return;
  const TOP = 10;
  el.innerHTML = `<details class="card fold"><summary><strong>Top 10 extensions</strong><span class="muted small">sur ${sets.length}</span></summary>
    <ol class="setrank">${sets.map((s, n) => `<li${n >= TOP ? ' class="more" hidden' : ''}><a href="#/catalogue" data-set="${esc(s.name)}"><span class="name">${esc(s.name)} ›</span><span class="v">${eur0(s.value)}</span><span class="muted small">${s.n} objet${s.n > 1 ? 's' : ''}</span></a></li>`).join('')}</ol>
    ${sets.length > TOP ? `<button type="button" class="secondary" id="setmore">Voir les ${sets.length - TOP} autres extensions</button>` : ''}</details>`;
  document.getElementById('setmore')?.addEventListener('click', (e) => {
    const more = el.querySelectorAll('.setrank li.more');
    const show = more[0]?.hidden;
    more.forEach((li) => { li.hidden = !show; });
    e.target.textContent = show ? 'Afficher seulement le top 10' : `Voir les ${sets.length - TOP} autres extensions`;
  });
  // Touche une extension : catalogue filtré sur cette extension (cartes, gradées et scellé)
  el.querySelector('.setrank').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-set]');
    if (!a) return;
    Object.assign(catState, { cat: '', sub: '', q: '', set: a.dataset.set, sort: 'valeur' });
  });
  refreshMoveTiles('setrank');
}

// Tuile « Marché 30 j » : variation de valeur due aux prix seuls (mêmes règles que « Ce qui bouge »)
async function showTrend(items, total) {
  const el = document.getElementById('trendtile');
  if (!el) return;
  let hist;
  try { hist = await loadHistory(); } catch { el.querySelector('.val').textContent = '—'; return; }
  const { moves } = computeMoves(items, hist, 30);
  if (!document.body.contains(el)) return;
  if (!moves) { el.querySelector('.val').textContent = '—'; el.querySelector('.sub').textContent = 'pas encore d\'historique'; return; }
  const net = moves.reduce((s, m) => s + m.delta, 0);
  const base = total - net;
  el.querySelector('.val').className = `val ${net >= 0 ? 'up' : 'down'}`;
  el.querySelector('.val').textContent = signed0(net);
  el.querySelector('.sub').textContent = base > 0 ? `${net >= 0 ? '+' : ''}${(100 * net / base).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %` : '';
}

// Alertes : seuils dans prix.js (ALERT)
async function showAlerts(items) {
  const el = document.getElementById('alerts');
  if (!el) return;
  let hist;
  try { hist = await loadHistory(); } catch { return; }
  const { moves } = computeMoves(items, hist, ALERT.days);
  const hits = (moves ?? []).filter(isAlert).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
  if (!document.body.contains(el)) return;
  // Tuile « Variations » : nombre d'alertes ; la liste s'ouvre en touchant la tuile
  const tile = document.getElementById('vartile');
  if (tile) {
    tile.querySelector('.val').textContent = hits.length;
    tile.querySelector('.val').className = `val ${hits.length ? 'warn' : ''}`;
  }
  el.innerHTML = hits.length
    ? `<div class="card alert"><strong>⚠ ${hits.length} variation${hits.length > 1 ? 's' : ''} de plus de ${ALERT.pct} % en ${ALERT.days} jours</strong>
    <ul class="list moves">${hits.map(moveRow).join('')}</ul></div>`
    : `<div class="card"><p class="muted small">Aucune variation de plus de ${ALERT.pct} % en ${ALERT.days} jours.</p></div>`;
}

// À compléter : ce qui manque à chaque élément de la collection
const MISSING = {
  valeur: 'Sans valeur',
  lien: 'Non relié',
  achat: 'Sans prix d\'achat',
  image: 'Sans image',
};
// Scellé relié à Cardmarket : la photo vient du catalogue, sans être enregistrée sur la ligne
const hasCatalogImage = (i) => i.category === 'scelle' && !!i.cardmarket_id && !!sealedCatalog?.byId.get(Number(i.cardmarket_id))?.img;
function missingOf(i) {
  const m = [];
  const linked = (['scelle', 'jumbo'].includes(i.category) && i.cardmarket_id) || (i.category === 'carte' && (i.tcgdex_id || i.cardmarket_id)) || (i.category === 'gradee' && /^psa$/i.test(i.grader ?? '') && i.tcgplayer_id) || (i.category === 'jumbo' && i.tcgplayer_id);
  if (!i.current) m.push(['valeur', linked ? 'prix au prochain relevé' : 'sans valeur']);
  if (i.category === 'scelle' && !i.cardmarket_id) m.push(['lien', 'non relié à Cardmarket']);
  if (i.category === 'carte' && !i.tcgdex_id && !i.cardmarket_id) m.push(['lien', 'non reliée (ni TCGdex ni Cardmarket)']);
  if (i.category === 'gradee' && /^psa$/i.test(i.grader ?? '') && !i.tcgplayer_id) m.push(['lien', 'PSA sans fiche TCGplayer']);
  if (i.purchase_price == null) m.push(['achat', 'sans prix d\'achat']);
  if (!i.image_url && !i.photo_path && !hasCatalogImage(i)) m.push(['image', 'sans image']);
  return m;
}
let todoFilter = '';
// Ordre de la page À compléter : les plus chers d'abord (ils pèsent le plus dans la plus-value), ou les derniers ajoutés
let todoSort = 'valeur';
const todoCount = (items) => items.filter((i) => missingOf(i).length).length;
async function viewTodo() {
  const [all] = await Promise.all([loadItems(), getSealedCatalog().catch(() => null)]);
  const items = all.filter((i) => !isOut(i));
  app.innerHTML = `<h2>À compléter</h2><p class="muted small" style="margin-top:0">Ce qui manque à chaque élément : valeur, lien vers Cardmarket ou TCGdex, prix d'achat, image.</p><div class="selrow"><span></span>${selToggle()}</div><div id="todo"></div>`;
  bindSelToggle();
  showTodo(items);
  hydrateThumbs();
}
function showTodo(items) {
  const el = document.getElementById('todo');
  if (!el) return;
  const all = items.map((i) => ({ i, m: missingOf(i) })).filter((x) => x.m.length);
  if (!all.length) { el.innerHTML = '<p class="muted">Rien à compléter : tout est renseigné.</p>'; return; }
  const counts = Object.fromEntries(Object.keys(MISSING).map((k) => [k, all.filter((x) => x.m.some(([c]) => c === k)).length]));
  const worth = (i) => (i.current ? Number(i.current.value) * i.quantity : -1);
  const list = all.filter((x) => !todoFilter || x.m.some(([c]) => c === todoFilter));
  if (todoSort === 'valeur') list.sort((a, b) => worth(b.i) - worth(a.i));
  const notes = new Map(list.map((x) => [x.i.id, x.m.map(([, t]) => t).join(' · ')]));
  el.innerHTML = `
    <div class="seg" id="todofilter">${[['', 'Tout', all.length], ...Object.entries(MISSING).filter(([k]) => counts[k]).map(([k, l]) => [k, l, counts[k]])].map(([k, l, n]) => `<button data-f="${k}" aria-pressed="${todoFilter === k}">${l} <span class="n">${n}</span></button>`).join('')}</div>
    <div class="seg" id="todosort"><button data-s="valeur" aria-pressed="${todoSort === 'valeur'}">Plus chers d'abord</button><button data-s="ajout" aria-pressed="${todoSort === 'ajout'}">Ordre d'ajout</button></div>
    ${itemList(list.map((x) => x.i), (i) => notes.get(i.id))}`;
  selectable(el, () => list.map((x) => x.i));
  el.querySelector('#todosort').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    todoSort = b.dataset.s;
    showTodo(items);
    hydrateThumbs();
  });
  el.querySelector('#todofilter').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    todoFilter = b.dataset.f;
    showTodo(items);
    hydrateThumbs();
  });
}

// Rappel : valeur manuelle de plus de 3 mois, ou aucune valeur
const STALE_DAYS = 90;
const frDate = (d) => new Date(d + 'T00:00:00').toLocaleDateString('fr-FR');
function staleNote(i) {
  if (!i.current) return 'aucune valeur';
  if (i.current.source !== 'manuel' || i.current.date >= daysAgo(STALE_DAYS)) return null;
  const months = Math.floor((Date.now() - Date.parse(i.current.date)) / (30.44 * 864e5));
  return `valeur manuelle du ${frDate(i.current.date)} (${months} mois)`;
}

function describe(i) {
  const parts = [];
  if (i.set_name) parts.push(i.set_name);
  if (i.card_number) parts.push(i.card_number);
  if (i.category === 'gradee' && (i.grader || i.grade)) parts.push(`${i.grader ?? ''} ${i.grade ?? ''}`.trim());
  if (i.category === 'scelle' && i.product_type) parts.push(i.product_type);
  if (isSold(i)) parts.push(`vendu le ${frDate(i.sold_date)}`);
  if (isOpened(i)) parts.push(`ouvert le ${frDate(i.opened_date)}`);
  if (i.variant && i.variant !== 'normal' && i.variant !== 'holo') parts.push(VARIANTS[i.variant] ?? i.variant);
  if (i.price_adjust != null && Number(i.price_adjust) !== 0) parts.push(`prix ${fmtAdjust(Number(i.price_adjust))}`);
  return parts.join(' · ');
}

function itemList(items, note = null) {
  return `<ul class="list">${items.map((i) => `
    <li><a href="#/item/${i.id}">
      ${i.image_url ? `<img class="thumb" loading="lazy" referrerpolicy="no-referrer" data-photo="${esc(i.photo_path ?? '')}"${cardAttr(i)} onerror="thumbFail(this)" alt="" src="${esc(imgUrl(i.image_url))}">`
        : `<span class="thumb" data-photo="${esc(i.photo_path ?? '')}"${cardAttr(i)}${i.category === 'scelle' && i.cardmarket_id && !i.photo_path ? ` data-cm="${Number(i.cardmarket_id)}"` : ''}>${CATEGORIES[i.category]}</span>`}
      <span><span class="name">${flag(i.language)} ${esc(i.name)}${i.quantity > 1 ? ` <span class="muted">×${i.quantity}</span>` : ''}</span><br>
        <span class="sub">${esc(describe(i))}</span>${note ? `<br><span class="sub stale">${esc(note(i))}</span>` : ''}</span>
      <span class="price">${isSold(i) ? `${eur(proceedsOf(i))}<br><span class="sub">vendu</span>` : isOpened(i) ? `${costOf(i) != null ? eur(costOf(i)) : '—'}<br><span class="sub">ouvert</span>` : i.current ? eur(i.current.value * i.quantity) : '<span class="muted">—</span>'}</span>
    </a></li>`).join('')}</ul>`;
}

// Reflet holo sur la photo d'une carte holo, reverse ou holo cosmos : suit l'inclinaison du téléphone,
// ou le doigt posé sur la carte ; sans capteur, il balaie lentement la carte.
const isHolo = (i) => i.category !== 'scelle' && ['holo', 'reverse', 'holo cosmos'].includes(i.variant);
function holoEffect(el) {
  if (!el) return;
  const set = (x, y) => { // x, y entre 0 et 1
    el.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
    el.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
    el.style.setProperty('--rx', `${((0.5 - y) * 14).toFixed(2)}deg`);
    el.style.setProperty('--ry', `${((x - 0.5) * 14).toFixed(2)}deg`);
  };
  set(0.5, 0.5);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let sensor = false, touching = false;
  const clamp = (v) => Math.min(1, Math.max(0, v));
  const onTilt = (e) => {
    if (!el.isConnected) { window.removeEventListener('deviceorientation', onTilt); return; }
    if (e.gamma == null || touching) return;
    if (!sensor) { sensor = true; el.classList.remove('auto'); }
    // gamma : gauche-droite (−90 à 90), beta : avant-arrière (téléphone tenu vers ~45°)
    set(clamp(0.5 + e.gamma / 50), clamp(0.5 + (e.beta - 45) / 50));
  };
  window.addEventListener('deviceorientation', onTilt);
  const move = (e) => { const r = el.getBoundingClientRect(); set(clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)); };
  el.addEventListener('pointerdown', (e) => { touching = true; el.classList.remove('auto'); move(e); });
  el.addEventListener('pointermove', (e) => { if (touching || e.pointerType === 'mouse') { el.classList.remove('auto'); move(e); } });
  const release = () => { touching = false; if (!sensor) el.classList.add('auto'); set(0.5, 0.5); };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointerleave', release);
  el.addEventListener('pointercancel', release);
  // Sans capteur au bout d'une seconde : balayage automatique
  setTimeout(() => { if (!sensor && !touching && el.isConnected) el.classList.add('auto'); }, 1000);
}

// Catalogue en grille : photo, nom, valeur ; la tuile ouvre la fiche complète (même lien que la liste)
const cmpNum = (x, y) => (x === y ? 0 : x - y);
// Plus-value d'une ligne détenue : valeur actuelle − prix payé (frais compris), en € et en %
function gainOf(i) {
  const cost = costOf(i);
  if (isSold(i) || isOpened(i) || !i.current || cost == null || cost <= 0) return null;
  const e = i.current.value * i.quantity - cost;
  return { eur: e, pct: (e / cost) * 100 };
}
function itemGrid(items, note = null) {
  return `<ul class="list grid">${items.map((i) => `
    <li${i.category === 'scelle' ? ' class="sealed"' : ''}><a href="#/item/${i.id}" title="${esc(`${i.name} · ${describe(i)}`)}">
      ${i.image_url ? `<img class="thumb" loading="lazy" referrerpolicy="no-referrer" data-photo="${esc(i.photo_path ?? '')}"${cardAttr(i)} onerror="thumbFail(this)" alt="" src="${esc(imgUrl(i.image_url))}">`
        : `<span class="thumb" data-photo="${esc(i.photo_path ?? '')}"${cardAttr(i)}${i.category === 'scelle' && i.cardmarket_id && !i.photo_path ? ` data-cm="${Number(i.cardmarket_id)}"` : ''}>${esc(i.name)}</span>`}
      ${i.quantity > 1 ? `<span class="qty">×${i.quantity}</span>` : ''}
      <span class="name">${flag(i.language)} ${esc(i.name)}</span>
      <span class="price">${isSold(i) ? `${eur(proceedsOf(i))} <span class="sub">vendu</span>` : isOpened(i) ? `<span class="sub">ouvert</span>` : i.current ? eur(i.current.value * i.quantity) : '<span class="muted">—</span>'}</span>
      ${note ? `<span class="gain ${note.colored ? ((gainOf(i)?.eur ?? 0) >= 0 ? 'up' : 'down') + (gainOf(i) ? '' : ' muted') : 'muted'}">${esc(note(i))}</span>` : ''}
    </a></li>`).join('')}</ul>`;
}

// Remplace les vignettes sans image officielle par la photo personnelle,
// ou (scellé de la grille) par l'image du catalogue Cardmarket
async function hydrateThumbs() {
  const cms = app.querySelectorAll('[data-cm]');
  if (cms.length) {
    const [cat, logos] = await Promise.all([getSealedCatalog().catch(() => null), getSetLogos().catch(() => ({}))]);
    for (const el of cms) {
      const p = cat?.byId.get(Number(el.dataset.cm));
      const logo = String((p?.setId && logos[p.setId]) ?? '').split(' ').filter(Boolean).map(imgUrl);
      if (!el.isConnected) continue;
      if (p?.img) el.outerHTML = `<img class="thumb" loading="lazy" referrerpolicy="no-referrer" alt="" onerror="tileImgFail(this)" data-name="${esc(p.fr)}" data-alt="${esc(logo.join(' '))}" src="${esc(imgUrl(p.img))}">`;
      // Sans photo : logo de l'extension (vignettes seulement)
      else if (logo.length && el.matches('span.thumb')) el.outerHTML = `<span class="thumb logo"><img loading="lazy" referrerpolicy="no-referrer" alt="" onerror="tileImgFail(this)" data-name="${esc(p.fr)}" data-alt="${esc(logo.slice(1).join(' '))}" src="${esc(logo[0])}"></span>`;
    }
  }
  for (const el of app.querySelectorAll('[data-photo]')) {
    if (!el.dataset.photo) continue;
    const url = await photoUrl(el.dataset.photo);
    if (url) el.outerHTML = `<img class="thumb" alt="" src="${esc(url)}">`;
  }
  for (const el of app.querySelectorAll('span.thumb[data-card], span.noimg[data-card]')) {
    const url = await altImage(el.dataset.card);
    if (url && el.isConnected) el.outerHTML = `<img${el.classList.contains('thumb') ? ' class="thumb"' : ''} loading="lazy" alt="" onerror="this.remove()" src="${esc(imgUrl(url))}">`;
  }
}

// ---------------------------------------------------------------------------
// Sélection multiple (Catalogue, À compléter) et modification par lot
// ---------------------------------------------------------------------------
// Montant écrit dans la base (notes) : jamais masqué par le mode discret
const eurRaw = (n) => Number(n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const sel = { on: false, ids: new Set(), back: '#/catalogue' };
// Branche la sélection sur une liste : visible() rend les lignes affichées (pour « Tout »)
function selectable(container, visible) {
  container.classList.toggle('selecting', sel.on);
  for (const li of container.querySelectorAll('.list li')) {
    const id = li.querySelector('a[href^="#/item/"]')?.getAttribute('href').slice(7);
    li.classList.toggle('picked', sel.on && sel.ids.has(id));
  }
  if (!container.dataset.sel) {
    container.dataset.sel = '1';
    container.addEventListener('click', (e) => {
      if (!sel.on) return;
      const a = e.target.closest('a[href^="#/item/"]');
      if (!a) return;
      e.preventDefault();
      const id = a.getAttribute('href').slice(7);
      if (sel.ids.has(id)) sel.ids.delete(id); else sel.ids.add(id);
      a.closest('li').classList.toggle('picked', sel.ids.has(id));
      selBar(visible);
    });
  }
  selBar(visible);
}
function selBar(visible) {
  let bar = document.getElementById('selbar');
  if (!sel.on) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'selbar'; bar.className = 'selbar'; document.body.append(bar); }
  const n = sel.ids.size;
  bar.innerHTML = `<span><strong>${n}</strong> sélectionné${n > 1 ? 's' : ''}</span>
    <button class="link" data-a="all">Tout</button><button class="link" data-a="none">Aucun</button>
    <button class="primary" data-a="go" ${n ? '' : 'disabled'}>Modifier</button>`;
  bar.onclick = (e) => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'all') visible().forEach((i) => sel.ids.add(i.id));
    if (a === 'none') sel.ids.clear();
    if (a === 'go') { sel.back = location.hash || '#/catalogue'; location.hash = '#/lot'; return; }
    rerender();
  };
}
// Bouton « Sélectionner » d'une page de liste
function selToggle() {
  return `<button class="secondary small" id="seltoggle" type="button">${sel.on ? 'Terminer la sélection' : 'Sélectionner plusieurs'}</button>`;
}
function bindSelToggle() {
  document.getElementById('seltoggle')?.addEventListener('click', () => {
    sel.on = !sel.on;
    if (!sel.on) sel.ids.clear();
    rerender();
  });
}
window.addEventListener('hashchange', () => {
  const name = location.hash.replace(/^#\/?/, '').split('/')[0];
  if (!['catalogue', 'acompleter', 'lot'].includes(name)) { sel.on = false; sel.ids.clear(); document.getElementById('selbar')?.remove(); }
  else if (name === 'lot') document.getElementById('selbar')?.remove();
});

// Prix d'achat unitaire de chaque ligne selon le mode choisi ; null : inchangé
function lotPrices(list, mode, unit, total, how) {
  if (mode === 'keep') return new Map();
  if (mode === 'free') return new Map(list.map((i) => [i.id, 0]));
  if (mode === 'unit') return new Map(list.map((i) => [i.id, round2(unit)]));
  // Total à répartir : au prorata de la valeur actuelle, ou à parts égales par exemplaire
  const w = (i) => (how === 'valeur' ? Number(i.current?.value ?? 0) * i.quantity : i.quantity);
  const sum = list.reduce((s, i) => s + w(i), 0);
  const out = new Map(list.map((i) => [i.id, sum ? round2((total * w(i)) / sum / i.quantity) : 0]));
  // Écart d'arrondi : reporté sur une ligne d'un seul exemplaire (la plus chère), pour retomber pile sur le total
  const gap = round2(total - list.reduce((s, i) => s + out.get(i.id) * i.quantity, 0));
  const single = list.filter((i) => i.quantity === 1).sort((a, b) => out.get(b.id) - out.get(a.id))[0];
  if (gap && single && out.get(single.id) + gap >= 0) out.set(single.id, round2(out.get(single.id) + gap));
  return out;
}
// Segments d'achat datés des notes (« Achat : 2026-12-04 Vinted 1× 4,00 € ») : ceux que lit le bilan par vendeur
const isPurchaseSeg = (seg) => /^\s*(?:(?:Achats?|Ajout)\s*:\s*)?\d{4}-\d{2}-\d{2}\s/i.test(seg);

async function viewBulk() {
  const items = (await loadItems()).filter((i) => sel.ids.has(i.id));
  if (!items.length) { app.innerHTML = `<p>Aucune ligne sélectionnée.</p><p><a href="${esc(sel.back)}">← Retour</a></p>`; return; }
  const unvalued = items.filter((i) => !i.current).length;
  app.innerHTML = `
    <p><a href="${esc(sel.back)}" id="back">← Retour à la liste</a></p>
    <h2>Modifier ${items.length} ligne${items.length > 1 ? 's' : ''}</h2>
    <p class="muted small" style="margin-top:0">${items.reduce((s, i) => s + i.quantity, 0)} exemplaires. Les champs laissés vides ne changent rien.</p>
    <form id="bulk" class="stack">
      <div><label for="b-date">Date d'achat</label><input id="b-date" name="date" type="date"><div id="b-datetxt" class="small"></div></div>
      <fieldset class="choices"><legend>Prix d'achat</legend>
        ${[['keep', 'Ne pas changer'], ['unit', 'Même prix unitaire pour toutes'], ['total', 'Répartir un montant total (colis, lot, port compris)'], ['free', 'Offertes (0 €)']]
          .map(([v, l], k) => `<label class="check"><input type="radio" name="mode" value="${v}" ${k ? '' : 'checked'}> ${l}</label>`).join('')}
      </fieldset>
      <div id="b-unitbox" hidden><label for="b-unit">Prix unitaire (€)</label><input id="b-unit" name="unit" inputmode="decimal"></div>
      <div id="b-totalbox" class="stack" hidden>
        <div><label for="b-total">Montant total payé (€)</label><input id="b-total" name="total" inputmode="decimal" placeholder="ex. 556,84"></div>
        <fieldset class="choices"><legend>Répartition</legend>
          <label class="check"><input type="radio" name="how" value="egal" checked> À parts égales par exemplaire</label>
          <label class="check"><input type="radio" name="how" value="valeur" ${unvalued ? 'disabled' : ''}> Au prorata de la valeur actuelle${unvalued ? ` (impossible : ${unvalued} ligne${unvalued > 1 ? 's' : ''} sans valeur)` : ''}</label>
        </fieldset>
      </div>
      <div><label for="b-seller">Vendeur (facultatif)</label><input id="b-seller" name="seller" placeholder="ex. Whatnot (dropourien), Vinted, Cadeau"></div>
      ${(() => { const n = items.filter((i) => String(i.notes ?? '').split(';').some(isPurchaseSeg)).length;
        return n ? `<label class="check"><input type="checkbox" name="replace"> Remplacer les achats déjà notés (${n} ligne${n > 1 ? 's' : ''} en ${n > 1 ? 'ont' : 'a'} déjà) au lieu d'ajouter le nouveau à la suite</label>` : ''; })()}
      <div><label for="b-note">Note à ajouter (facultatif)</label><input id="b-note" name="note"></div>
      <p class="small muted" style="margin:0">Le vendeur est ajouté aux notes sous la forme « Achat : date vendeur quantité × prix », lue par le bilan par vendeur. Les frais d'achat déjà saisis ne changent pas : avec un montant total, compte le port dedans.</p>
      <div id="b-preview"></div>
      <button class="primary" type="submit">Appliquer</button>
    </form>`;
  const form = document.getElementById('bulk');
  const read = () => {
    const f = new FormData(form);
    return { date: f.get('date') || null, mode: f.get('mode'), unit: num(f.get('unit')), total: num(f.get('total')), how: f.get('how'),
      seller: f.get('seller').trim(), note: f.get('note').trim(), replace: f.get('replace') === 'on' };
  };
  const preview = () => {
    const o = read();
    // Date écrite en toutes lettres : le calendrier du téléphone s'ouvre sur le mois en cours, facile de valider le mauvais mois
    document.getElementById('b-datetxt').innerHTML = o.date ? `Date appliquée : <strong>${esc(new Date(o.date + 'T00:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</strong>` : '';
    document.getElementById('b-unitbox').hidden = o.mode !== 'unit';
    document.getElementById('b-totalbox').hidden = o.mode !== 'total';
    const ok = o.mode === 'unit' ? o.unit >= 0 : o.mode === 'total' ? o.total >= 0 : true;
    const prices = ok ? lotPrices(items, o.mode, o.unit, o.total, o.how) : new Map();
    const sum = [...prices].reduce((s, [id, p]) => s + p * items.find((i) => i.id === id).quantity, 0);
    document.getElementById('b-preview').innerHTML = `<table class="simple"><thead><tr><th>Ligne</th><th class="num">Prix unitaire</th></tr></thead><tbody>
      ${items.map((i) => `<tr><td>${flag(i.language)} ${esc(i.name)}${i.quantity > 1 ? ` ×${i.quantity}` : ''}<br><span class="sub muted">${esc(describe(i))}</span></td>
        <td class="num">${prices.has(i.id) ? `<strong>${eur(prices.get(i.id))}</strong>` : i.purchase_price != null ? `${eur(i.purchase_price)} <span class="muted">(inchangé)</span>` : '<span class="muted">—</span>'}</td></tr>`).join('')}
      </tbody></table>${o.mode === 'total' && ok ? `<p class="small muted">Total réparti : ${eur(sum)}${Math.abs(sum - o.total) >= 0.01 ? ` (écart d'arrondi : ${eur(sum - o.total)})` : ''}</p>` : ''}`;
  };
  form.addEventListener('input', preview);
  form.addEventListener('change', preview);
  preview();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const o = read();
    if (o.mode === 'unit' && !(o.unit >= 0)) return toast('Prix unitaire : un montant positif');
    if (o.mode === 'total' && !(o.total >= 0)) return toast('Montant total : un montant positif');
    if (!o.date && o.mode === 'keep' && !o.seller && !o.note) return toast('Rien à modifier');
    const dTxt = o.date ? `\nDate d'achat : ${new Date(o.date + 'T00:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}` : '';
    if (!confirm(`Modifier ${items.length} ligne${items.length > 1 ? 's' : ''} ?${dTxt}`)) return;
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    const prices = lotPrices(items, o.mode, o.unit, o.total, o.how);
    let done = 0;
    try {
      for (const i of items) {
        const upd = {};
        if (o.date) upd.purchase_date = o.date;
        if (prices.has(i.id)) upd.purchase_price = prices.get(i.id);
        const parts = [];
        const d = o.date ?? i.purchase_date;
        if (o.seller) {
          const p = upd.purchase_price ?? i.purchase_price;
          const amount = o.mode === 'free' ? 'offert' : p != null ? `${i.quantity}× ${eurRaw(p)}` : '';
          parts.push(d ? `Achat : ${d} ${o.seller} ${amount}`.trim() : `Vendeur : ${o.seller}`);
        } else if (o.mode === 'free') parts.push('Offert');
        if (o.note) parts.push(o.note);
        const kept = o.replace && (o.seller || o.mode !== 'keep') ? String(i.notes ?? '').split(/\s*;\s*/).filter((x) => x && !isPurchaseSeg(x)).join(' ; ') : i.notes;
        // Une note déjà présente n'est pas ajoutée une deuxième fois (lot appliqué plusieurs fois)
        const have = new Set(String(kept ?? '').split(/\s*;\s*/).map((x) => x.trim()));
        const fresh = parts.filter((x) => !have.has(x.trim()));
        if (fresh.length || kept !== i.notes) upd.notes = [kept, ...fresh].filter(Boolean).join(' ; ') || null;
        if (!Object.keys(upd).length) continue;
        const { error } = await netRetry(() => sb.from('items').update(upd).eq('id', i.id));
        if (error) throw error;
        done++;
      }
      invalidate();
      sel.on = false;
      sel.ids.clear();
      toast(`${done} ligne${done > 1 ? 's' : ''} modifiée${done > 1 ? 's' : ''}`);
      location.hash = sel.back;
    } catch (err) {
      invalidate();
      toast(`Erreur après ${done} ligne${done > 1 ? 's' : ''} modifiée${done > 1 ? 's' : ''} : ${err.message ?? err}`, 6000);
      btn.disabled = false;
    }
  });
}

// Fusion : la ligne gardée reçoit la quantité, le prix moyen, les frais, les notes et les liens manquants
// de l'autre ligne, puis l'autre ligne est supprimée (son historique de prix complète celui de la ligne gardée).
async function mergeLines(keep, other) {
  const q = keep.quantity + other.quantity;
  const upd = { quantity: q };
  upd.purchase_price = keep.purchase_price != null && other.purchase_price != null
    ? round2((Number(keep.purchase_price) * keep.quantity + Number(other.purchase_price) * other.quantity) / q) : null;
  if (keep.purchase_fees != null || other.purchase_fees != null) upd.purchase_fees = round2(Number(keep.purchase_fees ?? 0) + Number(other.purchase_fees ?? 0));
  const dates = [keep.purchase_date, other.purchase_date].filter(Boolean).sort();
  upd.purchase_date = dates[0] ?? null;
  const trace = `Fusion du ${today()} : ${keep.quantity} × ${keep.purchase_price != null ? eurRaw(keep.purchase_price) : 'prix inconnu'} + ${other.quantity} × ${other.purchase_price != null ? eurRaw(other.purchase_price) : 'prix inconnu'} (« ${other.name} »)`;
  upd.notes = [keep.notes, other.notes, trace].filter(Boolean).join(' ; ');
  for (const k of ['tcgdex_id', 'cardmarket_id', 'tcgplayer_id', 'image_url', 'photo_path', 'set_name', 'card_number', 'product_type']) {
    if (keep[k] == null && other[k] != null) upd[k] = other[k];
  }
  const { data: hist, error: e1 } = await sb.from('price_history').select('date,value,low,avg30,source,sales').eq('item_id', other.id);
  if (e1) throw e1;
  if (hist.length) {
    const { error } = await sb.from('price_history').upsert(hist.map((h) => ({ ...h, item_id: keep.id })), { onConflict: 'item_id,date,source', ignoreDuplicates: true });
    if (error) throw error;
  }
  const { error: e2 } = await sb.from('items').update(upd).eq('id', keep.id);
  if (e2) throw e2;
  const { error: e3 } = await sb.from('items').delete().eq('id', other.id);
  if (e3) throw e3;
  if (other.photo_path && upd.photo_path !== other.photo_path) await removePhotoIfUnused(other.photo_path, [other.id]);
}
// Une photo peut servir à plusieurs lignes (deuxième exemplaire, ouverture partielle) : on ne l'efface
// du stockage que si plus aucune autre ligne ne l'utilise. En cas de doute (erreur de lecture), on la garde.
async function removePhotoIfUnused(path, exceptIds = []) {
  if (!path) return;
  const { data, error } = await sb.from('items').select('id').eq('photo_path', path);
  if (error || (data ?? []).some((r) => !exceptIds.includes(r.id))) return;
  await sb.storage.from('photos').remove([path]).catch(() => {});
}
// Lignes proposées pour une fusion : même catégorie, non vendues ; même référence d'abord, puis même nom
function mergeCandidates(i, items) {
  const ref = (x) => x.tcgdex_id || (x.cardmarket_id ? `cm${x.cardmarket_id}` : null) || (x.tcgplayer_id ? `tp${x.tcgplayer_id}` : null);
  const score = (x) => (ref(i) && ref(x) === ref(i) ? 0 : norm(x.name) === norm(i.name) ? 1 : 2);
  return items.filter((x) => x.id !== i.id && x.category === i.category && !isOut(x))
    .sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name, 'fr'))
    .map((x) => ({ x, same: score(x) < 2 }));
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------
const catState = { q: '', cat: '', sub: '', sort: 'valeur', set: '', view: (() => { try { return localStorage.getItem('catview') || 'grille'; } catch { return 'grille'; } })() };
// Sous-catégories du catalogue : type de produit (scellé), société de gradation (gradées), extension (cartes)
const NO_SET = 'Sans extension';
const SUBS = {
  scelle: { key: (i) => (PRODUCT_TYPES.includes(i.product_type) ? i.product_type : 'Autre'), order: PRODUCT_TYPES },
  gradee: { key: (i) => (GRADERS.includes(i.grader) ? i.grader : 'Autre'), order: GRADERS },
  carte: { key: (i) => i.set_name || NO_SET, select: true },
};

async function viewCatalogue(filter) {
  if (filter && filter !== catState.cat) { catState.cat = filter; catState.sub = ''; }
  const items = await loadItems();
  app.innerHTML = `
    <input id="q" type="search" placeholder="Rechercher (nom, extension, numéro)" value="${esc(catState.q)}">
    <div class="seg" id="cats">
      ${[['', 'Tout'], ...Object.entries(CATEGORIES), ['doublons', 'Doublons'], ['vendus', 'Vendus'], ...(items.some(isOpened) ? [['ouverts', 'Ouverts']] : [])].map(([k, l]) => `<button data-cat="${k}" aria-pressed="${catState.cat === k}">${l}</button>`).join('')}
    </div>
    <div id="subs"></div>
    ${catState.set ? `<button type="button" class="secondary" id="setfilter">Extension : ${esc(catState.set)} ✕</button>` : ''}
    <select id="sort" aria-label="Trier">
      <option value="valeur">Valeur décroissante</option>
      <option value="nom">Nom</option>
      <option value="recent">Ajouts récents</option>
      <option value="extension">Extension</option>
      <option value="pv">Plus-value (€)</option>
      <option value="pvpct">Plus-value (%)</option>
      <option value="mv">Moins-value (€)</option>
    </select>
    <div class="selrow"><p class="muted small" id="count"></p>${selToggle()}</div>
    <div class="seg viewseg" id="viewmode"><button data-v="grille" aria-pressed="${catState.view === 'grille'}">Grille</button><button data-v="liste" aria-pressed="${catState.view === 'liste'}">Liste</button></div>
    <div id="results"></div>`;
  bindSelToggle();
  document.getElementById('sort').value = catState.sort;
  document.getElementById('setfilter')?.addEventListener('click', () => { catState.set = ''; viewCatalogue(); });

  // Ligne des sous-catégories, avec le nombre de lignes de chacune (hors vendus)
  const renderSubs = () => {
    const el = document.getElementById('subs');
    const def = SUBS[catState.cat];
    if (!def) { el.innerHTML = ''; catState.sub = ''; return; }
    const counts = new Map();
    for (const i of items) if (i.category === catState.cat && !isOut(i)) counts.set(def.key(i), (counts.get(def.key(i)) ?? 0) + 1);
    const keys = def.order ? def.order.filter((k) => counts.has(k))
      : [...counts.keys()].sort((a, b) => (a === NO_SET) - (b === NO_SET) || a.localeCompare(b, 'fr'));
    if (catState.sub && !counts.has(catState.sub)) catState.sub = '';
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    el.innerHTML = def.select
      ? `<select id="sub" aria-label="Extension"><option value="">Toutes les extensions (${total})</option>${keys.map((k) => `<option value="${esc(k)}"${k === catState.sub ? ' selected' : ''}>${esc(k)} (${counts.get(k)})</option>`).join('')}</select>`
      : `<div class="seg sub">${[['', 'Tout', total], ...keys.map((k) => [k, k, counts.get(k)])].map(([k, l, n]) => `<button data-sub="${esc(k)}" aria-pressed="${catState.sub === k}">${esc(l)} <span class="n">${n}</span></button>`).join('')}</div>`;
  };
  document.getElementById('subs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    catState.sub = b.dataset.sub;
    document.querySelectorAll('#subs button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    render();
  });
  document.getElementById('subs').addEventListener('change', (e) => { catState.sub = e.target.value; render(); });

  const render = () => {
    const q = queryWords(catState.q);
    const sub = SUBS[catState.cat] && catState.sub;
    const dup = duplicates(items);
    let list = items.filter((i) => (catState.cat === 'vendus' ? isSold(i) : catState.cat === 'ouverts' ? isOpened(i) : !isOut(i)) &&
      (!catState.cat || catState.cat === 'vendus' || catState.cat === 'ouverts' || (catState.cat === 'doublons' ? dup.ids.has(i.id) : i.category === catState.cat)) &&
      (!sub || SUBS[catState.cat].key(i) === sub) &&
      (!catState.set || i.set_name === catState.set) &&
      (!q.length || ((hay) => q.every((w) => hay.includes(w)))(searchNorm(`${i.name} ${i.set_name ?? ''} ${i.card_number ?? ''} ${i.notes ?? ''}`))));
    const val = (i) => (isSold(i) ? proceedsOf(i) : isOpened(i) ? costOf(i) ?? -1 : i.current ? i.current.value * i.quantity : -1);
    const sorters = {
      valeur: (a, b) => val(b) - val(a),
      nom: (a, b) => a.name.localeCompare(b.name, 'fr'),
      recent: (a, b) => b.created_at.localeCompare(a.created_at),
      extension: (a, b) => (a.set_name ?? '').localeCompare(b.set_name ?? '', 'fr') || (parseInt(a.card_number) || 0) - (parseInt(b.card_number) || 0),
      // Plus/moins-value : seulement les objets avec prix d'achat et valeur ; les autres à la fin
      pv: (a, b) => cmpNum(gainOf(b)?.eur ?? -Infinity, gainOf(a)?.eur ?? -Infinity) || val(b) - val(a),
      pvpct: (a, b) => cmpNum(gainOf(b)?.pct ?? -Infinity, gainOf(a)?.pct ?? -Infinity) || val(b) - val(a),
      mv: (a, b) => cmpNum(gainOf(a)?.eur ?? Infinity, gainOf(b)?.eur ?? Infinity) || val(b) - val(a),
    };
    // Doublons, tri par défaut : ce que la revente des exemplaires en trop rapporterait
    const dupVal = (i) => { const d = dup.byId.get(i.id); return d?.unit != null ? d.extra * d.unit : -1; };
    list = [...list].sort(catState.cat === 'doublons' && catState.sort === 'valeur' ? (a, b) => dupVal(b) - dupVal(a) || a.name.localeCompare(b.name, 'fr') : sorters[catState.sort] ?? sorters.valeur);
    const dupNote = (i) => { const d = dup.byId.get(i.id); return d ? `${d.qty} au total · ${d.extra} en trop${d.unit != null ? ` ≈ ${eur(d.extra * d.unit)}` : ''}${d.lines > 1 ? ` (${d.lines} lignes)` : ''}${d.unit != null && d.unit < DUP_SELL_MIN ? ' · ne vaut pas l\'envoi' : ''}` : ''; };
    const gainSort = ['pv', 'pvpct', 'mv'].includes(catState.sort);
    const gainNote = (i) => { const g = gainOf(i); return g ? `${g.eur >= 0 ? '+' : ''}${eur(g.eur)} (${g.pct >= 0 ? '+' : ''}${g.pct.toLocaleString('fr-FR', { maximumFractionDigits: 0 })} %)` : 'prix d\'achat non saisi'; };
    gainNote.colored = true;
    const sum = list.reduce((s, i) => s + Math.max(val(i), 0), 0);
    const lines = `${list.length} ligne${list.length > 1 ? 's' : ''}`;
    document.getElementById('count').textContent = catState.cat === 'doublons'
      ? `${dup.groups} carte${dup.groups > 1 ? 's' : ''} en plusieurs exemplaires · ${dup.extra} exemplaire${dup.extra > 1 ? 's' : ''} en trop, valeur ${eur(dup.extraValue)}${dup.sellN ? ` · à vendre (${eur(DUP_SELL_MIN)} ou plus l'unité) : ${dup.sellN} exemplaire${dup.sellN > 1 ? 's' : ''} ≈ ${eur(dup.sellValue)}` : ''}${q.length ? ` (recherche : ${lines})` : ''}`
      : catState.cat === 'vendus'
        ? `${lines} · ${eur(list.reduce((s, i) => s + proceedsOf(i), 0))} de ventes nettes`
        : catState.cat === 'ouverts'
          ? (() => {
            const c = list.reduce((s, i) => s + (costOf(i) ?? 0), 0), v = list.reduce((s, o) => s + pullsOf(o, items).reduce((t, x) => t + pullValue(x), 0), 0);
            return `${lines} · coût ${eur(c)} · cartes tirées ${eur(v)} · bilan ${v - c >= 0 ? '+' : ''}${eur(v - c)}`;
          })()
          : `${lines} · ${eur(sum)}`;
    document.getElementById('results').innerHTML = list.length ? (catState.view === 'grille' ? itemGrid(list, gainSort ? gainNote : catState.cat === 'doublons' ? dupNote : null) : itemList(list, gainSort ? gainNote : catState.cat === 'doublons' ? dupNote : null)) : '<p class="muted">Aucun élément.</p>';
    if (gainSort) {
      const n = list.filter((i) => gainOf(i)).length;
      document.getElementById('count').textContent += ` · plus-value calculée sur ${n} ligne${n > 1 ? 's' : ''} avec prix d'achat`;
    }
    selectable(document.getElementById('results'), () => list);
    hydrateThumbs();
  };
  document.getElementById('q').addEventListener('input', (e) => { catState.q = e.target.value; render(); });
  document.getElementById('sort').addEventListener('change', (e) => { catState.sort = e.target.value; render(); });
  // Vue grille ou liste : choix retenu sur le téléphone
  document.getElementById('viewmode').addEventListener('click', (e) => {
    const v = e.target.closest('button')?.dataset.v;
    if (!v || v === catState.view) return;
    catState.view = v;
    try { localStorage.setItem('catview', v); } catch { /* stockage indisponible */ }
    document.querySelectorAll('#viewmode button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === v));
    render();
  });
  document.getElementById('cats').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    if (catState.cat !== e.target.dataset.cat) catState.sub = '';
    catState.cat = e.target.dataset.cat;
    document.querySelectorAll('#cats button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    renderSubs();
    render();
  });
  renderSubs();
  render();
}

// Lien direct vers la fiche Cardmarket à partir de son numéro (idProduct)
// Langue des offres affichées sur Cardmarket (filtre « language » de la fiche)
const CM_LANG = { EN: 1, FR: 2, DE: 3, ES: 4, IT: 5, JP: 7, JA: 7, KO: 10 };
const cardmarketUrl = (id, lang) => `https://www.cardmarket.com/fr/Pokemon/Products?idProduct=${Number(id)}${CM_LANG[String(lang ?? '').toUpperCase()] ? `&language=${CM_LANG[String(lang).toUpperCase()]}` : ''}`;
// Lien Cardmarket : même libellé partout (fiche d'un objet, page d'ajout, cartes manquantes d'un set)
const CM_SEE = 'Voir sur Cardmarket ›', CM_SEARCH = 'Chercher sur Cardmarket ›';
const cardmarketSearchUrl = (name) => `https://www.cardmarket.com/fr/Pokemon/Products/Search?searchString=${encodeURIComponent(name)}`;
const cmLinkLine = (id, name, label = CM_SEE, lang = null) => (id || name) ? `<p class="small cmline"><a href="${esc(id ? cardmarketUrl(id, lang) : cardmarketSearchUrl(name))}" target="_blank" rel="noopener">${id ? label : CM_SEARCH}</a></p>` : '';
const cmLabelOf = (i) => (i.category === 'gradee' ? 'Voir la carte non gradée sur Cardmarket ›' : CM_SEE);
const cardmarketLink = (id, label = 'Voir la fiche sur Cardmarket', lang = null) => `<a href="${esc(cardmarketUrl(id, lang))}" target="_blank" rel="noopener">${label}</a>`;

// Détail des prix Cardmarket du jour sur la fiche (chargé après l'affichage)
async function showCardmarketStats(i) {
  const el = document.getElementById('cmstats');
  if (!el) return;
  let rows = null, title = '', note = '', cmId = i.cardmarket_id;
  if (i.tcgdex_id && i.category !== 'scelle') {
    const card = await fetchCard(i.tcgdex_id).catch(() => null);
    cmId ??= [card?.pricing?.cardmarket?.idProduct, ...(card?.variants_detailed ?? []).map((x) => x.thirdParty?.cardmarket)].find(Number.isInteger);
    const s = cardPriceStats(card?.pricing?.cardmarket, i.variant);
    if (!s) { if (cmId && document.body.contains(el)) el.innerHTML = cmLinkLine(cmId, null, cmLabelOf(i), i.language); return; }
    title = `Prix Cardmarket du jour${i.variant && i.variant !== 'normal' && i.variant !== 'holo' ? ` (${VARIANTS[i.variant] ?? i.variant})` : ''}`;
    rows = [['Moyenne des ventes 1 jour', s.avg1], ['Moyenne des ventes 7 jours', s.avg7], ['Moyenne des ventes 30 jours', s.avg30], ['Tendance', s.trend], ['Plus bas en vente', s.low]];
    note = i.category === 'gradee' ? 'Prix de la carte non gradée, toutes langues confondues.' : 'Toutes langues et tous états confondus. La valeur retenue est la moyenne 30 jours.';
  } else if (i.cardmarket_id) {
    const p = (await getSealedCatalog()).byId.get(i.cardmarket_id);
    if (!p) { if (document.body.contains(el)) el.innerHTML = cmLinkLine(i.cardmarket_id, null, cmLabelOf(i), i.language); return; }
    title = 'Prix Cardmarket du jour';
    rows = [['Prix moyen de vente', p.price], ['Tendance', p.trend], ['Plus bas en vente', p.low]];
    note = 'Toutes langues confondues. Cardmarket ne publie pas les moyennes 1, 7 et 30 jours du scellé dans son fichier public. La valeur retenue est le prix moyen de vente.';
  }
  if (!rows || !document.body.contains(el)) return;
  el.innerHTML = `<h2>${title}</h2><div class="card"><table class="simple">${rows.map(([l, v]) => `<tr><td>${l}</td><td class="num">${eur(v)}</td></tr>`).join('')}</table>
    <p class="muted small" style="margin:8px 0 0">${note}${i.price_adjust ? ` Ton ajustement (${fmtAdjust(Number(i.price_adjust))}) n'est pas appliqué à ce tableau.` : ''}</p>
    ${cmLinkLine(cmId, null, cmLabelOf(i), i.language)}</div>`;
}

// ---------------------------------------------------------------------------
// Sets : progression par set TCGdex (cartes différentes possédées)
// ---------------------------------------------------------------------------
const setCache = new Map();
// Fiche d'un set (liste des cartes) : gardée sur le téléphone. Une copie de moins d'un jour sert directement ;
// plus ancienne, elle sert tout de suite et se rafraîchit en arrière-plan. Sans réseau ou si TCGdex ne répond pas,
// la copie sert quel que soit son âge : la page Sets s'affiche aussi hors ligne.
const SET_FRESH = 24 * 3600e3;
function readSetCopy(id) {
  try { return JSON.parse(localStorage.getItem(`set:${id}`)); } catch { return null; }
}
function fetchSetAndKeep(id, delays) {
  return fetchSet(id, delays).then((set) => {
    try { localStorage.setItem(`set:${id}`, JSON.stringify({ t: Date.now(), set })); } catch { /* stockage plein */ }
    return set;
  });
}
function getSet(id) {
  if (!setCache.has(id)) {
    const copy = readSetCopy(id);
    let p;
    if (copy?.set) {
      if (Date.now() - copy.t > SET_FRESH && navigator.onLine) fetchSetAndKeep(id, [3000]).catch(() => {});
      p = Promise.resolve(copy.set);
    } else {
      p = fetchSetAndKeep(id).catch((e) => { setCache.delete(id); throw e; });
    }
    setCache.set(id, p.then((set) => (set ? { ...set, name: setLabel(set.name) } : set)));
  }
  return setCache.get(id);
}
// Image avec adresses de secours (data-alt, séparées par des espaces) : on essaie la suivante, sinon « Pas d'image »
window.imgNext = (el) => {
  const alt = (el.dataset.alt ?? '').split(' ').filter(Boolean);
  if (!alt.length) return noImg(el);
  el.dataset.alt = alt.slice(1).join(' ');
  el.src = alt[0];
};
window.noImg = (el) => { const d = document.createElement('div'); d.className = 'noimg'; d.textContent = 'Pas d\'image'; el.replaceWith(d); };
let setLogos = null;
async function getSetLogos() {
  if (!setLogos) setLogos = fetch('data/set-logos.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => ({}));
  return setLogos;
}
// Logo de set : une ou plusieurs adresses séparées par une espace (secours si la première ne répond pas)
const logoImg = (url, cls = 'setlogo') => {
  const [first, ...alt] = String(url ?? '').split(' ').filter(Boolean);
  return first ? `<img class="${cls}" loading="lazy" referrerpolicy="no-referrer" alt="" onerror="if (this.dataset.alt) { const a = this.dataset.alt.split(' '); this.src = a.shift(); this.dataset.alt = a.join(' '); } else this.remove()" data-alt="${esc(alt.join(' '))}" src="${esc(first)}">` : '';
};
const fmtPct = (n) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
// Date d'acquisition : date d'achat, à défaut date d'ajout dans l'appli
const acquiredOn = (i) => i.purchase_date || i.created_at.slice(0, 10);

// set -> carte -> { date de la première acquisition, datée par un achat ?, élément le plus ancien }
function ownedBySet(items) {
  const bySet = new Map();
  for (const i of items) {
    if (!i.tcgdex_id || i.category === 'scelle') continue;
    const set = setIdOf(i.tcgdex_id);
    if (!bySet.has(set)) bySet.set(set, new Map());
    const cards = bySet.get(set), d = acquiredOn(i), c = cards.get(i.tcgdex_id);
    const variants = c?.variants ?? new Set();
    variants.add(i.variant ?? null);
    if (!c || d < c.date) cards.set(i.tcgdex_id, { date: d, dated: !!i.purchase_date, itemId: i.id, variants });
  }
  return bySet;
}

function setStats(sets, owned) {
  const cards = sets.flatMap((s) => s.cards ?? []);
  const mine = new Map(sets.flatMap((s) => [...(owned.get(s.base ?? s.id) ?? [])]));
  const have = cards.filter((c) => mine.has(c.id)).length;
  return { cards, mine, total: cards.length, have, pct: cards.length ? (have / cards.length) * 100 : 0 };
}

// Un set et ses sous-séries, rangées à part chez TCGdex : Collection Classique (Célébrations, 30ᵉ Anniversaire),
// Galerie des Dresseurs, Voûte chromatique, Galerie de Galar
const SUBSETS = { cel25: ['cel25cc'], '30th': ['30th-c'], 'swsh4.5': ['swsh4.5sv'], swsh9: ['swsh9tg'], swsh10: ['swsh10tg'],
  swsh11: ['swsh11tg'], swsh12: ['swsh12tg'], 'swsh12.5': ['swsh12.5gg'] };
const SUBSET_PARENT = Object.fromEntries(Object.entries(SUBSETS).flatMap(([p, subs]) => subs.map((s) => [s, p])));
// Sets à charger pour la page Sets : ceux où j'ai une carte, plus leur set principal ou leurs sous-séries
const withSubsets = (ids) => [...new Set([...ids].flatMap((id) => { const p = SUBSET_PARENT[id] ?? id; return [id, p, ...(SUBSETS[p] ?? [])]; }))];
function setGroups(sets) {
  const byId = new Map(sets.map((s) => [s.id, s]));
  return Object.entries(SUBSETS).map(([p, subs]) => [byId.get(p), ...subs.map((s) => byId.get(s))].filter(Boolean))
    .filter((g) => g.length > 1 && g[0].id in SUBSETS);
}

function progress({ have, total, pct }, unit = 'carte') {
  const miss = total - have, fem = unit === 'carte' ? 'e' : '';
  return `<div class="bar" role="img" aria-label="${fmtPct(pct)} acquis"><span style="width:${pct.toFixed(2)}%"></span></div>
    <div class="small"><strong>${have} / ${total} ${unit}s</strong> · ${fmtPct(pct)} acquis · <span class="muted">${miss} manquant${fem}${miss > 1 ? 's' : ''} (${fmtPct(100 - pct)})</span></div>`;
}

async function viewSets() {
  const owned = ownedBySet((await loadItems()).filter((i) => !isOut(i)));
  if (!owned.size) {
    app.innerHTML = '<p class="muted">Aucune carte reliée à une fiche TCGdex pour l\'instant.</p>';
    return;
  }
  app.innerHTML = `<h2>Mes sets</h2><div id="sets">${skeleton('sets')}</div>`;
  const wanted = withSubsets(owned.keys());
  const [res, logos] = await Promise.all([Promise.allSettled(wanted.map((id) => getSet(id))), getSetLogos()]);
  const sets = res.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const failed = res.filter((r, k) => r.status !== 'fulfilled' && owned.has(wanted[k])).length;
  const entries = [
    ...setGroups(sets).map((g) => ({ key: g.map((s) => s.id).join('+'), name: `${g[0].name} : set complet`, sub: `avec ${g.slice(1).map((s) => s.name).join(', ')}`, sets: g, group: true })),
    ...sets.filter((s) => owned.has(s.id)).map((s) => ({ key: s.id, name: s.name, sets: [s], group: false })),
  ].map((e) => ({ ...e, ...setStats(e.sets, owned) }))
    // Une promo anglaise possédée ne fait pas apparaître sa série française à 0 %
    .filter((e) => e.have > 0)
    .sort((a, b) => b.group - a.group || b.pct - a.pct || b.have - a.have);
  const el = document.getElementById('sets');
  if (!el) return;
  // Sets presque finis : au moins SETS_NEAR %, pas encore complets, du plus avancé au moins avancé
  const near = entries.filter((e) => e.pct >= SETS_NEAR && e.pct < 100).sort((a, b) => b.pct - a.pct || (a.total - a.have) - (b.total - b.have));
  // Coût pour finir (cartes manquantes au prix Cardmarket), calculé à la demande
  const finish = new Map();
  const nearSorted = () => (nearSort === 'cost'
    ? [...near].sort((a, b) => (finish.get(a.key)?.cost ?? Infinity) - (finish.get(b.key)?.cost ?? Infinity))
    : near);
  const drawList = () => (setsNear
    ? (near.length ? `<div class="seg sub setsnearsort"><button data-s="pct" aria-pressed="${nearSort === 'pct'}">Plus avancés</button><button data-s="cost" aria-pressed="${nearSort === 'cost'}">Moins chers à finir</button></div>`
      + nearSorted().map((e) => setTile({ ...e, missing: e.total - e.have, finish: finish.has(e.key) ? finish.get(e.key) : undefined }, logos)).join('')
      : `<p class="muted small">Aucun set complété à ${SETS_NEAR} % ou plus pour l'instant.</p>`)
    : entries.map((e) => setTile(e, logos)).join(''));
  let costsLoading = false;
  const loadCosts = async () => {
    if (costsLoading) return;
    costsLoading = true;
    for (const e of near) {
      if (finish.has(e.key)) continue;
      finish.set(e.key, await costToFinish(e));
      if (setsNear) el.querySelector('#setslist').innerHTML = drawList();
    }
  };
  el.innerHTML = `
    <details class="sexpl"><summary class="small muted">Explications</summary>
      <p class="muted small">Une carte compte une fois, quelles que soient sa variante (normale, reverse…) et sa quantité. Les cartes gradées reliées à une fiche comptent aussi.</p>
      <p class="muted small">« Presque finis » : sets complétés à au moins ${SETS_NEAR} % mais pas encore finis, du plus avancé au moins avancé, avec le nombre de cartes qui manquent et leur coût au prix Cardmarket (version normale, comme dans la fiche du set ; au-delà de 60 cartes manquantes, ouvre le set pour le voir). « Moins chers à finir » les range du moins cher au plus cher. Touche à nouveau le bouton pour tout revoir.</p>
    </details>
    <div class="sfilters big">
      <div class="seg" id="setsview"><button data-v="" aria-pressed="${!setsRows()}">Tuiles</button><button data-v="rows" aria-pressed="${setsRows()}">Liste</button></div>
      <div class="seg" id="setsnear"><button aria-pressed="${setsNear}">Presque finis (${near.length})</button></div>
    </div>
    <div class="settiles${setsRows() ? ' rows' : ''}" id="setslist">${drawList()}</div>
    <h2>Promos anglaises</h2>
    <p class="muted small">Promos sorties seulement en anglais, sans version française. Elles ne comptent dans aucune extension ni dans les totaux.</p>
    <div class="settiles${setsRows() ? ' rows' : ''}" id="enpromos">${skRep(6, () => skBox('150px'))}</div>
    ${failed ? `<p class="down small">${failed} set${failed > 1 ? 's' : ''} non chargé${failed > 1 ? 's' : ''} (${offlineSince || !navigator.onLine ? 'hors ligne : jamais ouverts avec du réseau sur ce téléphone' : 'TCGdex ne répond pas'}) : recharge la page${offlineSince || !navigator.onLine ? ' une fois le réseau revenu' : ''}.</p>` : ''}`;
  // Vue en tuiles (par défaut) ou en liste compacte, gardée sur le téléphone
  el.querySelector('#setsview').addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    try { localStorage.setItem('sets-view', b.dataset.v); } catch { /* stockage indisponible */ }
    el.querySelectorAll('#setsview button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    el.querySelectorAll('.settiles').forEach((x) => x.classList.toggle('rows', !!b.dataset.v));
  });
  el.querySelector('#setsnear button').addEventListener('click', (ev) => {
    setsNear = !setsNear;
    ev.currentTarget.setAttribute('aria-pressed', setsNear);
    el.querySelector('#setslist').innerHTML = drawList();
    if (setsNear) loadCosts();
  });
  el.querySelector('#setslist').addEventListener('click', (ev) => {
    const b = ev.target.closest('.setsnearsort button');
    if (!b) return;
    nearSort = b.dataset.s;
    el.querySelector('#setslist').innerHTML = drawList();
  });
  if (setsNear) loadCosts();
  // Promos anglaises : chargées après, sans retarder les extensions
  const promo = (await Promise.allSettled(Object.keys(EN_PROMOS).map((b) => getSet(`en-${b}`))))
    .filter((r) => r.status === 'fulfilled' && r.value.cards?.length).map((r) => r.value);
  const box = document.getElementById('enpromos');
  if (box) box.innerHTML = promo.length ? promo.map((s) => setTile({ key: s.id, name: s.name, sets: [s], ...setStats([s], owned) }, logos)).join('')
    : '<p class="muted small">Promos anglaises indisponibles pour l\'instant (TCGdex ne répond pas).</p>';
}

// ---------------------------------------------------------------------------
// Séries : note S / A / B / C de chaque extension (data/series.json, calculée chaque jour sur les prix Cardmarket)
// ---------------------------------------------------------------------------
const SERIES_SORT = { note: 'Note', cote: 'Prix du booster', phares: 'Cartes phares', dyn: 'Hausse récente' };
const SERIES_ERAS = { recente: 'Récentes', intermediaire: '2011-2019', classique: 'Avant 2011' };
const SERIES_ERA_TEXT = { recente: 'Méga-Évolution, Écarlate et Violet, Épée et Bouclier', intermediaire: 'Noir & Blanc, XY, Soleil et Lune', classique: 'De Wizards à HeartGold SoulSilver' };
// Produits montrés dans le détail d'une extension : le moins cher de chaque type, dans cet ordre
const SERIES_TYPES = ['Booster', 'Blister', 'Tri-pack', 'Bundle', 'Coffret Dresseur d\'Élite', 'Display', 'UPC', 'Coffret'];
const seriesState = { era: 'recente', mine: false, sort: 'note' };
// Prix du marché (pas ceux de la collection) : affichés même en mode discret
const mkt = (n, dec = 2) => (n == null ? '—' : Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: n >= 100 ? 0 : dec }));
const pctMove = (n) => (n == null ? '—' : `${n > 0 ? '+' : ''}${n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);
async function viewSeries() {
  app.innerHTML = `<h2>Séries : note du marché</h2><div id="series">${skeleton('list')}</div>`;
  let [data, items, cat, logos, wishes] = await Promise.all([
    fetch('data/series.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null),
    loadItems(), getSealedCatalog().catch(() => null), getSetLogos().catch(() => ({})), loadWishes().catch(() => []),
  ]);
  const el = document.getElementById('series');
  if (!el) return;
  if (!data?.sets?.length) { el.innerHTML = '<p class="muted">Notes indisponibles pour l\'instant : elles sont calculées chaque matin avec le relevé des prix.</p>'; return; }
  if (!SERIES_ERAS[seriesState.era]) seriesState.era = 'recente';
  // Ma collection par extension : cartes reliées à TCGdex, produits scellés de la fiche Cardmarket de l'extension
  const setOfProduct = new Map();
  for (const r of data.sets) for (const id of [r.booster.id, r.display?.id, ...(r.products ?? [])]) if (id) setOfProduct.set(id, r.id);
  const mine = new Map();
  const add = (set, k, q) => { if (!set) return; const m = mine.get(set) ?? { cartes: 0, scelle: 0 }; m[k] += q; mine.set(set, m); };
  for (const i of items.filter((x) => !isOut(x))) {
    if (i.category !== 'scelle' && i.tcgdex_id) add(setIdOf(i.tcgdex_id), 'cartes', i.quantity);
    else if (i.category === 'scelle' && i.cardmarket_id) add(setOfProduct.get(Number(i.cardmarket_id)), 'scelle', i.quantity);
  }
  const wishedCm = (id) => wishes.find((w) => w.kind === 'scelle' && Number(w.cardmarket_id) === id);
  const wishBtn = (id) => `<button type="button" class="link wishbtn${wishedCm(id) ? ' on' : ''}" data-wcm="${id}">${wishedCm(id) ? '♥ Souhait' : '♡ Souhait'}</button>`;
  // Produits à acheter : le moins cher de chaque type (prix du catalogue du jour)
  const productsOf = (r) => {
    const list = (r.products ?? []).map((id) => cat?.byId.get(id)).filter((p) => p?.price);
    return SERIES_TYPES.map((t) => list.filter((p) => sealedType(p) === t).sort((a, b) => a.price - b.price)[0]).filter(Boolean);
  };
  const sorters = { note: (r) => r.score, cote: (r) => r.booster.price, phares: (r) => r.topValue, dyn: (r) => r.trend ?? -1e9 };
  const draw = () => {
    const all = data.sets.filter((r) => r.era === seriesState.era);
    const list = all.filter((r) => !seriesState.mine || mine.has(r.id)).sort((a, b) => sorters[seriesState.sort](b) - sorters[seriesState.sort](a));
    const recent = seriesState.era === 'recente';
    const row = (r) => {
      const m = mine.get(r.id);
      const have = m ? [m.cartes && `${m.cartes} carte${m.cartes > 1 ? 's' : ''}`, m.scelle && `${m.scelle} scellé${m.scelle > 1 ? 's' : ''}`].filter(Boolean).join(', ') : '';
      const prods = productsOf(r);
      // Ligne compacte ; touchée, elle déplie le détail (cartes phares, rangs, produits à acheter, lien vers le set)
      return `<li class="serie"><details><summary>
        <span class="tier t${r.tier}">${r.tier}</span>
        <span class="slogo">${logoImg(logos[r.id], 'setlogo')}</span>
        <span class="sinfo"><span class="sname">${esc(r.name)}${m ? ' <span class="have" title="Dans ta collection">●</span>' : ''}</span>
          <span class="sline">Booster ${mkt(r.booster.price)} · Phares ${mkt(r.topValue, 0)} · <span class="${r.trend > 0 ? 'up' : r.trend < 0 ? 'down' : ''}">${pctMove(r.trend)}</span></span></span>
        <span class="sscore">${r.score}</span></summary>
        <div class="sdetail small">
          ${r.serie ? `<div class="muted">${esc(r.serie)}</div>` : ''}
          <div>${r.top.map(([n, v]) => `${esc(n)} ${mkt(v, 0)}`).join(' · ')}</div>
          <div class="muted">Rangs : booster ${r.ranks[0]} · cartes phares ${r.ranks[1]} · hausse récente ${r.ranks[2]}${recent ? '' : ' (hors note)'}</div>
          ${have ? `<div class="have">Dans ta collection : ${have}</div>` : ''}
          ${prods.length ? `<div class="sprods"><div class="muted">Produits à acheter (prix Cardmarket du jour) :</div>${prods.map((p) => `<div class="sprod"><span class="pn">${esc(p.fr)}</span><b>${mkt(p.price)}</b><span class="pacts"><a href="${cardmarketUrl(p.id, 'FR')}" target="_blank" rel="noopener" class="cmbuy" title="Offres en français sur Cardmarket">Cardmarket ↗</a>${wishBtn(p.id)}<a href="#/ajouter/scelle:${p.id}" title="Ajouter à ma collection">+ Ajouter</a></span></div>`).join('')}</div>` : ''}
          <a href="#/set/${encodeURIComponent(r.id)}">Voir le set ›</a>
        </div></details></li>`;
    };
    el.innerHTML = `
      <div class="sfilters">
        <div class="seg" id="s-era">${Object.entries(SERIES_ERAS).map(([k, v]) => `<button data-era="${k}" aria-pressed="${seriesState.era === k}">${v}</button>`).join('')}</div>
        <div class="seg" id="s-mine"><button aria-pressed="${seriesState.mine}">Ma collection (${all.filter((r) => mine.has(r.id)).length})</button></div>
      </div>
      <select id="s-sort" aria-label="Trier">${Object.entries(SERIES_SORT).map(([k, v]) => `<option value="${k}"${k === seriesState.sort ? ' selected' : ''}>Trier : ${v}</option>`).join('')}</select>
      <details class="sexpl"><summary class="small muted">Explications</summary>
      ${seriesState.sort === 'dyn' ? `<p class="small">Hausse récente : prix des dernières semaines comparés à ceux du mois (booster, display et cartes phares). En vert, l'extension monte ; en rouge, elle baisse.${recent ? '' : ' Avant 2020, elle repose sur très peu de ventes : indicative seulement, elle ne compte pas dans la note.'}</p>` : ''}
      <p class="muted small">${SERIES_ERA_TEXT[seriesState.era]}, notées entre elles (${all.length} extensions) · prix du ${frDate(String(data.updated).slice(0, 10))} · touche une ligne pour le détail. « Ma collection » : touche à nouveau pour tout revoir.</p>
      </details>
      ${list.length ? `<ul class="series">${list.map(row).join('')}</ul>` : '<p class="muted">Aucune extension de cette époque dans ta collection.</p>'}
      <details class="howto"><summary>Comment la note est calculée</summary>
        <p class="small">Critères tirés chaque jour du guide de prix public de Cardmarket. Chacun est classé de 0 à 100 parmi les extensions de la même époque (récentes, 2011-2019, avant 2011), et la note est la moyenne des rangs :</p>
        <ul class="small">
          <li><b>Prix du booster</b> : prix moyen de vente d'un booster à l'unité. Plus il est haut, plus l'extension est cotée, mais moins elle a de marge de hausse.</li>
          <li><b>Cartes phares</b> : valeur des 10 cartes les plus chères (moyenne des ventes sur 30 jours). Elle mesure la demande pour les cartes de l'extension.</li>
          <li><b>Hausse récente</b> : valeur médiane de trois évolutions. Le booster et le display : prix du jour comparé à la médiane des 30 derniers jours, compté seulement si la tendance Cardmarket va dans le même sens. Les cartes phares : évolution médiane des 10 cartes, moyenne 7 jours comparée à la moyenne 30 jours. Une carte ou une vente isolée ne fausse donc pas le résultat. Avant 2020, trop peu de ventes : elle est affichée mais ne compte pas dans la note.</li>
        </ul>
        <p class="small">Lettres : S pour les 10 % les mieux notées, A jusqu'à 30 %, B jusqu'à 65 %, C pour les autres. ● : extension présente dans ta collection.</p>
        <p class="small muted">Limites : Cardmarket mélange toutes les langues dans le prix d'un produit scellé, et ne publie pas l'historique au-delà de 30 jours. C'est un indicateur du marché, pas une prédiction : une extension qui monte peut redescendre, notamment en cas de réimpression.</p>
      </details>`;
    el.querySelectorAll('#s-era button').forEach((b) => b.addEventListener('click', () => { seriesState.era = b.dataset.era; draw(); }));
    el.querySelector('#s-mine button').addEventListener('click', () => { seriesState.mine = !seriesState.mine; draw(); });
    el.querySelector('#s-sort').addEventListener('change', (e) => { seriesState.sort = e.target.value; draw(); });
  };
  // Souhait ajouté ou retiré depuis le détail d'une extension
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-wcm]');
    if (!b) return;
    e.preventDefault();
    b.disabled = true;
    const id = Number(b.dataset.wcm), cur = wishedCm(id);
    if (cur) {
      const { error } = await sb.from('wishlist').delete().eq('id', cur.id);
      if (error) { b.disabled = false; return toast('Erreur : ' + error.message); }
      wishes = wishes.filter((w) => w !== cur);
      toast('Retiré de tes souhaits');
    } else {
      const p = cat.byId.get(id);
      const { data: w, error } = await sb.from('wishlist').insert({ kind: 'scelle', name: p.fr, cardmarket_id: p.id, set_name: p.set || null, language: 'FR', target_price: null, notes: null }).select('*').single();
      if (error) { b.disabled = false; return toast('Erreur : ' + error.message); }
      wishes.unshift(w);
      toast('Ajouté à tes souhaits');
    }
    b.outerHTML = wishBtn(id);
  });
  draw();
}

// Filtre « Presque finis » de la page Sets (seuil en %)
const SETS_NEAR = 50;
let setsNear = false, nearSort = 'pct';
// Coût pour finir un set : somme des prix Cardmarket des cartes manquantes (version normale, sinon reverse),
// comme la fiche du set. Prix déjà relevés par la fiche du set réutilisés ; au-delà de 60 manquantes, pas de calcul.
async function costToFinish(e) {
  const miss = e.cards.filter((c) => !e.mine.has(c.id));
  if (miss.length > 60) return null;
  const cached = Object.assign({}, ...e.sets.map((s) => { try { return JSON.parse(localStorage.getItem(`setdetails2:${s.id}`))?.cards ?? {}; } catch { return {}; } }));
  let cost = 0, unpriced = 0;
  const queue = [...miss];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const c = queue.shift();
      let p = null;
      if (cached[c.id]) p = cached[c.id].p ?? cached[c.id].pr;
      else {
        const d = await fetchCard(c.id).catch(() => null), cm = d?.pricing?.cardmarket;
        if (d) p = pickPrice(cm, 'normal')?.value ?? (d.variants?.reverse ? pickPrice(cm, 'reverse')?.value : null) ?? null;
      }
      if (p != null) cost += Number(p); else unpriced++;
    }
  }));
  return { cost, unpriced };
}
const setsRows = () => { try { return localStorage.getItem('sets-view') === 'rows'; } catch { return false; } };
function setTile(e, logos) {
  return `<a class="settile${e.pct >= 100 ? ' done' : ''}" href="#/set/${encodeURIComponent(e.key)}" title="${esc(e.name)}${e.sub ? ` (${esc(e.sub)})` : ''} : ${e.have} / ${e.total} cartes">
      <div class="logo">${logoImg(logos[e.sets[0].base ?? e.sets[0].id], 'setlogo tile')}</div>
      <div class="setname">${esc(e.name)}</div>
      <div class="pct">${fmtPct(e.pct)}</div>
      <div class="bar" role="img" aria-label="${fmtPct(e.pct)} acquis"><span style="width:${e.pct.toFixed(2)}%"></span></div>
      <div class="cnt small muted">${e.have} / ${e.total}${e.missing ? ` · manque ${e.missing}` : ''}</div>
      ${e.missing ? `<div class="fin small muted">${e.finish === undefined ? 'coût pour finir…' : e.finish === null ? 'coût : ouvre le set' : `≈ ${eur(e.finish.cost)} pour finir${e.finish.unpriced ? ` (${e.finish.unpriced} sans prix)` : ''}`}</div>` : ''}</a>`;
}

// Fiches détaillées des cartes d'un set (variantes et prix), gardées 12 h sur le téléphone.
// Une requête TCGdex par carte : l'API ne donne ni prix ni variantes dans la liste d'un set.
async function getSetDetails(set, onProgress) {
  const key = `setdetails2:${set.id}`;
  let old = null;
  try {
    const c = JSON.parse(localStorage.getItem(key));
    if (c && Object.keys(c.cards).length === (set.cards ?? []).length) {
      if (Date.now() - c.t < 12 * 3600e3) return c.cards;
      old = c.cards;
    }
  } catch { /* cache illisible : on recharge */ }
  // Hors ligne : la copie sert quel que soit son âge
  if (old && (offlineSince || !navigator.onLine)) return old;
  const cards = {}, queue = [...(set.cards ?? [])];
  let done = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const c = queue.shift();
      const d = await fetchCard(c.id).catch(() => null);
      if (d) {
        const v = d.variants ?? {}, cm = d.pricing?.cardmarket;
        const tp = (d.variants_detailed ?? []).map((x) => x.thirdParty?.tcgplayer).find(Number.isInteger);
        cards[c.id] = {
          img: tp ? tcgplayerImage(tp) : null,
          v: ['normal', 'holo', 'reverse'].filter((k) => v[k]),
          p: pickPrice(cm, 'normal')?.value ?? null,
          pr: v.reverse ? pickPrice(cm, 'reverse')?.value ?? null : null,
          cm: Number.isInteger(cm?.idProduct) ? cm.idProduct : (d.variants_detailed ?? []).map((x) => x.thirdParty?.cardmarket).find(Number.isInteger) ?? null,
        };
      }
      onProgress?.(++done, set.cards.length);
    }
  }));
  if (Object.keys(cards).length === set.cards.length) {
    try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), cards })); } catch { /* stockage plein */ }
  }
  return cards;
}

const VARIANT_SHORT = { normal: 'normale', holo: 'holo', reverse: 'reverse' };

async function viewSet(key) {
  const items = (await loadItems()).filter((i) => !isOut(i));
  const owned = ownedBySet(items);
  const itemImg = new Map(items.map((i) => [i.id, i.image_url ? imgUrl(i.image_url) : null]));
  app.innerHTML = skeleton('grid');
  const [sets, logos] = await Promise.all([Promise.all(key.split('+').map((id) => getSet(id))), getSetLogos()]);
  const st = setStats(sets, owned);
  const name = sets.length > 1 ? `${sets[0].name} : set complet` : sets[0].name;
  let details = null, mode = 'cards', tab = 'miss';

  // Chronologie : nombre de cartes différentes possédées à chaque date d'acquisition
  const mineInSet = st.cards.filter((c) => st.mine.has(c.id)).map((c) => st.mine.get(c.id)).sort((a, b) => a.date.localeCompare(b.date));
  const points = [];
  let n = 0;
  for (const c of mineInSet) {
    n++;
    const pt = { d: c.date, n, v: (n / st.total) * 100 };
    if (points.length && points[points.length - 1].d === c.date) points[points.length - 1] = pt; else points.push(pt);
  }
  if (points.length && points[points.length - 1].d < today()) points.push({ ...points[points.length - 1], d: today() });
  const undated = mineInSet.filter((c) => !c.dated).length;

  // Emplacements à remplir : une carte (mode cartes) ou une carte dans une variante (master set)
  const slotsOf = (cards) => cards.flatMap((c) => {
    const d = details?.[c.id], mine = st.mine.get(c.id);
    if (mode === 'cards') return [{ c, variant: null, price: d ? d.p ?? d.pr : null, have: !!mine }];
    const variants = d?.v.length ? d.v : ['normal'];
    return variants.map((v) => ({
      c, variant: v, price: d ? (v === 'reverse' ? d.pr : d.p) : null,
      // Variante non renseignée sur l'élément : on la compte comme la version de base
      have: !!mine && (mine.variants.has(v) || (v !== 'reverse' && mine.variants.has(null))),
    }));
  });
  const statsOf = (slots) => {
    const have = slots.filter((s) => s.have).length, total = slots.length;
    const missing = slots.filter((s) => !s.have);
    return { have, total, pct: total ? (have / total) * 100 : 0, cost: missing.reduce((s, x) => s + (x.price ?? 0), 0), unpriced: missing.filter((x) => x.price == null).length };
  };

  app.innerHTML = `
    <p><a href="#/sets">← Mes sets</a></p>
    ${logoImg(logos[sets[0].base ?? sets[0].id], 'setlogo big')}
    <h2>${esc(name)}</h2>
    <div class="seg" id="mode">
      <button data-m="cards" aria-pressed="true">Cartes</button>
      <button data-m="master" aria-pressed="false" disabled>Master set (variantes)</button>
    </div>
    <div id="summary"></div>
    <p class="muted small" id="loadinfo">Chargement des prix et des variantes…</p>
    <h2>Progression dans le temps</h2>
    <div class="card"><div class="chart" id="chart"></div></div>
    <p class="muted small">Chaque carte est datée par sa date d'achat, à défaut par sa date d'ajout dans l'appli. La courbe compte les cartes, sans les variantes.
      ${undated ? `${undated} carte${undated > 1 ? 's' : ''} sur ${st.have} ${undated > 1 ? 'n\'ont' : 'n\'a'} pas de date d'achat : renseigne-la dans la fiche pour une chronologie exacte.` : ''}</p>
    <div class="seg" id="tabs"></div>
    <div id="grid"></div>`;

  lineChart(document.getElementById('chart'), points, {
    label: `Progression de ${name}`, domain: [0, 100], step: true, trend: false, fmt: (v) => `${Math.round(v)} %`,
    tip: (p) => `${frDate(p.d)} · ${p.n}/${st.total} · ${fmtPct(p.v)}`,
    single: (p) => `Toutes tes cartes de ce set ont la même date (${frDate(p.d)}) : ${p.n}/${st.total} cartes, ${fmtPct(p.v)}. La courbe apparaîtra avec tes prochains ajouts.`,
  });

  // Souhaits déjà enregistrés pour les cartes de ce set (clé : carte|variante)
  const wishKey = (id, v) => `${id}|${v ?? ''}`;
  const wished = new Map();
  for (const w of await loadWishes().catch(() => [])) if (w.tcgdex_id) wished.set(wishKey(w.tcgdex_id, w.variant), w.id);
  const wishLang = sets[0].id.startsWith('en-') ? 'EN' : 'FR';
  const wishRow = (s, c, variant) => ({ kind: 'carte', name: c.name, tcgdex_id: c.id, variant: variant ?? null, set_name: s.name,
    card_number: `${c.localId}${s.cardCount?.official ? '/' + s.cardCount.official : ''}`, image_url: c.image ?? details?.[c.id]?.img ?? null, language: wishLang, target_price: null, notes: null });
  const missingSlots = () => sets.flatMap((s) => slotsOf(s.cards ?? []).filter((x) => !x.have).map((x) => ({ ...x, s })));

  // Cartes sans aucune image (kits du dresseur, McDonald's…) : image de la même carte dans une autre édition de la même époque
  const altImg = new Map();
  const fillAltImages = async () => {
    const todo = sets.flatMap((s) => (s.cards ?? []).filter((c) => !c.image).map((c) => ({ s, c })));
    if (!todo.length) return;
    const byName = new Map();
    for (const t of todo) { if (!byName.has(t.c.name)) byName.set(t.c.name, []); byName.get(t.c.name).push(t); }
    let found = 0;
    const names = [...byName.keys()].slice(0, 40);
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (names.length) {
        const name = names.shift(), group = byName.get(name);
        const era = (group[0].s.id.match(/^(?:tk-|\d{4})?([a-z]+)/i)?.[1] ?? '').toLowerCase();
        const key = `altimg:${era}:${name}`;
        let url = null;
        try { url = localStorage.getItem(key); } catch { /* stockage indisponible */ }
        if (url == null) {
          // Apostrophe droite ou typographique selon les fiches (« Raichu d'Alola » / « Raichu d’Alola ») : les deux sont cherchées
          const variants = [...new Set([name, name.replace(/'/g, '’'), name.replace(/’/g, "'")])];
          const lists = await Promise.all(variants.map((n) => fetch(`${TCGDEX}/cards?name=eq:${encodeURIComponent(n)}`).then((r) => (r.ok ? r.json() : [])).catch(() => null)));
          if (lists.every((l) => !l)) continue;
          const list = lists.flatMap((l) => l ?? []);
          // Même époque d'abord (sm1 avant sm2…), jamais Pocket (cartes numériques A1, B1…)
          const cands = list.filter((x) => x.image && !/^[AB]\d|^P-A/.test(x.id));
          const nat = (a, b) => a.id.localeCompare(b.id, 'en', { numeric: true });
          const best = cands.filter((x) => era && x.id.toLowerCase().startsWith(era)).sort(nat)[0] ?? cands.sort(nat)[0];
          url = best?.image ?? '';
          try { localStorage.setItem(key, url); } catch { /* stockage plein */ }
        }
        if (url) { group.forEach((t) => altImg.set(t.c.id, url)); found++; }
      }
    }));
    if (found) draw();
  };

  const unit = () => (mode === 'cards' ? 'carte' : 'emplacement');
  const draw = () => {
    if (!document.getElementById('summary')) return;
    const all = statsOf(slotsOf(st.cards));
    const u = unit(), miss = all.total - all.have;
    document.getElementById('summary').innerHTML = `
      <div class="tiles">
        <div class="tile"><div class="label">${mode === 'cards' ? 'Cartes' : 'Cartes et variantes'}</div><div class="val">${all.have} / ${all.total}</div></div>
        <div class="tile"><div class="label">Acquis</div><div class="val">${fmtPct(all.pct)}</div><div class="label">manque ${fmtPct(100 - all.pct)}</div></div>
        <div class="tile"><div class="label">Pour compléter</div><div class="val">${details ? `≈ ${eur(all.cost)}` : '…'}</div><div class="label">${miss} ${u}${miss > 1 ? 's' : ''}</div></div>
      </div>
      ${progress(all, u)}
      ${sets.length > 1 ? sets.map((s) => { const x = statsOf(slotsOf(s.cards ?? [])); return `<h3>${logoImg(logos[s.id], 'setlogo inline')}${esc(s.name)}</h3>${progress(x, u)}${details ? `<div class="small muted">Pour compléter : ≈ ${eur(x.cost)}</div>` : ''}`; }).join('') : ''}
      ${details && all.unpriced ? `<p class="small muted">${all.unpriced} ${u}${all.unpriced > 1 ? 's' : ''} manquant${all.unpriced > 1 ? 's' : ''} sans prix Cardmarket ne ${all.unpriced > 1 ? 'sont' : 'est'} pas compté${all.unpriced > 1 ? 's' : ''} dans le coût.</p>` : ''}`;
    document.getElementById('tabs').innerHTML = `
      <button data-t="miss" aria-pressed="${tab === 'miss'}">Manquant${miss > 1 ? 's' : ''} (${miss})</button>
      <button data-t="have" aria-pressed="${tab === 'have'}">Acquis (${all.have})</button>`;
    const missAll = tab === 'miss' ? missingSlots() : [];
    const toWish = missAll.filter((x) => !wished.has(wishKey(x.c.id, x.variant)));
    document.getElementById('grid').innerHTML = (missAll.length ? `<div class="wishbar">
        ${toWish.length ? `<button class="secondary small" type="button" id="wishall">♡ Ajouter ${toWish.length > 1 ? `les ${toWish.length} manquantes` : 'la manquante'} à mes souhaits</button>` : ''}
        ${missAll.length - toWish.length ? `<button class="secondary small" type="button" id="wishnone">♥ Retirer ${missAll.length - toWish.length > 1 ? `les ${missAll.length - toWish.length}` : 'la carte'} de mes souhaits</button>` : ''}</div>` : '') + sets.map((s) => {
      let slots = slotsOf(s.cards ?? []).filter((x) => x.have === (tab === 'have'));
      // Manquantes : de la moins chère à la plus chère (sans prix à la fin)
      if (tab === 'miss' && details) slots = slots.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
      return `${sets.length > 1 ? `<h3>${esc(s.name)} (${slots.length})</h3>` : ''}
        ${slots.length ? `<div class="results">${slots.map(({ c, variant, price }) => {
          // Image française TCGdex, sinon : image de ta fiche, image TCGplayer, image anglaise TCGdex
          const serie = s.serie?.id;
          // (une image TCGdex annoncée peut manquer sur leur serveur : on garde les secours derrière)
          const urls = [...new Set([
            c.image ? imgUrl(c.image) : null,
            st.mine.has(c.id) ? itemImg.get(st.mine.get(c.id).itemId) : null,
            details?.[c.id]?.img,
            serie ? `https://assets.tcgdex.net/en/${serie}/${s.id}/${c.localId}/low.webp` : null,
            altImg.get(c.id) ? imgUrl(altImg.get(c.id)) : null,
          ].filter(Boolean))];
          const img = urls.length ? `<img loading="lazy" alt="" referrerpolicy="no-referrer" onerror="imgNext(this)" data-alt="${esc(urls.slice(1).join(' '))}" src="${esc(urls[0])}">` : '<div class="noimg">Pas d\'image</div>';
          const cap = `<div class="cap">${esc(c.localId)} · ${esc(c.name)}${variant ? ` <span class="muted">(${VARIANT_SHORT[variant]})</span>` : ''}${details ? `<br><strong>${price != null ? eur(price) : 'sans prix'}</strong>` : ''}</div>`;
          if (tab === 'have') return `<a href="#/item/${st.mine.get(c.id).itemId}">${img}${cap}</a>`;
          // Manquante : touche la carte pour l'ajouter, lien Cardmarket pour l'acheter
          // (fiche exacte si TCGdex la connaît, sinon recherche par nom)
          const cmId = details?.[c.id]?.cm;
          const cmHref = cmId ? cardmarketUrl(cmId, sets[0].id.startsWith('en-') ? 'EN' : 'FR') : cardmarketSearchUrl(c.name);
          const isWished = wished.has(wishKey(c.id, variant));
          return `<div class="missing"><a class="add" href="#/ajouter/${encodeURIComponent(c.id + (variant ? '|' + variant : ''))}" title="Ajouter cette carte">${img}${cap}</a>
            <a class="cmlink small" href="${esc(cmHref)}" target="_blank" rel="noopener">${cmId ? CM_SEE : CM_SEARCH}</a>
            <button class="link small wishbtn${isWished ? ' on' : ''}" type="button" data-wish="${esc(wishKey(c.id, variant))}" data-set="${esc(s.id)}">${isWished ? '♥ Dans mes souhaits' : '♡ Souhait'}</button></div>`;
        }).join('')}</div>` : `<p class="muted small">${tab === 'have' ? 'Rien d\'acquis pour l\'instant.' : 'Rien ne manque : complet !'}</p>`}`;
    }).join('');
  };
  document.getElementById('tabs').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    tab = e.target.dataset.t;
    draw();
  });
  // Souhaits : une carte (bouton ♡ / ♥) ou toutes les manquantes d'un coup
  document.getElementById('grid').addEventListener('click', async (e) => {
    const one = e.target.closest('[data-wish]'), all = e.target.closest('#wishall'), none = e.target.closest('#wishnone');
    if (none) {
      const keys = missingSlots().map((x) => wishKey(x.c.id, x.variant)).filter((k) => wished.has(k));
      if (!keys.length || !confirm(`Retirer ${keys.length} carte${keys.length > 1 ? 's' : ''} de ce set de ta liste de souhaits ?`)) return;
      none.disabled = true;
      const { error } = await sb.from('wishlist').delete().in('id', keys.map((k) => wished.get(k)));
      if (error) { none.disabled = false; return toast('Erreur : ' + error.message); }
      keys.forEach((k) => wished.delete(k));
      toast(`${keys.length} carte${keys.length > 1 ? 's retirées' : ' retirée'} de tes souhaits`);
      draw();
      return;
    }
    if (one) {
      const key = one.dataset.wish, [id, v] = key.split('|');
      one.disabled = true;
      if (wished.has(key)) {
        const { error } = await sb.from('wishlist').delete().eq('id', wished.get(key));
        if (error) { one.disabled = false; return toast('Erreur : ' + error.message); }
        wished.delete(key);
        toast('Retirée de tes souhaits');
      } else {
        const s = sets.find((x) => x.id === one.dataset.set), c = s.cards.find((x) => x.id === id);
        const { data, error } = await sb.from('wishlist').insert(wishRow(s, c, v || null)).select('id').single();
        if (error) { one.disabled = false; return toast('Erreur : ' + (WISH_TABLE_MISSING.test(error.message) ? 'liste de souhaits indisponible' : error.message)); }
        wished.set(key, data.id);
        toast('Ajoutée à tes souhaits');
      }
      draw();
    } else if (all) {
      const rows = missingSlots().filter((x) => !wished.has(wishKey(x.c.id, x.variant))).map((x) => wishRow(x.s, x.c, x.variant));
      if (!rows.length || !confirm(`Ajouter ${rows.length} carte${rows.length > 1 ? 's' : ''} à ta liste de souhaits ?\n\nSans prix cible : tu pourras en fixer un pour chacune dans Souhaits. Elles seront surveillées dans Opportunités.`)) return;
      all.disabled = true;
      const { data, error } = await sb.from('wishlist').insert(rows).select('id,tcgdex_id,variant');
      if (error) { all.disabled = false; return toast('Erreur : ' + (WISH_TABLE_MISSING.test(error.message) ? 'liste de souhaits indisponible' : error.message)); }
      for (const w of data ?? []) wished.set(wishKey(w.tcgdex_id, w.variant), w.id);
      toast(`${rows.length} carte${rows.length > 1 ? 's ajoutées' : ' ajoutée'} à tes souhaits`);
      draw();
    }
  });
  document.getElementById('mode').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON' || e.target.disabled) return;
    mode = e.target.dataset.m;
    document.querySelectorAll('#mode button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    draw();
  });
  draw();

  // Prix et variantes : chargés après l'affichage
  const totalCards = st.cards.length;
  const progressBy = new Map();
  const parts = await Promise.all(sets.map((s) => getSetDetails(s, (done) => {
    progressBy.set(s.id, done);
    const el = document.getElementById('loadinfo');
    if (el) el.textContent = `Chargement des prix et des variantes : ${[...progressBy.values()].reduce((a, b) => a + b, 0)}/${totalCards}…`;
  })));
  if (!document.getElementById('loadinfo')) return;
  details = Object.assign({}, ...parts);
  const missingDetails = totalCards - Object.keys(details).length;
  document.getElementById('loadinfo').textContent = `Prix : moyenne des ventes Cardmarket sur 30 jours, toutes langues confondues.${missingDetails ? ` ${missingDetails} carte${missingDetails > 1 ? 's' : ''} non chargée${missingDetails > 1 ? 's' : ''} (TCGdex ne répond pas) : recharge la page plus tard.` : ''} Le master set compte chaque variante que TCGdex indique (normale, holo, reverse).`;
  document.querySelector('#mode [data-m=master]').disabled = false;
  draw();
  fillAltImages();
}

// Doublons : cartes (non gradées, non vendues) détenues en plus d'un exemplaire, même carte, variante et langue
// Doublon qui vaut la peine d'être vendu : seuil à l'unité (en dessous, les frais d'envoi mangent la vente)
const DUP_SELL_MIN = 1;
function duplicates(items) {
  const groups = new Map();
  for (const i of items) {
    if (i.category !== 'carte' || isOut(i)) continue;
    const k = [i.tcgdex_id || norm(i.name), i.variant ?? '', i.language ?? 'FR'].join('|');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  const res = { ids: new Set(), groups: 0, extra: 0, extraValue: 0, sellN: 0, sellValue: 0, byId: new Map() };
  for (const g of groups.values()) {
    const qty = g.reduce((s, i) => s + i.quantity, 0);
    if (qty < 2) continue;
    res.groups++;
    res.extra += qty - 1;
    const unit = g.find((i) => i.current)?.current.value;
    if (unit != null) res.extraValue += (qty - 1) * Number(unit);
    if (unit != null && Number(unit) >= DUP_SELL_MIN) { res.sellN += qty - 1; res.sellValue += (qty - 1) * Number(unit); }
    const info = { qty, extra: qty - 1, unit: unit != null ? Number(unit) : null, lines: g.length };
    g.forEach((i) => { res.ids.add(i.id); res.byId.set(i.id, info); });
  }
  return res;
}

// ---------------------------------------------------------------------------
// Ajout
// ---------------------------------------------------------------------------
// arg (depuis un set) : « idTCGdex|variante » pour ouvrir directement le formulaire de cette carte
async function viewAdd(arg) {
  app.innerHTML = `
    <h2>Ajouter</h2>
    <div class="seg" id="addcat">
      ${Object.entries(CATEGORIES).map(([k, l], i) => `<button data-cat="${k}" aria-pressed="${i === 0}">${l}</button>`).join('')}
    </div>
    <div id="addbody"></div>`;
  const body = document.getElementById('addbody');
  const show = (cat) => (cat === 'scelle' ? showItemForm(body, { category: 'scelle' }) : showCardSearch(body, cat));
  document.getElementById('addcat').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    document.querySelectorAll('#addcat button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    show(e.target.dataset.cat);
  });
  if (!arg) return show('carte');
  // Depuis la recherche : produit scellé du catalogue déjà associé
  if (arg.startsWith('scelle:')) {
    document.querySelectorAll('#addcat button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.cat === 'scelle'));
    const p = (await getSealedCatalog().catch(() => null))?.byId.get(Number(arg.slice(7)));
    return showItemForm(body, p ? { category: 'scelle', cardmarket_id: p.id, name: p.fr, product_type: sealedType(p), set_name: p.set || null } : { category: 'scelle' });
  }
  if (arg.startsWith('tire:')) {
    const from = arg.slice(5);
    body.insertAdjacentHTML('beforebegin', '<p class="small muted" id="tirenote">Carte tirée du produit ouvert : cherche-la ci-dessous.</p>');
    const form = (card) => { document.getElementById('tirenote')?.remove(); return showItemForm(body, { category: 'carte', opened_from: from }, card); };
    return showCardSearch(body, 'carte', null, form);
  }
  const [id, variant] = arg.split('|');
  body.innerHTML = '<p class="muted small">Chargement de la fiche…</p>';
  const card = await fetchCard(id).catch(() => null);
  if (!card) return show('carte');
  await showItemForm(body, { category: 'carte', variant: variant || undefined }, card);
  body.insertAdjacentHTML('afterbegin', '<p><a href="javascript:history.back()">← Retour au set</a></p>');
}

function showCardSearch(body, category, base = null, onPick = null) {
  body.innerHTML = `
    <div class="stack">
      <div>
        <label for="cq">Nom de la carte, éventuellement suivi du numéro</label>
        <input id="cq" type="search" placeholder="ex. Pikachu 173 ou Dracaufeu" autocomplete="off">
      </div>
      <div id="cres"></div>
      <button class="link" id="manual">${base ? 'Revenir au formulaire sans changer' : onPick ? 'Annuler' : 'La carte est introuvable : saisie libre'}</button>
    </div>`;
  const input = document.getElementById('cq');
  const res = document.getElementById('cres');
  let timer, seq = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++seq;
      res.innerHTML = '<p class="muted small">Recherche…</p>';
      try {
        const [cards, names] = await Promise.all([searchCards(input.value), getSetNames()]);
        if (mine !== seq) return;
        res.innerHTML = cards.length
          ? `<div class="results">${cards.map((c) => `
              <button data-id="${esc(c.id)}">
                ${c.image ? `<img loading="lazy" alt="" onerror="this.remove()" src="${esc(imgUrl(c.image))}">` : `<div class="noimg">Pas d'image</div>`}
                <div class="cap"><strong>${esc(c.name)}</strong> ${esc(c.localId)}<br><span class="muted">${esc(names.get(setIdOf(c.id)) ?? setIdOf(c.id))}</span></div>
              </button>`).join('')}</div>`
          : '<p class="muted small">Aucun résultat. Essaie le nom seul, ou la saisie libre.</p>';
      } catch (e) {
        res.innerHTML = `<p class="muted small">TCGdex ne répond pas (${esc(e.message)}).</p>`;
      }
    }, 350);
  });
  res.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-id]');
    if (!btn) return;
    res.innerHTML = '<p class="muted small">Chargement de la fiche…</p>';
    const card = await fetchCard(btn.dataset.id);
    if (onPick) return onPick(card);
    showItemForm(body, base ? { ...base } : { category }, card);
  });
  document.getElementById('manual').addEventListener('click', () => (onPick ? onPick(null) : showItemForm(body, base ? { ...base } : { category })));
  input.focus();
}

function options(list, selected, labels) {
  return list.map((v) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(labels ? labels[v] : v)}</option>`).join('');
}

// Formulaire commun à l'ajout et à la modification.
// item : valeurs existantes ; card : fiche TCGdex choisie (facultatif)
async function showItemForm(body, item, card = null) {
  const cat = item.category;
  const editing = Boolean(item.id);
  const tcgId = cat === 'jumbo' ? null : card?.id ?? item.tcgdex_id ?? null;
  const variants = card ? Object.entries(card.variants ?? {}).filter(([, ok]) => ok).map(([k]) => k) : [];
  // Holo cosmos (illustration et bords à paillettes : blisters, coffrets, promos) : jamais listée par TCGdex, toujours proposée
  const variantList = variants.length ? [...variants, 'holo cosmos'] : Object.keys(VARIANTS);
  const openings = cat === 'scelle' ? [] : (await loadItems().catch(() => [])).filter((x) => x.category === 'scelle' && isOpened(x))
    .sort((a, b) => b.opened_date.localeCompare(a.opened_date) || a.name.localeCompare(b.name, 'fr'));
  const tpImg = card ? tcgplayerImage((card.variants_detailed ?? []).find((v) => v.thirdParty?.tcgplayer)?.thirdParty.tcgplayer) : null;
  const defaults = {
    name: card?.name ?? item.name ?? '',
    set_name: setLabel(card?.set?.name) ?? item.set_name ?? '',
    card_number: card ? `${card.localId}${card.set?.cardCount?.official ? '/' + card.set.cardCount.official : ''}` : item.card_number ?? '',
    variant: item.variant && variantList.includes(item.variant) ? item.variant : variantList.includes('normal') ? 'normal' : variantList[0],
    // Sans image TCGdex (Collection Classique, promos récentes…) : image TCGplayer de la fiche
    image_url: card?.image ?? (card ? tpImg : null) ?? item.image_url ?? null,
  };
  const autoPriced = cat === 'carte' && tcgId;
  const imgSrc = defaults.image_url ? imgUrl(defaults.image_url, 'high') : await photoUrl(item.photo_path);

  body.innerHTML = `
    <form id="itemform" class="stack">
      ${imgSrc ? `<img class="big" referrerpolicy="no-referrer" alt="${esc(defaults.name)}" src="${esc(imgSrc)}">`
        : card ? '<div class="bignoimg">Pas d\'image officielle</div>' : ''}
      ${card ? `<div class="notice">Vérifie que c'est bien ta carte : <strong>${esc(card.name)}</strong>, ${esc(card.set?.name)} ${esc(defaults.card_number)}${card.rarity ? ` · ${esc(card.rarity)}` : ''}.</div>` : ''}
      ${cat === 'jumbo' ? '<div class="notice small">Carte jumbo : hors sets. Cardmarket n\'en cote presque aucune : relie-la à sa fiche TCGplayer (plus bas) pour un prix automatique, sinon indique ta propre estimation.</div>' : ''}
      ${editing && cat !== 'scelle' && cat !== 'jumbo' ? `<div class="card small">${tcgId ? `Carte TCGdex : <strong>${esc(tcgId)}</strong>` : '<span class="muted">Pas reliée à une carte TCGdex : pas d\'image ni de prix Cardmarket automatiques.</span>'}
        <br><button type="button" class="link" id="relink">${tcgId ? 'Changer de carte' : 'Relier à une carte TCGdex'}</button></div>` : ''}
      ${editing ? '' : '<div id="already"></div>'}
      <div><label for="f-name">Nom</label><input id="f-name" name="name" required value="${esc(defaults.name)}"></div>
      ${cat === 'scelle' ? `
        <div class="card stack" id="cmbox">
          <div><label for="sq">Produit Cardmarket (pour le prix automatique)</label>
            <input id="sq" type="search" autocomplete="off" placeholder="ex. ETB Zénith Suprême, tri-pack Électhor, mini-tin Dracaufeu"></div>
          <div id="slinked" class="small"></div>
          <div id="sres"></div>
        </div>
        <div class="row2">
          <div><label for="f-type">Type de produit</label><select id="f-type" name="product_type">${options(PRODUCT_TYPES, item.product_type)}</select></div>
          <div><label for="f-set">Extension</label><input id="f-set" name="set_name" value="${esc(defaults.set_name)}"></div>
        </div>` : `
        <div class="row2">
          <div><label for="f-set">Extension</label><input id="f-set" name="set_name" value="${esc(defaults.set_name)}" ${card ? 'readonly' : ''}></div>
          <div><label for="f-num">Numéro</label><input id="f-num" name="card_number" value="${esc(defaults.card_number)}" ${card ? 'readonly' : ''}></div>
        </div>
        <div class="row2">
          <div><label for="f-var">Variante</label><select id="f-var" name="variant">${options(variantList, defaults.variant, VARIANTS)}</select></div>
          ${cat === 'carte' || cat === 'jumbo'
            ? `<div><label for="f-cond">État</label><select id="f-cond" name="condition"><option value="">—</option>${options(CONDITIONS, item.condition ?? 'Near Mint')}</select></div>`
            : `<div><label for="f-grader">Société de gradation</label><select id="f-grader" name="grader">${options(GRADERS, item.grader)}</select></div>`}
        </div>
        ${cat === 'jumbo' ? `<div><label for="f-tcgp">Fiche TCGplayer, pour le prix automatique (facultatif)</label>
          <input id="f-tcgp" name="tcgplayer_id" inputmode="url" autocomplete="off" value="${esc(item.tcgplayer_id ?? '')}" placeholder="numéro ou adresse tcgplayer.com/product/…">
          <p class="small muted" style="margin:4px 0 0">Catégorie « Jumbo Cards » de tcgplayer.com : prix du marché américain (version anglaise), converti en euros. Le prix arrive au relevé suivant.</p></div>` : ''}
        ${cat === 'gradee' ? `<div><label for="f-grade">Note</label><input id="f-grade" name="grade" inputmode="decimal" value="${esc(item.grade ?? '')}" placeholder="ex. 10"></div>
        <div><label for="f-tcgp">Fiche TCGplayer, pour le prix PSA automatique (facultatif)</label>
          <input id="f-tcgp" name="tcgplayer_id" inputmode="url" autocomplete="off" value="${esc(item.tcgplayer_id ?? '')}" placeholder="numéro ou adresse tcgplayer.com/product/…">
          <p class="small muted" style="margin:4px 0 0">PSA uniquement, cartes anglaises ou japonaises. Cherche la carte sur tcgplayer.com et colle l'adresse de sa page. Le prix arrive au relevé suivant (chaque matin).</p></div>` : ''}`}
      <div class="row2">
        <div><label for="f-lang">Langue</label><select id="f-lang" name="language">${options(LANGUAGES, item.language ?? 'FR', LANG_LABELS)}</select></div>
        <div><label for="f-qty">Quantité</label><input id="f-qty" name="quantity" type="number" min="1" step="1" value="${item.quantity ?? 1}"></div>
      </div>
      <div class="row2">
        <div><label for="f-pp">Prix d'achat unitaire (€)</label><input id="f-pp" name="purchase_price" inputmode="decimal" value="${item.purchase_price ?? (item.opened_from && !editing ? 0 : '')}"></div>
        <div><label for="f-pd">Date d'achat</label><input id="f-pd" name="purchase_date" type="date" value="${item.purchase_date ?? ''}"></div>
      </div>
      <div><label for="f-fees">Frais d'achat pour toute la ligne (€, facultatif)</label><input id="f-fees" name="purchase_fees" inputmode="decimal" placeholder="Port, commission…" value="${item.purchase_fees != null ? esc(String(item.purchase_fees).replace('.', ',')) : ''}"></div>
      ${autoPriced ? `<div class="card small" id="pricepreview">Prix Cardmarket : chargement…</div>` : ''}
      ${!editing && !autoPriced ? `<div id="valbox"><label for="f-val">Valeur actuelle unitaire (€)</label><input id="f-val" name="value" inputmode="decimal" placeholder="Ta propre estimation"></div>` : ''}
      ${autoPriced && !editing ? `<p class="muted small">Si la langue n'est pas FR ou l'état pas Near Mint, le prix Cardmarket reste une référence générale : tu pourras ajouter une valeur manuelle depuis la fiche.</p>` : ''}
      <div><label for="f-adj">Ajustement du prix automatique (%)</label>
        <input id="f-adj" name="price_adjust" inputmode="decimal" placeholder="0" value="${item.price_adjust != null && Number(item.price_adjust) !== 0 ? esc(String(item.price_adjust).replace('.', ',')) : ''}">
        <p class="small muted" style="margin:4px 0 0">Le prix Cardmarket mélange les langues. Exemple : +30 si ta version française se vend 30 % plus cher, −20 pour un état abîmé. Appliqué chaque jour au prix relevé, jamais à tes valeurs manuelles.</p></div>
      <div><label for="f-photo">Photo personnelle (facultatif)</label><input id="f-photo" name="photo" type="file" accept="image/*"></div>
      <div><label for="f-img">Adresse de l'image (facultatif)</label>
        <input id="f-img" name="image_custom" type="url" inputmode="url" autocomplete="off" value="${esc(isAutoImage(item.image_url) ? '' : item.image_url ?? '')}" placeholder="https://…">
        <p class="small muted" style="margin:4px 0 0">Sur un site, appui long sur l'image du produit, « Copier l'adresse de l'image », puis colle-la ici. Elle remplace l'image officielle ; laisse vide pour garder celle-ci.</p>
        <div id="imgprev" class="small"></div></div>
      ${cat !== 'scelle' && (openings.length || item.opened_from) ? `<div><label for="f-from">Tirée de (produit scellé ouvert)</label>
        <select id="f-from" name="opened_from"><option value="">— Achetée à l'unité —</option>${openings.map((o) => `<option value="${o.id}"${o.id === item.opened_from ? ' selected' : ''}>${esc(openingLabel(o))}</option>`).join('')}</select>
        <p class="small muted" style="margin:4px 0 0">Carte tirée d'un booster ou d'un coffret : laisse le prix d'achat à 0 €, son coût est celui du produit ouvert (voir son bilan d'ouverture).</p></div>` : ''}
      <div><label for="f-notes">Notes</label><textarea id="f-notes" name="notes" rows="2">${esc(item.notes ?? '')}</textarea></div>
      <button class="primary" type="submit">${editing ? 'Enregistrer les modifications' : 'Ajouter à ma collection'}</button>
      ${editing ? `<button class="secondary" type="button" id="cancel">Annuler</button>` : ''}
    </form>`;

  const form = document.getElementById('itemform');
  // Image TCGdex annoncée mais absente de leur serveur (ex. Mew RGB) : image TCGplayer, enregistrée à sa place
  form.querySelector('img.big')?.addEventListener('error', (e) => {
    if (card && tpImg && defaults.image_url !== tpImg && isTcgdexImage(defaults.image_url)) {
      defaults.image_url = tpImg;
      e.target.src = tpImg;
    } else e.target.remove();
  });
  let livePrice = null;
  if (autoPriced) {
    const preview = document.getElementById('pricepreview');
    const fullCard = card ?? (await fetchCard(tcgId).catch(() => null));
    // Lien pour acheter la carte : fiche Cardmarket exacte si TCGdex la connaît, sinon recherche par nom
    const cmId = [fullCard?.pricing?.cardmarket?.idProduct, ...(fullCard?.variants_detailed ?? []).map((x) => x.thirdParty?.cardmarket)].find(Number.isInteger);
    const cmName = fullCard?.name ?? form.name?.value ?? '';
    const cmLine = cmLinkLine(cmId, cmName);
    const update = () => {
      livePrice = pickPrice(fullCard?.pricing?.cardmarket, form.variant?.value);
      preview.innerHTML = (livePrice
        ? `Prix Cardmarket (${esc(VARIANTS[form.variant?.value] ?? '')}) : <strong>${eur(livePrice.value)}</strong> moyenne des ventes 30 j · ${eur(livePrice.low)} plus bas`
        : 'Pas de prix Cardmarket pour cette variante : ajoute une valeur manuelle depuis la fiche.') + cmLine;
    };
    form.variant?.addEventListener('change', update);
    update();
  }
  document.getElementById('cancel')?.addEventListener('click', () => (location.hash = `#/item/${item.id}`));
  document.getElementById('relink')?.addEventListener('click', () => showCardSearch(body, cat, item));

  // Scellé : liaison à un produit du catalogue Cardmarket
  let cmId = item.cardmarket_id ?? null;
  let cmPrice = null;
  // Ajout : signale si cette carte ou ce produit est déjà dans la collection (même langue et variante)
  const checkSame = async () => {
    const box = document.getElementById('already');
    if (!box) return;
    const same = findSame({
      category: cat, tcgdex_id: tcgId, cardmarket_id: cat === 'scelle' ? cmId : null, name: form.name.value,
      language: form.language.value, variant: form.variant?.value || null, grade: form.grade?.value?.trim() || null,
      tcgplayer_id: cat === 'gradee' ? parseTcgplayerId(form.tcgplayer_id?.value?.trim()) : null,
    }, await loadItems().catch(() => []));
    box.innerHTML = same ? `<div class="notice">Déjà dans ta collection : <a href="#/item/${same.id}">${same.quantity} exemplaire${same.quantity > 1 ? 's' : ''}</a>${same.purchase_date ? `, achat du ${frDate(same.purchase_date)}` : ''}. À l'ajout, tu pourras l'ajouter à cette ligne ou en créer une séparée.</div>` : '';
  };
  if (!editing) { form.addEventListener('change', checkSame); checkSame(); }
  if (cat === 'scelle') {
    const linked = document.getElementById('slinked');
    const res = document.getElementById('sres');
    const valbox = document.getElementById('valbox');
    const showLinked = async () => {
      if (!cmId) {
        cmPrice = null;
        linked.innerHTML = '<span class="muted">Aucun produit associé : la valeur sera à saisir à la main.</span>';
        if (valbox) valbox.hidden = false;
        return;
      }
      const { byId } = await getSealedCatalog();
      const p = byId.get(cmId);
      cmPrice = sealedPrice(p);
      linked.innerHTML = p
        ? `<div>Associé à : <strong>${esc(p.fr)}</strong><br><span class="muted">${esc(p.en)}</span></div>
           <div>Prix Cardmarket : <strong>${eur(p.price)}</strong> prix moyen de vente${p.low ? ` · ${eur(p.low)} plus bas` : ''}</div>
           <button type="button" class="link" id="unlink">Dissocier</button>`
        : `<span class="muted">Produit Cardmarket n° ${cmId} introuvable dans le catalogue.</span> <button type="button" class="link" id="unlink">Dissocier</button>`;
      if (valbox) valbox.hidden = Boolean(cmPrice);
      document.getElementById('unlink').addEventListener('click', () => { cmId = null; showLinked(); });
    };
    showLinked();
    if (linkIntent) { linkIntent = false; const sq = document.getElementById('sq'); sq.scrollIntoView({ block: 'center' }); sq.focus(); }
    let timer;
    document.getElementById('sq').addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const found = await searchSealed(e.target.value);
        res.innerHTML = found.length
          ? `<ul class="list">${found.map((p) => `<li><a href="#" data-cm="${p.id}" style="grid-template-columns:1fr auto">
              <span><span class="name">${esc(p.fr)}</span><br><span class="sub">${esc(p.type)}${p.fr !== p.en ? ` · ${esc(p.en)}` : ''}</span></span>
              <span class="price">${eur(p.price)}</span></a></li>`).join('')}</ul>`
          : e.target.value.trim().length > 1 ? '<p class="muted small">Aucun produit trouvé. Essaie d\'autres mots (extension, type, Pokémon).</p>' : '';
      }, 250);
    });
    res.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-cm]');
      if (!a) return;
      e.preventDefault();
      cmId = Number(a.dataset.cm);
      const p = (await getSealedCatalog()).byId.get(cmId);
      if (!editing || !form.name.value.trim()) form.name.value = p.fr;
      form.product_type.value = sealedType(p);
      if (p.set && !form.set_name.value.trim()) form.set_name.value = p.set;
      res.innerHTML = '';
      document.getElementById('sq').value = '';
      showLinked();
      checkSame();
    });
  }

  // Aperçu de l'image collée, pour voir tout de suite si le site autorise son affichage
  const imgInput = document.getElementById('f-img');
  const showPreview = () => {
    const box = document.getElementById('imgprev');
    let url = null;
    try { url = parseImageUrl(imgInput.value); } catch (err) { box.innerHTML = `<p class="down">${esc(err.message)}</p>`; return; }
    if (!url) { box.innerHTML = ''; return; }
    box.innerHTML = '<p class="muted">Chargement de l\'aperçu…</p>';
    const im = new Image();
    im.referrerPolicy = 'no-referrer';
    im.className = 'preview';
    im.alt = 'Aperçu';
    im.onload = () => { box.innerHTML = ''; box.append(im); };
    im.onerror = () => { box.innerHTML = '<p class="down">Cette image ne s\'affiche pas : le site bloque peut-être son affichage ailleurs, ou ce n\'est pas l\'adresse d\'une image. Essaie un autre site, ou ta photo personnelle.</p>'; };
    im.src = url;
  };
  imgInput.addEventListener('change', showPreview);
  imgInput.addEventListener('paste', () => setTimeout(showPreview, 0));
  if (imgInput.value) showPreview();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const f = new FormData(form);
      const row = {
        category: cat,
        name: f.get('name').trim(),
        tcgdex_id: tcgId,
        set_name: f.get('set_name')?.trim() || null,
        card_number: f.get('card_number')?.trim() || null,
        language: f.get('language'),
        variant: f.get('variant') || null,
        condition: f.get('condition') || null,
        grader: f.get('grader') || null,
        grade: f.get('grade')?.trim() || null,
        product_type: f.get('product_type') || null,
        quantity: Math.max(1, parseInt(f.get('quantity')) || 1),
        purchase_price: num(f.get('purchase_price')),
        purchase_date: f.get('purchase_date') || null,
        image_url: isAutoImage(defaults.image_url) ? defaults.image_url : null,
        notes: f.get('notes')?.trim() || null,
      };
      const fees = num(f.get('purchase_fees'));
      if (fees != null && !(fees >= 0)) throw new Error('frais d\'achat : un montant positif');
      // Colonnes ajoutées par le bloc 8 du schéma : envoyées seulement si renseignées ou déjà présentes
      if (fees != null || 'purchase_fees' in item) row.purchase_fees = fees;
      const adj = parseAdjust(f.get('price_adjust'));
      // Colonne ajoutée par le bloc 7 du schéma : envoyée seulement si renseignée ou déjà présente
      if (adj != null || 'price_adjust' in item) row.price_adjust = adj;
      const customImg = parseImageUrl(f.get('image_custom'));
      if (cat === 'scelle') row.cardmarket_id = cmId;
      if (cat === 'gradee' || cat === 'jumbo') {
        const raw = f.get('tcgplayer_id')?.trim();
        row.tcgplayer_id = parseTcgplayerId(raw);
        if (raw && !row.tcgplayer_id) throw new Error('fiche TCGplayer illisible : colle le numéro ou l\'adresse de la page produit');
        if (!row.image_url || /tcgplayer-cdn/.test(row.image_url)) row.image_url = tcgplayerImage(row.tcgplayer_id);
      }
      if (customImg) row.image_url = customImg;
      // Colonne ajoutée par le bloc 12 du schéma : envoyée seulement si renseignée ou déjà présente
      const from = f.get('opened_from');
      if (from || 'opened_from' in item) row.opened_from = from || null;
      const file = f.get('photo');
      if (file && file.size) row.photo_path = await uploadPhoto(file);

      let id = item.id;
      // Même carte ou même produit déjà dans la collection : proposer d'ajouter à cette ligne
      // (une carte tirée d'un produit ouvert garde sa propre ligne, pour le bilan de l'ouverture)
      const same = editing || row.opened_from ? null : findSame(row, await loadItems());
      if (same && confirm(`Tu as déjà « ${same.name} » : ${same.quantity} exemplaire(s)${same.purchase_date ? `, achat du ${frDate(same.purchase_date)}` : ''}.

OK : ajouter à cette ligne (quantité, prix d'achat moyen, frais, notes).
Annuler : créer une ligne séparée.`)) {
        await mergeInto(same, { quantity: row.quantity, purchase_price: row.purchase_price, purchase_fees: row.purchase_fees ?? null, notes: row.notes, purchase_date: row.purchase_date });
        invalidate();
        toast(`Ajouté à ta ligne existante : ${same.quantity} exemplaires`);
        location.hash = `#/item/${same.id}`;
        return;
      }
      if (editing) {
        const { error } = await sb.from('items').update(row).eq('id', id);
        if (error) throw error;
      } else {
        const { data, error } = await sb.from('items').insert(row).select('id').single();
        if (error) throw error;
        id = data.id;
      }
      // Valeur de départ : prix Cardmarket pour une carte, saisie manuelle sinon
      const prices = [];
      if (autoPriced && livePrice) prices.push({ item_id: id, date: today(), value: livePrice.value, low: livePrice.low, avg30: livePrice.avg30, source: 'tcgdex' });
      if (cat === 'scelle' && cmId && cmPrice) prices.push({ item_id: id, date: today(), value: cmPrice.value, low: cmPrice.low, source: 'cardmarket' });
      const manual = cat === 'scelle' && cmPrice ? null : num(f.get('value'));
      if (manual != null) prices.push({ item_id: id, date: today(), value: manual, source: 'manuel' });
      if (prices.length) {
        const { error } = await sb.from('price_history').upsert(prices, { onConflict: 'item_id,date,source' });
        if (error) throw error;
      }
      invalidate();
      toast(editing ? 'Modifications enregistrées' : 'Ajouté à ta collection');
      location.hash = `#/item/${id}`;
    } catch (err) {
      toast('Erreur : ' + (err.message ?? err), 5000);
      btn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------------------
// Fiche d'un élément
// ---------------------------------------------------------------------------
async function viewItem(id) {
  const items = await loadItems();
  const i = items.find((x) => x.id === id);
  if (!i) { app.innerHTML = '<p>Élément introuvable.</p>'; return; }
  let { data: hist, error } = await sb.from('price_history').select('*').eq('item_id', id).order('date');
  // Hors ligne : fiche sans historique plutôt qu'une erreur
  if (error && offlineSince && isNetErr(error)) hist = [];
  else if (error) throw error;
  // Scellé relié à Cardmarket sans photo : image du catalogue (comme dans les listes)
  const catImg = !i.image_url && !i.photo_path && i.category === 'scelle' && i.cardmarket_id
    ? (await getSealedCatalog().catch(() => null))?.byId.get(Number(i.cardmarket_id))?.img : null;
  const img = i.image_url ? imgUrl(i.image_url, 'high') : (await photoUrl(i.photo_path)) ?? (catImg ? imgUrl(catImg) : null) ?? (i.tcgdex_id && i.category !== 'scelle' ? await altImage(i.tcgdex_id).then((u) => (u ? imgUrl(u, 'high') : null)) : null);
  const photo = i.image_url && i.photo_path ? await photoUrl(i.photo_path) : null;
  const cur = i.current;
  const cost = costOf(i);
  const gain = isOpened(i) ? null : isSold(i) ? (cost != null ? proceedsOf(i) - cost : null) : cur && cost != null ? cur.value * i.quantity - cost : null;

  // Une valeur par jour pour la courbe (le manuel l'emporte le même jour)
  const adjusted = cur && cur.source !== 'manuel' && i.price_adjust != null && Number(i.price_adjust) !== 0;
  const byDay = new Map();
  for (const h of hist) if (!byDay.has(h.date) || h.source === 'manuel') byDay.set(h.date, h.source === 'manuel' ? Number(h.value) : applyAdjust(h.value, i.price_adjust));
  const points = [...byDay].map(([d, v]) => ({ d, v }));
  if (points.length && points[points.length - 1].d !== today()) points.push({ d: today(), v: points[points.length - 1].v });
  // Variation sur 30 jours de la valeur unitaire (dernier point d'il y a 30 jours ou plus, sinon le plus ancien)
  const d30 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const past = [...points].reverse().find((p) => p.d <= d30) ?? (points.length > 1 ? points[0] : null);
  const now = points[points.length - 1];
  const move30 = past && now && past.v > 0 && past !== now ? { d: now.v - past.v, pct: (100 * (now.v - past.v)) / past.v, since: past.d } : null;
  // Pastilles d'identité : extension, numéro, version, état, gradation, quantité
  const chips = [i.set_name, i.card_number, i.category === 'gradee' && (i.grader || i.grade) ? `${i.grader ?? ''} ${i.grade ?? ''}`.trim() : null,
    i.category === 'scelle' ? i.product_type : null, i.variant && i.variant !== 'normal' ? VARIANTS[i.variant] ?? i.variant : null,
    i.condition, i.quantity > 1 ? `×${i.quantity}` : null].filter(Boolean);

  app.innerHTML = `
    <div class="stack">
      ${img ? (() => {
        const tag = `<img class="big hero" referrerpolicy="no-referrer" onerror="${photo ? `this.onerror=null;this.src='${esc(photo)}'` : '(this.closest(\'.holo\') || this).remove()'}" alt="${esc(i.name)}" src="${esc(img)}">`;
        return isHolo(i) ? `<div class="holo">${tag}<span class="shine" aria-hidden="true"></span><span class="glare" aria-hidden="true"></span></div>` : tag;
      })() : ''}
      <div class="itemhead">
        <h2>${flag(i.language)} ${esc(i.name)}</h2>
        ${chips.length ? `<div class="chips">${chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div>` : ''}
        ${isSold(i) || isOpened(i) ? `<div class="muted small">${esc(isSold(i) ? `vendu le ${frDate(i.sold_date)}` : `ouvert le ${frDate(i.opened_date)}`)}</div>` : ''}
      </div>
      <div class="tiles quad">
        <div class="tile"><div class="label">Valeur unitaire</div><div class="val">${eur(cur?.value)}</div></div>
        <div class="tile"><div class="label">Total (×${i.quantity})</div><div class="val">${cur ? eur(cur.value * i.quantity) : '—'}</div></div>
        <div class="tile"><div class="label">Plus-value${isSold(i) ? ' réalisée' : ''}</div><div class="val ${gain == null ? '' : gain >= 0 ? 'up' : 'down'}">${gain == null ? '—' : (gain >= 0 ? '+' : '') + eur(gain)}</div><div class="sub">${cost != null ? `payé ${eur(cost)}` : 'prix d\'achat non saisi'}</div></div>
        <div class="tile"><div class="label">Sur 30 jours</div><div class="val ${move30 ? (move30.d >= 0 ? 'up' : 'down') : ''}">${move30 ? `${move30.pct >= 0 ? '+' : ''}${move30.pct.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %` : '—'}</div><div class="sub">${move30 ? `${move30.d >= 0 ? '+' : ''}${eur(move30.d)} l'unité` : 'pas assez d\'historique'}</div></div>
      </div>
      ${cur ? `<p class="muted small">Dernière valeur : ${cur.source === 'manuel' ? 'saisie manuelle' : cur.source === 'psa' ? `prix médian des ventes ${esc(i.grader ?? '')} ${esc(i.grade ?? '')} sur 30 jours${cur.sales ? ` (${cur.sales} ventes)` : ''}, eBay et Fanatics Collect, converti en euros au taux BCE,` : cur.source === 'cardmarket' ? 'prix moyen de vente Cardmarket' : cur.source === 'tcgplayer' ? 'prix de marché TCGplayer (ventes américaines, version anglaise), converti en euros au taux BCE,' : 'moyenne des ventes Cardmarket sur 30 jours'}${adjusted ? ` (${eur(cur.raw_value)}, ajusté de ${fmtAdjust(i.price_adjust)})` : ''} du ${new Date(cur.date + 'T00:00:00').toLocaleDateString('fr-FR')}${cur.avg30 && cur.source !== 'tcgdex' ? ` · moyenne 30 j ${eur(cur.avg30)}` : ''}${cur.low ? ` · plus bas ${eur(cur.low)}` : ''}</p>` : ''}
    </div>
    ${i.opened_from ? (() => { const o = items.find((x) => x.id === i.opened_from); return o ? `<div class="notice">Tirée de <a href="#/item/${o.id}">${esc(openingLabel(o))}</a>.</div>` : ''; })() : ''}
    ${isOpened(i) ? (() => {
      const pulls = pullsOf(i, items), val = pulls.reduce((t, x) => t + pullValue(x), 0), c = costOf(i);
      return `<section class="card" style="margin-top:12px"><h3 style="margin:0 0 6px">Bilan de l'ouverture</h3>
        <p style="margin:0">Coût : <strong>${c != null ? eur(c) : '—'}</strong> · Cartes tirées : <strong>${eur(val)}</strong> (${pulls.reduce((t, x) => t + x.quantity, 0)} carte${pulls.length > 1 ? 's' : ''})
        ${c != null && pulls.length ? ` · Bilan : <strong class="${val - c >= 0 ? 'up' : 'down'}">${val - c >= 0 ? '+' : ''}${eur(val - c)}</strong>` : ''}</p>
        ${pulls.length ? itemList(pulls) : '<p class="muted small">Aucune carte reliée pour l\'instant.</p>'}
        <a class="small" href="#/ajouter/tire:${i.id}">+ Ajouter une carte tirée de ce produit</a>
        <p class="small muted" style="margin:6px 0 0">Valeur actuelle des cartes, ou montant net de vente pour celles vendues. Une carte déjà dans ta collection se relie depuis « Modifier », champ « Tirée de ».</p></section>`;
    })() : ''}
    ${isOpened(i) ? `<div class="notice">Ouvert le ${frDate(i.opened_date)}${i.quantity > 1 ? ` (${i.quantity} exemplaires)` : ''}${costOf(i) != null ? `, coût d'achat ${eur(costOf(i))}` : ''}. Ce produit ne compte plus dans la valeur de ta collection. <button class="link" id="unopen">Annuler l'ouverture</button></div>` : ''}
    ${isSold(i) ? `<div class="notice">Vendu le ${frDate(i.sold_date)} : ${i.quantity} × ${eur(i.sold_price)}${i.sold_fees ? `, frais de vente ${eur(i.sold_fees)}` : ''}, soit ${eur(proceedsOf(i))} net. Cet objet ne compte plus dans la valeur de ta collection. <button class="link" id="unsell">Annuler la vente</button></div>` : ''}
    ${staleNote(i) && cur && !isOut(i) ? `<div class="notice">Cette valeur a été saisie à la main le ${frDate(cur.date)}. Pense à la mettre à jour ci-dessous.</div>` : ''}
    ${!isOut(i) && i.category === 'scelle' && !i.cardmarket_id ? `<div class="notice">Pas relié à un produit Cardmarket : pas de prix automatique. <button class="link" id="link">Relier à Cardmarket</button></div>` : ''}
    ${!isOut(i) && i.category !== 'scelle' && i.category !== 'jumbo' && !i.tcgdex_id && !i.cardmarket_id ? `<div class="notice">Pas reliée à une carte TCGdex${i.category === 'carte' ? ' : pas de prix automatique' : ''}. <button class="link" id="link">Relier à une carte</button></div>` : ''}
    <h2>Évolution de la valeur unitaire</h2>
    <div class="card"><div class="chart" id="chart"></div></div>
    <div id="cmstats"></div>
    <details class="card fold"><summary><strong>Ajouter une valeur manuelle</strong></summary>
    <form id="manual" class="stack" style="margin-top:8px">
      <div class="row2">
        <div><label for="m-val">Valeur unitaire (€)</label><input id="m-val" name="value" inputmode="decimal" required></div>
        <div><label for="m-date">Date</label><input id="m-date" name="date" type="date" value="${today()}" required></div>
      </div>
      <button class="secondary" type="submit">Enregistrer cette valeur</button>
    </form></details>
    <details class="card fold"><summary><strong>Historique des valeurs</strong><span class="muted small">${hist.length} relevé${hist.length > 1 ? 's' : ''}</span></summary>
    ${hist.length ? `<table class="simple"><thead><tr><th>Date</th><th>Source</th><th class="num">Valeur</th><th></th></tr></thead><tbody>
      ${[...hist].reverse().map((h) => `<tr><td>${new Date(h.date + 'T00:00:00').toLocaleDateString('fr-FR')}</td><td>${SOURCE_LABEL[h.source] ?? h.source}</td><td class="num">${eur(h.value)}</td>
        <td class="num">${h.source === 'manuel' ? `<button class="link" data-del="${h.id}" aria-label="Supprimer cette valeur">✕</button>` : ''}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">Aucune valeur enregistrée.</p>'}</details>
    <h2>Détails</h2>
    <dl class="facts card">
      <dt>Catégorie</dt><dd>${CATEGORIES[i.category]}</dd>
      ${i.language ? `<dt>Langue</dt><dd>${FLAGS[i.language] ?? ''} ${esc(i.language)}</dd>` : ''}
      ${i.condition ? `<dt>État</dt><dd>${esc(i.condition)}</dd>` : ''}
      ${i.purchase_price != null ? `<dt>Prix d'achat</dt><dd>${eur(i.purchase_price)} l'unité${i.purchase_date ? ` le ${new Date(i.purchase_date + 'T00:00:00').toLocaleDateString('fr-FR')}` : ''}</dd>` : ''}
      ${i.purchase_fees != null ? `<dt>Frais d'achat</dt><dd>${eur(i.purchase_fees)} pour la ligne</dd>` : ''}
      ${cost != null ? `<dt>Coût de revient</dt><dd>${eur(cost)}</dd>` : ''}
      ${i.tcgdex_id ? `<dt>Référence</dt><dd>${esc(i.tcgdex_id)}</dd>` : ''}
      ${i.cardmarket_id ? `<dt>Fiche Cardmarket${i.category === 'gradee' ? ' (carte non gradée)' : ''}</dt><dd>${cardmarketLink(i.cardmarket_id, String(Number(i.cardmarket_id)), i.language)}</dd>` : ''}
      ${i.tcgplayer_id ? `<dt>Fiche TCGplayer</dt><dd><a href="https://www.tcgplayer.com/product/${Number(i.tcgplayer_id)}" target="_blank" rel="noopener">${Number(i.tcgplayer_id)}</a></dd>` : ''}
      ${i.notes ? `<dt>Notes</dt><dd>${esc(maskText(i.notes))}</dd>` : ''}
    </dl>
    ${photo ? `<h2>Ma photo</h2><img class="big" onerror="this.remove()" alt="Photo personnelle" src="${esc(photo)}">` : ''}
    ${isOut(i) || i.quantity < 2 ? '' : `<details class="card" style="margin-top:20px" id="splitbox">
      <summary><strong>Scinder la ligne</strong></summary>
      <form id="split" class="stack" style="margin-top:10px">
        <p class="small muted" style="margin:0">Déplace une partie des ${i.quantity} exemplaires sur une nouvelle ligne (autre prix d'achat, autre modèle…). L'historique des prix est copié.</p>
        <div class="row2">
          <div><label for="sp-q">Exemplaires à déplacer</label><input id="sp-q" name="q" type="number" min="1" max="${i.quantity - 1}" value="1" required></div>
          <div><label for="sp-name">Nom de la nouvelle ligne</label><input id="sp-name" name="name" value="${esc(i.name)}" required></div>
        </div>
        <div class="row2">
          <div><label for="sp-pp">Prix d'achat unitaire (nouvelle ligne)</label><input id="sp-pp" name="pp" inputmode="decimal" value="${i.purchase_price != null ? esc(String(i.purchase_price).replace('.', ',')) : ''}"></div>
          <div><label for="sp-pd">Date d'achat (nouvelle ligne)</label><input id="sp-pd" name="pd" type="date" value="${i.purchase_date ?? ''}"></div>
        </div>
        <div class="row2">
          <div><label for="sp-rest">Prix d'achat unitaire (ligne d'origine)</label><input id="sp-rest" name="rest" inputmode="decimal" value="${i.purchase_price != null ? esc(String(i.purchase_price).replace('.', ',')) : ''}"></div>
          <div><label for="sp-fees">Frais d'achat (nouvelle ligne)</label><input id="sp-fees" name="fees" inputmode="decimal" placeholder="${i.purchase_fees != null ? 'au prorata' : '—'}"></div>
        </div>
        <div><label for="sp-notes">Notes (nouvelle ligne)</label><textarea id="sp-notes" name="notes" rows="2">${esc(i.notes ?? '')}</textarea></div>
        <button class="primary" type="submit">Scinder</button>
      </form>
    </details>`}
    ${isOut(i) ? '' : (() => {
      const cands = mergeCandidates(i, items);
      return cands.length ? `<details class="card" style="margin-top:20px" id="mergebox">
      <summary><strong>Fusionner avec une autre ligne</strong></summary>
      <form id="merge" class="stack" style="margin-top:10px">
        <p class="small muted" style="margin:0">Pour un même produit saisi deux fois. Cette ligne-ci est gardée : elle reçoit la quantité de l'autre, le prix d'achat moyen, les frais, les notes, et les liens ou l'image qui lui manquent. L'autre ligne est supprimée ; son historique de prix complète celui-ci.</p>
        <div><label for="mg-other">Ligne à fusionner dans celle-ci</label>
          <select id="mg-other" name="other" required><option value="">—</option>
            ${cands.some((c) => c.same) ? `<optgroup label="Même produit">${cands.filter((c) => c.same).map(({ x }) => `<option value="${x.id}">${esc(x.name)} · ${esc(x.language ?? 'FR')}${x.variant && x.variant !== 'normal' ? ` · ${esc(VARIANTS[x.variant] ?? x.variant)}` : ''} · ×${x.quantity}${x.purchase_date ? ` · ${frDate(x.purchase_date)}` : ''}</option>`).join('')}</optgroup>` : ''}
            <optgroup label="Autres lignes (${esc(CATEGORIES[i.category])})">${cands.filter((c) => !c.same).map(({ x }) => `<option value="${x.id}">${esc(x.name)}${x.set_name ? ` · ${esc(x.set_name)}` : ''} · ×${x.quantity}</option>`).join('')}</optgroup>
          </select></div>
        <button class="primary" type="submit">Fusionner</button>
      </form>
    </details>` : '';
    })()}
    ${isOut(i) ? '' : `<details class="card" style="margin-top:20px" id="sellbox">
      <summary><strong>Marquer comme vendu</strong></summary>
      <form id="sell" class="stack" style="margin-top:10px">
        <div class="row2">
          <div><label for="s-q">Quantité vendue</label><input id="s-q" name="q" type="number" min="1" max="${i.quantity}" value="${i.quantity}" required></div>
          <div><label for="s-date">Date de vente</label><input id="s-date" name="date" type="date" value="${today()}" required></div>
        </div>
        <div class="row2">
          <div><label for="s-price">Prix de vente unitaire (€)</label><input id="s-price" name="price" inputmode="decimal" value="${cur ? String(cur.value).replace('.', ',') : ''}" required></div>
          <div><label for="s-fees">Frais de vente (€)</label><input id="s-fees" name="fees" inputmode="decimal" placeholder="Commission, port"></div>
        </div>
        <p class="small muted" style="margin:0">Vente partielle : une ligne « vendue » est créée avec la quantité vendue (et sa part des frais d'achat), la ligne d'origine garde le reste.</p>
        <button class="primary" type="submit">Enregistrer la vente</button>
      </form>
    </details>`}
    ${i.category === 'scelle' && !isOut(i) ? `<details class="card" style="margin-top:20px" id="openbox">
      <summary><strong>J'ai ouvert ce scellé</strong></summary>
      <form id="open" class="stack" style="margin-top:10px">
        <div class="row2">
          <div><label for="o-q">Quantité ouverte</label><input id="o-q" name="q" type="number" min="1" max="${i.quantity}" value="1" required></div>
          <div><label for="o-date">Date d'ouverture</label><input id="o-date" name="date" type="date" value="${today()}" required></div>
        </div>
        <div><label for="o-note">Note (facultatif)</label><input id="o-note" name="note" placeholder="ex. Dracaufeu ex sorti"></div>
        <p class="small muted" style="margin:0">Le produit ouvert sort de la valeur de ta collection et passe dans Catalogue → Ouverts, avec son coût d'achat. ${i.quantity > 1 ? 'Ouverture partielle : une ligne « ouverte » est créée, la ligne d\'origine garde le reste.' : ''}</p>
        <button class="primary" type="submit">Enregistrer l'ouverture</button>
      </form>
    </details>` : ''}
    <div class="stack" style="margin-top:20px">
      <button class="secondary" id="edit">Modifier</button>
      <button class="danger" id="delete">Supprimer de ma collection</button>
    </div>`;

  lineChart(document.getElementById('chart'), points, { label: `Valeur de ${i.name}` });
  holoEffect(app.querySelector('.holo'));
  showCardmarketStats(i);
  if (isOpened(i)) hydrateThumbs();

  document.getElementById('manual').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const { error } = await sb.from('price_history').upsert(
      { item_id: id, date: f.get('date'), value: num(f.get('value')), source: 'manuel' },
      { onConflict: 'item_id,date,source' }
    );
    if (error) return toast('Erreur : ' + error.message);
    invalidate();
    toast('Valeur enregistrée');
    viewItem(id);
  });
  app.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Supprimer cette valeur manuelle ?')) return;
    const { error } = await sb.from('price_history').delete().eq('id', b.dataset.del);
    if (error) return toast('Erreur : ' + error.message);
    invalidate();
    viewItem(id);
  }));
  document.getElementById('sell')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await sellItem(i, new FormData(e.target));
      invalidate();
      historyCache = null;
      toast('Vente enregistrée');
      location.hash = '#/catalogue/vendus';
    } catch (err) {
      toast('Erreur : ' + (err.message ?? err), 5000);
      btn.disabled = false;
    }
  });
  document.getElementById('open')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await openItem(i, new FormData(e.target));
      invalidate();
      historyCache = null;
      toast('Ouverture enregistrée');
      location.hash = '#/catalogue/ouverts';
    } catch (err) {
      toast('Erreur : ' + (err.message ?? err), 5000);
      btn.disabled = false;
    }
  });
  document.getElementById('unopen')?.addEventListener('click', async () => {
    if (!confirm('Annuler l\'ouverture ? Le produit revient dans ta collection.')) return;
    // On retire aussi la trace « Ouvert le … » ajoutée aux notes à l'ouverture
    const notes = (i.notes ?? '').replace(/(?:\s*;\s*)?Ouvert le \d{2}\/\d{2}\/\d{4}[^;]*$/, '').trim() || null;
    const { error } = await sb.from('items').update({ opened_date: null, notes }).eq('id', id);
    if (error) return toast('Erreur : ' + error.message);
    invalidate();
    historyCache = null;
    viewItem(id);
  });
  document.getElementById('unsell')?.addEventListener('click', async () => {
    if (!confirm('Annuler la vente ? L\'objet revient dans ta collection.')) return;
    const { error } = await sb.from('items').update({ sold_date: null, sold_price: null, sold_fees: null }).eq('id', id);
    if (error) return toast('Erreur : ' + error.message);
    invalidate();
    viewItem(id);
  });
  document.getElementById('link')?.addEventListener('click', () => { linkIntent = true; location.hash = `#/modifier/${id}`; });
  document.getElementById('merge')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const other = items.find((x) => x.id === new FormData(e.target).get('other'));
    if (!other) return toast('Choisis la ligne à fusionner');
    const warn = [other.language !== i.language ? `langue différente (${other.language ?? 'FR'} / ${i.language ?? 'FR'})` : null,
      (other.variant ?? null) !== (i.variant ?? null) ? 'variante différente' : null,
      (other.tcgdex_id && i.tcgdex_id && other.tcgdex_id !== i.tcgdex_id) || (other.cardmarket_id && i.cardmarket_id && other.cardmarket_id !== i.cardmarket_id) ? 'référence différente' : null].filter(Boolean);
    if (!confirm(`Fusionner « ${other.name} » (×${other.quantity}) dans cette ligne ?${warn.length ? `\n\nAttention : ${warn.join(', ')}.` : ''}\n\nLa ligne « ${other.name} » sera supprimée.`)) return;
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await mergeLines(i, other);
      invalidate();
      historyCache = null;
      toast(`Fusionné : ${i.quantity + other.quantity} exemplaires`);
      viewItem(id);
    } catch (err) {
      invalidate();
      toast('Erreur : ' + (err.message ?? err), 5000);
      btn.disabled = false;
    }
  });
  document.getElementById('split')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const newId = await splitItem(i, new FormData(e.target));
      invalidate();
      historyCache = null;
      toast('Ligne scindée : voici la nouvelle');
      location.hash = `#/item/${newId}`;
    } catch (err) {
      toast('Erreur : ' + (err.message ?? err), 5000);
      btn.disabled = false;
    }
  });
  document.getElementById('edit').addEventListener('click', () => (location.hash = `#/modifier/${id}`));
  document.getElementById('delete').addEventListener('click', async () => {
    if (!confirm(`Supprimer « ${i.name} » et tout son historique ?`)) return;
    const { error } = await sb.from('items').delete().eq('id', id);
    if (error) return toast('Erreur : ' + error.message);
    await removePhotoIfUnused(i.photo_path, [id]);
    invalidate();
    toast('Supprimé');
    location.hash = '#/catalogue';
  });
}

// Vente totale : la ligne est marquée vendue. Vente partielle : une copie vendue (avec son historique
// de prix) prend la quantité vendue et sa part des frais d'achat ; la ligne d'origine garde le reste.
// Scinder : une nouvelle ligne prend une partie des exemplaires (avec l'historique des prix), la ligne d'origine garde le reste.
async function splitItem(i, f) {
  const q = parseInt(f.get('q'));
  if (!(q >= 1 && q < i.quantity)) throw new Error(`exemplaires à déplacer : entre 1 et ${i.quantity - 1}`);
  const name = f.get('name').trim();
  if (!name) throw new Error('nom de la nouvelle ligne manquant');
  const pp = num(f.get('pp')), rest = num(f.get('rest')), feesIn = num(f.get('fees'));
  for (const [v, l] of [[pp, 'prix d\'achat (nouvelle ligne)'], [rest, 'prix d\'achat (ligne d\'origine)'], [feesIn, 'frais']]) if (v != null && !(v >= 0)) throw new Error(`${l} : un montant positif`);
  const total = i.purchase_fees != null ? Number(i.purchase_fees) : null;
  const fees = feesIn != null ? round2(feesIn) : total != null ? round2((total * q) / i.quantity) : null;
  if (total != null && fees > total) throw new Error(`frais : au plus ${eur(total)}, les frais de la ligne d'origine`);
  const { id, created_at, updated_at, user_id, current, ...copyFrom } = i;
  const copy = { ...copyFrom, id: crypto.randomUUID(), name, quantity: q, purchase_price: pp != null ? round2(pp) : null,
    purchase_date: f.get('pd') || null, notes: f.get('notes')?.trim() || null };
  if ('purchase_fees' in i || fees != null) copy.purchase_fees = fees;
  const { error } = await sb.from('items').insert(copy);
  if (error) throw error;
  const { data: hist, error: e2 } = await sb.from('price_history').select('date,value,low,avg30,source,sales').eq('item_id', i.id);
  if (e2) throw e2;
  if (hist.length) {
    const { error: e3 } = await sb.from('price_history').insert(hist.map((h) => ({ ...h, item_id: copy.id })));
    if (e3) throw e3;
  }
  const upd = { quantity: i.quantity - q, purchase_price: rest != null ? round2(rest) : null };
  if (total != null) upd.purchase_fees = round2(Math.max(0, total - (fees ?? 0)));
  const { error: e4 } = await sb.from('items').update(upd).eq('id', i.id);
  if (e4) throw e4;
  return copy.id;
}

async function sellItem(i, f) {
  const q = parseInt(f.get('q')), price = num(f.get('price')), fees = num(f.get('fees'));
  if (!(q >= 1 && q <= i.quantity)) throw new Error(`quantité entre 1 et ${i.quantity}`);
  if (!(price >= 0)) throw new Error('prix de vente invalide');
  if (fees != null && !(fees >= 0)) throw new Error('frais de vente invalides');
  const sale = { sold_date: f.get('date'), sold_price: round2(price), sold_fees: fees != null ? round2(fees) : null };
  if (q === i.quantity) {
    const { error } = await sb.from('items').update(sale).eq('id', i.id);
    if (error) throw error;
    return;
  }
  const share = i.purchase_fees != null ? round2((Number(i.purchase_fees) * q) / i.quantity) : null;
  const { id, created_at, updated_at, user_id, current, ...rest } = i;
  const copy = { ...rest, ...sale, id: crypto.randomUUID(), quantity: q, purchase_fees: share };
  const { error } = await sb.from('items').insert(copy);
  if (error) throw error;
  const { data: hist, error: e2 } = await sb.from('price_history').select('date,value,low,avg30,source,sales').eq('item_id', i.id);
  if (e2) throw e2;
  if (hist.length) {
    const { error: e3 } = await sb.from('price_history').insert(hist.map((h) => ({ ...h, item_id: copy.id })));
    if (e3) throw e3;
  }
  const { error: e4 } = await sb.from('items').update({ quantity: i.quantity - q, ...(share != null ? { purchase_fees: round2(Number(i.purchase_fees) - share) } : {}) }).eq('id', i.id);
  if (e4) throw e4;
}

// Ouverture d'un scellé : totale, la ligne est marquée ouverte ; partielle, une copie ouverte (avec son historique
// de prix et sa part des frais d'achat) prend la quantité ouverte, la ligne d'origine garde le reste.
async function openItem(i, f) {
  const q = parseInt(f.get('q'));
  if (!(q >= 1 && q <= i.quantity)) throw new Error(`quantité entre 1 et ${i.quantity}`);
  const date = f.get('date');
  if (!date) throw new Error('date d\'ouverture manquante');
  const note = f.get('note')?.trim();
  const trace = `Ouvert le ${frDate(date)}${q < i.quantity ? ` (${q} sur ${i.quantity})` : ''}${note ? ` : ${note}` : ''}`;
  const notes = (n) => (n ? `${n} ; ${trace}` : trace);
  if (q === i.quantity) {
    const { error } = await sb.from('items').update({ opened_date: date, notes: notes(i.notes) }).eq('id', i.id);
    if (error) throw error;
    return;
  }
  const share = i.purchase_fees != null ? round2((Number(i.purchase_fees) * q) / i.quantity) : null;
  const { id, created_at, updated_at, user_id, current, ...rest } = i;
  const copy = { ...rest, id: crypto.randomUUID(), quantity: q, purchase_fees: share, opened_date: date, notes: notes(i.notes) };
  const { error } = await sb.from('items').insert(copy);
  if (error) throw error;
  const { data: hist, error: e2 } = await sb.from('price_history').select('date,value,low,avg30,source,sales').eq('item_id', i.id);
  if (e2) throw e2;
  if (hist.length) {
    const { error: e3 } = await sb.from('price_history').insert(hist.map((h) => ({ ...h, item_id: copy.id })));
    if (e3) throw e3;
  }
  const { error: e4 } = await sb.from('items').update({ quantity: i.quantity - q, ...(share != null ? { purchase_fees: round2(Number(i.purchase_fees) - share) } : {}) }).eq('id', i.id);
  if (e4) throw e4;
}

let linkIntent = false;
async function viewEdit(id) {
  const items = await loadItems();
  const i = items.find((x) => x.id === id);
  if (!i) { app.innerHTML = '<p>Élément introuvable.</p>'; return; }
  app.innerHTML = `<h2>Modifier</h2><div id="editbody"></div>`;
  const body = document.getElementById('editbody');
  if (linkIntent && i.category !== 'scelle') { linkIntent = false; return showCardSearch(body, i.category, i); }
  await showItemForm(body, i);
}

// ---------------------------------------------------------------------------
// Bilan par vendeur : vendeur lu dans les notes d'achat (vendeurs.js) ; une ligne achetée chez plusieurs
// vendeurs est répartie au prorata des montants indiqués. Valeur : valeur actuelle, ou produit de la vente si vendu.
// ---------------------------------------------------------------------------
async function viewSellers() {
  const items = await loadItems();
  const sellers = new Map();
  for (const i of items) {
    const cost = costOf(i);
    const value = isSold(i) ? proceedsOf(i) : i.current ? Number(i.current.value) * i.quantity : null;
    for (const { seller, share } of sellerShares(i.notes)) {
      const s = sellers.get(seller) ?? { name: seller, paid: 0, value: 0, qty: 0, lines: [], missing: 0 };
      s.qty += i.quantity * share;
      s.lines.push({ i, share });
      // Totaux : seulement les lignes dont le prix d'achat et la valeur sont connus, pour comparer ce qui est comparable
      if (cost != null && value != null) { s.paid += cost * share; s.value += value * share; } else s.missing++;
      sellers.set(seller, s);
    }
  }
  const list = [...sellers.values()].sort((a, b) => (a.name === UNKNOWN) - (b.name === UNKNOWN) || b.paid - a.paid);
  const tot = list.reduce((t, s) => ({ paid: t.paid + s.paid, value: t.value + s.value }), { paid: 0, value: 0 });
  const gap = (s) => {
    const d = s.value - s.paid;
    return s.paid ? `<span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : ''}${eur(d)}<span class="sub"> ${d >= 0 ? '+' : ''}${(d / s.paid * 100).toLocaleString('fr-FR', { maximumFractionDigits: 0 })} %</span></span>` : '<span class="muted">—</span>';
  };
  const pctTxt = (x) => `${(x * 100).toLocaleString('fr-FR', { maximumFractionDigits: 0 })} %`;
  app.innerHTML = `<h2>Bilan par vendeur</h2>
    <div class="card small">Payé ${eur(tot.paid)} · valeur ${eur(tot.value)} · ${gap(tot)}
      <p class="muted" style="margin:6px 0 0">Vendeur lu dans les notes d'achat ; une ligne achetée chez plusieurs vendeurs est répartie au prorata des montants indiqués. Payé : prix d'achat et frais. Valeur : valeur actuelle, ou montant de la vente pour ce que tu as vendu. Les lignes sans prix d'achat ou sans valeur sont listées mais pas comptées.</p></div>
    ${list.map((s) => `<details class="card seller">
      <summary><span class="sname"><strong>${esc(s.name)}</strong><br><span class="sub">${s.qty.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} objet${s.qty >= 2 ? 's' : ''} · ${s.lines.length} ligne${s.lines.length > 1 ? 's' : ''}${s.missing ? ` · ${s.missing} non comptée${s.missing > 1 ? 's' : ''}` : ''}</span></span>
        <span class="price">${eur(s.paid)}<br><span class="sub">→ ${eur(s.value)}</span><br>${gap(s)}</span></summary>
      ${itemList(s.lines.sort((a, b) => (costOf(b.i) ?? 0) * b.share - (costOf(a.i) ?? 0) * a.share).map((l) => l.i), (i) => {
        const l = s.lines.find((x) => x.i === i);
        const parts = [];
        if (l.share < 0.999) {
          const v = isSold(i) ? proceedsOf(i) : i.current ? Number(i.current.value) * i.quantity : null;
          parts.push(`part ${pctTxt(l.share)}${v != null ? `, soit ${eur(v * l.share)}` : ''}`);
        }
        if (costOf(i) == null) parts.push('sans prix d\'achat');
        if (!isOut(i) && !i.current) parts.push('sans valeur');
        return parts.join(' · ');
      })}
    </details>`).join('')}`;
  hydrateThumbs();
}

// ---------------------------------------------------------------------------
// Liste de souhaits : cartes et produits voulus, avec prix cible
// ---------------------------------------------------------------------------
const wishPrices = new Map();
async function wishPrice(w) {
  const key = `${w.kind}|${w.tcgdex_id ?? w.cardmarket_id}|${w.variant ?? ''}`;
  if (!wishPrices.has(key)) {
    wishPrices.set(key, (async () => {
      if (w.kind === 'scelle') return w.cardmarket_id ? (await getSealedCatalog()).byId.get(w.cardmarket_id)?.price ?? null : null;
      if (!w.tcgdex_id) return null;
      const card = await fetchCard(w.tcgdex_id).catch(() => null);
      return pickPrice(card?.pricing?.cardmarket, w.variant)?.value ?? null;
    })().catch(() => null));
  }
  return wishPrices.get(key);
}
// ---------------------------------------------------------------------------
// Opportunités d'achat : produits et cartes dont le prix du jour est nettement sous leur prix habituel.
// Signaux à vérifier, pas des conseils : une baisse peut venir d'une réimpression ou d'un engouement retombé.
// Seuils : décote dès -15 %, forte décote dès -30 % ; la tendance Cardmarket doit confirmer (une vente basse isolée ne suffit pas).
const OPP = { min: 0.15, strong: 0.30, sealedMin: 20, cardMin: 5, minDays: 7, catalogMax: 40 };
// Scellé : prix moyen de vente du jour comparé à la médiane des 30 derniers jours
function sealedOpportunity(p) {
  // Rien en vente (pas de plus bas prix) : pas d'achat possible, et le prix moyen repose sur de vieilles ventes
  if (!(p?.price > 0) || !(p.ref > 0) || !(p.low > 0) || p.refDays < OPP.minDays) return null;
  const drop = 1 - p.price / p.ref;
  if (drop < OPP.min || (p.trend ?? p.price) > p.ref * (1 - OPP.min / 2)) return null;
  return { drop, now: p.price, ref: p.ref, nowLabel: 'vente moyenne du jour', refLabel: `médiane des ${p.refDays} derniers relevés`, low: p.low };
}
// Cartes : moyenne des ventes sur 7 jours comparée à celle sur 30 jours (TCGdex, guide Cardmarket)
function cardOpportunity(cardmarket, variant) {
  const st = cardPriceStats(cardmarket, variant);
  if (!st?.avg7 || !st?.avg30 || st.avg30 < OPP.cardMin) return null;
  const drop = 1 - st.avg7 / st.avg30;
  if (drop < OPP.min || (st.trend ?? st.avg7) > st.avg30 * (1 - OPP.min / 2)) return null;
  return { drop, now: st.avg7, ref: st.avg30, nowLabel: 'moyenne 7 jours', refLabel: 'moyenne 30 jours', low: st.low };
}
// Interroge TCGdex pour plusieurs cartes, 6 à la fois
async function cardsById(ids) {
  const out = new Map(), queue = [...new Set(ids)];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) { const id = queue.shift(); out.set(id, await fetchCard(id, []).catch(() => null)); }
  }));
  return out;
}
async function viewOpportunities() {
  app.innerHTML = `<h2>Opportunités d'achat</h2><div id="opps"><p class="muted small">Recherche des décotes…</p></div>`;
  const [items, cat, wishes, logos] = await Promise.all([loadItems(), getSealedCatalog(), loadWishes().catch(() => []), getSetLogos()]);
  // Image d'un produit du catalogue : photo TCGplayer, à défaut logo de son extension
  // Photo TCGplayer avec le logo en secours si elle ne se charge pas
  const sealedImg = (p) => (p?.img ? { src: p.img, alt: p.setId ? String(logos[p.setId] ?? '') : '' } : p?.setId && logos[p.setId] ? { logo: logos[p.setId] } : null);
  const owned = items.filter((i) => !isOut(i));
  const ownedSealed = new Set(owned.filter((i) => i.category === 'scelle' && i.cardmarket_id).map((i) => i.cardmarket_id));
  // Cartes à interroger : souhaits, et cartes possédées d'au moins 5 € (les petites cartes ont des prix trop bruités)
  const cardIds = [...wishes.filter((w) => w.kind === 'carte' && w.tcgdex_id).map((w) => w.tcgdex_id),
    ...owned.filter((i) => i.category === 'carte' && i.tcgdex_id && !i.cardmarket_id && Number(i.current?.value) >= OPP.cardMin).map((i) => i.tcgdex_id)];
  // Cartes suivies par le guide Cardmarket (id Cardmarket saisi) : prix du jour comparé à la moyenne 30 jours du dernier relevé
  const cmCards = owned.filter((i) => i.category === 'carte' && i.cardmarket_id && Number(i.current?.value) >= OPP.cardMin);
  const since = new Date(Date.now() - 4 * 864e5).toISOString().slice(0, 10);
  const [cards, cmHist, deals] = await Promise.all([
    cardsById(cardIds),
    cmCards.length ? sb.from('price_history').select('item_id,date,value,low,avg30').eq('source', 'cardmarket')
      .in('item_id', cmCards.map((i) => i.id)).gte('date', since).order('date', { ascending: false }).then((r) => r.data ?? []) : [],
    fetch('data/cartes-decotes.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null),
  ]);
  const lastCm = new Map();
  for (const h of cmHist) if (!lastCm.has(h.item_id)) lastCm.set(h.item_id, h);
  const cmOpp = (i) => {
    const h = lastCm.get(i.id);
    const now = Number(h?.value), ref = Number(h?.avg30);
    if (!(now > 0 && ref >= OPP.cardMin && Number(h.low) > 0)) return null;
    const drop = 1 - now / ref;
    return drop >= OPP.min ? { drop, now, ref, nowLabel: 'prix moyen de vente du jour', refLabel: 'moyenne 30 jours', low: Number(h.low) } : null;
  };
  const cardOpp = (id, variant) => cardOpportunity(cards.get(id)?.pricing?.cardmarket, variant);
  const cmOf = (id, variant) => cards.get(id)?.pricing?.cardmarket?.idProduct;

  const wishRows = wishes.map((w) => {
    const o = w.kind === 'scelle' ? sealedOpportunity(cat.byId.get(w.cardmarket_id)) : w.tcgdex_id ? cardOpp(w.tcgdex_id, w.variant) : null;
    return o && { o, sealed: w.kind === 'scelle', card: w.kind !== 'scelle' ? w.tcgdex_id : null, name: w.name, sub: [w.set_name, w.card_number].filter(Boolean).join(' · '), img: w.image_url ?? (w.kind === 'scelle' ? sealedImg(cat.byId.get(w.cardmarket_id)) : null), lang: w.language, cm: w.kind === 'scelle' ? w.cardmarket_id : cmOf(w.tcgdex_id, w.variant) };
  }).filter(Boolean);
  const seen = new Set();
  const ownedRows = owned.map((i) => {
    const key = i.category === 'scelle' ? `s${i.cardmarket_id}` : `c${i.tcgdex_id}|${i.variant}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const o = i.category === 'scelle' ? (i.cardmarket_id ? sealedOpportunity(cat.byId.get(i.cardmarket_id)) : null)
      : i.category === 'carte' && i.cardmarket_id ? cmOpp(i)
      : i.category === 'carte' && i.tcgdex_id && cards.has(i.tcgdex_id) ? cardOpp(i.tcgdex_id, i.variant) : null;
    return o && { o, sealed: i.category === 'scelle', card: i.category !== 'scelle' ? i.tcgdex_id : null, name: i.name, sub: [CATEGORIES[i.category], i.set_name, i.card_number].filter(Boolean).join(' · '), img: i.image_url ?? (i.category === 'scelle' ? sealedImg(cat.byId.get(i.cardmarket_id)) : null), href: `#/item/${i.id}`, lang: i.language,
      cm: i.category === 'scelle' || i.cardmarket_id ? i.cardmarket_id : cmOf(i.tcgdex_id, i.variant) };
  }).filter(Boolean);
  const catRows = cat.products.filter((p) => p.price >= OPP.sealedMin).map((p) => {
    const o = sealedOpportunity(p);
    return o && { o, kind: 'Scellé', sealed: true, img: sealedImg(p), name: p.fr, sub: [sealedType(p), p.set, ownedSealed.has(p.id) ? 'tu en possèdes' : null].filter(Boolean).join(' · '), cm: p.id };
  }).filter(Boolean);
  // Catalogue cartes : calculé chaque matin sur tout le guide Cardmarket (scripts/build-card-deals.js)
  const LANGS = { en: 'EN', ja: 'JP' };
  const cardRows = (deals?.cards ?? []).map(([id, name, lang, set, num, img, avg1, avg7, avg30, trend, low]) => ({
    o: { drop: 1 - avg7 / avg30, now: avg7, ref: avg30, nowLabel: 'moyenne 7 jours', refLabel: 'moyenne 30 jours', low },
    kind: 'Carte', img, cm: id,
    name: `${name.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim()}`,
    flag: LANGS[lang] ?? null, lang: lang === 'ja' ? 'JP' : null,
    sub: [set ?? 'extension non identifiée', num ? `n° ${num}` : null, (name.match(/\[([^\]]*)\]/) ?? [])[1]].filter(Boolean).join(' · '),
  }));
  const byDrop = (a, b) => b.o.drop - a.o.drop;
  [wishRows, ownedRows, catRows, cardRows].forEach((r) => r.sort(byDrop));

  const pct = (d) => `−${Math.round(d * 100)} %`;
  const row = (r) => `<li class="ttile${r.sealed ? ' sealed' : ''}">
      <a class="timg" href="${r.href ?? (r.cm ? cardmarketUrl(r.cm, r.lang) : '#')}"${r.href ? '' : ' target="_blank" rel="noopener"'}>
        ${r.img?.logo ? (() => { const [first, ...rest] = String(r.img.logo).split(' ').filter(Boolean);
            return `<img class="thumb logoimg" loading="lazy" referrerpolicy="no-referrer" alt="" onerror="tileImgFail(this)" data-name="${esc(r.name)}" data-alt="${esc(rest.map(imgUrl).join(' '))}" src="${esc(imgUrl(first))}">`; })()
          : r.img ? `<img class="thumb" loading="lazy" referrerpolicy="no-referrer" onerror="${r.card ? 'thumbFail(this)' : 'tileImgFail(this)'}" alt="" data-name="${esc(r.name)}"${r.card ? ` data-card="${esc(r.card)}"` : ''} data-alt="${esc(String(r.img.alt ?? '').split(' ').filter(Boolean).map(imgUrl).join(' '))}" src="${esc(imgUrl(r.img.src ?? r.img))}">` : `<span class="thumb"${r.card ? ` data-card="${esc(r.card)}"` : ''}>${esc(r.name)}</span>`}
        <span class="badge opp ${r.o.drop >= OPP.strong ? 'strong' : ''}">${pct(r.o.drop)}</span></a>
      <div class="tname">${r.flag ? `${flag(r.flag)} ` : ''}${esc(r.name)}</div>
      ${r.sub ? `<div class="tsub">${esc(r.sub)}</div>` : ''}
      <div class="tprice" title="${esc(`${eur(r.o.now)} (${r.o.nowLabel}) au lieu de ${eur(r.o.ref)} (${r.o.refLabel})`)}"><strong>${eur(r.o.now)}</strong> <s>${eur(r.o.ref)}</s></div>
      ${r.o.low ? `<div class="tsub">plus bas en vente ${eur(r.o.low)}</div>` : ''}
      ${r.cm ? `<div class="small">${cardmarketLink(r.cm, 'Cardmarket ›', r.lang)}</div>` : ''}
    </li>`;
  // Parties repliées : on les ouvre en touchant leur titre
  // Rubriques : une tuile chacune (nombre de décotes, la plus forte) ; la tuile touchée affiche ses produits dessous
  const sections = [
    ['souhaits', 'Mes souhaits', wishRows, wishes.length ? 'Aucun de tes souhaits n\'est en décote aujourd\'hui.' : 'Ta liste de souhaits est vide : ajoute-y ce que tu cherches pour être prévenu ici.'],
    ['possede', 'Ma collection', ownedRows, 'Aucun produit ni aucune carte de ta collection n\'est en décote aujourd\'hui.'],
    ['scelle', 'Catalogue scellé', catRows, null, OPP.catalogMax, 'dès 20 €'],
    ['cartes', 'Catalogue cartes', cardRows, null, OPP.catalogMax, 'dès 30 €, EN/FR et JP'],
  ];
  const secTile = ([k, title, rows, , max = Infinity]) => `<button class="tile" type="button" data-sec="${k}" aria-pressed="false">
      <div class="label">${title}</div><div class="val">${Math.min(rows.length, max)}</div>
      <div class="sub">${rows.length ? `jusqu'à ${pct(rows[0].o.drop)}` : 'aucune décote'}</div></button>`;
  const secBody = ([k, title, rows, empty, max = Infinity, note]) => `<section class="oppbody" data-sec="${k}" hidden>
      <h2>${title}${note ? ` <span class="muted small">${note}</span>` : ''}</h2>${rows.length
    ? `<ul class="tgrid">${rows.slice(0, max).map(row).join('')}</ul>${rows.length > max ? `<p class="muted small">Les ${max} plus fortes décotes sur ${rows.length}.</p>` : ''}`
    : `<p class="muted">${empty}</p>`}</section>`;
  const refDays = Math.max(0, ...cat.products.map((p) => p.refDays));
  sections[2][3] = refDays < OPP.minDays ? `Pas encore assez d'historique (${refDays} relevés, il en faut ${OPP.minDays}).` : 'Aucune décote dans le catalogue aujourd\'hui.';
  sections[3][3] = deals ? 'Aucune carte en décote aujourd\'hui.' : 'Catalogue des cartes pas encore calculé : il le sera au prochain relevé du matin.';
  document.getElementById('opps').innerHTML = `
    <p class="muted small">Signaux à vérifier, pas des conseils d'achat : une baisse peut venir d'une réimpression, d'un engouement retombé ou d'une vente isolée.
      Prix Cardmarket toutes langues et tous états confondus. Décote dès ${Math.round(OPP.min * 100)} %, forte décote dès ${Math.round(OPP.strong * 100)} %, confirmée par la tendance Cardmarket.
      Sur chaque tuile : prix actuel, puis prix de référence barré.</p>
    <div class="tiles opptiles">${sections.map(secTile).join('')}</div>
    ${sections.map(secBody).join('')}
    <p class="muted small">Scellé : prix moyen de vente du jour comparé à la médiane des 30 derniers jours (historique relevé depuis le 6 décembre 2026, ${refDays} relevés au plus aujourd'hui).
      Cartes : moyenne des ventes sur 7 jours comparée à celle sur 30 jours, pour tes souhaits et tes cartes d'au moins ${OPP.cardMin} € ; tes cartes suivies par le guide Cardmarket : prix du jour comparé à la moyenne 30 jours.
      Catalogue cartes : toutes époques, extensions internationales (anglais, français et autres langues européennes partagent la même fiche Cardmarket) et japonaises ; baisse entre 15 et 60 % confirmée par la vente de la veille et la tendance.
      Cardmarket ne publie pas de prix par état : pour approcher l'Excellent / Near Mint, une carte dont l'offre la moins chère vaut moins de 40 % de sa moyenne 30 jours est écartée (signe d'exemplaires abîmés qui faussent les moyennes). Gradées : non couvertes, faute de source de prix pour tout le marché.</p>`;
  hydrateThumbs();
  document.querySelector('.opptiles').addEventListener('click', (e) => {
    const t = e.target.closest('[data-sec]');
    if (!t) return;
    const open = t.getAttribute('aria-pressed') !== 'true';
    document.querySelectorAll('.opptiles [data-sec]').forEach((b) => b.setAttribute('aria-pressed', open && b === t));
    document.querySelectorAll('.oppbody').forEach((b) => { b.hidden = !(open && b.dataset.sec === t.dataset.sec); });
    if (open) document.querySelector(`.oppbody[data-sec="${t.dataset.sec}"]`).scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

const WISH_TABLE_MISSING = /wishlist|relation|schema cache|does not exist/i;
async function loadWishes() {
  const { data, error } = await sb.from('wishlist').select('*').order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}
// Dernier relevé automatique des prix (workflow GitHub « prix.yml », dépôt public : lecture sans jeton).
// Copie locale pour l'affichage hors ligne.
const RUNS_URL = 'https://api.github.com/repos/lagiani/collection-pokemon/actions/workflows/prix.yml/runs?per_page=1';
async function showLastRun() {
  const el = document.getElementById('lastrun');
  if (!el) return;
  let run = null, cached = false;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('releve')); } catch { saved = null; }
  // GitHub limite les lectures sans jeton (60 par heure) : on réutilise la réponse pendant 5 minutes
  if (saved?.checked && Date.now() - saved.checked < 5 * 60e3) run = saved;
  else try {
    const res = await fetch(RUNS_URL, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const r = (await res.json()).workflow_runs?.[0];
    if (!r) throw new Error('aucun relevé');
    run = { status: r.status, conclusion: r.conclusion, at: r.run_started_at ?? r.created_at, url: r.html_url, checked: Date.now() };
    localStorage.setItem('releve', JSON.stringify(run));
  } catch {
    run = saved; cached = !!run;
  }
  if (!document.body.contains(el)) return;
  if (!run) { el.textContent = 'Dernier relevé des prix : information indisponible'; return; }
  const at = new Date(run.at);
  const dayKey = (d) => d.toLocaleDateString('fr-FR');
  const now = new Date(), yesterday = new Date(now.getTime() - 864e5);
  const day = dayKey(at) === dayKey(now) ? 'aujourd\'hui' : dayKey(at) === dayKey(yesterday) ? 'hier' : `le ${at.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}`;
  const time = at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const running = run.status !== 'completed';
  const ok = !running && run.conclusion === 'success';
  const state = running ? '<strong>en cours</strong>'
    : ok ? '<strong class="up">réussi</strong>'
    : `<strong class="down">échoué</strong> (<a href="${esc(run.url)}" target="_blank" rel="noopener">voir le détail</a>)`;
  const notToday = !running && dayKey(at) !== dayKey(now) ? ' · celui d\'aujourd\'hui n\'a pas encore eu lieu (il passe chaque matin)' : '';
  el.classList.toggle('late', !running && (!ok || dayKey(at) !== dayKey(now)));
  el.innerHTML = `Dernier relevé des prix : ${day} à ${time}, ${state}${notToday}${cached ? ' <span class="muted">(hors ligne : dernière information connue)</span>' : ''}`;
}

// Tuile « Opportunités » : décotes du jour dans le catalogue scellé et le catalogue cartes (calcul léger, sans TCGdex)
async function showOppSummary() {
  const el = document.getElementById('opptile');
  if (!el) return;
  try {
    const [cat, deals] = await Promise.all([getSealedCatalog(), fetch('data/cartes-decotes.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null)]);
    const sealed = cat.products.filter((p) => p.price >= OPP.sealedMin && sealedOpportunity(p)).length;
    const cards = deals?.cards?.length ?? 0;
    if (!document.body.contains(el)) return;
    el.querySelector('.val').textContent = sealed + cards;
    el.querySelector('.sub').textContent = `${sealed} sc. · ${cards} c.`;
    el.title = `${sealed} produits scellés et ${cards} cartes sous leur prix habituel`;
  } catch {
    el.querySelector('.val').textContent = '—';
  }
}

async function showWishSummary() {
  const el = document.getElementById('wishtile');
  if (!el) return;
  const set = (val, sub, cls = '') => {
    if (!document.body.contains(el)) return;
    el.querySelector('.val').className = `val ${cls}`;
    el.querySelector('.val').innerHTML = val;
    el.querySelector('.sub').innerHTML = sub;
  };
  let wishes;
  try { wishes = await loadWishes(); } catch (e) {
    set('—', WISH_TABLE_MISSING.test(e.message ?? '') ? 'bloc 9 à lancer' : 'indisponible');
    return;
  }
  if (!wishes.length) { set('0', 'liste vide'); return; }
  set(String(wishes.length), 'calcul…');
  const prices = await Promise.all(wishes.map(wishPrice));
  const hit = wishes.filter((w, n) => w.target_price != null && prices[n] != null && prices[n] <= Number(w.target_price)).length;
  set(String(wishes.length), hit ? `<strong class="up">${hit} à ta cible</strong>` : 'aucune à ta cible');
}

async function viewWishlist() {
  app.innerHTML = `<h2>Ajouter un souhait</h2>
    <div class="seg" id="wcat"><button data-k="carte" aria-pressed="true">Carte</button><button data-k="scelle" aria-pressed="false">Scellé</button></div>
    <div id="wadd"></div>
    <h2>Liste de souhaits</h2><div id="wishes">${skeleton('list')}</div>`;
  let wishes;
  try { wishes = await loadWishes(); } catch (e) {
    document.getElementById('wishes').innerHTML = `<div class="notice">${WISH_TABLE_MISSING.test(e.message ?? '')
      ? 'La liste de souhaits a besoin du bloc 9 de supabase/schema.sql : lance-le une fois dans Supabase (SQL Editor), puis recharge.'
      : `Erreur : ${esc(e.message ?? e)}`}</div>`;
    document.getElementById('wadd').innerHTML = '';
    document.getElementById('wcat').remove();
    return;
  }
  const list = document.getElementById('wishes');
  const render = async () => {
    if (!wishes.length) { list.innerHTML = '<p class="muted">Aucun souhait pour l\'instant.</p>'; return; }
    const prices = await Promise.all(wishes.map(wishPrice));
    const rows = wishes.map((w, n) => ({ w, price: prices[n], hit: w.target_price != null && prices[n] != null && prices[n] <= Number(w.target_price) }))
      .sort((a, b) => b.hit - a.hit);
    // Groupes par extension (ordre d'ajout), avec retrait du groupe en un geste
    const groups = new Map();
    for (const r of rows) { const k = r.w.set_name || 'Sans extension'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const tile = ({ w, price, hit }) => `<li class="ttile wish${w.kind === 'scelle' ? ' sealed' : ''}${hit ? ' hit' : ''}">
      <a class="timg" href="${w.cardmarket_id ? cardmarketUrl(w.cardmarket_id, w.language) : cardmarketSearchUrl(w.name)}" target="_blank" rel="noopener">
        ${w.image_url ? `<img class="thumb" loading="lazy" referrerpolicy="no-referrer"${cardAttr(w)} onerror="thumbFail(this)" alt="" src="${esc(imgUrl(w.image_url))}">` : `<span class="thumb"${cardAttr(w)}${w.kind === 'scelle' && w.cardmarket_id ? ` data-cm="${Number(w.cardmarket_id)}"` : ''}>${esc(w.name)}</span>`}
        ${hit ? '<span class="badge hitb">au prix cible</span>' : ''}</a>
      <div class="tname">${flag(w.language)} ${esc(w.name)}</div>
      <div class="tsub">${esc([w.set_name, w.card_number, w.variant && w.variant !== 'normal' ? VARIANTS[w.variant] ?? w.variant : null].filter(Boolean).join(' · '))}</div>
      <div class="tprice"><strong>${eur(price)}</strong> <span class="tsub">cible ${w.target_price != null ? eur(w.target_price) : '—'}</span></div>
      ${w.notes ? `<div class="tsub">${esc(maskText(w.notes))}</div>` : ''}
      <div class="small"><button class="link" data-target="${w.id}">Cible</button> · <button class="link" data-remove="${w.id}">Retirer</button></div>
    </li>`;
    // Coût : somme des prix du jour (un exemplaire par souhait) ; les souhaits sans prix sont comptés à part
    const cost = (rs) => ({ sum: rs.reduce((s, r) => s + (r.price ?? 0), 0), none: rs.filter((r) => r.price == null).length, n: rs.length });
    const costTxt = ({ sum, none, n }) => (none === n ? 'sans prix' : `≈ ${eur(sum)}${none ? ` <span class="muted small">+ ${none} sans prix</span>` : ''}`);
    const all = cost(rows);
    list.innerHTML = `<p class="wishbar wishcost"><span><span class="muted small">Tout acheter :</span> <strong>${costTxt(all)}</strong>
        <span class="muted small">· ${wishes.length} souhait${wishes.length > 1 ? 's' : ''}</span></span>
        ${wishes.length > 1 ? '<button class="link small" type="button" data-removeall="1">Tout retirer</button>' : ''}</p>
      ${[...groups].map(([k, rs]) => `<div class="wgroup"><h3>${esc(k)} <span class="muted small">(${rs.length}) · ${costTxt(cost(rs))}</span>${rs.length > 1 ? ` <button class="link small" type="button" data-removeset="${esc(k)}">Retirer ce set</button>` : ''}</h3>
        <ul class="tgrid">${rs.map(tile).join('')}</ul></div>`).join('')}
      <p class="muted small">Prix Cardmarket du jour, toutes langues confondues : moyenne des ventes 30 jours pour les cartes, prix moyen de vente pour le scellé.</p>`;
    hydrateThumbs();
  };
  await render();
  // Souhaits sans image (ex. cartes McDonald's sans image TCGdex) : photo TCGplayer retrouvée une fois, puis enregistrée
  (async () => {
    const todo = wishes.filter((w) => w.kind === 'carte' && w.tcgdex_id && !w.image_url).slice(0, 60);
    let found = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (todo.length) {
        const w = todo.shift();
        const card = await fetchCard(w.tcgdex_id).catch(() => null);
        const tp = (card?.variants_detailed ?? []).map((x) => x.thirdParty?.tcgplayer).find(Number.isInteger);
        const url = card?.image ?? (tp ? tcgplayerImage(tp) : null);
        if (!url) continue;
        const { error } = await sb.from('wishlist').update({ image_url: url }).eq('id', w.id);
        if (!error) { w.image_url = url; found++; }
      }
    }));
    if (found && document.body.contains(list)) render();
  })();
  list.addEventListener('click', async (e) => {
    const many = e.target.closest('[data-removeset], [data-removeall]');
    if (many) {
      const gone = many.dataset.removeall ? wishes : wishes.filter((w) => (w.set_name || 'Sans extension') === many.dataset.removeset);
      if (!confirm(many.dataset.removeall ? `Retirer tes ${gone.length} souhaits ?` : `Retirer les ${gone.length} cartes de « ${many.dataset.removeset} » de ta liste de souhaits ?`)) return;
      const { error } = await sb.from('wishlist').delete().in('id', gone.map((w) => w.id));
      if (error) return toast('Erreur : ' + error.message);
      const ids = new Set(gone.map((w) => w.id));
      wishes = wishes.filter((w) => !ids.has(w.id));
      toast(`${gone.length} souhait${gone.length > 1 ? 's retirés' : ' retiré'}`);
      render();
      return;
    }
    const t = e.target.closest('[data-target]'), r = e.target.closest('[data-remove]');
    if (t) {
      const w = wishes.find((x) => String(x.id) === t.dataset.target);
      const v = prompt('Prix cible (€), vide pour aucun :', w.target_price != null ? String(w.target_price).replace('.', ',') : '');
      if (v === null) return;
      const target = num(v.trim());
      if (target != null && !(target >= 0)) return toast('Prix cible invalide');
      const { error } = await sb.from('wishlist').update({ target_price: target != null ? round2(target) : null }).eq('id', w.id);
      if (error) return toast('Erreur : ' + error.message);
      w.target_price = target != null ? round2(target) : null;
      render();
    } else if (r) {
      const w = wishes.find((x) => String(x.id) === r.dataset.remove);
      if (!confirm(`Retirer « ${w.name} » de ta liste de souhaits ?`)) return;
      const { error } = await sb.from('wishlist').delete().eq('id', w.id);
      if (error) return toast('Erreur : ' + error.message);
      wishes = wishes.filter((x) => x !== w);
      render();
    }
  });

  const add = document.getElementById('wadd');
  const save = async (row) => {
    const { data, error } = await sb.from('wishlist').insert(row).select('*').single();
    if (error) return toast('Erreur : ' + error.message);
    wishes.unshift(data);
    toast('Ajouté à ta liste de souhaits');
    render();
    show(row.kind);
  };
  // Prix cible, langue, notes : communs aux cartes et au scellé
  const details = (title, priceNow, extra = '') => `<form id="wform" class="card stack">
      <div><strong>${title}</strong>${priceNow != null ? `<br><span class="muted small">Prix Cardmarket actuel : ${eur(priceNow)}</span>` : ''}</div>
      ${extra}
      <div class="row2">
        <div><label for="w-target">Prix cible (€)</label><input id="w-target" name="target" inputmode="decimal" placeholder="facultatif"></div>
        <div><label for="w-lang">Langue</label><select id="w-lang" name="language">${options(LANGUAGES, 'FR', LANG_LABELS)}</select></div>
      </div>
      <div><label for="w-notes">Notes</label><input id="w-notes" name="notes"></div>
      <button class="primary" type="submit">Ajouter à ma liste</button>
      <button class="secondary" type="button" id="wcancel">Annuler</button>
    </form>`;
  const common = (f) => {
    const target = num(f.get('target'));
    if (target != null && !(target >= 0)) throw new Error('prix cible invalide');
    return { target_price: target != null ? round2(target) : null, language: f.get('language'), notes: f.get('notes')?.trim() || null };
  };
  const show = (kind) => {
    if (kind === 'carte') {
      showCardSearch(add, 'carte', null, (card) => {
        if (!card) return show('carte');
        const variants = Object.entries(card.variants ?? {}).filter(([, ok]) => ok).map(([k]) => k);
        const vlist = variants.length ? variants : ['normal'];
        add.innerHTML = details(`${esc(card.name)} · ${esc(card.set?.name ?? '')} ${esc(card.localId)}`, pickPrice(card.pricing?.cardmarket, vlist[0])?.value ?? null,
          `<div><label for="w-var">Variante</label><select id="w-var" name="variant">${options(vlist, vlist.includes('normal') ? 'normal' : vlist[0], VARIANTS)}</select></div>`);
        document.getElementById('wcancel').addEventListener('click', () => show('carte'));
        document.getElementById('wform').addEventListener('submit', (e) => {
          e.preventDefault();
          const f = new FormData(e.target);
          try {
            save({ kind: 'carte', name: card.name, tcgdex_id: card.id, variant: f.get('variant') || null, set_name: setLabel(card.set?.name) ?? null,
              card_number: `${card.localId}${card.set?.cardCount?.official ? '/' + card.set.cardCount.official : ''}`, image_url: card.image ?? null, ...common(f) });
          } catch (err) { toast('Erreur : ' + err.message); }
        });
      });
    } else {
      add.innerHTML = `<div class="stack"><div><label for="wsq">Produit Cardmarket</label><input id="wsq" type="search" autocomplete="off" placeholder="ex. ETB Évolution Céleste, UPC Dracaufeu"></div><div id="wsres"></div></div>`;
      let timer;
      const res = document.getElementById('wsres');
      document.getElementById('wsq').addEventListener('input', (e) => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const found = await searchSealed(e.target.value);
          res.innerHTML = found.length ? `<ul class="list">${found.map((p) => `<li><a href="#" data-cm="${p.id}" style="grid-template-columns:1fr auto">
              <span><span class="name">${esc(p.fr)}</span><br><span class="sub">${esc(p.type)}${p.fr !== p.en ? ` · ${esc(p.en)}` : ''}</span></span>
              <span class="price">${eur(p.price)}</span></a></li>`).join('')}</ul>`
            : e.target.value.trim().length > 1 ? '<p class="muted small">Aucun produit trouvé.</p>' : '';
        }, 250);
      });
      res.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-cm]');
        if (!a) return;
        e.preventDefault();
        const p = (await getSealedCatalog()).byId.get(Number(a.dataset.cm));
        add.innerHTML = details(esc(p.fr), p.price ?? null);
        document.getElementById('wcancel').addEventListener('click', () => show('scelle'));
        document.getElementById('wform').addEventListener('submit', (ev) => {
          ev.preventDefault();
          try {
            save({ kind: 'scelle', name: p.fr, cardmarket_id: p.id, set_name: p.set || null, ...common(new FormData(ev.target)) });
          } catch (err) { toast('Erreur : ' + err.message); }
        });
      });
    }
  };
  document.getElementById('wcat').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    document.querySelectorAll('#wcat button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    show(e.target.dataset.k);
  });
  show('carte');
}

// ---------------------------------------------------------------------------
// Import / export
// ---------------------------------------------------------------------------
const CSV_COLUMNS = ['categorie', 'nom', 'tcgdex_id', 'extension', 'numero', 'variante', 'langue', 'etat',
  'gradeur', 'note_grade', 'type_produit', 'quantite', 'prix_achat', 'date_achat', 'valeur', 'notes', 'cardmarket_id', 'tcgplayer_id', 'image', 'ajustement', 'frais', 'date_vente', 'prix_vente', 'frais_vente'];

function parseCSV(text) {
  const sep = (text.split('\n')[0].match(/;/g) || []).length >= (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim())) rows.push(row);
  const head = rows.shift().map((h) => h.trim().toLowerCase());
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function viewData() {
  app.innerHTML = `
    <details class="datasec"><summary>Importer une liste</summary>
    <div class="card stack">
      <p class="small">Fichier CSV (séparateur « ; » ou « , ») avec une ligne d'en-tête. Colonnes reconnues :</p>
      <p class="small muted">${CSV_COLUMNS.join(' ; ')}</p>
      <p class="small muted">« categorie » vaut carte, gradee, scelle ou jumbo. Avec un « tcgdex_id » (carte) ou un « cardmarket_id » (scellé), le nom, l'extension et le prix sont complétés automatiquement. « valeur » est une valeur manuelle. « tcgplayer_id » (gradée PSA anglaise ou japonaise) active le prix PSA automatique. « image » : adresse https d'une image, si l'image officielle manque. « ajustement » : % appliqué au prix automatique. « frais » : frais d'achat de toute la ligne. « date_vente », « prix_vente » (unitaire), « frais_vente » : pour un objet vendu.</p>
      <input type="file" id="csv" accept=".csv,text/csv,text/plain">
      <div id="importlog" class="small"></div>
    </div></details>
    <details class="datasec"><summary>Prix d'achat manquants</summary>
    <div class="card stack">
      <p class="small" style="margin:0">1. Télécharge la liste des objets sans prix d'achat, et ouvre-la dans Excel (ou imprime-la).<br>
        2. Remplis les colonnes « prix_achat_unitaire », et si tu les as « date_achat » (JJ/MM/AAAA) et « frais ». Ne touche pas à la colonne « id ».<br>
        3. Enregistre en CSV, puis renvoie le fichier ici : seuls les prix remplis sont enregistrés.</p>
      <button class="secondary" id="expnopp">Liste des objets sans prix d'achat (Excel, CSV)</button>
      <label class="small" for="ppfile">Renvoyer la liste complétée</label>
      <input type="file" id="ppfile" accept=".csv,text/csv,text/plain">
      <div id="pplog" class="small"></div>
    </div></details>
    <details class="datasec"><summary>Exporter</summary>
    <div class="stack">
      <button class="secondary" id="assur">Inventaire pour l'assurance (PDF)</button>
      <button class="secondary" id="expcsv">Catalogue avec valeurs actuelles (CSV)</button>
      <button class="secondary" id="expjson">Sauvegarde complète avec l'historique (JSON)</button>
      <button class="secondary" id="tpl">Modèle d'import vide (CSV)</button>
    </div></details>
    <details class="datasec"><summary>Restaurer une sauvegarde</summary>
    <form id="restore" class="card stack">
      <p class="small muted" style="margin:0">Fichier de sauvegarde automatique (.zip téléchargé depuis GitHub, ou .pkbk), y compris celui des photos, ou sauvegarde JSON exportée ci-dessus. Ce qui manque est recréé (éléments avec leur historique, photos) ; ce qui existe déjà n'est pas modifié.</p>
      <input type="file" id="bkfile" accept=".zip,.pkbk,.json,application/zip,application/json" required>
      <input type="password" id="bkpass" autocomplete="off" placeholder="Mot de passe (sauvegarde automatique)">
      <button class="secondary" type="submit">Restaurer</button>
      <div id="restorelog" class="small"></div>
    </form></details>
    <div style="text-align:center;margin-top:24px">
    <p class="muted small">Connecté : ${esc(user.email)}</p>
    <p class="small"><a href="#/motdepasse">Changer mon mot de passe</a></p>
    <p class="muted small">Version de l'appli : ${APP_VERSION}</p>
    </div>`;

  document.getElementById('assur').addEventListener('click', () => { location.hash = '#/assurance'; });
  // Liste à compléter : objets détenus sans prix d'achat, les plus précieux d'abord (format Excel français : « ; » et virgule décimale)
  const frNum = (n) => (n == null ? '' : String(Math.round(Number(n) * 100) / 100).replace('.', ','));
  document.getElementById('expnopp').addEventListener('click', async () => {
    const items = (await loadItems(true)).filter((i) => !isOut(i) && i.purchase_price == null)
      .sort((a, b) => Object.keys(CATEGORIES).indexOf(a.category) - Object.keys(CATEGORIES).indexOf(b.category) || (b.current?.value ?? 0) - (a.current?.value ?? 0));
    if (!items.length) return toast('Tous tes objets ont un prix d\'achat.');
    const lines = [['id', 'categorie', 'nom', 'details', 'langue', 'quantite', 'valeur_unitaire', 'prix_achat_unitaire', 'date_achat', 'frais', 'notes'].join(';')];
    for (const i of items) lines.push([i.id, CATEGORIES[i.category], i.name, describe(i), i.language ?? 'FR', i.quantity, frNum(i.current?.value), '', i.purchase_date ? i.purchase_date.split('-').reverse().join('/') : '', frNum(i.purchase_fees), (i.notes ?? '').replace(/\s*\n\s*/g, ' · ')].map(csvCell).join(';'));
    download(`prix-achat-a-completer-${today()}.csv`, '\ufeff' + lines.join('\r\n'), 'text/csv');
    toast(`${items.length} objet${items.length > 1 ? 's' : ''} sans prix d'achat`);
  });
  // Retour de la liste : met à jour prix, date et frais des lignes remplies, par identifiant
  document.getElementById('ppfile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const log = document.getElementById('pplog');
    const rows = parseCSV((await file.text()).replace(/^\ufeff/, ''));
    const known = new Map((await loadItems(true)).map((i) => [String(i.id), i]));
    const toDate = (v) => {
      const s = String(v ?? '').trim();
      if (!s) return null;
      let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
      if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      throw new Error(`date illisible « ${s} »`);
    };
    const updates = [], errors = [];
    for (const [n, r] of rows.entries()) {
      if (!r.id || !String(r.prix_achat_unitaire ?? '').trim()) continue;
      const it = known.get(r.id);
      try {
        if (!it) throw new Error('objet introuvable (supprimé ?)');
        const price = num(String(r.prix_achat_unitaire).replace(/[€\s]/g, ''));
        if (price == null || isNaN(price) || price < 0) throw new Error(`prix illisible « ${r.prix_achat_unitaire} »`);
        const patch = { purchase_price: price };
        const d = toDate(r.date_achat); if (d) patch.purchase_date = d;
        if (String(r.frais ?? '').trim()) { const f = num(String(r.frais).replace(/[€\s]/g, '')); if (f == null || isNaN(f) || f < 0) throw new Error(`frais illisibles « ${r.frais} »`); patch.purchase_fees = f; }
        updates.push({ it, patch });
      } catch (err) { errors.push(`Ligne ${n + 2} (${r.nom || r.id}) : ${err.message}`); }
    }
    if (!updates.length) { log.innerHTML = `<p>Aucun prix rempli dans ce fichier.</p>${errors.length ? `<p class="down">${errors.map(esc).join('<br>')}</p>` : ''}`; return; }
    if (!confirm(`Enregistrer le prix d'achat de ${updates.length} objet${updates.length > 1 ? 's' : ''} ?${errors.length ? `\n${errors.length} ligne(s) ignorée(s) pour erreur.` : ''}`)) return;
    let ok = 0;
    for (const [n, { it, patch }] of updates.entries()) {
      log.textContent = `Enregistrement ${n + 1}/${updates.length}…`;
      const { error } = await sb.from('items').update(patch).eq('id', it.id);
      if (error) errors.push(`${it.name} : ${error.message}`); else ok++;
    }
    invalidate();
    log.innerHTML = `<p class="up">${ok} prix d'achat enregistré${ok > 1 ? 's' : ''}.</p>${errors.length ? `<p class="down">${errors.map(esc).join('<br>')}</p>` : ''}`;
    e.target.value = '';
  });
  document.getElementById('tpl').addEventListener('click', () =>
    download('modele-import.csv', '﻿' + CSV_COLUMNS.join(';') + '\n', 'text/csv'));

  document.getElementById('expcsv').addEventListener('click', async () => {
    const items = await loadItems(true);
    const lines = [[...CSV_COLUMNS, 'valeur_date', 'valeur_source'].join(';')];
    for (const i of items) {
      lines.push([i.category, i.name, i.tcgdex_id, i.set_name, i.card_number, i.variant, i.language, i.condition,
        i.grader, i.grade, i.product_type, i.quantity, i.purchase_price, i.purchase_date, i.current?.value, i.notes,
        i.cardmarket_id, i.tcgplayer_id, isTcgdexImage(i.image_url) || (i.tcgplayer_id && i.image_url === tcgplayerImage(i.tcgplayer_id)) ? '' : i.image_url, i.price_adjust, i.purchase_fees, i.sold_date, i.sold_price, i.sold_fees, i.current?.date, i.current?.source].map(csvCell).join(';'));
    }
    download(`collection-${today()}.csv`, '﻿' + lines.join('\n'), 'text/csv');
  });

  document.getElementById('restore').addEventListener('submit', async (e) => {
    e.preventDefault();
    const log = document.getElementById('restorelog');
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      log.textContent = 'Lecture du fichier…';
      const backup = await readBackupFile(document.getElementById('bkfile').files[0], document.getElementById('bkpass').value);
      const when = backup.exported_at ? new Date(backup.exported_at).toLocaleString('fr-FR') : 'date inconnue';
      if (backup.photos) {
        if (!confirm(`Sauvegarde des photos du ${when} : ${backup.photos.length} photo(s). Restaurer celles qui manquent ?`)) { log.textContent = ''; return; }
        const n = await restorePhotos(backup.photos, (t) => (log.textContent = t));
        photoUrls.clear();
        log.innerHTML = `<p><strong>Restauration des photos terminée.</strong> ${n} photo(s) recréée(s), ${backup.photos.length - n} déjà présente(s).</p>`;
        return;
      }
      if (!confirm(`Sauvegarde du ${when} : ${backup.items.length} éléments, ${backup.history.length} prix. Restaurer ce qui manque ?`)) { log.textContent = ''; return; }
      const res = await restoreBackup(backup, (t) => (log.textContent = t));
      invalidate();
      log.innerHTML = `<p><strong>Restauration terminée.</strong> ${res.items} élément(s) recréé(s), ${backup.items.length - res.items} déjà présent(s).</p>`;
    } catch (err) {
      log.innerHTML = `<p class="down">${esc(err.message ?? err)}</p>`;
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('expjson').addEventListener('click', async () => {
    const [items, history] = await Promise.all([
      selectAll(() => sb.from('items').select('*').order('created_at')),
      selectAll(() => sb.from('price_history').select('*').order('id')),
    ]);
    download(`sauvegarde-collection-${today()}.json`, JSON.stringify({ exported_at: new Date().toISOString(), items, history }, null, 1), 'application/json');
  });

  document.getElementById('csv').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const log = document.getElementById('importlog');
    const rows = parseCSV((await file.text()).replace(/^﻿/, ''));
    if (!confirm(`Importer ${rows.length} ligne(s) ?`)) return;
    let ok = 0, skipped = 0, merged = 0, already = 0;
    const errors = [];
    // Lignes dont la référence (même carte ou produit, langue et variante) est déjà dans la collection :
    // au choix, ajoutées à la ligne existante ou ignorées.
    const existing = new Set();
    const lines = new Map(); // clé → ligne non vendue, cible d'une fusion
    const remember = (k, item) => {
      if (!k) return;
      for (const key of [k.base, k.full]) {
        if (!key) continue;
        existing.add(key);
        if (item && !isOut(item) && !lines.has(key)) lines.set(key, item);
      }
    };
    (await loadItems(true)).forEach((i) => remember(importKeys(i), i));
    // Combien de lignes du fichier correspondent à une ligne existante (ou à une ligne plus haut dans le fichier) ?
    const seen = new Set(existing);
    const dups = rows.filter((r) => {
      const k = importKeys(r);
      if (!k) return false;
      if (seen.has(k.full ?? k.base)) return true;
      seen.add(k.base); if (k.full) seen.add(k.full);
      return false;
    });
    const merge = dups.length > 0 && confirm(`${dups.length} ligne(s) du fichier correspondent à une ligne déjà dans ta collection : ${dups.slice(0, 5).map((r) => r.nom || (r.tcgdex_id ? `carte ${r.tcgdex_id}` : `produit Cardmarket ${r.cardmarket_id}`)).join(', ')}${dups.length > 5 ? '…' : ''}.

OK : les ajouter à ces lignes (quantité, prix d'achat moyen, frais, notes).
Annuler : les ignorer.`);
    // Réimport du même fichier après une coupure : une ligne dont les notes figurent déjà dans la ligne cible
    // (ou identique à une ligne sans notes) a déjà été ajoutée : on ne la compte pas deux fois.
    const alreadyIn = (t, r) => (r.notes ? (t.notes ?? '').includes(r.notes)
      : !t.notes && t.quantity === Math.max(1, parseInt(r.quantite) || 1) && Number(t.purchase_price ?? NaN) === Number(num(r.prix_achat) ?? NaN) && (t.purchase_date ?? '') === (r.date_achat || ''));
    // Garde l'écran allumé pendant l'import : un écran qui se verrouille coupe le réseau de la page.
    let lock = null;
    try { lock = await navigator.wakeLock?.request('screen'); } catch { /* non disponible : tant pis */ }
    let stopped = null;
    for (const [n, r] of rows.entries()) {
      log.textContent = `Import ${n + 1}/${rows.length}… Garde l'appli ouverte.`;
      const k = importKeys(r);
      try {
        if (k && existing.has(k.full ?? k.base)) {
          const target = merge ? lines.get(k.full ?? k.base) : null;
          if (!target) { skipped++; continue; }
          if (alreadyIn(target, r)) { already++; continue; }
          const fees = num(r.frais);
          if (fees != null && !(fees >= 0)) throw new Error(`frais illisibles « ${r.frais} »`);
          await mergeInto(target, { quantity: Math.max(1, parseInt(r.quantite) || 1), purchase_price: num(r.prix_achat), purchase_fees: fees, notes: r.notes || null, purchase_date: r.date_achat || null });
          merged++;
          continue;
        }
        const row = await importRow(r);
        if (k) remember({ base: k.base, full: `${k.base}|${row.variant ?? ''}` }, row);
        ok++;
      } catch (err) {
        if (isNetErr(err)) { stopped = n + 2; break; }
        errors.push(`Ligne ${n + 2} (${r.nom || r.tcgdex_id || '?'}) : ${err.message ?? err}`);
      }
    }
    lock?.release().catch(() => {});
    if (stopped) errors.unshift(`Connexion perdue à la ligne ${stopped} : import arrêté. Relance le même fichier, appli ouverte et écran allumé : les lignes déjà importées seront ignorées.`);
    invalidate();
    log.innerHTML = `<p><strong>${ok}</strong> ligne(s) importée(s).${merged ? ` ${merged} ajoutée(s) à une ligne existante.` : ''}${already ? ` ${already} déjà ajoutée(s) lors d'un import précédent, ignorée(s).` : ''}${skipped ? ` ${skipped} déjà présente(s), ignorée(s).` : ''}</p>${errors.length ? '<p>Tu peux réimporter le même fichier : seules les lignes manquantes seront ajoutées.</p>' : ''}${errors.length ? `<p class="down">${errors.length} erreur(s) :</p><ul>${errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`;
    e.target.value = '';
  });
}

// Sauvegardes : JSON exporté, ou fichier chiffré du relevé (format décrit dans scripts/backup.js),
// éventuellement dans le zip téléchargé depuis GitHub.
const streamBytes = async (bytes, transform) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());
async function unzipFirst(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let end = buf.length - 22;
  while (end >= 0 && dv.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('fichier zip illisible');
  const cd = dv.getUint32(end + 16, true);
  const method = dv.getUint16(cd + 10, true), size = dv.getUint32(cd + 20, true), local = dv.getUint32(cd + 42, true);
  const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
  const raw = buf.slice(start, start + size);
  if (method === 0) return raw;
  if (method === 8) return streamBytes(raw, new DecompressionStream('deflate-raw'));
  throw new Error('compression zip non gérée');
}
async function readBackupFile(file, password) {
  if (!file) throw new Error('choisis un fichier');
  let buf = new Uint8Array(await file.arrayBuffer());
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 3 && buf[3] === 4) buf = await unzipFirst(buf);
  const text = new TextDecoder();
  if (text.decode(buf.slice(0, 5)) === 'PKBK1') {
    if (!password) throw new Error('ce fichier est chiffré : saisis le mot de passe de la sauvegarde (secret BACKUP_PASSWORD)');
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: buf.slice(5, 21), iterations: 600000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    let plain;
    try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(21, 33) }, key, buf.slice(33)); }
    catch { throw new Error('mot de passe incorrect, ou fichier abîmé'); }
    buf = await streamBytes(new Uint8Array(plain), new DecompressionStream('gzip'));
  }
  let json;
  try { json = JSON.parse(text.decode(buf)); } catch { throw new Error('fichier illisible : ce n\'est pas une sauvegarde de la collection'); }
  if (Array.isArray(json.photos)) return json;
  if (!Array.isArray(json.items) || !Array.isArray(json.history)) throw new Error('ce fichier n\'est pas une sauvegarde de la collection');
  return json;
}
// Inventaire pour l'assurance : page imprimable (Imprimer → Enregistrer en PDF), objets non vendus,
// classés par catégorie puis par valeur. Montants toujours affichés, même en mode discret.
async function viewInsurance() {
  const items = (await loadItems()).filter((i) => !isOut(i));
  const withImages = localStorage.getItem('assur-img') !== '0';
  const owner = localStorage.getItem('assur-owner') ?? '';
  const total = (i) => (i.current ? Number(i.current.value) * i.quantity : null);
  const sum = (list, f) => list.reduce((t, i) => t + (f(i) ?? 0), 0);
  const dates = items.map((i) => i.current?.date).filter(Boolean).sort();
  const lastDate = dates.length ? frDate(dates[dates.length - 1]) : null;
  const unvalued = items.filter((i) => !i.current);
  const objects = sum(items, (i) => i.quantity);
  const pics = new Map();
  if (withImages) {
    await Promise.all(items.map(async (i) => {
      const url = i.photo_path ? await photoUrl(i.photo_path) : null;
      pics.set(i.id, url ?? (i.image_url ? imgUrl(i.image_url) : null));
    }));
  }
  const money = (n) => (n == null ? '—' : eurRaw(n));
  const detail = (i) => {
    const d = [];
    if (i.set_name) d.push(i.set_name);
    if (i.card_number) d.push(`n° ${i.card_number}`);
    if (i.category === 'gradee' && (i.grader || i.grade)) d.push(`gradée ${`${i.grader ?? ''} ${i.grade ?? ''}`.trim()}`);
    if (i.category === 'scelle' && i.product_type) d.push(i.product_type);
    if (i.variant && i.variant !== 'normal') d.push(VARIANTS[i.variant] ?? i.variant);
    if (i.language) d.push(i.language);
    if (i.condition) d.push(i.condition);
    return d.join(' · ');
  };
  const section = (cat, label) => {
    const list = items.filter((i) => i.category === cat).sort((a, b) => (total(b) ?? -1) - (total(a) ?? -1));
    if (!list.length) return '';
    return `<h2>${label} — ${sum(list, (i) => i.quantity)} objet(s), ${money(sum(list, total))}</h2>
      <table class="assur"><thead><tr>${withImages ? '<th></th>' : ''}<th>Désignation</th><th class="num">Qté</th><th>Achat</th><th class="num">Valeur unitaire</th><th class="num">Valeur totale</th></tr></thead>
      <tbody>${list.map((i) => `<tr>
        ${withImages ? `<td>${pics.get(i.id) ? `<img referrerpolicy="no-referrer" alt="" onerror="this.remove()" src="${esc(pics.get(i.id))}">` : ''}</td>` : ''}
        <td><strong>${esc(i.name)}</strong><br><span class="small">${esc(detail(i))}</span></td>
        <td class="num">${i.quantity}</td>
        <td class="small">${[i.purchase_date ? frDate(i.purchase_date) : null, i.purchase_price != null ? `${money(Number(i.purchase_price))} l'unité` : null].filter(Boolean).join('<br>') || '—'}</td>
        <td class="num">${i.current ? money(Number(i.current.value)) : '—'}</td>
        <td class="num"><strong>${money(total(i))}</strong></td></tr>`).join('')}</tbody></table>`;
  };
  app.innerHTML = `
    <div class="noprint stack">
      <p><a href="#/donnees">← Données</a></p>
      <p class="small muted" style="margin:0">Touche « Imprimer », puis choisis « Enregistrer au format PDF » comme imprimante. Les montants s'affichent même en mode discret.</p>
      <div><label for="as-owner">Titulaire (imprimé en tête du document)</label><input id="as-owner" value="${esc(owner)}" placeholder="Prénom Nom"></div>
      <label class="check"><input type="checkbox" id="as-img" ${withImages ? 'checked' : ''}> Avec les images (photos personnelles en priorité)</label>
      <button id="as-print">Imprimer / Enregistrer en PDF</button>
    </div>
    <article class="assurdoc">
      <h1>Inventaire de collection Pokémon</h1>
      <p>Établi le ${frDate(today())}${owner ? ` · Titulaire : <strong>${esc(owner)}</strong>` : ''}</p>
      <table class="assur sum"><tbody>
        <tr><td>Objets (hors objets vendus)</td><td class="num">${objects} (${items.length} lignes)</td></tr>
        <tr><td>Valeur estimée totale</td><td class="num"><strong>${money(sum(items, total))}</strong></td></tr>
        <tr><td>Coût d'achat connu</td><td class="num">${money(sum(items, costOf))}</td></tr>
        ${unvalued.length ? `<tr><td>Objets sans valeur estimée (comptés 0 €)</td><td class="num">${sum(unvalued, (i) => i.quantity)}</td></tr>` : ''}
      </tbody></table>
      ${section('gradee', 'Cartes gradées')}${section('carte', 'Cartes')}${section('scelle', 'Produits scellés')}
      <p class="small">Valeurs estimées${lastDate ? ` au ${lastDate}` : ''} : prix de marché Cardmarket (moyenne des ventes sur 30 jours) pour les cartes et le scellé, prix médian des ventes eBay et Fanatics Collect pour les cartes PSA, ou valeur saisie à la main. Ce sont des estimations de marché, pas une expertise.</p>
    </article>`;
  document.getElementById('as-owner').addEventListener('change', (e) => { localStorage.setItem('assur-owner', e.target.value.trim()); route(true); });
  document.getElementById('as-img').addEventListener('change', (e) => { localStorage.setItem('assur-img', e.target.checked ? '1' : '0'); route(true); });
  document.getElementById('as-print').addEventListener('click', () => window.print());
}

// Photos : recrée celles qui manquent dans le stockage, sans toucher aux autres
async function restorePhotos(photos, log) {
  let n = 0;
  for (const [k, p] of photos.entries()) {
    log(`Photos : ${k + 1}/${photos.length}…`);
    const bytes = Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0));
    const { error } = await netRetry(() => sb.storage.from('photos').upload(p.path, new Blob([bytes], { type: p.type }), { contentType: p.type, upsert: false }));
    if (!error) n++;
    else if (!/exist|duplicate|409/i.test(`${error.message} ${error.statusCode ?? ''}`)) throw error;
  }
  return n;
}

// Ajoute ce qui manque, sans rien écraser
async function restoreBackup({ items, history }, log) {
  const before = new Set((await loadItems(true)).map((i) => i.id));
  const rows = items.map(({ user_id, current, ...r }) => r);
  for (let k = 0; k < rows.length; k += 200) {
    log(`Éléments : ${Math.min(k + 200, rows.length)}/${rows.length}…`);
    const { error } = await netRetry(() => sb.from('items').upsert(rows.slice(k, k + 200), { onConflict: 'id', ignoreDuplicates: true }));
    if (error) throw error;
  }
  const prices = history.map(({ id, user_id, ...h }) => h);
  for (let k = 0; k < prices.length; k += 500) {
    log(`Historique des prix : ${Math.min(k + 500, prices.length)}/${prices.length}…`);
    const { error } = await netRetry(() => sb.from('price_history').upsert(prices.slice(k, k + 500), { onConflict: 'item_id,date,source', ignoreDuplicates: true }));
    if (error) throw error;
  }
  return { items: rows.filter((r) => !before.has(r.id)).length };
}

// Clés de doublon : référence TCGdex, Cardmarket ou TCGplayer (+ note pour les gradées), à défaut le nom, et langue,
// avec et sans la variante (une même carte peut être présente en normale et en reverse).
// x : une ligne de CSV (colonnes françaises) ou un élément de la base (colonnes anglaises).
function importKeys(x) {
  const name = String(x.nom ?? x.name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const ref = x.tcgdex_id ? `t:${x.tcgdex_id}` : x.cardmarket_id ? `c:${x.cardmarket_id}` : x.tcgplayer_id ? `p:${x.tcgplayer_id}:${x.note_grade ?? x.grade ?? ''}`
    : name ? `n:${name}:${x.note_grade ?? x.grade ?? ''}` : null;
  if (!ref) return null;
  const cat = String(x.categorie ?? x.category ?? 'carte').toLowerCase().replace('gradée', 'gradee').replace('scellé', 'scelle');
  // Gradées : la note fait partie de la clé, quelle que soit la référence (deux notes = deux objets différents)
  const grade = cat === 'gradee' ? `${x.gradeur ?? x.grader ?? ''}:${x.note_grade ?? x.grade ?? ''}` : '';
  const base = [cat, ref, String(x.langue ?? x.language ?? 'FR').toUpperCase(), grade].join('|');
  const variant = x.variante ?? x.variant;
  return { base, full: variant ? `${base}|${variant}` : null };
}

// Fusion d'un achat dans une ligne existante (même carte ou même produit) :
// quantités additionnées, prix d'achat moyen pondéré, frais additionnés, notes complétées, date la plus ancienne.
// Si l'un des deux prix d'achat est inconnu, la moyenne serait fausse : le prix devient vide (signalé dans « À compléter »).
function mergedFields(i, add) {
  const q = i.quantity + add.quantity;
  const upd = { quantity: q };
  upd.purchase_price = i.purchase_price != null && add.purchase_price != null
    ? round2((Number(i.purchase_price) * i.quantity + Number(add.purchase_price) * add.quantity) / q) : null;
  if (i.purchase_fees != null || add.purchase_fees != null) upd.purchase_fees = round2(Number(i.purchase_fees ?? 0) + Number(add.purchase_fees ?? 0));
  const note = add.notes || `Ajout : ${[add.purchase_date, `${add.quantity} × ${add.purchase_price != null ? eurRaw(add.purchase_price) : 'prix inconnu'}`].filter(Boolean).join(' ')}`;
  upd.notes = i.notes ? `${i.notes} ; ${note}` : note;
  const dates = [i.purchase_date, add.purchase_date].filter(Boolean).sort();
  if (dates.length) upd.purchase_date = dates[0];
  return upd;
}
async function mergeInto(i, add) {
  const upd = mergedFields(i, add);
  const { error } = await netRetry(() => sb.from('items').update(upd).eq('id', i.id));
  if (error) throw error;
  Object.assign(i, upd);
  return upd;
}
// Ligne non vendue de même référence (carte TCGdex + variante, produit Cardmarket, fiche TCGplayer + note, ou nom) et même langue
function findSame(x, items) {
  const k = importKeys(x);
  if (!k) return null;
  const want = k.full ?? k.base;
  return items.find((i) => {
    if (isOut(i) || i.id === x.id) return false;
    const ki = importKeys(i);
    return ki && (ki.full === want || ki.base === want);
  }) ?? null;
}

// Coupure réseau (écran verrouillé, appli en arrière-plan, réseau mobile instable) : on attend que la page
// soit de nouveau visible et en ligne, puis on réessaie.
const isNetErr = (e) => /failed to fetch|networkerror|load failed|network request failed/i.test(e?.message ?? String(e ?? ''));
async function netRetry(fn, delays = [2000, 5000, 15000, 30000]) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try { res = await fn(); } catch (err) { res = { error: err }; }
    if (!res?.error || !isNetErr(res.error) || attempt >= delays.length) return res;
    await new Promise((ok) => setTimeout(ok, delays[attempt]));
    while (document.hidden || !navigator.onLine) await new Promise((ok) => setTimeout(ok, 1000));
  }
}

async function importRow(r) {
  const category = (r.categorie || 'carte').toLowerCase().replace('gradée', 'gradee').replace('scellé', 'scelle');
  if (!CATEGORIES[category]) throw new Error(`catégorie inconnue « ${r.categorie} »`);
  let card = null;
  if (r.tcgdex_id) card = await fetchCard(r.tcgdex_id);
  let product = null;
  if (r.cardmarket_id) {
    product = (await getSealedCatalog()).byId.get(Number(r.cardmarket_id));
    if (!product) throw new Error(`produit Cardmarket ${r.cardmarket_id} introuvable`);
  }
  const row = {
    category,
    name: r.nom || card?.name || product?.fr,
    tcgdex_id: card?.id ?? null,
    set_name: r.extension || setLabel(card?.set?.name) || product?.set || null,
    card_number: r.numero || (card ? `${card.localId}${card.set?.cardCount?.official ? '/' + card.set.cardCount.official : ''}` : null),
    variant: r.variante || (card ? (card.variants?.normal ? 'normal' : Object.keys(card.variants ?? {}).find((k) => card.variants[k]) ?? null) : null),
    language: r.langue || 'FR',
    condition: r.etat || null,
    grader: r.gradeur || null,
    grade: r.note_grade || null,
    product_type: r.type_produit || (product ? sealedType(product) : null),
    quantity: Math.max(1, parseInt(r.quantite) || 1),
    purchase_price: num(r.prix_achat),
    purchase_date: r.date_achat || null,
    image_url: card?.image ?? null,
    notes: r.notes || null,
  };
  if (product) row.cardmarket_id = product.id;
  if (r.tcgplayer_id) {
    row.tcgplayer_id = parseTcgplayerId(r.tcgplayer_id);
    if (!row.tcgplayer_id) throw new Error(`fiche TCGplayer illisible « ${r.tcgplayer_id} »`);
    row.image_url ??= tcgplayerImage(row.tcgplayer_id);
  }
  if (r.image) row.image_url = parseImageUrl(r.image);
  if (r.frais) {
    row.purchase_fees = num(r.frais);
    if (!(row.purchase_fees >= 0)) throw new Error(`frais illisibles « ${r.frais} »`);
  }
  if (r.date_vente) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date_vente)) throw new Error(`date de vente illisible « ${r.date_vente} » (AAAA-MM-JJ)`);
    Object.assign(row, { sold_date: r.date_vente, sold_price: num(r.prix_vente), sold_fees: num(r.frais_vente) });
  }
  if (r.ajustement) {
    row.price_adjust = parseAdjust(r.ajustement);
    if (row.price_adjust == null) throw new Error(`ajustement illisible « ${r.ajustement} »`);
  }
  if (!row.name) throw new Error('nom manquant');
  // Identifiant choisi ici : si la réponse se perd sur le réseau, le nouvel essai ne crée pas de doublon.
  row.id = crypto.randomUUID();
  const { error } = await netRetry(() => sb.from('items').upsert(row, { onConflict: 'id', ignoreDuplicates: true }));
  if (error) throw error;
  const data = { id: row.id };
  const prices = [];
  if (category === 'carte' && card) {
    const p = pickPrice(card.pricing?.cardmarket, row.variant);
    if (p) prices.push({ item_id: data.id, date: today(), value: p.value, low: p.low, avg30: p.avg30, source: 'tcgdex' });
  }
  if (product && sealedPrice(product)) prices.push({ item_id: data.id, date: today(), value: product.price, low: product.low ?? null, source: 'cardmarket' });
  if (num(r.valeur) != null) prices.push({ item_id: data.id, date: today(), value: round2(num(r.valeur)), source: 'manuel' });
  if (prices.length) {
    const { error: e2 } = await netRetry(() => sb.from('price_history').upsert(prices, { onConflict: 'item_id,date,source' }));
    if (e2) throw e2;
  }
  return row;
}

// ---------------------------------------------------------------------------
// Démarrage
// ---------------------------------------------------------------------------
// Mode discret : mémorisé sur l'appareil ; l'écran en cours est redessiné
const discretBtn = document.getElementById('discret');
const applyDiscret = (on) => {
  document.documentElement.classList.toggle('discret', on);
  discretBtn.setAttribute('aria-pressed', on);
  discretBtn.title = on ? 'Afficher les montants' : 'Masquer les montants';
  discretBtn.setAttribute('aria-label', discretBtn.title);
};
applyDiscret(localStorage.getItem('discret') === '1');
discretBtn.addEventListener('click', () => {
  const on = !isDiscret();
  localStorage.setItem('discret', on ? '1' : '0');
  applyDiscret(on);
  route();
});

document.getElementById('logout').addEventListener('click', async () => {
  localStorage.removeItem(SNAPSHOT_KEY);
  await sb.auth.signOut();
});

sb.auth.onAuthStateChange((_event, session) => {
  const was = user?.id;
  user = session?.user ?? null;
  // Sans réseau, la session peut ne pas se rafraîchir : on garde l'accès en lecture à la dernière copie
  if (!user && _event !== 'SIGNED_OUT') {
    const snap = !navigator.onLine && readSnapshot();
    if (snap?.user) user = { id: snap.user, offline: true };
  }
  if (_event === 'PASSWORD_RECOVERY') { recovering = true; setTimeout(route, 0); }
  if (was === user?.id && _event !== 'INITIAL_SESSION') return;
  invalidate();
  document.getElementById('nav').hidden = !user;
  document.getElementById('logout').hidden = !user;
  discretBtn.hidden = !user;
  document.getElementById('searchbtn').hidden = !user;
  // Hors du rappel : appeler Supabase depuis onAuthStateChange peut bloquer la session
  setTimeout(route, 0);
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
