import { APP_CACHE_PREFIX } from './cacheNames'
import { hasOfflineData } from './swOfflineProbe'

export type SwStatus =
  | { state: 'idle' }
  | { state: 'preparing' }
  | { state: 'unsupported'; reason: string }
  | { state: 'registered'; updateError?: string; dataDeferred?: boolean }
  | { state: 'update_available' }
  | { state: 'failed'; reason: string }

export interface SwWorkerLike {
  state?: string
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
  onstatechange?: ((event: Event) => void) | null
  postMessage?: (msg: unknown, transfer?: Transferable[]) => void
}

export interface SwRegistrationLike {
  installing?: SwWorkerLike | null
  waiting?: SwWorkerLike | null
  active?: unknown
  addEventListener?: (type: string, listener: () => void) => void
  update?: () => Promise<void> | void
}

export interface SwContainerLike {
  register: (
    scriptURL: string,
    options?: { updateViaCache?: 'imports' | 'all' | 'none' },
  ) => Promise<SwRegistrationLike>
  controller?: unknown
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

export interface RegisterSwOptions {
  swUrl?: string
  container?: SwContainerLike | null
  force?: boolean
  onReload?: () => void
  shouldDeferReload?: () => boolean
}

export interface ApplySwUpdateOptions {
  container?: SwContainerLike | null
  onReload?: () => void
  timeoutMs?: number
}

export interface CheckSwUpdateOptions {
  minIntervalMs?: number
  force?: boolean
}

const DEFAULT_APPLY_UPDATE_TIMEOUT_MS = 2500
const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 60_000
const ROUTE_CHANGE_EVENT = 'learnloop:routechange'
const SW_PREFS_CACHE_NAME = `${APP_CACHE_PREFIX}prefs`
const SW_PREFS_ENTRY = './__learnloop_sw_prefs__'

let currentStatus: SwStatus = { state: 'idle' }
let inFlightPromise: Promise<SwStatus> | null = null
let activeRegistration: SwRegistrationLike | null = null
let observedRegistrations = new WeakSet<object>()
let observedWorkers = new WeakSet<object>()
const listeners = new Set<(status: SwStatus) => void>()

let controllerChangeBoundContainer: SwContainerLike | null = null
let boundControllerChangeHandler: (() => void) | null = null
let boundOnReload: () => void = defaultReload
let boundShouldDeferReload: () => boolean = defaultShouldDeferReload
let deferredReloadHandler: (() => void) | null = null
let hadInitialController = false
let globalReloadTriggered = false
let applyUpdateInProgress = false
let lastUpdateCheckAt = 0
let offlineStatusProbe = 0
let hiddenSubjectCodesForSw: string[] = []
let swPreferencesWriteChain: Promise<void> = Promise.resolve()
let swPreferencesGeneration = 0

function normalizeHiddenSubjectCodes(codes: readonly string[] | null | undefined): string[] {
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const code of codes ?? []) {
    if (typeof code !== 'string') continue
    const trimmed = code.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    normalized.push(trimmed)
  }
  return normalized
}

function swPreferencesRequestUrl(): string {
  const base =
    typeof location !== 'undefined' && location.href
      ? location.href
      : typeof document !== 'undefined' && document.baseURI
        ? document.baseURI
        : ''
  if (!base) return SW_PREFS_ENTRY
  try {
    return new URL(SW_PREFS_ENTRY, base).href
  } catch {
    return SW_PREFS_ENTRY
  }
}

