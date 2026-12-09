import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { TCGDEX, pickPrice, cardPriceStats, fetchCard, fetchSet, round2 } from './prix.js';
import { lineChart, donutChart } from './chart.js';

// ---------------------------------------------------------------------------
// Outils
// ---------------------------------------------------------------------------
const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => (n == null || isNaN(n) ? '—' : Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }));
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(',', '.')));

// À changer avec CACHE dans sw.js à chaque mise à jour : affiché dans Données
const APP_VERSION = 15;
const CATEGORIES = { carte: 'Carte', gradee: 'Gradée', scelle: 'Scellé' };
const VARIANTS = { normal: 'Normale', reverse: 'Reverse', holo: 'Holo', firstEdition: '1re édition' };
const LANGUAGES = ['FR', 'EN', 'JP', 'DE', 'IT', 'ES', 'CN', 'KR', 'Autre'];
const FLAGS = { FR: '🇫🇷', EN: '🇬🇧', JP: '🇯🇵', DE: '🇩🇪', IT: '🇮🇹', ES: '🇪🇸', CN: '🇨🇳', KR: '🇰🇷', Autre: '🏳️' };
const flag = (lang) => `<span class="flag" role="img" title="${esc(lang ?? 'FR')}" aria-label="${esc(lang ?? 'FR')}">${FLAGS[lang ?? 'FR'] ?? FLAGS.Autre}</span>`;
const LANG_LABELS = Object.fromEntries(LANGUAGES.map((l) => [l, `${FLAGS[l]} ${l}`]));
const CONDITIONS = ['Mint', 'Near Mint', 'Excellent', 'Good', 'Light Played', 'Played', 'Poor'];
const GRADERS = ['PSA', 'CGC', 'PCA', 'Collect Aura', 'BGS', 'Autre'];
const PRODUCT_TYPES = ['Coffret Dresseur d\'Élite', 'Display', 'Booster', 'Tri-pack', 'Coffret', 'Pokébox / Tin', 'Mini-tin', 'Blister', 'Autre'];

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
window.thumbFail = async (el) => {
  el.onerror = null;
  const path = el.dataset.photo;
  const url = path ? await photoUrl(path) : null;
  if (url && el.isConnected) { el.src = url; return; }
  el.replaceWith(Object.assign(document.createElement('span'), { className: 'thumb' }));
};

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
async function loadItems(force = false) {
  if (cache && !force) return cache;
  const [items, values] = await Promise.all([
    selectAll(() => sb.from('items').select('*').order('created_at', { ascending: false })),
    selectAll(() => sb.from('item_values').select('*')),
  ]);
  const byId = new Map(values.map((v) => [v.item_id, v]));
  cache = items.map((i) => ({ ...i, current: byId.get(i.id) ?? null }));
  return cache;
}
const invalidate = () => (cache = null);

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
    setNames = new Map(sets.map((s) => [s.id, s.name]));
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
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
let sealedCatalog = null;
async function getSealedCatalog() {
  if (sealedCatalog) return sealedCatalog;
  const data = await (await fetch('data/scelle.json', { cache: 'no-cache' })).json();
  // price : prix moyen de vente Cardmarket, à défaut tendance
  const products = data.products.map(([id, en, fr, type, set, price, low, kw, trend]) => ({
    id, en, fr: fr || en, type, set, price, low, trend, hay: norm(`${en} ${fr} ${type} ${set} ${kw ?? ''}`),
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
  if (/Tri-pack/.test(p.fr)) return 'Tri-pack';
  if (/Mini-tin/.test(p.fr)) return 'Mini-tin';
  if (/Bundle/.test(p.fr)) return 'Coffret';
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
};

async function route() {
  if (!user) return viewLogin();
  const [name, arg] = location.hash.replace(/^#\/?/, '').split('/');
  document.querySelectorAll('nav.bottom a').forEach((a) => a.classList.toggle('active', a.dataset.route === (name === 'set' ? 'sets' : name)));
  const view = routes[name] ?? viewDashboard;
  try {
    await view(arg ? decodeURIComponent(arg) : undefined);
  } catch (e) {
    console.error(e);
    app.innerHTML = `<div class="notice">Erreur : ${esc(e.message ?? e)}</div>`;
  }
  window.scrollTo(0, 0);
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
  document.getElementById('signup').addEventListener('click', async () => {
    if (!form.reportValidity()) return;
    const { data, error } = await sb.auth.signUp(creds());
    if (error) return toast('Création impossible : ' + error.message);
    if (!data.session) toast('Compte créé. Valide l\'e-mail reçu, puis connecte-toi.', 6000);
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
  const items = await loadItems();
  let total = 0, cost = 0, costCovered = 0, count = 0, unvalued = 0;
  const byCat = { carte: 0, gradee: 0, scelle: 0 };
  for (const i of items) {
    count += i.quantity;
    if (i.current) {
      const v = i.quantity * Number(i.current.value);
      total += v;
      byCat[i.category] += v;
      if (i.purchase_price != null) { cost += i.quantity * Number(i.purchase_price); costCovered += v; }
    } else unvalued++;
  }
  const gain = costCovered - cost;
  const stale = items.filter(staleNote).sort((a, b) => (a.current?.date ?? '') .localeCompare(b.current?.date ?? ''));
  const top = items.filter((i) => i.current).sort((a, b) => b.current.value * b.quantity - a.current.value * a.quantity).slice(0, 5);

  app.innerHTML = `
    <section class="stack">
      <div>
        <div class="muted small">Valeur estimée de la collection</div>
        <div class="hero">${eur(total)}</div>
        <div class="muted small">${count} élément${count > 1 ? 's' : ''}${unvalued ? ` · ${unvalued} sans valeur` : ''}</div>
      </div>
      <div class="tiles">
        ${Object.entries(CATEGORIES).map(([k, l]) => `<div class="tile"><div class="label">${l}</div><div class="val">${eur(byCat[k])}</div></div>`).join('')}
      </div>
      ${cost > 0 ? `<div class="card small">Sur les éléments dont tu as saisi le prix d'achat : payé ${eur(cost)}, valeur ${eur(costCovered)},
        <strong class="${gain >= 0 ? 'up' : 'down'}">${gain >= 0 ? '+' : ''}${eur(gain)}</strong></div>` : ''}
    </section>
    ${stale.length ? `<details class="card reminder">
      <summary><strong>${stale.length} valeur${stale.length > 1 ? 's' : ''} à mettre à jour</strong>
        <span class="muted small">: saisie${stale.length > 1 ? 's' : ''} à la main il y a plus de 3 mois, ou absente${stale.length > 1 ? 's' : ''}</span></summary>
      ${itemList(stale, staleNote)}
    </details>` : ''}
    <h2>Répartition de la valeur</h2>
    <div class="seg" id="splits">${Object.keys(SPLITS).map((k) => `<button aria-pressed="${k === currentSplit}">${k}</button>`).join('')}</div>
    <div class="card" id="donut"></div>
    <h2>Évolution de la valeur totale</h2>
    <div class="seg" id="ranges">${Object.keys(RANGES).map((r) => `<button aria-pressed="${r === currentRange}">${r}</button>`).join('')}</div>
    <div class="card"><div class="chart" id="chart"><p class="muted small">Chargement…</p></div></div>
    <h2>Les plus précieux</h2>
    ${top.length ? itemList(top) : '<p class="muted">Ajoute des éléments pour commencer.</p>'}
    <p class="muted small">Valeurs : moyenne des ventes Cardmarket sur 30 jours via TCGdex pour les cartes, prix moyen de vente du guide de prix Cardmarket pour le scellé associé à un produit, avec ton ajustement éventuel (langue, état), prix médian des ventes PSA pour les gradées PSA liées à TCGplayer, valeur saisie à la main sinon.</p>`;
  hydrateThumbs();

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
    const { data, error } = await sb.rpc('collection_history', { p_from: daysAgo(days), p_step: step });
    const el = document.getElementById('chart');
    if (!el) return;
    if (error) { el.innerHTML = `<p class="muted small">${esc(error.message)}</p>`; return; }
    // On ignore les jours précédant le premier relevé
    const pts = data.map((r) => ({ d: r.d, v: Number(r.total) }));
    const first = pts.findIndex((p) => p.v > 0);
    lineChart(el, first < 0 ? [] : pts.slice(first), { label: 'Valeur totale' });
  };
  document.getElementById('ranges').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    currentRange = e.target.textContent;
    document.querySelectorAll('#ranges button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    drawChart();
  });
  drawChart();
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
  if (i.variant && i.variant !== 'normal' && i.variant !== 'holo') parts.push(VARIANTS[i.variant] ?? i.variant);
  if (i.price_adjust != null && Number(i.price_adjust) !== 0) parts.push(`prix ${fmtAdjust(Number(i.price_adjust))}`);
  return parts.join(' · ');
}

function itemList(items, note = null) {
  return `<ul class="list">${items.map((i) => `
    <li><a href="#/item/${i.id}">
      ${i.image_url ? `<img class="thumb" loading="lazy" referrerpolicy="no-referrer" data-photo="${esc(i.photo_path ?? '')}" onerror="thumbFail(this)" alt="" src="${esc(imgUrl(i.image_url))}">`
        : `<span class="thumb" data-photo="${esc(i.photo_path ?? '')}">${CATEGORIES[i.category]}</span>`}
      <span><span class="name">${flag(i.language)} ${esc(i.name)}${i.quantity > 1 ? ` <span class="muted">×${i.quantity}</span>` : ''}</span><br>
        <span class="sub">${esc(describe(i))}</span>${note ? `<br><span class="sub stale">${esc(note(i))}</span>` : ''}</span>
      <span class="price">${i.current ? eur(i.current.value * i.quantity) : '<span class="muted">—</span>'}</span>
    </a></li>`).join('')}</ul>`;
}

// Remplace les vignettes sans image officielle par la photo personnelle
async function hydrateThumbs() {
  for (const el of app.querySelectorAll('[data-photo]')) {
    if (!el.dataset.photo) continue;
    const url = await photoUrl(el.dataset.photo);
    if (url) el.outerHTML = `<img class="thumb" alt="" src="${esc(url)}">`;
  }
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------
const catState = { q: '', cat: '', sort: 'valeur' };

async function viewCatalogue() {
  const items = await loadItems();
  app.innerHTML = `
    <input id="q" type="search" placeholder="Rechercher (nom, extension, numéro)" value="${esc(catState.q)}">
    <div class="seg" id="cats">
      ${[['', 'Tout'], ...Object.entries(CATEGORIES)].map(([k, l]) => `<button data-cat="${k}" aria-pressed="${catState.cat === k}">${l}</button>`).join('')}
    </div>
    <select id="sort" aria-label="Trier">
      <option value="valeur">Valeur décroissante</option>
      <option value="nom">Nom</option>
      <option value="recent">Ajouts récents</option>
      <option value="extension">Extension</option>
    </select>
    <p class="muted small" id="count"></p>
    <div id="results"></div>`;
  document.getElementById('sort').value = catState.sort;

  const render = () => {
    const q = catState.q.toLowerCase();
    let list = items.filter((i) => (!catState.cat || i.category === catState.cat) &&
      (!q || `${i.name} ${i.set_name ?? ''} ${i.card_number ?? ''} ${i.notes ?? ''}`.toLowerCase().includes(q)));
    const val = (i) => (i.current ? i.current.value * i.quantity : -1);
    const sorters = {
      valeur: (a, b) => val(b) - val(a),
      nom: (a, b) => a.name.localeCompare(b.name, 'fr'),
      recent: (a, b) => b.created_at.localeCompare(a.created_at),
      extension: (a, b) => (a.set_name ?? '').localeCompare(b.set_name ?? '', 'fr') || (parseInt(a.card_number) || 0) - (parseInt(b.card_number) || 0),
    };
    list = [...list].sort(sorters[catState.sort]);
    const sum = list.reduce((s, i) => s + Math.max(val(i), 0), 0);
    document.getElementById('count').textContent = `${list.length} ligne${list.length > 1 ? 's' : ''} · ${eur(sum)}`;
    document.getElementById('results').innerHTML = list.length ? itemList(list) : '<p class="muted">Aucun élément.</p>';
    hydrateThumbs();
  };
  document.getElementById('q').addEventListener('input', (e) => { catState.q = e.target.value; render(); });
  document.getElementById('sort').addEventListener('change', (e) => { catState.sort = e.target.value; render(); });
  document.getElementById('cats').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    catState.cat = e.target.dataset.cat;
    document.querySelectorAll('#cats button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    render();
  });
  render();
}

// Détail des prix Cardmarket du jour sur la fiche (chargé après l'affichage)
async function showCardmarketStats(i) {
  const el = document.getElementById('cmstats');
  if (!el) return;
  let rows = null, title = '', note = '';
  if (i.tcgdex_id && i.category !== 'scelle') {
    const card = await fetchCard(i.tcgdex_id).catch(() => null);
    const s = cardPriceStats(card?.pricing?.cardmarket, i.variant);
    if (!s) return;
    title = `Prix Cardmarket du jour${i.variant && i.variant !== 'normal' && i.variant !== 'holo' ? ` (${VARIANTS[i.variant] ?? i.variant})` : ''}`;
    rows = [['Moyenne des ventes 1 jour', s.avg1], ['Moyenne des ventes 7 jours', s.avg7], ['Moyenne des ventes 30 jours', s.avg30], ['Tendance', s.trend], ['Plus bas en vente', s.low]];
    note = i.category === 'gradee' ? 'Prix de la carte non gradée, toutes langues confondues.' : 'Toutes langues et tous états confondus. La valeur retenue est la moyenne 30 jours.';
  } else if (i.cardmarket_id) {
    const p = (await getSealedCatalog()).byId.get(i.cardmarket_id);
    if (!p) return;
    title = 'Prix Cardmarket du jour';
    rows = [['Prix moyen de vente', p.price], ['Tendance', p.trend], ['Plus bas en vente', p.low]];
    note = 'Toutes langues confondues. Cardmarket ne publie pas les moyennes 1, 7 et 30 jours du scellé dans son fichier public. La valeur retenue est le prix moyen de vente.';
  }
  if (!rows || !document.body.contains(el)) return;
  el.innerHTML = `<h2>${title}</h2><div class="card"><table class="simple">${rows.map(([l, v]) => `<tr><td>${l}</td><td class="num">${eur(v)}</td></tr>`).join('')}</table>
    <p class="muted small" style="margin:8px 0 0">${note}${i.price_adjust ? ` Ton ajustement (${fmtAdjust(Number(i.price_adjust))}) n'est pas appliqué à ce tableau.` : ''}</p></div>`;
}

// ---------------------------------------------------------------------------
// Sets : progression par set TCGdex (cartes différentes possédées)
// ---------------------------------------------------------------------------
const setCache = new Map();
function getSet(id) {
  if (!setCache.has(id)) setCache.set(id, fetchSet(id).catch((e) => { setCache.delete(id); throw e; }));
  return setCache.get(id);
}
window.noImg = (el) => { const d = document.createElement('div'); d.className = 'noimg'; d.textContent = 'Pas d\'image'; el.replaceWith(d); };
let setLogos = null;
async function getSetLogos() {
  if (!setLogos) setLogos = fetch('data/set-logos.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => ({}));
  return setLogos;
}
const logoImg = (url, cls = 'setlogo') => (url ? `<img class="${cls}" loading="lazy" referrerpolicy="no-referrer" alt="" onerror="this.remove()" src="${esc(url)}">` : '');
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
    if (!c || d < c.date) cards.set(i.tcgdex_id, { date: d, dated: !!i.purchase_date, itemId: i.id });
  }
  return bySet;
}

function setStats(sets, owned) {
  const cards = sets.flatMap((s) => s.cards ?? []);
  const mine = new Map(sets.flatMap((s) => [...(owned.get(s.id) ?? [])]));
  const have = cards.filter((c) => mine.has(c.id)).length;
  return { cards, mine, total: cards.length, have, pct: cards.length ? (have / cards.length) * 100 : 0 };
}

// Un set et ses sous-sets sortis le même jour (ex. 30ᵉ Anniversaire et sa Collection Classique)
function setGroups(sets) {
  const groups = [];
  for (const s of sets) {
    const subs = sets.filter((t) => t.id.startsWith(`${s.id}-`) && t.releaseDate === s.releaseDate);
    if (subs.length) groups.push([s, ...subs]);
  }
  return groups;
}

function progress({ have, total, pct }) {
  return `<div class="bar" role="img" aria-label="${fmtPct(pct)} acquis"><span style="width:${pct.toFixed(2)}%"></span></div>
    <div class="small"><strong>${have} / ${total} cartes</strong> · ${fmtPct(pct)} acquis · <span class="muted">${total - have} manquante${total - have > 1 ? 's' : ''} (${fmtPct(100 - pct)})</span></div>`;
}

async function viewSets() {
  const owned = ownedBySet(await loadItems());
  if (!owned.size) {
    app.innerHTML = '<p class="muted">Aucune carte reliée à une fiche TCGdex pour l\'instant.</p>';
    return;
  }
  app.innerHTML = `<h2>Mes sets</h2><div id="sets"><p class="muted small">Chargement des ${owned.size} sets…</p></div>`;
  const [res, logos] = await Promise.all([Promise.allSettled([...owned.keys()].map((id) => getSet(id))), getSetLogos()]);
  const sets = res.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const failed = res.length - sets.length;
  const entries = [
    ...setGroups(sets).map((g) => ({ key: g.map((s) => s.id).join('+'), name: `${g[0].name} : set complet`, sub: `avec ${g.slice(1).map((s) => s.name).join(', ')}`, sets: g, group: true })),
    ...sets.map((s) => ({ key: s.id, name: s.name, sets: [s], group: false })),
  ].map((e) => ({ ...e, ...setStats(e.sets, owned) }))
    .sort((a, b) => b.group - a.group || b.pct - a.pct || b.have - a.have);
  const el = document.getElementById('sets');
  if (!el) return;
  el.innerHTML = `
    <p class="muted small">Une carte compte une fois, quelles que soient sa variante (normale, reverse…) et sa quantité. Les cartes gradées reliées à une fiche comptent aussi.</p>
    ${entries.map((e) => `<a class="setrow card" href="#/set/${encodeURIComponent(e.key)}">
      ${logoImg(logos[e.sets[0].id])}<div class="setname">${esc(e.name)}${e.sub ? `<br><span class="small muted">${esc(e.sub)}</span>` : ''}</div>${progress(e)}</a>`).join('')}
    ${failed ? `<p class="down small">${failed} set${failed > 1 ? 's' : ''} non chargé${failed > 1 ? 's' : ''} (TCGdex ne répond pas) : recharge la page.</p>` : ''}`;
}

async function viewSet(key) {
  const owned = ownedBySet(await loadItems());
  app.innerHTML = '<p class="muted">Chargement…</p>';
  const [sets, logos] = await Promise.all([Promise.all(key.split('+').map((id) => getSet(id))), getSetLogos()]);
  const st = setStats(sets, owned);
  const name = sets.length > 1 ? `${sets[0].name} : set complet` : sets[0].name;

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

  app.innerHTML = `
    <p><a href="#/sets">← Mes sets</a></p>
    ${logoImg(logos[sets[0].id], 'setlogo big')}
    <h2>${esc(name)}</h2>
    <div class="tiles">
      <div class="tile"><div class="label">Cartes</div><div class="val">${st.have} / ${st.total}</div></div>
      <div class="tile"><div class="label">Acquis</div><div class="val">${fmtPct(st.pct)}</div></div>
      <div class="tile"><div class="label">Manquant</div><div class="val">${fmtPct(100 - st.pct)}</div><div class="label">${st.total - st.have} carte${st.total - st.have > 1 ? 's' : ''}</div></div>
    </div>
    ${progress(st)}
    ${sets.length > 1 ? sets.map((s) => `<h3>${logoImg(logos[s.id], 'setlogo inline')}${esc(s.name)}</h3>${progress(setStats([s], owned))}`).join('') : ''}
    <h2>Progression dans le temps</h2>
    <div class="card"><div class="chart" id="chart"></div></div>
    <p class="muted small">Chaque carte est datée par sa date d'achat, à défaut par sa date d'ajout dans l'appli.
      ${undated ? `${undated} carte${undated > 1 ? 's' : ''} sur ${st.have} ${undated > 1 ? 'n\'ont' : 'n\'a'} pas de date d'achat : renseigne-la dans la fiche pour une chronologie exacte.` : ''}</p>
    <div class="seg" id="tabs">
      <button data-t="miss" aria-pressed="true">Manquantes (${st.total - st.have})</button>
      <button data-t="have" aria-pressed="false">Acquises (${st.have})</button>
    </div>
    <div id="grid"></div>`;

  lineChart(document.getElementById('chart'), points, {
    label: `Progression de ${name}`, domain: [0, 100], step: true, fmt: (v) => `${Math.round(v)} %`,
    tip: (p) => `${frDate(p.d)} · ${p.n}/${st.total} · ${fmtPct(p.v)}`,
    single: (p) => `Toutes tes cartes de ce set ont la même date (${frDate(p.d)}) : ${p.n}/${st.total} cartes, ${fmtPct(p.v)}. La courbe apparaîtra avec tes prochains ajouts.`,
  });

  const drawGrid = (tab) => {
    document.getElementById('grid').innerHTML = sets.map((s) => {
      const cards = (s.cards ?? []).filter((c) => st.mine.has(c.id) === (tab === 'have'));
      return `${sets.length > 1 ? `<h3>${esc(s.name)} (${cards.length})</h3>` : ''}
        ${cards.length ? `<div class="results">${cards.map((c) => {
          const img = c.image ? `<img loading="lazy" alt="" onerror="noImg(this)" src="${esc(imgUrl(c.image))}">` : '<div class="noimg">Pas d\'image</div>';
          const cap = `<div class="cap">${esc(c.localId)} · ${esc(c.name)}</div>`;
          return tab === 'have' ? `<a href="#/item/${st.mine.get(c.id).itemId}">${img}${cap}</a>` : `<div class="missing">${img}${cap}</div>`;
        }).join('')}</div>` : `<p class="muted small">${tab === 'have' ? 'Aucune carte acquise.' : 'Aucune carte manquante : set complet !'}</p>`}`;
    }).join('');
  };
  document.getElementById('tabs').addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') return;
    document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-pressed', b === e.target));
    drawGrid(e.target.dataset.t);
  });
  drawGrid('miss');
}

// ---------------------------------------------------------------------------
// Ajout
// ---------------------------------------------------------------------------
async function viewAdd() {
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
  show('carte');
}

function showCardSearch(body, category) {
  body.innerHTML = `
    <div class="stack">
      <div>
        <label for="cq">Nom de la carte, éventuellement suivi du numéro</label>
        <input id="cq" type="search" placeholder="ex. Pikachu 173 ou Dracaufeu" autocomplete="off">
      </div>
      <div id="cres"></div>
      <button class="link" id="manual">La carte est introuvable : saisie libre</button>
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
    showItemForm(body, { category }, card);
  });
  document.getElementById('manual').addEventListener('click', () => showItemForm(body, { category }));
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
  const tcgId = card?.id ?? item.tcgdex_id ?? null;
  const variants = card ? Object.entries(card.variants ?? {}).filter(([, ok]) => ok).map(([k]) => k) : [];
  const variantList = variants.length ? variants : Object.keys(VARIANTS);
  const defaults = {
    name: card?.name ?? item.name ?? '',
    set_name: card?.set?.name ?? item.set_name ?? '',
    card_number: card ? `${card.localId}${card.set?.cardCount?.official ? '/' + card.set.cardCount.official : ''}` : item.card_number ?? '',
    variant: item.variant ?? (variantList.includes('normal') ? 'normal' : variantList[0]),
    image_url: card?.image ?? item.image_url ?? null,
  };
  const autoPriced = cat === 'carte' && tcgId;
  const imgSrc = defaults.image_url ? imgUrl(defaults.image_url, 'high') : await photoUrl(item.photo_path);

  body.innerHTML = `
    <form id="itemform" class="stack">
      ${imgSrc ? `<img class="big" referrerpolicy="no-referrer" onerror="this.remove()" alt="${esc(defaults.name)}" src="${esc(imgSrc)}">`
        : card ? '<div class="bignoimg">Pas d\'image officielle</div>' : ''}
      ${card ? `<div class="notice">Vérifie que c'est bien ta carte : <strong>${esc(card.name)}</strong>, ${esc(card.set?.name)} ${esc(defaults.card_number)}${card.rarity ? ` · ${esc(card.rarity)}` : ''}.</div>` : ''}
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
          ${cat === 'carte'
            ? `<div><label for="f-cond">État</label><select id="f-cond" name="condition"><option value="">—</option>${options(CONDITIONS, item.condition ?? 'Near Mint')}</select></div>`
            : `<div><label for="f-grader">Société de gradation</label><select id="f-grader" name="grader">${options(GRADERS, item.grader)}</select></div>`}
        </div>
        ${cat === 'gradee' ? `<div><label for="f-grade">Note</label><input id="f-grade" name="grade" inputmode="decimal" value="${esc(item.grade ?? '')}" placeholder="ex. 10"></div>
        <div><label for="f-tcgp">Fiche TCGplayer, pour le prix PSA automatique (facultatif)</label>
          <input id="f-tcgp" name="tcgplayer_id" inputmode="url" autocomplete="off" value="${esc(item.tcgplayer_id ?? '')}" placeholder="numéro ou adresse tcgplayer.com/product/…">
          <p class="small muted" style="margin:4px 0 0">PSA uniquement, cartes anglaises ou japonaises. Cherche la carte sur tcgplayer.com et colle l'adresse de sa page. Le prix arrive au relevé suivant (chaque matin).</p></div>` : ''}`}
      <div class="row2">
        <div><label for="f-lang">Langue</label><select id="f-lang" name="language">${options(LANGUAGES, item.language ?? 'FR', LANG_LABELS)}</select></div>
        <div><label for="f-qty">Quantité</label><input id="f-qty" name="quantity" type="number" min="1" step="1" value="${item.quantity ?? 1}"></div>
      </div>
      <div class="row2">
        <div><label for="f-pp">Prix d'achat unitaire (€)</label><input id="f-pp" name="purchase_price" inputmode="decimal" value="${item.purchase_price ?? ''}"></div>
        <div><label for="f-pd">Date d'achat</label><input id="f-pd" name="purchase_date" type="date" value="${item.purchase_date ?? ''}"></div>
      </div>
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
      <div><label for="f-notes">Notes</label><textarea id="f-notes" name="notes" rows="2">${esc(item.notes ?? '')}</textarea></div>
      <button class="primary" type="submit">${editing ? 'Enregistrer les modifications' : 'Ajouter à ma collection'}</button>
      ${editing ? `<button class="secondary" type="button" id="cancel">Annuler</button>` : ''}
    </form>`;

  const form = document.getElementById('itemform');
  let livePrice = null;
  if (autoPriced) {
    const preview = document.getElementById('pricepreview');
    const fullCard = card ?? (await fetchCard(tcgId).catch(() => null));
    const update = () => {
      livePrice = pickPrice(fullCard?.pricing?.cardmarket, form.variant?.value);
      preview.innerHTML = livePrice
        ? `Prix Cardmarket (${esc(VARIANTS[form.variant?.value] ?? '')}) : <strong>${eur(livePrice.value)}</strong> moyenne des ventes 30 j · ${eur(livePrice.low)} plus bas`
        : 'Pas de prix Cardmarket pour cette variante : ajoute une valeur manuelle depuis la fiche.';
    };
    form.variant?.addEventListener('change', update);
    update();
  }
  document.getElementById('cancel')?.addEventListener('click', () => (location.hash = `#/item/${item.id}`));

  // Scellé : liaison à un produit du catalogue Cardmarket
  let cmId = item.cardmarket_id ?? null;
  let cmPrice = null;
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
      const adj = parseAdjust(f.get('price_adjust'));
      // Colonne ajoutée par le bloc 7 du schéma : envoyée seulement si renseignée ou déjà présente
      if (adj != null || 'price_adjust' in item) row.price_adjust = adj;
      const customImg = parseImageUrl(f.get('image_custom'));
      if (cat === 'scelle') row.cardmarket_id = cmId;
      if (cat === 'gradee') {
        const raw = f.get('tcgplayer_id')?.trim();
        row.tcgplayer_id = parseTcgplayerId(raw);
        if (raw && !row.tcgplayer_id) throw new Error('fiche TCGplayer illisible : colle le numéro ou l\'adresse de la page produit');
        if (!row.image_url || /tcgplayer-cdn/.test(row.image_url)) row.image_url = tcgplayerImage(row.tcgplayer_id);
      }
      if (customImg) row.image_url = customImg;
      const file = f.get('photo');
      if (file && file.size) row.photo_path = await uploadPhoto(file);

      let id = item.id;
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
  const { data: hist, error } = await sb.from('price_history').select('*').eq('item_id', id).order('date');
  if (error) throw error;
  const img = i.image_url ? imgUrl(i.image_url, 'high') : await photoUrl(i.photo_path);
  const photo = i.image_url && i.photo_path ? await photoUrl(i.photo_path) : null;
  const cur = i.current;
  const gain = cur && i.purchase_price != null ? (cur.value - i.purchase_price) * i.quantity : null;

  // Une valeur par jour pour la courbe (le manuel l'emporte le même jour)
  const adjusted = cur && cur.source !== 'manuel' && i.price_adjust != null && Number(i.price_adjust) !== 0;
  const byDay = new Map();
  for (const h of hist) if (!byDay.has(h.date) || h.source === 'manuel') byDay.set(h.date, h.source === 'manuel' ? Number(h.value) : applyAdjust(h.value, i.price_adjust));
  const points = [...byDay].map(([d, v]) => ({ d, v }));
  if (points.length && points[points.length - 1].d !== today()) points.push({ d: today(), v: points[points.length - 1].v });

  app.innerHTML = `
    <div class="stack">
      ${img ? `<img class="big" referrerpolicy="no-referrer" onerror="${photo ? `this.onerror=null;this.src='${esc(photo)}'` : 'this.remove()'}" alt="${esc(i.name)}" src="${esc(img)}">` : ''}
      <div>
        <h2 style="margin:0">${esc(i.name)}</h2>
        <div class="muted">${esc(describe(i))}</div>
      </div>
      <div class="tiles">
        <div class="tile"><div class="label">Valeur unitaire</div><div class="val">${eur(cur?.value)}</div></div>
        <div class="tile"><div class="label">Total (×${i.quantity})</div><div class="val">${cur ? eur(cur.value * i.quantity) : '—'}</div></div>
        <div class="tile"><div class="label">Plus-value</div><div class="val ${gain == null ? '' : gain >= 0 ? 'up' : 'down'}">${gain == null ? '—' : (gain >= 0 ? '+' : '') + eur(gain)}</div></div>
      </div>
      ${cur ? `<p class="muted small">Dernière valeur : ${cur.source === 'manuel' ? 'saisie manuelle' : cur.source === 'psa' ? `prix médian des ventes ${esc(i.grader ?? '')} ${esc(i.grade ?? '')} sur 30 jours${cur.sales ? ` (${cur.sales} ventes)` : ''}, eBay et Fanatics Collect, converti en euros au taux BCE,` : cur.source === 'cardmarket' ? 'prix moyen de vente Cardmarket' : 'moyenne des ventes Cardmarket sur 30 jours'}${adjusted ? ` (${eur(cur.raw_value)}, ajusté de ${fmtAdjust(i.price_adjust)})` : ''} du ${new Date(cur.date + 'T00:00:00').toLocaleDateString('fr-FR')}${cur.avg30 && cur.source !== 'tcgdex' ? ` · moyenne 30 j ${eur(cur.avg30)}` : ''}${cur.low ? ` · plus bas ${eur(cur.low)}` : ''}</p>` : ''}
    </div>
    ${staleNote(i) && cur ? `<div class="notice">Cette valeur a été saisie à la main le ${frDate(cur.date)}. Pense à la mettre à jour ci-dessous.</div>` : ''}
    <div id="cmstats"></div>
    <h2>Évolution de la valeur unitaire</h2>
    <div class="card"><div class="chart" id="chart"></div></div>
    <h2>Ajouter une valeur manuelle</h2>
    <form id="manual" class="card stack">
      <div class="row2">
        <div><label for="m-val">Valeur unitaire (€)</label><input id="m-val" name="value" inputmode="decimal" required></div>
        <div><label for="m-date">Date</label><input id="m-date" name="date" type="date" value="${today()}" required></div>
      </div>
      <button class="secondary" type="submit">Enregistrer cette valeur</button>
    </form>
    <h2>Historique</h2>
    ${hist.length ? `<table class="simple"><thead><tr><th>Date</th><th>Source</th><th class="num">Valeur</th><th></th></tr></thead><tbody>
      ${[...hist].reverse().map((h) => `<tr><td>${new Date(h.date + 'T00:00:00').toLocaleDateString('fr-FR')}</td><td>${SOURCE_LABEL[h.source] ?? h.source}</td><td class="num">${eur(h.value)}</td>
        <td class="num">${h.source === 'manuel' ? `<button class="link" data-del="${h.id}" aria-label="Supprimer cette valeur">✕</button>` : ''}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">Aucune valeur enregistrée.</p>'}
    <h2>Détails</h2>
    <dl class="facts card">
      <dt>Catégorie</dt><dd>${CATEGORIES[i.category]}</dd>
      ${i.language ? `<dt>Langue</dt><dd>${FLAGS[i.language] ?? ''} ${esc(i.language)}</dd>` : ''}
      ${i.condition ? `<dt>État</dt><dd>${esc(i.condition)}</dd>` : ''}
      ${i.purchase_price != null ? `<dt>Prix d'achat</dt><dd>${eur(i.purchase_price)} l'unité${i.purchase_date ? ` le ${new Date(i.purchase_date + 'T00:00:00').toLocaleDateString('fr-FR')}` : ''}</dd>` : ''}
      ${i.tcgdex_id ? `<dt>Référence</dt><dd>${esc(i.tcgdex_id)}</dd>` : ''}
      ${i.tcgplayer_id ? `<dt>Fiche TCGplayer</dt><dd><a href="https://www.tcgplayer.com/product/${Number(i.tcgplayer_id)}" target="_blank" rel="noopener">${Number(i.tcgplayer_id)}</a></dd>` : ''}
      ${i.notes ? `<dt>Notes</dt><dd>${esc(i.notes)}</dd>` : ''}
    </dl>
    ${photo ? `<h2>Ma photo</h2><img class="big" onerror="this.remove()" alt="Photo personnelle" src="${esc(photo)}">` : ''}
    <div class="stack" style="margin-top:20px">
      <button class="secondary" id="edit">Modifier</button>
      <button class="danger" id="delete">Supprimer de ma collection</button>
    </div>`;

  lineChart(document.getElementById('chart'), points, { label: `Valeur de ${i.name}` });
  showCardmarketStats(i);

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
  document.getElementById('edit').addEventListener('click', () => (location.hash = `#/modifier/${id}`));
  document.getElementById('delete').addEventListener('click', async () => {
    if (!confirm(`Supprimer « ${i.name} » et tout son historique ?`)) return;
    if (i.photo_path) await sb.storage.from('photos').remove([i.photo_path]);
    const { error } = await sb.from('items').delete().eq('id', id);
    if (error) return toast('Erreur : ' + error.message);
    invalidate();
    toast('Supprimé');
    location.hash = '#/catalogue';
  });
}

async function viewEdit(id) {
  const items = await loadItems();
  const i = items.find((x) => x.id === id);
  if (!i) { app.innerHTML = '<p>Élément introuvable.</p>'; return; }
  app.innerHTML = `<h2>Modifier</h2><div id="editbody"></div>`;
  await showItemForm(document.getElementById('editbody'), i);
}

// ---------------------------------------------------------------------------
// Import / export
// ---------------------------------------------------------------------------
const CSV_COLUMNS = ['categorie', 'nom', 'tcgdex_id', 'extension', 'numero', 'variante', 'langue', 'etat',
  'gradeur', 'note_grade', 'type_produit', 'quantite', 'prix_achat', 'date_achat', 'valeur', 'notes', 'cardmarket_id', 'tcgplayer_id', 'image', 'ajustement'];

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
    <h2>Importer une liste</h2>
    <div class="card stack">
      <p class="small">Fichier CSV (séparateur « ; » ou « , ») avec une ligne d'en-tête. Colonnes reconnues :</p>
      <p class="small muted">${CSV_COLUMNS.join(' ; ')}</p>
      <p class="small muted">« categorie » vaut carte, gradee ou scelle. Avec un « tcgdex_id » (carte) ou un « cardmarket_id » (scellé), le nom, l'extension et le prix sont complétés automatiquement. « valeur » est une valeur manuelle. « tcgplayer_id » (gradée PSA anglaise ou japonaise) active le prix PSA automatique. « image » : adresse https d'une image, si l'image officielle manque.</p>
      <input type="file" id="csv" accept=".csv,text/csv,text/plain">
      <div id="importlog" class="small"></div>
    </div>
    <h2>Exporter</h2>
    <div class="stack">
      <button class="secondary" id="expcsv">Catalogue avec valeurs actuelles (CSV)</button>
      <button class="secondary" id="expjson">Sauvegarde complète avec l'historique (JSON)</button>
      <button class="secondary" id="tpl">Modèle d'import vide (CSV)</button>
    </div>
    <h2>Compte</h2>
    <p class="muted small">Connecté : ${esc(user.email)}</p>
    <p class="muted small">Version de l'appli : ${APP_VERSION}</p>`;

  document.getElementById('tpl').addEventListener('click', () =>
    download('modele-import.csv', '﻿' + CSV_COLUMNS.join(';') + '\n', 'text/csv'));

  document.getElementById('expcsv').addEventListener('click', async () => {
    const items = await loadItems(true);
    const lines = [[...CSV_COLUMNS, 'valeur_date', 'valeur_source'].join(';')];
    for (const i of items) {
      lines.push([i.category, i.name, i.tcgdex_id, i.set_name, i.card_number, i.variant, i.language, i.condition,
        i.grader, i.grade, i.product_type, i.quantity, i.purchase_price, i.purchase_date, i.current?.value, i.notes,
        i.cardmarket_id, i.tcgplayer_id, isTcgdexImage(i.image_url) || (i.tcgplayer_id && i.image_url === tcgplayerImage(i.tcgplayer_id)) ? '' : i.image_url, i.price_adjust, i.current?.date, i.current?.source].map(csvCell).join(';'));
    }
    download(`collection-${today()}.csv`, '﻿' + lines.join('\n'), 'text/csv');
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
    let ok = 0, skipped = 0;
    const errors = [];
    // Lignes déjà présentes (même référence, langue et variante) : ignorées, pour pouvoir
    // réimporter un fichier après une erreur sans créer de doublons.
    const existing = new Set();
    const remember = (k) => { if (k) { existing.add(k.base); if (k.full) existing.add(k.full); } };
    (await loadItems(true)).forEach((i) => remember(importKeys(i)));
    // Garde l'écran allumé pendant l'import : un écran qui se verrouille coupe le réseau de la page.
    let lock = null;
    try { lock = await navigator.wakeLock?.request('screen'); } catch { /* non disponible : tant pis */ }
    let stopped = null;
    for (const [n, r] of rows.entries()) {
      log.textContent = `Import ${n + 1}/${rows.length}… Garde l'appli ouverte.`;
      const k = importKeys(r);
      if (k && existing.has(k.full ?? k.base)) { skipped++; continue; }
      try {
        const variant = await importRow(r);
        if (k) remember({ base: k.base, full: `${k.base}|${variant ?? ''}` });
        ok++;
      } catch (err) {
        if (isNetErr(err)) { stopped = n + 2; break; }
        errors.push(`Ligne ${n + 2} (${r.nom || r.tcgdex_id || '?'}) : ${err.message ?? err}`);
      }
    }
    lock?.release().catch(() => {});
    if (stopped) errors.unshift(`Connexion perdue à la ligne ${stopped} : import arrêté. Relance le même fichier, appli ouverte et écran allumé : les lignes déjà importées seront ignorées.`);
    invalidate();
    log.innerHTML = `<p><strong>${ok}</strong> ligne(s) importée(s).${skipped ? ` ${skipped} déjà présente(s), ignorée(s).` : ''}</p>${errors.length ? '<p>Tu peux réimporter le même fichier : seules les lignes manquantes seront ajoutées.</p>' : ''}${errors.length ? `<p class="down">${errors.length} erreur(s) :</p><ul>${errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`;
    e.target.value = '';
  });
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
  const base = [cat, ref, String(x.langue ?? x.language ?? 'FR').toUpperCase()].join('|');
  const variant = x.variante ?? x.variant;
  return { base, full: variant ? `${base}|${variant}` : null };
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
    set_name: r.extension || card?.set?.name || product?.set || null,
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
  return row.variant;
}

// ---------------------------------------------------------------------------
// Démarrage
// ---------------------------------------------------------------------------
document.getElementById('logout').addEventListener('click', async () => {
  await sb.auth.signOut();
});

sb.auth.onAuthStateChange((_event, session) => {
  const was = user?.id;
  user = session?.user ?? null;
  if (was === user?.id && _event !== 'INITIAL_SESSION') return;
  invalidate();
  document.getElementById('nav').hidden = !user;
  document.getElementById('logout').hidden = !user;
  // Hors du rappel : appeler Supabase depuis onAuthStateChange peut bloquer la session
  setTimeout(route, 0);
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
