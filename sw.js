const CACHE_NAME = 'cueflow-v3.0.0';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './styles/tokens.css',
  './styles/base.css',
  './styles/views.css',
  './src/i18n.js',
  './src/utils.js',
  './src/db.js',
  './src/sampleScripts.js',
  './src/fileParser.js',
  './src/voiceFollow.js',
  './src/subtitles.js',
  './src/webmFix.js',
  './src/camera.js',
  './src/pip.js',
  './src/editor.js',
  './src/prompter.js',
  './src/app.js',
  './vendor/mammoth.browser.min.js',
  './vendor/pdf.min.js',
  './vendor/pdf.worker.min.js',
  './vendor/qrcode.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(
        CORE_ASSETS.map((assetUrl) =>
          fetch(new Request(assetUrl, { cache: 'reload' }))
            .then((res) => (res && res.ok ? cache.put(assetUrl, res) : undefined))
        )
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

async function networkFirst(req) {
  try {
    const res = await fetch(req);
    if (res && res.status === 200) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(req, res.clone());
    }
    return res;
  } catch {
    const isNav = req.mode === 'navigate';
    const cached = await caches.match(req, isNav ? { ignoreSearch: true } : undefined);
    if (cached) return cached;
    if (isNav) {
      return (await caches.match('./index.html', { ignoreSearch: true })) ||
             (await caches.match('./', { ignoreSearch: true })) ||
             Response.error();
    }
    return Response.error();
  }
}

async function cacheFirst(req) {
  const cached = await caches.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req);
    if (res && res.status === 200) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(req, res.clone());
    }
    return res;
  } catch {
    return Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isVendor = url.pathname.includes('/vendor/');
  const isIcon = url.pathname.includes('/icons/');
  const isNetworkFirst =
    req.mode === 'navigate' ||
    (!isVendor && !isIcon && (
      url.pathname.endsWith('/') ||
      /\.(html|js|mjs|css)$/i.test(url.pathname)
    ));

  event.respondWith(isNetworkFirst ? networkFirst(req) : cacheFirst(req));
});
