// Notifications sur le téléphone après le relevé quotidien, via ntfy (application gratuite, https://ntfy.sh).
// - Alertes de variation : mêmes règles que le bandeau de l'application (prix.js : ALERT, movesAt).
//   On ne notifie que les nouvelles alertes du jour, pas celles déjà signalées la veille.
// - Liste de souhaits : un souhait qui passe à son prix cible ou en dessous. La colonne wishlist.notified
//   (bloc 10 du schéma) évite de le répéter chaque jour ; elle repasse à faux si le prix remonte.
// - Note des séries (data/series.json) : une extension de ma collection qui change de lettre (S, A, B, C)
//   depuis la version du dépôt au début du relevé ; relancer le relevé le même jour ne répète rien.
// - Prix Cardmarket suspects écartés par le relevé (update-prices.js, fichier prix-suspects.json).
// - Le 1er du mois : cartes gradées dont la valeur, saisie à la main, a plus de 3 mois (ou sans valeur),
//   et un résumé mensuel séparé : valeur de la collection, variation due aux prix sur 30 jours, plus forte hausse et baisse.
// Journaux publics (dépôt public) : jamais de nom ni de montant, seulement des nombres de lignes.
// Le nom du « sujet » ntfy sert de mot de passe : il vient du secret GitHub NTFY_TOPIC, jamais du dépôt public.

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pickPrice, fetchCard, movesAt, isAlert, ALERT, round2 } from '../prix.js';
import { fetchRetry } from './net.js';

const SB_URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const TOPIC = process.env.NTFY_TOPIC;
const SERVER = process.env.NTFY_SERVER || 'https://ntfy.sh';
const APP_URL = 'https://lagiani.github.io/collection-pokemon/';
const DRY = process.env.NTFY_DRY_RUN === '1';
if (!TOPIC && !DRY) {
  console.log('NTFY_TOPIC non défini : pas de notification (ajoute ce secret pour les activer).');
  process.exit(0);
}
if (!SB_URL || !KEY) {
  console.error('SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY doivent être définis.');
  process.exit(1);
}
const headers = { apikey: KEY, 'Content-Type': 'application/json' };
if (!KEY.startsWith('sb_')) headers.Authorization = `Bearer ${KEY}`;

async function selectAll(path) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetchRetry(`${SB_URL}/rest/v1/${path}`, { headers: { ...headers, Range: `${from}-${from + 999}` } });
    if (!res.ok) throw new Error(`${path} : ${res.status} ${await res.text()}`);
    const batch = await res.json();
    rows.push(...batch);
    if (batch.length < 1000) return rows;
  }
}

