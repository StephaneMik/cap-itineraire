/* L'application s'ouvre hors ligne ; le calcul d'un trajet demande une connexion. */
const PREFIXE = 'cap-itineraire-', CACHE = PREFIXE + 'v17';
const ASSETS = ['./', 'index.html', 'styles.css', 'moteur.js', 'services.js', 'acces.js', 'app.js', 'bornes-france.json', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'vendor/leaflet.js', 'vendor/leaflet.css',
  ...['allego', 'atlante', 'bump', 'driveco', 'electra', 'engie', 'fastned', 'ionity', 'izivia', 'leclerc', 'lidl', 'powerdot', 'tesla', 'zunder'].map(x => `logos/${x}.png`), 'logos/total.jpg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS))); self.skipWaiting(); });
// On ne touche qu'à ses propres copies : d'autres applications partagent la même adresse github.io.
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith(PREFIXE) && x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copie = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copie)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
