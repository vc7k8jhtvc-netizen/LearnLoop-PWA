import { useMemo, useRef } from 'preact/hooks'
import type { OptionTap, SubjectiveGradeUpdate } from '../../hooks/progress/shared'
import type { ActiveRun, Question } from '../../types'
import type {
  PracticeActionsContextValue,
  PracticeChromeContextValue,
  PracticeSessionContextValue,
} from './PracticeContext'
import type { GridFilter } from './QuestionGridPanel'

export interface UsePracticeSessionContextValueParams extends Omit<
  PracticeSessionContextValue,
  'filteredIndices' | 'filteredPosition' | 'hasPrevQuestion' | 'hasNextQuestion'
> {
  filteredIndices?: number[]
  filteredPosition?: number
  hasPrevQuestion?: boolean
  hasNextQuestion?: boolean
}

/** Derived run/question state. Excludes UI chrome and commands so updates stay scoped. */
export function usePracticeSessionContextValue({
  run,
  activeRun,
  settledRun,
  isSettled,
  isRevealed,
  questions,
  caseMaterialsById,
  activeCaseMaterial,
  missingQuestionCount,
  currentIndex,
  questionTransitionDir,
  currentQuestion,
  currentDraft,
  qStat,
  currentSettledItem,
  currentOutcome,
  settledByQid,
  displayedOptions,
  selected,
  excluded,
  flagged,
  starred,
  effectiveCorrectOptionIds,
  effectiveAcceptedAnswerSets,
  resetTapToken,
  answeredCount,
  unansweredCount,
  pendingCount,
  pendingMaxScore,
  flaggedCount,
  wrongOrSkipCount,
  hasSubjectiveQuestions,
  progressAnswered,
  progressPct,
  autoAdvanceOnCorrect,
  instantCheckSingleChoice,
  autoAdvancePending,
  filteredIndices,
  filteredPosition,
  hasPrevQuestion,
  hasNextQuestion,
  canSwitchRunMode,
  canQuickSubmit,
  otherPendingCount,
  disableCharacterShortcuts,
}: UsePracticeSessionContextValueParams): PracticeSessionContextValue {
  return useMemo(() => {
    const fallbackFiltered = filteredIndices ?? questions.map((_, idx) => idx)
    return {
      run,
      activeRun,
      settledRun,
      isSettled,
      isRevealed,
      questions,
      caseMaterialsById,
      activeCaseMaterial,
      missingQuestionCount,
      currentIndex,
      questionTransitionDir,
      currentQuestion,
      currentDraft,
      qStat,
      currentSettledItem,
      currentOutcome,
      settledByQid,
      displayedOptions,
      selected,
      excluded,
      flagged,
      starred,
      effectiveCorrectOptionIds,
      effectiveAcceptedAnswerSets,
      resetTapToken,
      answeredCount,
      unansweredCount,
      pendingCount,
      pendingMaxScore,
      flaggedCount,
      wrongOrSkipCount,
      hasSubjectiveQuestions,
      progressAnswered,
      progressPct,
      autoAdvanceOnCorrect,
      instantCheckSingleChoice,
      autoAdvancePending,
      filteredIndices: fallbackFiltered,
      filteredPosition: filteredPosition ?? fallbackFiltered.indexOf(currentIndex),
      hasPrevQuestion: hasPrevQuestion ?? currentIndex > 0,
      hasNextQuestion: hasNextQuestion ?? currentIndex < questions.length - 1,
      canSwitchRunMode,
      canQuickSubmit,
      otherPendingCount,
      disableCharacterShortcuts,
    }
  }, [
    run,
    activeRun,
    settledRun,
    isSettled,
    isRevealed,
    questions,
    caseMaterialsById,
    activeCaseMaterial,
    missingQuestionCount,
    currentIndex,
    questionTransitionDir,
    currentQuestion,
    currentDraft,
    qStat,
    currentSettledItem,
    currentOutcome,
    settledByQid,
    displayedOptions,
    selected,
    excluded,
    flagged,
    starred,
    effectiveCorrectOptionIds,
    effectiveAcceptedAnswerSets,
    resetTapToken,
    answeredCount,
    unansweredCount,
    pendingCount,
    pendingMaxScore,
    flaggedCount,
    wrongOrSkipCount,
    hasSubjectiveQuestions,
    progressAnswered,
    progressPct,
    autoAdvanceOnCorrect,
    instantCheckSingleChoice,
    autoAdvancePending,
    filteredIndices,
    filteredPosition,
    hasPrevQuestion,
    hasNextQuestion,
    canSwitchRunMode,
    canQuickSubmit,
    otherPendingCount,
    disableCharacterShortcuts,
  ])
}

