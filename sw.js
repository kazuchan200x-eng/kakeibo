// Service Worker — 圏外でもアプリを開けるよう、アプリのファイルを端末にしまっておく
// アプリのファイルを直したら VERSION を上げる（上げると、各端末に「新しい版があります」と出る）
const VERSION = '2026-12-21.13';
const CACHE = 'kakeibo-' + VERSION;
const DEV = ['localhost', '127.0.0.1'].includes(self.location.hostname);

const FILES = [
  './',
  'index.html',
  'guide.html',
  'css/guide.css',
  'manifest.webmanifest',
  'css/style.css',
  'js/master.js',
  'js/store.js',
  'js/sync.js',
  'js/app.js',
  'js/master-screen.js',
  'js/report-screen.js',
  'js/bank-import.js',
  'js/amazon.js',
  'js/bank-master.js',
  'js/bank-store.js',
  'js/bank-screen.js',
  'js/pwa.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  // 古い版のしまい込みを使わず、必ずサーバーから取り直す
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('kakeibo-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// 画面の「更新する」から呼ばれる
self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return; // 同期（POST）はそのまま通す
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // GAS などほかのサイトはそのまま通す

  // 手元で開発しているときは、直したものがすぐ見えるようサーバーを先に見る（つながらなければしまってあるもの）
  if (DEV) {
    e.respondWith(fetch(req).catch(() => caches.match(req.mode === 'navigate' ? 'index.html' : req, { ignoreSearch: true })));
    return;
  }

  // ページを開くとき: 開こうとしたページ（index.html・guide.html）をしまってある中から出す（圏外でも開ける）
  // アプリの入口（…/kakeibo/ や ?付き）は index.html を出す
  if (req.mode === 'navigate') {
    e.respondWith(
      caches.match(req, { ignoreSearch: true })
        .then((r) => r || (url.pathname.endsWith('/') ? caches.match('index.html') : null))
        .then((r) => r || fetch(req))
        .catch(() => caches.match('index.html')),
    );
    return;
  }
  // そのほかのアプリのファイル: しまってあるものを先に使う
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((r) => r || fetch(req)));
});
