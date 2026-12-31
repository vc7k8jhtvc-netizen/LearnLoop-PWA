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
import {
  FullTextSearchTab,
  resolveSearchTypeAfterLoads,
  summarizeCrossSubjectLoad,
} from '../components/home/FullTextSearchTab'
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
import { useHashRoute } from '../hooks/useHashRoute'
import { usePracticeShortcuts } from '../hooks/usePracticeShortcuts'
import {
  getSwHiddenSubjectCodes,
  resetSwStatusForTests,
  registerAppServiceWorker,
  requestMediaPrecache,
  requestOfflineDataPrecache,
  setSwHiddenSubjectCodes,
} from '../lib/swRegister'
import { getMediaCacheStatus } from '../lib/mediaCacheStatus'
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

  it('blocks browser back changes when a settings form is dirty and restores hash on cancel (U1)', () => {
    ;(dom.window.location as { hash: string }).hash = '#/home'
    const confirm = vi.fn(() => false)
    ;(dom.window as unknown as { confirm: typeof confirm }).confirm = confirm
    const cleanup = installUnsavedClickGuard(
      () => true,
      () => null,
    )
    const hook = renderHook(() => useHashRoute(), undefined, dom)
    expect(hook.result.current.route).toEqual({ view: 'home' })

    ;(dom.window.location as { hash: string }).hash = '#/settings'
    dom.document.windowTarget.dispatchEvent(new MiniEvent('popstate'))
    expect(confirm).toHaveBeenCalledWith('当前有未保存的修改，确定离开吗？')
    expect(hook.result.current.route).toEqual({ view: 'home' })
    expect((dom.window.location as { hash: string }).hash).toBe('#/home')

    confirm.mockReturnValue(true)
    ;(dom.window.location as { hash: string }).hash = '#/settings'
    dom.document.windowTarget.dispatchEvent(new MiniEvent('hashchange'))
    expect(hook.result.current.route).toEqual({ view: 'settings' })
    expect((dom.window.location as { hash: string }).hash).toBe('#/settings')

    cleanup()
    hook.unmount()
    expect(hasUnsavedFormGuard()).toBe(false)
    expect(confirmUnsavedFormLeave()).toBe(true)
  })

  it('closes the topmost focus-trapped overlay on browser back without changing route (U1)', () => {
    ;(dom.window.location as { hash: string }).hash = '#/practice/run-1'
    const onEscape = vi.fn()
    const dialogEl = dom.document.createElement('div')
    dialogEl.appendChild(dom.document.createElement('button'))
    dom.document.body.appendChild(dialogEl)
    const containerRef = { current: dialogEl as unknown as HTMLElement }
    const hook = renderHook(
      () => {
        const route = useHashRoute()
        useFocusTrap({ active: true, containerRef, onEscape })
        return route
      },
      undefined,
      dom,
    )
    dom.flushRaf()
    expect(hook.result.current.route).toEqual({ view: 'practice', runId: 'run-1', settled: false })

    ;(dom.window.location as { hash: string }).hash = '#/home'
    dom.document.windowTarget.dispatchEvent(new MiniEvent('popstate'))
    expect(onEscape).toHaveBeenCalledTimes(1)
    expect(hook.result.current.route).toEqual({ view: 'practice', runId: 'run-1', settled: false })
    expect((dom.window.location as { hash: string }).hash).toBe('#/practice/run-1')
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
    })
    expect(messages.find((entry) => entry.message.type === 'PRECACHE_MEDIA')?.message).toEqual({
      type: 'PRECACHE_MEDIA',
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

  it('keeps touch targets at least 44px on coarse pointers (P3)', () => {
    const responsiveCss = read('src/styles/practice-responsive.css')
    const lectureCss = read('src/styles/lecture.css')
    expect(responsiveCss).toMatch(/@media \(pointer: coarse\)\s*\{[\s\S]*?\.shortcutHelpBtn\s*\{[^}]*width:\s*44px/)
    expect(lectureCss).toMatch(/\.lectureExampleToggle\s*\{[^}]*min-height:\s*44px/)
  })
})