async function persistSwHiddenSubjectCodes(codes: readonly string[]): Promise<void> {
  if (typeof caches === 'undefined') return
  try {
    const cache = await caches.open(SW_PREFS_CACHE_NAME)
    await cache.put(
      swPreferencesRequestUrl(),
      new Response(JSON.stringify({ hiddenSubjectCodes: codes }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    )
  } catch {
    // Preference persistence is best-effort; message payloads still carry the active scope.
  }
}

/** Updates and persists the hidden-subject list used by future Service Worker lifecycles. */
export function setSwHiddenSubjectCodes(codes: readonly string[] | null | undefined): void {
  hiddenSubjectCodesForSw = normalizeHiddenSubjectCodes(codes)
  const snapshot = [...hiddenSubjectCodesForSw]
  const generation = ++swPreferencesGeneration
  swPreferencesWriteChain = swPreferencesWriteChain
    .catch(() => {})
    .then(() => {
      if (generation !== swPreferencesGeneration) return
      return persistSwHiddenSubjectCodes(snapshot)
    })
}

export function flushSwHiddenSubjectCodesPersistence(): Promise<void> {
  return swPreferencesWriteChain.catch(() => {})
}

export function getSwHiddenSubjectCodes(): string[] {
  return [...hiddenSubjectCodesForSw]
}

/**
 * Attaches hidden subjects to SW messages. Explicit lists (including an empty list) are
 * preserved so the worker can override its persisted scope for that request.
 */
export function withSwHiddenSubjectCodes<T extends Record<string, unknown>>(
  message: T,
  codes?: readonly string[] | null,
): T & { hiddenSubjectCodes: string[] } {
  const hidden = codes !== undefined ? normalizeHiddenSubjectCodes(codes) : hiddenSubjectCodesForSw
  // Always send an explicit list, including [], so a just-unhidden subject never
  // falls back to a stale persisted scope while the preference write is in flight.
  return { ...message, hiddenSubjectCodes: [...hidden] }
}

function defaultShouldDeferReload(): boolean {
  if (typeof window === 'undefined') return false
  return /^#\/practice(?:\/|$|\?)/.test(window.location.hash)
}

function clearDeferredReload(): void {
  if (deferredReloadHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('hashchange', deferredReloadHandler)
    window.removeEventListener(ROUTE_CHANGE_EVENT, deferredReloadHandler)
  }
  deferredReloadHandler = null
}

function requestIdleMediaPrecache(container: SwContainerLike): void {
  const controller = container.controller as SwWorkerLike | null | undefined
  if (!controller || typeof controller.postMessage !== 'function') return
  const send = () => controller.postMessage?.(withSwHiddenSubjectCodes({ type: 'AUTO_PRECACHE_MEDIA' }))
  const idleWindow = globalThis as typeof globalThis & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number
  }
  if (typeof idleWindow.requestIdleCallback === 'function') {
    idleWindow.requestIdleCallback(send, { timeout: 5000 })
  } else {
    globalThis.setTimeout(send, 0)
  }
}

function defaultReload(): void {
  if (typeof window !== 'undefined') {
    window.location.reload()
  }
}

function isSameStatus(a: SwStatus, b: SwStatus): boolean {
  if (a.state !== b.state) return false
  if ('reason' in a && 'reason' in b) return a.reason === b.reason
  if (a.state === 'registered' && b.state === 'registered') {
    return a.updateError === b.updateError && Boolean(a.dataDeferred) === Boolean(b.dataDeferred)
  }
  return true
}

function updateStatus(next: SwStatus, forceNotify = false): SwStatus {
  if (!forceNotify && isSameStatus(currentStatus, next)) return currentStatus
  currentStatus = next
  for (const listener of listeners) {
    listener(next)
  }
  return next
}

export function getSwStatus(): SwStatus {
  return currentStatus
}

export function subscribeSwStatus(listener: (status: SwStatus) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function hasInstallingServiceWorker(): boolean {
  return Boolean(activeRegistration?.installing)
}

function activateWaitingServiceWorker(): boolean {
  const waiting = activeRegistration?.waiting
  if (waiting && typeof waiting.postMessage === 'function') {
    waiting.postMessage({ type: 'SKIP_WAITING' })
    return true
  }
  return false
}

/** Returns the currently controlling or active service worker for MessageChannel queries. */
export function getActiveSwWorker(): SwWorkerLike | null {
  const controller =
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? (navigator.serviceWorker.controller as SwWorkerLike | null)
      : null
  return controller ?? (activeRegistration?.active as SwWorkerLike | null) ?? null
}

/** Explicitly precaches all subject and lecture packs via the active Service Worker. */
export async function requestOfflineDataPrecache(hiddenSubjectCodes?: readonly string[]): Promise<boolean> {
  const target = getActiveSwWorker()
  if (!target?.postMessage || typeof MessageChannel !== 'function') return false
  const send = target.postMessage.bind(target)
  const ready = await new Promise<boolean>((resolve) => {
    const channel = new MessageChannel()
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      channel.port1.onmessage = null
      channel.port1.close()
      resolve(ok)
    }
    const timeout = setTimeout(() => finish(false), 60_000)
    channel.port1.onmessage = (event) => finish(event.data?.ready === true)
    try {
      send(withSwHiddenSubjectCodes({ type: 'PREPARE_OFFLINE' }, hiddenSubjectCodes), [channel.port2])
    } catch {
      channel.port2.close()
      finish(false)
    }
  })
  if (ready && currentStatus.state !== 'update_available') {
    updateStatus({ state: 'registered' })
  }
  return ready
}

/**
 * Triggers activation of a waiting Service Worker and reloads once on controllerchange,
 * with a 2500ms fallback timeout to guarantee reload even if controllerchange is missed.
 */
export function applyServiceWorkerUpdate(opts?: ApplySwUpdateOptions): boolean {
  const container: SwContainerLike | null =
    opts && 'container' in opts
      ? (opts.container ?? null)
      : typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? (navigator.serviceWorker as unknown as SwContainerLike)
        : null

  const onReload = opts?.onReload ?? defaultReload
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_APPLY_UPDATE_TIMEOUT_MS

  let reloaded = false
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null

  const cleanup = () => {
    applyUpdateInProgress = false
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer)
      fallbackTimer = null
    }
    if (container && typeof container.removeEventListener === 'function') {
      container.removeEventListener('controllerchange', handleControllerChange)
    }
  }

  const triggerReloadOnce = () => {
    if (reloaded || globalReloadTriggered) return
    reloaded = true
    globalReloadTriggered = true
    clearDeferredReload()
    cleanup()
    onReload()
  }

  const handleControllerChange = () => {
    triggerReloadOnce()
  }

  applyUpdateInProgress = true
  if (container && typeof container.addEventListener === 'function') {
    container.addEventListener('controllerchange', handleControllerChange)
  }

  const activated = activateWaitingServiceWorker()
  if (!activated) {
    cleanup()
    return false
  }

  fallbackTimer = setTimeout(() => {
    triggerReloadOnce()
  }, timeoutMs)

  return true
}

