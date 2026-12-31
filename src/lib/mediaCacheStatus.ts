import { getActiveSwWorker, withSwHiddenSubjectCodes } from './swRegister'

export interface MediaCacheStatus {
  cached: number
  total: number
  caching: boolean
}

async function readMediaCacheStatus(): Promise<MediaCacheStatus | null> {
  if (typeof caches === 'undefined' || typeof document === 'undefined') return null
  const { cacheName, paths } = __OFFLINE_MEDIA__
  try {
    const cache = (await caches.has(cacheName)) ? await caches.open(cacheName) : null
    const cachedUrls = new Set(((await cache?.keys()) ?? []).map(({ url }) => url))
    const cached = paths.filter((path) => cachedUrls.has(new URL(path, document.baseURI).href)).length
    return { cached, total: paths.length, caching: false }
  } catch {
    return null
  }
}

async function queryMediaCache(
  type: 'GET_MEDIA_CACHE_STATUS' | 'PRECACHE_MEDIA',
  hiddenSubjectCodes?: readonly string[],
): Promise<MediaCacheStatus | null> {
  const target = getActiveSwWorker()
  if (!target?.postMessage || typeof MessageChannel !== 'function') return null
  const send = target.postMessage.bind(target)
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    let settled = false
    const finish = (status: MediaCacheStatus | null) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      channel.port1.onmessage = null
      channel.port1.close()
      resolve(status)
    }
    // Explicit downloads can take several batches of image requests on a slow connection.
    const timeout = setTimeout(() => finish(null), type === 'PRECACHE_MEDIA' ? 240_000 : 3_000)
    channel.port1.onmessage = ({ data }) => {
      const valid =
        data &&
        Number.isSafeInteger(data.cached) &&
        Number.isSafeInteger(data.total) &&
        data.cached >= 0 &&
        data.cached <= data.total &&
        typeof data.caching === 'boolean'
      finish(valid ? data : null)
    }
    try {
      send(withSwHiddenSubjectCodes({ type }, hiddenSubjectCodes), [channel.port2])
    } catch {
      channel.port2.close()
      finish(null)
    }
  })
}

export async function getMediaCacheStatus(hiddenSubjectCodes?: readonly string[]): Promise<MediaCacheStatus | null> {
  return (await queryMediaCache('GET_MEDIA_CACHE_STATUS', hiddenSubjectCodes)) ?? readMediaCacheStatus()
}

export const requestMediaPrecache = (hiddenSubjectCodes?: readonly string[]) =>
  queryMediaCache('PRECACHE_MEDIA', hiddenSubjectCodes)
