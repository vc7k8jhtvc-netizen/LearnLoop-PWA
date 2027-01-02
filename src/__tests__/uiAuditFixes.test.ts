import fs from 'node:fs'
import path from 'node:path'
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PracticeView } from '../components/PracticeView'
import { CaseMaterialPane } from '../components/practice/CaseMaterialPane'
import { buildQuotedNote, clampNoteText } from '../components/practice/PracticeNoteEditor'
import { QuestionOptionList } from '../components/practice/QuestionOptionList'
import { usePracticeAutoAdvance } from '../components/practice/usePracticeAutoAdvance'
import {
  usePracticeViewActions,
  type UsePracticeViewActionsParams,
} from '../components/practice/usePracticeViewActions'
import { countPracticeRunNotes } from '../components/practice/usePracticeDerivedState'
import { resolvePracticeRunForRoute } from '../components/app/useAppPracticeData'
import { ExamCountdownBanner } from '../components/home/ExamCountdownBanner'
import { SearchControlsPanel } from '../components/home/search/SearchControlsPanel'
import { LectureSearchResults } from '../components/home/search/LectureSearchResults'
import {
  FullTextSearchTab,
  resolveSearchTypeAfterLoads,
  resolveSearchYearAfterLoads,
  summarizeCrossSubjectLoad,
} from '../components/home/FullTextSearchTab'
import { useHomeDashboard } from '../components/home/useHomeDashboard'
import {
  clearHomeTabStateCacheForTests,
  getSearchTabState,
  setSearchTabState,
} from '../components/home/homeTabStateCache'
import { HomeView } from '../components/HomeView'
import { HistoryView } from '../components/HistoryView'
import { LocalBackupCacheCard, summarizeHandbookSubjectLoad } from '../components/settings/LocalBackupCacheCard'
import { resetSubjectPackDirectoryForTests, useSubjectPacks } from '../hooks/useSubjectPacks'
import { useFocusTrap, resetFocusTrapForTests } from '../hooks/useFocusTrap'
import { readRouteHistoryMeta, useHashRoute } from '../hooks/useHashRoute'
import { usePracticeShortcuts } from '../hooks/usePracticeShortcuts'
import {
  getSwHiddenSubjectCodes,
  resetSwStatusForTests,
  registerAppServiceWorker,
  requestOfflineDataPrecache,
  setSwHiddenSubjectCodes,
} from '../lib/swRegister'
import { getMediaCacheStatus, requestMediaPrecache } from '../lib/mediaCacheStatus'
import { collectRunsForHiddenSubjects, collectRunsOutsideSubjects } from '../lib/examFocus'
import { createEmptyProgress } from '../lib/progressSanitize'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import {
  confirmUnsavedFormLeave,
  hasUnsavedFormGuard,
  installUnsavedClickGuard,
  resetUnsavedFormGuardsForTests,
} from '../lib/unsavedFormGuard'
import type { ActiveRun, ManifestSubject, SettledItem, SettledRun, SubjectPack } from '../types'
import {
  MiniEvent,
  type MiniDomHandle,
  flushMicrotasks,
  installMiniDom,
  renderComponent,
  renderHook,
} from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

const downloadMocks = vi.hoisted(() => ({
  downloadTextFile: vi.fn(),
  downloadBlobFile: vi.fn(),
  downloadJsonFile: vi.fn(),
}))

vi.mock('../lib/download', () => downloadMocks)

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function makeManifestSubject(code: string, shortName: string): ManifestSubject {
  return {
    code,
    name: shortName,
    shortName,
    exam: '一级注册消防工程师',
    file: `data/${code}.json`,
    sha: 'abcdef123456',
    questionCount: 4,
    eligibleCount: 3,
    kpCount: 2,
    years: ['2025'],
  }
}

function makeActiveRun(overrides: Partial<ActiveRun> = {}): ActiveRun {
  return {
    id: 'run-1',
    subjectCode: 'fire_technical',
    title: '进行中练习',
    subtitle: '1 题',
    scopeKind: 'kp',
    mode: 'study',
    questionIds: [1],
    currentIndex: 0,
    drafts: {},
    createdAt: 1,
    updatedAt: 10,
    ...overrides,
  }
}

function makeSettledRun(overrides: Partial<SettledRun> = {}, itemOverrides: Partial<SettledItem> = {}): SettledRun {
  return {
    id: 'settled-1',
    subjectCode: 'fire_technical',
    title: '已交卷练习',
    subtitle: '1 题',
    scopeKind: 'kp',
    mode: 'exam',
    questionIds: [1],
    items: [
      {
        questionId: 1,
        canonicalId: 1,
        selected: ['A'],
        correctOptionIds: ['A'],
        outcome: 'correct',
        earnedScore: 1,
        maxScore: 1,
        note: '',
        noteUpdatedAt: 1,
        ...itemOverrides,
      },
    ],
    totalScore: 1,
    maxScore: 1,
    correctCount: 1,
    omissionCount: 0,
    wrongCount: 0,
    skippedCount: 0,
    startedAt: 1,
    settledAt: 2,
    updatedAt: 2,
    ...overrides,
  }
}

function installStatefulHistory(dom: MiniDomHandle, initialHash: string, initialState: unknown = null) {
  const locationObj = dom.window.location as { hash: string }
  locationObj.hash = initialHash
  const entries: Array<{ hash: string; state: unknown }> = [{ hash: initialHash, state: initialState }]
  let index = 0
  const emitPopstate = () => dom.document.windowTarget.dispatchEvent(new MiniEvent('popstate'))
  const historyMock = {
    get length() {
      return entries.length
    },
    get state() {
      return entries[index]?.state ?? null
    },
    pushState(state: unknown, _title: string, url?: string | URL | null) {
      const hash = typeof url === 'string' ? url : (entries[index]?.hash ?? '')
      entries.splice(index + 1)
      entries.push({ hash, state })
      index = entries.length - 1
      locationObj.hash = hash
    },
    replaceState(state: unknown, _title: string, url?: string | URL | null) {
      const hash = typeof url === 'string' ? url : (entries[index]?.hash ?? '')
      entries[index] = { hash, state }
      locationObj.hash = hash
    },
    back() {
      if (index <= 0) return
      index -= 1
      locationObj.hash = entries[index].hash
      emitPopstate()
    },
  }
  dom.window.history = historyMock
  return { entries, historyMock, getIndex: () => index, locationObj }
}

function makeViewActionParams(overrides: Partial<UsePracticeViewActionsParams> = {}): UsePracticeViewActionsParams {
  const pack = makeSampleSubjectPack()
  const activeRun = makeActiveRun()
  const question = pack.questions[0]
  return {
    pack,
    stats: new Map(),
    progressRef: { current: { ...createEmptyProgress(), activeRuns: { [activeRun.id]: activeRun } } },
    activeRun,
    isSettled: false,
    isRevealed: false,
    isDesktop: false,
    questions: pack.questions,
    currentIndex: 0,
    currentQuestion: question,
    currentSelected: [],
    settledByQid: new Map(),
    prevSteppedIndex: null,
    nextSteppedIndex: 1,
    navigationContext: 'ctx',
    autoAdvanceOnCorrect: false,
    instantCheckSingleChoice: false,
    noteDraft: '',
    textAnswerDraft: '',
    initialJumpToPending: false,
    reportTitleRef: { current: null },
    readingPaneRef: { current: null },
    summaryTriggerRef: { current: null },
    timerRef: { current: null },
    goToIndexRef: { current: vi.fn() },
    cancelAutoAdvance: vi.fn(),
    scheduleAutoAdvance: vi.fn(),
    flushNote: vi.fn(),
    flushTextAnswer: vi.fn(),
    handleNoteChange: vi.fn(),
    onUpdateDraft: vi.fn(),
    onToggleOption: vi.fn(),
    onChangeRunMode: vi.fn(),
    onUpdateRunTimer: vi.fn(),
    onChangeIndex: vi.fn(),
    onSubmitRun: vi.fn(),
    onStartRun: vi.fn(),
    onAbandonPristineRun: vi.fn(),
    onOpenSettings: vi.fn(),
    onExit: vi.fn(),
    onNotify: vi.fn(),
    setSettledIdx: vi.fn(),
    setSettledOverviewCollapsed: vi.fn(),
    setDrawerOpen: vi.fn(),
    setSummaryOpen: vi.fn(),
    setAiImportState: vi.fn(),
    setAiAssistantMounted: vi.fn(),
    setAiAssistantState: vi.fn(),
    setQuestionTransitionDir: vi.fn(),
    ...overrides,
  }
}

