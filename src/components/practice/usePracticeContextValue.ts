import type { RefObject } from 'preact'
import { useMemo } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import type { OptionTap, SubjectiveGradeUpdate } from '../../hooks/useProgressActions'
import type { SyncVisualMeta } from '../../lib/autoSync'
import type { DisplayedOption } from '../../lib/shuffle'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  CaseMaterial,
  DraftItem,
  Question,
  QuestionOutcome,
  ResolvedTheme,
  SettledItem,
  SettledRun,
  SyncVisualState,
} from '../../types'
import type { PracticeContextValue } from './PracticeContext'
import type { PracticeTimerHandle } from './PracticeTimerButton'
import type { GridFilter } from './QuestionGridPanel'

export interface UsePracticeContextValueParams {
  run: ActiveRun | SettledRun
  activeRun?: ActiveRun
  settledRun?: SettledRun
  isSettled: boolean
  isRevealed: boolean
  questions: Question[]
  caseMaterialsById: ReadonlyMap<string, CaseMaterial>
  activeCaseMaterial?: CaseMaterial
  missingQuestionCount: number
  currentIndex: number
  questionTransitionDir: 'next' | 'prev' | null
  currentQuestion: Question
  currentDraft?: DraftItem
  qStat?: CanonicalQuestionStat
  currentSettledItem?: SettledItem
  currentOutcome?: QuestionOutcome
  settledByQid: Map<number, SettledItem>
  displayedOptions: DisplayedOption[]
  currentSelected: string[]
  currentExcluded: string[]
  currentTextAnswer: string
  textAnswerDraft: string
  currentFlagged: boolean
  currentStarred: boolean
  effectiveCorrectOptionIds: string[]
  effectiveAcceptedAnswerSets?: string[][]
  resetTapToken: number
  effectiveAnsweredCount: number
  effectiveUnansweredCount: number
  pendingCount: number
  flaggedCount: number
  noteCount: number
  wrongOrSkipCount: number
  hasSubjectiveQuestions: boolean
  effectiveProgressAnswered: number
  effectiveProgressPct: number
  gridFilter: GridFilter
  drawerOpen: boolean
  summaryOpen: boolean
  summaryTriggerRef: MutableRef<HTMLElement | null>
  summaryFallbackRestoreRef: RefObject<HTMLElement>
  theme: ResolvedTheme
  syncConnected: boolean
  syncing: boolean
  resolvedSyncState: SyncVisualState
  syncMeta: SyncVisualMeta
  isOnline: boolean
  timerRef: MutableRef<PracticeTimerHandle | null>
  isDesktop: boolean
  sidePaneOpen: boolean
  isSidePaneOverlay: boolean
  hasSidePaneIndicator: boolean
  autoAdvanceOnCorrect: boolean
  instantCheckSingleChoice?: boolean
  autoAdvancePending?: boolean
  disableCharacterShortcuts: boolean
  filteredIndices?: number[]
  filteredPosition?: number
  hasPrevQuestion?: boolean
  hasNextQuestion?: boolean
  canSwitchRunMode?: boolean
  canQuickSubmit?: boolean
  otherPendingCount?: number
  onToggleFlag?: (runId: string, questionId: number) => void
  onToggleStar?: (canonicalId: number) => void
  onToggleAutoAdvance?: () => void
  onToggleInstantCheckSingleChoice?: () => void
  cancelAutoAdvance: () => void
  flushTextAnswer: () => void
  onUpdateRunTimer?: (runId: string, patch: { elapsedMs?: number; timerLimitSec?: number }) => void
  onSyncNow?: () => void
  onFlushPracticeEdits: () => void
  onToggleTheme: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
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
  commitDebouncedTextInput: (value: string) => void
  setSummaryOpen: (open: boolean) => void
  setDrawerOpen: (open: boolean) => void
  setSidePanePref: (open: boolean) => void
  setGridFilter: (filter: GridFilter) => void
  setOptionLightboxOpen: (open: boolean) => void
  onExit: () => void
  onOpenAiImport: (triggerEl: HTMLElement | null, opts?: { autoStart?: boolean }) => void
  onCheckCurrentInStudyMode: () => void
  onGoToIndex: (index: number) => void
  onGoPrev?: () => void
  onGoNext?: () => void
  onJumpNextPending?: () => void
  onScrollToSettledReport?: () => void
  onSubmitClick: (event?: Event) => void
  onQuickSubmit?: () => void
  onSwitchRunMode?: (mode: 'exam' | 'study') => void
  onConfirmSubmit: () => void
  onEditQuestionFromSummary: (index: number) => void
  onCloseSidePane: () => void
}

