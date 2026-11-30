const CACHE_PREFIX = 'learnloop-pwa-'
const CACHE_NAME = 'learnloop-pwa-__BUILD_STAMP__'
const DATA_CACHE_NAME = 'learnloop-pwa-data-__DATA_STAMP__'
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
]
const DATA_ASSETS = /*__DATA_ASSETS__*/ []
const BUILD_ASSETS = /*__BUILD_ASSETS__*/ []
const APP_SHELL_ASSETS = Array.from(new Set([...CORE_ASSETS, ...BUILD_ASSETS]))

function offlineResponse() {
  return new Response('Offline', {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

async function precacheDataPacks() {
  if (DATA_ASSETS.length === 0) return
  const dataCache = await caches.open(DATA_CACHE_NAME)
  await Promise.all(
    DATA_ASSETS.map(async (asset) => {
      const existing = await dataCache.match(asset, { ignoreVary: true })
      if (!existing) {
        await dataCache.add(asset)
      }
    }),
  )
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS)),
      precacheDataPacks(),
    ]).then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME && k !== DATA_CACHE_NAME,
            )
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
          if (res.ok && !res.redirected) {
            const clone = res.clone()
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', clone)),
            )
          }
          return res
        })
        .catch(() =>
          caches
            .open(CACHE_NAME)
            .then((cache) =>
              cache
                .match('./index.html', { ignoreVary: true })
                .then((r) => r || cache.match('./', { ignoreVary: true })),
            )
            .then((r) => r || offlineResponse()),
        ),
    )
    return
  }

  // Static manifest & question packs: atomic cache-first within versioned buckets so manifest
  // and packs never desynchronize across releases; explicit reload requests bypass cache.
  if (url.pathname.includes('/data/')) {
    const targetCacheName = url.pathname.endsWith('/manifest.json') ? CACHE_NAME : DATA_CACHE_NAME
    const forceReload = request.cache === 'reload' || request.cache === 'no-store'
    event.respondWith(
      caches.open(targetCacheName).then((cache) =>
        cache.match(request, { ignoreVary: true }).then((cached) => {
          if (cached && !forceReload) {
            return cached
          }
          return fetch(request)
            .then((res) => {
              if (res.ok && !res.redirected) {
                const clone = res.clone()
                event.waitUntil(cache.put(request, clone))
              }
              return res
            })
            .catch(() => cached || offlineResponse())
        }),
      ),
    )
    return
  }

  // Build assets & icons: cache-first scoped to CACHE_NAME, populate cache on miss
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(request, { ignoreVary: true }).then((cached) => {
        if (cached) return cached
        return fetch(request)
          .then((res) => {
            if (res.ok && !res.redirected) {
              const clone = res.clone()
              event.waitUntil(cache.put(request, clone))
            }
            return res
          })
          .catch(() => offlineResponse())
      }),
    ),
  )
})
