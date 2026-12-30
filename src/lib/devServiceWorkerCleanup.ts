import { APP_CACHE_PREFIX } from './cacheNames'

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

export interface DevWindowNameLike {
  name?: string
}

export interface CleanupDevServiceWorkerOptions {
  enabled: boolean
  serviceWorker?: DevServiceWorkerContainerLike | null
  cacheStorage?: DevCacheStorageLike | null
  sessionStorage?: DevSessionStorageLike | null
  window?: DevWindowNameLike | null
  reload?: () => void
}

/**
 * 在浏览器禁止站点存储时，访问 sessionStorage 会抛出 SecurityError。
 * 这里统一安全读取，避免开发清理参数求值导致启动白屏。
 */
export function readSessionStorageSafely(): DevSessionStorageLike | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

const DEV_SW_RELOAD_KEY = 'learnloop:dev-sw-cleanup-reload'
const DEV_SW_RELOAD_NAME_TOKEN = 'learnloop-dev-sw-cleanup-reload'

// Fallback markers for privacy modes where sessionStorage throws. Module memory
// catches repeated same-document boot attempts and window.name survives a reload.
const memoryGuardTargets = new WeakSet<object>()
let globalMemoryGuard = false

function hasOwnMemoryGuard(target: object | null): boolean {
  return target ? memoryGuardTargets.has(target) : globalMemoryGuard
}

function setMemoryGuard(target: object | null): void {
  if (target) memoryGuardTargets.add(target)
  else globalMemoryGuard = true
}

function clearMemoryGuard(target: object | null): void {
  if (target) memoryGuardTargets.delete(target)
  else globalMemoryGuard = false
}

function getMemoryGuardTarget(options: CleanupDevServiceWorkerOptions): object | null {
  if (options.sessionStorage && typeof options.sessionStorage === 'object') return options.sessionStorage
  const win = getWindowNameTarget(options)
  return win ?? null
}

function getWindowNameTarget(options: CleanupDevServiceWorkerOptions): DevWindowNameLike | null {
  if (options.window !== undefined) return options.window
  try {
    return typeof window !== 'undefined' ? (window as unknown as DevWindowNameLike) : null
  } catch {
    return null
  }
}

function safeSessionGet(storage: DevSessionStorageLike | null | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function safeSessionSet(storage: DevSessionStorageLike | null | undefined, key: string, value: string): boolean {
  try {
    if (!storage) return false
    storage.setItem(key, value)
    return true
  } catch {
    // Ignore privacy-mode storage failures; window.name / memory guards take over.
    return false
  }
}

function safeSessionRemove(storage: DevSessionStorageLike | null | undefined, key: string): void {
  try {
    storage?.removeItem(key)
  } catch {
    // Ignore privacy-mode storage failures.
  }
}

function hasWindowReloadMarker(win: DevWindowNameLike | null): boolean {
  try {
    if (!win || typeof win.name !== 'string') return false
    return win.name.split(/\s+/).includes(DEV_SW_RELOAD_NAME_TOKEN)
  } catch {
    return false
  }
}

function setWindowReloadMarker(win: DevWindowNameLike | null): boolean {
  try {
    if (!win) return false
    const current = typeof win.name === 'string' ? win.name : ''
    if (current.split(/\s+/).includes(DEV_SW_RELOAD_NAME_TOKEN)) return true
    win.name = current ? `${current} ${DEV_SW_RELOAD_NAME_TOKEN}` : DEV_SW_RELOAD_NAME_TOKEN
    return typeof win.name === 'string' && win.name.split(/\s+/).includes(DEV_SW_RELOAD_NAME_TOKEN)
  } catch {
    return false
  }
}

function clearWindowReloadMarker(win: DevWindowNameLike | null): void {
  try {
    if (!win || typeof win.name !== 'string') return
    win.name = win.name
      .split(/\s+/)
      .filter((token) => token && token !== DEV_SW_RELOAD_NAME_TOKEN)
      .join(' ')
  } catch {
    // Ignore window.name write failures.
  }
}

function clearReloadGuards(options: CleanupDevServiceWorkerOptions): void {
  safeSessionRemove(options.sessionStorage, DEV_SW_RELOAD_KEY)
  clearWindowReloadMarker(getWindowNameTarget(options))
  clearMemoryGuard(getMemoryGuardTarget(options))
}

function markReloadGuards(options: CleanupDevServiceWorkerOptions): void {
  const sessionMarked = safeSessionSet(options.sessionStorage, DEV_SW_RELOAD_KEY, '1')
  const windowMarked = setWindowReloadMarker(getWindowNameTarget(options))
  if (!sessionMarked && !windowMarked) {
    setMemoryGuard(getMemoryGuardTarget(options))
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
    clearReloadGuards(options)
    return false
  }

  await Promise.allSettled(registrations.map((registration) => Promise.resolve(registration.unregister())))

  if (!hasController) {
    clearReloadGuards(options)
    return false
  }

  if (
    safeSessionGet(options.sessionStorage, DEV_SW_RELOAD_KEY) === '1' ||
    hasWindowReloadMarker(getWindowNameTarget(options)) ||
    hasOwnMemoryGuard(getMemoryGuardTarget(options))
  ) {
    clearReloadGuards(options)
    return false
  }

  markReloadGuards(options)
  options.reload?.()
  return true
}