/**
 * Builds the practice context with explicit dependencies. Keeping this out of the
 * 1,000-line view component makes stale-closure risks visible to ESLint and review.
 */
export function usePracticeContextValue({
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
  currentSelected,
  currentExcluded,
  currentTextAnswer,
  textAnswerDraft,
  currentFlagged,
  currentStarred,
  effectiveCorrectOptionIds,
  effectiveAcceptedAnswerSets,
  resetTapToken,
  effectiveAnsweredCount,
  effectiveUnansweredCount,
  pendingCount,
  flaggedCount,
  noteCount,
  wrongOrSkipCount,
  hasSubjectiveQuestions,
  effectiveProgressAnswered,
  effectiveProgressPct,
  gridFilter,
  drawerOpen,
  summaryOpen,
  summaryTriggerRef,
  summaryFallbackRestoreRef,
  theme,
  syncConnected,
  syncing,
  resolvedSyncState,
  syncMeta,
  isOnline,
  timerRef,
  isDesktop,
  sidePaneOpen,
  isSidePaneOverlay,
  hasSidePaneIndicator,
  autoAdvanceOnCorrect,
  instantCheckSingleChoice = false,
  autoAdvancePending = false,
  disableCharacterShortcuts,
  filteredIndices,
  filteredPosition,
  hasPrevQuestion,
  hasNextQuestion,
  canSwitchRunMode = false,
  canQuickSubmit = false,
  otherPendingCount = 0,
  onToggleFlag,
  onToggleStar,
  onToggleAutoAdvance,
  onToggleInstantCheckSingleChoice,
  cancelAutoAdvance,
  flushTextAnswer,
  onUpdateRunTimer,
  onSyncNow,
  onFlushPracticeEdits,
  onToggleTheme,
  onNotify,
  onToggleOption,
  onToggleExclude,
  onUpdateSubjectiveGrade,
  commitDebouncedTextInput,
  setSummaryOpen,
  setDrawerOpen,
  setSidePanePref,
  setGridFilter,
  setOptionLightboxOpen,
  onExit,
  onOpenAiImport,
  onCheckCurrentInStudyMode,
  onGoToIndex,
  onGoPrev,
  onGoNext,
  onJumpNextPending,
  onScrollToSettledReport,
  onSubmitClick,
  onQuickSubmit,
  onSwitchRunMode,
  onConfirmSubmit,
  onEditQuestionFromSummary,
  onCloseSidePane,
}: UsePracticeContextValueParams): PracticeContextValue {
  return useMemo(() => {
    const fallbackFiltered = filteredIndices ?? questions.map((_, idx) => idx)
    const fallbackPos = filteredPosition ?? fallbackFiltered.indexOf(currentIndex)
    const resolvedHasPrev = hasPrevQuestion ?? currentIndex > 0
    const resolvedHasNext = hasNextQuestion ?? currentIndex < questions.length - 1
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
      selected: currentSelected,
      excluded: currentExcluded,
      textAnswer: isSettled ? currentTextAnswer : textAnswerDraft,
      flagged: currentFlagged,
      starred: currentStarred,
      effectiveCorrectOptionIds,
      effectiveAcceptedAnswerSets,
      resetTapToken,
      answeredCount: effectiveAnsweredCount,
      unansweredCount: effectiveUnansweredCount,
      pendingCount,
      flaggedCount,
      noteCount,
      wrongOrSkipCount,
      hasSubjectiveQuestions,
      progressAnswered: effectiveProgressAnswered,
      progressPct: effectiveProgressPct,
      gridFilter,
      drawerOpen,
      summaryOpen,
      summaryTriggerEl: summaryTriggerRef.current,
      summaryFallbackRestoreRef,
      theme,
      syncConnected,
      syncing,
      resolvedSyncState,
      syncMeta,
      isOnline,
      timerRef,
      showSidePaneToggle: isDesktop,
      sidePaneOpen,
      isSidePaneOverlay,
      hasSidePaneIndicator,
      autoAdvanceOnCorrect,
      instantCheckSingleChoice,
      autoAdvancePending,
      disableCharacterShortcuts,
      filteredIndices: fallbackFiltered,
      filteredPosition: fallbackPos,
      hasPrevQuestion: resolvedHasPrev,
      hasNextQuestion: resolvedHasNext,
      canSwitchRunMode,
      canQuickSubmit,
      otherPendingCount,
      hasToggleFlag: Boolean(onToggleFlag),
      hasToggleStar: Boolean(onToggleStar),
      hasToggleAutoAdvance: Boolean(onToggleAutoAdvance),
      hasToggleInstantCheck: Boolean(onToggleInstantCheckSingleChoice),
      onExit,
      onUpdateRunTimer,
      onSyncNow,
      onFlushPracticeEdits,
      onToggleTheme,
      onToggleSidePane: () => setSidePanePref(!sidePaneOpen),
      onCloseSidePane,
      onSubmitClick,
      onQuickSubmit: onQuickSubmit ?? (() => onSubmitClick()),
      onSwitchRunMode: onSwitchRunMode ?? (() => {}),
      onNotify,
      onToggleFlag: () => {
        if (activeRun && currentQuestion) onToggleFlag?.(activeRun.id, currentQuestion.id)
      },
      onToggleStar: () => {
        if (currentQuestion) onToggleStar?.(currentQuestion.canonicalId)
      },
      onToggleOption: (optId) => {
        if (!activeRun || !currentQuestion || currentQuestion.type === 'short_answer') return
        return onToggleOption(activeRun.id, currentQuestion.id, currentQuestion.type, optId)
      },
      onToggleExclude: (optId, override) => {
        if (!activeRun || !currentQuestion || currentQuestion.type === 'short_answer') return
        onToggleExclude(activeRun.id, currentQuestion.id, optId, override)
      },
      onChangeTextAnswer: (value) => {
        if (!activeRun || !currentQuestion) return
        cancelAutoAdvance()
        commitDebouncedTextInput(value)
      },
      onBlurTextAnswer: flushTextAnswer,
      onUpdateSubjectiveGrade: (update) => {
        onUpdateSubjectiveGrade(run.id, currentQuestion.id, update, isSettled)
      },
      onOpenAiImport,
      onCheckCurrentInStudyMode,
      onToggleAutoAdvance,
      onToggleInstantCheckSingleChoice,
      onGoToIndex,
      onGoPrev: onGoPrev ?? (() => onGoToIndex(Math.max(0, currentIndex - 1))),
      onGoNext: onGoNext ?? (() => onGoToIndex(Math.min(questions.length - 1, currentIndex + 1))),
      onJumpNextPending: onJumpNextPending ?? (() => {}),
      onScrollToSettledReport: onScrollToSettledReport ?? (() => {}),
      onCancelAutoAdvance: cancelAutoAdvance,
      onLightboxOpenChange: setOptionLightboxOpen,
      onChangeGridFilter: setGridFilter,
      onOpenDrawer: () => {
        cancelAutoAdvance()
        setDrawerOpen(true)
      },
      onCloseDrawer: () => setDrawerOpen(false),
      onCloseSummary: () => setSummaryOpen(false),
      onEditQuestionFromSummary,
      onConfirmSubmit,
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
    currentSelected,
    currentExcluded,
    currentTextAnswer,
    textAnswerDraft,
    currentFlagged,
    currentStarred,
    effectiveCorrectOptionIds,
    effectiveAcceptedAnswerSets,
    resetTapToken,
    effectiveAnsweredCount,
    effectiveUnansweredCount,
    pendingCount,
    flaggedCount,
    noteCount,
    wrongOrSkipCount,
    hasSubjectiveQuestions,
    effectiveProgressAnswered,
    effectiveProgressPct,
    gridFilter,
    drawerOpen,
    summaryOpen,
    summaryTriggerRef,
    summaryFallbackRestoreRef,
    theme,
    syncConnected,
    syncing,
    resolvedSyncState,
    syncMeta,
    isOnline,
    timerRef,
    isDesktop,
    sidePaneOpen,
    isSidePaneOverlay,
    hasSidePaneIndicator,
    autoAdvanceOnCorrect,
    instantCheckSingleChoice,
    autoAdvancePending,
    disableCharacterShortcuts,
    filteredIndices,
    filteredPosition,
    hasPrevQuestion,
    hasNextQuestion,
    canSwitchRunMode,
    canQuickSubmit,
    otherPendingCount,
    onToggleFlag,
    onToggleStar,
    onToggleAutoAdvance,
    onToggleInstantCheckSingleChoice,
    cancelAutoAdvance,
    flushTextAnswer,
    onUpdateRunTimer,
    onSyncNow,
    onFlushPracticeEdits,
    onToggleTheme,
    onNotify,
    onToggleOption,
    onToggleExclude,
    onUpdateSubjectiveGrade,
    commitDebouncedTextInput,
    setSummaryOpen,
    setDrawerOpen,
    setSidePanePref,
    setGridFilter,
    setOptionLightboxOpen,
    onExit,
    onOpenAiImport,
    onCheckCurrentInStudyMode,
    onGoToIndex,
    onGoPrev,
    onGoNext,
    onJumpNextPending,
    onScrollToSettledReport,
    onSubmitClick,
    onQuickSubmit,
    onSwitchRunMode,
    onConfirmSubmit,
    onEditQuestionFromSummary,
    onCloseSidePane,
  ])
}