/** UI/sync chrome state, deliberately separate from question values and commands. */
export function usePracticeChromeContextValue({
  gridFilter,
  drawerOpen,
  summaryOpen,
  summaryTriggerEl,
  summaryFallbackRestoreRef,
  theme,
  syncConnected,
  syncing,
  resolvedSyncState,
  syncMeta,
  isOnline,
  timerRef,
  showSidePaneToggle,
  sidePaneOpen,
  isSidePaneOverlay,
  hasToggleFlag,
  hasToggleStar,
  hasToggleAutoAdvance,
  hasToggleInstantCheck,
  canSyncNow,
}: PracticeChromeContextValue): PracticeChromeContextValue {
  return useMemo(
    () => ({
      gridFilter,
      drawerOpen,
      summaryOpen,
      summaryTriggerEl,
      summaryFallbackRestoreRef,
      theme,
      syncConnected,
      syncing,
      resolvedSyncState,
      syncMeta,
      isOnline,
      timerRef,
      showSidePaneToggle,
      sidePaneOpen,
      isSidePaneOverlay,
      hasToggleFlag,
      hasToggleStar,
      hasToggleAutoAdvance,
      hasToggleInstantCheck,
      canSyncNow,
    }),
    [
      gridFilter,
      drawerOpen,
      summaryOpen,
      summaryTriggerEl,
      summaryFallbackRestoreRef,
      theme,
      syncConnected,
      syncing,
      resolvedSyncState,
      syncMeta,
      isOnline,
      timerRef,
      showSidePaneToggle,
      sidePaneOpen,
      isSidePaneOverlay,
      hasToggleFlag,
      hasToggleStar,
      hasToggleAutoAdvance,
      hasToggleInstantCheck,
      canSyncNow,
    ],
  )
}

export interface UsePracticeActionsContextValueParams {
  runId: string
  activeRun?: ActiveRun
  currentQuestion: Question
  currentIndex: number
  questionsLength: number
  isSettled: boolean
  sidePaneOpen: boolean
  onExit: () => void
  onUpdateRunTimer?: (runId: string, patch: { elapsedMs?: number; timerLimitSec?: number }) => void
  onSyncNow?: () => void
  onFlushPracticeEdits: () => void
  onToggleTheme: () => void
  setSidePanePref: (open: boolean) => void
  onCloseSidePane: () => void
  onSubmitClick: (event?: Event) => void
  onQuickSubmit?: () => void
  onSwitchRunMode?: (mode: 'exam' | 'study') => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
  onToggleFlag?: (runId: string, questionId: number) => void
  onToggleStar?: (canonicalId: number) => void
  onToggleOption: (
    runId: string,
    questionId: number,
    questionType: Question['type'],
    optionId: string,
  ) => OptionTap | undefined
  onToggleExclude: (runId: string, questionId: number, optionId: string, override?: OptionTap) => void
  onUpdateSubjectiveGrade: (
    runId: string,
    questionId: number,
    update: SubjectiveGradeUpdate,
    isSettled: boolean,
  ) => void
  onOpenAiImport: (triggerEl: HTMLElement | null, opts?: { autoStart?: boolean }) => void
  onCheckCurrentInStudyMode: () => void
  onToggleAutoAdvance?: () => void
  onToggleInstantCheckSingleChoice?: () => void
  onGoToIndex: (index: number) => void
  onGoPrev?: () => void
  onGoNext?: () => void
  onJumpNextPending?: () => void
  onScrollToSettledReport?: () => void
  cancelAutoAdvance: () => void
  setOptionLightboxOpen: (open: boolean) => void
  setGridFilter: (filter: GridFilter) => void
  setDrawerOpen: (open: boolean) => void
  setSummaryOpen: (open: boolean) => void
  onEditQuestionFromSummary: (index: number) => void
  onConfirmSubmit: () => void
}

/**
 * Commands stay referentially stable for the lifetime of a practice view. Capability
 * flags live in the chrome context; each command reads the latest inputs from a ref.
 */
