import { useCallback, useEffect, useMemo, useRef, type MutableRef } from 'preact/hooks'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  LocalSettings,
  ResolvedTheme,
  SettledRun,
  SubjectPack,
  SyncVisualState,
  SyncableProgress,
} from '../types'
import { isDraftAnswered, isSubjectiveQuestion } from '../lib/scoring'
import { getSyncVisualMeta } from '../lib/syncVisual'
import { useDebouncedNote } from '../hooks/useDebouncedNote'
import { useDebouncedTextAnswer } from '../hooks/useDebouncedTextAnswer'
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe'
import { usePracticeShortcuts } from '../hooks/usePracticeShortcuts'
import type { SettingsSectionId } from '../hooks/useHashRoute'
import { usePracticeSessionActions } from '../hooks/progress/usePracticeSessionActions'
import type { ProgressSaveState } from '../hooks/useProgressPersistence'
import type { StartRunOptions } from '../hooks/useProgressActions'
import type { LectureOpenRequest } from './LectureDrawer'
import { PracticeNoteProvider, PracticeProvider, type PracticeNoteContextValue } from './practice/PracticeContext'
import { PracticeOverlays } from './practice/PracticeOverlays'
import { PracticeWorkspace } from './practice/PracticeWorkspace'
import type { PracticeTimerHandle } from './practice/PracticeTimerButton'
import { computeFilteredQuestionIndices, resolveSteppedQuestionIndex } from './practice/QuestionGridPanel'
import { selectPracticeAiGradingQuestions } from './practice/practiceAiScope'
import { usePracticeAutoAdvance } from './practice/usePracticeAutoAdvance'
import { usePracticeContextValue } from './practice/usePracticeContextValue'
import { usePracticeDerivedState } from './practice/usePracticeDerivedState'
import { usePracticePromptActions } from './practice/usePracticePromptActions'
import { usePracticeUiState } from './practice/usePracticeUiState'
import { usePracticeViewActions } from './practice/usePracticeViewActions'
import {
  scrollPracticePaneToTop,
  scrollPracticeQuestionIntoView,
  useIsDesktop,
  useSoftKeyboardOpen,
} from './practice/usePracticeOverlays'
import '../styles/shared-content.css'
import '../styles/practice.css'

