/**
 * Single source of truth for LearnLoop cache names. The build injects these values
 * into public/sw.js so the Service Worker and the app always agree on cache keys.
 */
export const APP_CACHE_PREFIX = 'learnloop-pwa-'
export const DATA_CACHE_PREFIX = `${APP_CACHE_PREFIX}data-`
export const MEDIA_CACHE_PREFIX = `${APP_CACHE_PREFIX}media-`
export const CACHE_STAMP_HEX_LENGTH = 12

export function dataCacheName(dataStamp: string): string {
  return `${DATA_CACHE_PREFIX}${dataStamp}`
}

export function mediaCacheName(mediaStamp: string): string {
  return `${MEDIA_CACHE_PREFIX}${mediaStamp}`
}

export function shellCacheName(buildStamp: string, dataStamp: string): string {
  return `${APP_CACHE_PREFIX}${buildStamp}-${dataStamp}`
}

/** Matches `learnloop-pwa-<12-hex-build-stamp>-<dataStamp>` without regex-escaping dataStamp. */
export function isShellCacheName(name: string, dataStamp: string): boolean {
  const suffix = `-${dataStamp}`
  if (!name.startsWith(APP_CACHE_PREFIX) || !name.endsWith(suffix)) return false
  const buildPart = name.slice(APP_CACHE_PREFIX.length, name.length - suffix.length)
  return buildPart.length === CACHE_STAMP_HEX_LENGTH && /^[a-f0-9]+$/.test(buildPart)
}