describe('UI/PWA audit fixes', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    clearHomeTabStateCacheForTests()
    downloadMocks.downloadTextFile.mockClear()
    downloadMocks.downloadBlobFile.mockClear()
    downloadMocks.downloadJsonFile.mockClear()
  })

  afterEach(() => {
    resetFocusTrapForTests()
    resetUnsavedFormGuardsForTests()
    resetSwStatusForTests()
    resetSubjectPackDirectoryForTests()
    clearHomeTabStateCacheForTests()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    dom.teardown()
  })

  it('blocks dirty browser back, restores the current history state, and allows a confirmed exit (U1)', () => {
    const history = installStatefulHistory(dom, '#/home', { origin: 'home' })
    const confirm = vi.fn(() => false)
    ;(dom.window as unknown as { confirm: typeof confirm }).confirm = confirm
    const cleanup = installUnsavedClickGuard(
      () => true,
      () => null,
    )
    const hook = renderHook(() => useHashRoute(), undefined, dom)
    expect(hook.result.current.route).toEqual({ view: 'home' })

    hook.result.current.navigateRoute({ view: 'settings' })
    const settingsState = history.entries[history.getIndex()]?.state
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)

    history.historyMock.back()
    expect(confirm).toHaveBeenCalledWith('当前有未保存的修改，确定离开吗？')
    expect(hook.result.current.route).toEqual({ view: 'settings' })
    expect(history.locationObj.hash).toBe('#/settings')
    expect(history.entries[history.getIndex()]?.state).toEqual(settingsState)
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)

    confirm.mockReturnValue(true)
    history.historyMock.back()
    expect(hook.result.current.route).toEqual({ view: 'home' })
    expect(history.locationObj.hash).toBe('#/home')

    cleanup()
    hook.unmount()
    expect(hasUnsavedFormGuard()).toBe(false)
    expect(confirmUnsavedFormLeave()).toBe(true)
  })

  it('adds a same-hash sentinel to the first history entry and closes its overlay on back (U1)', () => {
    const history = installStatefulHistory(dom, '#/practice/run-1', { origin: 'first-entry' })
    const onBack = vi.fn()
    const dialogEl = dom.document.createElement('div')
    dialogEl.appendChild(dom.document.createElement('button'))
    dom.document.body.appendChild(dialogEl)
    const containerRef = { current: dialogEl as unknown as HTMLElement }
    const hook = renderHook(
      () => {
        const route = useHashRoute()
        useFocusTrap({ active: true, containerRef, onEscape: vi.fn(), onBack })
        return route
      },
      undefined,
      dom,
    )
    dom.flushRaf()
    expect(hook.result.current.route).toEqual({ view: 'practice', runId: 'run-1', settled: false })
    expect(history.entries.map((entry) => entry.hash)).toEqual(['#/practice/run-1', '#/practice/run-1'])
    expect(history.getIndex()).toBe(1)

    history.historyMock.back()
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(hook.result.current.route).toEqual({ view: 'practice', runId: 'run-1', settled: false })
    expect(history.locationObj.hash).toBe('#/practice/run-1')
    expect(history.getIndex()).toBe(0)
    hook.unmount()
  })

  it('keeps route back metadata intact across nested overlay sentinels and browser back (U1)', () => {
    const history = installStatefulHistory(dom, '#/home', { origin: 'home' })
    const practiceRoute = { view: 'practice' as const, runId: 'run-1', settled: false }
    const outerBack = vi.fn()
    const innerBack = vi.fn()
    const outerEl = dom.document.createElement('div')
    const innerEl = dom.document.createElement('div')
    outerEl.appendChild(dom.document.createElement('button'))
    innerEl.appendChild(dom.document.createElement('button'))
    dom.document.body.appendChild(outerEl)
    dom.document.body.appendChild(innerEl)
    const outerRef = { current: outerEl as unknown as HTMLElement }
    const innerRef = { current: innerEl as unknown as HTMLElement }
    const hook = renderHook(
      (props: { outer: boolean; inner: boolean }) => {
        const route = useHashRoute()
        useFocusTrap({ active: props.outer, containerRef: outerRef, onEscape: vi.fn(), onBack: outerBack })
        useFocusTrap({ active: props.inner, containerRef: innerRef, onEscape: vi.fn(), onBack: innerBack })
        return route
      },
      { outer: false, inner: false },
      dom,
    )

    hook.result.current.navigateRoute(practiceRoute)
    const baseRouteState = history.entries[history.getIndex()]?.state
    hook.rerender({ outer: true, inner: false })
    hook.rerender({ outer: true, inner: true })
    dom.flushRaf()
    expect(history.getIndex()).toBe(3)
    expect(history.entries[3]?.hash).toBe('#/practice/run-1')
    expect(readRouteHistoryMeta(history.entries[3]?.state)).toEqual(readRouteHistoryMeta(baseRouteState))
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)

    history.historyMock.back()
    expect(innerBack).toHaveBeenCalledTimes(1)
    expect(outerBack).not.toHaveBeenCalled()
    expect(history.getIndex()).toBe(2)
    expect(hook.result.current.route).toEqual(practiceRoute)
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)

    hook.rerender({ outer: true, inner: false })
    dom.flushRaf()
    expect(history.getIndex()).toBe(2)

    history.historyMock.back()
    expect(outerBack).toHaveBeenCalledTimes(1)
    expect(hook.result.current.route).toEqual(practiceRoute)
    expect(history.locationObj.hash).toBe('#/practice/run-1')
    expect(history.getIndex()).toBe(1)
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)
    hook.unmount()
  })

  it('replaces an active overlay sentinel when navigation dismisses the overlay (U1)', () => {
    const history = installStatefulHistory(dom, '#/home', { origin: 'home' })
    const practiceRoute = { view: 'practice' as const, runId: 'run-1', settled: false }
    const settingsRoute = { view: 'settings' as const, section: 'ai' as const }
    const overlayEl = dom.document.createElement('div')
    overlayEl.appendChild(dom.document.createElement('button'))
    dom.document.body.appendChild(overlayEl)
    const overlayRef = { current: overlayEl as unknown as HTMLElement }
    const hook = renderHook(
      (props: { active: boolean }) => {
        const route = useHashRoute()
        useFocusTrap({ active: props.active, containerRef: overlayRef, onEscape: vi.fn() })
        return route
      },
      { active: false },
      dom,
    )

    hook.result.current.navigateRoute(practiceRoute)
    hook.rerender({ active: true })
    dom.flushRaf()
    expect(history.entries.map((entry) => entry.hash)).toEqual(['#/home', '#/practice/run-1', '#/practice/run-1'])
    expect(history.getIndex()).toBe(2)

    // Navigating while the overlay is mounted should replace its same-hash sentinel
    // instead of leaving an extra practice entry between settings and the original route.
    hook.result.current.navigateRoute(settingsRoute)
    expect(history.entries.map((entry) => entry.hash)).toEqual(['#/home', '#/practice/run-1', '#/settings?section=ai'])
    expect(history.getIndex()).toBe(2)
    expect(readRouteHistoryMeta(history.entries[2]?.state)?.fromHash).toBe('#/practice/run-1')
    expect(hook.result.current.canGoBackTo(practiceRoute)).toBe(true)

    hook.rerender({ active: false })
    dom.flushRaf()
    expect(history.getIndex()).toBe(2)
    history.historyMock.back()
    expect(history.getIndex()).toBe(1)
    expect(hook.result.current.route).toEqual(practiceRoute)
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)
    hook.unmount()
  })

  it('replaces the underlying route entry when settling beneath an overlay sentinel (U1)', () => {
    const history = installStatefulHistory(dom, '#/home', { origin: 'home' })
    const activeRoute = { view: 'practice' as const, runId: 'run-1', settled: false }
    const settledRoute = { view: 'practice' as const, runId: 'run-1', settled: true }
    const overlayEl = dom.document.createElement('div')
    overlayEl.appendChild(dom.document.createElement('button'))
    dom.document.body.appendChild(overlayEl)
    const overlayRef = { current: overlayEl as unknown as HTMLElement }
    const hook = renderHook(
      (props: { active: boolean }) => {
        const route = useHashRoute()
        useFocusTrap({ active: props.active, containerRef: overlayRef, onEscape: vi.fn() })
        return route
      },
      { active: false },
      dom,
    )

    hook.result.current.navigateRoute(activeRoute)
    hook.rerender({ active: true })
    dom.flushRaf()
    expect(history.entries.map((entry) => entry.hash)).toEqual(['#/home', '#/practice/run-1', '#/practice/run-1'])
    expect(history.getIndex()).toBe(2)

    // Settlement happens while the submit summary sentinel is still on top. It must replace
    // the active practice entry (not the sentinel), otherwise back reaches a stale run URL.
    hook.result.current.navigateRoute(settledRoute, { replace: true })
    expect(history.getIndex()).toBe(1)
    expect(history.entries[1]?.hash).toBe('#/practice/run-1/settled')
    expect(readRouteHistoryMeta(history.entries[1]?.state)?.fromHash).toBe('#/home')
    expect(hook.result.current.route).toEqual(settledRoute)
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)

    hook.rerender({ active: false })
    dom.flushRaf()
    expect(history.getIndex()).toBe(1)
    history.historyMock.back()
    expect(history.getIndex()).toBe(0)
    expect(hook.result.current.route).toEqual({ view: 'home' })
    hook.unmount()
  })

  it('removes only the closed overlay sentinel on manual close and keeps the lower overlay active (U1)', () => {
    const history = installStatefulHistory(dom, '#/home', { origin: 'home' })
    const practiceRoute = { view: 'practice' as const, runId: 'run-1', settled: false }
    const outerBack = vi.fn()
    const innerBack = vi.fn()
    const outerEl = dom.document.createElement('div')
    const innerEl = dom.document.createElement('div')
    outerEl.appendChild(dom.document.createElement('button'))
    innerEl.appendChild(dom.document.createElement('button'))
    dom.document.body.appendChild(outerEl)
    dom.document.body.appendChild(innerEl)
    const outerRef = { current: outerEl as unknown as HTMLElement }
    const innerRef = { current: innerEl as unknown as HTMLElement }
    const hook = renderHook(
      (props: { outer: boolean; inner: boolean }) => {
        const route = useHashRoute()
        useFocusTrap({ active: props.outer, containerRef: outerRef, onEscape: vi.fn(), onBack: outerBack })
        useFocusTrap({ active: props.inner, containerRef: innerRef, onEscape: vi.fn(), onBack: innerBack })
        return route
      },
      { outer: false, inner: false },
      dom,
    )

    hook.result.current.navigateRoute(practiceRoute)
    hook.rerender({ outer: true, inner: true })
    dom.flushRaf()
    expect(history.getIndex()).toBe(3)

    hook.rerender({ outer: true, inner: false })
    dom.flushRaf()
    expect(history.getIndex()).toBe(2)
    expect(innerBack).not.toHaveBeenCalled()
    expect(outerBack).not.toHaveBeenCalled()
    expect(hook.result.current.route).toEqual(practiceRoute)
    expect(hook.result.current.canGoBackTo({ view: 'home' })).toBe(true)

    history.historyMock.back()
    expect(outerBack).toHaveBeenCalledTimes(1)
    expect(hook.result.current.route).toEqual(practiceRoute)
    expect(history.getIndex()).toBe(1)
    hook.unmount()
  })

  it('restores focus to a fallback selector or landmark when the modal trigger unmounts (P3)', () => {
    const main = dom.document.createElement('main')
    const fallbackTarget = dom.document.createElement('button')
    fallbackTarget.setAttribute('id', 'practice-side-pane-toggle')
    main.appendChild(fallbackTarget)
    dom.document.body.appendChild(main)
    const trigger = dom.document.createElement('button')
    dom.document.body.appendChild(trigger)
    const dialogEl = dom.document.createElement('div')
    dialogEl.appendChild(dom.document.createElement('button'))
    dom.document.body.appendChild(dialogEl)

    const hook = renderHook(
      () =>
        useFocusTrap({
          active: true,
          containerRef: { current: dialogEl as unknown as HTMLElement },
          triggerEl: trigger as unknown as HTMLElement,
          fallbackRestoreSelector: '#practice-side-pane-toggle',
          onEscape: vi.fn(),
        }),
      undefined,
      dom,
    )
    dom.flushRaf()
    dom.document.body.removeChild(trigger)
    hook.unmount()
    expect(dom.document.activeElement).toBe(fallbackTarget)
  })

  it('cancels auto-advance when case overlays block it and resets lightbox on case change (U3)', async () => {
    vi.useFakeTimers()
    const navigationContextRef = { current: 'ctx' }
    const goToIndexRef = { current: vi.fn() }
    const isBlockedRef = { current: false }
    const autoHook = renderHook(
      () =>
        usePracticeAutoAdvance({
          autoAdvanceOnCorrect: true,
          navigationContextRef,
          goToIndexRef,
          isBlockedRef,
        }),
      {},
      dom,
    )
    autoHook.result.current.scheduleAutoAdvance(2, 'ctx')
    isBlockedRef.current = true
    vi.advanceTimersByTime(1500)
    expect(goToIndexRef.current).not.toHaveBeenCalled()
    isBlockedRef.current = false
    autoHook.result.current.scheduleAutoAdvance(2, 'ctx')
    vi.advanceTimersByTime(1500)
    expect(goToIndexRef.current).toHaveBeenCalledWith(2)
    autoHook.unmount()
    vi.useRealTimers()

    const onCancelAutoAdvance = vi.fn()
    const onLightboxOpenChange = vi.fn()
    const onDrawerOpenChange = vi.fn()
    const onExpandedChange = vi.fn()
    const material = {
      id: 'case-1',
      year: '2025',
      caseNo: 1,
      kind: 'objective' as const,
      title: '案例一',
      content: '案例背景正文',
      imagePaths: ['data/images/fire_technical/case.webp'],
      imageAltTexts: ['案例图'],
    }
    const props = {
      material,
      isDesktop: false,
      onLightboxOpenChange,
      onDrawerOpenChange,
      onExpandedChange,
      onCancelAutoAdvance,
    }
    renderComponent(h(CaseMaterialPane, props), dom.container)
    await flushMicrotasks()
    const expandBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('展开'),
    )!
    expandBtn.click()
    await flushMicrotasks()
    expect(onCancelAutoAdvance).toHaveBeenCalledTimes(1)
    expect(onExpandedChange).toHaveBeenLastCalledWith(true)

    const zoomBtn = dom.container.querySelector('button.caseMaterialImgBtn')!
    zoomBtn.click()
    await flushMicrotasks()
    expect(onCancelAutoAdvance).toHaveBeenCalledTimes(2)
    expect(onLightboxOpenChange).toHaveBeenLastCalledWith(true)
    expect(dom.document.body.querySelector('.lightbox')).toBeTruthy()

    renderComponent(
      h(CaseMaterialPane, {
        ...props,
        material: { ...material, id: 'case-2', title: '案例二' },
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(dom.document.body.querySelector('.lightbox')).toBeNull()
    expect(onLightboxOpenChange).toHaveBeenLastCalledWith(false)
    expect(onExpandedChange).toHaveBeenLastCalledWith(false)
  })

  it('routes Enter to study check/next after pointer-clicking an option, but keeps keyboard focus native (U4)', () => {
    const onCheck = vi.fn()
    const onSelect = vi.fn()
    const onGoNext = vi.fn()
    const options = [
      { id: 'A', text: '选项 A' },
      { id: 'B', text: '选项 B' },
    ]
    const displayedOptions = options.map((option, index) => ({
      option,
      displayLetter: String.fromCharCode(65 + index),
      originalId: option.id,
    }))
    function Harness() {
      usePracticeShortcuts({
        blocked: false,
        disableCharacterShortcuts: false,
        isSettled: false,
        hasActiveRun: true,
        isStudyMode: true,
        isRevealed: false,
        isSubjective: false,
        hasCurrentQuestion: true,
        currentIndex: 0,
        questionsLength: 2,
        displayedOptions,
        hasSelected: true,
        isTimedRun: false,
        hasNextQuestion: true,
        onGoNext,
        onGoToIndex: vi.fn(),
        onCheckStudyAnswer: onCheck,
        onSelectOption: onSelect,
        onExcludeOption: vi.fn(),
      })
      return h(QuestionOptionList, {
        questionId: 1,
        questionType: 'single_choice',
        displayedOptions,
        selected: [],
        excluded: [],
        isRevealed: false,
        shuffleOptions: false,
        effectiveCorrectOptionIds: ['A'],
        resetTapToken: 0,
        onToggleOption: (optionId: string) => {
          onSelect(optionId)
          return undefined
        },
        onToggleExclude: vi.fn(),
        onCancelAutoAdvance: vi.fn(),
        onLightboxOpenChange: vi.fn(),
      })
    }
    renderComponent(h(Harness, {}), dom.container)
    const option = dom.container.querySelector('button.optBtn')!
    option.dispatchEvent(new MiniEvent('pointerdown', { bubbles: true }))
    option.click()
    expect(onSelect).toHaveBeenCalledWith('A')
    const enter = new MiniEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    option.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(true)
    expect(onCheck).toHaveBeenCalledTimes(1)

    // Tabbing away clears pointer-origin focus so Enter remains native keyboard activation.
    option.dispatchEvent(new MiniEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    const nativeEnter = new MiniEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    option.dispatchEvent(nativeEnter)
    expect(nativeEnter.defaultPrevented).toBe(false)
    expect(onCheck).toHaveBeenCalledTimes(1)
  })

  it('reports cross-subject load progress, retries failures, and avoids resetting filters early (U5)', async () => {
    const summary = summarizeCrossSubjectLoad({
      subjects: [makeManifestSubject('fire_technical', '技术实务'), makeManifestSubject('fire_case', '案例分析')],
      currentSubjectCode: 'fire_technical',
      packs: {},
      loadingSubjects: {},
      packErrors: { fire_case: 'HTTP 500' },
    })
    expect(summary).toEqual({
      total: 2,
      loaded: 1,
      allLoaded: false,
      missingCodes: ['fire_case'],
      loadingCodes: [],
      failed: [{ code: 'fire_case', shortName: '案例分析', message: 'HTTP 500' }],
    })
    expect(
      resolveSearchTypeAfterLoads({
        searchType: 'short_answer',
        availableQuestionTypes: new Set(['single_choice']),
        allSubjectsLoaded: false,
      }),
    ).toBeNull()
    expect(
      resolveSearchTypeAfterLoads({
        searchType: 'short_answer',
        availableQuestionTypes: new Set(['single_choice']),
        allSubjectsLoaded: true,
      }),
    ).toBe('all')

    const pack = makeSampleSubjectPack()
    const subjects = [makeManifestSubject('fire_technical', '技术实务'), makeManifestSubject('fire_case', '案例分析')]
    const onLoadSubjects = vi.fn()
    const onRetrySubjects = vi.fn()
    setSearchTabState('fire_technical', {
      query: '防火',
      target: 'questions',
      scope: 'all',
      lectureScope: 'all',
      type: 'indefinite_choice',
      year: 'all',
      crossSubject: true,
      visibleLimit: 60,
      expandedIds: {},
    })
    const baseProps = {
      pack,
      subjects,
      questionNotes: {},
      stats: new Map(),
      onLoadSubjects,
      onRetrySubjects,
      onEnsureAllSubjectsLoaded: vi.fn(),
      onStartRun: vi.fn(),
    }
    renderComponent(
      h(FullTextSearchTab, {
        ...baseProps,
        packs: { fire_technical: pack },
        loadingSubjects: {},
        packErrors: { fire_case: 'HTTP 500' },
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('跨科联查（已加载 1/2 科）')
    expect(dom.container.textContent).not.toContain('全科联查')
    const notice = dom.container.querySelector('.searchCrossLoadNotice')
    expect(notice?.textContent).toContain('已加载 1/2 科')
    expect(notice?.textContent).toContain('加载失败：案例分析')
    expect(getSearchTabState('fire_technical')?.type).toBe('indefinite_choice')
    const retryBtn = Array.from(notice!.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('重试加载'),
    )!
    retryBtn.click()
    expect(onRetrySubjects).toHaveBeenCalledWith(['fire_case'])

    renderComponent(
      h(FullTextSearchTab, {
        ...baseProps,
        packs: { fire_technical: pack },
        loadingSubjects: { fire_case: true },
        packErrors: {},
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(dom.container.querySelector('.searchCrossLoadNotice')?.textContent).toContain('正在加载其余科目题库')
    expect(dom.container.querySelector('.searchCrossLoadNotice button')).toBeNull()

    renderComponent(
      h(FullTextSearchTab, {
        ...baseProps,
        packs: { fire_technical: pack, fire_case: pack },
        loadingSubjects: {},
        packErrors: {},
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('两科联查（技术实务+案例分析）')
    expect(dom.container.querySelector('.searchCrossLoadNotice')).toBeNull()
    expect(getSearchTabState('fire_technical')?.type).toBe('all')
  })

  it('resets an out-of-scope search year only after cross-subject packs are fully loaded (U5)', async () => {
    expect(
      resolveSearchYearAfterLoads({
        searchYear: '2026',
        availableYears: ['2025'],
        allSubjectsLoaded: false,
      }),
    ).toBeNull()
    expect(
      resolveSearchYearAfterLoads({
        searchYear: '2026',
        availableYears: ['2025'],
        allSubjectsLoaded: true,
      }),
    ).toBe('all')

    const pack = { ...makeSampleSubjectPack(), years: ['2025'] }
    const fireCasePack: SubjectPack = {
      ...pack,
      subject: { ...pack.subject, code: 'fire_case', name: '消防安全案例分析', shortName: '案例分析' },
      years: ['2026'],
    }
    const subjects = [makeManifestSubject('fire_technical', '技术实务'), makeManifestSubject('fire_case', '案例分析')]
    const baseProps = {
      pack,
      subjects,
      questionNotes: {},
      stats: new Map(),
      onLoadSubjects: vi.fn(),
      onRetrySubjects: vi.fn(),
      onEnsureAllSubjectsLoaded: vi.fn(),
      onStartRun: vi.fn(),
    }
    setSearchTabState('fire_technical', {
      query: '防火',
      target: 'questions',
      scope: 'all',
      lectureScope: 'all',
      type: 'all',
      year: '2026',
      crossSubject: true,
      visibleLimit: 60,
      expandedIds: {},
    })

    renderComponent(
      h(FullTextSearchTab, {
        ...baseProps,
        packs: { fire_technical: pack },
        loadingSubjects: { fire_case: true },
        packErrors: {},
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(getSearchTabState('fire_technical')?.year).toBe('2026')

    renderComponent(
      h(FullTextSearchTab, {
        ...baseProps,
        packs: { fire_technical: pack, fire_case: fireCasePack },
        loadingSubjects: {},
        packErrors: {},
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(getSearchTabState('fire_technical')?.year).toBe('2026')

    const currentOnlyButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('仅当前科'),
    )
    expect(currentOnlyButton).toBeTruthy()
    currentOnlyButton!.click()
    await flushMicrotasks()
    expect(getSearchTabState('fire_technical')?.crossSubject).toBe(false)
    expect(getSearchTabState('fire_technical')?.year).toBe('all')
    const allYearsButton = Array.from(dom.container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '全部年份',
    )
    expect(allYearsButton?.getAttribute('aria-pressed')).toBe('true')
  })

  it('waits for missing subject packs before exporting handbooks and surfaces progress/retry (U6)', async () => {
    const pack = makeSampleSubjectPack()
    const fireCasePack: SubjectPack = {
      ...pack,
      subject: { ...pack.subject, code: 'fire_case', name: '消防安全案例分析', shortName: '案例分析' },
    }
    const subjects = [makeManifestSubject('fire_technical', '技术实务'), makeManifestSubject('fire_case', '案例分析')]
    const progress = {
      ...createEmptyProgress(),
      questionNotes: {
        '1': { canonicalId: 1, text: '防火分区笔记', updatedAt: 100 },
      },
    }
    const onLoadSubjects = vi.fn()
    const onRetrySubjects = vi.fn()
    const onNotify = vi.fn()
    const baseProps = {
      progress,
      subjects,
      swStatus: { state: 'idle' as const },
      onImportProgress: vi.fn(),
      onRestoreHistoryArchive: vi.fn(),
      onClearProgress: vi.fn(async () => {}),
      onArchiveSettledRuns: vi.fn(),
      onNotify,
      onLoadSubjects,
      onRetrySubjects,
    }
    expect(summarizeHandbookSubjectLoad({ subjects, packs: { fire_technical: pack } }).allLoaded).toBe(false)

    renderComponent(h(LocalBackupCacheCard, { ...baseProps, packs: { fire_technical: pack } }), dom.container)
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('已加载 1/2 科')
    const exportBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('导出复习手册'),
    )!
    exportBtn.click()
    await flushMicrotasks()
    expect(onLoadSubjects).toHaveBeenCalledWith(['fire_case'])
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('正在加载缺失科目'), 'info')
    expect(downloadMocks.downloadTextFile).not.toHaveBeenCalled()

    renderComponent(
      h(LocalBackupCacheCard, { ...baseProps, packs: { fire_technical: pack, fire_case: fireCasePack } }),
      dom.container,
    )
    await flushMicrotasks()
    expect(downloadMocks.downloadTextFile).toHaveBeenCalledTimes(1)
    expect(downloadMocks.downloadTextFile.mock.calls[0][0]).toMatch(/^learnloop-handbook-.*\.md$/)
    expect(downloadMocks.downloadTextFile.mock.calls[0][1]).toContain('防火分区笔记')

    // Failed subject is surfaced with a retry control (no silent omission).
    renderComponent(
      h(LocalBackupCacheCard, {
        ...baseProps,
        packs: { fire_technical: pack },
        packErrors: { fire_case: 'HTTP 500' },
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('加载失败：案例分析')
    const retryBtn = Array.from(dom.container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('重试加载失败科目'),
    )!
    retryBtn.click()
    expect(onRetrySubjects).toHaveBeenCalledWith(['fire_case'])
  })

  it('keeps AI keyboard footer actions reachable and preserves the safe-area top (U2/U7)', () => {
    const aiCss = read('src/styles/practice-ai.css')
    const modalTsx = read('src/components/practice/AiAssistantModal.tsx')
    expect(aiCss).not.toMatch(/\.aiAssistantSheet\.keyboardOpen\s+\.aiAssistantFooter\s*\{[^}]*display:\s*none/)
    expect(aiCss).toMatch(/\.aiAssistantSheet\.keyboardOpen\s+\.aiAssistantFooter\s*\{[^}]*flex-wrap:\s*wrap/)
    expect(aiCss).toContain('calc(var(--safe-top, 0px) - var(--vv-offset-top, 0px))')
    expect(aiCss).toMatch(/\.aiAssistantResultText\s*\{[^}]*calc\(var\(--fs-sm\) \* var\(--reading-scale, 1\)\)/)
    expect(modalTsx).toContain("'--vv-offset-top': `${viewportFit.top}px`")
    expect(modalTsx).toContain('Keep the footer mounted in keyboard mode')
    expect(modalTsx).toContain('取消请求')
  })

  it('resolves settled runs from stale active practice URLs and resets filters on mode switch', () => {
    const settled = makeSettledRun({ id: 'run-settled' })
    const active = makeActiveRun({ id: 'run-active' })
    const progress = {
      ...createEmptyProgress(),
      activeRuns: { [active.id]: active },
      settledRuns: { [settled.id]: settled },
    }
    expect(resolvePracticeRunForRoute('run-settled', false, progress)).toEqual({
      activeRun: undefined,
      settledRun: settled,
    })
    expect(resolvePracticeRunForRoute('run-active', true, progress)).toEqual({
      activeRun: active,
      settledRun: undefined,
    })
    expect(resolvePracticeRunForRoute('missing', false, progress)).toEqual({
      activeRun: undefined,
      settledRun: undefined,
    })

    const onResetGridFilter = vi.fn()
    const onChangeRunMode = vi.fn()
    const hook = renderHook(
      () =>
        usePracticeViewActions(
          makeViewActionParams({
            onChangeRunMode,
            onResetGridFilter,
            activeRun: makeActiveRun({ mode: 'study', scopeKind: 'kp' }),
          }),
        ),
      {},
      dom,
    )
    hook.result.current.handleSwitchRunMode('exam')
    expect(onResetGridFilter).toHaveBeenCalledTimes(1)
    expect(onChangeRunMode).toHaveBeenCalledWith('run-1', 'exam')
    hook.unmount()
  })

  it('blocks double-click exclusion in timed runs and disables partial search practice actions', () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1100)
    const tap = {
      previousSelected: [],
      wasExcluded: false,
      resultingDraft: { selected: ['A'], excluded: [], updatedAt: 1 },
    }
    const onToggleOption = vi.fn(() => tap)
    const onToggleExclude = vi.fn()
    renderComponent(
      h(QuestionOptionList, {
        questionId: 201,
        questionType: 'multiple_choice',
        displayedOptions: [{ originalId: 'A', displayLetter: 'A', option: { id: 'A', text: '选项 A' } }],
        selected: [],
        excluded: [],
        isRevealed: false,
        shuffleOptions: false,
        isTimedRun: true,
        effectiveCorrectOptionIds: ['A'],
        resetTapToken: 0,
        onToggleOption,
        onToggleExclude,
        onCancelAutoAdvance: vi.fn(),
        onLightboxOpenChange: vi.fn(),
      }),
      dom.container,
    )
    const option = dom.container.querySelector('button.optBtn')!
    option.click()
    option.click()
    expect(onToggleOption).toHaveBeenCalledTimes(2)
    expect(onToggleExclude).not.toHaveBeenCalled()

    const searchBaseProps = {
      subjectCode: 'fire_technical',
      subjectShortName: '技术实务',
      searchQuery: '防火',
      searchTarget: 'questions' as const,
      searchScope: 'all' as const,
      lectureScope: 'all' as const,
      searchType: 'all' as const,
      searchYear: 'all',
      crossSubject: true,
      canSearchLectures: true,
      canCrossSearch: true,
      hasLoadedTargetLectures: true,
      searchTokens: ['防火'],
      isQueryPending: false,
      availableYears: ['2026'],
      searchMatches: [{} as never],
      lectureMatchesCount: 0,
      matchesBySubject: [['fire_technical', { shortName: '技术实务', hits: [{} as never] }]] as [
        string,
        { shortName: string; hits: never[] },
      ][],
      isMultiSubjectResult: true,
      onQueryInput: vi.fn(),
      onClearQuery: vi.fn(),
      onSelectHotKeyword: vi.fn(),
      onChangeTarget: vi.fn(),
      onChangeCrossSubject: vi.fn(),
      onChangeSearchScope: vi.fn(),
      onChangeSearchType: vi.fn(),
      onChangeSearchYear: vi.fn(),
      onChangeLectureScope: vi.fn(),
      onStartSearchPractice: vi.fn(),
    }
    renderComponent(h(SearchControlsPanel, { ...searchBaseProps, isCrossLoadIncomplete: true }), dom.container)
    const partialButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('刷技术实务'),
    )!
    expect(partialButton.disabled).toBe(true)
    renderComponent(h(SearchControlsPanel, { ...searchBaseProps, isCrossLoadIncomplete: false }), dom.container)
    const readyButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('刷技术实务'),
    )!
    expect(readyButton.disabled).toBe(false)

    const lectureMatch = {
      subjectCode: 'fire_technical',
      subjectShortName: '技术实务',
      lecture: {
        kpId: 10,
        code: 'L10',
        lessonNo: 10,
        title: '防火间距',
        chapter: '总平面布局',
        pageStart: 1,
        pageEnd: 2,
        outline: [],
        sections: [],
      },
      page: 1,
      matchedKinds: ['text'] as ['text'],
      snippet: '防火间距 12',
      snippetKind: 'text' as const,
      score: 1,
      hitCount: 1,
    }
    renderComponent(
      h(LectureSearchResults, {
        subjectCode: 'fire_technical',
        lectureCount: 1,
        tableCount: 0,
        searchTokens: ['防火'],
        activeQuery: '防火',
        lectureScope: 'all',
        crossSubject: true,
        canCrossSearch: true,
        visibleLimit: 60,
        isLoadingTargetLectures: false,
        isCrossLoadIncomplete: true,
        hasLoadedTargetLectures: true,
        targetLectureErrors: [],
        lectureMatches: [lectureMatch],
        lectureQuestionsBySubject: new Map([['fire_technical', new Map([[10, [1]]])]]),
        onRetryLectures: vi.fn(),
        onShowMore: vi.fn(),
        onStartRun: vi.fn(),
      }),
      dom.container,
    )
    expect(dom.container.textContent).toContain('以下结果暂不完整')
    const lecturePracticeButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('刷本讲真题'),
    )!
    expect(lecturePracticeButton.disabled).toBe(true)

    renderComponent(h(ExamCountdownBanner, { examName: '一级注册消防工程师' }), dom.container)
    expect(dom.container.querySelector('.examCountdown')).toBeNull()
    renderComponent(h(ExamCountdownBanner, { examName: '中级注册安全工程师' }), dom.container)
    expect(dom.container.querySelector('.examCountdown')).not.toBeNull()
  })

  it('keeps practice action handlers stable, clamps notes, and counts settled review notes (U8/P3)', () => {
    const hook = renderHook(
      (props: { noteDraft: string }) => usePracticeViewActions(makeViewActionParams(props)),
      { noteDraft: 'a' },
      dom,
    )
    const first = hook.result.current
    hook.rerender({ noteDraft: 'b' })
    expect(hook.result.current.goToIndex).toBe(first.goToIndex)
    expect(hook.result.current.handleCheckCurrentInStudyMode).toBe(first.handleCheckCurrentInStudyMode)
    expect(hook.result.current.handleExitView).toBe(first.handleExitView)
    expect(hook.result.current.handleAppendAiReplyToNote).toBe(first.handleAppendAiReplyToNote)
    hook.unmount()

    // Live getters keep appended AI notes based on the latest draft held below PracticeView.
    let liveNote = '已有笔记'
    const handleNoteChange = vi.fn()
    const getterHook = renderHook(
      () =>
        usePracticeViewActions(
          makeViewActionParams({
            noteDraft: 'stale',
            getNoteDraft: () => liveNote,
            handleNoteChange,
          }),
        ),
      {},
      dom,
    )
    liveNote = '最新笔记'
    getterHook.result.current.handleAppendAiReplyToNote('AI 补充')
    expect(handleNoteChange).toHaveBeenCalledWith('最新笔记\n\n【AI 笔记】\nAI 补充', true)
    getterHook.unmount()

    expect(clampNoteText('x'.repeat(13000))).toHaveLength(12000)
    const quoted = buildQuotedNote('a'.repeat(11995), 'b'.repeat(30))
    expect(quoted.truncated).toBe(true)
    expect(quoted.value).toHaveLength(12000)
    expect(buildQuotedNote('', '历史笔记')).toEqual({ value: '历史笔记', truncated: false })

    const settledRun = makeSettledRun({}, { note: '', reviewNote: '复盘补记' })
    expect(countPracticeRunNotes({ questions: makeSampleSubjectPack().questions, settledRun })).toBe(1)
    expect(
      countPracticeRunNotes({
        questions: makeSampleSubjectPack().questions,
        settledRun: makeSettledRun({}, { note: '', reviewNote: '' }),
        currentQuestionId: 1,
        currentNoteDraft: '实时复盘',
      }),
    ).toBe(1)
    const activeRun = makeActiveRun({ drafts: { 1: { selected: [], excluded: [], note: '', updatedAt: 1 } } })
    expect(
      countPracticeRunNotes({
        questions: makeSampleSubjectPack().questions,
        activeRun,
        currentQuestionId: 1,
        currentNoteDraft: '实时笔记',
      }),
    ).toBe(1)
  })

  it('updates the practice header note count live while the draft lives below PracticeView (U8)', async () => {
    const pack = makeSampleSubjectPack()
    const activeRun = makeActiveRun({
      questionIds: [1],
      drafts: { 1: { selected: [], excluded: [], note: '', updatedAt: 1 } },
    })
    const progress = { ...createEmptyProgress(), activeRuns: { [activeRun.id]: activeRun } }
    renderComponent(
      h(PracticeView, {
        pack,
        packsRef: { current: { [pack.subject.code]: pack } },
        progressRef: { current: progress },
        settingsRef: { current: { ...DEFAULT_LOCAL_SETTINGS } },
        activeRun,
        progress,
        stats: new Map(),
        theme: 'light',
        commitProgress: vi.fn(),
        setCurrentSubjectCode: vi.fn(),
        onNavigateToPractice: vi.fn(),
        onToggleTheme: vi.fn(),
        onExit: vi.fn(),
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(dom.container.querySelector('.practiceBarTitle')?.textContent).not.toContain('笔记')
    const textarea = dom.container.querySelector('#note-input-mobile') as unknown as { value: string }
    expect(textarea).not.toBeNull()
    textarea.value = '新写的笔记'
    ;(textarea as unknown as { dispatchEvent: (event: MiniEvent) => void }).dispatchEvent(
      new MiniEvent('input', { bubbles: true }),
    )
    await flushMicrotasks()
    expect(dom.container.querySelector('.practiceBarTitle')?.textContent).toContain('笔记 1')
  })

  it('surfaces hidden-subject in-progress drafts on home and history pages (P3)', async () => {
    const visibleSubjects = [makeManifestSubject('other_safety', '其他安全')]
    const hiddenRuns = {
      'run-hidden': makeActiveRun({
        id: 'run-hidden',
        subjectCode: 'fire_case',
        title: '隐藏科目草稿',
        updatedAt: 100,
      }),
    }
    expect(collectRunsOutsideSubjects(hiddenRuns, visibleSubjects)).toHaveLength(1)
    expect(collectRunsForHiddenSubjects(hiddenRuns, ['fire_case'])).toHaveLength(1)
    expect(collectRunsForHiddenSubjects(hiddenRuns, ['other_safety'])).toHaveLength(0)

    const progress = { ...createEmptyProgress(), activeRuns: hiddenRuns }
    const onResumeRun = vi.fn()
    const onGoStudy = vi.fn()
    const basePack = makeSampleSubjectPack()
    const otherPack: SubjectPack = {
      ...basePack,
      subject: { ...basePack.subject, code: 'other_safety', name: '其他安全', shortName: '其他安全' },
    }
    renderComponent(
      h(HomeView, {
        subjects: visibleSubjects,
        currentSubjectCode: 'other_safety',
        onSelectSubject: vi.fn(),
        pack: otherPack,
        packs: { other_safety: otherPack },
        loadingPack: false,
        progress,
        stats: new Map(),
        practiceMode: 'study',
        shuffleQuestions: false,
        shuffleOptions: false,
        onChangePracticeMode: vi.fn(),
        onToggleShuffleQuestions: vi.fn(),
        onToggleShuffleOptions: vi.fn(),
        onStartRun: vi.fn(),
        onResumeRun,
        onAbandonRun: vi.fn(),
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    await flushMicrotasks()
    const homeBanner = dom.container.querySelector('.hiddenDraftBanner')
    expect(homeBanner?.textContent).toContain('隐藏科目草稿')
    const resumeBtn = Array.from(homeBanner!.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('继续练习'),
    )!
    resumeBtn.click()
    expect(onResumeRun).toHaveBeenCalledWith('run-hidden')

    renderComponent(
      h(HistoryView, {
        subjects: visibleSubjects,
        hiddenSubjectCodes: ['fire_case'],
        packs: {},
        progress,
        commitProgress: vi.fn(),
        onOpenSettledRun: vi.fn(),
        onGoStudy,
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    await flushMicrotasks()
    const historyNotice = dom.container.querySelector('.hiddenActiveDraftNotice')
    expect(historyNotice?.textContent).toContain('隐藏科目草稿')
    const goBtn = Array.from(historyNotice!.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('去学习主页继续'),
    )!
    goBtn.click()
    expect(onGoStudy).toHaveBeenCalledTimes(1)
  })

  it('uses resolvable pending items for home counts and keeps the stored fallback while the pack is unavailable', () => {
    const basePack = makeSampleSubjectPack()
    const trimmedPack: SubjectPack = {
      ...basePack,
      questions: basePack.questions.filter((question) => question.id !== 3),
    }
    const pendingRun = makeSettledRun({
      id: 'home-pending',
      questionIds: [1, 3],
      items: [
        {
          questionId: 1,
          canonicalId: 1,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
        {
          questionId: 3,
          canonicalId: 3,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          gradingStatus: 'pending',
          textAnswer: '待自评作答',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 1,
      maxScore: 5,
      correctCount: 1,
      skippedCount: 1,
      pendingCount: 1,
    })
    const progress = { ...createEmptyProgress(), settledRuns: { [pendingRun.id]: pendingRun } }
    const hook = renderHook(
      (props: { pack: SubjectPack | null }) =>
        useHomeDashboard({
          currentSubjectCode: 'fire_technical',
          pack: props.pack,
          progress,
          stats: new Map(),
          onStartRun: vi.fn(),
          onNotify: vi.fn(),
        }),
      { pack: trimmedPack as SubjectPack | null },
      dom,
    )

    expect(hook.result.current.pendingSettledRuns).toHaveLength(0)
    expect(hook.result.current.pendingSubjectiveTotal).toBe(0)

    hook.rerender({ pack: null })
    expect(hook.result.current.pendingSettledRuns).toHaveLength(1)
    expect(hook.result.current.pendingSubjectiveTotal).toBe(1)

    hook.rerender({ pack: basePack })
    expect(hook.result.current.pendingSettledRuns).toHaveLength(1)
    expect(hook.result.current.pendingSubjectiveTotal).toBe(1)
    hook.unmount()
  })

  it('recomputes History pending cards against loaded packs and resets the hidden pending filter (U5)', async () => {
    const basePack = makeSampleSubjectPack()
    const trimmedPack: SubjectPack = {
      ...basePack,
      questions: basePack.questions.filter((question) => question.id !== 3),
    }
    const pendingRun = makeSettledRun({
      id: 'history-pending',
      title: '待评案例卷',
      questionIds: [1, 3],
      items: [
        {
          questionId: 1,
          canonicalId: 1,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
        {
          questionId: 3,
          canonicalId: 3,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          gradingStatus: 'pending',
          textAnswer: '待自评作答',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 1,
      maxScore: 5,
      correctCount: 1,
      skippedCount: 1,
      pendingCount: 1,
    })
    const progress = { ...createEmptyProgress(), settledRuns: { [pendingRun.id]: pendingRun } }
    const onOpenSettledRun = vi.fn()
    const baseProps = {
      subjects: [makeManifestSubject('fire_technical', '技术实务')],
      progress,
      commitProgress: vi.fn(),
      onOpenSettledRun,
      onGoStudy: vi.fn(),
      onNotify: vi.fn(),
    }

    renderComponent(h(HistoryView, { ...baseProps, packs: {} }), dom.container)
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('待自评 (1)')
    expect(dom.container.querySelector('.historyCard .chip.warn')?.textContent).toContain('待自评 1')
    expect(dom.container.querySelector('.historyScoreRate')?.textContent).toContain('待评 4 分')

    const pendingFilter = Array.from(dom.container.querySelectorAll('.historyFilterRow button')).find((button) =>
      button.textContent?.includes('待自评 (1)'),
    )
    pendingFilter!.click()
    await flushMicrotasks()
    const openPendingButton = Array.from(dom.container.querySelectorAll('.historyCard button')).find((button) =>
      button.textContent?.includes('去自评 / 解析'),
    )
    expect(openPendingButton).toBeTruthy()
    openPendingButton!.click()
    expect(onOpenSettledRun).toHaveBeenLastCalledWith('history-pending', true)

    renderComponent(h(HistoryView, { ...baseProps, packs: { fire_technical: trimmedPack } }), dom.container)
    await flushMicrotasks()
    expect(dom.container.textContent).not.toContain('待自评 (1)')
    expect(dom.container.querySelector('.historyCard .chip.warn')).toBeNull()
    expect(dom.container.querySelector('.historyScoreRate')?.textContent).not.toContain('待评')
    expect(dom.container.querySelector('.historyEmpty')).toBeNull()
    const viewButton = Array.from(dom.container.querySelectorAll('.historyCard button')).find((button) =>
      button.textContent?.includes('查看解析'),
    )
    expect(viewButton).toBeTruthy()
    viewButton!.click()
    expect(onOpenSettledRun).toHaveBeenLastCalledWith('history-pending', false)
  })

  it('falls back to all records when switching away from a pending-only subject filter (U5)', async () => {
    const fireTechnicalPack: SubjectPack = { ...makeSampleSubjectPack(), years: ['2025'] }
    const fireCasePack: SubjectPack = {
      ...fireTechnicalPack,
      subject: {
        ...fireTechnicalPack.subject,
        code: 'fire_case',
        name: '消防安全案例分析',
        shortName: '案例分析',
      },
    }
    const pendingRun = makeSettledRun({
      id: 'technical-pending',
      subjectCode: 'fire_technical',
      title: '技术待评卷',
      questionIds: [3],
      items: [
        {
          questionId: 3,
          canonicalId: 3,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          gradingStatus: 'pending',
          textAnswer: '待自评',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 0,
      maxScore: 4,
      correctCount: 0,
      skippedCount: 1,
      pendingCount: 1,
    })
    const completedRun = makeSettledRun({
      id: 'case-completed',
      subjectCode: 'fire_case',
      title: '案例已完成卷',
      settledAt: 3000,
    })
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        [pendingRun.id]: pendingRun,
        [completedRun.id]: completedRun,
      },
    }
    renderComponent(
      h(HistoryView, {
        subjects: [makeManifestSubject('fire_technical', '技术实务'), makeManifestSubject('fire_case', '案例分析')],
        packs: { fire_technical: fireTechnicalPack, fire_case: fireCasePack },
        progress,
        commitProgress: vi.fn(),
        onOpenSettledRun: vi.fn(),
        onGoStudy: vi.fn(),
        onNotify: vi.fn(),
      }),
      dom.container,
    )
    await flushMicrotasks()

    const pendingFilter = Array.from(dom.container.querySelectorAll('.historyFilterRow button')).find((button) =>
      button.textContent?.includes('待自评 (1)'),
    )
    pendingFilter!.click()
    await flushMicrotasks()
    expect(dom.container.querySelector('.historyCard')?.textContent).toContain('技术待评卷')
    expect(dom.container.textContent).not.toContain('案例已完成卷')

    const caseSubjectButton = Array.from(dom.container.querySelectorAll('.homeScopeBar button')).find((button) =>
      button.textContent?.includes('案例分析'),
    )
    caseSubjectButton!.click()
    await flushMicrotasks()
    expect(dom.container.querySelector('.historyEmpty')).toBeNull()
    expect(dom.container.querySelector('.historyCard')?.textContent).toContain('案例已完成卷')
    expect(dom.container.textContent).not.toContain('待自评 (1)')
    const allFilter = Array.from(dom.container.querySelectorAll('.historyFilterRow button')).find(
      (button) => button.textContent?.trim() === '全部',
    )
    expect(allFilter?.getAttribute('aria-pressed')).toBe('true')
  })

  it('attaches hiddenSubjectCodes to SW precache messages only when configured (P3-5)', async () => {
    setSwHiddenSubjectCodes(['fire_case'])
    const messages: Array<{ message: Record<string, unknown>; ports?: MessagePort[] }> = []
    const postMessage = vi.fn((message: Record<string, unknown>, ports?: MessagePort[]) => {
      messages.push({ message, ports })
      if (message.type === 'PREPARE_OFFLINE') {
        ports?.[0]?.postMessage({ ready: true })
        ports?.[0]?.close()
      } else if (message.type === 'PRECACHE_MEDIA' || message.type === 'GET_MEDIA_CACHE_STATUS') {
        ports?.[0]?.postMessage({ cached: 1, total: 2, caching: false })
        ports?.[0]?.close()
      }
    })
    await registerAppServiceWorker({
      container: { register: vi.fn(async () => ({ active: { postMessage } })) },
    })
    await requestOfflineDataPrecache()
    await requestMediaPrecache()
    await getMediaCacheStatus()
    expect(messages.find((entry) => entry.message.type === 'PREPARE_OFFLINE')?.message).toEqual({
      type: 'PREPARE_OFFLINE',
      hiddenSubjectCodes: ['fire_case'],
    })
    expect(messages.find((entry) => entry.message.type === 'PRECACHE_MEDIA')?.message).toEqual({
      type: 'PRECACHE_MEDIA',
      hiddenSubjectCodes: ['fire_case'],
    })
    expect(messages.find((entry) => entry.message.type === 'GET_MEDIA_CACHE_STATUS')?.message).toEqual({
      type: 'GET_MEDIA_CACHE_STATUS',
      hiddenSubjectCodes: ['fire_case'],
    })
    expect(getSwHiddenSubjectCodes()).toEqual(['fire_case'])

    // Auto-precache request also carries hidden codes.
    resetSwStatusForTests()
    setSwHiddenSubjectCodes(['fire_case'])
    const controllerListeners = new Set<() => void>()
    const autoPost = vi.fn()
    const container = {
      controller: null as { postMessage: typeof autoPost } | null,
      register: vi.fn(async () => ({ active: {} })),
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'controllerchange') controllerListeners.add(fn)
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'controllerchange') controllerListeners.delete(fn)
      },
    }
    await registerAppServiceWorker({ container })
    container.controller = { postMessage: autoPost }
    for (const listener of controllerListeners) listener()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(autoPost).toHaveBeenCalledWith({
      type: 'AUTO_PRECACHE_MEDIA',
      hiddenSubjectCodes: ['fire_case'],
    })

    setSwHiddenSubjectCodes([])
    resetSwStatusForTests()
    messages.length = 0
    postMessage.mockClear()
    await registerAppServiceWorker({
      container: { register: vi.fn(async () => ({ active: { postMessage } })) },
    })
    await requestOfflineDataPrecache()
    await requestMediaPrecache()
    expect(messages.find((entry) => entry.message.type === 'PREPARE_OFFLINE')?.message).toEqual({
      type: 'PREPARE_OFFLINE',
      hiddenSubjectCodes: [],
    })
    expect(messages.find((entry) => entry.message.type === 'PRECACHE_MEDIA')?.message).toEqual({
      type: 'PRECACHE_MEDIA',
      hiddenSubjectCodes: [],
    })
  })

  it('syncs hidden subject codes from useSubjectPacks into the SW client state (P3-5)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    const currentSubjectCodeRef = { current: 'other_safety' }
    const setCurrentSubjectCode = vi.fn()
    const notify = vi.fn()
    const hook = renderHook(
      (props: { hiddenSubjectCodes: string[] }) =>
        useSubjectPacks({
          currentSubjectCodeRef,
          setCurrentSubjectCode,
          notify,
          hiddenSubjectCodes: props.hiddenSubjectCodes,
        }),
      { hiddenSubjectCodes: ['fire_case'] },
      dom,
    )
    await flushMicrotasks()
    expect(getSwHiddenSubjectCodes()).toEqual(['fire_case'])
    hook.rerender({ hiddenSubjectCodes: ['fire_case', 'fire_technical'] })
    await flushMicrotasks()
    expect(getSwHiddenSubjectCodes()).toEqual(['fire_case', 'fire_technical'])
    hook.unmount()
  })

  it('waits for local settings hydration before loading packs or overwriting SW hidden preferences', async () => {
    const fetchMock = vi.fn(async () => new Response('offline', { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)
    setSwHiddenSubjectCodes(['fire_case'])
    const currentSubjectCodeRef = { current: 'other_safety' }
    const setCurrentSubjectCode = vi.fn()
    const notify = vi.fn()
    const hook = renderHook(
      (props: { hydrationReady: boolean; hiddenSubjectCodes: string[] }) =>
        useSubjectPacks({
          currentSubjectCodeRef,
          setCurrentSubjectCode,
          notify,
          hiddenSubjectCodes: props.hiddenSubjectCodes,
          hydrationReady: props.hydrationReady,
        }),
      { hydrationReady: false, hiddenSubjectCodes: ['fire_technical'] },
      dom,
    )
    await flushMicrotasks()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(getSwHiddenSubjectCodes()).toEqual(['fire_case'])

    hook.rerender({ hydrationReady: true, hiddenSubjectCodes: ['fire_technical'] })
    await flushMicrotasks()
    expect(fetchMock).toHaveBeenCalled()
    expect(getSwHiddenSubjectCodes()).toEqual(['fire_technical'])
    hook.unmount()
    setSwHiddenSubjectCodes([])
  })

  it('keeps touch targets at least 44px on coarse pointers (P3)', () => {
    const responsiveCss = read('src/styles/practice-responsive.css')
    const lectureCss = read('src/styles/lecture.css')
    expect(responsiveCss).toMatch(/@media \(pointer: coarse\)\s*\{[\s\S]*?\.shortcutHelpBtn\s*\{[^}]*width:\s*44px/)
    expect(lectureCss).toMatch(/\.lectureExampleToggle\s*\{[^}]*min-height:\s*44px/)
  })
})
