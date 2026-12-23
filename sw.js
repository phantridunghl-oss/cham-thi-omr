const APP_VERSION = 'v1.4.1';
const CACHE_NAME = `omr-cache-${APP_VERSION}`;

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/app.js',
  './js/templates.js',
  './js/scoring.js',
  './js/omr-engine.js',
  './js/template-builder.js',
  './js/opencv.js',
  './icons/icon.svg'
];

function isLocalOpenCV(url) {
  return url.origin === self.location.origin && /\/js\/opencv\.js(\?.*)?$/i.test(url.pathname);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        APP_SHELL_ASSETS.map((assetUrl) =>
          cache.add(assetUrl).catch((err) => {
            console.warn('[SW] Không thể precache:', assetUrl, err);
          })
        )
      )
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Cho phép trang web chủ động kích hoạt bản cập nhật khi người dùng bấm vào banner
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isSameOrigin = url.origin === self.location.origin;

  // 1. ./js/opencv.js nội bộ: Cache-First để nạp tức thì kể cả khi tắt Wi-Fi/4G hoàn toàn
  if (isLocalOpenCV(url)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.ok) {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  // 2. Tài nguyên nội bộ HTML/JS/CSS/JSON: Network-First để tự động phát hiện bản mới trên GitHub Pages
  if (isSameOrigin) {
    const isCodeAsset =
      request.mode === 'navigate' ||
      /\.(html|js|css|json)(\?.*)?$/i.test(url.pathname) ||
      url.pathname.endsWith('/');

    if (isCodeAsset) {
      event.respondWith(
        fetch(request)
          .then((response) => {
            if (response && response.ok) {
              const clone = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            }
            return response;
          })
          .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html')))
      );
      return;
    }

    // Tài nguyên tĩnh khác (SVG/icon): Cache-First
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        });
      })
    );
    return;
  }

  // 3. Thư viện CDN bên ngoài (Tailwind, JSZip, Tesseract.js khi dùng OCR): Stale-While-Revalidate
  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((response) => {
          if (response && (response.ok || response.type === 'opaque')) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => cached);

      return cached || fetchPromise;
    })
  );
});
