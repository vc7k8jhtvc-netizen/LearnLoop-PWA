import type { ComponentChildren } from 'preact'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRef } from 'preact/hooks'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  LocalSettings,
  Question,
  ResolvedTheme,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncVisualState,
  SyncableProgress,
} from '../types'
import { isDraftAnswered, isSubjectiveQuestion } from '../lib/scoring'
import { extractCurrentRunNote, extractHistoricalNote } from '../lib/noteMerge'
import { getSyncVisualMeta } from '../lib/syncVisual'
import { useDebouncedNote } from '../hooks/useDebouncedNote'
import { useDebouncedTextAnswer } from '../hooks/useDebouncedTextAnswer'
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe'
import { usePracticeShortcuts } from '../hooks/usePracticeShortcuts'
import type { SettingsSectionId } from '../hooks/useHashRoute'
import { usePracticeSessionActions } from '../hooks/progress/usePracticeSessionActions'
import type { ProgressSaveState } from '../hooks/useProgressPersistence'
import type { StartRunOptions } from '../hooks/progress/shared'
import type { LectureOpenRequest } from './LectureDrawer'
import {
  PracticeActionsProvider,
  PracticeChromeProvider,
  PracticeDraftProvider,
  PracticeNoteProvider,
  PracticeSessionProvider,
  type PracticeNoteContextValue,
} from './practice/PracticeContext'
import { PracticeOverlays } from './practice/PracticeOverlays'
import { PracticeWorkspace } from './practice/PracticeWorkspace'
import { clampNoteText } from './practice/PracticeNoteEditor'
import type { PracticeTimerHandle } from './practice/PracticeTimerButton'
import { computeFilteredQuestionIndices, resolveSteppedQuestionIndex } from './practice/QuestionGridPanel'
import { selectPracticeAiGradingQuestions } from './practice/practiceAiScope'
import { usePracticeAutoAdvance } from './practice/usePracticeAutoAdvance'
import {
  usePracticeActionsContextValue,
  usePracticeChromeContextValue,
  usePracticeSessionContextValue,
} from './practice/usePracticeContextValue'
import { countPracticeRunNotes, usePracticeDerivedState } from './practice/usePracticeDerivedState'
import { usePracticePromptActions } from './practice/usePracticePromptActions'
import { usePracticeUiState, type PracticeReturnSnapshot } from './practice/usePracticeUiState'
import { usePracticeViewActions } from './practice/usePracticeViewActions'
import {
  scrollPracticePaneToTop,
  scrollPracticeQuestionIntoView,
  shouldScrollSettledQuestionIntoView,
  useIsDesktop,
  useSoftKeyboardOpen,
} from './practice/usePracticeOverlays'
import '../styles/shared-content.css'
import '../styles/practice.css'

export interface PracticeDraftSnapshot {
  questionId: number | undefined
  value: string
}

interface PracticeDraftActions {
  flush: () => void
  change: (value: string, immediate?: boolean) => void
}

interface PracticeNoteStateHostProps {
  runId: string
  isSettled: boolean
  questions: Question[]
  activeRun?: ActiveRun
  settledRun?: SettledRun
  currentQuestion?: Question
  currentSettledItem?: SettledItem
  currentRunNoteForEditor: string
  originalSettledNote: string
  isRevealed: boolean
  questionNotes: SyncableProgress['questionNotes']
  saveState: ProgressSaveState
  cancelAutoAdvance: () => void
  onCommitActiveNote: (runId: string, questionId: number, note: string) => void
  onCommitSettledReviewNote: (runId: string, questionId: number, canonicalId: number, note: string) => void
  onUpdateMistakeAnnotation: PracticeNoteContextValue['onUpdateMistakeAnnotation']
  draftSnapshotRef: MutableRef<PracticeDraftSnapshot>
  actionsRef: MutableRef<PracticeDraftActions>
  onContentStateChange: (questionId: number | undefined, hasContent: boolean) => void
  children: ComponentChildren
}

/**
 * Owns the debounced note draft below PracticeView so per-character typing only
 * refreshes note consumers instead of rebuilding the run context and question grid.
 */