/**
 * Throttled, exception-safe Service Worker update probe for foreground visibility resume.
 */
export async function checkForServiceWorkerUpdate(opts?: CheckSwUpdateOptions): Promise<boolean> {
  if (!activeRegistration || typeof activeRegistration.update !== 'function') {
    return false
  }
  const minIntervalMs = opts?.minIntervalMs ?? DEFAULT_UPDATE_CHECK_INTERVAL_MS
  const now = Date.now()
  if (!opts?.force && lastUpdateCheckAt > 0 && now - lastUpdateCheckAt < minIntervalMs) {
    return false
  }
  lastUpdateCheckAt = now
  await swPreferencesWriteChain.catch(() => {})
  try {
    await activeRegistration.update()
    return true
  } catch {
    return false
  }
}

function bindGlobalControllerChange(
  container: SwContainerLike,
  onReload: () => void,
  shouldDeferReload: () => boolean,
): void {
  boundOnReload = onReload
  boundShouldDeferReload = shouldDeferReload
  if (controllerChangeBoundContainer === container) return
  if (
    controllerChangeBoundContainer &&
    boundControllerChangeHandler &&
    typeof controllerChangeBoundContainer.removeEventListener === 'function'
  ) {
    controllerChangeBoundContainer.removeEventListener('controllerchange', boundControllerChangeHandler)
  }
  controllerChangeBoundContainer = container
  hadInitialController = Boolean(container.controller)
  if (typeof container.addEventListener !== 'function') {
    boundControllerChangeHandler = null
    return
  }
  boundControllerChangeHandler = () => {
    if (!hadInitialController) {
      hadInitialController = Boolean(container.controller)
      requestIdleMediaPrecache(container)
      return
    }
    if (applyUpdateInProgress || globalReloadTriggered) return
    if (boundShouldDeferReload()) {
      updateStatus({ state: 'update_available' }, true)
      if (!deferredReloadHandler && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        deferredReloadHandler = () => {
          if (applyUpdateInProgress || globalReloadTriggered || boundShouldDeferReload()) return
          clearDeferredReload()
          globalReloadTriggered = true
          boundOnReload()
        }
        window.addEventListener('hashchange', deferredReloadHandler)
        window.addEventListener(ROUTE_CHANGE_EVENT, deferredReloadHandler)
      }
      return
    }
    clearDeferredReload()
    globalReloadTriggered = true
    boundOnReload()
  }
  container.addEventListener('controllerchange', boundControllerChangeHandler)
}

