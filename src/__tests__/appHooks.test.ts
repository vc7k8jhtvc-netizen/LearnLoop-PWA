import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActionDialog } from '../components/ActionDialog'
import { useCloudSync } from '../hooks/useCloudSync'
import { useDebouncedNote } from '../hooks/useDebouncedNote'
import { useDebouncedTextAnswer } from '../hooks/useDebouncedTextAnswer'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { useHashRoute } from '../hooks/useHashRoute'
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe'
import { usePracticeShortcuts } from '../hooks/usePracticeShortcuts'
import { usePracticeTimer } from '../hooks/usePracticeTimer'
import { useReviewRefreshSchedule } from '../hooks/useReviewRefreshClock'
import { useSubjectPacks } from '../hooks/useSubjectPacks'
import { useThemeMode } from '../hooks/useThemeMode'
import { collectHiddenSubjectCodesWithRecords, resolveNeededSubjectCodes } from '../lib/examFocus'
import { clearPendingPassphraseRotation, savePendingPassphraseRotation } from '../lib/githubSync/pendingRotation'
import { createEmptyProgress } from '../lib/merge'
import { clearPackCache } from '../lib/packLoader'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type {
  FontScale,
  LocalSettings,
  ManifestSubject,
  PackManifest,
  PendingCloudClear,
  ResolvedTheme,
  SubjectPack,
  SyncableProgress,
  ThemeMode,
} from '../types'
import {
  MiniEvent,
  type MiniDomHandle,
  flushMicrotasks,
  installMiniDom,
  renderComponent,
  renderHook,
} from './helpers/miniDom'
import { makeSampleSubjectPack, shortSha256 } from './helpers/testPackFixture'

const cloudSyncRuntimeMock = vi.hoisted(() => ({
  constructorError: null as Error | null,
  constructorOptions: undefined as unknown,
  methods: {
    start: vi.fn(),
    dispose: vi.fn(),
    onStartup: vi.fn(),
    runSync: vi.fn().mockResolvedValue(undefined),
    rotatePassphrase: vi.fn().mockResolvedValue(undefined),
    hydratePendingCloudClear: vi.fn(),
    registerPendingCloudClear: vi.fn().mockResolvedValue(undefined),
    onLocalProgressMutated: vi.fn(),
    onExternalProgressReset: vi.fn(),
    onSyncConfigChanged: vi.fn(),
    onExitPractice: vi.fn(),
  },
}))

vi.mock('../features/cloudSync/runtime', () => ({
  CloudSyncRuntime: class {
    constructor(options: unknown) {
      if (cloudSyncRuntimeMock.constructorError) throw cloudSyncRuntimeMock.constructorError
      cloudSyncRuntimeMock.constructorOptions = options
    }

    start() {
      cloudSyncRuntimeMock.methods.start()
    }

    dispose() {
      cloudSyncRuntimeMock.methods.dispose()
    }

    onStartup() {
      cloudSyncRuntimeMock.methods.onStartup()
    }

    runSync(...args: unknown[]) {
      return cloudSyncRuntimeMock.methods.runSync(...args)
    }

    rotatePassphrase(...args: unknown[]) {
      return cloudSyncRuntimeMock.methods.rotatePassphrase(...args)
    }

    hydratePendingCloudClear(...args: unknown[]) {
      return cloudSyncRuntimeMock.methods.hydratePendingCloudClear(...args)
    }

    registerPendingCloudClear(...args: unknown[]) {
      return cloudSyncRuntimeMock.methods.registerPendingCloudClear(...args)
    }

    onLocalProgressMutated(...args: unknown[]) {
      return cloudSyncRuntimeMock.methods.onLocalProgressMutated(...args)
    }

    onExternalProgressReset(...args: unknown[]) {
      return cloudSyncRuntimeMock.methods.onExternalProgressReset(...args)
    }

    onSyncConfigChanged(...args: unknown[]) {
      return cloudSyncRuntimeMock.methods.onSyncConfigChanged(...args)
    }

    onExitPractice(...args: unknown[]) {
      return cloudSyncRuntimeMock.methods.onExitPractice(...args)
    }
  },
}))

const realSetTimeout = globalThis.setTimeout

async function waitUntil(predicate: () => boolean, timeoutMs = 1500) {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for async condition in app hook test')
    }
    await new Promise<void>((resolve) => realSetTimeout(resolve, 2))
  }
}

function createSubjectPackPreloadFixture() {
  const pack1 = makeSampleSubjectPack()
  const makePack = (code: string, name: string, shortName: string): SubjectPack => ({
    ...pack1,
    subject: { code, name, shortName, exam: '一级注册消防工程师' },
  })
  const pack2 = makePack('other_safety', '其他安全', '其他安全')
  const pack3 = makePack('other_safety_mock', '其他安全模拟', '其他安全模拟')
  const pack4 = makePack('fire_comprehensive', '消防安全技术综合能力', '综合能力')
  const pack5 = makePack('fire_case', '消防安全案例分析', '案例分析')
  const pack1Json = JSON.stringify(pack1)
  const pack2Json = JSON.stringify(pack2)
  const pack3Json = JSON.stringify(pack3)
  const pack4Json = JSON.stringify(pack4)
  const pack5Json = JSON.stringify(pack5)
  const sub1: ManifestSubject = {
    code: 'fire_technical',
    name: pack1.subject.name,
    shortName: pack1.subject.shortName,
    exam: pack1.subject.exam,
    file: 'data/fire_technical.json',
    sha: shortSha256(pack1Json),
    questionCount: pack1.questions.length,
    eligibleCount: 3,
    kpCount: pack1.knowledgePoints.length,
    years: pack1.years,
  }
  const sub2: ManifestSubject = {
    ...sub1,
    code: 'other_safety',
    name: pack2.subject.name,
    shortName: pack2.subject.shortName,
    file: 'data/other_safety.json',
    sha: shortSha256(pack2Json),
  }
  const sub3: ManifestSubject = {
    ...sub1,
    code: 'other_safety_mock',
    name: pack3.subject.name,
    shortName: pack3.subject.shortName,
    file: 'data/other_safety_mock.json',
    sha: shortSha256(pack3Json),
  }
  const sub4: ManifestSubject = {
    ...sub1,
    code: 'fire_comprehensive',
    name: pack4.subject.name,
    shortName: pack4.subject.shortName,
    file: 'data/fire_comprehensive.json',
    sha: shortSha256(pack4Json),
  }
  const sub5: ManifestSubject = {
    ...sub1,
    code: 'fire_case',
    name: pack5.subject.name,
    shortName: pack5.subject.shortName,
    file: 'data/fire_case.json',
    sha: shortSha256(pack5Json),
  }
  const manifest: PackManifest = {
    schemaVersion: 1,
    updatedAt: '2026-12-07',
    subjects: [sub1, sub2, sub3, sub4, sub5],
  }
  const state: {
    failSub2: boolean
    deferSub3: boolean
    resolveDeferredSub3: ((res: Response) => void) | null
  } = { failSub2: true, deferSub3: false, resolveDeferredSub3: null }
  const requestedUrls: string[] = []
  const jsonResponse = (body: string, status = 200) =>
    new Response(body, { status, headers: { 'content-type': 'application/json' } })

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url.includes('manifest.json')) return jsonResponse(JSON.stringify(manifest))
      if (url.includes('fire_technical.json')) return jsonResponse(pack1Json)
      if (url.includes('other_safety_mock.json')) {
        if (state.deferSub3) {
          return await new Promise<Response>((resolve) => {
            state.resolveDeferredSub3 = resolve
          })
        }
        return jsonResponse(pack3Json)
      }
      if (url.includes('other_safety.json'))
        return state.failSub2 ? new Response('unavailable', { status: 503 }) : jsonResponse(pack2Json)
      if (url.includes('fire_comprehensive.json')) return jsonResponse(pack4Json)
      if (url.includes('fire_case.json')) return jsonResponse(pack5Json)
      return new Response('not found', { status: 404 })
    }),
  )

  return {
    pack1,
    pack2,
    pack3,
    pack4,
    pack5,
    packJsons: [pack1Json, pack2Json, pack3Json, pack4Json, pack5Json],
    sub1,
    sub2,
    sub3,
    sub4,
    sub5,
    manifest,
    state,
    requestedUrls,
  }
}

