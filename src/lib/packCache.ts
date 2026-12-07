const DATA_CACHE_PREFIX = 'learnloop-pwa-data-'

let manifestDataStamp: string | null = null
let cacheEpoch = 0
let warnedNoSubtleCrypto = false
const cacheClearListeners = new Set<(file?: string) => void>()

export function assertPackCondition(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message)
}

export function normalizeLineEndingsToLfBytes(bytes: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const out = new Uint8Array(view.length)
  let writeIdx = 0
  for (let i = 0; i < view.length; i++) {
    if (view[i] === 0x0d) {
      let end = i
      while (view[end + 1] === 0x0d) end += 1
      if (view[end + 1] === 0x0a) {
        i = end + 1
        out[writeIdx++] = 0x0a
      } else {
        out.fill(0x0a, writeIdx, writeIdx + end - i + 1)
        writeIdx += end - i + 1
        i = end
      }
    } else {
      out[writeIdx++] = view[i]
    }
  }
  return out.subarray(0, writeIdx)
}

export async function computeShortSha256(bytes: ArrayBuffer | Uint8Array): Promise<string | null> {
  if (!globalThis.crypto?.subtle) {
    if (!warnedNoSubtleCrypto) {
      warnedNoSubtleCrypto = true
      console.warn('[packLoader] crypto.subtle 不可用，已跳过题库 SHA-256 完整性校验')
    }
    return null
  }
  const normalized = normalizeLineEndingsToLfBytes(bytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', normalized)
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  return hex.slice(0, 12)
}

export function getManifestDataStamp(): string | null {
  return manifestDataStamp
}

export function setManifestDataStamp(stamp: string | null): void {
  manifestDataStamp = stamp
}

export function getPackCacheEpoch(): number {
  return cacheEpoch
}

export function registerPackCacheClearer(listener: (file?: string) => void): void {
  cacheClearListeners.add(listener)
}

export function notifyPackCacheCleared(file?: string): void {
  if (!file) {
    cacheEpoch += 1
    manifestDataStamp = null
    warnedNoSubtleCrypto = false
  }
  for (const listener of cacheClearListeners) {
    listener(file)
  }
}

export async function fetchPackBuffer(
  url: string,
  file: string,
  cacheMode?: RequestCache,
  stamp?: string | null,
): Promise<ArrayBuffer> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`加载 ${file} 超时，请检查网络后重试`))
      controller?.abort()
    }, 20_000)
  })
  const download = async () => {
    const useStamp = stamp && globalThis.navigator?.serviceWorker?.controller
    const res = await fetch(url, {
      signal: controller?.signal,
      ...(cacheMode ? { cache: cacheMode } : {}),
      ...(useStamp ? { headers: { 'X-LearnLoop-Data-Stamp': stamp } } : {}),
    })
    if (!res.ok) throw new Error(`无法加载 ${file}（HTTP ${res.status}）`)
    return await res.arrayBuffer()
  }
  try {
    return await Promise.race([download(), deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function readFromDataCache(url: string, stamp: string | null): Promise<ArrayBuffer | null> {
  if (!stamp || typeof caches === 'undefined' || typeof caches.open !== 'function') {
    return null
  }
  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
    return null
  }
  const baseUrl = globalThis.document?.baseURI ?? globalThis.location?.href
  if (!baseUrl) return null
  try {
    const fullUrl = new URL(url, baseUrl).href
    const cache = await caches.open(`${DATA_CACHE_PREFIX}${stamp}`)
    const hit = await cache.match(fullUrl, { ignoreVary: true })
    return hit ? await hit.arrayBuffer() : null
  } catch {
    return null
  }
}

export async function deleteFromDataCache(url: string, stamp: string | null): Promise<void> {
  const baseUrl = globalThis.document?.baseURI ?? globalThis.location?.href
  const fullUrl = baseUrl ? new URL(url, baseUrl).href : url

  const controller = globalThis.navigator?.serviceWorker?.controller
  if (controller) {
    try {
      if (stamp) {
        controller.postMessage({ type: 'EVICT_DATA_CACHE', url: fullUrl, stamp })
      } else if (url === './data/manifest.json') {
        controller.postMessage({ type: 'EVICT_DATA_CACHE', url: fullUrl })
      }
    } catch {
      // Best-effort SW eviction notification.
    }
    return
  }

  if (stamp && typeof caches !== 'undefined' && typeof caches.open === 'function' && baseUrl) {
    try {
      const cache = await caches.open(`${DATA_CACHE_PREFIX}${stamp}`)
      await cache.delete(fullUrl, { ignoreVary: true })
    } catch {
      // Best-effort eviction
    }
  }
}

export async function seedDataCache(
  url: string,
  buffer: ArrayBuffer,
  forceOverwrite: boolean,
  stamp: string | null,
): Promise<void> {
  if (!stamp || typeof caches === 'undefined' || typeof caches.open !== 'function') {
    return
  }
  const baseUrl = globalThis.document?.baseURI ?? globalThis.location?.href
  if (!baseUrl) return
  try {
    const fullUrl = new URL(url, baseUrl).href
    const cache = await caches.open(`${DATA_CACHE_PREFIX}${stamp}`)
    if (!forceOverwrite) {
      const existing = await cache.match(fullUrl, { ignoreVary: true })
      if (existing) return
    }
    await cache.put(
      fullUrl,
      new Response(buffer, {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }),
    )
  } catch {
    // Best-effort SW data cache seeding; never block or fail pack loading
  }
}
