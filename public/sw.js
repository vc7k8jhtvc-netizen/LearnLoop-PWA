const CACHE_PREFIX = 'learnloop-pwa-'
const CACHE_NAME = 'learnloop-pwa-__BUILD_STAMP__-__DATA_STAMP__'
const DATA_CACHE_NAME = 'learnloop-pwa-data-__DATA_STAMP__'
const MEDIA_CACHE_NAME = 'learnloop-pwa-media-__MEDIA_STAMP__'
const MAX_MEDIA_CACHE_ENTRIES = 200
const NAVIGATE_TIMEOUT_MS = 3500
const PRECACHE_TIMEOUT_MS = 20_000
const MEDIA_PRECACHE_TIMEOUT_MS = 12_000
const MEDIA_PRECACHE_CONCURRENCY = 5
const CORE_ASSETS = [
  './',
  './index.html',
  './frame-blocker.css',
  './manifest.webmanifest',
  './theme-init.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/apple-touch-icon.png',
]
// Large/maskable icons remain verified by SHELL_HASHES and are cached on demand at runtime.
const DATA_ASSETS = /*__DATA_ASSETS__*/ []
const DATA_HASHES = /*__DATA_HASHES__*/ {}
const SHELL_HASHES = /*__SHELL_HASHES__*/ {}
const BUILD_ASSETS = /*__BUILD_ASSETS__*/ []
const MEDIA_ASSETS = /*__MEDIA_ASSETS__*/ []
const MEDIA_HASHES = /*__MEDIA_HASHES__*/ {}
const APP_SHELL_ASSETS = Array.from(new Set([...CORE_ASSETS, ...BUILD_ASSETS]))
const HAS_SHELL_HASHES = Object.keys(SHELL_HASHES).length > 0
const HAS_DATA_HASHES = Object.keys(DATA_HASHES).length > 0
// Mirrors src/lib/examFocus.ts: hidden fire subjects keep their data for history/records
// but must never be warmed in the background. Only visible subjects are auto-precached.
const VISIBLE_SUBJECT_CODES = ['other_safety']
function isVisibleDataAsset(asset) {
  if (typeof asset !== 'string') return false
  const match = /^\.\/data\/([a-z0-9_]+?)(?:_lectures)?\.json$/i.exec(asset)
  return Boolean(match && VISIBLE_SUBJECT_CODES.includes(match[1]))
}
function isVisibleMediaAsset(asset) {
  if (typeof asset !== 'string') return false
  const match = /^\.\/data\/images\/([a-z0-9_]+)\//i.exec(asset)
  return Boolean(match && VISIBLE_SUBJECT_CODES.includes(match[1]))
}
const VISIBLE_DATA_ASSETS = DATA_ASSETS.filter(isVisibleDataAsset)
const VISIBLE_MEDIA_ASSETS = MEDIA_ASSETS.filter(isVisibleMediaAsset)

let trimMediaCacheInFlight = null
let pendingMediaTrimReserve = 0
let pendingMediaTrimRepair = false
const downloadedBuffers = new WeakMap()
let dataPrecacheInFlight = null
let mediaPrecacheInFlight = null
const MAX_PREVIOUS_DATA_CLIENTS = 64
const dataDownloads = new Map()
const previousDataByClient = new Map()

function rememberPreviousDataClient(clientId, dataCacheName) {
  if (!clientId) return
  previousDataByClient.delete(clientId)
  while (previousDataByClient.size >= MAX_PREVIOUS_DATA_CLIENTS) {
    const oldestKey = previousDataByClient.keys().next().value
    if (oldestKey === undefined) break
    previousDataByClient.delete(oldestKey)
  }
  previousDataByClient.set(clientId, dataCacheName)
}