function reportActiveWorker(
  reg: SwRegistrationLike,
  worker: unknown,
  container: SwContainerLike,
  updateError?: string,
): SwStatus {
  if (typeof ServiceWorker !== 'function' || !(worker instanceof ServiceWorker)) {
    return updateStatus({ state: 'registered', ...(updateError ? { updateError } : {}) })
  }
  if (worker.state !== 'activated') {
    if (worker.state === 'activating') attachWorkerStatusListener(worker, reg, container)
    return updateStatus({ state: 'preparing' })
  }
  const probe = ++offlineStatusProbe
  const channel = new MessageChannel()
  let settled = false
  const finish = (ready: boolean, dataDeferred = false) => {
    if (settled) return
    settled = true
    clearTimeout(timeout)
    channel.port1.onmessage = null
    channel.port1.close()
    if (probe !== offlineStatusProbe || activeRegistration !== reg || reg.waiting) return
    updateStatus(
      ready
        ? {
            state: 'registered',
            ...(dataDeferred ? { dataDeferred: true } : {}),
            ...(updateError ? { updateError } : {}),
          }
        : { state: 'failed', reason: '离线题库缓存未完成，请联网重试' },
    )
  }
  const timeout = setTimeout(() => finish(false), 30_000)
  channel.port1.onmessage = (event) => finish(event.data?.ready === true, event.data?.dataDeferred === true)
  updateStatus({ state: 'preparing' })
  try {
    worker.postMessage(withSwHiddenSubjectCodes({ type: 'PREPARE_OFFLINE', auto: true }), [channel.port2])
  } catch {
    channel.port2.close()
    finish(false)
  }
  return currentStatus
}

function attachWorkerStatusListener(
  worker: Pick<SwWorkerLike, 'state' | 'addEventListener' | 'removeEventListener' | 'onstatechange'>,
  reg: SwRegistrationLike,
  container: SwContainerLike,
): void {
  if (observedWorkers.has(worker)) return
  observedWorkers.add(worker)
  let prevState = worker.state
  let detached = false
  const detach = () => {
    if (detached) return
    detached = true
    if (typeof worker.removeEventListener === 'function') {
      worker.removeEventListener('statechange', handleStateChange)
    }
  }
  const handleStateChange = () => {
    const state = worker.state
    const previous = prevState
    prevState = state
    if (state === 'redundant') {
      detach()
      if (previous !== 'installing') return
      if (!reg.active && !container.controller) {
        updateStatus({
          state: 'failed',
          reason: '离线缓存安装失败，请检查浏览器存储权限后重试',
        })
      } else {
        updateStatus({
          state: 'registered',
          updateError: '新版本离线缓存更新失败，当前仍使用旧缓存，请稍后重试',
        })
      }
    } else if (state === 'installed') {
      if (container.controller) {
        updateStatus({ state: 'update_available' }, true)
      } else if (!reg.active) {
        updateStatus({ state: 'preparing' })
      }
    } else if (state === 'activated') {
      detach()
      reportActiveWorker(reg, worker, container)
    }
  }
  if (typeof worker.addEventListener === 'function') {
    worker.addEventListener('statechange', handleStateChange)
  } else {
    const prev = worker.onstatechange
    worker.onstatechange = (event) => {
      prev?.call(worker, event)
      handleStateChange()
    }
  }
}

