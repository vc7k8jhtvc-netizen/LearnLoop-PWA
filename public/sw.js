const CACHE_PREFIX = 'learnloop-pwa-'
const CACHE_NAME = 'learnloop-pwa-__BUILD_STAMP__'
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './theme-init.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './data/manifest.json',
  './data/fire_technical.json',
  './data/fire_comprehensive.json',
]
const BUILD_ASSETS = /*__BUILD_ASSETS__*/ []
const PRECACHE_ASSETS = Array.from(new Set([...CORE_ASSETS, ...BUILD_ASSETS]))

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS)).then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  // Never intercept cross-origin API calls (e.g., api.github.com)
  if (url.origin !== self.location.origin) return

  // Navigation requests: network-first, fallback to cached index.html for offline boot
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone()
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', clone))
          }
          return res
        })
        .catch(() => caches.match('./index.html').then((r) => r || caches.match('./'))),
    )
    return
  }

  // Static question packs: stale-while-revalidate for instant offline open + fresh updates
  if (url.pathname.includes('/data/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          const networkPromise = fetch(request)
            .then((res) => {
              if (res.ok) cache.put(request, res.clone())
              return res
            })
            .catch(() => cached)
          return cached || networkPromise
        }),
      ),
    )
    return
  }

  // Build assets & icons: cache-first, populate cache on miss
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached
      return fetch(request).then((res) => {
        if (res.ok) {
          const clone = res.clone()
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone))
        }
        return res
      })
    }),
  )
})
