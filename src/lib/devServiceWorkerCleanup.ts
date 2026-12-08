export interface DevServiceWorkerRegistrationLike {
  unregister: () => Promise<boolean> | boolean
}

export interface DevServiceWorkerContainerLike {
  controller?: unknown
  getRegistrations: () => Promise<readonly DevServiceWorkerRegistrationLike[]>
}

export interface DevCacheStorageLike {
  keys: () => Promise<string[]>
  delete: (name: string) => Promise<boolean> | boolean
}

export interface DevSessionStorageLike {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

export interface CleanupDevServiceWorkerOptions {
  enabled: boolean
  serviceWorker?: DevServiceWorkerContainerLike | null
  cacheStorage?: DevCacheStorageLike | null
  sessionStorage?: DevSessionStorageLike | null
  reload?: () => void
}

const DEV_SW_RELOAD_KEY = 'learnloop:dev-sw-cleanup-reload'
const APP_CACHE_PREFIX = 'learnloop-pwa-'

function safeSessionGet(storage: DevSessionStorageLike | null | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function safeSessionSet(storage: DevSessionStorageLike | null | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value)
  } catch {
    // Ignore privacy-mode storage failures; the controller guard still prevents loops.
  }
}

function safeSessionRemove(storage: DevSessionStorageLike | null | undefined, key: string): void {
  try {
    storage?.removeItem(key)
  } catch {
    // Ignore privacy-mode storage failures.
  }
}

/**
 * Development-only guard for a production service worker left behind on localhost.
 * It removes the stale controller and LearnLoop caches before the app boots, then reloads
 * once so the development server is never intercepted by release caching.
 */
export async function cleanupDevServiceWorker(options: CleanupDevServiceWorkerOptions): Promise<boolean> {
  if (!options.enabled || !options.serviceWorker) return false

  const serviceWorker = options.serviceWorker
  const registrations = await serviceWorker.getRegistrations().catch(() => [])
  const hasController = Boolean(serviceWorker.controller)

  try {
    const keys = (await options.cacheStorage?.keys()) ?? []
    await Promise.allSettled(
      keys
        .filter((key) => key.startsWith(APP_CACHE_PREFIX))
        .map((key) => Promise.resolve(options.cacheStorage!.delete(key))),
    )
  } catch {
    // Cache cleanup is best-effort; unregistering the controller is the critical step.
  }

  if (registrations.length === 0 && !hasController) {
    safeSessionRemove(options.sessionStorage, DEV_SW_RELOAD_KEY)
    return false
  }

  await Promise.allSettled(registrations.map((registration) => Promise.resolve(registration.unregister())))

  if (!hasController) {
    safeSessionRemove(options.sessionStorage, DEV_SW_RELOAD_KEY)
    return false
  }

  if (safeSessionGet(options.sessionStorage, DEV_SW_RELOAD_KEY) === '1') {
    safeSessionRemove(options.sessionStorage, DEV_SW_RELOAD_KEY)
    return false
  }

  safeSessionSet(options.sessionStorage, DEV_SW_RELOAD_KEY, '1')
  options.reload?.()
  return true
}
