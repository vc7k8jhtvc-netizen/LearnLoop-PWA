import { useCallback, useEffect, useMemo, useRef, type MutableRef } from 'preact/hooks'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  KnowledgePoint,
  LocalSettings,
  ResolvedTheme,
  SettledRun,
  SubjectPack,
  SyncVisualState,
  SyncableProgress,
} from '../types'
import { isDraftAnswered, isSubjectiveQuestion, scoreQuestion } from '../lib/scoring'
import { getSyncVisualMeta } from '../lib/syncVisual'
import { useDebouncedNote } from '../hooks/useDebouncedNote'
import { useDebouncedTextAnswer } from '../hooks/useDebouncedTextAnswer'
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe'
import { usePracticeShortcuts } from '../hooks/usePracticeShortcuts'
import type { SettingsSectionId } from '../hooks/useHashRoute'
import { isPristineActiveRun } from '../hooks/progress/activeRunMutations'
import { usePracticeSessionActions } from '../hooks/progress/usePracticeSessionActions'
import type { ProgressSaveState } from '../hooks/useProgressPersistence'
import type { StartRunOptions } from '../hooks/useProgressActions'
import type { LectureOpenRequest } from './LectureDrawer'
import { PracticeNoteProvider, PracticeProvider, type PracticeNoteContextValue } from './practice/PracticeContext'
import { PracticeOverlays } from './practice/PracticeOverlays'
import { PracticeWorkspace } from './practice/PracticeWorkspace'
import { flushAllMistakeAnnotations } from './practice/MistakeAnnotationPanel'
import type { PracticeTimerHandle } from './practice/PracticeTimerButton'
import type { AiAssistantMode, AiAssistantSessionSnapshot } from './practice/AiAssistantModal'
import { computeFilteredQuestionIndices, resolveSteppedQuestionIndex } from './practice/QuestionGridPanel'
import { usePracticeAutoAdvance } from './practice/usePracticeAutoAdvance'
import { usePracticeContextValue } from './practice/usePracticeContextValue'
import { usePracticeDerivedState } from './practice/usePracticeDerivedState'
import { usePracticePromptActions } from './practice/usePracticePromptActions'
import { usePracticeUiState } from './practice/usePracticeUiState'
import {
  scrollPracticePaneToTop,
  scrollPracticeQuestionIntoView,
  useIsDesktop,
  useSoftKeyboardOpen,
} from './practice/usePracticeOverlays'
import '../styles/shared-content.css'
import '../styles/practice.css'

