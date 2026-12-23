/* sw.js — pour que l'app marche en cave, en van et sur scène.
   VERSION doit suivre celle des ?v= dans index.html : c'est ce qui livre
   les mises à jour au groupe. */
const VERSION = '1.11.0';
const CACHE = 'carnet-v' + VERSION;
const COQUILLE = [
  './', './index.html',
  './styles.css?v=' + VERSION, './chords.js?v=' + VERSION, './app.js?v=' + VERSION,
  './views.js?v=' + VERSION, './views2.js?v=' + VERSION, './audio.js?v=' + VERSION,
  './views3.js?v=' + VERSION, './studio.js?v=' + VERSION, './accordeur.js?v=' + VERSION, './conversion.js?v=' + VERSION, './boot.js?v=' + VERSION,
  './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png',
  './icons/maskable-512.png', './icons/apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // { cache: 'reload' } : on va chercher au serveur, jamais dans le cache
      // HTTP du navigateur — sinon on fige une vieille version pour de bon.
      .then((c) => c.addAll(COQUILLE.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      // Le compte github.io héberge d'autres apps sur la même origine : on ne
      // touche QUE nos propres caches, jamais les leurs.
      .then((noms) => Promise.all(
        noms.filter((n) => n.indexOf('carnet-') === 0 && n !== CACHE).map((n) => caches.delete(n))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;

  // La page elle-même : réseau d'abord. C'est elle qui pointe vers la bonne
  // version des scripts, donc elle ne doit jamais être périmée.
  if (req.mode === 'navigate' || req.destination === 'document') {
    e.respondWith(
      fetch(req).then((r) => {
        // Pendant un déploiement, GitHub Pages répond 404 pour tout le site.
        // Servir cette page-là, c'est figer l'app sur « File not found » ; la
        // mettre en cache, c'est l'y figer pour de bon. Dans les deux cas on
        // préfère la coquille déjà en cache : l'app s'ouvre, le temps que le
        // build finisse.
        if (!r.ok) return caches.match('./index.html').then((h) => h || r);
        const copie = r.clone();
        caches.open(CACHE).then((c) => c.put('./index.html', copie));
        return r;
      }).catch(() => caches.match('./index.html').then((h) => h || caches.match('./')))
    );
    return;
  }

  // Le répertoire du groupe bouge : réseau d'abord, cache en secours.
  if (req.url.includes('repertoire.json')) {
    e.respondWith(
      fetch(req).then((r) => {
        // Même garde-fou : une page d'erreur enregistrée ici et le répertoire
        // du groupe devient illisible, y compris hors ligne — c'est du JSON
        // qu'on attend, pas du HTML.
        if (!r.ok) return caches.match(req).then((h) => h || r);
        const copie = r.clone();
        caches.open(CACHE).then((c) => c.put(req, copie));
        return r;
      }).catch(() => caches.match(req))
    );
    return;
  }

  // Le reste porte un ?v= : une URL = une version, le cache peut répondre sec.
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((r) => {
      if (r && r.status === 200) {
        const copie = r.clone();
        caches.open(CACHE).then((c) => c.put(req, copie));
      }
      return r;
    }))
  );
});