function PracticeNoteStateHost({
  runId,
  isSettled,
  questions,
  activeRun,
  settledRun,
  currentQuestion,
  currentSettledItem,
  currentRunNoteForEditor,
  originalSettledNote,
  isRevealed,
  questionNotes,
  saveState,
  cancelAutoAdvance,
  onCommitActiveNote,
  onCommitSettledReviewNote,
  onUpdateMistakeAnnotation,
  draftSnapshotRef,
  actionsRef,
  onContentStateChange,
  children,
}: PracticeNoteStateHostProps) {
  const currentNoteCanonicalId = isSettled
    ? (currentSettledItem?.canonicalId ?? currentQuestion?.canonicalId)
    : currentQuestion?.canonicalId
  const { noteDraft, noteDirty, handleNoteInput, flushNote } = useDebouncedNote({
    runId,
    questionId: currentQuestion?.id,
    canonicalId: currentNoteCanonicalId,
    isSettled,
    committedNote: currentRunNoteForEditor,
    onCommitActiveNote,
    onCommitSettledReviewNote,
  })

  const handleNoteChange = useCallback(
    (value: string, immediate = false) => {
      if (!currentQuestion) return
      cancelAutoAdvance()
      handleNoteInput(clampNoteText(value), immediate)
    },
    [currentQuestion, cancelAutoAdvance, handleNoteInput],
  )

  draftSnapshotRef.current = { questionId: currentQuestion?.id, value: noteDraft }
  actionsRef.current = { flush: flushNote, change: handleNoteChange }

  const noteHasContent = noteDraft.trim().length > 0
  const lastReportedRef = useRef<{ questionId: number | undefined; hasContent: boolean } | null>(null)
  useLayoutEffect(() => {
    const nextQuestionId = currentQuestion?.id
    const prev = lastReportedRef.current
    if (prev && prev.questionId === nextQuestionId && prev.hasContent === noteHasContent) return
    lastReportedRef.current = { questionId: nextQuestionId, hasContent: noteHasContent }
    onContentStateChange(nextQuestionId, noteHasContent)
  }, [currentQuestion?.id, noteHasContent, onContentStateChange])

  const noteCount = useMemo(
    () =>
      countPracticeRunNotes({
        questions,
        activeRun,
        settledRun,
        currentQuestionId: currentQuestion?.id,
        currentNoteDraft: noteDraft,
      }),
    [questions, activeRun, settledRun, currentQuestion?.id, noteDraft],
  )

  const hasSidePaneIndicator = Boolean(
    noteDraft.trim() ||
    originalSettledNote.trim() ||
    (isSettled &&
      currentSettledItem &&
      currentSettledItem.outcome !== 'correct' &&
      !currentSettledItem.mistakeAnnotation?.reasons.length),
  )

  const prevSavedNote = useMemo(() => {
    // Keep answer-bearing notes out of both note editors until feedback is available.
    if (!currentQuestion || !isRevealed) return ''
    const canonical =
      currentNoteCanonicalId !== undefined ? (questionNotes[String(currentNoteCanonicalId)]?.text ?? '') : ''
    if (!canonical.trim()) return ''
    const currentOriginalNote = isSettled ? (currentSettledItem?.note ?? '') : currentRunNoteForEditor
    const history = extractHistoricalNote(canonical, {
      currentRunNote: isSettled ? currentOriginalNote : currentRunNoteForEditor,
      currentOriginalNote,
      currentReviewNote: isSettled ? currentRunNoteForEditor : '',
    })
    if (!history || history === noteDraft.trim()) return ''
    return history
  }, [
    currentQuestion,
    currentNoteCanonicalId,
    questionNotes,
    noteDraft,
    isRevealed,
    isSettled,
    currentSettledItem?.note,
    currentRunNoteForEditor,
  ])

  const practiceNoteContextValue: PracticeNoteContextValue = useMemo(
    () => ({
      originalSettledNote,
      noteDraft,
      noteDirty,
      saveState,
      prevSavedNote,
      noteCount,
      hasSidePaneIndicator,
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
      noteCount,
      hasSidePaneIndicator,
      handleNoteChange,
      flushNote,
      onUpdateMistakeAnnotation,
    ],
  )

  return <PracticeNoteProvider value={practiceNoteContextValue}>{children}</PracticeNoteProvider>
}

interface PracticeDraftStateHostProps {
  runId: string
  isSettled: boolean
  currentQuestion?: Question
  activeRun?: ActiveRun
  committedText: string
  cancelAutoAdvance: () => void
  onCommitTextAnswer: (runId: string, questionId: number, textAnswer: string) => void
  draftSnapshotRef: MutableRef<PracticeDraftSnapshot>
  actionsRef: MutableRef<PracticeDraftActions>
  onContentStateChange: (questionId: number | undefined, nonEmpty: boolean) => void
  children: ComponentChildren
}

/**
 * Owns the debounced subjective text-answer draft below PracticeView for the same
 * reason as notes: typing must not rebuild the run context or redraw the grid.
 */
function PracticeDraftStateHost({
  runId,
  isSettled,
  currentQuestion,
  activeRun,
  committedText,
  cancelAutoAdvance,
  onCommitTextAnswer,
  draftSnapshotRef,
  actionsRef,
  onContentStateChange,
  children,
}: PracticeDraftStateHostProps) {
  const { textDraft, handleTextInput, flushTextAnswer } = useDebouncedTextAnswer({
    runId,
    questionId: currentQuestion?.id,
    isSettled,
    committedText,
    onCommitTextAnswer,
  })

  const handleTextChange = useCallback(
    (value: string) => {
      if (!activeRun || !currentQuestion) return
      cancelAutoAdvance()
      handleTextInput(value)
    },
    [activeRun, currentQuestion, cancelAutoAdvance, handleTextInput],
  )

  draftSnapshotRef.current = { questionId: currentQuestion?.id, value: textDraft }
  actionsRef.current = { flush: flushTextAnswer, change: (value) => handleTextChange(value) }

  const textNonEmpty = textDraft.trim().length > 0
  const lastReportedRef = useRef<{ questionId: number | undefined; nonEmpty: boolean } | null>(null)
  useLayoutEffect(() => {
    const nextQuestionId = currentQuestion?.id
    const prev = lastReportedRef.current
    if (prev && prev.questionId === nextQuestionId && prev.nonEmpty === textNonEmpty) return
    lastReportedRef.current = { questionId: nextQuestionId, nonEmpty: textNonEmpty }
    onContentStateChange(nextQuestionId, textNonEmpty)
  }, [currentQuestion?.id, textNonEmpty, onContentStateChange])

  const draftContextValue = useMemo(
    () => ({
      textAnswer: isSettled ? committedText : textDraft,
      onChangeTextAnswer: handleTextChange,
      onBlurTextAnswer: flushTextAnswer,
    }),
    [isSettled, committedText, textDraft, handleTextChange, flushTextAnswer],
  )

  return <PracticeDraftProvider value={draftContextValue}>{children}</PracticeDraftProvider>
}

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
  restoreSnapshot?: PracticeReturnSnapshot | null
  onConsumeRestoreSnapshot?: () => void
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
  onOpenSettings?: (section?: SettingsSectionId, snapshot?: PracticeReturnSnapshot) => void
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
  restoreSnapshot = null,
  onConsumeRestoreSnapshot,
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
    initialSettledIdx: restoreSnapshot?.settledIdx,
    initialSettledOverviewCollapsed: restoreSnapshot?.settledOverviewCollapsed,
  })

  const reportTitleRef = useRef<HTMLHeadingElement | null>(null)
  const readingPaneRef = useRef<HTMLDivElement | null>(null)
  const questionFocusWithinRef = useRef(false)
  const summaryTriggerRef = useRef<HTMLElement | null>(null)
  const timerRef = useRef<PracticeTimerHandle | null>(null)
  const initialRestoreSnapshotRef = useRef(restoreSnapshot)
  const consumedRestoreSnapshotRef = useRef<PracticeReturnSnapshot | null>(null)
  const suppressRestoreQuestionScrollIdRef = useRef<number | null>(null)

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
    pendingMaxScore,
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
  const [caseExpandedOpen, setCaseExpandedOpen] = useState(false)
  const autoAdvanceBlockedRef = useRef(false)
  autoAdvanceBlockedRef.current = caseLightboxOpen || caseDrawerOpen || caseExpandedOpen

  const { autoAdvancePending, cancelAutoAdvance, scheduleAutoAdvance } = usePracticeAutoAdvance({
    autoAdvanceOnCorrect,
    navigationContextRef,
    goToIndexRef,
    isBlockedRef: autoAdvanceBlockedRef,
  })
  cancelAutoAdvanceRef.current = cancelAutoAdvance

  useEffect(() => {
    if (autoAdvanceBlockedRef.current) cancelAutoAdvance()
  }, [caseLightboxOpen, caseDrawerOpen, caseExpandedOpen, cancelAutoAdvance])

  useEffect(() => {
    setCaseExpandedOpen(false)
  }, [activeCaseMaterial?.id])

  const currentQuestionCanonicalId = isSettled
    ? (currentSettledItem?.canonicalId ?? currentQuestion?.canonicalId)
    : currentQuestion?.canonicalId
  const canonicalQuestionNote =
    currentQuestionCanonicalId !== undefined
      ? progress.questionNotes[String(currentQuestionCanonicalId)]?.text
      : undefined
  // Active drafts store only the current run's note; legacy snapshots may still
  // contain the full canonical note, so load just this round's section.
  const currentRunNoteForEditor = !isSettled
    ? extractCurrentRunNote(committedNote, canonicalQuestionNote)
    : committedNote

  const noteDraftStateRef = useRef<PracticeDraftSnapshot>({
    questionId: currentQuestion?.id,
    value: currentRunNoteForEditor,
  })
  const textDraftStateRef = useRef<PracticeDraftSnapshot>({
    questionId: currentQuestion?.id,
    value: currentTextAnswer,
  })
  const noteActionsRef = useRef<PracticeDraftActions>({ flush: () => {}, change: () => {} })
  const textActionsRef = useRef<PracticeDraftActions>({ flush: () => {}, change: () => {} })
  const currentQuestionIdRef = useRef<number | undefined>(currentQuestion?.id)
  currentQuestionIdRef.current = currentQuestion?.id
  const noteFallbackRef = useRef(currentRunNoteForEditor)
  noteFallbackRef.current = currentRunNoteForEditor
  const textFallbackRef = useRef(currentTextAnswer)
  textFallbackRef.current = currentTextAnswer

  const getNoteDraft = useCallback(
    () =>
      noteDraftStateRef.current.questionId === currentQuestionIdRef.current
        ? noteDraftStateRef.current.value
        : noteFallbackRef.current,
    [],
  )
  const getTextAnswerDraft = useCallback(
    () =>
      textDraftStateRef.current.questionId === currentQuestionIdRef.current
        ? textDraftStateRef.current.value
        : textFallbackRef.current,
    [],
  )
  const flushNote = useCallback(() => noteActionsRef.current.flush(), [])
  const flushTextAnswer = useCallback(() => textActionsRef.current.flush(), [])
  const handleNoteChange = useCallback(
    (value: string, immediate = false) => noteActionsRef.current.change(value, immediate),
    [],
  )

  const [noteContentState, setNoteContentState] = useState<{ questionId?: number; hasContent: boolean }>(() => ({
    questionId: currentQuestion?.id,
    hasContent: Boolean(currentRunNoteForEditor.trim()),
  }))
  const [pendingTextState, setPendingTextState] = useState<{ questionId?: number; nonEmpty: boolean }>(() => ({
    questionId: currentQuestion?.id,
    nonEmpty: Boolean(currentTextAnswer.trim()),
  }))
  const handleNoteContentStateChange = useCallback((questionId: number | undefined, hasContent: boolean) => {
    setNoteContentState((prev) =>
      prev.questionId === questionId && prev.hasContent === hasContent ? prev : { questionId, hasContent },
    )
  }, [])
  const handlePendingTextStateChange = useCallback((questionId: number | undefined, nonEmpty: boolean) => {
    setPendingTextState((prev) =>
      prev.questionId === questionId && prev.nonEmpty === nonEmpty ? prev : { questionId, nonEmpty },
    )
  }, [])

  const noteHasContentForCurrent =
    noteContentState.questionId === currentQuestion?.id
      ? noteContentState.hasContent
      : Boolean(currentRunNoteForEditor.trim())
  const pendingTextNonEmptyForCurrent =
    pendingTextState.questionId === currentQuestion?.id ? pendingTextState.nonEmpty : Boolean(currentTextAnswer.trim())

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

  const answerTextByQid = new Map<number, string>()
  const liveTextAnswer = getTextAnswerDraft()
  for (const q of questions) {
    let answer = isSettled ? settledByQid.get(q.id)?.textAnswer : activeRun?.drafts[q.id]?.textAnswer
    if (!isSettled && currentQuestion && q.id === currentQuestion.id) {
      answer = liveTextAnswer
    }
    answerTextByQid.set(q.id, answer ?? '')
  }

  const aiGradingQuestions = selectPracticeAiGradingQuestions({
    isSettled,
    questions,
    ...(settledRun ? { settledRun } : {}),
    answerTextByQid,
  })
  // AI grading/import is only meaningful once at least one subjective answer has actual text.
  const hasAnsweredSubjective = aiGradingQuestions.length > 0

  const gridNoteDraft = gridFilter === 'notes' && noteHasContentForCurrent ? '1' : ''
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
  useEffect(() => {
    if (gridFilter !== 'all' && filteredIndices.length === 0) setGridFilter('all')
  }, [filteredIndices.length, gridFilter, setGridFilter])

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

  const settledRunId = settledRun?.id
  useEffect(() => {
    if (!settledRunId) return
    const frame = requestAnimationFrame(() => reportTitleRef.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [settledRunId])

  const settledIdxRef = useRef(settledIdx)
  settledIdxRef.current = settledIdx
  const settledOverviewCollapsedRef = useRef(settledOverviewCollapsed)
  settledOverviewCollapsedRef.current = settledOverviewCollapsed
  const currentIndexRef = useRef(currentIndex)
  currentIndexRef.current = currentIndex
  const questionsRef = useRef(questions)
  questionsRef.current = questions
  const activeRunRef = useRef(activeRun)
  activeRunRef.current = activeRun
  const onChangeIndexRef = useRef(onChangeIndex)
  onChangeIndexRef.current = onChangeIndex
  const consumeRestoreSnapshotRef = useRef(onConsumeRestoreSnapshot)
  consumeRestoreSnapshotRef.current = onConsumeRestoreSnapshot

  // Restore question index, overview collapse state, and scroll position after returning from Settings.
  useEffect(() => {
    if (!restoreSnapshot || consumedRestoreSnapshotRef.current === restoreSnapshot) return
    consumedRestoreSnapshotRef.current = restoreSnapshot
    const restoreQuestions = questionsRef.current
    const maxIdx = Math.max(0, restoreQuestions.length - 1)
    let changedQuestionIndex = false
    let restoredQuestionId = restoreQuestions[currentIndexRef.current]?.id
    if (isSettled) {
      const rawIdx = restoreSnapshot.settledIdx
      if (typeof rawIdx === 'number' && Number.isFinite(rawIdx)) {
        const nextIdx = Math.max(0, Math.min(maxIdx, Math.floor(rawIdx)))
        if (nextIdx !== settledIdxRef.current) {
          restoredQuestionId = restoreQuestions[nextIdx]?.id ?? restoredQuestionId
          changedQuestionIndex = true
          setSettledIdx(nextIdx)
        }
      }
      if (typeof restoreSnapshot.settledOverviewCollapsed === 'boolean') {
        if (restoreSnapshot.settledOverviewCollapsed !== settledOverviewCollapsedRef.current) {
          changedQuestionIndex = true
          setSettledOverviewCollapsed(restoreSnapshot.settledOverviewCollapsed)
        }
      }
    } else {
      const currentActiveRun = activeRunRef.current
      const rawIdx = restoreSnapshot.currentIndex
      if (currentActiveRun && typeof rawIdx === 'number' && Number.isFinite(rawIdx)) {
        const nextIdx = Math.max(0, Math.min(maxIdx, Math.floor(rawIdx)))
        if (nextIdx !== currentIndexRef.current) {
          const targetQuestion = restoreQuestions[nextIdx]
          if (targetQuestion) {
            const runIndex = currentActiveRun.questionIds.indexOf(targetQuestion.id)
            if (runIndex >= 0) {
              restoredQuestionId = targetQuestion.id
              changedQuestionIndex = true
              onChangeIndexRef.current(currentActiveRun.id, runIndex)
            }
          }
        }
      }
    }
    if (changedQuestionIndex && restoredQuestionId !== undefined) {
      // The restore frame below sets the exact saved scroll position; avoid a competing question scroll.
      suppressRestoreQuestionScrollIdRef.current = restoredQuestionId
    }
    const frame = requestAnimationFrame(() => {
      const pane = readingPaneRef.current
      const paneTop = restoreSnapshot.readingPaneScrollTop ?? 0
      if (pane) {
        if (typeof pane.scrollTo === 'function') pane.scrollTo({ top: paneTop, behavior: 'auto' })
        else pane.scrollTop = paneTop
      }
      const windowTop = restoreSnapshot.windowScrollY ?? 0
      if (typeof window.scrollTo === 'function') window.scrollTo({ top: windowTop, behavior: 'auto' })
      consumeRestoreSnapshotRef.current?.()
    })
    return () => cancelAnimationFrame(frame)
  }, [restoreSnapshot, isSettled, setSettledIdx, setSettledOverviewCollapsed])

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
  const prevQuestionIdRef = useRef<number | undefined>(currentQuestion?.id)
  const firstQuestionScrollEffectRef = useRef(true)

  // Cancel pending auto-advance and keep the new question in view. Settled desktop review follows
  // explicit question navigation to the question card, while the initial overview stays at the top.
  useEffect(() => {
    cancelAutoAdvance()
    const currentCaseId = activeCaseMaterial?.id
    const sameMobileCase = !isDesktop && Boolean(currentCaseId) && prevCaseIdRef.current === currentCaseId
    const questionChanged = prevQuestionIdRef.current !== currentQuestion?.id
    const suppressRestoreScroll = suppressRestoreQuestionScrollIdRef.current === currentQuestion?.id
    suppressRestoreQuestionScrollIdRef.current = null
    const isFirstEffect = firstQuestionScrollEffectRef.current
    firstQuestionScrollEffectRef.current = false
    const restoreQuestionFocus = questionFocusWithinRef.current
    prevCaseIdRef.current = currentCaseId
    prevQuestionIdRef.current = currentQuestion?.id
    const frame = requestAnimationFrame(() => {
      if (suppressRestoreScroll || (isFirstEffect && initialRestoreSnapshotRef.current)) {
        if (restoreQuestionFocus && !isSettled) {
          const questionEl = readingPaneRef.current?.querySelector<HTMLElement>('.questionCard')
          questionEl?.focus({ preventScroll: true })
        }
        return
      }
      const questionEl = readingPaneRef.current?.querySelector<HTMLElement>('.questionCard') ?? null
      const shouldRevealSettledQuestion =
        isSettled && shouldScrollSettledQuestionIntoView({ isDesktop, questionChanged, settledOverviewCollapsed })
      if (shouldRevealSettledQuestion || (!isSettled && sameMobileCase)) {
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
    if (!changed) return
    const frame = requestAnimationFrame(() => {
      const resultEl = readingPaneRef.current?.querySelector<HTMLElement>('.resultPanel .resultVerdict')
      if (resultEl) {
        resultEl.focus({ preventScroll: true })
        return
      }
      if (!questionFocusWithinRef.current) return
      const questionEl = readingPaneRef.current?.querySelector<HTMLElement>('.questionCard')
      questionEl?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [isRevealed])

  const handleOpenSettingsWithSnapshot = useCallback(
    (section?: SettingsSectionId) => {
      const pane = readingPaneRef.current
      onOpenSettings?.(section, {
        settledIdx,
        currentIndex,
        settledOverviewCollapsed,
        windowScrollY:
          typeof window !== 'undefined' && typeof window.scrollY === 'number' ? Math.max(0, window.scrollY) : 0,
        readingPaneScrollTop: pane?.scrollTop ?? 0,
      })
    },
    [onOpenSettings, settledIdx, currentIndex, settledOverviewCollapsed],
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
    noteDraft: getNoteDraft(),
    textAnswerDraft: getTextAnswerDraft(),
    getNoteDraft,
    getTextAnswerDraft,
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
    onOpenSettings: onOpenSettings ? handleOpenSettingsWithSnapshot : undefined,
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
    onResetGridFilter: () => setGridFilter('all'),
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

  const { buildGradingPrompt, buildSingleAiPrompt, getSingleAiPromptImageSources } = usePracticePromptActions({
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
    noteDraft: getNoteDraft(),
    textAnswerDraft: getTextAnswerDraft(),
    flushNote,
  })
  const promptActionsRef = useRef({ buildGradingPrompt, buildSingleAiPrompt, getSingleAiPromptImageSources })
  promptActionsRef.current = { buildGradingPrompt, buildSingleAiPrompt, getSingleAiPromptImageSources }
  const stableBuildGradingPrompt = useCallback(() => promptActionsRef.current.buildGradingPrompt(), [])
  const stableBuildSingleAiPrompt = useCallback(
    (mode: Parameters<typeof buildSingleAiPrompt>[0]) => promptActionsRef.current.buildSingleAiPrompt(mode),
    [],
  )
  const stableGetSingleAiPromptImageSources = useCallback(
    () => promptActionsRef.current.getSingleAiPromptImageSources(),
    [],
  )
  const handleToggleSettledOverview = useCallback(
    () => setSettledOverviewCollapsed((collapsed) => !collapsed),
    [setSettledOverviewCollapsed],
  )
  const handleQuestionFocusWithinChange = useCallback((inside: boolean) => {
    questionFocusWithinRef.current = inside
  }, [])
  const handleCommitActiveNote = useCallback(
    (rId: string, qId: number, note: string) => onUpdateDraft(rId, qId, { note }),
    [onUpdateDraft],
  )
  const handleCloseAiImport = useCallback(() => setAiImportState({ open: false, triggerEl: null }), [setAiImportState])
  const handleApplyAiGradesFromOverlay = useCallback(
    (items: Parameters<typeof onApplyAiGrades>[1], opts: Parameters<typeof onApplyAiGrades>[3]) => {
      flushNote()
      flushTextAnswer()
      onApplyAiGrades(run.id, items, isSettled, opts)
    },
    [flushNote, flushTextAnswer, onApplyAiGrades, run.id, isSettled],
  )

  const resolvedSyncState: SyncVisualState =
    syncVisualState ?? (syncConnected ? (!isOnline ? 'offline' : 'synced') : 'disconnected')
  const syncMeta = useMemo(() => getSyncVisualMeta(resolvedSyncState), [resolvedSyncState])

  const hasPendingTextAnswerCount =
    !isSettled &&
    Boolean(currentQuestion) &&
    isSubjectiveQuestion(currentQuestion) &&
    !isDraftAnswered(currentQuestion, currentDraft) &&
    pendingTextNonEmptyForCurrent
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

  const practiceSessionContextValue = usePracticeSessionContextValue({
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
    selected: currentSelected,
    excluded: currentExcluded,
    flagged: currentFlagged,
    starred: currentStarred,
    effectiveCorrectOptionIds,
    effectiveAcceptedAnswerSets,
    resetTapToken,
    answeredCount: effectiveAnsweredCount,
    unansweredCount: effectiveUnansweredCount,
    pendingCount,
    pendingMaxScore,
    flaggedCount,
    wrongOrSkipCount,
    hasSubjectiveQuestions,
    progressAnswered: effectiveProgressAnswered,
    progressPct: effectiveProgressPct,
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
  })

  const practiceChromeContextValue = usePracticeChromeContextValue({
    gridFilter,
    drawerOpen,
    summaryOpen,
    summaryTriggerEl: summaryTriggerRef.current,
    summaryFallbackRestoreRef: summaryTriggerRef,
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
    hasToggleFlag: Boolean(onToggleFlag),
    hasToggleStar: Boolean(onToggleStar),
    hasToggleAutoAdvance: Boolean(onToggleAutoAdvance),
    hasToggleInstantCheck: Boolean(onToggleInstantCheckSingleChoice),
    canSyncNow: Boolean(onSyncNow),
  })

  const practiceActionsContextValue = usePracticeActionsContextValue({
    runId: run.id,
    activeRun,
    currentQuestion,
    currentIndex,
    questionsLength: questions.length,
    isSettled,
    sidePaneOpen,
    onExit: handleExitView,
    onUpdateRunTimer,
    onSyncNow,
    onFlushPracticeEdits: flushPracticeEdits,
    onToggleTheme,
    setSidePanePref,
    onCloseSidePane: handleCloseSidePane,
    onSubmitClick: handleSubmitClick,
    onQuickSubmit: handleQuickSubmit,
    onSwitchRunMode: handleSwitchRunMode,
    onNotify,
    onToggleFlag,
    onToggleStar,
    onToggleOption: handleToggleOption,
    onToggleExclude,
    onUpdateSubjectiveGrade,
    onOpenAiImport: handleOpenAiImport,
    onCheckCurrentInStudyMode: handleCheckCurrentInStudyMode,
    onToggleAutoAdvance,
    onToggleInstantCheckSingleChoice,
    onGoToIndex: goToIndex,
    onGoPrev: handleGoPrev,
    onGoNext: handleGoNext,
    onJumpNextPending: handleJumpNextPending,
    onScrollToSettledReport: handleScrollToSettledReport,
    cancelAutoAdvance,
    setOptionLightboxOpen,
    setGridFilter,
    setDrawerOpen,
    setSummaryOpen,
    onEditQuestionFromSummary: handleSummaryEdit,
    onConfirmSubmit: handleFinalSubmit,
  })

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
    <PracticeSessionProvider value={practiceSessionContextValue}>
      <PracticeChromeProvider value={practiceChromeContextValue}>
        <PracticeActionsProvider value={practiceActionsContextValue}>
          <PracticeDraftStateHost
            runId={run.id}
            isSettled={isSettled}
            currentQuestion={currentQuestion}
            activeRun={activeRun}
            committedText={currentTextAnswer}
            cancelAutoAdvance={cancelAutoAdvance}
            onCommitTextAnswer={commitTextAnswerImmediate}
            draftSnapshotRef={textDraftStateRef}
            actionsRef={textActionsRef}
            onContentStateChange={handlePendingTextStateChange}
          >
            <PracticeNoteStateHost
              runId={run.id}
              isSettled={isSettled}
              questions={questions}
              activeRun={activeRun}
              settledRun={settledRun}
              currentQuestion={currentQuestion}
              currentSettledItem={currentSettledItem}
              currentRunNoteForEditor={currentRunNoteForEditor}
              originalSettledNote={originalSettledNote}
              isRevealed={isRevealed}
              questionNotes={progress.questionNotes}
              saveState={saveState}
              cancelAutoAdvance={cancelAutoAdvance}
              onCommitActiveNote={handleCommitActiveNote}
              onCommitSettledReviewNote={onUpdateSettledReviewNote}
              onUpdateMistakeAnnotation={onUpdateMistakeAnnotation}
              draftSnapshotRef={noteDraftStateRef}
              actionsRef={noteActionsRef}
              onContentStateChange={handleNoteContentStateChange}
            >
              <div className="practiceShell" data-keyboard-open={keyboardOpen ? 'true' : 'false'}>
                <PracticeWorkspace
                  pack={pack}
                  stats={stats}
                  settledRun={settledRun}
                  currentScore={currentScore}
                  linkedKps={linkedKps}
                  autoAdvancePending={autoAdvancePending}
                  settledMixedCount={settledMixedCount}
                  hasAnsweredSubjective={hasAnsweredSubjective}
                  settledOverviewCollapsed={settledOverviewCollapsed}
                  onToggleSettledOverview={handleToggleSettledOverview}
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
                  onCaseExpandedChange={setCaseExpandedOpen}
                  onQuestionFocusWithinChange={handleQuestionFocusWithinChange}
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
                  onCloseAiImport={handleCloseAiImport}
                  onApplyAiGrades={handleApplyAiGradesFromOverlay}
                  onBuildGradingPrompt={stableBuildGradingPrompt}
                  buildSingleAiPrompt={stableBuildSingleAiPrompt}
                  getSingleAiPromptImageSources={stableGetSingleAiPromptImageSources}
                  onCloseAiAssistant={handleCloseAiAssistant}
                  onOpenSettingsFromModal={onOpenSettings ? handleOpenSettingsFromModal : undefined}
                  onNotify={onNotify}
                />
              </div>
            </PracticeNoteStateHost>
          </PracticeDraftStateHost>
        </PracticeActionsProvider>
      </PracticeChromeProvider>
    </PracticeSessionProvider>
  )
}