interface Props {
  saveState?: ProgressSaveState
  pack: SubjectPack
  packsRef: MutableRef<Record<string, SubjectPack>>
  progressRef: MutableRef<SyncableProgress>
  settingsRef: MutableRef<LocalSettings>
  activeRun?: ActiveRun
  settledRun?: SettledRun
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  theme: ResolvedTheme
  syncConnected?: boolean
  syncing?: boolean
  syncVisualState?: SyncVisualState
  isOnline?: boolean
  autoAdvanceOnCorrect?: boolean
  instantCheckSingleChoice?: boolean
  disableCharacterShortcuts?: boolean
  lectureOpen?: boolean
  initialJumpToPending?: boolean
  onConsumeInitialJumpToPending?: () => void
  commitProgress: (
    updater: (prev: SyncableProgress) => SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ) => void
  setCurrentSubjectCode: (code: string) => void
  onNavigateToPractice: (runId: string, settled: boolean) => void
  onToggleAutoAdvance?: () => void
  onToggleInstantCheckSingleChoice?: () => void
  onSyncNow?: () => void
  onToggleTheme: () => void
  onToggleStar?: (canonicalId: number) => void
  onStartRun?: (opts: StartRunOptions) => void
  onAbandonPristineRun?: (runId: string) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onOpenSettings?: (section?: SettingsSectionId) => void
  onExit: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function PracticeView({
  saveState = 'saved',
  pack,
  packsRef,
  progressRef,
  settingsRef,
  activeRun,
  settledRun,
  progress,
  stats,
  theme,
  syncConnected = false,
  syncing = false,
  syncVisualState,
  isOnline = true,
  autoAdvanceOnCorrect = false,
  instantCheckSingleChoice = false,
  disableCharacterShortcuts = false,
  lectureOpen = false,
  initialJumpToPending = false,
  onConsumeInitialJumpToPending,
  commitProgress,
  setCurrentSubjectCode,
  onNavigateToPractice,
  onToggleAutoAdvance,
  onToggleInstantCheckSingleChoice,
  onSyncNow,
  onToggleTheme,
  onToggleStar,
  onStartRun,
  onAbandonPristineRun,
  onOpenLecture,
  onOpenSettings,
  onExit,
  onNotify,
}: Props) {
  const {
    handleStartRun: startSessionRun,
    handleUpdateDraft: onUpdateDraft,
    handleToggleOption: onToggleOption,
    handleToggleExclude: onToggleExclude,
    handleToggleFlag: onToggleFlag,
    handleChangeRunMode: onChangeRunMode,
    handleUpdateRunTimer: onUpdateRunTimer,
    handleChangeIndex: onChangeIndex,
    handleSubmitRun: onSubmitRun,
    handleChangeTextAnswer: onChangeTextAnswer,
    handleUpdateSubjectiveGrade: onUpdateSubjectiveGrade,
    handleApplyAiGrades: onApplyAiGrades,
    handleUpdateSettledReviewNote: onUpdateSettledReviewNote,
    handleUpdateMistakeAnnotation: onUpdateMistakeAnnotation,
    handleRetestWrongFromRun: onRetestWrongFromRun,
  } = usePracticeSessionActions({
    currentSubjectCode: pack.subject.code,
    packsRef,
    progressRef,
    settingsRef,
    commitProgress,
    setCurrentSubjectCode,
    onNavigateToPractice,
    notify: onNotify,
    onStartRun: onStartRun ?? ((opts) => startSessionRun(opts)),
  })
  const isDesktop = useIsDesktop()
  const isWideDesktop = useIsDesktop('(min-width: 1200px)')
  const keyboardOpen = useSoftKeyboardOpen()
  const cancelAutoAdvanceRef = useRef<() => void>(() => {})
  const {
    settledIdx,
    setSettledIdx,
    settledOverviewCollapsed,
    setSettledOverviewCollapsed,
    drawerOpen,
    setDrawerOpen,
    caseDrawerOpen,
    setCaseDrawerOpen,
    caseLightboxOpen,
    setCaseLightboxOpen,
    aiImportState,
    setAiImportState,
    aiAssistantState,
    setAiAssistantState,
    aiAssistantMounted,
    setAiAssistantMounted,
    sidePanePref,
    setSidePanePref,
    summaryOpen,
    setSummaryOpen,
    gridFilter,
    setGridFilter,
    optionLightboxOpen,
    setOptionLightboxOpen,
    resetTapToken,
    setResetTapToken,
    questionTransitionDir,
    setQuestionTransitionDir,
    handleCloseSidePane,
  } = usePracticeUiState({
    runId: settledRun?.id ?? activeRun?.id ?? 'pending',
    isSettled: Boolean(settledRun),
    isDesktop,
    cancelAutoAdvanceRef,
  })

  const reportTitleRef = useRef<HTMLHeadingElement | null>(null)
  const readingPaneRef = useRef<HTMLDivElement | null>(null)
  const questionFocusWithinRef = useRef(false)
  const summaryTriggerRef = useRef<HTMLElement | null>(null)
  const timerRef = useRef<PracticeTimerHandle | null>(null)

  const derived = usePracticeDerivedState({
    pack,
    activeRun,
    settledRun,
    progress,
    stats,
    settledIdx,
  })
  const {
    isSettled,
    run,
    qById,
    kpById,
    caseMaterialsById,
    activeCaseMaterial,
    questions,
    hasSubjectiveQuestions,
    missingQuestionCount,
    currentIndex,
    settledByQid,
    currentQuestion,
    displayedOptions,
    currentDraft,
    currentSettledItem,
    currentSelected,
    currentTextAnswer,
    currentExcluded,
    currentFlagged,
    currentStarred,
    originalSettledNote,
    committedNote,
    isRevealed,
    effectiveCorrectOptionIds,
    effectiveAcceptedAnswerSets,
    currentScore,
    currentScoreByQid,
    answeredCount,
    pendingCount,
    flaggedCount,
    settledMixedCount,
    wrongOrSkipCount,
    qStat,
    linkedKps,
  } = derived

  const sidePaneOpen = sidePanePref ?? !activeCaseMaterial
  const isSidePaneOverlay = isDesktop && !isWideDesktop && Boolean(activeCaseMaterial) && sidePaneOpen
  const navigationContext = `${run.id}:${isSettled}:${currentQuestion?.id}`

  const navigationContextRef = useRef(navigationContext)
  navigationContextRef.current = navigationContext
  const goToIndexRef = useRef<(idx: number) => void>(() => {})

  const { autoAdvancePending, cancelAutoAdvance, scheduleAutoAdvance } = usePracticeAutoAdvance({
    autoAdvanceOnCorrect,
    navigationContextRef,
    goToIndexRef,
  })
  cancelAutoAdvanceRef.current = cancelAutoAdvance

  const {
    noteDraft,
    noteDirty,
    handleNoteInput: commitDebouncedNoteInput,
    flushNote,
  } = useDebouncedNote({
    runId: run.id,
    questionId: currentQuestion?.id,
    canonicalId: currentQuestion?.canonicalId,
    isSettled,
    committedNote,
    onCommitActiveNote: (rId, qId, note) => onUpdateDraft(rId, qId, { note }),
    onCommitSettledReviewNote: onUpdateSettledReviewNote,
  })

  const commitTextAnswerImmediate = useCallback(
    (rId: string, qId: number, textAnswer: string) => {
      if (onChangeTextAnswer) {
        onChangeTextAnswer(rId, qId, textAnswer)
      } else {
        onUpdateDraft(rId, qId, { textAnswer })
      }
    },
    [onChangeTextAnswer, onUpdateDraft],
  )

  const {
    textDraft: textAnswerDraft,
    handleTextInput: commitDebouncedTextInput,
    flushTextAnswer,
  } = useDebouncedTextAnswer({
    runId: run.id,
    questionId: currentQuestion?.id,
    isSettled,
    committedText: currentTextAnswer,
    onCommitTextAnswer: commitTextAnswerImmediate,
  })

  const answerTextByQid = useMemo(() => {
    const map = new Map<number, string>()
    for (const q of questions) {
      let answer = isSettled ? settledByQid.get(q.id)?.textAnswer : activeRun?.drafts[q.id]?.textAnswer
      if (!isSettled && currentQuestion && q.id === currentQuestion.id) {
        answer = textAnswerDraft
      }
      map.set(q.id, answer ?? '')
    }
    return map
  }, [questions, isSettled, settledByQid, activeRun, currentQuestion, textAnswerDraft])

  const aiGradingQuestions = useMemo(
    () =>
      selectPracticeAiGradingQuestions({
        isSettled,
        questions,
        ...(settledRun ? { settledRun } : {}),
        answerTextByQid,
      }),
    [isSettled, questions, settledRun, answerTextByQid],
  )

  const gridNoteDraft = gridFilter === 'notes' ? noteDraft : ''
  const filteredIndices = useMemo(
    () =>
      computeFilteredQuestionIndices({
        questions,
        currentQuestionId: currentQuestion?.id,
        noteDraft: gridNoteDraft,
        gridFilter,
        activeRun,
        settledByQid,
      }),
    [questions, currentQuestion?.id, gridNoteDraft, gridFilter, activeRun, settledByQid],
  )
  const filteredPosition = filteredIndices.indexOf(currentIndex)
  const prevSteppedIndex = resolveSteppedQuestionIndex(filteredIndices, currentIndex, 'prev')
  const nextSteppedIndex = resolveSteppedQuestionIndex(filteredIndices, currentIndex, 'next')
  const hasPrevQuestion = prevSteppedIndex !== null
  const hasNextQuestion = nextSteppedIndex !== null

  const otherPendingCount = useMemo(() => {
    let count = 0
    for (const q of questions) {
      if (q.id === currentQuestion?.id) continue
      if (isSettled) {
        if (settledByQid.get(q.id)?.gradingStatus === 'pending') count += 1
      } else if (isSubjectiveQuestion(q)) {
        const draft = activeRun?.drafts[q.id]
        if (draft?.revealed && draft.gradingStatus !== 'self' && draft.gradingStatus !== 'ai_assisted') {
          count += 1
        }
      }
    }
    return count
  }, [questions, currentQuestion?.id, isSettled, settledByQid, activeRun])

  const hasSidePaneIndicator = Boolean(
    noteDraft.trim() ||
    originalSettledNote.trim() ||
    (isSettled &&
      currentSettledItem &&
      currentSettledItem.outcome !== 'correct' &&
      !currentSettledItem.mistakeAnnotation?.reasons.length),
  )

  const committedNoteCount = useMemo(() => {
    if (settledRun) return settledRun.items.filter((item) => item.note.trim().length > 0).length
    if (!activeRun) return 0
    return questions.reduce((count, q) => count + ((activeRun.drafts[q.id]?.note ?? '').trim().length > 0 ? 1 : 0), 0)
  }, [settledRun, activeRun, questions])
  const noteCount = (() => {
    if (settledRun || !activeRun || !currentQuestion) return committedNoteCount
    const committedCurrent = (activeRun.drafts[currentQuestion.id]?.note ?? '').trim().length > 0
    const liveCurrent = noteDraft.trim().length > 0
    if (committedCurrent === liveCurrent) return committedNoteCount
    return committedNoteCount + (liveCurrent ? 1 : -1)
  })()

  const prevSavedNote = useMemo(() => {
    // Keep answer-bearing notes out of both note editors until feedback is available.
    if (!currentQuestion || !isRevealed) return ''
    const saved = progress.questionNotes[String(currentQuestion.canonicalId)]?.text?.trim() ?? ''
    if (!saved || saved === noteDraft.trim()) return ''
    return saved
  }, [currentQuestion, progress.questionNotes, noteDraft, isRevealed])

  const settledRunId = settledRun?.id
  useEffect(() => {
    if (!settledRunId) return
    const frame = requestAnimationFrame(() => reportTitleRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [settledRunId])

  const hasHigherModalOpen =
    drawerOpen ||
    caseDrawerOpen ||
    caseLightboxOpen ||
    aiImportState.open ||
    aiAssistantState.open ||
    summaryOpen ||
    optionLightboxOpen ||
    lectureOpen

  const prevCaseIdRef = useRef<string | undefined>(activeCaseMaterial?.id)

  // Cancel pending auto-advance and keep the new question in view. In settled mobile review,
  // collapse the long report first so question navigation does not bounce back to the overview.
  useEffect(() => {
    cancelAutoAdvance()
    const currentCaseId = activeCaseMaterial?.id
    const sameMobileCase = !isDesktop && Boolean(currentCaseId) && prevCaseIdRef.current === currentCaseId
    const restoreQuestionFocus = questionFocusWithinRef.current
    prevCaseIdRef.current = currentCaseId
    const frame = requestAnimationFrame(() => {
      const questionEl = readingPaneRef.current?.querySelector<HTMLElement>('.questionCard') ?? null
      if ((isSettled && !isDesktop && settledOverviewCollapsed) || (!isSettled && sameMobileCase)) {
        scrollPracticeQuestionIntoView(readingPaneRef.current, questionEl)
        if (isSettled || restoreQuestionFocus) questionEl?.focus({ preventScroll: true })
        return
      }
      scrollPracticePaneToTop(readingPaneRef.current)
      if (restoreQuestionFocus) questionEl?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [currentQuestion?.id, activeCaseMaterial?.id, cancelAutoAdvance, isDesktop, isSettled, settledOverviewCollapsed])

  const prevRevealedRef = useRef(isRevealed)
  useEffect(() => {
    const changed = prevRevealedRef.current !== isRevealed
    prevRevealedRef.current = isRevealed
    if (!changed || !questionFocusWithinRef.current) return
    const frame = requestAnimationFrame(() => {
      const questionEl = readingPaneRef.current?.querySelector<HTMLElement>('.questionCard')
      questionEl?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [isRevealed])

  const hasCurrentQuestion = Boolean(currentQuestion)
  const handleNoteChange = useCallback(
    (value: string, immediate = false) => {
      if (!hasCurrentQuestion) return
      cancelAutoAdvance()
      commitDebouncedNoteInput(value, immediate)
    },
    [hasCurrentQuestion, cancelAutoAdvance, commitDebouncedNoteInput],
  )

  const {
    aiSessionCacheRef,
    canSwitchRunMode,
    goPrevRef,
    goNextRef,
    goToIndex,
    handleGoPrev,
    handleGoNext,
    flushPracticeEdits,
    handleExitView,
    handleToggleOption,
    handleCheckCurrentInStudyMode,
    handleSubmitClick,
    handleFinalSubmit,
    handleQuickSubmit,
    handleSwitchRunMode,
    handleSummaryEdit,
    handleJumpToFirstPending,
    handleJumpNextPending,
    handleScrollToSettledReport,
    handleOpenAiImport,
    handleOpenAiAssistant,
    handleCloseAiAssistant,
    handleAiSessionChange,
    handleAppendAiReplyToNote,
    handleOpenSettingsFromModal,
    handleStartKpPractice,
  } = usePracticeViewActions({
    pack,
    stats,
    progressRef,
    activeRun,
    settledRun,
    isSettled,
    isRevealed,
    isDesktop,
    questions,
    currentIndex,
    currentQuestion,
    currentSelected,
    settledByQid,
    prevSteppedIndex,
    nextSteppedIndex,
    navigationContext,
    autoAdvanceOnCorrect,
    instantCheckSingleChoice,
    noteDraft,
    textAnswerDraft,
    initialJumpToPending,
    onConsumeInitialJumpToPending,
    reportTitleRef,
    readingPaneRef,
    summaryTriggerRef,
    timerRef,
    goToIndexRef,
    cancelAutoAdvance,
    scheduleAutoAdvance,
    flushNote,
    flushTextAnswer,
    handleNoteChange,
    onUpdateDraft,
    onToggleOption,
    onChangeRunMode,
    onUpdateRunTimer,
    onChangeIndex,
    onSubmitRun,
    onStartRun,
    onAbandonPristineRun,
    onOpenSettings,
    onExit,
    onNotify,
    setSettledIdx,
    setSettledOverviewCollapsed,
    setDrawerOpen,
    setSummaryOpen,
    setAiImportState,
    setAiAssistantMounted,
    setAiAssistantState,
    setQuestionTransitionDir,
  })

  useHorizontalSwipe({
    targetRef: readingPaneRef,
    enabled: Boolean(currentQuestion),
    blocked: hasHigherModalOpen,
    contextKey: navigationContext,
    onSwipeNext: () => {
      goNextRef.current()
    },
    onSwipePrev: () => {
      goPrevRef.current()
    },
  })

  usePracticeShortcuts({
    blocked: hasHigherModalOpen,
    disableCharacterShortcuts,
    isSettled,
    hasActiveRun: Boolean(activeRun),
    isStudyMode: activeRun?.mode === 'study',
    isRevealed,
    isSubjective: isSubjectiveQuestion(currentQuestion),
    hasCurrentQuestion: Boolean(currentQuestion),
    currentIndex,
    questionsLength: questions.length,
    displayedOptions,
    hasSelected: currentSelected.length > 0,
    isTimedRun: Boolean(run.timerLimitSec && run.timerLimitSec > 0),
    hasPrevQuestion,
    hasNextQuestion,
    onGoPrev: handleGoPrev,
    onGoNext: handleGoNext,
    onGoToIndex: goToIndex,
    onToggleFlag:
      !isSettled && activeRun && currentQuestion && onToggleFlag
        ? () => onToggleFlag(activeRun.id, currentQuestion.id)
        : undefined,
    onCheckStudyAnswer: handleCheckCurrentInStudyMode,
    onExcludeOption: (originalId) => {
      if (!activeRun || !currentQuestion || isRevealed || isSubjectiveQuestion(currentQuestion)) return
      setResetTapToken((n) => n + 1)
      onToggleExclude(activeRun.id, currentQuestion.id, originalId)
    },
    onSelectOption: (originalId) => {
      if (!activeRun || !currentQuestion || isRevealed || isSubjectiveQuestion(currentQuestion)) return
      setResetTapToken((n) => n + 1)
      handleToggleOption(activeRun.id, currentQuestion.id, currentQuestion.type, originalId)
    },
  })

  const { buildGradingPrompt, buildSingleAiPrompt } = usePracticePromptActions({
    pack,
    run,
    activeRun,
    settledRun,
    kpById,
    caseMaterialsById,
    questions,
    qById,
    stats,
    currentQuestion,
    currentIndex,
    isSettled,
    currentDraft,
    currentSettledItem,
    currentSelected,
    currentExcluded,
    currentScore,
    currentFlagged,
    displayedOptions,
    noteDraft,
    textAnswerDraft,
    flushNote,
  })

  const resolvedSyncState: SyncVisualState =
    syncVisualState ?? (syncConnected ? (!isOnline ? 'offline' : 'synced') : 'disconnected')
  const syncMeta = getSyncVisualMeta(resolvedSyncState)

  const hasPendingTextAnswerCount =
    !isSettled &&
    Boolean(currentQuestion) &&
    isSubjectiveQuestion(currentQuestion) &&
    !isDraftAnswered(currentQuestion, currentDraft) &&
    textAnswerDraft.trim().length > 0
  const effectiveAnsweredCount = hasPendingTextAnswerCount ? answeredCount + 1 : answeredCount
  const effectiveUnansweredCount = Math.max(0, questions.length - effectiveAnsweredCount)
  const effectiveProgressAnswered = isSettled ? questions.length : effectiveAnsweredCount
  const effectiveProgressPct =
    questions.length > 0 ? Math.round((effectiveProgressAnswered / questions.length) * 100) : 0
  const canQuickSubmit = Boolean(
    !isSettled &&
    activeRun &&
    flaggedCount === 0 &&
    ((questions.length === 1 && effectiveAnsweredCount === 1) ||
      (activeRun.mode === 'study' &&
        questions.length > 0 &&
        questions.every((q) => Boolean(activeRun.drafts[q.id]?.revealed)))),
  )
  const aiSessionKey = currentQuestion ? `${run.id}:${currentQuestion.id}:${isSettled ? 'settled' : 'active'}` : ''

  const practiceContextValue = usePracticeContextValue({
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
    currentOutcome: currentScore?.outcome,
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
    summaryFallbackRestoreRef: summaryTriggerRef,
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
    onFlushPracticeEdits: flushPracticeEdits,
    onToggleTheme,
    onNotify,
    onToggleOption: handleToggleOption,
    onToggleExclude,
    onUpdateSubjectiveGrade,
    commitDebouncedTextInput,
    setSummaryOpen,
    setDrawerOpen,
    setSidePanePref,
    setGridFilter,
    setOptionLightboxOpen,
    onExit: handleExitView,
    onOpenAiImport: handleOpenAiImport,
    onCheckCurrentInStudyMode: handleCheckCurrentInStudyMode,
    onGoToIndex: goToIndex,
    onGoPrev: handleGoPrev,
    onGoNext: handleGoNext,
    onJumpNextPending: handleJumpNextPending,
    onScrollToSettledReport: handleScrollToSettledReport,
    onSubmitClick: handleSubmitClick,
    onQuickSubmit: handleQuickSubmit,
    onSwitchRunMode: handleSwitchRunMode,
    onConfirmSubmit: handleFinalSubmit,
    onEditQuestionFromSummary: handleSummaryEdit,
    onCloseSidePane: handleCloseSidePane,
  })

  const practiceNoteContextValue: PracticeNoteContextValue = useMemo(
    () => ({
      originalSettledNote,
      noteDraft,
      noteDirty,
      saveState,
      prevSavedNote,
      onNoteChange: handleNoteChange,
      onFlushNote: flushNote,
      onUpdateMistakeAnnotation,
    }),
    [
      originalSettledNote,
      noteDraft,
      noteDirty,
      saveState,
      prevSavedNote,
      handleNoteChange,
      flushNote,
      onUpdateMistakeAnnotation,
    ],
  )

  if (!currentQuestion) {
    return (
      <main className="pageWrap">
        <div className="emptyState">
          未找到这道练习的题目数据。
          <div style={{ marginTop: 14 }}>
            <button type="button" className="btn primary" onClick={handleExitView}>
              返回学习主页
            </button>
          </div>
        </div>
      </main>
    )
  }

  return (
    <PracticeProvider value={practiceContextValue}>
      <PracticeNoteProvider value={practiceNoteContextValue}>
        <div className="practiceShell" data-keyboard-open={keyboardOpen ? 'true' : 'false'}>
          <PracticeWorkspace
            pack={pack}
            stats={stats}
            settledRun={settledRun}
            currentScore={currentScore}
            linkedKps={linkedKps}
            autoAdvancePending={autoAdvancePending}
            settledMixedCount={settledMixedCount}
            settledOverviewCollapsed={settledOverviewCollapsed}
            onToggleSettledOverview={() => setSettledOverviewCollapsed((collapsed) => !collapsed)}
            reportTitleRef={reportTitleRef}
            readingPaneRef={readingPaneRef}
            isDesktop={isDesktop}
            onOpenAiAssistant={handleOpenAiAssistant}
            onStartKpPractice={onStartRun ? handleStartKpPractice : undefined}
            onOpenLecture={onOpenLecture}
            onJumpToFirstPending={handleJumpToFirstPending}
            onRetestWrongFromRun={onRetestWrongFromRun}
            setCaseLightboxOpen={setCaseLightboxOpen}
            setCaseDrawerOpen={setCaseDrawerOpen}
            onQuestionFocusWithinChange={(inside) => {
              questionFocusWithinRef.current = inside
            }}
          />

          <PracticeOverlays
            runId={run.id}
            subjectName={pack.subject.name}
            isSettled={isSettled}
            questions={aiGradingQuestions}
            allRunQuestions={questions}
            answerTextByQid={answerTextByQid}
            currentScoreByQid={currentScoreByQid}
            currentQuestionId={currentQuestion.id}
            currentQuestionSourceLabel={currentQuestion.sourceLabel}
            currentIndex={currentIndex}
            hasSubjectiveQuestions={hasSubjectiveQuestions}
            aiImportState={aiImportState}
            aiAssistantMounted={aiAssistantMounted}
            aiAssistantState={aiAssistantState}
            aiSessionKey={aiSessionKey}
            aiInitialSession={aiSessionCacheRef.current.get(aiSessionKey)}
            onAiSessionChange={handleAiSessionChange}
            onAppendAiReplyToNote={handleAppendAiReplyToNote}
            onCloseAiImport={() => setAiImportState({ open: false, triggerEl: null })}
            onApplyAiGrades={(items, opts) => {
              flushNote()
              flushTextAnswer()
              onApplyAiGrades(run.id, items, isSettled, opts)
            }}
            onBuildGradingPrompt={buildGradingPrompt}
            buildSingleAiPrompt={buildSingleAiPrompt}
            onCloseAiAssistant={handleCloseAiAssistant}
            onOpenSettingsFromModal={onOpenSettings ? handleOpenSettingsFromModal : undefined}
            onNotify={onNotify}
          />
        </div>
      </PracticeNoteProvider>
    </PracticeProvider>
  )
}
