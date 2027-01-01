import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PracticeView } from '../components/PracticeView'
import { usePracticeAutoAdvance } from '../components/practice/usePracticeAutoAdvance'
import { usePracticeDerivedState } from '../components/practice/usePracticeDerivedState'
import {
  scrollPracticePaneToTop,
  scrollPracticeQuestionIntoView,
  useIsDesktop,
  useSidePaneOverlayEscape,
  useSoftKeyboardOpen,
} from '../components/practice/usePracticeOverlays'
import {
  usePracticeViewActions,
  type UsePracticeViewActionsParams,
} from '../components/practice/usePracticeViewActions'
import { clearHomeTabStateCacheForTests, setBankTabState } from '../components/home/homeTabStateCache'
import { useSubjectBankFilter } from '../components/home/useSubjectBankFilter'
import { resolveSettingsReturnRoute } from '../lib/settingsReturnRoute'
import { createEmptyProgress } from '../lib/progressSanitize'
import { DEFAULT_LOCAL_SETTINGS } from '../lib/storage'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  DraftItem,
  Question,
  SettledItem,
  SettledRun,
  SyncableProgress,
} from '../types'
import {
  MiniEvent,
  type MiniDomHandle,
  flushMicrotasks,
  installMiniDom,
  renderComponent,
  renderHook,
} from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

const { flushAllMistakeAnnotations, flushMistakeAnnotation } = vi.hoisted(() => ({
  flushAllMistakeAnnotations: vi.fn(),
  flushMistakeAnnotation: vi.fn(),
}))

vi.mock('../components/practice/MistakeAnnotationPanel', () => ({
  flushAllMistakeAnnotations,
  flushMistakeAnnotation,
}))

function makeStat(partial: Partial<CanonicalQuestionStat>): CanonicalQuestionStat {
  return {
    canonicalId: 1,
    attemptCount: 0,
    lastAttemptAt: 0,
    latestOutcome: 'correct',
    accuracy: 1,
    wrongCount: 0,
    omissionCount: 0,
    correctCount: 0,
    skippedCount: 0,
    consecutiveCorrect: 0,
    consecutiveWrong: 0,
    reviewStage: 'unseen',
    isDueForReview: false,
    hasWrong: false,
    hasOmission: false,
    ...partial,
  } as CanonicalQuestionStat
}

function pendingSettledItem(question: Question): SettledItem {
  return {
    questionId: question.id,
    canonicalId: question.canonicalId,
    questionType: question.type,
    selected: [],
    correctOptionIds: question.correctOptionIds,
    outcome: 'skipped',
    earnedScore: 0,
    maxScore: 4,
    gradingStatus: 'pending',
    note: '',
    noteUpdatedAt: 0,
  }
}

