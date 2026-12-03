const CACHE_PREFIX = 'learnloop-pwa-'
const CACHE_NAME = 'learnloop-pwa-__BUILD_STAMP__-__DATA_STAMP__'
const DATA_CACHE_NAME = 'learnloop-pwa-data-__DATA_STAMP__'
const MEDIA_CACHE_NAME = 'learnloop-pwa-media-__MEDIA_STAMP__'
const MAX_MEDIA_CACHE_ENTRIES = 200
const NAVIGATE_TIMEOUT_MS = 3500
const MEDIA_PRECACHE_TIMEOUT_MS = 12_000
const MEDIA_PRECACHE_CONCURRENCY = 5
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './theme-init.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
]
const DATA_ASSETS = /*__DATA_ASSETS__*/ []
const DATA_HASHES = /*__DATA_HASHES__*/ {}
const BUILD_ASSETS = /*__BUILD_ASSETS__*/ []
const MEDIA_ASSETS = /*__MEDIA_ASSETS__*/ []
const APP_SHELL_ASSETS = Array.from(new Set([...CORE_ASSETS, ...BUILD_ASSETS]))

let trimMediaCacheInFlight = null
let dataPrecacheInFlight = null
let mediaPrecacheInFlight = null

function offlineResponse(isNavigate = false) {
  if (isNavigate) {
    return new Response(
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LearnLoop 离线提示</title></head><body style="font-family:system-ui,sans-serif;padding:32px;line-height:1.6"><h1>当前处于离线状态</h1><p>离线缓存尚未就绪，请在恢复网络连接后刷新页面。</p></body></html>',
      {
        status: 503,
        statusText: 'Service Unavailable',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
    )
  }
  return new Response('Offline', {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

function isCacheableResponse(res, requestUrl) {
  if (!res || res.status !== 200 || res.type !== 'basic' || res.redirected) return false
  let pathname = ''
  try {
    pathname = new URL(typeof requestUrl === 'string' ? requestUrl : requestUrl?.url).pathname
  } catch {
    pathname = typeof requestUrl === 'string' ? requestUrl : ''
  }
  if (/\.json$/i.test(pathname)) {
    const contentType = res.headers.get('content-type') || ''
    if (!/application\/(?:[^;]+\+)?json/i.test(contentType)) return false
  }
  return true
}

function resolveAssetUrl(asset) {
  try {
    if (self.location && self.location.href) {
      return new URL(asset, self.location.href).href
    }
  } catch {
    // Fall back to raw asset string
  }
  return asset
}

function isImmutableHashedAsset(asset) {
  return typeof asset === 'string' && /^\.\/assets\//.test(asset)
}

async function fetchForPrecache(asset) {
  const assetUrl = resolveAssetUrl(asset)
  const cacheMode = isImmutableHashedAsset(asset) ? 'default' : 'reload'
  const req = new Request(assetUrl, { cache: cacheMode })
  const res = await fetch(req)
  if (!isCacheableResponse(res, assetUrl)) {
    throw new Error(
      `Precache rejected for ${asset}: status=${res ? res.status : 'none'}, type=${res ? res.type : 'none'}, redirected=${Boolean(res && res.redirected)}`,
    )
  }
  return res
}

function fetchWithTimeout(request, timeoutMs) {
  if (typeof AbortController !== 'function') {
    return fetch(request)
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return fetch(request, { signal: controller.signal }).finally(() => {
    clearTimeout(timer)
  })
}

function isDataMediaPath(pathname) {
  try {
    if (self.registration && self.registration.scope) {
      const mediaPrefix = new URL('./data/images/', self.registration.scope).pathname
      return pathname.startsWith(mediaPrefix)
    }
  } catch {
    // Fall back to substring check when scope is unavailable in tests
  }
  return pathname.includes('/data/images/')
}

function isDataPath(pathname) {
  try {
    if (self.registration && self.registration.scope) {
      const dataPrefix = new URL('./data/', self.registration.scope).pathname
      return pathname.startsWith(dataPrefix)
    }
  } catch {
    // Fall back to substring check when scope is unavailable in tests
  }
  return pathname.includes('/data/')
}

function trimMediaCache(cache, maxEntries = MAX_MEDIA_CACHE_ENTRIES) {
  if (trimMediaCacheInFlight) return trimMediaCacheInFlight
  trimMediaCacheInFlight = (async () => {
    const keys = await cache.keys()
    if (keys.length <= maxEntries) return
    const excess = keys.length - maxEntries
    await Promise.all(keys.slice(0, excess).map((req) => cache.delete(req)))
  })().finally(() => {
    trimMediaCacheInFlight = null
  })
  return trimMediaCacheInFlight
}

async function precacheAppShell() {
  const cache = await caches.open(CACHE_NAME)
  await Promise.all(
    APP_SHELL_ASSETS.map(async (asset) => {
      const res = await fetchForPrecache(asset)
      await cache.put(asset, res)
    }),
  )
}

async function precacheDataManifest() {
  const dataCache = await caches.open(DATA_CACHE_NAME)
  const existing = await dataCache.match('./data/manifest.json', { ignoreVary: true })
  if (!existing) {
    try {
      const res = await fetchForPrecache('./data/manifest.json')
      if (await matchesDataHash('./data/manifest.json', res)) await dataCache.put('./data/manifest.json', res)
    } catch {
      // Best-effort manifest precache; packLoader.ts fetches on demand.
    }
  }
}

async function matchesDataHash(asset, response) {
  const expected = DATA_HASHES[asset]
  if (!expected) return true
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.clone().arrayBuffer())
  const normalized = text.replace(/\r+\n/g, '\n').replace(/\r/g, '\n')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized))
  const sha = Array.from(new Uint8Array(digest).slice(0, 6), (b) => b.toString(16).padStart(2, '0')).join('')
  return sha === expected
}

function precacheDataPacks() {
  if (dataPrecacheInFlight) return dataPrecacheInFlight
  dataPrecacheInFlight = (async () => {
    const targets = Array.from(new Set(['./data/manifest.json', ...DATA_ASSETS]))
    const dataCache = await caches.open(DATA_CACHE_NAME)
    const results = await Promise.allSettled(
      targets.map(async (asset) => {
        const existing = await dataCache.match(asset, { ignoreVary: true })
        if (existing && (await matchesDataHash(asset, existing))) return
        const response = await fetchForPrecache(asset)
        if (!(await matchesDataHash(asset, response))) {
          throw new Error(`Precache integrity mismatch for ${asset}`)
        }
        await dataCache.put(asset, response)
      }),
    )
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) throw failed.reason
  })().finally(() => {
    dataPrecacheInFlight = null
  })
  return dataPrecacheInFlight
}

async function getMediaCacheStatus() {
  const cache = await caches.open(MEDIA_CACHE_NAME)
  const keys = new Set((await cache.keys()).map((key) => key.url))
  return {
    cached: MEDIA_ASSETS.filter((asset) => keys.has(resolveAssetUrl(asset))).length,
    total: MEDIA_ASSETS.length,
    caching: Boolean(mediaPrecacheInFlight),
  }
}

function precacheMediaAssets() {
  if (!mediaPrecacheInFlight) {
    mediaPrecacheInFlight = downloadMediaAssets().finally(() => {
      mediaPrecacheInFlight = null
    })
  }
  return mediaPrecacheInFlight
}

async function downloadMediaAssets() {
  if (!Array.isArray(MEDIA_ASSETS) || MEDIA_ASSETS.length === 0) return
  const mediaCache = await caches.open(MEDIA_CACHE_NAME)
  let cursor = 0
  const worker = async () => {
    while (cursor < MEDIA_ASSETS.length) {
      const asset = MEDIA_ASSETS[cursor++]
      const existing = await mediaCache.match(asset, { ignoreVary: true })
      if (existing) continue
      try {
        const assetUrl = resolveAssetUrl(asset)
        const res = await fetchWithTimeout(new Request(assetUrl, { cache: 'reload' }), MEDIA_PRECACHE_TIMEOUT_MS)
        if (!isCacheableResponse(res, assetUrl)) continue
        await mediaCache.put(asset, res)
      } catch {
        // Best-effort media warmup; runtime fetch will retry individual misses.
      }
    }
  }
  const workers = Math.min(MEDIA_PRECACHE_CONCURRENCY, MEDIA_ASSETS.length)
  await Promise.all(Array.from({ length: workers }, () => worker()))
}

function shouldAutoPrecacheMedia() {
  const connection = self.navigator && self.navigator.connection
  const mobileUserAgent =
    typeof self.navigator?.userAgent === 'string' && /Android|iPhone|iPad|iPod|Mobile/i.test(self.navigator.userAgent)

  // When the Network Information API is unavailable, keep mobile first visits light and
  // let images populate on demand. Desktop/unknown environments retain full offline media.
  if (!connection) return !mobileUserAgent
  if (connection.saveData) return false
  if (connection.type === 'cellular' || connection.type === 'none') return false
  if (['slow-2g', '2g', '3g'].includes(connection.effectiveType)) return false
  return true
}

async function maybePrecacheMediaAssets() {
  if (!shouldAutoPrecacheMedia()) return
  await precacheMediaAssets()
}

self.addEventListener('message', (event) => {
  const data = event.data
  if (!data || typeof data !== 'object') return
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  } else if (data.type === 'PREPARE_OFFLINE' && event.ports?.[0]) {
    const port = event.ports[0]
    event.waitUntil(
      precacheDataPacks().then(
        () => port.postMessage({ ready: true }),
        () => port.postMessage({ ready: false }),
      ),
    )
  } else if (data.type === 'AUTO_PRECACHE_MEDIA') {
    const p = maybePrecacheMediaAssets().catch(() => {})
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(p)
    }
  } else if (data.type === 'GET_MEDIA_CACHE_STATUS' || data.type === 'PRECACHE_MEDIA') {
    const port = event.ports?.[0]
    const p = (async () => {
      if (data.type === 'PRECACHE_MEDIA') await precacheMediaAssets()
      if (port) port.postMessage(await getMediaCacheStatus())
    })().catch(() => port?.postMessage(null))
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(p)
    }
  } else if (data.type === 'EVICT_DATA_CACHE' && typeof data.url === 'string' && data.url) {
    const evictPromise = caches
      .open(DATA_CACHE_NAME)
      .then((cache) => cache.delete(data.url, { ignoreVary: true }))
      .catch(() => {})
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(evictPromise)
    }
  }
})

