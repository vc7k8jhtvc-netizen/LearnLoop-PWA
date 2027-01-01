import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getMediaCacheStatus, requestMediaPrecache } from '../lib/mediaCacheStatus'
import {
  applyServiceWorkerUpdate,
  checkForServiceWorkerUpdate,
  flushSwHiddenSubjectCodesPersistence,
  getSwHiddenSubjectCodes,
  getSwStatus,
  registerAppServiceWorker,
  requestOfflineDataPrecache,
  resetSwStatusForTests,
  setSwHiddenSubjectCodes,
  subscribeSwStatus,
  withSwHiddenSubjectCodes,
  type SwStatus,
  type SwWorkerLike,
} from '../lib/swRegister'

describe('swRegister status and failure reporting', () => {
  beforeEach(() => {
    resetSwStatusForTests()
  })

  afterEach(() => {
    resetSwStatusForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('marks status as failed with reason and notifies listeners when register() rejects', async () => {
    const events: SwStatus[] = []
    const unsub = subscribeSwStatus((s) => events.push(s))

    const status = await registerAppServiceWorker({
      container: {
        register: vi.fn(async () => {
          throw new Error('Blocked by browser policy')
        }),
      },
    })

    unsub()
    expect(status).toEqual({ state: 'failed', reason: 'Blocked by browser policy' })
    expect(getSwStatus()).toEqual(status)
    expect(events).toEqual([{ state: 'failed', reason: 'Blocked by browser policy' }])
  })

  it('marks status as failed if installing worker becomes redundant without an active worker', async () => {
    const listeners = new Map<string, () => void>()
    const installingWorker: SwWorkerLike = {
      state: 'installing',
      addEventListener: (type: string, fn: () => void) => {
        listeners.set(type, fn)
      },
    }

    const events: SwStatus[] = []
    const unsub = subscribeSwStatus((s) => events.push(s))

    const initial = await registerAppServiceWorker({
      container: {
        controller: null,
        register: vi.fn(async () => ({
          installing: installingWorker,
          active: null,
        })),
      },
    })

    expect(initial).toEqual({ state: 'preparing' })

    installingWorker.state = 'redundant'
    listeners.get('statechange')?.()

    unsub()
    expect(getSwStatus().state).toBe('failed')
    expect(events.map((e) => e.state)).toEqual(['preparing', 'failed'])
  })

  it('marks status as registered cleanly on success and unsupported when API is missing', async () => {
    const unsupported = await registerAppServiceWorker({ container: null })
    expect(unsupported.state).toBe('unsupported')

    resetSwStatusForTests()
    const registered = await registerAppServiceWorker({
      container: {
        register: vi.fn(async () => ({ active: {} })),
      },
    })
    expect(registered).toEqual({ state: 'registered' })
  })

  it('probes offline data when the existing controller finishes activating', async () => {
    const postMessage = vi.fn((message: { type: string }, ports: MessagePort[] = []) => {
      if (message.type !== 'PREPARE_OFFLINE') return
      ports[0]?.postMessage({ ready: true })
      ports[0]?.close()
    })
    class ActivatingWorker extends EventTarget {
      state: ServiceWorkerState = 'activating'
      postMessage = postMessage
    }
    vi.stubGlobal('ServiceWorker', ActivatingWorker)
    const worker = new ActivatingWorker()

    await expect(
      registerAppServiceWorker({
        container: { controller: worker, register: vi.fn(async () => ({ active: worker })) },
      }),
    ).resolves.toEqual({ state: 'preparing' })

    worker.state = 'activated'
    worker.dispatchEvent(new Event('statechange'))

    expect(postMessage).toHaveBeenCalledWith({ type: 'PREPARE_OFFLINE', auto: true, hiddenSubjectCodes: [] }, [
      expect.any(MessagePort),
    ])
    await vi.waitFor(() => expect(getSwStatus()).toEqual({ state: 'registered' }))
  })

  it('posts an explicit full-media precache request to the active service worker', async () => {
    const status = { cached: 1, total: 2, caching: false }
    const postMessage = vi.fn((_message: unknown, [port]: MessagePort[]) => {
      port.postMessage(status)
      port.close()
    })
    await registerAppServiceWorker({
      container: {
        register: vi.fn(async () => ({ active: { postMessage } })),
      },
    })
    await expect(requestMediaPrecache()).resolves.toEqual(status)
    expect(postMessage).toHaveBeenCalledWith({ type: 'PRECACHE_MEDIA', hiddenSubjectCodes: [] }, [
      expect.any(MessagePort),
    ])
  })

  it('detects update_available, applies SKIP_WAITING with single reload on controllerchange, and deduplicates updatefound listeners', async () => {
    const controllerListeners = new Set<() => void>()
    const regAddEvent = vi.fn()
    const waitingPostMessage = vi.fn()
    const waitingListeners = new Map<string, () => void>()
    const waitingWorker: SwWorkerLike = {
      state: 'installed',
      postMessage: waitingPostMessage,
      addEventListener: (type: string, fn: () => void) => {
        waitingListeners.set(type, fn)
      },
    }
    const reg = {
      active: {},
      waiting: waitingWorker,
      addEventListener: regAddEvent,
    }
    const container = {
      controller: {},
      register: vi.fn(async () => reg),
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'controllerchange') controllerListeners.add(fn)
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'controllerchange') controllerListeners.delete(fn)
      },
    }

    const status1 = await registerAppServiceWorker({ container })
    expect(status1).toEqual({ state: 'update_available' })

    // Force re-check on the same registration must NOT attach duplicate updatefound listeners
    await registerAppServiceWorker({ container, force: true })
    expect(regAddEvent).toHaveBeenCalledTimes(1)

    const onReload = vi.fn()
    expect(applyServiceWorkerUpdate({ container, onReload })).toBe(true)
    expect(waitingPostMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })

    for (const fn of Array.from(controllerListeners)) fn()
    for (const fn of Array.from(controllerListeners)) fn()
    expect(onReload).toHaveBeenCalledTimes(1)

    // Activated worker transitions status back to registered
    waitingWorker.state = 'activated'
    waitingListeners.get('statechange')?.()
    expect(getSwStatus()).toEqual({ state: 'registered' })
  })

  it('reloads background tab on global controllerchange only when an existing controller was present at registration', async () => {
    const firstInstallListeners = new Set<() => void>()
    const firstInstallReload = vi.fn()
    await registerAppServiceWorker({
      onReload: firstInstallReload,
      container: {
        controller: null,
        register: vi.fn(async () => ({ active: {} })),
        addEventListener: (type, fn) => {
          if (type === 'controllerchange') firstInstallListeners.add(fn)
        },
        removeEventListener: (type, fn) => {
          if (type === 'controllerchange') firstInstallListeners.delete(fn)
        },
      },
    })
    for (const fn of Array.from(firstInstallListeners)) fn()
    expect(firstInstallReload).not.toHaveBeenCalled()

    resetSwStatusForTests()

    const upgradeListeners = new Set<() => void>()
    const upgradeReload = vi.fn()
    await registerAppServiceWorker({
      onReload: upgradeReload,
      container: {
        controller: {},
        register: vi.fn(async () => ({ active: {} })),
        addEventListener: (type, fn) => {
          if (type === 'controllerchange') upgradeListeners.add(fn)
        },
        removeEventListener: (type, fn) => {
          if (type === 'controllerchange') upgradeListeners.delete(fn)
        },
      },
    })
    for (const fn of Array.from(upgradeListeners)) fn()
    for (const fn of Array.from(upgradeListeners)) fn()
    expect(upgradeReload).toHaveBeenCalledTimes(1)
  })

  it('falls back to onReload after 2500ms if controllerchange never fires and cleans up listener', async () => {
    vi.useFakeTimers()
    try {
      const controllerListeners = new Set<() => void>()
      const removeSpy = vi.fn((type: string, fn: () => void) => {
        if (type === 'controllerchange') controllerListeners.delete(fn)
      })
      const container = {
        controller: {},
        register: vi.fn(async () => ({
          active: {},
          waiting: { state: 'installed', postMessage: vi.fn() },
        })),
        addEventListener: (type: string, fn: () => void) => {
          if (type === 'controllerchange') controllerListeners.add(fn)
        },
        removeEventListener: removeSpy,
      }

      await registerAppServiceWorker({ container, onReload: vi.fn() })
      const onReload = vi.fn()
      expect(applyServiceWorkerUpdate({ container, onReload })).toBe(true)

      await vi.advanceTimersByTimeAsync(2499)
      expect(onReload).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      expect(onReload).toHaveBeenCalledTimes(1)
      expect(removeSpy).toHaveBeenCalledWith('controllerchange', expect.any(Function))

      // Late controllerchange after timeout must not trigger a second reload
      for (const fn of Array.from(controllerListeners)) fn()
      expect(onReload).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('throttles and safely catches errors in checkForServiceWorkerUpdate()', async () => {
    vi.useFakeTimers()
    try {
      const updateMock = vi.fn(async () => {})
      await registerAppServiceWorker({
        container: {
          register: vi.fn(async () => ({ active: {}, update: updateMock })),
        },
      })

      expect(await checkForServiceWorkerUpdate({ minIntervalMs: 10_000 })).toBe(true)
      expect(updateMock).toHaveBeenCalledTimes(1)

      // Throttled within window
      expect(await checkForServiceWorkerUpdate({ minIntervalMs: 10_000 })).toBe(false)
      expect(updateMock).toHaveBeenCalledTimes(1)

      // Allowed after throttle interval
      await vi.advanceTimersByTimeAsync(10_001)
      expect(await checkForServiceWorkerUpdate({ minIntervalMs: 10_000 })).toBe(true)
      expect(updateMock).toHaveBeenCalledTimes(2)

      // Safely catches update() rejection
      updateMock.mockRejectedValueOnce(new Error('Network offline'))
      expect(await checkForServiceWorkerUpdate({ force: true })).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores normal retirement of an installed worker without reporting a failed update', async () => {
    const listeners = new Map<string, () => void>()
    const remove = vi.fn((type: string) => {
      if (type === 'statechange') listeners.delete(type)
    })
    const installedWorker: SwWorkerLike = {
      state: 'installed',
      addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      removeEventListener: remove,
    }
    const status = await registerAppServiceWorker({
      container: {
        controller: {},
        register: vi.fn(async () => ({ installing: installedWorker, active: {} })),
      },
    })
    expect(status).toEqual({ state: 'registered' })

    installedWorker.state = 'redundant'
    listeners.get('statechange')?.()
    expect(getSwStatus()).toEqual({ state: 'registered' })
    expect(remove).toHaveBeenCalledWith('statechange', expect.any(Function))
  })

  it('records the first claimed controller so a later controllerchange reloads long-lived tabs', async () => {
    const controllerListeners = new Set<() => void>()
    const postMessage = vi.fn()
    const container: Parameters<typeof registerAppServiceWorker>[0] extends infer _T
      ? {
          controller: object | null
          register: () => Promise<{ active: object }>
          addEventListener: (type: string, fn: () => void) => void
          removeEventListener: (type: string, fn: () => void) => void
        }
      : never = {
      controller: null,
      register: vi.fn(async () => ({ active: {} })),
      addEventListener: (type, fn) => {
        if (type === 'controllerchange') controllerListeners.add(fn)
      },
      removeEventListener: (type, fn) => {
        if (type === 'controllerchange') controllerListeners.delete(fn)
      },
    }
    const onReload = vi.fn()
    await registerAppServiceWorker({ container, onReload })

    container.controller = { postMessage }
    for (const fn of Array.from(controllerListeners)) fn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onReload).not.toHaveBeenCalled()
    expect(postMessage).toHaveBeenCalledWith({ type: 'AUTO_PRECACHE_MEDIA', hiddenSubjectCodes: [] })

    for (const fn of Array.from(controllerListeners)) fn()
    expect(onReload).toHaveBeenCalledTimes(1)
  })
})

describe('mediaCacheStatus offline fallback and MessageChannel handling', () => {
  beforeEach(() => {
    resetSwStatusForTests()
  })

  afterEach(() => {
    resetSwStatusForTests()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('reads media cache counts directly from Cache Storage when no SW is active or SW replies invalidly', async () => {
    const firstPath = __OFFLINE_MEDIA__.paths[0]
    expect(firstPath).toBeTruthy()
    const baseURI = 'https://learnloop.test/app/'
    const firstHref = new URL(firstPath, baseURI).href
    vi.stubGlobal('document', { baseURI })

    const openMock = vi.fn(async () => ({
      keys: vi.fn(async () => [{ url: firstHref }]),
    }))
    const hasMock = vi.fn(async () => true)
    vi.stubGlobal('caches', { has: hasMock, open: openMock })

    // No SW worker -> direct Cache Storage read
    const direct = await getMediaCacheStatus()
    expect(direct).toEqual({ cached: 1, total: __OFFLINE_MEDIA__.paths.length, caching: false })
    expect(hasMock).toHaveBeenCalledWith(__OFFLINE_MEDIA__.cacheName)

    // Invalid SW payload (cached > total) -> rejects SW result and falls back to Cache Storage
    const postMessageInvalid = vi.fn((_msg: unknown, [port]: MessagePort[]) => {
      port.postMessage({
        cached: __OFFLINE_MEDIA__.paths.length + 5,
        total: __OFFLINE_MEDIA__.paths.length,
        caching: false,
      })
      port.close()
    })
    await registerAppServiceWorker({
      container: {
        register: vi.fn(async () => ({ active: { postMessage: postMessageInvalid } })),
      },
    })
    await expect(getMediaCacheStatus()).resolves.toEqual({
      cached: 1,
      total: __OFFLINE_MEDIA__.paths.length,
      caching: false,
    })

    // Valid SW payload is returned directly
    resetSwStatusForTests()
    const validStatus = { cached: 3, total: __OFFLINE_MEDIA__.paths.length, caching: true }
    const postMessageValid = vi.fn((_msg: unknown, [port]: MessagePort[]) => {
      port.postMessage(validStatus)
      port.close()
    })
    await registerAppServiceWorker({
      container: {
        register: vi.fn(async () => ({ active: { postMessage: postMessageValid } })),
      },
    })
    await expect(getMediaCacheStatus()).resolves.toEqual(validStatus)
  })

  it('handles missing Cache Storage, uninitialized cache, thrown errors, postMessage exceptions, and timeouts', async () => {
    const baseURI = 'https://learnloop.test/app/'
    vi.stubGlobal('document', { baseURI })

    // Cache Storage unavailable
    vi.stubGlobal('caches', undefined)
    await expect(getMediaCacheStatus()).resolves.toBeNull()

    // Cache bucket does not exist yet
    vi.stubGlobal('caches', {
      has: vi.fn(async () => false),
      open: vi.fn(),
    })
    await expect(getMediaCacheStatus()).resolves.toEqual({
      cached: 0,
      total: __OFFLINE_MEDIA__.paths.length,
      caching: false,
    })

    // Cache Storage throws
    vi.stubGlobal('caches', {
      has: vi.fn(async () => {
        throw new Error('Quota error')
      }),
      open: vi.fn(),
    })
    await expect(getMediaCacheStatus()).resolves.toBeNull()

    // postMessage throws during requestMediaPrecache & getMediaCacheStatus
    const throwingPostMessage = vi.fn(() => {
      throw new Error('Detached worker')
    })
    await registerAppServiceWorker({
      container: {
        register: vi.fn(async () => ({ active: { postMessage: throwingPostMessage } })),
      },
    })
    await expect(requestMediaPrecache()).resolves.toBeNull()
    await expect(getMediaCacheStatus()).resolves.toBeNull()

    // MessageChannel timeout falls back to readMediaCacheStatus
    resetSwStatusForTests()
    vi.useFakeTimers()
    vi.stubGlobal('caches', {
      has: vi.fn(async () => false),
      open: vi.fn(),
    })
    await registerAppServiceWorker({
      container: {
        register: vi.fn(async () => ({ active: { postMessage: vi.fn() } })),
      },
    })
    const statusPromise = getMediaCacheStatus()
    await vi.advanceTimersByTimeAsync(3000)
    await expect(statusPromise).resolves.toEqual({
      cached: 0,
      total: __OFFLINE_MEDIA__.paths.length,
      caching: false,
    })
  })

  it('notifies subscribers when registered updateError changes or clears', async () => {
    const workerListeners = new Map<string, () => void>()
    const installingWorker: SwWorkerLike = {
      state: 'installing',
      addEventListener: (type: string, fn: () => void) => {
        workerListeners.set(type, fn)
      },
    }
    const registration = {
      active: {},
      installing: installingWorker,
      update: vi.fn(async () => {}),
    }
    const container = {
      controller: {},
      register: vi.fn(async () => registration),
    }

    await registerAppServiceWorker({ container })
    const events: SwStatus[] = []
    const unsub = subscribeSwStatus((s) => events.push(s))

    installingWorker.state = 'redundant'
    workerListeners.get('statechange')?.()
    expect(getSwStatus()).toEqual({
      state: 'registered',
      updateError: '新版本离线缓存更新失败，当前仍使用旧缓存，请稍后重试',
    })

    await registerAppServiceWorker({ force: true, container })
    expect(getSwStatus()).toEqual({ state: 'registered' })
    expect(events).toEqual([
      { state: 'registered', updateError: '新版本离线缓存更新失败，当前仍使用旧缓存，请稍后重试' },
      { state: 'registered' },
    ])
    unsub()
  })

  it('tracks dataDeferred on automatic PREPARE_OFFLINE and clears it via requestOfflineDataPrecache', async () => {
    const postMessage = vi.fn((msg: { type?: string; auto?: boolean }, transfer?: Transferable[]) => {
      const port = transfer?.[0] as unknown as MessagePort | undefined
      if (msg.type === 'PREPARE_OFFLINE' && msg.auto) {
        port?.postMessage({ ready: true, dataDeferred: true })
        port?.close()
      } else if (msg.type === 'PREPARE_OFFLINE') {
        port?.postMessage({ ready: true })
        port?.close()
      }
    })
    class ActivatedWorker extends EventTarget {
      state: ServiceWorkerState = 'activated'
      postMessage = postMessage
    }
    vi.stubGlobal('ServiceWorker', ActivatedWorker)
    const worker = new ActivatedWorker()
    const container = {
      controller: worker,
      register: vi.fn(async () => ({
        active: worker,
        update: vi.fn(async () => {}),
      })),
    }

    await registerAppServiceWorker({ container })
    await vi.waitFor(() => expect(getSwStatus()).toEqual({ state: 'registered', dataDeferred: true }))
    expect(postMessage).toHaveBeenCalledWith({ type: 'PREPARE_OFFLINE', auto: true, hiddenSubjectCodes: [] }, [
      expect.any(MessagePort),
    ])

    const ok = await requestOfflineDataPrecache()
    expect(ok).toBe(true)
    expect(getSwStatus()).toEqual({ state: 'registered' })
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'PREPARE_OFFLINE', hiddenSubjectCodes: [] }, [
      expect.any(MessagePort),
    ])
  })

  it('defers controllerchange reload during active practice until hashchange and preserves update_available during PREPARE_OFFLINE', async () => {
    const winTarget = new EventTarget()
    vi.stubGlobal('window', Object.assign(winTarget, { setTimeout, clearTimeout }))

    const controllerListeners = new Set<() => void>()
    const waitingPostMessage = vi.fn()
    let inPractice = true
    const onReload = vi.fn()

    const activeWorker = {
      state: 'activated' as const,
      postMessage: vi.fn((msg: { type?: string }, transfer?: Transferable[]) => {
        const port = transfer?.[0] as unknown as MessagePort | undefined
        if (msg.type === 'PREPARE_OFFLINE') {
          port?.postMessage({ ready: true })
          port?.close()
        }
      }),
    }
    const waitingWorker: SwWorkerLike = {
      state: 'installed',
      postMessage: waitingPostMessage,
    }
    const container = {
      controller: activeWorker,
      register: vi.fn(async () => ({
        active: activeWorker,
        waiting: waitingWorker,
        addEventListener: vi.fn(),
      })),
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'controllerchange') controllerListeners.add(fn)
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'controllerchange') controllerListeners.delete(fn)
      },
    }

    const status = await registerAppServiceWorker({
      container,
      onReload,
      shouldDeferReload: () => inPractice,
    })
    expect(status).toEqual({ state: 'update_available' })

    // Manual offline prep must not clobber update_available back to registered
    await expect(requestOfflineDataPrecache()).resolves.toBe(true)
    expect(getSwStatus()).toEqual({ state: 'update_available' })

    // Passive controllerchange while inPractice === true defers reload until hashchange leaves practice
    for (const fn of Array.from(controllerListeners)) fn()
    expect(onReload).not.toHaveBeenCalled()

    winTarget.dispatchEvent(new Event('hashchange'))
    expect(onReload).not.toHaveBeenCalled()

    inPractice = false
    winTarget.dispatchEvent(new Event('hashchange'))
    expect(onReload).toHaveBeenCalledTimes(1)

    // Manual applyServiceWorkerUpdate clears any pending deferred reload and reloads immediately on controllerchange
    resetSwStatusForTests()
    inPractice = true
    const manualReload = vi.fn()
    await registerAppServiceWorker({
      container,
      onReload: manualReload,
      shouldDeferReload: () => inPractice,
    })
    expect(applyServiceWorkerUpdate({ container, onReload: manualReload })).toBe(true)
    expect(waitingPostMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    for (const fn of Array.from(controllerListeners)) fn()
    expect(manualReload).toHaveBeenCalledTimes(1)
  })

  it('calls reg.update() on force: true and surfaces updateError when update() fails (M9)', async () => {
    const updateMock = vi.fn(async () => {
      throw new Error('Server unreachable')
    })
    const reg = {
      active: {},
      update: updateMock,
      addEventListener: vi.fn(),
    }
    const container = {
      controller: {},
      register: vi.fn(async () => reg),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }

    const status = await registerAppServiceWorker({ container, force: true })
    expect(updateMock).toHaveBeenCalledTimes(1)
    expect(status.state).toBe('registered')
    if (status.state === 'registered') {
      expect(status.updateError).toContain('Server unreachable')
    }
  })

  it('persists hidden subject codes to the shared SW prefs cache in latest-write order', async () => {
    const buckets = new Map<string, Map<string, Response>>()
    const cachePut = vi.fn(async (request: RequestInfo | URL, response: Response) => {
      const key = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url
      let bucket = buckets.get('learnloop-pwa-prefs')
      if (!bucket) {
        bucket = new Map()
        buckets.set('learnloop-pwa-prefs', bucket)
      }
      bucket.set(key, response.clone())
    })
    const open = vi.fn(async (name: string) => {
      if (name !== 'learnloop-pwa-prefs') throw new Error(`unexpected cache ${name}`)
      return { put: cachePut } as unknown as Cache
    })
    vi.stubGlobal('caches', { open })
    vi.stubGlobal('location', { href: 'https://example.test/LearnLoop-PWA/#/settings' })

    setSwHiddenSubjectCodes([' fire_case ', 'fire_case', ''])
    setSwHiddenSubjectCodes(['fire_technical'])
    await flushSwHiddenSubjectCodesPersistence()

    expect(open).toHaveBeenCalledWith('learnloop-pwa-prefs')
    expect(getSwHiddenSubjectCodes()).toEqual(['fire_technical'])
    expect(cachePut).toHaveBeenCalledTimes(1)
    const stored = buckets.get('learnloop-pwa-prefs')?.get('https://example.test/LearnLoop-PWA/__learnloop_sw_prefs__')
    expect(await stored?.clone().json()).toEqual({ hiddenSubjectCodes: ['fire_technical'] })
  })

  it('serializes preference persistence before SW registration and preserves explicit empty scopes', async () => {
    let releaseWrite!: () => void
    const writeStarted = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    let finishWrite!: () => void
    const writeFinished = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    const cachePut = vi.fn(async () => {
      releaseWrite()
      await writeFinished
    })
    vi.stubGlobal('caches', {
      open: vi.fn(async () => ({ put: cachePut })),
    })
    const register = vi.fn(async () => ({ active: {} }))

    setSwHiddenSubjectCodes(['fire_case'])
    await writeStarted
    const registration = registerAppServiceWorker({ container: { register } })
    await Promise.resolve()
    expect(register).not.toHaveBeenCalled()
    finishWrite()
    await expect(registration).resolves.toEqual({ state: 'registered' })
    expect(register).toHaveBeenCalledTimes(1)

    expect(withSwHiddenSubjectCodes({ type: 'GET_MEDIA_CACHE_STATUS' }, [])).toEqual({
      type: 'GET_MEDIA_CACHE_STATUS',
      hiddenSubjectCodes: [],
    })
    setSwHiddenSubjectCodes([])
    expect(withSwHiddenSubjectCodes({ type: 'GET_MEDIA_CACHE_STATUS' })).toEqual({
      type: 'GET_MEDIA_CACHE_STATUS',
      hiddenSubjectCodes: [],
    })
  })
})
