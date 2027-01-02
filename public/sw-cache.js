// LearnLoop Service Worker cache, precache, and integrity helpers (imported by sw.js).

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

// 默认 HTTP 缓存可能命中旧版本题库或题图，校验失败时绕过一次 HTTP 缓存重新拉取。
function buildReloadRequest(request) {
  try {
    return new Request(request.url, { cache: 'reload' })
  } catch {
    return request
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
    try {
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
    } finally {
      trimMediaCacheInFlight = null
      // A caller can reserve space after the loop exits but before this cleanup runs.
      if (pendingMediaTrimReserve > 0 || pendingMediaTrimRepair) {
        void trimMediaCache(cache).catch(() => {})
      }
    }
  })()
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

async function precacheDataManifestStrict() {
  const dataCache = await caches.open(DATA_CACHE_NAME)
  const manifestAsset = './data/manifest.json'
  const existing = await dataCache.match(manifestAsset, { ignoreVary: true })
  if (existing && (await matchesDataHash(manifestAsset, existing))) return
  const res = await fetchForPrecache(manifestAsset)
  if (!(await matchesDataHash(manifestAsset, res))) {
    throw new Error(`Precache integrity mismatch for ${manifestAsset}`)
  }
  const stored = await dataCache.put(manifestAsset, res).then(
    () => true,
    () => false,
  )
  if (!stored) throw new Error(`Precache storage failed for ${manifestAsset}`)
}

async function precacheDataManifest() {
  try {
    await precacheDataManifestStrict()
  } catch {
    // Best-effort manifest precache; packLoader.ts fetches on demand.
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
    const reloadBypass = forceReload || request.cache === 'reload' || request.cache === 'no-store'
    const validate = async (response) => {
      const cacheable = isCacheableResponse(response, request.url)
      if (response.ok && (HAS_DATA_HASHES || DATA_HASHES[asset])) {
        if (!cacheable) return { cacheable, valid: false, error: new Error(`Precache rejected for ${asset}`) }
        if (!(await matchesDataHash(asset, response))) {
          return { cacheable, valid: false, error: new Error(`Precache integrity mismatch for ${asset}`) }
        }
      }
      return { cacheable, valid: true, error: null }
    }
    let response = await fetchWithTimeout(request, PRECACHE_TIMEOUT_MS)
    let check = await validate(response)
    if (response.ok && !check.valid && !reloadBypass) {
      response = await fetchWithTimeout(buildReloadRequest(request), PRECACHE_TIMEOUT_MS)
      check = await validate(response)
    }
    if (response.ok && !check.valid) throw check.error
    const stored = check.cacheable
      ? cache.put(request, response.clone()).then(
          () => true,
          () => false,
        )
      : Promise.resolve(false)
    return { response, cacheable: check.cacheable, stored }
  })()

  if (!forceReload) {
    dataDownloads.set(request.url, download)
    const release = () => dataDownloads.delete(request.url)
    // Keep serving the shared response until Cache Storage can serve subsequent requests.
    download.then(({ stored }) => stored).then(release, release)
  }
  return download
}

async function precacheDataAssets(assets) {
  const targets = Array.from(new Set(assets))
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
}

function precacheDataPacks() {
  if (dataPrecacheInFlight) return dataPrecacheInFlight
  dataPrecacheInFlight = (async () => {
    const targets = Array.from(new Set(['./data/manifest.json', ...VISIBLE_DATA_ASSETS]))
    await precacheDataAssets(targets)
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
      // A waiting/installing release must be able to activate immediately: a long media warmup loop
      // in the active worker starves the new worker's SKIP_WAITING message on large image packs.
      if (self.registration && (self.registration.installing || self.registration.waiting)) return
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

async function maybePrecacheMediaAssets() {
  if (!shouldAutoPrecacheBulkAssets()) return
  await precacheMediaAssets()
}
