// Service worker minimal : rend l'application installable et garde l'interface
// disponible hors ligne (avec la bibliothèque Supabase chargée depuis esm.sh).
// Les données (Supabase, TCGdex) ne sont jamais mises en cache ici : l'application garde sa propre copie.
const CACHE = 'collection-v82';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'chart.js', 'prix.js', 'vendeurs.js', 'config.js', 'icon.svg', 'icon-192.png', 'icon-512.png', 'pokeball.svg', 'intro.svg', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

// Réseau d'abord pour l'interface (pour recevoir les mises à jour), cache en secours.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Bibliothèque Supabase (esm.sh) : réseau d'abord, copie en secours pour démarrer sans réseau
  if (url.hostname === 'esm.sh') {
    e.respondWith(fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request)));
    return;
  }
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    // no-cache : GitHub Pages autorise 10 min de cache navigateur ; on revalide à chaque fois
    // pour ne jamais mélanger d'anciens et de nouveaux fichiers après une mise à jour.
    fetch(e.request.mode === 'navigate' ? new Request(url.href, { cache: 'no-cache' }) : new Request(e.request, { cache: 'no-cache' }))
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
