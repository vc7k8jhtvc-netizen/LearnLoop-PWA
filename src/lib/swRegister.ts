export type SwStatus =
  | { state: 'idle' }
  | { state: 'unsupported'; reason: string }
  | { state: 'registered' }
  | { state: 'update_available' }
  | { state: 'failed'; reason: string }

export interface SwWorkerLike {
  state?: string
  addEventListener?: (type: string, listener: () => void) => void
  onstatechange?: (() => void) | null
  postMessage?: (msg: unknown) => void
}

export interface SwRegistrationLike {
  installing?: SwWorkerLike | null
  waiting?: SwWorkerLike | null
  active?: unknown
  addEventListener?: (type: string, listener: () => void) => void
}

export interface SwContainerLike {
  register: (scriptURL: string) => Promise<SwRegistrationLike>
  controller?: unknown
  addEventListener?: (type: string, listener: () => void) => void
}

export interface RegisterSwOptions {
  swUrl?: string
  container?: SwContainerLike | null
  force?: boolean
}

let currentStatus: SwStatus = { state: 'idle' }
let inFlightPromise: Promise<SwStatus> | null = null
let activeRegistration: SwRegistrationLike | null = null
const listeners = new Set<(status: SwStatus) => void>()

function isSameStatus(a: SwStatus, b: SwStatus): boolean {
  if (a.state !== b.state) return false
  if ('reason' in a && 'reason' in b) return a.reason === b.reason
  return true
}

function updateStatus(next: SwStatus): SwStatus {
  if (isSameStatus(currentStatus, next)) return currentStatus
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

export function activateWaitingServiceWorker(): boolean {
  const waiting = activeRegistration?.waiting
  if (waiting && typeof waiting.postMessage === 'function') {
    waiting.postMessage({ type: 'SKIP_WAITING' })
    return true
  }
  return false
}

function attachInstallingListener(
  worker: SwWorkerLike,
  reg: SwRegistrationLike,
  container: SwContainerLike,
): void {
  const handleStateChange = () => {
    if (worker.state === 'redundant') {
      if (!reg.active && !container.controller) {
        updateStatus({
          state: 'failed',
          reason: '离线缓存安装失败，请检查浏览器存储权限后重试',
        })
      } else {
        updateStatus({
          state: 'failed',
          reason: '新版本离线缓存更新失败，当前仍使用旧缓存，请稍后重试',
        })
      }
    } else if (worker.state === 'installed') {
      if (container.controller) {
        updateStatus({ state: 'update_available' })
      } else {
        updateStatus({ state: 'registered' })
      }
    } else if (worker.state === 'activated') {
      updateStatus({ state: 'registered' })
    }
  }
  if (typeof worker.addEventListener === 'function') {
    worker.addEventListener('statechange', handleStateChange)
  } else {
    const prev = worker.onstatechange
    worker.onstatechange = () => {
      prev?.()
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

  const swUrl = options?.swUrl ?? './sw.js'
  const run = (async (): Promise<SwStatus> => {
    try {
      const reg = await container.register(swUrl)
      activeRegistration = reg
      if (typeof reg?.addEventListener === 'function') {
        reg.addEventListener('updatefound', () => {
          if (reg.installing) {
            attachInstallingListener(reg.installing, reg, container)
          }
        })
      }
      if (reg?.waiting && container.controller) {
        return updateStatus({ state: 'update_available' })
      }
      const installing = reg?.installing ?? null
      if (installing) {
        if (installing.state === 'redundant' && !reg.active && !container.controller) {
          return updateStatus({
            state: 'failed',
            reason: '离线缓存安装失败，请检查浏览器存储权限后重试',
          })
        }
        attachInstallingListener(installing, reg, container)
      }
      return updateStatus({ state: 'registered' })
    } catch (err) {
      const reason =
        err instanceof Error && err.message
          ? err.message
          : 'Service Worker 注册失败或被浏览器策略阻止'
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
  currentStatus = { state: 'idle' }
  inFlightPromise = null
  activeRegistration = null
  listeners.clear()
}