describe('App & practice hooks with MiniDOM', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    cloudSyncRuntimeMock.constructorError = null
    cloudSyncRuntimeMock.constructorOptions = undefined
    clearPackCache()
    void clearPendingPassphraseRotation()
    dom.teardown()
  })

  it('synchronizes theme, meta tags, and OS color scheme via useThemeMode', () => {
    const onUpdateTheme = vi.fn()
    const { result, rerender, unmount } = renderHook(
      (props: {
        themeSetting: ThemeMode
        fontScale: FontScale | undefined
        onUpdateTheme: (t: ResolvedTheme) => void
      }) => useThemeMode(props),
      { themeSetting: 'system', fontScale: 'large', onUpdateTheme },
      dom,
    )
    expect(result.current.theme).toBe('light')
    expect(dom.document.documentElement.dataset.theme).toBe('light')
    expect(dom.document.documentElement.dataset.fontScale).toBe('large')

    dom.setMatchMediaDark(true)
    dom.flushRaf()
    expect(result.current.theme).toBe('dark')
    expect(dom.document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#070a10')
    expect(
      dom.document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.getAttribute('content'),
    ).toBe('black-translucent')

    result.current.toggleTheme()
    expect(onUpdateTheme).toHaveBeenCalledWith('light')
    rerender({ themeSetting: 'light', fontScale: undefined, onUpdateTheme })
    expect(dom.document.documentElement.dataset.fontScale).toBe('normal')
    unmount()
  })

  it('manages hash route push/replace/popstate via useHashRoute', () => {
    ;(dom.window.location as { hash: string }).hash = '#/home?tab=bank'
    const { result, unmount } = renderHook(() => useHashRoute(), undefined, dom)
    expect(result.current.route).toEqual({ view: 'home', tab: 'bank' })

    result.current.navigateRoute({ view: 'settings' })
    expect((dom.window.location as { hash: string }).hash).toBe('#/settings')
    expect(result.current.route).toEqual({ view: 'settings' })

    result.current.navigateRoute({ view: 'practice', runId: 'r 1', settled: true }, { replace: true })
    expect((dom.window.location as { hash: string }).hash).toBe('#/practice/r%201/settled')

    ;(dom.window.location as { hash: string }).hash = '#/history'
    dom.document.windowTarget.dispatchEvent(new MiniEvent('hashchange'))
    expect(result.current.route).toEqual({ view: 'history' })
    unmount()
  })

  it('only schedules user-hidden subjects with related progress records on history/settings views (P3-4)', () => {
    const subjects: ManifestSubject[] = ['other_safety', 'fire_technical', 'fire_comprehensive', 'fire_case'].map(
      (code) => ({
        code,
        name: code,
        shortName: code,
        exam: '一级注册消防工程师',
        file: `data/${code}.json`,
        sha: 'abcdef123456',
        questionCount: 1,
        eligibleCount: 1,
        kpCount: 1,
        years: ['2026'],
      }),
    )
    const empty = createEmptyProgress()
    expect([...collectHiddenSubjectCodesWithRecords(empty)]).toEqual([])
    // No subject is hidden by default: history/settings load every subject.
    expect(
      resolveNeededSubjectCodes({
        subjects,
        view: 'settings',
        focusedSubjectCode: 'other_safety',
        hiddenRecordSubjectCodes: collectHiddenSubjectCodesWithRecords(empty),
      }),
    ).toEqual(['other_safety', 'fire_technical', 'fire_comprehensive', 'fire_case'])
    expect(
      resolveNeededSubjectCodes({
        subjects,
        view: 'settings',
        focusedSubjectCode: 'other_safety',
        hiddenSubjectCodes: ['fire_comprehensive'],
        hiddenRecordSubjectCodes: collectHiddenSubjectCodesWithRecords(empty, ['fire_comprehensive']),
      }),
    ).toEqual(['other_safety', 'fire_technical', 'fire_case'])

    const withRuns: SyncableProgress = createEmptyProgress()
    withRuns.settledRuns.r1 = {
      id: 'r1',
      subjectCode: 'fire_technical',
      title: '旧记录',
      subtitle: '',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [1],
      items: [],
      totalScore: 0,
      maxScore: 1,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    withRuns.activeRuns.r2 = {
      id: 'r2',
      subjectCode: 'fire_case',
      title: '进行中',
      subtitle: '',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [1],
      currentIndex: 0,
      drafts: {},
      createdAt: 1,
      updatedAt: 1,
    }
    withRuns.activeRuns.r3 = { ...withRuns.activeRuns.r2, id: 'r3', subjectCode: 'other_safety' }
    const userHidden = ['fire_technical', 'fire_case', 'fire_comprehensive']
    expect([...collectHiddenSubjectCodesWithRecords(withRuns)]).toEqual([])
    const hidden = collectHiddenSubjectCodesWithRecords(withRuns, userHidden)
    expect([...hidden].sort()).toEqual(['fire_case', 'fire_technical'])
    expect(
      resolveNeededSubjectCodes({
        subjects,
        view: 'history',
        focusedSubjectCode: 'other_safety',
        hiddenSubjectCodes: userHidden,
        hiddenRecordSubjectCodes: hidden,
      }),
    ).toEqual(['other_safety', 'fire_technical', 'fire_case'])
    expect(
      resolveNeededSubjectCodes({
        subjects,
        view: 'practice',
        focusedSubjectCode: 'other_safety',
        practiceSubjectCode: 'fire_comprehensive',
        hiddenSubjectCodes: userHidden,
      }),
    ).toEqual(['other_safety', 'fire_comprehensive'])
    expect(
      resolveNeededSubjectCodes({
        subjects,
        view: 'home',
        focusedSubjectCode: 'other_safety',
      }),
    ).toEqual(['other_safety'])
  })

  it('loads manifest and subject packs and retries failures via useSubjectPacks', async () => {
    const pack = makeSampleSubjectPack()
    const packJson = JSON.stringify(pack)
    const manifest: PackManifest = {
      schemaVersion: 1,
      updatedAt: '2026-12-07',
      subjects: [
        {
          code: 'fire_technical',
          name: pack.subject.name,
          shortName: pack.subject.shortName,
          exam: pack.subject.exam,
          file: 'data/fire_technical.json',
          sha: shortSha256(packJson),
          questionCount: pack.questions.length,
          eligibleCount: 3,
          kpCount: pack.knowledgePoints.length,
          years: pack.years,
        },
      ],
    }

    let manifestAttempts = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('manifest.json') && manifestAttempts < 2) {
          manifestAttempts += 1
          return new Response('server error', { status: 500 })
        }
        if (url.includes('manifest.json')) {
          return new Response(JSON.stringify(manifest), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('fire_technical.json')) {
          return new Response(packJson, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response('not found', { status: 404 })
      }),
    )

    const notify = vi.fn()
    const setCurrentSubjectCode = vi.fn()
    const currentSubjectCodeRef = { current: 'fire_technical' }

    const { result, unmount } = renderHook(
      (props) => useSubjectPacks(props),
      { currentSubjectCodeRef, setCurrentSubjectCode, notify },
      dom,
    )

    await vi.waitFor(() => {
      expect(result.current.initError).toBeTruthy()
    })

    result.current.handleRetryBootstrap()
    await vi.waitFor(() => {
      expect(result.current.initError).toBeNull()
      expect(result.current.packs.fire_technical?.questions).toHaveLength(4)
    })

    result.current.handleRetrySubject('unknown_subject')
    unmount()
  })

  it('falls back an unknown active subject and schedules idle preload only after the SW delay', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    createSubjectPackPreloadFixture()
    const cancelIdleSpy = vi.fn()
    const requestIdleSpy = vi.fn((cb: () => void) => {
      globalThis.setTimeout(cb, 50)
      return 42
    })
    dom.window.requestIdleCallback = requestIdleSpy
    dom.window.cancelIdleCallback = cancelIdleSpy
    const getReg = vi.fn(async () => ({ installing: {} }))
    vi.stubGlobal('navigator', { serviceWorker: { controller: null, getRegistration: getReg } })

    const notify = vi.fn()
    const setCode = vi.fn()
    const codeRef = { current: 'nonexistent_code' }
    const hook = renderHook(
      (props) => useSubjectPacks(props),
      { currentSubjectCodeRef: codeRef, setCurrentSubjectCode: setCode, notify },
      dom,
    )
    await waitUntil(() => Boolean(hook.result.current.packs.fire_technical) && getReg.mock.calls.length > 0)
    expect(codeRef.current).toBe('fire_technical')
    expect(setCode).toHaveBeenCalledWith('fire_technical')
    expect(hook.result.current.loadingManifest).toBe(false)

    await vi.advanceTimersByTimeAsync(2500)
    expect(requestIdleSpy).toHaveBeenCalledTimes(1)
    hook.unmount()
    expect(cancelIdleSpy).toHaveBeenCalledWith(42)
  })

  it('preloads visible subjects on the timer fallback, honors hidden subjects, and retries failures', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { sub1, sub2, state, requestedUrls } = createSubjectPackPreloadFixture()
    delete dom.window.requestIdleCallback
    delete dom.window.cancelIdleCallback
    const getReg = vi.fn(async () => {
      throw new Error('SW disabled')
    })
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      connection: { saveData: false, effectiveType: '4g', type: 'wifi' },
      serviceWorker: { controller: null, getRegistration: getReg },
    })

    const notify = vi.fn()
    const codeRef = { current: 'fire_technical' }
    const hook = renderHook(
      (props) => useSubjectPacks(props),
      {
        currentSubjectCodeRef: codeRef,
        setCurrentSubjectCode: vi.fn(),
        notify,
        hiddenSubjectCodes: ['fire_comprehensive', 'fire_case'],
      },
      dom,
    )
    await waitUntil(() => Boolean(hook.result.current.packs.fire_technical) && getReg.mock.calls.length > 0)
    await vi.advanceTimersByTimeAsync(1200)
    await waitUntil(
      () =>
        Boolean(hook.result.current.packErrors.other_safety) && Boolean(hook.result.current.packs.other_safety_mock),
    )
    expect(notify).not.toHaveBeenCalled()
    expect(hook.result.current.packs.fire_comprehensive).toBeUndefined()
    expect(hook.result.current.packs.fire_case).toBeUndefined()
    expect(requestedUrls.some((url) => url.includes('fire_comprehensive'))).toBe(false)
    expect(requestedUrls.some((url) => url.includes('fire_case'))).toBe(false)

    expect(await hook.result.current.loadSingleSubject(sub1)).toBe(hook.result.current.packs.fire_technical)
    codeRef.current = 'other_safety'
    await hook.result.current.loadSingleSubject(sub2)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('HTTP 503'), 'error')
    state.failSub2 = false
    hook.result.current.handleRetrySubject('other_safety')
    await waitUntil(() => Boolean(hook.result.current.packs.other_safety))
    expect(hook.result.current.packErrors.other_safety).toBeUndefined()
    expect(hook.result.current.packs.other_safety?.questions).toHaveLength(4)
    hook.unmount()
  })

  it('dedupes concurrent uncached subject-pack loads', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { pack3, packJsons, sub3, state } = createSubjectPackPreloadFixture()
    state.deferSub3 = true
    clearPackCache()
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: null, getRegistration: vi.fn(async () => undefined) },
      connection: { saveData: false, effectiveType: '4g' },
    })
    const hook = renderHook(
      (props) => useSubjectPacks(props),
      {
        currentSubjectCodeRef: { current: 'fire_technical' },
        setCurrentSubjectCode: vi.fn(),
        notify: vi.fn(),
      },
      dom,
    )
    await waitUntil(() => Boolean(hook.result.current.packs.fire_technical))
    const first = hook.result.current.loadSingleSubject(sub3)
    const second = hook.result.current.loadSingleSubject(sub3)
    expect(await second).toBeNull()
    await waitUntil(() => Boolean(state.resolveDeferredSub3))
    state.resolveDeferredSub3?.(
      new Response(packJsons[2], { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    expect(await first).not.toBeNull()
    expect(pack3.subject.code).toBe('other_safety_mock')
    hook.unmount()
  })

  it('skips background preload when saveData is enabled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { manifest, packJsons } = createSubjectPackPreloadFixture()
    vi.stubGlobal('navigator', {
      serviceWorker: { controller: null, getRegistration: vi.fn(async () => undefined) },
      connection: { saveData: true, effectiveType: '4g' },
    })
    const loadedUrls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        loadedUrls.push(url)
        if (url.includes('manifest.json')) {
          return new Response(JSON.stringify(manifest), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(packJsons[0], { status: 200, headers: { 'content-type': 'application/json' } })
      }),
    )
    const hook = renderHook(
      (props) => useSubjectPacks(props),
      {
        currentSubjectCodeRef: { current: 'fire_technical' },
        setCurrentSubjectCode: vi.fn(),
        notify: vi.fn(),
      },
      dom,
    )
    await waitUntil(() => Boolean(hook.result.current.packs.fire_technical))
    await vi.advanceTimersByTimeAsync(5000)
    expect(hook.result.current.packs.other_safety).toBeUndefined()
    expect(loadedUrls.some((url) => url.includes('other_safety'))).toBe(false)
    hook.unmount()
  })
  it('does not idle-prefetch user-hidden subjects when another subject is current', async () => {
    const realSetTimeout = globalThis.setTimeout
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const packBase = makeSampleSubjectPack()
    const visiblePack: SubjectPack = {
      ...packBase,
      subject: {
        code: 'other_safety',
        name: '其他安全',
        shortName: '其他安全',
        exam: '一级注册消防工程师',
      },
    }
    const hiddenCodes = ['fire_technical', 'fire_comprehensive', 'fire_case'] as const
    const hiddenPacks = Object.fromEntries(
      hiddenCodes.map((code) => [
        code,
        {
          ...packBase,
          subject: { code, name: code, shortName: code, exam: '一级注册消防工程师' },
        } as SubjectPack,
      ]),
    ) as Record<(typeof hiddenCodes)[number], SubjectPack>
    const visibleJson = JSON.stringify(visiblePack)
    const makeSub = (code: string, json: string, file: string): ManifestSubject => ({
      code,
      name: code,
      shortName: code,
      exam: '一级注册消防工程师',
      file,
      sha: shortSha256(json),
      questionCount: packBase.questions.length,
      eligibleCount: 3,
      kpCount: packBase.knowledgePoints.length,
      years: packBase.years,
    })
    const manifest: PackManifest = {
      schemaVersion: 1,
      updatedAt: '2026-12-07',
      subjects: [
        makeSub('other_safety', visibleJson, 'data/other_safety.json'),
        ...hiddenCodes.map((code) => makeSub(code, JSON.stringify(hiddenPacks[code]), `data/${code}.json`)),
      ],
    }
    const requested: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        requested.push(url)
        if (url.includes('manifest.json')) {
          return new Response(JSON.stringify(manifest), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.includes('other_safety.json')) {
          return new Response(visibleJson, { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response(visibleJson, { status: 200, headers: { 'content-type': 'application/json' } })
      }),
    )
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      connection: { saveData: false, effectiveType: '4g', type: 'wifi' },
      serviceWorker: {
        controller: null,
        getRegistration: vi.fn(async () => undefined),
      },
    })
    clearPackCache()
    const hook = renderHook(
      (props) => useSubjectPacks(props),
      {
        currentSubjectCodeRef: { current: 'other_safety' },
        setCurrentSubjectCode: vi.fn(),
        notify: vi.fn(),
        hiddenSubjectCodes: hiddenCodes,
      },
      dom,
    )
    const waitUntil = async (predicate: () => boolean, timeoutMs = 1500) => {
      const start = Date.now()
      while (!predicate()) {
        if (Date.now() - start > timeoutMs) {
          throw new Error('Timed out waiting for async condition in useSubjectPacks hidden-subject test')
        }
        await new Promise<void>((resolve) => realSetTimeout(resolve, 2))
      }
    }
    await waitUntil(() => Boolean(hook.result.current.packs.other_safety))
    await vi.advanceTimersByTimeAsync(5000)
    expect(hook.result.current.packs.other_safety).toBeDefined()
    for (const code of hiddenCodes) {
      expect(hook.result.current.packs[code]).toBeUndefined()
      expect(requested.some((u) => u.includes(`/${code}.json`))).toBe(false)
    }
    hook.unmount()
  })

  it('debounces, flushes, and protects note edits via useDebouncedNote', () => {
    vi.useFakeTimers()
    const onCommitActiveNote = vi.fn()
    const onCommitSettledReviewNote = vi.fn()

    const { result, rerender, unmount } = renderHook(
      (props) => useDebouncedNote(props),
      {
        runId: 'run1',
        questionId: 1,
        canonicalId: 1,
        isSettled: false,
        committedNote: '初始',
        onCommitActiveNote,
        onCommitSettledReviewNote,
        debounceMs: 200,
      },
      dom,
    )

    result.current.handleNoteInput('修改中')
    expect(result.current.noteDraft).toBe('修改中')
    expect(result.current.noteDirty).toBe(true)

    vi.advanceTimersByTime(250)
    expect(onCommitActiveNote).toHaveBeenCalledWith('run1', 1, '修改中')

    // Context switch flushes pending edit before resetting
    result.current.handleNoteInput('待切题')
    rerender({
      runId: 'run1',
      questionId: 2,
      canonicalId: 2,
      isSettled: true,
      committedNote: '',
      onCommitActiveNote,
      onCommitSettledReviewNote,
      debounceMs: 200,
    })
    expect(onCommitActiveNote).toHaveBeenCalledWith('run1', 1, '待切题')

    // Visibility hide flushes settled note immediately
    result.current.handleNoteInput('复盘待刷盘')
    dom.document.visibilityState = 'hidden'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
    // Settled Q1 -> Q2 transition flushes Q1 review note to Q1 IDs and loads Q2 cleanly without bleed
    rerender({
      runId: 'run1',
      questionId: 20,
      canonicalId: 20,
      isSettled: true,
      committedNote: 'Q2复盘',
      onCommitActiveNote,
      onCommitSettledReviewNote,
      debounceMs: 200,
    })
    expect(onCommitSettledReviewNote).toHaveBeenCalledWith('run1', 2, 2, '复盘待刷盘')
    expect(result.current.noteDraft).toBe('Q2复盘')

    // Same-tick revert to stale prop value after an earlier flush stays dirty and schedules save
    rerender({
      runId: 'run1',
      questionId: 3,
      canonicalId: 3,
      isSettled: false,
      committedNote: '初始',
      onCommitActiveNote,
      onCommitSettledReviewNote,
      debounceMs: 200,
    })
    result.current.handleNoteInput('改1')
    vi.advanceTimersByTime(200)
    expect(onCommitActiveNote).toHaveBeenCalledWith('run1', 3, '改1')
    result.current.handleNoteInput('初始')
    expect(result.current.noteDirty).toBe(true)
    vi.advanceTimersByTime(200)
    expect(onCommitActiveNote).toHaveBeenLastCalledWith('run1', 3, '初始')
    unmount()
  })

  it('debounces, prevents bounceback, and flushes subjective text answers via useDebouncedTextAnswer', () => {
    vi.useFakeTimers()
    const onCommitTextAnswer = vi.fn()

    const { result, rerender, unmount } = renderHook(
      (props) => useDebouncedTextAnswer(props),
      {
        runId: 'run1',
        questionId: 10,
        isSettled: false,
        committedText: '初始作答',
        onCommitTextAnswer,
        debounceMs: 350,
      },
      dom,
    )

    result.current.handleTextInput('更新中')
    expect(result.current.textDraft).toBe('更新中')
    expect(result.current.textDirty).toBe(true)

    // Stale prop re-render while dirty must not bounce back draft
    rerender({
      runId: 'run1',
      questionId: 10,
      isSettled: false,
      committedText: '初始作答',
      onCommitTextAnswer,
      debounceMs: 350,
    })
    expect(result.current.textDraft).toBe('更新中')

    vi.advanceTimersByTime(350)
    expect(onCommitTextAnswer).toHaveBeenCalledWith('run1', 10, '更新中')

    // Context switch flushes pending edit before switching to next question
    result.current.handleTextInput('切题前待保存')
    rerender({
      runId: 'run1',
      questionId: 11,
      isSettled: false,
      committedText: '',
      onCommitTextAnswer,
      debounceMs: 350,
    })
    expect(onCommitTextAnswer).toHaveBeenCalledWith('run1', 10, '切题前待保存')
    expect(result.current.textDraft).toBe('')

    // Visibility hidden flushes pending edit immediately
    result.current.handleTextInput('切后台刷盘')
    dom.document.visibilityState = 'hidden'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
    expect(onCommitTextAnswer).toHaveBeenCalledWith('run1', 11, '切后台刷盘')

    // Same-tick revert to stale prop value after an earlier flush stays dirty and schedules save
    rerender({
      runId: 'run1',
      questionId: 12,
      isSettled: false,
      committedText: '初始作答',
      onCommitTextAnswer,
      debounceMs: 350,
    })
    result.current.handleTextInput('补充要点')
    vi.advanceTimersByTime(350)
    expect(onCommitTextAnswer).toHaveBeenCalledWith('run1', 12, '补充要点')
    result.current.handleTextInput('初始作答')
    expect(result.current.textDirty).toBe(true)
    vi.advanceTimersByTime(350)
    expect(onCommitTextAnswer).toHaveBeenLastCalledWith('run1', 12, '初始作答')
    unmount()
  })

  it('ticks, reminds at 30/10/0 minutes, pauses on hide, and switches modes via usePracticeTimer', () => {
    vi.useFakeTimers()
    let nowMs = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs)

    const onPersistElapsed = vi.fn()
    const onNotify = vi.fn()

    const { result, unmount } = renderHook(
      (props) => usePracticeTimer(props),
      {
        runId: 'mock1',
        initialElapsedMs: 0,
        timerLimitSec: 3600,
        isSettled: false,
        onPersistElapsed,
        onNotify,
      },
      dom,
    )

    expect(result.current.isCountdown).toBe(true)
    expect(result.current.displayMode).toBe('countdown')
    result.current.toggleDisplayMode()
    expect(result.current.displayMode).toBe('elapsed')
    result.current.toggleDisplayMode()
    expect(result.current.displayMode).toBe('hidden')
    result.current.toggleDisplayMode()
    expect(result.current.displayMode).toBe('countdown')

    // Advance within MAX_TICK_DELTA_MS steps to trigger 30m, 10m, 0m warnings
    const stepTo = (targetElapsedMs: number) => {
      const targetNow = 1000 + targetElapsedMs
      while (nowMs < targetNow) {
        nowMs = Math.min(targetNow, nowMs + 1000)
        vi.advanceTimersByTime(1000)
      }
    }
    stepTo(30 * 60_000 + 1000)
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('30 分钟'), 'info')
    stepTo(50 * 60_000 + 1000)
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('10 分钟'), 'info')
    stepTo(60 * 60_000 + 1000)
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('参考时间已到'), 'info')
    expect(result.current.isWarning).toBe(true)
    expect(result.current.displayText).toMatch(/^超时 \+00:01$/)

    // Visibility hidden pauses and persists
    dom.document.visibilityState = 'hidden'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
    expect(onPersistElapsed).toHaveBeenCalled()
    unmount()
  })

  it('handles keyboard shortcuts and input/modal guards via usePracticeShortcuts', () => {
    const onGoToIndex = vi.fn()
    const onToggleFlag = vi.fn()
    const onCheckStudyAnswer = vi.fn()
    const onSelectOption = vi.fn()
    const onExcludeOption = vi.fn()

    const { rerender, unmount } = renderHook(
      (props) => usePracticeShortcuts(props),
      {
        blocked: false,
        disableCharacterShortcuts: false,
        isSettled: false,
        hasActiveRun: true,
        isStudyMode: true,
        isRevealed: false,
        isSubjective: false,
        hasCurrentQuestion: true,
        currentIndex: 1,
        questionsLength: 3,
        displayedOptions: [
          { option: { id: 'B', text: 'opt B' }, displayLetter: 'A', originalId: 'B' },
          { option: { id: 'A', text: 'opt A' }, displayLetter: 'B', originalId: 'A' },
        ],
        hasSelected: true,
        isTimedRun: false,
        onGoToIndex,
        onToggleFlag,
        onCheckStudyAnswer,
        onSelectOption,
        onExcludeOption,
      },
      dom,
    )

    dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'a', bubbles: true, cancelable: true }))
    expect(onSelectOption).toHaveBeenCalledWith('B')

    dom.document.body.dispatchEvent(
      new MiniEvent('keydown', { key: 'B', shiftKey: true, bubbles: true, cancelable: true }),
    )
    expect(onExcludeOption).toHaveBeenCalledWith('A')

    dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'f', bubbles: true, cancelable: true }))
    expect(onToggleFlag).toHaveBeenCalledTimes(1)

    dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    expect(onGoToIndex).toHaveBeenCalledWith(0)

    dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    expect(onGoToIndex).toHaveBeenCalledWith(2)

    dom.document.body.dispatchEvent(new MiniEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(onCheckStudyAnswer).toHaveBeenCalledTimes(1)

    // Ctrl+Enter checks subjective answer even when target is the subjective textarea
    const textarea = dom.document.createElement('textarea')
    textarea.dataset.subjectiveAnswer = 'true'
    dom.document.body.appendChild(textarea)
    rerender({
      blocked: false,
      disableCharacterShortcuts: false,
      isSettled: false,
      hasActiveRun: true,
      isStudyMode: true,
      isRevealed: false,
      isSubjective: true,
      hasCurrentQuestion: true,
      currentIndex: 0,
      questionsLength: 3,
      displayedOptions: [],
      hasSelected: false,
      isTimedRun: false,
      onGoToIndex,
      onToggleFlag,
      onCheckStudyAnswer,
      onSelectOption,
      onExcludeOption,
    })
    textarea.dispatchEvent(new MiniEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(onCheckStudyAnswer).toHaveBeenCalledTimes(2)
    unmount()
  })

  it('traps focus, cycles Tab/Shift+Tab, handles Escape, and restores focus via useFocusTrap & ActionDialog', () => {
    const triggerBtn = dom.document.createElement('button')
    dom.document.body.appendChild(triggerBtn)
    triggerBtn.focus()

    const dialogEl = dom.document.createElement('div')
    const dialogRef = { current: dialogEl as unknown as HTMLElement }
    const b1 = dom.document.createElement('button')
    const b2 = dom.document.createElement('button')
    dialogEl.appendChild(b1)
    dialogEl.appendChild(b2)
    dom.document.body.appendChild(dialogEl)

    const onEscape = vi.fn()
    const { unmount } = renderHook(
      () =>
        useFocusTrap({
          active: true,
          containerRef: dialogRef,
          triggerEl: triggerBtn as unknown as HTMLElement,
          onEscape,
        }),
      undefined,
      dom,
    )
    dom.flushRaf()

    expect(dom.document.activeElement).toBe(b1)
    expect(dom.document.body.style.overflow).toBe('hidden')
    expect(dom.document.documentElement.style.overflow).toBe('hidden')

    // Shift+Tab on first focusable wraps to last
    dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true }))
    expect(dom.document.activeElement).toBe(b2)

    // Tab on last focusable wraps to first
    dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Tab', cancelable: true }))
    expect(dom.document.activeElement).toBe(b1)

    // Escape triggers onEscape
    dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(onEscape).toHaveBeenCalledTimes(1)

    unmount()
    expect(dom.document.activeElement).toBe(triggerBtn)
    expect(dom.document.body.style.overflow).toBe('')
    expect(dom.document.documentElement.style.overflow).toBe('')

    // Smoke-test ActionDialog backdrop dismiss & focus trap integration (portal mounts on document.body)
    const onCloseDialog = vi.fn()
    renderComponent(
      h(ActionDialog, {
        title: '确认弹窗',
        description: '说明',
        triggerEl: triggerBtn as unknown as HTMLElement,
        onClose: onCloseDialog,
        children: h('button', { type: 'button' }, '确定'),
      }),
      dom.container,
    )
    dom.flushRaf()
    expect(dom.document.querySelector('[role="dialog"]')).not.toBeNull()
    vi.useFakeTimers()
    dom.document.querySelector('.actionDialogBackdrop')?.click()
    vi.advanceTimersByTime(150)
    expect(onCloseDialog).toHaveBeenCalledTimes(1)
  })

  it('detects horizontal swipes and guards vertical scroll & edges via useHorizontalSwipe', () => {
    let perfNow = 100
    vi.spyOn(performance, 'now').mockImplementation(() => perfNow)

    const pane = dom.document.createElement('div')
    dom.document.body.appendChild(pane)
    const targetRef = { current: pane as unknown as HTMLElement }
    const onSwipeNext = vi.fn()
    const onSwipePrev = vi.fn()

    const { unmount } = renderHook(
      () =>
        useHorizontalSwipe({
          targetRef,
          enabled: true,
          blocked: false,
          contextKey: 'q:1',
          onSwipeNext,
          onSwipePrev,
        }),
      undefined,
      dom,
    )

    // Edge swipe (clientX < 20) ignored
    pane.dispatchEvent(new MiniEvent('touchstart', { touches: [{ clientX: 10, clientY: 200 }] }))
    pane.dispatchEvent(new MiniEvent('touchend', { changedTouches: [{ clientX: 150, clientY: 200 }] }))
    expect(onSwipePrev).not.toHaveBeenCalled()

    // Left swipe triggers next
    perfNow = 100
    pane.dispatchEvent(new MiniEvent('touchstart', { touches: [{ clientX: 280, clientY: 200 }] }))
    perfNow = 180
    pane.dispatchEvent(new MiniEvent('touchmove', { touches: [{ clientX: 230, clientY: 202 }] }))
    perfNow = 240
    pane.dispatchEvent(new MiniEvent('touchend', { changedTouches: [{ clientX: 160, clientY: 205 }] }))
    expect(onSwipeNext).toHaveBeenCalledTimes(1)

    // Right swipe triggers prev
    perfNow = 300
    pane.dispatchEvent(new MiniEvent('touchstart', { touches: [{ clientX: 100, clientY: 200 }] }))
    perfNow = 420
    pane.dispatchEvent(new MiniEvent('touchend', { changedTouches: [{ clientX: 240, clientY: 204 }] }))
    expect(onSwipePrev).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('schedules review refresh callbacks and mounts useCloudSync cleanly', () => {
    vi.useFakeTimers()
    const onRefresh = vi.fn()
    const now = Date.now()
    const { unmount: unmountReview } = renderHook(
      () => useReviewRefreshSchedule(now + 1000, now, onRefresh),
      undefined,
      dom,
    )
    vi.advanceTimersByTime(1100)
    expect(onRefresh).toHaveBeenCalledTimes(1)

    dom.document.visibilityState = 'visible'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
    expect(onRefresh).toHaveBeenCalledTimes(2)
    dom.document.windowTarget.dispatchEvent(new MiniEvent('pageshow'))
    expect(onRefresh).toHaveBeenCalledTimes(3)
    unmountReview()

    const progressRef = { current: createEmptyProgress() }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const syncCreds = { githubToken: '', syncPassphrase: '' }
    const syncCredsRef = { current: syncCreds }
    const onMissingCredentials = vi.fn()
    const { result: cloudRes, unmount: unmountCloud } = renderHook(
      (props) => useCloudSync(props),
      {
        progressRef,
        settingsRef,
        syncCreds,
        syncCredsRef,
        hydrated: true,
        persistSettingsOnly: async () => true,
        setProgress: vi.fn(),
        reconcileActiveRouteAfterMerge: vi.fn(),
        onMissingCredentials,
        confirmPlaintextMigration: async () => false,
        notify: vi.fn(),
      },
      dom,
    )
    expect(cloudRes.current.syncConnected).toBe(false)
    expect(cloudRes.current.syncVisualState).toBe('disconnected')
    dom.document.windowTarget.dispatchEvent(new MiniEvent('offline'))
    expect(cloudRes.current.isOnline).toBe(false)
    dom.document.windowTarget.dispatchEvent(new MiniEvent('online'))
    expect(cloudRes.current.isOnline).toBe(true)
    void cloudRes.current.runSync(false)
    expect(onMissingCredentials).toHaveBeenCalledTimes(1)
    cloudRes.current.onExternalProgressReset()
    cloudRes.current.onExitPractice()
    unmountCloud()
  })

  it('requires a valid sync target before reporting syncConnected or loading the cloud runtime', async () => {
    const syncCreds = { githubToken: 'github_pat_hook_test', syncPassphrase: 'SyncHookPassphrase#2026' }
    const progressRef = { current: createEmptyProgress() }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS, githubPath: '../escape.json' } as LocalSettings }
    const notify = vi.fn()
    const props = {
      progressRef,
      settingsRef,
      syncCreds,
      syncCredsRef: { current: syncCreds },
      hydrated: true,
      persistSettingsOnly: async () => true,
      setProgress: vi.fn(),
      reconcileActiveRouteAfterMerge: vi.fn(),
      notify,
    }
    const { result, rerender, unmount } = renderHook((p) => useCloudSync(p), props, dom)
    await flushMicrotasks()
    expect(result.current.syncTargetValid).toBe(false)
    expect(result.current.syncConnected).toBe(false)
    expect(result.current.syncVisualState).toBe('disconnected')
    expect(cloudSyncRuntimeMock.methods.start).not.toHaveBeenCalled()

    settingsRef.current = { ...DEFAULT_LOCAL_SETTINGS }
    rerender(props)
    await flushMicrotasks()
    expect(result.current.syncTargetValid).toBe(true)
    expect(result.current.syncConnected).toBe(true)
    expect(cloudSyncRuntimeMock.methods.start).toHaveBeenCalledOnce()
    unmount()
  })

  it('loads the cloud runtime once and forwards sync state and lifecycle actions', async () => {
    const syncCreds = { githubToken: 'github_pat_hook_test', syncPassphrase: 'SyncHookPassphrase#2026' }
    const progressRef = { current: createEmptyProgress() }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const notify = vi.fn()
    const { result, unmount } = renderHook(
      (props) => useCloudSync(props),
      {
        progressRef,
        settingsRef,
        syncCreds,
        syncCredsRef: { current: syncCreds },
        hydrated: true,
        persistSettingsOnly: async () => true,
        setProgress: vi.fn(),
        reconcileActiveRouteAfterMerge: vi.fn(),
        notify,
      },
      dom,
    )

    await flushMicrotasks()
    expect(result.current.syncConnected).toBe(true)
    expect(cloudSyncRuntimeMock.methods.start).toHaveBeenCalledOnce()
    expect(cloudSyncRuntimeMock.methods.onStartup).toHaveBeenCalledOnce()

    const runtimeOptions = cloudSyncRuntimeMock.constructorOptions as {
      controllerDeps: {
        onStateChange: (state: { syncing: boolean; syncPending: boolean; syncError: boolean }) => void
      }
    }
    runtimeOptions.controllerDeps.onStateChange({ syncing: true, syncPending: false, syncError: false })
    expect(result.current.syncVisualState).toBe('syncing')

    result.current.onLocalProgressMutated(progressRef.current, { urgentSync: true, reason: 'submit' })
    result.current.onExternalProgressReset()
    result.current.onSyncConfigChanged(true)
    result.current.onExitPractice()
    result.current.hydratePendingCloudClear([
      {
        target: { owner: 'owner', repo: 'repo', branch: 'sync', path: 'progress.json' },
        operationId: 'clear-test',
        includeNotes: false,
        includeStarred: true,
        requestedAt: 1000,
      } satisfies PendingCloudClear,
    ])
    expect(result.current.hasPendingCloudClear).toBe(true)
    await result.current.runSync()
    await result.current.registerPendingCloudClear({}, 2000)
    await result.current.rotatePassphrase('NextSyncPassphrase#2026')

    expect(cloudSyncRuntimeMock.methods.onLocalProgressMutated).toHaveBeenCalledOnce()
    expect(cloudSyncRuntimeMock.methods.onExternalProgressReset).toHaveBeenCalledOnce()
    expect(cloudSyncRuntimeMock.methods.onSyncConfigChanged).toHaveBeenCalledWith(true)
    expect(cloudSyncRuntimeMock.methods.onExitPractice).toHaveBeenCalledOnce()
    expect(cloudSyncRuntimeMock.methods.hydratePendingCloudClear).toHaveBeenCalledOnce()
    expect(cloudSyncRuntimeMock.methods.runSync).toHaveBeenCalledWith(false, false, 0, undefined)
    expect(cloudSyncRuntimeMock.methods.registerPendingCloudClear).toHaveBeenCalledWith({}, 2000, progressRef.current)
    expect(cloudSyncRuntimeMock.methods.rotatePassphrase).toHaveBeenCalledWith('NextSyncPassphrase#2026')

    unmount()
    expect(cloudSyncRuntimeMock.methods.dispose).toHaveBeenCalledOnce()
  })

  it('loads the runtime to recover a pending rotation even when stored credentials are legacy/invalid', async () => {
    await savePendingPassphraseRotation({
      version: 1,
      target: {
        owner: DEFAULT_LOCAL_SETTINGS.githubOwner,
        repo: DEFAULT_LOCAL_SETTINGS.githubRepo,
        branch: DEFAULT_LOCAL_SETTINGS.githubBranch,
        path: DEFAULT_LOCAL_SETTINGS.githubPath,
      },
      previousPassphrase: 'legacy88',
      nextPassphrase: 'RotatedSync#2026',
      startedAt: 1000,
    })
    const legacyCreds = { githubToken: 'github_pat_legacy', syncPassphrase: 'legacy88' }
    const progressRef = { current: createEmptyProgress() }
    const settingsRef = { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings }
    const { result, unmount } = renderHook(
      (props) => useCloudSync(props),
      {
        progressRef,
        settingsRef,
        syncCreds: legacyCreds,
        syncCredsRef: { current: legacyCreds },
        hydrated: true,
        persistSettingsOnly: async () => true,
        setProgress: vi.fn(),
        reconcileActiveRouteAfterMerge: vi.fn(),
        persistRecoveredCredentials: async () => true,
        notify: vi.fn(),
      },
      dom,
    )
    await waitUntil(() => cloudSyncRuntimeMock.methods.onStartup.mock.calls.length > 0)
    expect(result.current.syncConnected).toBe(false)
    expect(cloudSyncRuntimeMock.methods.start).toHaveBeenCalledOnce()
    expect(cloudSyncRuntimeMock.methods.onStartup).toHaveBeenCalledOnce()
    unmount()
  })

  it('shares an in-flight runtime load and ignores load errors after unmount', async () => {
    const syncCreds = { githubToken: 'github_pat_hook_test', syncPassphrase: 'SyncHookPassphrase#2026' }
    const notify = vi.fn()
    const { result, unmount } = renderHook(
      (props) => useCloudSync(props),
      {
        progressRef: { current: createEmptyProgress() },
        settingsRef: { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings },
        syncCreds,
        syncCredsRef: { current: syncCreds },
        hydrated: false,
        persistSettingsOnly: async () => true,
        setProgress: vi.fn(),
        reconcileActiveRouteAfterMerge: vi.fn(),
        notify,
      },
      dom,
    )

    result.current.onLocalProgressMutated(createEmptyProgress())
    result.current.onSyncConfigChanged(true)
    await flushMicrotasks()

    expect(cloudSyncRuntimeMock.methods.start).toHaveBeenCalledOnce()
    expect(cloudSyncRuntimeMock.methods.onLocalProgressMutated).toHaveBeenCalledOnce()
    expect(cloudSyncRuntimeMock.methods.onSyncConfigChanged).toHaveBeenCalledWith(true)
    unmount()

    const pendingNotify = vi.fn()
    const pendingHook = renderHook(
      (props) => useCloudSync(props),
      {
        progressRef: { current: createEmptyProgress() },
        settingsRef: { current: { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings },
        syncCreds,
        syncCredsRef: { current: syncCreds },
        hydrated: true,
        persistSettingsOnly: async () => true,
        setProgress: vi.fn(),
        reconcileActiveRouteAfterMerge: vi.fn(),
        notify: pendingNotify,
      },
      dom,
    )
    pendingHook.unmount()
    await flushMicrotasks()

    expect(pendingNotify).not.toHaveBeenCalled()
    expect(cloudSyncRuntimeMock.methods.start).toHaveBeenCalledOnce()
  })

  it('forwards cloud runtime dependency callbacks including recovered credentials persistence', async () => {
    const syncCreds = { githubToken: 'github_pat_hook_test', syncPassphrase: 'SyncHookPassphrase#2026' }
    const progress = createEmptyProgress()
    const progressRef = { current: progress }
    const settings = { ...DEFAULT_LOCAL_SETTINGS } as LocalSettings
    const settingsRef = { current: settings }
    const syncCredsRef = { current: syncCreds }
    const notify = vi.fn()
    const setProgress = vi.fn()
    const persistSettingsOnly = vi.fn(async () => true)
    const reconcileActiveRouteAfterMerge = vi.fn()
    const onMissingCredentials = vi.fn()
    const confirmPlaintextMigration = vi.fn(async () => true)
    const persistRecoveredCredentials = vi.fn(async () => true)
    const { unmount } = renderHook(
      (props) => useCloudSync(props),
      {
        progressRef,
        settingsRef,
        syncCreds,
        syncCredsRef,
        hydrated: true,
        persistSettingsOnly,
        setProgress,
        reconcileActiveRouteAfterMerge,
        onMissingCredentials,
        confirmPlaintextMigration,
        persistRecoveredCredentials,
        notify,
      },
      dom,
    )
    await flushMicrotasks()
    const runtimeOptions = cloudSyncRuntimeMock.constructorOptions as {
      controllerDeps: {
        getProgress: () => SyncableProgress
        setProgress: (next: SyncableProgress) => void
        getSettings: () => LocalSettings
        getCredentials: () => typeof syncCreds
        persistLastSyncedAt: (syncedAt: number) => unknown
        reconcileActiveRouteAfterMerge: (merged: SyncableProgress, label: string) => void
        onMissingCredentials: () => void
        confirmPlaintextMigrationFn: (detail: { summary?: string }) => boolean | Promise<boolean>
        notify: (msg: string, tone?: string, durationMs?: number) => void
        onPendingClearChange: (hasPending: boolean) => void
        persistRecoveredCredentialsFn: (next: typeof syncCreds) => Promise<boolean>
      }
    }
    expect(runtimeOptions.controllerDeps.getProgress()).toBe(progress)
    const nextProgress = createEmptyProgress()
    runtimeOptions.controllerDeps.setProgress(nextProgress)
    expect(progressRef.current).toBe(nextProgress)
    expect(setProgress).toHaveBeenCalledWith(nextProgress)
    expect(runtimeOptions.controllerDeps.getSettings()).toBe(settings)
    expect(runtimeOptions.controllerDeps.getCredentials()).toBe(syncCreds)
    runtimeOptions.controllerDeps.persistLastSyncedAt(1234)
    expect(persistSettingsOnly).toHaveBeenCalled()
    runtimeOptions.controllerDeps.reconcileActiveRouteAfterMerge(nextProgress, '测试')
    expect(reconcileActiveRouteAfterMerge).toHaveBeenCalledWith(nextProgress, '测试')
    runtimeOptions.controllerDeps.onMissingCredentials()
    expect(onMissingCredentials).toHaveBeenCalled()
    await runtimeOptions.controllerDeps.confirmPlaintextMigrationFn({ summary: 'x' })
    expect(confirmPlaintextMigration).toHaveBeenCalledWith({ summary: 'x' })
    runtimeOptions.controllerDeps.notify('提示', 'info', 100)
    expect(notify).toHaveBeenCalledWith('提示', 'info', 100)
    runtimeOptions.controllerDeps.onPendingClearChange(true)
    await expect(
      runtimeOptions.controllerDeps.persistRecoveredCredentialsFn({
        ...syncCreds,
        syncPassphrase: 'RecoveredSync#2026',
      }),
    ).resolves.toBe(true)
    expect(persistRecoveredCredentials).toHaveBeenCalled()
    unmount()
  })
})
