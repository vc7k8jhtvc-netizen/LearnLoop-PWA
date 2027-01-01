const CACHE_PREFIX = /*__CACHE_PREFIX__*/ 'learnloop-pwa-'
const CACHE_NAME = `${CACHE_PREFIX}__BUILD_STAMP__-__DATA_STAMP__`
const DATA_CACHE_NAME = `${CACHE_PREFIX}data-__DATA_STAMP__`
const MEDIA_CACHE_NAME = `${CACHE_PREFIX}media-__MEDIA_STAMP__`
const SW_PREFS_CACHE_NAME = `${CACHE_PREFIX}prefs`
const SW_PREFS_ENTRY = './__learnloop_sw_prefs__'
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
// Injected from src/lib/examFocus.ts at build time (all manifest subjects by default):
// only subjects listed here are auto-precached in the background.
const VISIBLE_SUBJECT_CODES = /*__VISIBLE_SUBJECT_CODES__*/ []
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
const MAX_HIDDEN_SUBJECT_CODES = 64
const SUBJECT_CODE_RE = /^[a-z0-9_]+$/
const DATA_ASSET_SUBJECT_RE = /^\.\/data\/([a-z0-9_]+?)(?:_lectures)?\.json$/i
const MEDIA_ASSET_SUBJECT_RE = /^\.\/data\/images\/([a-z0-9_]+)\//i

function normalizeHiddenSubjectCodes(raw) {
  const hidden = new Set()
  if (!Array.isArray(raw)) return hidden
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const code = value.trim().toLowerCase()
    if (!code || code.length > 64 || !SUBJECT_CODE_RE.test(code)) continue
    hidden.add(code)
    if (hidden.size >= MAX_HIDDEN_SUBJECT_CODES) break
  }
  return hidden
}

function dataAssetSubjectCode(asset) {
  if (typeof asset !== 'string') return null
  const match = DATA_ASSET_SUBJECT_RE.exec(asset)
  return match ? match[1].toLowerCase() : null
}

function mediaAssetSubjectCode(asset) {
  if (typeof asset !== 'string') return null
  const match = MEDIA_ASSET_SUBJECT_RE.exec(asset)
  return match ? match[1].toLowerCase() : null
}

function filterDataAssetsByHidden(assets, hidden) {
  if (!hidden || hidden.size === 0) return assets
  return assets.filter((asset) => {
    const code = dataAssetSubjectCode(asset)
    return !code || !hidden.has(code)
  })
}

function filterMediaAssetsByHidden(assets, hidden) {
  if (!hidden || hidden.size === 0) return assets
  return assets.filter((asset) => {
    const code = mediaAssetSubjectCode(asset)
    return !code || !hidden.has(code)
  })
}

async function readPersistedHiddenSubjectCodes() {
  try {
    if (typeof caches === 'undefined') return new Set()
    if (typeof caches.has === 'function' && !(await caches.has(SW_PREFS_CACHE_NAME))) return new Set()
    const prefsCache = await caches.open(SW_PREFS_CACHE_NAME)
    const response = await prefsCache.match(resolveAssetUrl(SW_PREFS_ENTRY), { ignoreVary: true })
    if (!response) return new Set()
    const payload = await response.json()
    return normalizeHiddenSubjectCodes(payload?.hiddenSubjectCodes)
  } catch {
    return new Set()
  }
}

async function resolveMessageHiddenSubjectCodes(data) {
  if (Array.isArray(data.hiddenSubjectCodes)) return normalizeHiddenSubjectCodes(data.hiddenSubjectCodes)
  return readPersistedHiddenSubjectCodes()
}

let trimMediaCacheInFlight = null
let pendingMediaTrimReserve = 0
let pendingMediaTrimRepair = false
const downloadedBuffers = new WeakMap()
let dataPrecacheInFlight = null
let mediaPrecacheInFlight = null
const hiddenMediaPrecacheInFlight = new Map()
const MAX_PREVIOUS_DATA_CLIENTS = 64
const dataDownloads = new Map()
const previousDataByClient = new Map()