const AI_SESSION_CACHE_MAX = 20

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
  const summaryTriggerRef = useRef<HTMLElement | null>(null)
  const summaryEditTimerRef = useRef<number | null>(null)
  const timerRef = useRef<PracticeTimerHandle | null>(null)
  const aiSessionCacheRef = useRef(new Map<string, AiAssistantSessionSnapshot>())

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
    aiGradingQuestions,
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

  const filteredIndices = useMemo(
    () =>
      computeFilteredQuestionIndices({
        questions,
        currentQuestionId: currentQuestion?.id,
        noteDraft,
        gridFilter,
        activeRun,
        settledByQid,
      }),
    [questions, currentQuestion?.id, noteDraft, gridFilter, activeRun, settledByQid],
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

  const noteCount = useMemo(() => {
    if (settledRun) return settledRun.items.filter((item) => item.note.trim().length > 0).length
    if (!activeRun) return 0
    return questions.reduce((count, q) => {
      const note = q.id === currentQuestion?.id ? noteDraft : (activeRun.drafts[q.id]?.note ?? '')
      return note.trim().length > 0 ? count + 1 : count
    }, 0)
  }, [settledRun, activeRun, questions, currentQuestion?.id, noteDraft])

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
    prevCaseIdRef.current = currentCaseId
    const frame = requestAnimationFrame(() => {
      if ((isSettled && !isDesktop && settledOverviewCollapsed) || (!isSettled && sameMobileCase)) {
        const questionEl = readingPaneRef.current?.querySelector<HTMLElement>('.questionCard') ?? null
        scrollPracticeQuestionIntoView(readingPaneRef.current, questionEl)
        if (isSettled) questionEl?.focus({ preventScroll: true })
        return
      }
      scrollPracticePaneToTop(readingPaneRef.current)
    })
    return () => cancelAnimationFrame(frame)
  }, [currentQuestion?.id, activeCaseMaterial?.id, cancelAutoAdvance, isDesktop, isSettled, settledOverviewCollapsed])

  useEffect(() => {
    return () => {
      if (summaryEditTimerRef.current !== null) {
        window.clearTimeout(summaryEditTimerRef.current)
        summaryEditTimerRef.current = null
      }
    }
  }, [])

  function goToIndex(idx: number) {
    cancelAutoAdvance()
    flushNote()
    flushTextAnswer()
    if (questions.length === 0) return
    const clamped = Math.max(0, Math.min(questions.length - 1, idx))
    if (clamped !== currentIndexRef.current) {
      setQuestionTransitionDir(clamped > currentIndexRef.current ? 'next' : 'prev')
    }
    if (isSettled) {
      if (!isDesktop) setSettledOverviewCollapsed(true)
      setSettledIdx(clamped)
    } else if (activeRun) {
      onChangeIndex(activeRun.id, activeRun.questionIds.indexOf(questions[clamped].id))
    }
  }

  function handleGoPrev() {
    if (prevSteppedIndex !== null) {
      goToIndex(prevSteppedIndex)
    }
  }

  function handleGoNext() {
    if (nextSteppedIndex !== null) {
      goToIndex(nextSteppedIndex)
    }
  }

  goToIndexRef.current = goToIndex
  const currentIndexRef = useRef(currentIndex)
  currentIndexRef.current = currentIndex
  const goPrevRef = useRef(handleGoPrev)
  goPrevRef.current = handleGoPrev
  const goNextRef = useRef(handleGoNext)
  goNextRef.current = handleGoNext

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

  function flushPracticeEdits() {
    flushNote()
    flushTextAnswer()
    flushAllMistakeAnnotations()
    if (!isSettled && activeRun) {
      const latestMs = timerRef.current?.flush()
      if (latestMs !== undefined) {
        onUpdateRunTimer?.(activeRun.id, { elapsedMs: latestMs })
      }
    }
  }

  function handleExitView() {
    cancelAutoAdvance()
    flushPracticeEdits()
    const latestRun = !isSettled && activeRun ? progressRef.current.activeRuns[activeRun.id] : undefined
    if (latestRun && isPristineActiveRun(latestRun) && !noteDraft.trim() && !textAnswerDraft.trim()) {
      onAbandonPristineRun?.(latestRun.id)
    }
    onExit()
  }

  const hasCurrentQuestion = Boolean(currentQuestion)
  const handleNoteChange = useCallback(
    (value: string, immediate = false) => {
      if (!hasCurrentQuestion) return
      cancelAutoAdvance()
      commitDebouncedNoteInput(value, immediate)
    },
    [hasCurrentQuestion, cancelAutoAdvance, commitDebouncedNoteInput],
  )

  function revealStudyObjectiveQuestion(selectedIds: string[]) {
    if (!activeRun || !currentQuestion) return
    flushNote()
    flushTextAnswer()
    const checkRes = scoreQuestion(currentQuestion, selectedIds)
    onUpdateDraft(activeRun.id, currentQuestion.id, { revealed: true })
    cancelAutoAdvance()
    if (autoAdvanceOnCorrect && checkRes.outcome === 'correct' && nextSteppedIndex !== null) {
      scheduleAutoAdvance(nextSteppedIndex, navigationContext)
    }
  }

  const handleToggleOption = useCallback(
    (rId: string, qId: number, qType: typeof currentQuestion.type, optionId: string) => {
      const tap = onToggleOption(rId, qId, qType, optionId)
      if (
        activeRun?.mode === 'study' &&
        instantCheckSingleChoice &&
        qType === 'single_choice' &&
        !isRevealed &&
        !currentSelected.includes(optionId)
      ) {
        revealStudyObjectiveQuestion([optionId])
      }
      return tap
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      onToggleOption,
      activeRun?.mode,
      instantCheckSingleChoice,
      isRevealed,
      currentSelected,
      currentQuestion,
      nextSteppedIndex,
      autoAdvanceOnCorrect,
      navigationContext,
    ],
  )

  function handleCheckCurrentInStudyMode() {
    if (!activeRun || !currentQuestion) return
    if (isSubjectiveQuestion(currentQuestion)) {
      flushNote()
      flushTextAnswer()
      onUpdateDraft(activeRun.id, currentQuestion.id, { revealed: true })
      cancelAutoAdvance()
      return
    }
    if (currentSelected.length === 0) {
      onNotify('请先选择一个答案再核对', 'info')
      return
    }
    revealStudyObjectiveQuestion(currentSelected)
  }

  function handleSubmitClick(e?: Event) {
    if (!activeRun) return
    cancelAutoAdvance()
    flushNote()
    flushTextAnswer()
    const latestMs = timerRef.current?.flush()
    if (latestMs !== undefined) {
      onUpdateRunTimer?.(activeRun.id, { elapsedMs: latestMs })
    }
    summaryTriggerRef.current =
      (e?.currentTarget as HTMLElement | null) ?? (document.activeElement as HTMLElement | null)
    setDrawerOpen(false)
    setSummaryOpen(true)
  }

  function handleFinalSubmit() {
    if (!activeRun) return
    cancelAutoAdvance()
    flushNote()
    flushTextAnswer()
    const finalMs = timerRef.current?.flush()
    setSummaryOpen(false)
    onSubmitRun(activeRun.id, finalMs)
    setSettledIdx(0)
  }

  function handleQuickSubmit() {
    handleFinalSubmit()
  }

  const canSwitchRunMode = Boolean(!isSettled && activeRun && activeRun.scopeKind !== 'mock')
  function handleSwitchRunMode(mode: 'exam' | 'study') {
    if (!canSwitchRunMode || !activeRun || activeRun.mode === mode) return
    cancelAutoAdvance()
    onChangeRunMode(activeRun.id, mode)
    onNotify(mode === 'study' ? '已切换为「逐题看」模式' : '已切换为「模考」模式', 'info')
  }

  function handleSummaryEdit(index: number) {
    setSummaryOpen(false)
    if (summaryEditTimerRef.current !== null) {
      window.clearTimeout(summaryEditTimerRef.current)
    }
    summaryEditTimerRef.current = window.setTimeout(() => {
      summaryEditTimerRef.current = null
      goToIndexRef.current(index)
      scrollPracticePaneToTop(readingPaneRef.current)
    }, 0)
  }

  function handleJumpToFirstPending() {
    if (!settledRun) return
    const idx = questions.findIndex((q) => settledByQid.get(q.id)?.gradingStatus === 'pending')
    if (idx >= 0) {
      goToIndex(idx)
    }
  }

  function handleJumpNextPending() {
    const isPendingAt = (qIdx: number): boolean => {
      const q = questions[qIdx]
      if (!q) return false
      if (isSettled) return settledByQid.get(q.id)?.gradingStatus === 'pending'
      if (!isSubjectiveQuestion(q)) return false
      const draft = activeRun?.drafts[q.id]
      return Boolean(draft?.revealed && draft.gradingStatus !== 'self' && draft.gradingStatus !== 'ai_assisted')
    }
    for (let offset = 1; offset < questions.length; offset += 1) {
      const idx = (currentIndex + offset) % questions.length
      if (isPendingAt(idx)) {
        goToIndex(idx)
        return
      }
    }
  }

  function handleScrollToSettledReport() {
    setSettledOverviewCollapsed(false)
    requestAnimationFrame(() => {
      scrollPracticePaneToTop(readingPaneRef.current)
      reportTitleRef.current?.focus({ preventScroll: true })
    })
  }

  const jumpToFirstPendingRef = useRef(handleJumpToFirstPending)
  jumpToFirstPendingRef.current = handleJumpToFirstPending
  useEffect(() => {
    if (!initialJumpToPending || !settledRun) return
    jumpToFirstPendingRef.current()
    onConsumeInitialJumpToPending?.()
  }, [initialJumpToPending, settledRun, onConsumeInitialJumpToPending])

  function handleOpenAiImport(triggerEl: HTMLElement | null, opts?: { autoStart?: boolean }) {
    cancelAutoAdvance()
    flushNote()
    flushTextAnswer()
    setAiImportState({ open: true, triggerEl, autoStart: Boolean(opts?.autoStart) })
  }

  function handleOpenAiAssistant(mode: AiAssistantMode, triggerEl: HTMLElement | null) {
    cancelAutoAdvance()
    flushNote()
    flushTextAnswer()
    setAiAssistantMounted(true)
    setAiAssistantState({ open: true, mode, triggerEl })
  }

  function handleCloseAiAssistant() {
    setAiAssistantState({ open: false, mode: 'explain', triggerEl: null })
  }

  const handleAiSessionChange = useCallback((key: string, snapshot: AiAssistantSessionSnapshot) => {
    const cache = aiSessionCacheRef.current
    cache.delete(key)
    cache.set(key, snapshot)
    while (cache.size > AI_SESSION_CACHE_MAX) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined) break
      cache.delete(oldestKey)
    }
  }, [])

  const handleAppendAiReplyToNote = useCallback(
    (text: string) => {
      const trimmed = text.trim()
      if (!trimmed) return
      const block = `【AI 笔记】\n${trimmed}`
      const combined = noteDraft.trim() ? `${noteDraft}\n\n${block}` : block
      handleNoteChange(combined.slice(0, 12000), true)
      onNotify('已追加到本题笔记', 'success')
    },
    [noteDraft, handleNoteChange, onNotify],
  )

  function handleOpenSettingsFromModal() {
    cancelAutoAdvance()
    flushPracticeEdits()
    setAiImportState({ open: false, triggerEl: null })
    setAiAssistantState({ open: false, mode: 'explain', triggerEl: null })
    onOpenSettings?.('ai')
  }

  function handleStartKpPractice(kp: KnowledgePoint, mode: 'all' | 'unseen' | 'wrong') {
    if (!onStartRun) return
    cancelAutoAdvance()
    flushNote()
    flushTextAnswer()
    if (!isSettled && activeRun) {
      const latestMs = timerRef.current?.flush()
      if (latestMs !== undefined) {
        onUpdateRunTimer?.(activeRun.id, { elapsedMs: latestMs })
      }
    }
    const qs = pack.questions.filter((q) => {
      if (q.isolated || !q.kpIds.includes(kp.id)) return false
      const st = stats.get(q.canonicalId)
      if (mode === 'unseen') return !st || st.attemptCount === 0
      if (mode === 'wrong') return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      return true
    })
    if (qs.length === 0) {
      onNotify('当前筛选条件下该知识点没有题目', 'error')
      return
    }
    const suffix = mode === 'unseen' ? '（未做）' : mode === 'wrong' ? '（错题）' : ''
    onStartRun({
      subjectCode: pack.subject.code,
      title: `${kp.title}${suffix}`,
      subtitle: `${pack.subject.shortName} · 讲义专项 · ${qs.length} 题`,
      scopeKind: 'kp',
      questionIds: qs.map((q) => q.id),
    })
  }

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
          />

          <PracticeOverlays
            runId={run.id}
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
