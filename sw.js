const APP_VERSION = 'v2.34.13';
const CACHE_NAME = 'omr-pure-v2.34.13';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/app.js',
  './js/templates.js',
  './js/scoring.js',
  './js/omr-engine.js',
  './js/grade-client.js',
  './js/builder-tools.js',
  './js/grade-worker.js',
  './css/tailwind.css',
  './js/template-builder.js',
  './js/template-io.js',
  './js/excel-key.js',
  './js/template-autodetect.js',
  './js/offline-voice.js',
  './audio/sprites.json',
  './audio/vi-nu.mp3',
  './audio/vi-nam.mp3',
  './vendor/jspdf.umd.min.js',
  './vendor/pdf.min.js',
  './vendor/pdf.worker.min.js',
  './vendor/docx.umd.js',
  './icons/icon.svg',
  './fonts/be-vietnam-pro-latin-400-normal.woff2',
  './fonts/be-vietnam-pro-vietnamese-400-normal.woff2',
  './fonts/be-vietnam-pro-latin-700-normal.woff2',
  './fonts/be-vietnam-pro-vietnamese-700-normal.woff2',
  './fonts/nunito-latin-400-normal.woff2',
  './fonts/nunito-vietnamese-400-normal.woff2',
  './fonts/nunito-latin-700-normal.woff2',
  './fonts/nunito-vietnamese-700-normal.woff2',
  './fonts/noto-serif-latin-400-normal.woff2',
  './fonts/noto-serif-vietnamese-400-normal.woff2',
  './fonts/noto-serif-latin-700-normal.woff2',
  './fonts/noto-serif-vietnamese-700-normal.woff2'
];

// Thư viện CDN cần cho giao diện và xuất ZIP: phải tải sẵn để chạy được khi mất mạng
const CDN_ASSETS = [
  './vendor/jszip.min.js'
];

self.addEventListener('install', (event) => {
  // Gọi skipWaiting ngay để tự động phá kẹt các bản Service Worker cũ bị đơ trên điện thoại
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all([
        ...APP_SHELL_ASSETS.map((assetUrl) =>
          cache.add(new Request(assetUrl, { cache: 'reload' })).catch((err) => {
            console.warn('[SW] Bỏ qua precache:', assetUrl, err);
          })
        ),
        ...CDN_ASSETS.map((url) =>
          fetch(url, { mode: 'no-cors' })
            .then((res) => cache.put(url, res))
            .catch((err) => console.warn('[SW] Bỏ qua precache CDN:', url, err))
        )
      ])
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('omr-pure-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Chiến lược Network-First cho toàn bộ tài nguyên nội bộ: ưu tiên code mới khi có mạng, mất mạng lấy từ cache
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isSameOrigin = url.origin === self.location.origin;

  if (isSameOrigin) {
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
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

  // CDN phụ trợ (Tailwind, JSZip, Tesseract OCR khi online): Network-First fallback cache
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && (response.ok || response.type === 'opaque')) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
