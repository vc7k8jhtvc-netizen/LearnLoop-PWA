import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PendingCloudClear, SyncCredentials, SyncableProgress } from '../types'

const storageMocks = vi.hoisted(() => ({
  requestPersistentStorage: vi.fn(),
  loadSettings: vi.fn(),
  loadProgress: vi.fn(),
  loadSyncCredentials: vi.fn(),
  loadCloudClearOperations: vi.fn(),
  saveProgress: vi.fn(),
  saveSettings: vi.fn(),
}))

vi.mock('../lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/storage')>()
  return {
    ...actual,
    requestPersistentStorage: storageMocks.requestPersistentStorage,
    loadSettings: storageMocks.loadSettings,
    loadProgress: storageMocks.loadProgress,
    loadSyncCredentials: storageMocks.loadSyncCredentials,
    loadCloudClearOperations: storageMocks.loadCloudClearOperations,
    saveProgress: storageMocks.saveProgress,
    saveSettings: storageMocks.saveSettings,
  }
})

const swMocks = vi.hoisted(() => ({
  getStatus: vi.fn(),
  subscribe: vi.fn<(listener: (status: { state: string; reason?: string }) => void) => () => void>(),
  register: vi.fn(),
  apply: vi.fn(),
  check: vi.fn(),
}))

vi.mock('../lib/swRegister', () => ({
  getSwStatus: swMocks.getStatus,
  subscribeSwStatus: swMocks.subscribe,
  registerAppServiceWorker: swMocks.register,
  applyServiceWorkerUpdate: swMocks.apply,
  checkForServiceWorkerUpdate: swMocks.check,
}))

import { useAppHydration } from '../components/app/useAppHydration'
import { useAppSubjectStats } from '../components/app/useAppSubjectStats'
import { useSwLifecycle } from '../components/app/useSwLifecycle'
import { useHashRoute } from '../hooks/useHashRoute'
import { createEmptyProgress } from '../lib/merge'
import { buildSettledRunFromActive } from '../lib/runBuilder'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type { ActiveRun } from '../types'
import { MiniEvent, type MiniDomHandle, flushMicrotasks, installMiniDom, renderHook } from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

