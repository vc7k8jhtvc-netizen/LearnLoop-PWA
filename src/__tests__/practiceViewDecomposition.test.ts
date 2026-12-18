import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePracticeContextValue } from '../components/practice/usePracticeContextValue'
import { usePracticePromptActions } from '../components/practice/usePracticePromptActions'
import { usePracticeUiState } from '../components/practice/usePracticeUiState'
import { getSyncVisualMeta } from '../lib/syncVisual'
import type { ActiveRun, DraftItem } from '../types'
import { type MiniDomHandle, flushMicrotasks, installMiniDom, renderHook } from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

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

    const grading = await hook.result.current.buildGradingPrompt('deepseek')
    expect(grading.expectedQuestionIds).toEqual([question.id])
    expect(grading.prompt).toContain('run-prompt')
    expect(grading.prompt).toContain('answerDigest')
  })

  it('wires decomposed context callbacks to the active run, question, and UI setters', () => {
    const pack = makeSampleSubjectPack()
    const question = pack.questions[0]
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
    const setSummaryOpen = vi.fn()
    const setDrawerOpen = vi.fn()
    const setSidePanePref = vi.fn()
    const onToggleFlag = vi.fn()
    const onToggleStar = vi.fn()
    const onToggleOption = vi.fn()
    const onToggleExclude = vi.fn()
    const cancelAutoAdvance = vi.fn()
    const commitDebouncedTextInput = vi.fn()
    const onUpdateSubjectiveGrade = vi.fn()
    const hook = renderHook(
      () =>
        usePracticeContextValue({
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
          currentSelected: ['A'],
          currentExcluded: [],
          currentTextAnswer: '',
          textAnswerDraft: '',
          currentFlagged: false,
          currentStarred: false,
          effectiveCorrectOptionIds: ['A'],
          resetTapToken: 0,
          effectiveAnsweredCount: 1,
          effectiveUnansweredCount: 0,
          pendingCount: 0,
          flaggedCount: 0,
          noteCount: 0,
          wrongOrSkipCount: 0,
          hasSubjectiveQuestions: false,
          effectiveProgressAnswered: 1,
          effectiveProgressPct: 100,
          gridFilter: 'all',
          drawerOpen: false,
          summaryOpen: false,
          summaryTriggerRef: { current: null },
          summaryFallbackRestoreRef: { current: null },
          theme: 'light',
          syncConnected: false,
          syncing: false,
          resolvedSyncState: 'disconnected',
          syncMeta: getSyncVisualMeta('disconnected'),
          isOnline: true,
          timerRef: { current: null },
          isDesktop: true,
          sidePaneOpen: true,
          isSidePaneOverlay: false,
          hasSidePaneIndicator: false,
          autoAdvanceOnCorrect: false,
          disableCharacterShortcuts: false,
          onToggleFlag,
          onToggleStar,
          onToggleAutoAdvance: vi.fn(),
          cancelAutoAdvance,
          flushTextAnswer: vi.fn(),
          onUpdateRunTimer: vi.fn(),
          onSyncNow: vi.fn(),
          onFlushPracticeEdits: vi.fn(),
          onToggleTheme: vi.fn(),
          onNotify: vi.fn(),
          onToggleOption,
          onToggleExclude,
          onUpdateSubjectiveGrade,
          commitDebouncedTextInput,
          setSummaryOpen,
          setDrawerOpen,
          setSidePanePref,
          setGridFilter: vi.fn(),
          setOptionLightboxOpen: vi.fn(),
          onExit: vi.fn(),
          onOpenAiImport: vi.fn(),
          onCheckCurrentInStudyMode: vi.fn(),
          onGoToIndex: vi.fn(),
          onSubmitClick: vi.fn(),
          onConfirmSubmit: vi.fn(),
          onEditQuestionFromSummary: vi.fn(),
          onCloseSidePane: vi.fn(),
        }),
      {},
      dom,
    )
    const ctx = hook.result.current

    ctx.onToggleSidePane()
    expect(setSidePanePref).toHaveBeenCalledWith(false)
    ctx.onToggleFlag()
    expect(onToggleFlag).toHaveBeenCalledWith(activeRun.id, question.id)
    ctx.onToggleStar()
    expect(onToggleStar).toHaveBeenCalledWith(question.canonicalId)
    ctx.onToggleOption('A')
    expect(onToggleOption).toHaveBeenCalledWith(activeRun.id, question.id, question.type, 'A')
    ctx.onToggleExclude('B')
    expect(onToggleExclude).toHaveBeenCalledWith(activeRun.id, question.id, 'B', undefined)
    ctx.onChangeTextAnswer('答案')
    expect(cancelAutoAdvance).toHaveBeenCalled()
    expect(commitDebouncedTextInput).toHaveBeenCalledWith('答案')
    ctx.onUpdateSubjectiveGrade({ rubricScores: {}, gradingStatus: 'self' })
    expect(onUpdateSubjectiveGrade).toHaveBeenCalledWith(activeRun.id, question.id, expect.any(Object), false)
    ctx.onOpenDrawer()
    expect(setDrawerOpen).toHaveBeenLastCalledWith(true)
    ctx.onCloseDrawer()
    expect(setDrawerOpen).toHaveBeenLastCalledWith(false)
    ctx.onCloseSummary()
    expect(setSummaryOpen).toHaveBeenCalledWith(false)
  })
})