async function hasExistingAppCaches() {
  try {
    const keys = await caches.keys()
    return keys.some((key) => key.startsWith(CACHE_PREFIX))
  } catch {
    return false
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const isReleaseUpgrade = Boolean(self.registration && self.registration.active) || (await hasExistingAppCaches())
      await Promise.all([precacheAppShell(), isReleaseUpgrade ? precacheDataPacks() : precacheDataManifest()])
      // Only skip waiting automatically on first install (no active controller) to prevent
      // tearing manifest/pack versions for already-open tabs during release upgrades.
      if (!self.registration || !self.registration.active) {
        return self.skipWaiting()
      }
    })(),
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
              (k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME && k !== DATA_CACHE_NAME && k !== MEDIA_CACHE_NAME,
            )
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim())
      .then(() => precacheDataPacks().catch(() => {})),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  // Never intercept cross-origin API calls (e.g., api.github.com)
  if (url.origin !== self.location.origin) return

  // Navigation requests: release-atomic cache-first within CACHE_NAME so an active older SW
  // never writes a newer release's HTML into its own cache alongside old DATA_CACHE_NAME.
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache
          .match('./index.html', { ignoreVary: true })
          .then((r) => r || cache.match('./', { ignoreVary: true }))
          .then((cached) => {
            if (cached) {
              return cached
            }
            return fetchWithTimeout(request, NAVIGATE_TIMEOUT_MS)
              .then((res) => {
                if (res.status >= 500) {
                  throw new Error(`Navigation server error: HTTP ${res.status}`)
                }
                return res
              })
              .catch(() => offlineResponse(true))
          }),
      ),
    )
    return
  }

  // Question/option image assets: runtime cache-first in MEDIA_CACHE_NAME so text errata updates
  // never wipe cached images and cold-start install stays fast.
  if (isDataMediaPath(url.pathname)) {
    const forceReload = request.cache === 'reload' || request.cache === 'no-store'
    event.respondWith(
      caches.open(MEDIA_CACHE_NAME).then((cache) =>
        cache.match(request, { ignoreVary: true }).then((cached) => {
          if (cached && !forceReload) {
            return cached
          }
          return fetch(request)
            .then((res) => {
              if (isCacheableResponse(res, request.url)) {
                const clone = res.clone()
                event.waitUntil(cache.put(request, clone).then(() => trimMediaCache(cache)))
              }
              return res
            })
            .catch(() => (forceReload ? offlineResponse() : cached || offlineResponse()))
        }),
      ),
    )
    return
  }

  // Static manifest & question packs: atomic cache-first within DATA_CACHE_NAME so manifest
  // and packs never desynchronize across releases; explicit reload requests bypass cache.
  if (isDataPath(url.pathname)) {
    const forceReload = request.cache === 'reload' || request.cache === 'no-store'
    event.respondWith(
      caches.open(DATA_CACHE_NAME).then((cache) =>
        cache.match(request, { ignoreVary: true }).then((cached) => {
          if (cached && !forceReload) {
            return cached
          }
          return fetch(request)
            .then((res) => {
              if (isCacheableResponse(res, request.url)) {
                const clone = res.clone()
                const asset = './' + url.pathname.slice(new URL('./', self.location.href).pathname.length)
                event.waitUntil(
                  matchesDataHash(asset, clone)
                    .then((matches) => (matches ? cache.put(request, clone) : undefined))
                    .catch(() => {}),
                )
              }
              return res
            })
            .catch(() => (forceReload ? offlineResponse() : cached || offlineResponse()))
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
            if (isCacheableResponse(res, request.url)) {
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