describe('App state hooks', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    storageMocks.requestPersistentStorage.mockReset()
    storageMocks.loadSettings.mockReset()
    storageMocks.loadProgress.mockReset()
    storageMocks.loadSyncCredentials.mockReset()
    storageMocks.loadCloudClearOperations.mockReset()
    storageMocks.saveProgress.mockReset()
    storageMocks.saveSettings.mockReset()
    swMocks.getStatus.mockReset()
    swMocks.subscribe.mockReset()
    swMocks.register.mockReset()
    swMocks.apply.mockReset()
    swMocks.check.mockReset().mockResolvedValue(false)
  })

  afterEach(() => {
    dom.teardown()
    vi.restoreAllMocks()
  })

  it('hydrates local progress, migrates legacy starred tables, and clears the legacy settings field', async () => {
    const initialProgress = createEmptyProgress()
    const creds: SyncCredentials = { githubToken: 'github_pat_hydrate', syncPassphrase: 'hydrate-passphrase' }
    const pending: PendingCloudClear[] = []
    storageMocks.loadSettings.mockResolvedValue({
      ...DEFAULT_LOCAL_SETTINGS,
      starredTableIds: ['fire_technical:table-1'],
    })
    storageMocks.loadProgress.mockResolvedValue(initialProgress)
    storageMocks.loadSyncCredentials.mockResolvedValue(creds)
    storageMocks.loadCloudClearOperations.mockResolvedValue(pending)
    storageMocks.saveProgress.mockImplementation(async (progress: SyncableProgress) => ({
      revision: 1,
      idbSaved: true,
      localSaved: false,
      data: progress,
    }))
    storageMocks.saveSettings.mockResolvedValue(undefined)

    const progressRef = { current: createEmptyProgress() }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } }
    const syncCredsRef = { current: { githubToken: '', syncPassphrase: '' } }
    const setProgress = vi.fn((next: SyncableProgress) => {
      progressRef.current = next
    })
    const setSettings = vi.fn()
    const setSyncCreds = vi.fn()
    const hydratePendingCloudClear = vi.fn()
    const setHydrated = vi.fn()
    const notify = vi.fn()

    const hook = renderHook(
      () =>
        useAppHydration({
          externalSyncSeqRef: { current: 0 },
          progressRef,
          settingsRef,
          syncCredsRef,
          setProgress,
          setSettings,
          setSyncCreds,
          hydratePendingCloudClear,
          setHydrated,
          notify,
        }),
      {},
      dom,
    )
    await flushMicrotasks()

    expect(storageMocks.requestPersistentStorage).toHaveBeenCalledTimes(1)
    expect(progressRef.current.starredTables?.['fire_technical:table-1']?.starred).toBe(true)
    expect(setSettings).toHaveBeenCalledWith(
      expect.not.objectContaining({
        starredTableIds: expect.anything(),
      }),
    )
    expect(setSyncCreds).toHaveBeenCalledWith(creds)
    expect(hydratePendingCloudClear).toHaveBeenCalledWith(pending)
    expect(setHydrated).toHaveBeenCalledWith(true)
    hook.unmount()
    expect(notify).not.toHaveBeenCalled()
  })

  it('still marks hydration complete and reports an error when local reads fail', async () => {
    storageMocks.loadSettings.mockRejectedValue(new Error('storage blocked'))
    const setHydrated = vi.fn()
    const notify = vi.fn()
    const hook = renderHook(
      () =>
        useAppHydration({
          externalSyncSeqRef: { current: 0 },
          progressRef: { current: createEmptyProgress() },
          settingsRef: { current: { ...DEFAULT_LOCAL_SETTINGS } },
          syncCredsRef: { current: { githubToken: '', syncPassphrase: '' } },
          setProgress: vi.fn(),
          setSettings: vi.fn(),
          setSyncCreds: vi.fn(),
          hydratePendingCloudClear: vi.fn(),
          setHydrated,
          notify,
        }),
      {},
      dom,
    )
    await flushMicrotasks()
    expect(setHydrated).toHaveBeenCalledWith(true)
    expect(notify).toHaveBeenCalledWith('storage blocked', 'error')
    hook.unmount()
  })

  it('builds canonical subject statistics for loaded packs', () => {
    const pack = makeSampleSubjectPack()
    const activeRun: ActiveRun = {
      id: 'stats-run',
      subjectCode: pack.subject.code,
      title: '统计测试',
      subtitle: '1 题',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [1],
      currentIndex: 0,
      currentIndexUpdatedAt: 1,
      drafts: {
        1: {
          selected: ['A'],
          excluded: [],
          note: '',
          flagged: false,
          updatedAt: 1,
          revealed: true,
        },
      },
      createdAt: 1,
      updatedAt: 1,
    }
    const settled = buildSettledRunFromActive(activeRun, pack, {}, { now: 2 }).settled
    expect(settled).toBeDefined()
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      settledRuns: { [activeRun.id]: settled! },
    }
    const hook = renderHook(
      (props) => useAppSubjectStats(props),
      { progress, progressRef: { current: progress }, packs: { fire_technical: pack } },
      dom,
    )
    const stats = hook.result.current.statsBySubject.fire_technical
    expect(stats.get(1)?.canonicalId).toBe(1)
  })

  it('tracks SW status, retries, applies updates, and unsubscribes on unmount', async () => {
    const statusListeners: Array<(status: { state: string; reason?: string }) => void> = []
    const unsubscribe = vi.fn()
    swMocks.getStatus.mockReturnValue({ state: 'registered' })
    swMocks.subscribe.mockImplementation((listener) => {
      statusListeners.push(listener)
      return unsubscribe
    })
    swMocks.register.mockResolvedValue({ state: 'registered' })
    swMocks.apply.mockReturnValue(true)
    const notify = vi.fn()
    const hook = renderHook((props) => useSwLifecycle(props), { notify }, dom)

    expect(hook.result.current.swStatus).toEqual({ state: 'registered' })
    statusListeners[0]?.({ state: 'failed', reason: 'register rejected' })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('离线缓存不可用'), 'error', 6000)

    await hook.result.current.handleRetrySw()
    expect(swMocks.register).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('开发模式'), 'info')
    expect(notify).not.toHaveBeenCalledWith(expect.stringContaining('离线缓存已重新启用'), 'success')

    hook.result.current.handleApplySwUpdate()
    expect(swMocks.apply).toHaveBeenCalledTimes(1)
    hook.result.current.dismissSwUpdate()
    expect(hook.result.current.swUpdateDismissed).toBe(true)

    statusListeners[0]?.({ state: 'update_available' })
    expect(hook.result.current.swUpdateDismissed).toBe(false)
    statusListeners[0]?.({ state: 'registered' })
    expect(hook.result.current.swStatus).toEqual({ state: 'registered' })

    hook.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('records push origin in history state and reports safe back targets across replace/back', () => {
    const locationObj = dom.window.location as { hash: string }
    locationObj.hash = '#/home'
    const entries: Array<{ url: string; state: unknown }> = [{ url: '#/home', state: null }]
    let index = 0
    const historyMock = {
      get state() {
        return entries[index]?.state ?? null
      },
      pushState(state: unknown, _title: string, url?: string | URL | null) {
        const nextUrl = typeof url === 'string' ? url : ''
        entries.splice(index + 1)
        entries.push({ url: nextUrl, state })
        index = entries.length - 1
        locationObj.hash = nextUrl
      },
      replaceState(state: unknown, _title: string, url?: string | URL | null) {
        const nextUrl = typeof url === 'string' ? url : entries[index].url
        entries[index] = { url: nextUrl, state }
        locationObj.hash = nextUrl
      },
      back() {
        if (index <= 0) return
        index -= 1
        locationObj.hash = entries[index].url
        dom.document.windowTarget.dispatchEvent(new MiniEvent('popstate'))
      },
    }
    dom.window.history = historyMock
    const hook = renderHook(() => useHashRoute(), undefined, dom)
    const practiceRoute = { view: 'practice' as const, runId: 'r1', settled: false }

    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(false)
    hook.result.current.navigateRoute(practiceRoute)
    expect(entries.map((entry) => entry.url)).toEqual(['#/home', '#/practice/r1'])
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)
    expect(hook.result.current.canGoBackTo({ view: 'history' })).toBe(false)

    // Settling replaces the practice entry but keeps the original push origin.
    hook.result.current.navigateRoute({ view: 'practice', runId: 'r1', settled: true }, { replace: true })
    expect(entries.map((entry) => entry.url)).toEqual(['#/home', '#/practice/r1/settled'])
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)

    historyMock.back()
    expect(hook.result.current.route).toEqual({ view: 'home' })
    hook.unmount()
  })

  it('treats direct deep links without persisted app history state as unsafe to back into', () => {
    const locationObj = dom.window.location as { hash: string }
    locationObj.hash = '#/practice/deep-link'
    dom.window.history = {
      state: null,
      pushState: vi.fn(),
      replaceState: vi.fn(),
      back: vi.fn(),
    }
    const hook = renderHook(() => useHashRoute(), undefined, dom)
    expect(hook.result.current.route).toEqual({ view: 'practice', runId: 'deep-link', settled: false })
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(false)
    hook.unmount()
  })

  it('resets window scroll and scrolling element to the top', async () => {
    const { resetWindowScrollToTop } = await import('../App')
    const scrollTo = vi.fn()
    dom.window.scrollTo = scrollTo
    const scrollingElement = dom.document.createElement('div')
    ;(scrollingElement as unknown as { scrollTop: number }).scrollTop = 600
    Object.defineProperty(dom.document, 'scrollingElement', { configurable: true, value: scrollingElement })
    resetWindowScrollToTop()
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' })
    expect((scrollingElement as unknown as { scrollTop: number }).scrollTop).toBe(0)
  })
})