export async function registerAppServiceWorker(options?: RegisterSwOptions): Promise<SwStatus> {
  if (!options?.force) {
    if (inFlightPromise) return inFlightPromise
    if (currentStatus.state === 'registered' || currentStatus.state === 'update_available') {
      return currentStatus
    }
  } else if (inFlightPromise) {
    await inFlightPromise.catch(() => {})
  }

  const container: SwContainerLike | null =
    options && 'container' in options
      ? (options.container ?? null)
      : typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? (navigator.serviceWorker as unknown as SwContainerLike)
        : null

  if (!container || typeof container.register !== 'function') {
    return updateStatus({
      state: 'unsupported',
      reason: '当前浏览器或非 HTTPS 环境不支持 Service Worker 离线缓存',
    })
  }

  bindGlobalControllerChange(
    container,
    options?.onReload ?? defaultReload,
    options?.shouldDeferReload ?? defaultShouldDeferReload,
  )

  const swUrl = options?.swUrl ?? './sw.js'
  const run = (async (): Promise<SwStatus> => {
    try {
      await swPreferencesWriteChain.catch(() => {})
      const reg = await container.register(swUrl, { updateViaCache: 'none' })
      activeRegistration = reg
      let updateError: string | undefined
      if (options?.force && typeof reg?.update === 'function') {
        try {
          await reg.update()
        } catch (err) {
          updateError = err instanceof Error && err.message ? err.message : '检查离线缓存更新失败，请稍后重试'
        }
      }
      requestIdleMediaPrecache(container)
      if (reg && typeof reg.addEventListener === 'function' && !observedRegistrations.has(reg)) {
        observedRegistrations.add(reg)
        reg.addEventListener('updatefound', () => {
          if (reg.installing) {
            attachWorkerStatusListener(reg.installing, reg, container)
          }
        })
      }
      if (reg?.waiting && container.controller) {
        attachWorkerStatusListener(reg.waiting, reg, container)
        return updateStatus({ state: 'update_available' }, true)
      }
      const installing = reg?.installing ?? null
      if (installing) {
        if (installing.state === 'redundant' && !reg.active && !container.controller) {
          return updateStatus({
            state: 'failed',
            reason: '离线缓存安装失败，请检查浏览器存储权限后重试',
          })
        }
        attachWorkerStatusListener(installing, reg, container)
      }
      const active = reg.active ?? container.controller
      const ready = Boolean(container.controller && (await hasOfflineData(getSwHiddenSubjectCodes())))
      if (reg.waiting && container.controller) {
        attachWorkerStatusListener(reg.waiting, reg, container)
        return updateStatus({ state: 'update_available' }, true)
      }
      if (ready) {
        return updateStatus({
          state: 'registered',
          ...(updateError ? { updateError } : {}),
        })
      }
      if (active || !installing) return reportActiveWorker(reg, active, container, updateError)
      return updateStatus({ state: 'preparing' })
    } catch (err) {
      const reason = err instanceof Error && err.message ? err.message : 'Service Worker 注册失败或被浏览器策略阻止'
      return updateStatus({ state: 'failed', reason })
    }
  })().finally(() => {
    if (inFlightPromise === run) {
      inFlightPromise = null
    }
  })

  inFlightPromise = run
  return run
}

export function resetSwStatusForTests(): void {
  if (
    controllerChangeBoundContainer &&
    boundControllerChangeHandler &&
    typeof controllerChangeBoundContainer.removeEventListener === 'function'
  ) {
    controllerChangeBoundContainer.removeEventListener('controllerchange', boundControllerChangeHandler)
  }
  clearDeferredReload()
  currentStatus = { state: 'idle' }
  inFlightPromise = null
  activeRegistration = null
  observedRegistrations = new WeakSet<object>()
  observedWorkers = new WeakSet<object>()
  listeners.clear()
  controllerChangeBoundContainer = null
  boundControllerChangeHandler = null
  boundOnReload = defaultReload
  boundShouldDeferReload = defaultShouldDeferReload
  hadInitialController = false
  globalReloadTriggered = false
  applyUpdateInProgress = false
  lastUpdateCheckAt = 0
  offlineStatusProbe = 0
  swPreferencesGeneration += 1
  swPreferencesWriteChain = Promise.resolve()
  hiddenSubjectCodesForSw = []
}
