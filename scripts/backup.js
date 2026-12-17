// Sauvegarde quotidienne chiffrée de la collection (éléments et historique des prix).
// Le dépôt est public : la sauvegarde est chiffrée avec BACKUP_PASSWORD (secret GitHub),
// puis publiée comme « artifact » du relevé, gardé 90 jours. Les photos sont dans un second fichier (voir en bas).
// Format du fichier .pkbk : "PKBK1" | sel (16 o) | IV (12 o) | données chiffrées AES-256-GCM + tag (16 o).
// Données : le JSON de la sauvegarde, compressé en gzip. Clé : PBKDF2-SHA256, 600 000 itérations.
// L'application sait le relire : Données → Restaurer une sauvegarde.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fetchRetry } from './net.js';

const SB_URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const PASSWORD = process.env.BACKUP_PASSWORD;
if (!PASSWORD) {
  console.log('BACKUP_PASSWORD non défini : pas de sauvegarde (ajoute ce secret pour l\'activer).');
  process.exit(0);
}
if (PASSWORD.length < 12) {
  console.error('BACKUP_PASSWORD trop court : 12 caractères au moins.');
  process.exit(1);
}
if (!SB_URL || !KEY) {
  console.error('SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY doivent être définis.');
  process.exit(1);
}
const headers = { apikey: KEY };
if (!KEY.startsWith('sb_')) headers.Authorization = `Bearer ${KEY}`;

async function selectAll(table, order) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetchRetry(`${SB_URL}/rest/v1/${table}?select=*&order=${order}`, { headers: { ...headers, Range: `${from}-${from + 999}` } });
    if (!res.ok) throw new Error(`${table} : ${res.status} ${await res.text()}`);
    const batch = await res.json();
    rows.push(...batch);
    if (batch.length < 1000) return rows;
  }
}

const [items, history] = await Promise.all([selectAll('items', 'created_at'), selectAll('price_history', 'id')]);
// Liste de souhaits : facultative (bloc 9 du schéma), ignorée si la table n'existe pas encore
const wishlist = await selectAll('wishlist', 'created_at').catch(() => null);
const json = JSON.stringify({ exported_at: new Date().toISOString(), items, history, ...(wishlist ? { wishlist } : {}) });

function writeEncrypted(file, text) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(PASSWORD, salt, 600000, 32, 'sha256');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(zlib.gzipSync(text)), cipher.final(), cipher.getAuthTag()]);
  fs.writeFileSync(file, Buffer.concat([Buffer.from('PKBK1'), salt, iv, data]));
}
// Relit le fichier comme le fera la restauration (déchiffrement, décompression, lecture)
function readEncrypted(file) {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 5).toString() !== 'PKBK1') throw new Error('contrôle : en-tête PKBK1 absent');
  const key = crypto.pbkdf2Sync(PASSWORD, buf.subarray(5, 21), 600000, 32, 'sha256');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(21, 33));
  decipher.setAuthTag(buf.subarray(buf.length - 16));
  return JSON.parse(zlib.gunzipSync(Buffer.concat([decipher.update(buf.subarray(33, buf.length - 16)), decipher.final()])).toString());
}

const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'sauvegarde');
fs.mkdirSync(dir, { recursive: true });
const day = new Date().toISOString().slice(0, 10);
const file = path.join(dir, `collection-${day}.pkbk`);
writeEncrypted(file, json);
console.log(`Sauvegarde chiffrée : ${items.length} éléments, ${history.length} prix (${Math.round(fs.statSync(file).size / 1024)} Ko).`);

// Contrôle : le fichier relu doit contenir exactement ce qui vient d'être exporté
const back = readEncrypted(file);
const ids = (rows) => rows.map((r) => r.id).sort().join(',');
if (ids(back.items) !== ids(items) || ids(back.history) !== ids(history) || (wishlist && ids(back.wishlist ?? []) !== ids(wishlist))) {
  throw new Error('contrôle : le contenu relu ne correspond pas à l\'export');
}
console.log(`Contrôle de relecture réussi : ${back.items.length} éléments et ${back.history.length} prix retrouvés après déchiffrement.`);


// Photos prises dans l'application (stockage Supabase « photos ») : fichier chiffré séparé,
// le dimanche ou quand le relevé est lancé à la main (PHOTOS=1), pour limiter la place prise.
if (process.env.PHOTOS === '1' || new Date().getUTCDay() === 0) {
  const paths = [...new Set(items.map((i) => i.photo_path).filter(Boolean))];
  const photos = [], missing = [];
  for (const p of paths) {
    const res = await fetchRetry(`${SB_URL}/storage/v1/object/photos/${p.split('/').map(encodeURIComponent).join('/')}`, { headers });
    if (!res.ok) { missing.push(`${p} (${res.status})`); continue; }
    photos.push({ path: p, type: res.headers.get('content-type') || 'image/jpeg', data: Buffer.from(await res.arrayBuffer()).toString('base64') });
  }
  const pfile = path.join(dir, `photos-${day}.pkbk`);
  writeEncrypted(pfile, JSON.stringify({ exported_at: new Date().toISOString(), photos }));
  const pback = readEncrypted(pfile);
  if (pback.photos.length !== photos.length || pback.photos.some((x, k) => x.data !== photos[k].data)) throw new Error('contrôle des photos : le contenu relu ne correspond pas');
  console.log(`Photos chiffrées : ${photos.length}/${paths.length} (${Math.round(fs.statSync(pfile).size / 1024)} Ko), relecture réussie.`);
  if (missing.length) console.log(`Photos introuvables : ${missing.join(', ')}`);
}