describe('practice view action and overlay hooks', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    dom.window.scrollTo = vi.fn()
    clearHomeTabStateCacheForTests()
    flushAllMistakeAnnotations.mockReset()
    flushMistakeAnnotation.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    dom.teardown()
  })

  it('flushes mistake annotations and timer state before submit, and handles navigation/reveal/options', async () => {
    const pack = makeSampleSubjectPack()
    const q0 = pack.questions[0]
    const q1 = pack.questions[1]
    const q2 = pack.questions[2]
    const activeRun: ActiveRun = {
      id: 'run-actions',
      subjectCode: pack.subject.code,
      title: '动作测试',
      subtitle: '3 题',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [q0.id, q1.id, q2.id],
      currentIndex: 0,
      drafts: {},
      createdAt: 1,
      updatedAt: 1,
    }
    const progressRef = {
      current: { ...createEmptyProgress(), activeRuns: { [activeRun.id]: activeRun } } as SyncableProgress,
    }
    const callbacks = {
      onUpdateDraft: vi.fn(),
      onToggleOption: vi.fn(() => ({
        previousSelected: [],
        wasExcluded: false,
        resultingDraft: { selected: ['A'], excluded: [], updatedAt: 2 },
      })),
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
      cancelAutoAdvance: vi.fn(),
      scheduleAutoAdvance: vi.fn(),
      flushNote: vi.fn(),
      flushTextAnswer: vi.fn(),
      handleNoteChange: vi.fn(),
    }
    const timerRef = { current: { flush: vi.fn(() => 4321) } }
    const reportTitleRef = { current: { focus: vi.fn() } as unknown as HTMLHeadingElement }
    const readingPaneRef = { current: null as HTMLDivElement | null }
    const summaryTriggerRef = { current: null as HTMLElement | null }
    const goToIndexRef = { current: vi.fn() }
    const baseParams: UsePracticeViewActionsParams = {
      pack,
      stats: new Map(),
      progressRef,
      activeRun,
      isSettled: false,
      isRevealed: false,
      isDesktop: false,
      questions: [q0, q1, q2],
      currentIndex: 0,
      currentQuestion: q0,
      currentSelected: [],
      settledByQid: new Map(),
      prevSteppedIndex: null,
      nextSteppedIndex: 1,
      navigationContext: 'ctx-0',
      autoAdvanceOnCorrect: true,
      instantCheckSingleChoice: true,
      noteDraft: '已有笔记',
      textAnswerDraft: '',
      initialJumpToPending: false,
      reportTitleRef,
      readingPaneRef,
      summaryTriggerRef,
      timerRef,
      goToIndexRef,
      ...callbacks,
    }
    const hook = renderHook(
      (props: Partial<UsePracticeViewActionsParams>) => usePracticeViewActions({ ...baseParams, ...props }),
      {},
      dom,
    )
    const api = () => hook.result.current

    // Navigation flushes drafts and moves index
    api().handleGoNext()
    expect(callbacks.cancelAutoAdvance).toHaveBeenCalled()
    expect(callbacks.flushNote).toHaveBeenCalled()
    expect(callbacks.flushTextAnswer).toHaveBeenCalled()
    expect(callbacks.setQuestionTransitionDir).toHaveBeenCalledWith('next')
    expect(callbacks.onChangeIndex).toHaveBeenCalledWith(activeRun.id, activeRun.questionIds.indexOf(q1.id))

    // goToIndex clamps and ignores empty question lists
    api().goToIndex(99)
    expect(callbacks.onChangeIndex).toHaveBeenLastCalledWith(activeRun.id, activeRun.questionIds.indexOf(q2.id))
    hook.rerender({ questions: [] })
    api().goToIndex(1)

    // Study-mode option instant check reveals and schedules auto-advance
    hook.rerender({})
    const tap = api().handleToggleOption(activeRun.id, q0.id, q0.type, 'A')
    expect(tap).toBeTruthy()
    expect(callbacks.onUpdateDraft).toHaveBeenCalledWith(activeRun.id, q0.id, { revealed: true })
    expect(callbacks.scheduleAutoAdvance).toHaveBeenCalledWith(1, 'ctx-0')

    // Study-mode check requires a selection for objective questions and handles subjective ones
    hook.rerender({ nextSteppedIndex: null })
    api().handleCheckCurrentInStudyMode()
    expect(callbacks.onNotify).toHaveBeenCalledWith('请先选择一个答案再核对', 'info')
    hook.rerender({ currentQuestion: q2, currentSelected: [] })
    api().handleCheckCurrentInStudyMode()
    expect(callbacks.onUpdateDraft).toHaveBeenLastCalledWith(activeRun.id, q2.id, { revealed: true })

    // Submit flow flushes annotations and timer before opening summary / settling
    hook.rerender({ currentQuestion: q0, nextSteppedIndex: 1 })
    callbacks.flushNote.mockClear()
    callbacks.flushTextAnswer.mockClear()
    callbacks.onUpdateRunTimer.mockClear()
    flushAllMistakeAnnotations.mockClear()
    api().handleSubmitClick({
      currentTarget: { id: 'submit-btn' } as unknown as EventTarget,
    } as unknown as Event)
    expect(flushAllMistakeAnnotations).toHaveBeenCalledTimes(1)
    expect(callbacks.onUpdateRunTimer).toHaveBeenCalledWith(activeRun.id, { elapsedMs: 4321 })
    expect(summaryTriggerRef.current).toBeTruthy()
    expect(callbacks.setDrawerOpen).toHaveBeenCalledWith(false)
    expect(callbacks.setSummaryOpen).toHaveBeenCalledWith(true)

    api().handleQuickSubmit()
    expect(flushAllMistakeAnnotations).toHaveBeenCalledTimes(2)
    expect(callbacks.onSubmitRun).toHaveBeenCalledWith(activeRun.id, 4321)
    expect(callbacks.setSettledIdx).toHaveBeenCalledWith(0)

    // Mode switch, summary edit, AI overlays, settings, session LRU, note append
    api().handleSwitchRunMode('exam')
    expect(callbacks.onChangeRunMode).toHaveBeenCalledWith(activeRun.id, 'exam')
    expect(callbacks.onNotify).toHaveBeenCalledWith('已切换为「模考」模式', 'info')

    callbacks.onChangeIndex.mockClear()
    api().handleSummaryEdit(2)
    await flushMicrotasks()
    expect(callbacks.setSummaryOpen).toHaveBeenCalledWith(false)
    expect(callbacks.onChangeIndex).toHaveBeenCalledWith(activeRun.id, activeRun.questionIds.indexOf(q2.id))

    api().handleScrollToSettledReport()
    dom.flushRaf()
    expect(callbacks.setSettledOverviewCollapsed).toHaveBeenCalledWith(false)
    expect(reportTitleRef.current.focus).toHaveBeenCalled()

    api().handleOpenAiImport(null, { autoStart: true })
    expect(callbacks.setAiImportState).toHaveBeenCalledWith({ open: true, triggerEl: null, autoStart: true })
    api().handleOpenAiAssistant('mistake', null)
    expect(callbacks.setAiAssistantMounted).toHaveBeenCalledWith(true)
    expect(callbacks.setAiAssistantState).toHaveBeenCalledWith({ open: true, mode: 'mistake', triggerEl: null })
    api().handleCloseAiAssistant()
    expect(callbacks.setAiAssistantState).toHaveBeenLastCalledWith({ open: false, mode: 'explain', triggerEl: null })
    api().handleOpenSettingsFromModal()
    expect(callbacks.onOpenSettings).toHaveBeenCalledWith('ai')
    expect(flushAllMistakeAnnotations).toHaveBeenCalledTimes(3)

    for (let i = 0; i < 21; i += 1) {
      api().handleAiSessionChange(`session-${i}`, {} as never)
    }
    expect(api().aiSessionCacheRef.current.size).toBe(20)
    expect(api().aiSessionCacheRef.current.has('session-0')).toBe(false)
    expect(api().aiSessionCacheRef.current.has('session-20')).toBe(true)

    api().handleAppendAiReplyToNote('AI 补充')
    expect(callbacks.handleNoteChange).toHaveBeenCalledWith('已有笔记\n\n【AI 笔记】\nAI 补充', true)
    hook.rerender({ noteDraft: '' })
    callbacks.handleNoteChange.mockClear()
    api().handleAppendAiReplyToNote('   ')
    expect(callbacks.handleNoteChange).not.toHaveBeenCalled()
    api().handleAppendAiReplyToNote('仅此一段')
    expect(callbacks.handleNoteChange).toHaveBeenCalledWith('【AI 笔记】\n仅此一段', true)

    // KP practice selection modes
    const stats = new Map<number, CanonicalQuestionStat>([
      [q0.canonicalId, makeStat({ canonicalId: q0.canonicalId, attemptCount: 1, latestOutcome: 'wrong' })],
      [q2.canonicalId, makeStat({ canonicalId: q2.canonicalId, attemptCount: 1, latestOutcome: 'correct' })],
    ])
    hook.rerender({ stats, noteDraft: '' })
    api().handleStartKpPractice(pack.knowledgePoints[0], 'wrong')
    expect(callbacks.onStartRun).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('（错题）'), questionIds: [q0.id] }),
    )
    api().handleStartKpPractice(pack.knowledgePoints[0], 'all')
    expect(callbacks.onStartRun).toHaveBeenLastCalledWith(expect.objectContaining({ questionIds: [q0.id, q2.id] }))
    callbacks.onNotify.mockClear()
    api().handleStartKpPractice(pack.knowledgePoints[0], 'unseen')
    expect(callbacks.onNotify).toHaveBeenCalledWith('当前筛选条件下该知识点没有题目', 'error')

    // Pristine exit abandons; dirty draft/knowledge does not
    progressRef.current = { ...createEmptyProgress(), activeRuns: { [activeRun.id]: activeRun } }
    api().handleExitView()
    expect(callbacks.cancelAutoAdvance).toHaveBeenCalled()
    expect(callbacks.onAbandonPristineRun).toHaveBeenCalledWith(activeRun.id)
    expect(callbacks.onExit).toHaveBeenCalled()
    callbacks.onAbandonPristineRun.mockClear()
    hook.rerender({ noteDraft: '非空笔记' })
    api().handleExitView()
    expect(callbacks.onAbandonPristineRun).not.toHaveBeenCalled()
    hook.unmount()
  })

  it('handles settled navigation, pending jumps, initial jump, and empty question guards', async () => {
    const pack = makeSampleSubjectPack()
    const q0 = pack.questions[0]
    const q1 = pack.questions[1]
    const q2 = pack.questions[2]
    const settledItem = pendingSettledItem(q1)
    const settledRun: SettledRun = {
      id: 'run-settled',
      subjectCode: pack.subject.code,
      title: '结算测试',
      subtitle: '3 题',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [q0.id, q1.id, q2.id],
      items: [
        { ...pendingSettledItem(q0), gradingStatus: 'self', outcome: 'correct', earnedScore: 4, maxScore: 4 },
        settledItem,
        { ...pendingSettledItem(q2), gradingStatus: 'self', outcome: 'correct', earnedScore: 4, maxScore: 4 },
      ],
      totalScore: 8,
      maxScore: 12,
      correctCount: 2,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      pendingCount: 1,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    const callbacks = {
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
      cancelAutoAdvance: vi.fn(),
      scheduleAutoAdvance: vi.fn(),
      flushNote: vi.fn(),
      flushTextAnswer: vi.fn(),
      handleNoteChange: vi.fn(),
    }
    const onConsumeInitialJumpToPending = vi.fn()
    const params: UsePracticeViewActionsParams = {
      pack,
      stats: new Map(),
      progressRef: { current: { ...createEmptyProgress(), settledRuns: { [settledRun.id]: settledRun } } },
      settledRun,
      isSettled: true,
      isRevealed: true,
      isDesktop: false,
      questions: [q0, q1, q2],
      currentIndex: 0,
      currentQuestion: q0,
      currentSelected: [],
      settledByQid: new Map(settledRun.items.map((item) => [item.questionId, item])),
      prevSteppedIndex: null,
      nextSteppedIndex: null,
      navigationContext: 'ctx',
      autoAdvanceOnCorrect: false,
      instantCheckSingleChoice: false,
      noteDraft: '',
      textAnswerDraft: '',
      initialJumpToPending: true,
      onConsumeInitialJumpToPending,
      reportTitleRef: { current: null },
      readingPaneRef: { current: null },
      summaryTriggerRef: { current: null },
      timerRef: { current: null },
      goToIndexRef: { current: vi.fn() },
      ...callbacks,
    }
    const hook = renderHook(
      (props: Partial<UsePracticeViewActionsParams>) => usePracticeViewActions({ ...params, ...props }),
      {},
      dom,
    )
    expect(callbacks.setSettledOverviewCollapsed).toHaveBeenCalledWith(true)
    expect(callbacks.setSettledIdx).toHaveBeenCalledWith(1)
    expect(onConsumeInitialJumpToPending).toHaveBeenCalledTimes(1)

    callbacks.setSettledIdx.mockClear()
    hook.result.current.handleGoNext()
    expect(callbacks.setSettledIdx).not.toHaveBeenCalled()
    hook.result.current.handleJumpToFirstPending()
    expect(callbacks.setSettledIdx).toHaveBeenCalledWith(1)
    callbacks.setSettledIdx.mockClear()
    hook.result.current.handleJumpNextPending()
    expect(callbacks.setSettledIdx).toHaveBeenCalledWith(1)

    hook.rerender({ isSettled: false, settledRun: undefined, currentDraft: undefined, currentIndex: 0 })
    const activeRun: ActiveRun = {
      id: 'run-next',
      subjectCode: pack.subject.code,
      title: '主动跳待评',
      subtitle: '',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [q0.id, q2.id],
      currentIndex: 0,
      drafts: { [q2.id]: { selected: [], excluded: [], note: '', updatedAt: 1, revealed: true } as DraftItem },
      createdAt: 1,
      updatedAt: 1,
    }
    hook.rerender({
      activeRun,
      isSettled: false,
      settledRun: undefined,
      questions: [q0, q2],
      settledByQid: new Map(),
      currentDraft: undefined,
      currentQuestion: q0,
    })
    hook.result.current.handleJumpNextPending()
    expect(callbacks.onChangeIndex).toHaveBeenCalledWith(activeRun.id, 1)

    // Pristine exit should not call abandon when there is no active run
    hook.rerender({ activeRun: undefined })
    callbacks.onExit.mockClear()
    hook.result.current.handleExitView()
    expect(callbacks.onExit).toHaveBeenCalled()
  })

  it('covers desktop settled navigation without collapsing the overview', async () => {
    const pack = makeSampleSubjectPack()
    const q0 = pack.questions[0]
    const q1 = pack.questions[1]
    const settledRun: SettledRun = {
      id: 'run-desktop',
      subjectCode: pack.subject.code,
      title: '桌面',
      subtitle: '',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [q0.id, q1.id],
      items: [],
      totalScore: 0,
      maxScore: 0,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    const setSettledIdx = vi.fn()
    const setSettledOverviewCollapsed = vi.fn()
    const hook = renderHook(
      () =>
        usePracticeViewActions({
          pack,
          stats: new Map(),
          progressRef: { current: createEmptyProgress() },
          settledRun,
          isSettled: true,
          isRevealed: true,
          isDesktop: true,
          questions: [q0, q1],
          currentIndex: 0,
          currentQuestion: q0,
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
          onChangeIndex: vi.fn(),
          onSubmitRun: vi.fn(),
          onExit: vi.fn(),
          onNotify: vi.fn(),
          setSettledIdx,
          setSettledOverviewCollapsed,
          setDrawerOpen: vi.fn(),
          setSummaryOpen: vi.fn(),
          setAiImportState: vi.fn(),
          setAiAssistantMounted: vi.fn(),
          setAiAssistantState: vi.fn(),
          setQuestionTransitionDir: vi.fn(),
        }),
      {},
      dom,
    )
    hook.result.current.handleGoNext()
    expect(setSettledIdx).toHaveBeenCalledWith(1)
    expect(setSettledOverviewCollapsed).not.toHaveBeenCalled()
    hook.unmount()
  })

  it('manages auto-advance timers across visibility, pagehide, preference toggles, and unmount', () => {
    vi.useFakeTimers()
    const navigationContextRef = { current: 'ctx-a' }
    const goToIndexRef = { current: vi.fn() }
    const hook = renderHook(
      (props: { autoAdvanceOnCorrect: boolean }) =>
        usePracticeAutoAdvance({
          autoAdvanceOnCorrect: props.autoAdvanceOnCorrect,
          navigationContextRef,
          goToIndexRef,
        }),
      { autoAdvanceOnCorrect: true },
      dom,
    )
    hook.result.current.scheduleAutoAdvance(2, 'ctx-a')
    expect(hook.result.current.autoAdvancePending).toBe(true)
    vi.advanceTimersByTime(1500)
    expect(goToIndexRef.current).toHaveBeenCalledWith(2)
    expect(hook.result.current.autoAdvancePending).toBe(false)

    // Context mismatch cancels navigation
    navigationContextRef.current = 'ctx-b'
    hook.result.current.scheduleAutoAdvance(3, 'ctx-a')
    vi.advanceTimersByTime(1500)
    expect(goToIndexRef.current).toHaveBeenCalledTimes(1)

    // Hidden tab cancels the pending timer
    navigationContextRef.current = 'ctx-a'
    hook.result.current.scheduleAutoAdvance(4, 'ctx-a')
    dom.document.visibilityState = 'hidden'
    dom.document.dispatchEvent(new MiniEvent('visibilitychange'))
    vi.advanceTimersByTime(1500)
    expect(goToIndexRef.current).toHaveBeenCalledTimes(1)
    dom.document.visibilityState = 'visible'

    // pagehide and preference toggle both cancel
    hook.result.current.scheduleAutoAdvance(5, 'ctx-a')
    dom.document.windowTarget.dispatchEvent(new MiniEvent('pagehide'))
    hook.rerender({ autoAdvanceOnCorrect: false })
    vi.advanceTimersByTime(1500)
    expect(goToIndexRef.current).toHaveBeenCalledTimes(1)

    // Unmount clears the timer
    hook.rerender({ autoAdvanceOnCorrect: true })
    hook.result.current.scheduleAutoAdvance(6, 'ctx-a')
    hook.unmount()
    vi.advanceTimersByTime(1500)
    expect(goToIndexRef.current).toHaveBeenCalledTimes(1)
  })

  it('wires overlay helpers: desktop media query, scrolling, soft keyboard, and side-pane escape', async () => {
    const listeners: Array<() => void> = []
    const mql = {
      matches: false,
      addEventListener: vi.fn((_type: string, fn: () => void) => {
        listeners.push(fn)
      }),
      removeEventListener: vi.fn(),
    }
    dom.window.matchMedia = vi.fn(() => mql)
    const desktopHook = renderHook(() => useIsDesktop('(min-width: 960px)'), {}, dom)
    expect(desktopHook.result.current).toBe(false)
    mql.matches = true
    listeners.forEach((fn) => fn())
    await flushMicrotasks()
    expect(desktopHook.result.current).toBe(true)

    const legacyListeners: Array<() => void> = []
    const legacyMql = {
      matches: false,
      addListener: vi.fn((fn: () => void) => legacyListeners.push(fn)),
      removeListener: vi.fn(),
    }
    dom.window.matchMedia = vi.fn(() => legacyMql)
    desktopHook.rerender({})
    legacyMql.matches = true
    legacyListeners.forEach((fn) => fn())
    await flushMicrotasks()
    expect(desktopHook.result.current).toBe(true)

    // scrollPracticePaneToTop / scrollPracticeQuestionIntoView
    const scrollTo = vi.fn()
    dom.window.scrollTo = scrollTo
    dom.window.getComputedStyle = (el: { style?: { overflowY?: string } }) =>
      ({ overflowY: el?.style?.overflowY ?? 'visible' }) as CSSStyleDeclaration
    const pane = {
      style: { overflowY: 'auto' },
      scrollTop: 120,
      getBoundingClientRect: () => ({ top: 40 }),
      scrollTo: vi.fn(),
    } as unknown as HTMLDivElement
    scrollPracticePaneToTop(pane)
    expect(pane.scrollTop).toBe(0)
    pane.scrollTop = 120
    scrollPracticeQuestionIntoView(pane, {
      getBoundingClientRect: () => ({ top: 90 }),
    } as unknown as HTMLElement)
    expect(pane.scrollTo).toHaveBeenCalledWith({ top: 120 + 90 - 40 - 12, behavior: 'auto' })

    const nonScrollPane = {
      style: { overflowY: 'visible' },
      getBoundingClientRect: () => ({ top: 0 }),
    } as unknown as HTMLDivElement
    const scrollIntoView = vi.fn()
    scrollPracticeQuestionIntoView(nonScrollPane, {
      getBoundingClientRect: () => ({ top: 10 }),
      scrollIntoView,
    } as unknown as HTMLElement)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' })
    scrollPracticePaneToTop(null)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' })
    scrollPracticeQuestionIntoView(null, null)

    // Soft keyboard detection
    const vvListeners: Array<() => void> = []
    dom.window.visualViewport = {
      scale: 1,
      height: 844,
      addEventListener: (_type: string, fn: () => void) => vvListeners.push(fn),
      removeEventListener: vi.fn(),
    }
    const keyboardHook = renderHook(() => useSoftKeyboardOpen(), {}, dom)
    const vv = dom.window.visualViewport as { height: number; scale: number }
    vv.height = 500
    vvListeners.forEach((fn) => fn())
    await flushMicrotasks()
    expect(keyboardHook.result.current).toBe(true)
    vv.height = 844
    vv.scale = 2
    vvListeners.forEach((fn) => fn())
    await flushMicrotasks()
    expect(keyboardHook.result.current).toBe(false)
    keyboardHook.unmount()

    // Side pane escape handling
    const sidePaneEnabled = true
    const onClose = vi.fn()
    const escapeHook = renderHook(
      (props: { active: boolean; blocked: boolean }) => useSidePaneOverlayEscape({ ...props, onClose }),
      { active: sidePaneEnabled, blocked: false },
      dom,
    )
    dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    escapeHook.rerender({ active: true, blocked: true })
    dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    escapeHook.rerender({ active: true, blocked: false })
    const dialog = dom.document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dom.document.body.appendChild(dialog)
    dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    dom.document.body.removeChild(dialog)
    dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Enter' }))
    dom.document.windowTarget.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', isComposing: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
    escapeHook.unmount()
  })

  it('keeps wrong-bank filters isolated per subject and reconciles settings return routes', async () => {
    setBankTabState('fire_technical', {
      filter: 'starred',
      reasonFilter: 'all',
      advancedFiltersOpen: false,
      visibleLimit: 60,
      expandedIds: {},
    })
    setBankTabState('fire_comprehensive', {
      filter: 'due_review',
      reasonFilter: 'all',
      advancedFiltersOpen: false,
      visibleLimit: 60,
      expandedIds: {},
    })
    const hook = renderHook((code: string) => useSubjectBankFilter(code), 'fire_technical' as string, dom)
    expect(hook.result.current[0]).toBe('starred')
    hook.result.current[1]('with_notes')
    await flushMicrotasks()
    expect(hook.result.current[0]).toBe('with_notes')
    hook.rerender('fire_comprehensive')
    await flushMicrotasks()
    expect(hook.result.current[0]).toBe('due_review')
    hook.rerender('fire_technical')
    await flushMicrotasks()
    expect(hook.result.current[0]).toBe('starred')
    hook.rerender('fire_case')
    await flushMicrotasks()
    expect(hook.result.current[0]).toBe('current_wrong')

    const progress = createEmptyProgress()
    const active = {
      id: 'active-run',
      subjectCode: 'fire_technical',
      title: '',
      subtitle: '',
      scopeKind: 'kp' as const,
      mode: 'exam' as const,
      questionIds: [1],
      currentIndex: 0,
      drafts: {},
      createdAt: 1,
      updatedAt: 1,
    }
    const settled = {
      ...active,
      id: 'settled-run',
      items: [],
      totalScore: 0,
      maxScore: 0,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 1,
      settledAt: 1,
    }
    progress.activeRuns[active.id] = active
    progress.settledRuns[settled.id] = settled
    expect(resolveSettingsReturnRoute(null, progress)).toBeNull()
    expect(resolveSettingsReturnRoute({ view: 'home' }, progress)).toBeNull()
    expect(resolveSettingsReturnRoute({ view: 'practice', runId: 'active-run', settled: false }, progress)).toEqual({
      view: 'practice',
      runId: 'active-run',
      settled: false,
    })
    expect(resolveSettingsReturnRoute({ view: 'practice', runId: 'active-run', settled: true }, progress)).toEqual({
      view: 'practice',
      runId: 'active-run',
      settled: false,
    })
    expect(resolveSettingsReturnRoute({ view: 'practice', runId: 'settled-run', settled: false }, progress)).toEqual({
      view: 'practice',
      runId: 'settled-run',
      settled: true,
    })
    expect(resolveSettingsReturnRoute({ view: 'practice', runId: 'settled-run', settled: true }, progress)).toEqual({
      view: 'practice',
      runId: 'settled-run',
      settled: true,
    })
    expect(resolveSettingsReturnRoute({ view: 'practice', runId: 'missing', settled: false }, progress)).toBeNull()
  })

  it('displays historical settled notes from the settled item canonical id after pack remapping', async () => {
    const basePack = makeSampleSubjectPack()
    const pack = {
      ...basePack,
      questions: basePack.questions.map((question) =>
        question.id === 3 ? { ...question, canonicalId: 300 } : question,
      ),
    }
    const runId = 'settled-note-history-display'
    const settledRun: SettledRun = {
      id: runId,
      subjectCode: pack.subject.code,
      title: '历史笔记映射',
      subtitle: '共 1 题',
      scopeKind: 'kp',
      mode: 'exam',
      questionIds: [3],
      items: [
        {
          questionId: 3,
          canonicalId: 30,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '作答',
          gradingStatus: 'self',
          rubricScores: { r1: 1, r2: 1 },
          outcome: 'correct',
          earnedScore: 4,
          maxScore: 4,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 4,
      maxScore: 4,
      correctCount: 1,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      questionNotes: {
        '30': { canonicalId: 30, text: '原题历史笔记', updatedAt: 100 },
        '300': { canonicalId: 300, text: '另一道题历史笔记', updatedAt: 100 },
      },
      settledRuns: { [runId]: settledRun },
    }
    renderComponent(
      h(PracticeView, {
        pack,
        packsRef: { current: { [pack.subject.code]: pack } },
        progressRef: { current: progress },
        settingsRef: { current: { ...DEFAULT_LOCAL_SETTINGS } },
        settledRun,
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

    expect(dom.container.textContent).toContain('原题历史笔记')
    expect(dom.container.textContent).not.toContain('另一道题历史笔记')
  })

  it('derives settled counts and pending score only from questions resolvable in the current pack', async () => {
    const basePack = makeSampleSubjectPack()
    const pack = {
      ...basePack,
      questions: basePack.questions.filter((question) => question.id === 1 || question.id === 3),
    }
    const runId = 'settled-missing-pack-questions'
    const settledRun: SettledRun = {
      id: runId,
      subjectCode: pack.subject.code,
      title: '题库移除题计数',
      subtitle: '共 4 题',
      scopeKind: 'mock',
      mode: 'exam',
      questionIds: [1, 3, 99, 100],
      items: [
        {
          questionId: 1,
          canonicalId: 1,
          questionType: 'single_choice',
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          flagged: true,
          note: '',
          noteUpdatedAt: 0,
        },
        {
          questionId: 3,
          canonicalId: 3,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '可见待评题',
          gradingStatus: 'pending',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
          flagged: true,
          note: '',
          noteUpdatedAt: 0,
        },
        {
          questionId: 99,
          canonicalId: 99,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '已移除待评题',
          gradingStatus: 'pending',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 10,
          flagged: true,
          note: '',
          noteUpdatedAt: 0,
        },
        {
          questionId: 100,
          canonicalId: 100,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '已移除已评题',
          gradingStatus: 'self',
          selfGradedAt: 50,
          rubricScores: { r1: 0 },
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 5,
          flagged: true,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 1,
      maxScore: 20,
      correctCount: 1,
      omissionCount: 0,
      wrongCount: 1,
      skippedCount: 2,
      pendingCount: 2,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      settledRuns: { [runId]: settledRun },
    }
    const derived = renderHook(
      () =>
        usePracticeDerivedState({
          pack,
          settledRun,
          progress,
          stats: new Map(),
          settledIdx: 0,
        }),
      {},
      dom,
    )
    expect(derived.result.current.questions).toHaveLength(2)
    expect(derived.result.current.answeredCount).toBe(1)
    expect(derived.result.current.pendingCount).toBe(1)
    expect(derived.result.current.flaggedCount).toBe(2)
    expect(derived.result.current.wrongOrSkipCount).toBe(1)
    expect(derived.result.current.pendingMaxScore).toBe(4)
    derived.unmount()

    renderComponent(
      h(PracticeView, {
        pack,
        packsRef: { current: { [pack.subject.code]: pack } },
        progressRef: { current: progress },
        settingsRef: { current: { ...DEFAULT_LOCAL_SETTINGS } },
        settledRun,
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

    expect(dom.container.textContent).toContain('尚有 1 道主观题待自评（共 4 分）')
    expect(dom.container.textContent).not.toContain('共 14 分')
    expect(dom.container.textContent).toContain('去自评待评题 (1)')
  })
})
