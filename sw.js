/* Resenha Games — service worker (offline)
   Estratégia:
   - Navegação (HTML): network-first → conteúdo fresco após cada PR;
     offline cai pro cache (hub/jogos solo jogáveis sem internet).
   - Estáticos same-origin (chunks de assets, módulos, /api/img):
     stale-while-revalidate → abre rápido, atualiza em segundo plano.
   - NUNCA cacheia: cross-origin (Firebase RTDB, AdSense, fontes),
     POST, nem /api/* além de /api/img. Salas online intactas.
   Ao publicar uma versão nova do site, suba VERSION (ex.: v2-AAAAMMDD):
   o precache antigo é apagado na ativação; o runtime se renova via SWR. */
'use strict';

var VERSION = 'v16-20261222-controle-bluetooth';
var PRECACHE = 'resenha-precache-' + VERSION;
var RUNTIME = 'resenha-runtime';
var RUNTIME_MAX_ENTRIES = 450;

var PRECACHE_URLS = [
  '/',
  '/manifest.webmanifest',
  '/resenha-sw.js',
  '/resenha-ads.js',
  '/resenha-loja.js',
  '/resenha-retention.js',
  '/resenha-share.js',
  '/resenha-vozes-gate.js',
  '/resenha-online.js',
  '/resenha-gamepad.js',
  '/xixi-certeiro/',
  '/boliche-do-boteco/',
  '/corre-pro-bar/',
  '/sinuca-do-boteco/',
  '/domino-do-boteco/',
  '/uno-do-boteco/',
  '/defende-o-boteco/',
  '/privacidade/',
  '/sobre/',
  '/api/img?g=favicon&v=5b20261221',
  '/api/img?g=icon192&v=5b20261221',
  '/api/img?g=icon512&v=5b20261221',
  '/api/img?g=maskable&v=5b20261221'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(PRECACHE).then(function (cache) {
      // Um arquivo falhando não pode derrubar a instalação inteira.
      return Promise.all(PRECACHE_URLS.map(function (url) {
        return cache.add(url).catch(function () { /* segue sem ele */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.map(function (name) {
        if (name !== PRECACHE && name !== RUNTIME) return caches.delete(name);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function trimRuntime(cache) {
  return cache.keys().then(function (keys) {
    if (keys.length <= RUNTIME_MAX_ENTRIES) return;
    var excess = keys.slice(0, keys.length - RUNTIME_MAX_ENTRIES + 50);
    return Promise.all(excess.map(function (req) { return cache.delete(req); }));
  }).catch(function () { /* quota: ignora, navegador gerencia */ });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  // Cross-origin (Firebase, AdSense, Google Fonts): rede direto, sem cache.
  if (url.origin !== self.location.origin) return;
  // /api/* dinâmico nunca cacheia; só /api/img (imagem estática versionada).
  if (url.pathname.indexOf('/api/') === 0 && url.pathname !== '/api/img') return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(PRECACHE).then(function (cache) { cache.put(req, copy); });
        return res;
      }).catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match('/');
        });
      })
    );
    return;
  }

  // Estáticos: stale-while-revalidate.
  event.respondWith(
    caches.match(req).then(function (hit) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(RUNTIME).then(function (cache) {
            return cache.put(req, copy).then(function () { return trimRuntime(cache); });
          }).catch(function () { /* quota cheia: segue sem cachear */ });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || network;
    })
  );
});