export function usePracticeActionsContextValue(
  params: UsePracticeActionsContextValueParams,
): PracticeActionsContextValue {
  const latestRef = useRef(params)
  latestRef.current = params

  return useMemo<PracticeActionsContextValue>(
    () => ({
      onExit: () => latestRef.current.onExit(),
      onUpdateRunTimer: (runId, patch) => latestRef.current.onUpdateRunTimer?.(runId, patch),
      onSyncNow: () => latestRef.current.onSyncNow?.(),
      onFlushPracticeEdits: () => latestRef.current.onFlushPracticeEdits(),
      onToggleTheme: () => latestRef.current.onToggleTheme(),
      onToggleSidePane: () => {
        const latest = latestRef.current
        latest.setSidePanePref(!latest.sidePaneOpen)
      },
      onCloseSidePane: () => latestRef.current.onCloseSidePane(),
      onSubmitClick: (event) => latestRef.current.onSubmitClick(event),
      onQuickSubmit: () => {
        const latest = latestRef.current
        if (latest.onQuickSubmit) latest.onQuickSubmit()
        else latest.onSubmitClick()
      },
      onSwitchRunMode: (mode) => latestRef.current.onSwitchRunMode?.(mode),
      onNotify: (message, tone) => latestRef.current.onNotify(message, tone),
      onToggleFlag: () => {
        const latest = latestRef.current
        if (latest.activeRun) latest.onToggleFlag?.(latest.activeRun.id, latest.currentQuestion.id)
      },
      onToggleStar: () => {
        const latest = latestRef.current
        latest.onToggleStar?.(latest.currentQuestion.canonicalId)
      },
      onToggleOption: (optionId) => {
        const latest = latestRef.current
        if (!latest.activeRun || latest.currentQuestion.type === 'short_answer') return undefined
        return latest.onToggleOption(
          latest.activeRun.id,
          latest.currentQuestion.id,
          latest.currentQuestion.type,
          optionId,
        )
      },
      onToggleExclude: (optionId, tap) => {
        const latest = latestRef.current
        if (!latest.activeRun || latest.currentQuestion.type === 'short_answer') return
        latest.onToggleExclude(latest.activeRun.id, latest.currentQuestion.id, optionId, tap)
      },
      onUpdateSubjectiveGrade: (update) => {
        const latest = latestRef.current
        latest.onUpdateSubjectiveGrade(latest.runId, latest.currentQuestion.id, update, latest.isSettled)
      },
      onOpenAiImport: (triggerEl, opts) => latestRef.current.onOpenAiImport(triggerEl, opts),
      onCheckCurrentInStudyMode: () => latestRef.current.onCheckCurrentInStudyMode(),
      onToggleAutoAdvance: () => latestRef.current.onToggleAutoAdvance?.(),
      onToggleInstantCheckSingleChoice: () => latestRef.current.onToggleInstantCheckSingleChoice?.(),
      onGoToIndex: (index) => latestRef.current.onGoToIndex(index),
      onGoPrev: () => {
        const latest = latestRef.current
        if (latest.onGoPrev) latest.onGoPrev()
        else latest.onGoToIndex(Math.max(0, latest.currentIndex - 1))
      },
      onGoNext: () => {
        const latest = latestRef.current
        if (latest.onGoNext) latest.onGoNext()
        else latest.onGoToIndex(Math.min(latest.questionsLength - 1, latest.currentIndex + 1))
      },
      onJumpNextPending: () => latestRef.current.onJumpNextPending?.(),
      onScrollToSettledReport: () => latestRef.current.onScrollToSettledReport?.(),
      onCancelAutoAdvance: () => latestRef.current.cancelAutoAdvance(),
      onLightboxOpenChange: (open) => latestRef.current.setOptionLightboxOpen(open),
      onChangeGridFilter: (filter) => latestRef.current.setGridFilter(filter),
      onOpenDrawer: () => {
        const latest = latestRef.current
        latest.cancelAutoAdvance()
        latest.setDrawerOpen(true)
      },
      onCloseDrawer: () => latestRef.current.setDrawerOpen(false),
      onCloseSummary: () => latestRef.current.setSummaryOpen(false),
      onEditQuestionFromSummary: (index) => latestRef.current.onEditQuestionFromSummary(index),
      onConfirmSubmit: () => latestRef.current.onConfirmSubmit(),
    }),
    [],
  )
}