function offlineResponse(isNavigate = false, updating = false) {
  if (isNavigate) {
    const title = updating ? 'LearnLoop 正在更新' : 'LearnLoop 离线提示'
    const heading = updating ? '正在更新至最新版本' : '当前处于离线状态'
    const body = updating
      ? '检测到新版本已发布，正在同步更新离线缓存，请稍候片刻后刷新页面。'
      : '离线缓存尚未就绪，请在恢复网络连接后刷新页面。'
    return new Response(
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><h1>${heading}</h1><p>${body}</p></body></html>`,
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

function resolveRelativeAsset(pathname) {
  let basePath = '/'
  try {
    if (self.location && self.location.href) {
      basePath = new URL('./', self.location.href).pathname
    }
  } catch {
    basePath = '/'
  }
  if (typeof pathname !== 'string' || !pathname.startsWith(basePath)) return null
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\\') || decoded.includes('\0') || /(?:^|\/)\.\.(?:\/|$)/.test(decoded)) {
    return null
  }
  if (!decoded.startsWith(basePath)) return null
  const rel = decoded.slice(basePath.length)
  return rel ? './' + rel : './'
}

function isCacheableResponse(res, requestUrl) {
  if (!res || res.status !== 200 || res.type !== 'basic' || res.redirected) return false
  let pathname
  try {
    pathname = new URL(typeof requestUrl === 'string' ? requestUrl : requestUrl?.url).pathname
  } catch {
    pathname = typeof requestUrl === 'string' ? requestUrl : ''
  }
  const contentType = res.headers.get('content-type') || ''
  if (/\.json$/i.test(pathname)) {
    if (!/application\/(?:[^;]+\+)?json/i.test(contentType)) return false
  } else if (/\.webmanifest$/i.test(pathname)) {
    if (!/application\/(?:manifest\+)?json/i.test(contentType)) return false
  } else if (/\.(?:png|jpe?g|webp|gif|svg|avif|ico)$/i.test(pathname)) {
    if (!/^image\//i.test(contentType)) return false
  } else if (/(?:\.html|\/)$/i.test(pathname)) {
    if (!/^text\/html\b/i.test(contentType)) return false
  } else if (/\.css$/i.test(pathname)) {
    if (!/^text\/css\b/i.test(contentType)) return false
  } else if (/\.m?js$/i.test(pathname)) {
    if (!/^(?:text|application)\/(?:x-)?javascript\b/i.test(contentType)) return false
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

function isAppShellCache(name) {
  return (
    name.startsWith(CACHE_PREFIX) &&
    !name.startsWith(`${CACHE_PREFIX}data-`) &&
    !name.startsWith(`${CACHE_PREFIX}media-`) &&
    name.slice(CACHE_PREFIX.length).includes('-')
  )
}

function getPreviousShellCaches(keys) {
  return keys
    .slice()
    .reverse()
    .filter((key) => key !== CACHE_NAME && isAppShellCache(key))
}

function dataCacheForShell(name) {
  return `${CACHE_PREFIX}data-${name.slice(name.lastIndexOf('-') + 1)}`
}

async function matchPreviousBuildAsset(url, request, clientId) {
  const assetPrefix = new URL('./assets/', self.location.href).pathname
  if (!url.pathname.startsWith(assetPrefix) || !/-[\w-]{8}\.[\w.]+$/.test(url.pathname)) return undefined
  const previousShells = getPreviousShellCaches(await caches.keys())
  for (const shellName of previousShells.slice(0, 2)) {
    const cache = await caches.open(shellName)
    const asset = await cache.match(request, { ignoreVary: true })
    if (asset) {
      rememberPreviousDataClient(clientId, dataCacheForShell(shellName))
      return asset
    }
  }
  return undefined
}

async function fetchForPrecache(asset) {
  const assetUrl = resolveAssetUrl(asset)
  const cacheMode = isImmutableHashedAsset(asset) ? 'default' : 'reload'
  const req = new Request(assetUrl, { cache: cacheMode })
  const res = await fetchWithTimeout(req, PRECACHE_TIMEOUT_MS)
  if (!isCacheableResponse(res, assetUrl)) {
    throw new Error(
      `Precache rejected for ${asset}: status=${res ? res.status : 'none'}, type=${res ? res.type : 'none'}, redirected=${Boolean(res && res.redirected)}`,
    )
  }
  return res
}

async function fetchWithTimeout(request, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Offline resource download timed out'))
      controller?.abort()
    }, timeoutMs)
  })
  const download = async () => {
    const response = await fetch(request, { signal: controller?.signal })
    if (response.ok && response.body) {
      const buf = await response.clone().arrayBuffer()
      downloadedBuffers.set(response, buf)
    }
    return response
  }
  try {
    return await Promise.race([download(), deadline])
  } finally {
    clearTimeout(timer)
  }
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

const pinnedMediaUrls = new Set(MEDIA_ASSETS.map(resolveAssetUrl))

function trimMediaCache(cache, reserve = 0, repairQuota = false) {
  pendingMediaTrimReserve += Math.max(0, reserve)
  pendingMediaTrimRepair = pendingMediaTrimRepair || Boolean(repairQuota)
  if (trimMediaCacheInFlight) return trimMediaCacheInFlight
  trimMediaCacheInFlight = (async () => {
    while (pendingMediaTrimReserve > 0 || pendingMediaTrimRepair) {
      const curReserve = pendingMediaTrimReserve
      const curRepair = pendingMediaTrimRepair
      pendingMediaTrimReserve = 0
      pendingMediaTrimRepair = false
      const keys = await cache.keys()
      const removable = keys.filter((request) => !pinnedMediaUrls.has(request.url))
      const budget = Math.max(MAX_MEDIA_CACHE_ENTRIES, pinnedMediaUrls.size)
      const excess = curRepair ? removable.length : Math.max(0, keys.length - budget + curReserve)
      if (excess > 0) {
        await Promise.all(removable.slice(0, excess).map((req) => cache.delete(req)))
      }
    }
  })().finally(() => {
    trimMediaCacheInFlight = null
    pendingMediaTrimReserve = 0
    pendingMediaTrimRepair = false
  })
  return trimMediaCacheInFlight
}

async function saveMediaResponse(cache, request, response) {
  const retryResponse = response.clone()
  let usedRetry = false
  try {
    if (!(await cache.match(request, { ignoreVary: true }))) await trimMediaCache(cache, 1)
    await cache.put(request, response)
  } catch (error) {
    if (error?.name !== 'QuotaExceededError') return
    usedRetry = true
    try {
      await trimMediaCache(cache, 0, true)
      await cache.put(request, retryResponse)
    } catch {
      // Partial downloads remain available and can be retried from settings.
    }
  } finally {
    if (!usedRetry && retryResponse.body && typeof retryResponse.body.cancel === 'function') {
      retryResponse.body.cancel().catch(() => {})
    }
  }
}

async function precacheAppShell() {
  const cache = await caches.open(CACHE_NAME)
  const results = await Promise.allSettled(
    APP_SHELL_ASSETS.map(async (asset) => {
      const existing = await cache.match(asset, { ignoreVary: true })
      if (existing && (await matchesShellHash(asset, existing))) return
      const res = await fetchForPrecache(asset)
      if (!(await matchesShellHash(asset, res))) throw new Error(`App shell integrity mismatch for ${asset}`)
      await cache.put(asset, res)
    }),
  )
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) throw failed.reason
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function readResponseBuffer(response) {
  const cached = downloadedBuffers.get(response)
  if (cached) return cached
  return response.clone().arrayBuffer()
}

async function matchesShellHash(asset, response) {
  const expected = SHELL_HASHES[asset]
  if (!expected) return !HAS_SHELL_HASHES
  return (await sha256Hex(await readResponseBuffer(response))) === expected
}

async function matchesMediaHash(asset, response) {
  const expected = MEDIA_HASHES[asset]
  return Boolean(expected) && (await sha256Hex(await readResponseBuffer(response))) === expected
}

async function precacheDataManifest() {
  const dataCache = await caches.open(DATA_CACHE_NAME)
  const existing = await dataCache.match('./data/manifest.json', { ignoreVary: true })
  if (!existing || !(await matchesDataHash('./data/manifest.json', existing))) {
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
  if (!expected) return !HAS_DATA_HASHES
  const buf = await readResponseBuffer(response)
  const view = new Uint8Array(buf)
  const hasUtf8Bom = view.length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf
  if (!hasUtf8Bom && view.indexOf(0x0d) === -1) {
    return (await sha256Hex(buf)) === expected
  }
  const text = new TextDecoder('utf-8', { ignoreBOM: false }).decode(buf)
  const normalized = text.replace(/\r+\n/g, '\n').replace(/\r/g, '\n')
  return (await sha256Hex(new TextEncoder().encode(normalized))) === expected
}

function fetchDataAsset(cache, request, asset, forceReload = false) {
  const pending = !forceReload && dataDownloads.get(request.url)
  if (pending) return pending

  const download = (async () => {
    if (!asset || (HAS_DATA_HASHES && !DATA_HASHES[asset])) {
      throw new Error(`Precache rejected unknown data asset: ${String(asset)}`)
    }
    const response = await fetchWithTimeout(request, PRECACHE_TIMEOUT_MS)
    const cacheable = isCacheableResponse(response, request.url)
    if (response.ok && (HAS_DATA_HASHES || DATA_HASHES[asset])) {
      if (!cacheable) throw new Error(`Precache rejected for ${asset}`)
      if (!(await matchesDataHash(asset, response))) throw new Error(`Precache integrity mismatch for ${asset}`)
    }
    const stored = cacheable
      ? cache.put(request, response.clone()).then(
          () => true,
          () => false,
        )
      : Promise.resolve(false)
    return { response, cacheable, stored }
  })()

  if (!forceReload) {
    dataDownloads.set(request.url, download)
    const release = () => dataDownloads.delete(request.url)
    // Keep serving the shared response until Cache Storage can serve subsequent requests.
    download.then(({ stored }) => stored).then(release, release)
  }
  return download
}

function precacheDataPacks() {
  if (dataPrecacheInFlight) return dataPrecacheInFlight
  dataPrecacheInFlight = (async () => {
    const targets = Array.from(new Set(['./data/manifest.json', ...VISIBLE_DATA_ASSETS]))
    const dataCache = await caches.open(DATA_CACHE_NAME)
    const results = await Promise.allSettled(
      targets.map(async (asset) => {
        const existing = await dataCache.match(asset, { ignoreVary: true })
        if (existing && (await matchesDataHash(asset, existing))) return
        const request = new Request(resolveAssetUrl(asset), { cache: 'reload' })
        const { cacheable, stored } = await fetchDataAsset(dataCache, request, asset)
        if (!cacheable) throw new Error(`Precache rejected for ${asset}`)
        if (!(await stored)) throw new Error(`Precache storage failed for ${asset}`)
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
    cached: VISIBLE_MEDIA_ASSETS.filter((asset) => keys.has(resolveAssetUrl(asset))).length,
    total: VISIBLE_MEDIA_ASSETS.length,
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
  if (!Array.isArray(VISIBLE_MEDIA_ASSETS) || VISIBLE_MEDIA_ASSETS.length === 0) return
  const mediaCache = await caches.open(MEDIA_CACHE_NAME)
  let cursor = 0
  const worker = async () => {
    while (cursor < VISIBLE_MEDIA_ASSETS.length) {
      const asset = VISIBLE_MEDIA_ASSETS[cursor++]
      const existing = await mediaCache.match(asset, { ignoreVary: true })
      if (existing && (await matchesMediaHash(asset, existing))) continue
      if (existing) await mediaCache.delete(asset, { ignoreVary: true })
      if (!MEDIA_HASHES[asset]) continue
      try {
        const assetUrl = resolveAssetUrl(asset)
        const res = await fetchWithTimeout(new Request(assetUrl, { cache: 'reload' }), MEDIA_PRECACHE_TIMEOUT_MS)
        if (!isCacheableResponse(res, assetUrl) || !(await matchesMediaHash(asset, res))) continue
        await saveMediaResponse(mediaCache, asset, res)
      } catch {
        // Best-effort media warmup; runtime fetch will retry individual misses.
      }
    }
  }
  const workers = Math.min(MEDIA_PRECACHE_CONCURRENCY, VISIBLE_MEDIA_ASSETS.length)
  await Promise.all(Array.from({ length: workers }, () => worker()))
}

function shouldAutoPrecacheBulkAssets() {
  const connection = self.navigator && self.navigator.connection
  const mobileUserAgent =
    typeof self.navigator?.userAgent === 'string' && /Android|iPhone|iPad|iPod|Mobile/i.test(self.navigator.userAgent)

  // When the Network Information API is unavailable, keep mobile first visits light and
  // let data/media populate on demand. Desktop/unknown environments retain full offline warmup.
  if (!connection) return !mobileUserAgent
  if (connection.saveData) return false
  if (connection.type === 'cellular' || connection.type === 'none') return false
  if (['slow-2g', '2g', '3g'].includes(connection.effectiveType)) return false
  return true
}

async function maybePrecacheMediaAssets() {
  if (!shouldAutoPrecacheBulkAssets()) return
  await precacheMediaAssets()
}

self.addEventListener('message', (event) => {
  const data = event.data
  if (!data || typeof data !== 'object') return
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  } else if (data.type === 'PREPARE_OFFLINE' && event.ports?.[0]) {
    const port = event.ports[0]
    const deferBulk = Boolean(data.auto) && !shouldAutoPrecacheBulkAssets()
    event.waitUntil(
      Promise.all([precacheAppShell(), deferBulk ? precacheDataManifest() : precacheDataPacks()]).then(
        () => port.postMessage(deferBulk ? { ready: true, dataDeferred: true } : { ready: true }),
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
  } else if (
    data.type === 'EVICT_DATA_CACHE' &&
    ((data.stamp && DATA_CACHE_NAME === `${CACHE_PREFIX}data-${data.stamp}`) ||
      (!data.stamp && typeof data.url === 'string'))
  ) {
    const evictPromise = (async () => {
      const url = new URL(data.url, self.location.href)
      const base = new URL('./', self.location.href)
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || !isDataPath(url.pathname)) return
      const asset = resolveRelativeAsset(url.pathname)
      if (!asset) return
      if (!data.stamp && asset !== './data/manifest.json') return
      const cache = await caches.open(DATA_CACHE_NAME)
      const cached = await cache.match(url.href, { ignoreVary: true })
      if (cached && (!DATA_HASHES[asset] || !(await matchesDataHash(asset, cached)))) {
        await cache.delete(url.href, { ignoreVary: true })
      }
    })().catch(() => {})
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(evictPromise)
    }
  }
})

async function hasExistingAppCaches() {
  try {
    const keys = await caches.keys()
    for (const key of keys.filter(isAppShellCache)) {
      const cache = await caches.open(key)
      if (await cache.match('./index.html', { ignoreVary: true })) return true
    }
    return false
  } catch {
    return false
  }
}

async function precacheUpgradedDataPacks(existingKeys) {
  if (shouldAutoPrecacheBulkAssets()) {
    return precacheDataPacks()
  }
  // Upgrades on cellular/Save-Data must not bypass the automatic bulk gate.
  // Cache only the manifest and migrate unchanged hashed packs from disk-free
  // previous cache entries instead of re-downloading anything.
  await precacheDataManifest()
  const previousShells = getPreviousShellCaches(existingKeys)
  const previousDataNames = previousShells.map(dataCacheForShell).filter((name) => existingKeys.includes(name))
  if (previousDataNames.length === 0) return
  const dataCache = await caches.open(DATA_CACHE_NAME)
  const validAssets = new Set(VISIBLE_DATA_ASSETS.filter((asset) => Boolean(DATA_HASHES[asset])))
  if (validAssets.size === 0) return
  for (const prevName of previousDataNames) {
    try {
      const prevCache = await caches.open(prevName)
      for (const req of await prevCache.keys()) {
        const asset = resolveRelativeAsset(new URL(req.url).pathname)
        if (!asset || !validAssets.has(asset)) continue
        const existing = await dataCache.match(asset, { ignoreVary: true })
        if (existing && (await matchesDataHash(asset, existing))) continue
        const candidate = await prevCache.match(req, { ignoreVary: true })
        if (candidate && (await matchesDataHash(asset, candidate))) {
          await dataCache.put(asset, candidate.clone())
        }
      }
    } catch {
      // Best-effort migration per previous data bucket
    }
  }
}

async function migrateMatchingMediaAssets(oldMediaKeys) {
  if (!oldMediaKeys.length || !Array.isArray(MEDIA_ASSETS) || MEDIA_ASSETS.length === 0) return
  try {
    const destCache = await caches.open(MEDIA_CACHE_NAME)
    const validAssets = new Set(MEDIA_ASSETS.filter((asset) => Boolean(MEDIA_HASHES[asset])))
    for (const oldKey of oldMediaKeys) {
      try {
        const oldCache = await caches.open(oldKey)
        const requests = await oldCache.keys()
        for (const req of requests) {
          const asset = resolveRelativeAsset(new URL(req.url).pathname)
          if (!asset || !validAssets.has(asset)) continue
          const existing = await destCache.match(asset, { ignoreVary: true })
          if (existing && (await matchesMediaHash(asset, existing))) continue
          const candidate = await oldCache.match(req, { ignoreVary: true })
          if (candidate && (await matchesMediaHash(asset, candidate))) {
            await destCache.put(req, candidate.clone())
          }
        }
      } catch {
        // Best-effort migration per old media bucket
      }
    }
  } catch {
    // Best-effort media migration; runtime fetch repopulates misses
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const hadExistingShellCache = await hasExistingAppCaches()
      const isReleaseUpgrade = Boolean(self.registration && self.registration.active) || hadExistingShellCache
      const existingKeys = await caches.keys()
      const install = await Promise.allSettled([
        precacheAppShell(),
        isReleaseUpgrade ? precacheUpgradedDataPacks(existingKeys) : precacheDataManifest(),
      ])
      const failure = install.find((result) => result.status === 'rejected')
      if (failure) {
        await Promise.allSettled(
          [CACHE_NAME, DATA_CACHE_NAME].filter((key) => !existingKeys.includes(key)).map((key) => caches.delete(key)),
        )
        throw failure.reason
      }
      // Only skip waiting automatically on first install (no active controller) to prevent
      // tearing manifest/pack versions for already-open tabs during release upgrades.
      if (!self.registration || (!self.registration.active && !hadExistingShellCache)) {
        return self.skipWaiting()
      }
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then(async (keys) => {
        // A tab may have received the old HTML immediately before this activation.
        // Keep two releases for old tabs whose update reload is deferred while practicing.
        // This also retains the old data bucket for data-only releases with identical JS.
        const previousShells = getPreviousShellCaches(keys).slice(0, 2)
        const previousShellSet = new Set(previousShells)
        const previousDataSet = new Set(previousShells.map(dataCacheForShell))
        const oldMediaKeys = keys.filter((k) => k.startsWith(`${CACHE_PREFIX}media-`) && k !== MEDIA_CACHE_NAME)
        await migrateMatchingMediaAssets(oldMediaKeys)
        return Promise.all(
          keys
            .filter(
              (k) =>
                k.startsWith(CACHE_PREFIX) &&
                k !== CACHE_NAME &&
                k !== DATA_CACHE_NAME &&
                k !== MEDIA_CACHE_NAME &&
                !previousShellSet.has(k) &&
                !previousDataSet.has(k),
            )
            .map((k) => caches.delete(k)),
        )
      })
      .then(() => self.clients.claim())
      .then(() => (shouldAutoPrecacheBulkAssets() ? precacheDataPacks().catch(() => {}) : undefined)),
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
    if (event.clientId) previousDataByClient.delete(event.clientId)
    if (event.resultingClientId) previousDataByClient.delete(event.resultingClientId)
    event.respondWith(
      (async () => {
        let cache
        try {
          cache = await caches.open(CACHE_NAME)
          const cached =
            (await cache.match('./index.html', { ignoreVary: true })) || (await cache.match('./', { ignoreVary: true }))
          if (cached) return cached
        } catch {
          // A storage error can still leave the network path available.
        }
        try {
          const response = await fetchWithTimeout(request, NAVIGATE_TIMEOUT_MS)
          if (response.status >= 500) return offlineResponse(true)
          if (isCacheableResponse(response, request.url)) {
            if (!(await matchesShellHash('./index.html', response))) {
              if (self.registration) {
                const recoverUpdate = (async () => {
                  const postSkipWaiting = (worker) => {
                    if (worker && typeof worker.postMessage === 'function') {
                      worker.postMessage({ type: 'SKIP_WAITING' })
                    }
                  }
                  if (typeof self.registration.update === 'function') {
                    await self.registration.update()
                  }
                  if (self.registration.waiting) {
                    postSkipWaiting(self.registration.waiting)
                  } else if (self.registration.installing) {
                    const installing = self.registration.installing
                    if (typeof installing.addEventListener === 'function') {
                      installing.addEventListener('statechange', () => {
                        if (installing.state === 'installed') {
                          postSkipWaiting(self.registration.waiting || installing)
                        }
                      })
                    }
                  }
                })().catch(() => {})
                if (typeof event.waitUntil === 'function') event.waitUntil(recoverUpdate)
              }
              return offlineResponse(true, true)
            }
            if (cache) {
              const copy = response.clone()
              event.waitUntil(
                cache
                  .put('./index.html', copy)
                  .then(precacheAppShell)
                  .catch(() => {}),
              )
            }
          }
          return response
        } catch {
          return offlineResponse(true)
        }
      })(),
    )
    return
  }

  // Question/option image assets: runtime cache-first in MEDIA_CACHE_NAME so text errata updates
  // never wipe cached images and cold-start install stays fast.
  if (isDataMediaPath(url.pathname)) {
    const forceReload = request.cache === 'reload' || request.cache === 'no-store'
    const asset = resolveRelativeAsset(url.pathname)
    if (!asset) {
      event.respondWith(Promise.resolve(offlineResponse()))
      return
    }
    if (!MEDIA_HASHES[asset]) {
      // Removed/unknown image path requested by an already-open older page:
      // prefer the network while online, and only fall back to cache/503 offline.
      event.respondWith(
        (async () => {
          try {
            return await fetchWithTimeout(request, MEDIA_PRECACHE_TIMEOUT_MS)
          } catch {
            try {
              const cached = await caches.match(request, { ignoreVary: true })
              if (cached) return cached
            } catch {
              // Fall through to offline placeholder
            }
            return offlineResponse()
          }
        })(),
      )
      return
    }
    event.respondWith(
      caches.open(MEDIA_CACHE_NAME).then(async (cache) => {
        let cached = await cache.match(request, { ignoreVary: true })
        if (cached && !forceReload) {
          if (await matchesMediaHash(asset, cached)) return cached
          await cache.delete(request, { ignoreVary: true })
          cached = undefined
        }
        return fetchWithTimeout(request, MEDIA_PRECACHE_TIMEOUT_MS)
          .then(async (res) => {
            const cacheable = isCacheableResponse(res, request.url)
            const integrityValid = cacheable && (await matchesMediaHash(asset, res))
            if (res.status === 200 && !integrityValid) return offlineResponse()
            if (integrityValid) {
              const clone = res.clone()
              event.waitUntil(saveMediaResponse(cache, request, clone))
            }
            return res
          })
          .catch(() => (forceReload ? offlineResponse() : cached || offlineResponse()))
      }),
    )
    return
  }

  // Static manifest & question packs: atomic cache-first within DATA_CACHE_NAME so manifest
  // and packs never desynchronize across releases; explicit reload requests bypass cache.
  if (isDataPath(url.pathname)) {
    const requestedStamp = request.headers?.get?.('X-LearnLoop-Data-Stamp')
    const previousData = requestedStamp
      ? `${CACHE_PREFIX}data-${requestedStamp}`
      : previousDataByClient.get(event.clientId)
    if (previousData && previousData !== DATA_CACHE_NAME) {
      const stampMismatchResponse = () => {
        if (event.clientId) previousDataByClient.delete(event.clientId)
        return new Response('Data stamp mismatch', {
          status: 409,
          statusText: 'Conflict',
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-LearnLoop-Stamp-Mismatch': '1',
          },
        })
      }
      event.respondWith(
        caches.keys().then(async (keys) => {
          if (!keys.includes(previousData)) {
            return requestedStamp ? stampMismatchResponse() : offlineResponse()
          }
          const cache = await caches.open(previousData)
          return (
            (await cache.match(request, { ignoreVary: true })) ||
            (requestedStamp ? stampMismatchResponse() : offlineResponse())
          )
        }),
      )
      return
    }
    const asset = resolveRelativeAsset(url.pathname)
    if (!asset || (HAS_DATA_HASHES && !DATA_HASHES[asset])) {
      event.respondWith(Promise.resolve(offlineResponse()))
      return
    }
    const forceReload = request.cache === 'reload' || request.cache === 'no-store'
    event.respondWith(
      caches.open(DATA_CACHE_NAME).then((cache) =>
        cache.match(request, { ignoreVary: true }).then((cached) => {
          if (cached && !forceReload) {
            return cached
          }
          return fetchDataAsset(cache, request, asset, forceReload)
            .then(({ response, stored }) => {
              event.waitUntil(stored)
              return response.clone()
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
      cache.match(request, { ignoreVary: true }).then(async (cached) => {
        if (cached) return cached
        const previous = await matchPreviousBuildAsset(url, request, event.clientId)
        if (previous) return previous
        return fetchWithTimeout(request, PRECACHE_TIMEOUT_MS)
          .then(async (res) => {
            const asset = resolveRelativeAsset(url.pathname)
            if (!asset) return res
            const isKnownShellAsset = Boolean(SHELL_HASHES[asset])
            if (
              res.ok &&
              isKnownShellAsset &&
              (!isCacheableResponse(res, request.url) || !(await matchesShellHash(asset, res)))
            ) {
              return offlineResponse()
            }
            if ((!HAS_SHELL_HASHES || isKnownShellAsset) && isCacheableResponse(res, request.url)) {
              const clone = res.clone()
              event.waitUntil(cache.put(request, clone).catch(() => {}))
            }
            return res
          })
          .catch(() => offlineResponse())
      }),
    ),
  )
})