// Injected from src/lib/networkPolicy.ts at build time so app and Service Worker share one policy.
const shouldAutoPrecacheBulkAssets = /*__NETWORK_POLICY_FN__*/ () => true

// Cache/precache helpers live in a sibling classic script sharing this global scope.
importScripts('./sw-cache.js')

function isTrustedMessageEvent(event) {
  try {
    const baseUrl = new URL('./', self.location.href)
    const selfOrigin = self.location.origin || baseUrl.origin
    if (!event) return false
    // Legacy test harnesses and pre-standard embeddings may omit both Web fields;
    // real browser message events always populate origin (and normally source).
    if (event.source === undefined && event.origin === undefined) return true
    if (event.origin !== undefined && event.origin !== selfOrigin) return false
    const source = event.source
    if (!source || typeof source !== 'object' || typeof source.url !== 'string' || !source.url) return false
    const sourceUrl = new URL(source.url)
    if (sourceUrl.origin !== selfOrigin) return false
    return sourceUrl.pathname.startsWith(baseUrl.pathname)
  } catch {
    return false
  }
}

async function precacheDataPacksExcluding(hidden) {
  if (!hidden || hidden.size === 0) return precacheDataPacks()
  const targets = Array.from(
    new Set(['./data/manifest.json', ...filterDataAssetsByHidden(VISIBLE_DATA_ASSETS, hidden)]),
  )
  await precacheDataAssets(targets)
}

