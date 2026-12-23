import { isSafeRelativeDataPath as isSafeRelativePackPath } from './dataContract.mjs'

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
  if (view.indexOf(0x0d) === -1) {
    return new Uint8Array(view.buffer as ArrayBuffer, view.byteOffset, view.byteLength)
  }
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

async function fetchPackBufferDetailed(
  url: string,
  file: string,
  cacheMode?: RequestCache,
  stamp?: string | null,
): Promise<{ buffer: ArrayBuffer; recoveredFromStampMismatch: boolean }> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`加载 ${file} 超时，请检查网络后重试`))
      controller?.abort()
    }, 20_000)
  })
  const download = async (): Promise<{ buffer: ArrayBuffer; recoveredFromStampMismatch: boolean }> => {
    const useStamp = Boolean(stamp && globalThis.navigator?.serviceWorker?.controller)
    const res = await fetch(url, {
      signal: controller?.signal,
      ...(cacheMode ? { cache: cacheMode } : {}),
      ...(useStamp && stamp ? { headers: { 'X-LearnLoop-Data-Stamp': stamp } } : {}),
    })
    if (res.status === 409 && res.headers.get('X-LearnLoop-Stamp-Mismatch') === '1' && useStamp) {
      const retryRes = await fetch(url, {
        signal: controller?.signal,
        cache: 'default',
      })
      if (!retryRes.ok) throw new Error(`无法加载 ${file}（HTTP ${retryRes.status}）`)
      return { buffer: await retryRes.arrayBuffer(), recoveredFromStampMismatch: true }
    }
    if (!res.ok) throw new Error(`无法加载 ${file}（HTTP ${res.status}）`)
    return { buffer: await res.arrayBuffer(), recoveredFromStampMismatch: false }
  }
  try {
    return await Promise.race([download(), deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function fetchPackBuffer(
  url: string,
  file: string,
  cacheMode?: RequestCache,
  stamp?: string | null,
): Promise<ArrayBuffer> {
  const { buffer } = await fetchPackBufferDetailed(url, file, cacheMode, stamp)
  return buffer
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

export interface LoadVerifiedJsonPackOptions<T> {
  file: string
  invalidPathMessage: string
  expectedSha?: string
  integrityLabel: string
  packLabel: string
  cache: Map<string, T>
  inFlight: Map<string, Promise<T>>
  validate: (parsed: unknown) => T
}

/**
 * Shared cache-first, in-flight-deduplicated, SHA-256-verified JSON loader
 * for subject question packs and companion offline lecture packs.
 */
export async function loadVerifiedJsonPack<T>(opts: LoadVerifiedJsonPackOptions<T>): Promise<T> {
  const { file, invalidPathMessage, expectedSha, integrityLabel, packLabel, cache, inFlight, validate } = opts
  assertPackCondition(isSafeRelativePackPath(file), invalidPathMessage)
  const cached = cache.get(file)
  if (cached) return cached

  const pending = inFlight.get(file)
  if (pending) return pending

  const startEpoch = getPackCacheEpoch()
  const capturedStamp = getManifestDataStamp()
  const promise = (async () => {
    const url = file.startsWith('./') ? file : `./${file}`
    const cachedBuf = await readFromDataCache(url, capturedStamp)
    let buffer: ArrayBuffer
    let recoveredFromStampMismatch = false
    if (cachedBuf) {
      buffer = cachedBuf
    } else {
      const fetched = await fetchPackBufferDetailed(url, file, undefined, capturedStamp)
      buffer = fetched.buffer
      recoveredFromStampMismatch = fetched.recoveredFromStampMismatch
    }
    let reloadedFromNetwork = false
    if (expectedSha) {
      const missingCryptoMessage = `${packLabel}完整性校验失败（${integrityLabel}）：当前环境缺少 Web Crypto 支持，无法完成 SHA-256 校验`
      let actualSha = await computeShortSha256(buffer)
      if (actualSha === null) {
        await deleteFromDataCache(url, capturedStamp)
        throw new Error(missingCryptoMessage)
      }
      if (actualSha !== expectedSha) {
        if (recoveredFromStampMismatch) {
          throw new Error(
            `${packLabel}完整性校验失败（${integrityLabel}）：检测到版本已更新，请刷新页面以同步最新题库（期望 SHA ${expectedSha}，实际 ${actualSha}）`,
          )
        }
        try {
          const fresh = await fetchPackBufferDetailed(url, file, 'reload', capturedStamp)
          const freshSha = await computeShortSha256(fresh.buffer)
          if (fresh.recoveredFromStampMismatch) {
            recoveredFromStampMismatch = true
          }
          if (freshSha && freshSha === expectedSha) {
            buffer = fresh.buffer
            actualSha = freshSha
            reloadedFromNetwork = true
          } else if (freshSha) {
            actualSha = freshSha
          }
        } catch {
          // Keep original SHA mismatch error when offline or reload fails
        }
      }
      if (actualSha !== expectedSha) {
        await deleteFromDataCache(url, capturedStamp)
        throw new Error(`${packLabel}完整性校验失败（${integrityLabel}）：期望 SHA ${expectedSha}，实际 ${actualSha}`)
      }
    }

    let validated: T
    try {
      const rawText = new TextDecoder('utf-8').decode(buffer)
      const parsed: unknown = JSON.parse(rawText)
      validated = validate(parsed)
    } catch (err) {
      await deleteFromDataCache(url, capturedStamp)
      throw err
    }
    if (startEpoch === getPackCacheEpoch()) {
      if (!recoveredFromStampMismatch && !globalThis.navigator?.serviceWorker?.controller) {
        await seedDataCache(url, buffer, reloadedFromNetwork, capturedStamp)
      }
      cache.set(file, validated)
    }
    return validated
  })().finally(() => {
    if (inFlight.get(file) === promise) {
      inFlight.delete(file)
    }
  })

  inFlight.set(file, promise)
  return promise
}
