const SHELL_CACHE = 'voicedrop-shell-v1';
const SHARE_CACHE = 'voicedrop-shared-v1';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/favicon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== SHARE_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Android Web Share Target: capture shared WhatsApp voice note audio file
  if (event.request.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const audioFile = formData.get('audio');
          if (audioFile && typeof audioFile.arrayBuffer === 'function') {
            const cache = await caches.open(SHARE_CACHE);
            const buf = await audioFile.arrayBuffer();
            const headers = new Headers({
              'Content-Type': audioFile.type || 'application/octet-stream',
              'X-VoiceDrop-Filename': encodeURIComponent(audioFile.name || 'whatsapp-voicenote.opus'),
            });
            await cache.put('/shared-audio', new Response(buf, { headers }));
            return Response.redirect('/?shared=1', 303);
          }
        } catch {
          // fall through to home
        }
        return Response.redirect('/', 303);
      })()
    );
    return;
  }

  // Never cache API calls
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // Network-first for HTML/JS/CSS so updates arrive promptly, cache fallback offline
  if (event.request.method === 'GET' && url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(event.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(event.request))
    );
  }
});
