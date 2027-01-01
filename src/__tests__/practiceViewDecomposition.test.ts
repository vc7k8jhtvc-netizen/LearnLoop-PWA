import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type UsePracticeActionsContextValueParams,
  usePracticeActionsContextValue,
  usePracticeChromeContextValue,
  usePracticeSessionContextValue,
} from '../components/practice/usePracticeContextValue'
import { usePracticeDerivedState } from '../components/practice/usePracticeDerivedState'
import { usePracticePromptActions } from '../components/practice/usePracticePromptActions'
import { usePracticeUiState } from '../components/practice/usePracticeUiState'
import { createEmptyProgress } from '../lib/progressSanitize'
import { getSyncVisualMeta } from '../lib/syncVisual'
import type { ActiveRun, DraftItem, MistakeAnnotation, SettledRun } from '../types'
import { type MiniDomHandle, flushMicrotasks, installMiniDom, renderHook } from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

const { mockFlushMistakeAnnotation } = vi.hoisted(() => ({
  mockFlushMistakeAnnotation: vi.fn<(key: string) => MistakeAnnotation | null>(() => null),
}))

vi.mock('../components/practice/MistakeAnnotationPanel', () => ({
  flushMistakeAnnotation: mockFlushMistakeAnnotation,
}))

describe('PracticeView decomposed state hooks', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    dom.teardown()
    vi.restoreAllMocks()
  })

  it('resets transient UI state on run changes and closes the side pane explicitly', async () => {
    const cancelAutoAdvance = vi.fn()
    const cancelAutoAdvanceRef = { current: cancelAutoAdvance }
    const hook = renderHook(
      (props) => usePracticeUiState(props),
      { runId: 'run-1', isSettled: false, isDesktop: false, cancelAutoAdvanceRef },
      dom,
    )

    hook.result.current.setSettledIdx(3)
    hook.result.current.setSettledOverviewCollapsed(true)
    hook.result.current.setDrawerOpen(true)
    hook.result.current.setSummaryOpen(true)
    hook.result.current.setSidePanePref(true)
    hook.result.current.setAiImportState({ open: true, triggerEl: document.body as HTMLElement })
    hook.result.current.setAiAssistantMounted(true)
    hook.result.current.setQuestionTransitionDir('next')
    expect(hook.result.current.settledIdx).toBe(3)
    expect(hook.result.current.sidePanePref).toBe(true)

    hook.result.current.handleCloseSidePane()
    expect(hook.result.current.sidePanePref).toBe(false)

    hook.rerender({ runId: 'run-2', isSettled: false, isDesktop: false, cancelAutoAdvanceRef })
    await flushMicrotasks()
    expect(cancelAutoAdvance).toHaveBeenCalled()
    expect(hook.result.current.settledIdx).toBe(0)
    expect(hook.result.current.settledOverviewCollapsed).toBe(false)
    expect(hook.result.current.drawerOpen).toBe(false)
    expect(hook.result.current.summaryOpen).toBe(false)
    expect(hook.result.current.sidePanePref).toBeNull()
    expect(hook.result.current.aiImportState.open).toBe(false)
    expect(hook.result.current.aiAssistantMounted).toBe(false)
    expect(hook.result.current.questionTransitionDir).toBeNull()
  })

  it('uses saved earned/max scores for settled subjective questions after rubric revisions (P3-8)', () => {
    const basePack = makeSampleSubjectPack()
    const revisedQuestion = {
      ...basePack.questions[2],
      id: 910030,
      canonicalId: 910030,
    }
    const pack = {
      ...basePack,
      questions: basePack.questions.map((q, idx) => (idx === 2 ? revisedQuestion : q)),
    }
    const settledRun: SettledRun = {
      id: 'settled-910030',
      subjectCode: pack.subject.code,
      title: '改版前记录',
      subtitle: '1 题',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [910030],
      items: [
        {
          questionId: 910030,
          canonicalId: 910030,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          textAnswer: '改版前作答',
          gradingStatus: 'self',
          rubricScores: { r1: 1 },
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
    const hook = renderHook(
      () =>
        usePracticeDerivedState({
          pack,
          settledRun,
          progress: createEmptyProgress(),
          stats: new Map(),
          settledIdx: 0,
        }),
      {},
      dom,
    )

    // 当前 rubric（r1=2、r2=2）按 {r1:1} 只能重算出 2 分，已交卷记录应保留保存的 4 分。
    expect(hook.result.current.currentScore).toEqual({
      outcome: 'correct',
      earnedScore: 4,
      maxScore: 4,
      label: '满分（4/4分）',
      gradingStatus: 'self',
    })
    expect(hook.result.current.currentScoreByQid.get(910030)?.earnedScore).toBe(4)
  })

  it('closes the mobile question drawer when the layout becomes desktop', async () => {
    const hook = renderHook(
      (props) => usePracticeUiState(props),
      {
        runId: 'run-1',
        isSettled: false,
        isDesktop: false,
        cancelAutoAdvanceRef: { current: vi.fn() },
      },
      dom,
    )
    hook.result.current.setDrawerOpen(true)
    hook.rerender({
      runId: 'run-1',
      isSettled: false,
      isDesktop: true,
      cancelAutoAdvanceRef: { current: vi.fn() },
    })
    await flushMicrotasks()
    expect(hook.result.current.drawerOpen).toBe(false)
  })

  it('builds lazy single-question and subjective-grading prompts from the same practice context', async () => {
    const pack = makeSampleSubjectPack()
    const question = pack.questions[2]
    const kpById = new Map(pack.knowledgePoints.map((kp) => [kp.id, kp]))
    const qById = new Map(pack.questions.map((q) => [q.id, q]))
    const draft: DraftItem = {
      selected: [],
      excluded: [],
      note: '我的思路',
      textAnswer: '防烟排烟要点',
      updatedAt: 1,
      gradingStatus: 'pending',
    }
    const activeRun: ActiveRun = {
      id: 'run-prompt',
      subjectCode: pack.subject.code,
      title: '主观题练习',
      subtitle: '1 题',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [question.id],
      currentIndex: 0,
      currentIndexUpdatedAt: 1,
      drafts: { [question.id]: draft },
      createdAt: 1,
      updatedAt: 1,
    }
    const hook = renderHook(
      () =>
        usePracticePromptActions({
          pack,
          run: activeRun,
          activeRun,
          kpById,
          caseMaterialsById: new Map(),
          questions: [question],
          qById,
          stats: new Map(),
          currentQuestion: question,
          currentIndex: 0,
          isSettled: false,
          currentDraft: draft,
          currentSelected: [],
          currentExcluded: [],
          currentScore: null,
          currentFlagged: false,
          displayedOptions: [],
          noteDraft: draft.note,
          textAnswerDraft: draft.textAnswer ?? '',
          flushNote: vi.fn(),
        }),
      {},
      dom,
    )

    const singlePrompt = await hook.result.current.buildSingleAiPrompt('explain')
    expect(singlePrompt).toContain('简答题题干')
    expect(singlePrompt).toContain('我的思路')

    const grading = await hook.result.current.buildGradingPrompt()
    expect(grading.expectedQuestionIds).toEqual([question.id])
    expect(grading.prompt).toContain('run-prompt')
    expect(grading.prompt).toContain('answerDigest')

    const flushNoteSpy = vi.fn()
    mockFlushMistakeAnnotation.mockReturnValue({
      reasons: ['careless_reading'],
      note: '刚刚补录的错因',
      updatedAt: 500,
    })
    const settledItem = {
      questionId: question.id,
      canonicalId: question.canonicalId,
      questionType: 'short_answer' as const,
      selected: [],
      correctOptionIds: [],
      textAnswer: '我的作答',
      outcome: 'wrong' as const,
      earnedScore: 0,
      maxScore: 4,
      gradingStatus: 'pending' as const,
      note: draft.note,
      noteUpdatedAt: 1,
    }
    const settledRun: SettledRun = {
      id: 'run-settled-prompt',
      subjectCode: pack.subject.code,
      title: '结算提示测试',
      subtitle: '1 题',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [question.id],
      items: [settledItem],
      totalScore: 0,
      maxScore: 4,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 1,
      skippedCount: 0,
      startedAt: 1,
      settledAt: 2,
      updatedAt: 2,
    }
    const settledHook = renderHook(
      () =>
        usePracticePromptActions({
          pack,
          run: settledRun,
          settledRun,
          kpById,
          caseMaterialsById: new Map(),
          questions: [question],
          qById,
          stats: new Map(),
          currentQuestion: question,
          currentIndex: 0,
          isSettled: true,
          currentSettledItem: settledItem,
          currentSelected: [],
          currentExcluded: [],
          currentScore: { outcome: 'wrong', earnedScore: 0, maxScore: 4 },
          currentFlagged: false,
          displayedOptions: [],
          noteDraft: draft.note,
          textAnswerDraft: '我的作答',
          flushNote: flushNoteSpy,
        }),
      {},
      dom,
    )
    const flushedSingle = await settledHook.result.current.buildSingleAiPrompt('mistake')
    const flushedGrading = await settledHook.result.current.buildGradingPrompt()
    expect(flushNoteSpy).toHaveBeenCalledTimes(2)
    expect(flushedSingle).toContain('刚刚补录的错因')
    expect(flushedGrading.prompt).toContain('刚刚补录的错因')
    const activeFlushed = await hook.result.current.buildSingleAiPrompt('mistake')
    expect(activeFlushed).toContain('刚刚补录的错因')
    mockFlushMistakeAnnotation.mockReset()
    mockFlushMistakeAnnotation.mockReturnValue(null)
  })

  it('wires decomposed context slices and command fallbacks to the active run, question, and UI setters', () => {
    const pack = makeSampleSubjectPack()
    const question = pack.questions[0]
    const subjectiveQuestion = pack.questions.find((candidate) => candidate.type === 'short_answer')
    expect(subjectiveQuestion).toBeDefined()
    const activeRun: ActiveRun = {
      id: 'run-context',
      subjectCode: pack.subject.code,
      title: '上下文测试',
      subtitle: '1 题',
      scopeKind: 'kp',
      mode: 'study',
      questionIds: [question.id],
      currentIndex: 0,
      currentIndexUpdatedAt: 1,
      drafts: {},
      createdAt: 1,
      updatedAt: 1,
    }
    const onExit = vi.fn()
    const onUpdateRunTimer = vi.fn()
    const onSyncNow = vi.fn()
    const onFlushPracticeEdits = vi.fn()
    const onToggleTheme = vi.fn()
    const setSummaryOpen = vi.fn()
    const setDrawerOpen = vi.fn()
    const setSidePanePref = vi.fn()
    const onCloseSidePane = vi.fn()
    const onSubmitClick = vi.fn()
    const onSwitchRunMode = vi.fn()
    const onNotify = vi.fn()
    const onToggleFlag = vi.fn()
    const onToggleStar = vi.fn()
    const onToggleOption = vi.fn()
    const onToggleExclude = vi.fn()
    const onUpdateSubjectiveGrade = vi.fn()
    const onOpenAiImport = vi.fn()
    const onCheckCurrentInStudyMode = vi.fn()
    const onGoToIndex = vi.fn()
    const cancelAutoAdvance = vi.fn()
    const setOptionLightboxOpen = vi.fn()
    const setGridFilter = vi.fn()
    const onEditQuestionFromSummary = vi.fn()
    const onConfirmSubmit = vi.fn()
    const sessionParams = {
      run: activeRun,
      activeRun,
      isSettled: false,
      isRevealed: true,
      questions: [question],
      caseMaterialsById: new Map(),
      missingQuestionCount: 0,
      currentIndex: 0,
      questionTransitionDir: null,
      currentQuestion: question,
      currentDraft: undefined,
      settledByQid: new Map(),
      displayedOptions: [],
      selected: ['A'],
      excluded: [],
      flagged: false,
      starred: false,
      effectiveCorrectOptionIds: ['A'],
      resetTapToken: 0,
      answeredCount: 1,
      unansweredCount: 0,
      pendingCount: 0,
      pendingMaxScore: 0,
      flaggedCount: 0,
      wrongOrSkipCount: 0,
      hasSubjectiveQuestions: false,
      progressAnswered: 1,
      progressPct: 100,
      autoAdvanceOnCorrect: false,
      instantCheckSingleChoice: false,
      autoAdvancePending: false,
      canSwitchRunMode: false,
      canQuickSubmit: false,
      otherPendingCount: 0,
      disableCharacterShortcuts: false,
    }
    const chromeParams = {
      gridFilter: 'all' as const,
      drawerOpen: false,
      summaryOpen: false,
      summaryTriggerEl: null,
      summaryFallbackRestoreRef: { current: null },
      theme: 'light' as const,
      syncConnected: false,
      syncing: false,
      resolvedSyncState: 'disconnected' as const,
      syncMeta: getSyncVisualMeta('disconnected'),
      isOnline: true,
      timerRef: { current: null },
      showSidePaneToggle: true,
      sidePaneOpen: true,
      isSidePaneOverlay: false,
      hasToggleFlag: true,
      hasToggleStar: true,
      hasToggleAutoAdvance: true,
      hasToggleInstantCheck: true,
      canSyncNow: true,
    }
    let actionParams: UsePracticeActionsContextValueParams = {
      runId: activeRun.id,
      activeRun,
      currentQuestion: question,
      currentIndex: 0,
      questionsLength: 1,
      isSettled: false,
      sidePaneOpen: true,
      onExit,
      onUpdateRunTimer,
      onSyncNow,
      onFlushPracticeEdits,
      onToggleTheme,
      setSidePanePref,
      onCloseSidePane,
      onSubmitClick,
      onSwitchRunMode,
      onNotify,
      onToggleFlag,
      onToggleStar,
      onToggleOption,
      onToggleExclude,
      onUpdateSubjectiveGrade,
      onOpenAiImport,
      onCheckCurrentInStudyMode,
      onGoToIndex,
      cancelAutoAdvance,
      setOptionLightboxOpen,
      setGridFilter,
      setDrawerOpen,
      setSummaryOpen,
      onEditQuestionFromSummary,
      onConfirmSubmit,
    }
    const hook = renderHook(
      () => ({
        session: usePracticeSessionContextValue(sessionParams),
        chrome: usePracticeChromeContextValue(chromeParams),
        actions: usePracticeActionsContextValue(actionParams),
      }),
      {},
      dom,
    )
    const ctx = hook.result.current

    expect(ctx.session.currentQuestion.id).toBe(question.id)
    expect(ctx.chrome.sidePaneOpen).toBe(true)
    ctx.actions.onExit()
    expect(onExit).toHaveBeenCalledOnce()
    ctx.actions.onUpdateRunTimer(activeRun.id, { elapsedMs: 1000 })
    expect(onUpdateRunTimer).toHaveBeenCalledWith(activeRun.id, { elapsedMs: 1000 })
    ctx.actions.onSyncNow()
    expect(onSyncNow).toHaveBeenCalledOnce()
    ctx.actions.onFlushPracticeEdits()
    expect(onFlushPracticeEdits).toHaveBeenCalledOnce()
    ctx.actions.onToggleTheme()
    expect(onToggleTheme).toHaveBeenCalledOnce()
    ctx.actions.onToggleSidePane()
    expect(setSidePanePref).toHaveBeenLastCalledWith(false)
    ctx.actions.onCloseSidePane()
    expect(onCloseSidePane).toHaveBeenCalledOnce()
    const submitEvent = new Event('click')
    ctx.actions.onSubmitClick(submitEvent)
    expect(onSubmitClick).toHaveBeenCalledWith(submitEvent)
    ctx.actions.onNotify('提示', 'info')
    expect(onNotify).toHaveBeenCalledWith('提示', 'info')
    ctx.actions.onToggleFlag()
    expect(onToggleFlag).toHaveBeenCalledWith(activeRun.id, question.id)
    ctx.actions.onToggleStar()
    expect(onToggleStar).toHaveBeenCalledWith(question.canonicalId)
    expect(ctx.actions.onToggleOption('A')).toBeUndefined()
    expect(onToggleOption).toHaveBeenCalledWith(activeRun.id, question.id, question.type, 'A')
    ctx.actions.onToggleExclude('B')
    expect(onToggleExclude).toHaveBeenCalledWith(activeRun.id, question.id, 'B', undefined)
    ctx.actions.onUpdateSubjectiveGrade({ rubricScores: {}, gradingStatus: 'self' })
    expect(onUpdateSubjectiveGrade).toHaveBeenCalledWith(activeRun.id, question.id, expect.any(Object), false)
    ctx.actions.onOpenAiImport(null, { autoStart: true })
    expect(onOpenAiImport).toHaveBeenCalledWith(null, { autoStart: true })
    ctx.actions.onCheckCurrentInStudyMode()
    expect(onCheckCurrentInStudyMode).toHaveBeenCalledOnce()
    ctx.actions.onToggleAutoAdvance()
    ctx.actions.onToggleInstantCheckSingleChoice()
    ctx.actions.onGoToIndex(3)
    expect(onGoToIndex).toHaveBeenCalledWith(3)
    ctx.actions.onGoPrev()
    ctx.actions.onGoNext()
    expect(onGoToIndex).toHaveBeenNthCalledWith(2, 0)
    expect(onGoToIndex).toHaveBeenNthCalledWith(3, 0)
    ctx.actions.onJumpNextPending()
    ctx.actions.onScrollToSettledReport()
    ctx.actions.onCancelAutoAdvance()
    expect(cancelAutoAdvance).toHaveBeenCalledOnce()
    ctx.actions.onLightboxOpenChange(true)
    expect(setOptionLightboxOpen).toHaveBeenCalledWith(true)
    ctx.actions.onChangeGridFilter('wrong')
    expect(setGridFilter).toHaveBeenCalledWith('wrong')
    ctx.actions.onOpenDrawer()
    expect(setDrawerOpen).toHaveBeenLastCalledWith(true)
    expect(cancelAutoAdvance).toHaveBeenCalledTimes(2)
    ctx.actions.onCloseDrawer()
    expect(setDrawerOpen).toHaveBeenLastCalledWith(false)
    ctx.actions.onCloseSummary()
    expect(setSummaryOpen).toHaveBeenCalledWith(false)
    ctx.actions.onEditQuestionFromSummary(2)
    expect(onEditQuestionFromSummary).toHaveBeenCalledWith(2)
    ctx.actions.onConfirmSubmit()
    expect(onConfirmSubmit).toHaveBeenCalledOnce()
    ctx.actions.onQuickSubmit()
    expect(onSubmitClick).toHaveBeenCalledTimes(2)
    ctx.actions.onSwitchRunMode('exam')
    expect(onSwitchRunMode).toHaveBeenCalledWith('exam')

    const onQuickSubmit = vi.fn()
    const onGoPrev = vi.fn()
    const onGoNext = vi.fn()
    const onToggleAutoAdvance = vi.fn()
    const onToggleInstantCheckSingleChoice = vi.fn()
    const onJumpNextPending = vi.fn()
    const onScrollToSettledReport = vi.fn()
    actionParams = {
      ...actionParams,
      activeRun: undefined,
      currentQuestion: subjectiveQuestion!,
      sidePaneOpen: false,
      onQuickSubmit,
      onGoPrev,
      onGoNext,
      onToggleAutoAdvance,
      onToggleInstantCheckSingleChoice,
      onJumpNextPending,
      onScrollToSettledReport,
    }
    hook.rerender({})
    const actions = hook.result.current.actions
    actions.onToggleSidePane()
    expect(setSidePanePref).toHaveBeenLastCalledWith(true)
    actions.onQuickSubmit()
    expect(onQuickSubmit).toHaveBeenCalledOnce()
    actions.onGoPrev()
    actions.onGoNext()
    expect(onGoPrev).toHaveBeenCalledOnce()
    expect(onGoNext).toHaveBeenCalledOnce()
    actions.onToggleAutoAdvance()
    actions.onToggleInstantCheckSingleChoice()
    actions.onJumpNextPending()
    actions.onScrollToSettledReport()
    expect(onToggleAutoAdvance).toHaveBeenCalledOnce()
    expect(onToggleInstantCheckSingleChoice).toHaveBeenCalledOnce()
    expect(onJumpNextPending).toHaveBeenCalledOnce()
    expect(onScrollToSettledReport).toHaveBeenCalledOnce()
    actions.onToggleFlag()
    expect(onToggleFlag).toHaveBeenCalledTimes(1)
    expect(actions.onToggleOption('A')).toBeUndefined()
    expect(onToggleOption).toHaveBeenCalledTimes(1)
    actions.onToggleExclude('B')
    expect(onToggleExclude).toHaveBeenCalledTimes(1)
  })
})