async function downloadMediaAssetsList(assets) {
  if (!Array.isArray(assets) || assets.length === 0) return
  const mediaCache = await caches.open(MEDIA_CACHE_NAME)
  let cursor = 0
  const worker = async () => {
    while (cursor < assets.length) {
      // A waiting/installing release must be able to activate immediately: a long media warmup loop
      // in the active worker starves the new worker's SKIP_WAITING message on large image packs.
      if (self.registration && (self.registration.installing || self.registration.waiting)) return
      const asset = assets[cursor++]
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
  const workers = Math.min(MEDIA_PRECACHE_CONCURRENCY, assets.length)
  await Promise.all(Array.from({ length: workers }, () => worker()))
}

function precacheMediaAssetsExcluding(hidden) {
  if (!hidden || hidden.size === 0) return precacheMediaAssets()
  const assets = filterMediaAssetsByHidden(VISIBLE_MEDIA_ASSETS, hidden)
  if (assets.length === 0) return Promise.resolve()
  const key = Array.from(hidden).sort().join(',')
  let inFlight = hiddenMediaPrecacheInFlight.get(key)
  if (!inFlight) {
    inFlight = downloadMediaAssetsList(assets).finally(() => {
      hiddenMediaPrecacheInFlight.delete(key)
    })
    hiddenMediaPrecacheInFlight.set(key, inFlight)
  }
  return inFlight
}

async function maybePrecacheMediaAssetsExcluding(hidden) {
  if (!hidden || hidden.size === 0) return maybePrecacheMediaAssets()
  if (!shouldAutoPrecacheBulkAssets()) return
  await precacheMediaAssetsExcluding(hidden)
}

async function getMediaCacheStatusExcluding(hidden) {
  if (!hidden || hidden.size === 0) return getMediaCacheStatus()
  const assets = filterMediaAssetsByHidden(VISIBLE_MEDIA_ASSETS, hidden)
  const cache = await caches.open(MEDIA_CACHE_NAME)
  const keys = new Set((await cache.keys()).map((key) => key.url))
  return {
    cached: assets.filter((asset) => keys.has(resolveAssetUrl(asset))).length,
    total: assets.length,
    caching: Boolean(mediaPrecacheInFlight) || hiddenMediaPrecacheInFlight.size > 0,
  }
}

self.addEventListener('message', (event) => {
  if (!isTrustedMessageEvent(event)) return
  const data = event.data
  if (!data || typeof data !== 'object') return
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  } else if (data.type === 'PREPARE_OFFLINE' && event.ports?.[0]) {
    const port = event.ports[0]
    const task = (async () => {
      const hidden = await resolveMessageHiddenSubjectCodes(data)
      const deferBulk = Boolean(data.auto) && !shouldAutoPrecacheBulkAssets()
      const dataTask = deferBulk ? precacheDataManifest() : precacheDataPacksExcluding(hidden)
      await Promise.all([precacheAppShell(), dataTask])
      port.postMessage(deferBulk ? { ready: true, dataDeferred: true } : { ready: true })
    })().catch(() => port.postMessage({ ready: false }))
    event.waitUntil(task)
  } else if (data.type === 'AUTO_PRECACHE_MEDIA') {
    const p = (async () => {
      const hidden = await resolveMessageHiddenSubjectCodes(data)
      await maybePrecacheMediaAssetsExcluding(hidden)
    })().catch(() => {})
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(p)
    }
  } else if (data.type === 'GET_MEDIA_CACHE_STATUS' || data.type === 'PRECACHE_MEDIA') {
    const port = event.ports?.[0]
    const p = (async () => {
      const hidden = await resolveMessageHiddenSubjectCodes(data)
      if (data.type === 'PRECACHE_MEDIA') {
        await precacheMediaAssetsExcluding(hidden)
      }
      if (port) {
        port.postMessage(await getMediaCacheStatusExcluding(hidden))
      }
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

async function collectPreviouslyCachedDataAssets(previousDataNames) {
  const assets = new Set()
  for (const prevName of previousDataNames) {
    try {
      const prevCache = await caches.open(prevName)
      for (const req of await prevCache.keys()) {
        const asset = resolveRelativeAsset(new URL(req.url).pathname)
        if (!asset || !DATA_HASHES[asset]) continue
        assets.add(asset)
      }
    } catch {
      // 旧数据缓存不可读时忽略，后续按需下载仍会保证完整性
    }
  }
  return assets
}

async function migrateMatchingDataAssets(previousDataNames, targets) {
  if (targets.size === 0 || previousDataNames.length === 0) return
  const dataCache = await caches.open(DATA_CACHE_NAME)
  for (const prevName of previousDataNames) {
    let prevCache
    let requests
    try {
      prevCache = await caches.open(prevName)
      requests = await prevCache.keys()
    } catch {
      continue
    }
    for (const req of requests) {
      const asset = resolveRelativeAsset(new URL(req.url).pathname)
      if (!asset || !targets.has(asset) || !DATA_HASHES[asset]) continue
      try {
        const existing = await dataCache.match(asset, { ignoreVary: true })
        if (existing && (await matchesDataHash(asset, existing))) continue
        const candidate = await prevCache.match(req, { ignoreVary: true })
        if (candidate && (await matchesDataHash(asset, candidate))) {
          await dataCache.put(asset, candidate.clone())
        }
      } catch {
        // 单条迁移失败不影响后续补下载
      }
    }
  }
}

async function precacheUpgradedDataPacks(existingKeys, hidden = new Set()) {
  const allowBulk = shouldAutoPrecacheBulkAssets()
  const previousShells = getPreviousShellCaches(existingKeys)
  const previousDataNames = previousShells.map(dataCacheForShell).filter((name) => existingKeys.includes(name))
  const previouslyCachedAssets = Array.from(await collectPreviouslyCachedDataAssets(previousDataNames))
  const visibleCachedAssets = filterDataAssetsByHidden(previouslyCachedAssets, hidden)
  const visibleCachedSet = new Set(visibleCachedAssets)
  const hiddenCachedAssets = previouslyCachedAssets.filter((asset) => !visibleCachedSet.has(asset))
  // 移动端/省流量升级不新增预缓存，但必须刷新用户旧版已缓存的可见题库，避免升级后离线打不开。
  const bulkAssets = allowBulk
    ? filterDataAssetsByHidden(VISIBLE_DATA_ASSETS, hidden).filter(
        (asset) => Boolean(DATA_HASHES[asset]) || !HAS_DATA_HASHES,
      )
    : []
  const requiredAssets = new Set([...bulkAssets, ...visibleCachedAssets])
  const migrationTargets = new Set([...requiredAssets, ...hiddenCachedAssets])
  // manifest 刷新失败会中止安装，让旧版本继续激活以保留可用的离线题库。
  await precacheDataManifestStrict()
  if (migrationTargets.size === 0) return
  await migrateMatchingDataAssets(previousDataNames, migrationTargets)
  if (requiredAssets.size === 0) return
  await precacheDataAssets(['./data/manifest.json', ...requiredAssets])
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
      const [hadExistingShellCache, existingKeys, hidden] = await Promise.all([
        hasExistingAppCaches(),
        caches.keys(),
        readPersistedHiddenSubjectCodes(),
      ])
      const isReleaseUpgrade = Boolean(self.registration && self.registration.active) || hadExistingShellCache
      const install = await Promise.allSettled([
        precacheAppShell(),
        isReleaseUpgrade ? precacheUpgradedDataPacks(existingKeys, hidden) : precacheDataManifest(),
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
                k !== SW_PREFS_CACHE_NAME &&
                !previousShellSet.has(k) &&
                !previousDataSet.has(k),
            )
            .map((k) => caches.delete(k)),
        )
      })
      .then(() => self.clients.claim())
      .then(async () => {
        if (!shouldAutoPrecacheBulkAssets()) return
        const hidden = await readPersistedHiddenSubjectCodes()
        await precacheDataPacksExcluding(hidden).catch(() => {})
      }),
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
    const reloadBypass = forceReload || request.cache === 'reload' || request.cache === 'no-store'
    const fetchMediaCandidate = async (candidateRequest) => {
      const res = await fetchWithTimeout(candidateRequest, MEDIA_PRECACHE_TIMEOUT_MS)
      const cacheable = isCacheableResponse(res, request.url)
      const integrityValid = cacheable && (await matchesMediaHash(asset, res))
      return { res, integrityValid }
    }
    event.respondWith(
      caches.open(MEDIA_CACHE_NAME).then(async (cache) => {
        let cached = await cache.match(request, { ignoreVary: true })
        if (cached && !forceReload) {
          if (await matchesMediaHash(asset, cached)) return cached
          await cache.delete(request, { ignoreVary: true })
          cached = undefined
        }
        try {
          let { res, integrityValid } = await fetchMediaCandidate(request)
          if (res.status === 200 && !integrityValid && !reloadBypass) {
            // 默认 HTTP 缓存可能返回旧题图，哈希或 MIME 不符时绕过 HTTP 缓存重取一次。
            ;({ res, integrityValid } = await fetchMediaCandidate(buildReloadRequest(request)))
          }
          if (res.status === 200 && !integrityValid) return offlineResponse()
          if (integrityValid) {
            const clone = res.clone()
            event.waitUntil(saveMediaResponse(cache, request, clone))
          }
          return res
        } catch {
          return forceReload ? offlineResponse() : cached || offlineResponse()
        }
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
        const asset = resolveRelativeAsset(url.pathname)
        const isKnownShellAsset = Boolean(asset && SHELL_HASHES[asset])
        const reloadBypass = request.cache === 'reload' || request.cache === 'no-store'
        const fetchShellCandidate = async (candidateRequest) => {
          const res = await fetchWithTimeout(candidateRequest, PRECACHE_TIMEOUT_MS)
          const cacheable = isCacheableResponse(res, request.url)
          const valid = !res.ok || !isKnownShellAsset || (cacheable && (await matchesShellHash(asset, res)))
          return { res, cacheable, valid }
        }
        try {
          let candidate = await fetchShellCandidate(request)
          if (candidate.res.ok && !candidate.valid && !reloadBypass) {
            // 默认 HTTP 缓存可能返回旧壳资源，校验失败时绕过 HTTP 缓存重取一次。
            candidate = await fetchShellCandidate(buildReloadRequest(request))
          }
          const { res, cacheable, valid } = candidate
          if (!asset) return res
          if (res.ok && isKnownShellAsset && !valid) return offlineResponse()
          if ((!HAS_SHELL_HASHES || isKnownShellAsset) && cacheable) {
            const clone = res.clone()
            event.waitUntil(cache.put(request, clone).catch(() => {}))
          }
          return res
        } catch {
          return offlineResponse()
        }
      }),
    ),
  )
})
