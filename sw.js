// 離線快取：第一次打開後，沒有網路也能用（新版本上線時會自動更新）
const VERSION = 'sr-v1';
const FILES = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest',
  'js/app.js', 'js/bus.js', 'js/pi.js', 'js/arduino.js', 'js/arduino-worker.js', 'js/esp32.js', 'js/world.js', 'js/hub.js', 'js/charts.js', 'js/icons.js',
  'flows/pi-gateway.json', 'firmware/arduino_light.ino.hex', 'firmware/arduino_light.ino',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'lib/avr8js/index.js'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// 先拿網路上的新版，沒網路再用快取
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok && new URL(e.request.url).origin === location.origin) { const cp = r.clone(); caches.open(VERSION).then(c => c.put(e.request, cp)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