const eur = (n) => `${Number(n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const pct = (n) => `${n > 0 ? '+' : ''}${n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const lines = [];

// 1. Alertes de variation
const [all, hist] = await Promise.all([
  selectAll('items?select=id,name,language,quantity,price_adjust,sold_date,opened_date,category,grader,grade,tcgdex_id,cardmarket_id&order=created_at'),
  selectAll('price_history?select=item_id,date,value,source&order=id'),
]);
// Scellés ouverts : hors collection, pas d'alerte
const items = all.filter((i) => !i.opened_date);
const alerts = (asOf) => (movesAt(items, hist, asOf, ALERT.days).moves ?? []).filter(isAlert);
const before = new Set(alerts(yesterday).map((m) => m.i.id));
const fresh = alerts(today).filter((m) => !before.has(m.i.id)).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
for (const m of fresh) lines.push(`${m.pct > 0 ? '📈' : '📉'} ${m.i.name} (${m.i.language ?? 'FR'}) : ${pct(m.pct)} en ${ALERT.days} j, ${eur(m.now)}`);
console.log(`Alertes : ${fresh.length} nouvelle(s), ${before.size} déjà signalée(s) hier.`);

// 1 bis. Prix Cardmarket suspects écartés par le relevé (vente isolée) : signalés une seule fois
try {
  for (const x of JSON.parse(fs.readFileSync('prix-suspects.json', 'utf8'))) {
    lines.push(`🧐 Prix ignoré : ${x.name}, vente isolée à ${eur(x.value)} (offre la moins chère ${eur(x.low)}), on garde ${eur(x.kept)}`);
  }
} catch { /* pas de fichier : relevé non lancé ou ancien */ }

// 1 ter. Note des séries : extensions de ma collection qui changent de lettre
try {
  const now = JSON.parse(fs.readFileSync(new URL('../data/series.json', import.meta.url)));
  const was = JSON.parse(execFileSync('git', ['show', `${process.env.GITHUB_SHA || 'HEAD'}:data/series.json`], { encoding: 'utf8', maxBuffer: 64e6 }));
  const before = new Map(was.sets.map((r) => [r.id, r.tier]));
  const ofProduct = new Map();
  for (const r of now.sets) for (const id of [r.booster?.id, r.display?.id, ...(r.products ?? [])]) if (id) ofProduct.set(id, r.id);
  const mine = new Set();
  for (const i of items.filter((x) => !x.sold_date)) {
    if (i.category !== 'scelle' && i.tcgdex_id) mine.add(i.tcgdex_id.slice(0, i.tcgdex_id.lastIndexOf('-')));
    else if (i.category === 'scelle' && i.cardmarket_id) mine.add(ofProduct.get(Number(i.cardmarket_id)));
  }
  const rank = { S: 4, A: 3, B: 2, C: 1 };
  const changed = now.sets.filter((r) => mine.has(r.id) && before.has(r.id) && before.get(r.id) !== r.tier);
  for (const r of changed) lines.push(`${rank[r.tier] > rank[before.get(r.id)] ? '⬆️' : '⬇️'} Note des séries : ${r.name} passe de ${before.get(r.id)} à ${r.tier} (${r.score}/100)`);
  console.log(`Séries : ${changed.length} extension(s) de la collection ont changé de note.`);
} catch (e) {
  console.log(`Note des séries non comparée (${e.message.split('\n')[0]})`);
}

// 2. Liste de souhaits
let wishes = [];
try {
  wishes = await selectAll('wishlist?select=*&order=created_at');
} catch (e) {
  console.log(`Liste de souhaits indisponible (bloc 9 du schéma ?) : ${e.message}`);
}
if (wishes.length) {
  const sealed = new Map(JSON.parse(fs.readFileSync(new URL('../data/scelle.json', import.meta.url))).products.map((p) => [p[0], p[5]]));
  let hasColumn = 'notified' in wishes[0];
  if (!hasColumn) console.log('Colonne wishlist.notified absente (bloc 10 du schéma) : un souhait atteint sera signalé chaque jour.');
  for (const w of wishes) {
    if (w.target_price == null) continue;
    let price = null;
    try {
      if (w.kind === 'scelle') price = sealed.get(w.cardmarket_id) ?? null;
      else if (w.tcgdex_id) price = pickPrice((await fetchCard(w.tcgdex_id)).pricing?.cardmarket, w.variant)?.value ?? null;
    } catch (e) {
      console.log(`Souhait ${w.id} : prix indisponible (${e.message})`);
      continue;
    }
    if (price == null) continue;
    const hit = price <= Number(w.target_price);
    if (hit && !w.notified) lines.push(`🎯 ${w.name} : ${eur(round2(price))}, ta cible ${eur(w.target_price)}`);
    if (hasColumn && hit !== Boolean(w.notified) && !DRY) {
      const res = await fetchRetry(`${SB_URL}/rest/v1/wishlist?id=eq.${encodeURIComponent(w.id)}`, {
        method: 'PATCH', headers: { ...headers, Prefer: 'return=minimal' }, body: JSON.stringify({ notified: hit }),
      });
      if (!res.ok) console.log(`Souhait ${w.id} : état non enregistré (${res.status})`);
    }
  }
}

// 3. Le 1er du mois (ou GRADEES=1) : gradées à réévaluer. Sans prix automatique (PCA, Collect Aura…),
//    leur valeur est saisie à la main et vieillit sans qu'on le voie.
if (today.endsWith('-01') || process.env.GRADEES === '1') {
  const limit = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
  const last = new Map();
  for (const h of hist) { const l = last.get(h.item_id); if (!l || h.date > l.date || (h.date === l.date && h.source === 'manuel')) last.set(h.item_id, h); }
  const old = all.filter((i) => i.category === 'gradee' && !i.sold_date && !i.opened_date)
    .map((i) => ({ i, h: last.get(i.id) }))
    .filter(({ h }) => !h || (h.source === 'manuel' && h.date < limit))
    .sort((a, b) => (a.h?.date ?? '').localeCompare(b.h?.date ?? ''));
  const fr = (d) => d.split('-').reverse().join('/');
  for (const { i, h } of old) lines.push(`🏷️ À réévaluer : ${i.name} ${[i.grader, i.grade].filter(Boolean).join(' ')}${h ? ` (valeur du ${fr(h.date)})` : ' (sans valeur)'}`);
  console.log(`Gradées à réévaluer : ${old.length}.`);
}

// 4. Le 1er du mois (ou RESUME=1) : résumé mensuel, envoyé dans sa propre notification
const monthly = [];
if (today.endsWith('-01') || process.env.RESUME === '1') {
  const owned = items.filter((i) => !i.sold_date);
  const last = new Map();
  const pick = (b, h) => !b || h.date > b.date || (h.date === b.date && (h.source === 'manuel' || b.source !== 'manuel'));
  for (const h of hist) if (h.date <= today && pick(last.get(h.item_id), h)) last.set(h.item_id, h);
  const unitNow = (i) => { const h = last.get(i.id); return h ? (h.source === 'manuel' ? Number(h.value) : round2(Number(h.value) * (1 + (Number(i.price_adjust) || 0) / 100))) : null; };
  const total = owned.reduce((s, i) => s + (unitNow(i) ?? 0) * i.quantity, 0);
  const { ref, moves } = movesAt(owned, hist, today, 30);
  const fr = (d) => d.split('-').reverse().join('/');
  monthly.push(`💰 Valeur de la collection : ${eur(round2(total))}`);
  if (moves?.length) {
    const net = moves.reduce((s, m) => s + m.delta, 0);
    const base = moves.reduce((s, m) => s + m.before * m.i.quantity, 0);
    monthly.push(`${net >= 0 ? '📈' : '📉'} Depuis le ${fr(ref)} : ${net >= 0 ? '+' : ''}${eur(round2(net))} (${pct(base ? (net / base) * 100 : 0)} sur ${moves.length} élément(s) dont le prix a bougé)`);
    const up = moves.filter((m) => m.delta > 0).sort((a, b) => b.delta - a.delta)[0];
    const down = moves.filter((m) => m.delta < 0).sort((a, b) => a.delta - b.delta)[0];
    if (up) monthly.push(`🔼 Plus forte hausse : ${up.i.name} (${up.i.language ?? 'FR'}), +${eur(round2(up.delta))} (${pct(up.pct)})`);
    if (down) monthly.push(`🔽 Plus forte baisse : ${down.i.name} (${down.i.language ?? 'FR'}), ${eur(round2(down.delta))} (${pct(down.pct)})`);
  } else monthly.push('Pas encore 30 jours d\'historique comparable pour la variation.');
  console.log(`Résumé mensuel : ${monthly.length} ligne(s).`);
}

// 5. Envoi : nouveautés du jour (seulement s'il y en a), et résumé mensuel à part
const send = async (title, message, tag) => {
  // Publication JSON (accepte les accents, contrairement aux en-têtes HTTP)
  const res = await fetchRetry(SERVER, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: TOPIC, title, message, click: APP_URL, tags: [tag] }),
  });
  if (!res.ok) {
    console.error(`ntfy : ${res.status} ${await res.text()}`);
    process.exit(1);
  }
};
if (!lines.length && !monthly.length) {
  console.log('Rien à notifier aujourd\'hui.');
  process.exit(0);
}
if (DRY) {
  console.log(`[essai, rien envoyé] ${lines.length} ligne(s) du jour, ${monthly.length} ligne(s) de résumé (contenu non affiché : journaux publics)`);
  process.exit(0);
}
if (monthly.length) {
  const month = new Date(Date.now() - 2 * 864e5).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  await send(`Collection Pokémon : bilan de ${month}`, monthly.join('\n'), 'calendar');
  console.log(`Résumé mensuel envoyé (${monthly.length} ligne(s)).`);
}
if (lines.length) {
  const MAX = 12;
  const message = lines.slice(0, MAX).join('\n') + (lines.length > MAX ? `\n… et ${lines.length - MAX} autre(s) dans l'application` : '');
  await send(`Collection Pokémon : ${lines.length} nouveauté${lines.length > 1 ? 's' : ''}`, message, 'chart_with_upwards_trend');
  console.log(`Notification envoyée (${lines.length} ligne(s)).`);
}
