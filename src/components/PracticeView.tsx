import { lazy, Suspense } from 'preact/compat'
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRef } from 'preact/hooks'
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
import { usePracticeSessionActions } from '../hooks/progress/usePracticeSessionActions'
import type { ProgressSaveState } from '../hooks/useProgressPersistence'
import type { StartRunOptions } from '../hooks/useProgressActions'
import type { LectureOpenRequest } from './LectureDrawer'
import {
  PracticeNoteProvider,
  PracticeProvider,
  type PracticeContextValue,
  type PracticeNoteContextValue,
} from './practice/PracticeContext'
import { PracticeHeaderBar } from './practice/PracticeHeaderBar'
import { PracticeMobileDockAndDrawer } from './practice/PracticeMobileDockAndDrawer'
import { flushAllMistakeAnnotations } from './practice/MistakeAnnotationPanel'
import { PracticeNoteEditor } from './practice/PracticeNoteEditor'
import { PracticeSidePane } from './practice/PracticeSidePane'
import type { PracticeTimerHandle } from './practice/PracticeTimerButton'
import type { GridFilter } from './practice/QuestionGridPanel'
import { QuestionReadingCard } from './practice/QuestionReadingCard'
import { ResultExplanationPanel } from './practice/ResultExplanationPanel'
import { SettledOverviewCard } from './practice/SettledOverviewCard'
import { SubmitSummaryModal } from './practice/SubmitSummaryModal'
import {
  buildPracticeReviewPromptText,
  copyPracticeReviewScope,
  type PracticeReviewCopyContext,
} from './practice/practiceReviewCopy'
import type { AiAssistantMode } from './practice/AiAssistantModal'
import type { PracticeReviewScope } from './practice/practiceReviewHelper'
import { usePracticeAutoAdvance } from './practice/usePracticeAutoAdvance'
import { usePracticeDerivedState } from './practice/usePracticeDerivedState'
import {
  scrollPracticePaneToTop,
  scrollPracticeQuestionIntoView,
  useIsDesktop,
  useSoftKeyboardOpen,
} from './practice/usePracticeOverlays'
import '../styles/shared-content.css'
import '../styles/practice.css'

const CaseMaterialPane = lazy(() =>
  import('./practice/CaseMaterialPane').then((m) => ({ default: m.CaseMaterialPane })),
)
const AiGradeImportModal = lazy(() =>
  import('./practice/AiGradeImportModal').then((m) => ({ default: m.AiGradeImportModal })),
)
const AiAssistantModal = lazy(() =>
  import('./practice/AiAssistantModal').then((m) => ({ default: m.AiAssistantModal })),
)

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
  disableCharacterShortcuts?: boolean
  lectureOpen?: boolean
  commitProgress: (
    updater: (prev: SyncableProgress) => SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ) => void
  setCurrentSubjectCode: (code: string) => void
  onNavigateToPractice: (runId: string, settled: boolean) => void
  onToggleAutoAdvance?: () => void
  onSyncNow?: () => void
  onToggleTheme: () => void
  onToggleStar?: (canonicalId: number) => void
  onStartRun?: (opts: StartRunOptions) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onOpenSettings?: () => void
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
  disableCharacterShortcuts = false,
  lectureOpen = false,
  commitProgress,
  setCurrentSubjectCode,
  onNavigateToPractice,
  onToggleAutoAdvance,
  onSyncNow,
  onToggleTheme,
  onToggleStar,
  onStartRun,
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
  const [settledIdx, setSettledIdx] = useState(0)
  const [settledOverviewCollapsed, setSettledOverviewCollapsed] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [caseDrawerOpen, setCaseDrawerOpen] = useState(false)
  const [caseLightboxOpen, setCaseLightboxOpen] = useState(false)
  const [aiImportState, setAiImportState] = useState<{ open: boolean; triggerEl: HTMLElement | null }>({
    open: false,
    triggerEl: null,
  })
  const [aiAssistantState, setAiAssistantState] = useState<{
    open: boolean
    mode: AiAssistantMode
    triggerEl: HTMLElement | null
  }>({ open: false, mode: 'explain', triggerEl: null })
  const [sidePanePref, setSidePanePref] = useState<boolean | null>(null)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [gridFilter, setGridFilter] = useState<GridFilter>('all')
  const [optionLightboxOpen, setOptionLightboxOpen] = useState(false)
  const [resetTapToken, setResetTapToken] = useState(0)
  const [questionTransitionDir, setQuestionTransitionDir] = useState<'next' | 'prev' | null>(null)

  const isDesktop = useIsDesktop()
  const isWideDesktop = useIsDesktop('(min-width: 1200px)')
  const keyboardOpen = useSoftKeyboardOpen()

  const reportTitleRef = useRef<HTMLHeadingElement | null>(null)
  const readingPaneRef = useRef<HTMLDivElement | null>(null)
  const summaryTriggerRef = useRef<HTMLElement | null>(null)
  const summaryEditTimerRef = useRef<number | null>(null)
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
    wrongAndFlaggedCount,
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

  useEffect(() => {
    if (isDesktop && drawerOpen) setDrawerOpen(false)
  }, [drawerOpen, isDesktop])

  const settledRunId = settledRun?.id
  useEffect(() => {
    if (!settledRunId) return
    const frame = requestAnimationFrame(() => reportTitleRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [settledRunId])

  // Reset transient per-run UI state when switching runs or transitioning active -> settled
  useEffect(() => {
    cancelAutoAdvance()
    setSettledIdx(0)
    setSettledOverviewCollapsed(false)
    setGridFilter('all')
    setDrawerOpen(false)
    setSummaryOpen(false)
    setQuestionTransitionDir(null)
    setAiImportState({ open: false, triggerEl: null })
    setAiAssistantState({ open: false, mode: 'explain', triggerEl: null })
  }, [run.id, isSettled, cancelAutoAdvance])

  useEffect(() => {
    setSidePanePref(null)
  }, [run.id])

  const hasHigherModalOpen =
    drawerOpen ||
    caseDrawerOpen ||
    caseLightboxOpen ||
    aiImportState.open ||
    aiAssistantState.open ||
    summaryOpen ||
    optionLightboxOpen ||
    lectureOpen

  const handleCloseSidePane = useCallback(() => setSidePanePref(false), [])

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

  goToIndexRef.current = goToIndex
  const currentIndexRef = useRef(currentIndex)
  currentIndexRef.current = currentIndex
  const questionsLengthRef = useRef(questions.length)
  questionsLengthRef.current = questions.length

  useHorizontalSwipe({
    targetRef: readingPaneRef,
    enabled: Boolean(currentQuestion),
    blocked: hasHigherModalOpen,
    contextKey: navigationContext,
    onSwipeNext: () => {
      if (currentIndexRef.current < questionsLengthRef.current - 1) {
        goToIndexRef.current(currentIndexRef.current + 1)
      }
    },
    onSwipePrev: () => {
      if (currentIndexRef.current > 0) {
        goToIndexRef.current(currentIndexRef.current - 1)
      }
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
    flushNote()
    flushTextAnswer()
    const checkRes = scoreQuestion(currentQuestion, currentSelected)
    onUpdateDraft(activeRun.id, currentQuestion.id, { revealed: true })
    cancelAutoAdvance()
    if (autoAdvanceOnCorrect && checkRes.outcome === 'correct' && currentIndex < questions.length - 1) {
      scheduleAutoAdvance(currentIndex + 1, navigationContext)
    }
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

  function handleOpenAiImport(triggerEl: HTMLElement | null) {
    cancelAutoAdvance()
    flushNote()
    flushTextAnswer()
    setAiImportState({ open: true, triggerEl })
  }

  function handleOpenAiAssistant(mode: AiAssistantMode, triggerEl: HTMLElement | null) {
    cancelAutoAdvance()
    flushNote()
    flushTextAnswer()
    setAiAssistantState({ open: true, mode, triggerEl })
  }

  function handleCloseAiAssistant() {
    setAiAssistantState({ open: false, mode: 'explain', triggerEl: null })
  }

  function handleOpenSettingsFromModal() {
    cancelAutoAdvance()
    flushPracticeEdits()
    setAiImportState({ open: false, triggerEl: null })
    setAiAssistantState({ open: false, mode: 'explain', triggerEl: null })
    onOpenSettings?.()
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
      onToggleOption(activeRun.id, currentQuestion.id, currentQuestion.type, originalId)
    },
  })

  function createReviewCopyContext(): PracticeReviewCopyContext {
    return {
      pack,
      run,
      activeRun,
      settledRun,
      progress,
      stats,
      qById,
      kpById,
      questions,
      isSettled,
      currentIndex,
      currentQuestion,
      currentDraft,
      currentSettledItem,
      displayedOptions,
      currentSelected,
      currentScore,
      currentFlagged,
      noteDraft,
      cancelAutoAdvance,
      flushNote,
      onNotify,
    }
  }

  function copyReviewScope(scope: PracticeReviewScope, opts?: { useGradingPreset?: boolean }) {
    flushTextAnswer()
    void copyPracticeReviewScope(createReviewCopyContext(), scope, opts)
  }

  async function buildGradingPrompt(): Promise<string> {
    const built = await buildPracticeReviewPromptText(createReviewCopyContext(), 'subjective_grading', {
      useGradingPreset: true,
    })
    if (!built) throw new Error('当前没有可提交判分的主观题')
    return built.prompt
  }

  async function buildSingleAiPrompt(mode: AiAssistantMode): Promise<string> {
    const [{ collectPracticeReviewEntries }, { buildAiQuestionPrompt }] = await Promise.all([
      import('./practice/practiceReviewHelper'),
      import('../lib/aiPrompts'),
    ])
    const draftForPrompt =
      !isSettled && isSubjectiveQuestion(currentQuestion)
        ? currentDraft
          ? { ...currentDraft, textAnswer: textAnswerDraft }
          : {
              selected: currentSelected,
              excluded: currentExcluded,
              note: noteDraft,
              updatedAt: 0,
              textAnswer: textAnswerDraft,
            }
        : currentDraft
    const { entries } = collectPracticeReviewEntries({
      scope: 'single',
      currentQuestion,
      currentIndex,
      isSettled,
      currentDraft: draftForPrompt,
      currentSettledItem,
      settledRun,
      activeDrafts: activeRun?.drafts,
      questions,
      shuffleOptions: Boolean(run.shuffleOptions),
      displayedOptions,
      currentSelected,
      currentScore,
      currentFlagged,
      noteDraft,
      stats,
      qById,
    })
    const entry = entries[0]
    if (!entry) throw new Error('未能构建本题内容，请返回后重试')
    const caseMaterial = currentQuestion.caseId ? caseMaterialsById.get(currentQuestion.caseId) : undefined
    return buildAiQuestionPrompt({
      mode,
      subjectName: pack.subject.name,
      runTitle: run.title,
      entry,
      kpById,
      ...(caseMaterial ? { caseMaterial } : {}),
    })
  }

  const copyReviewScopeRef = useRef(copyReviewScope)
  copyReviewScopeRef.current = copyReviewScope
  const wrongOrSkipCountRef = useRef(wrongOrSkipCount)
  wrongOrSkipCountRef.current = wrongOrSkipCount
  const handleCopyWrongReview = useCallback(() => copyReviewScopeRef.current('wrong'), [])
  const handleCopySingleReview = useCallback(() => copyReviewScopeRef.current('single'), [])
  const handleCopyDockSettledReview = useCallback(
    () => copyReviewScopeRef.current(wrongOrSkipCountRef.current > 0 ? 'wrong' : 'single'),
    [],
  )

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

  const practiceContextValue: PracticeContextValue = useMemo(
    () => ({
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
      hasSidePaneIndicator,
      autoAdvanceOnCorrect,
      disableCharacterShortcuts,
      hasToggleFlag: Boolean(onToggleFlag),
      hasToggleStar: Boolean(onToggleStar),
      hasToggleAutoAdvance: Boolean(onToggleAutoAdvance),
      onExit: handleExitView,
      onUpdateRunTimer,
      onSyncNow,
      onFlushPracticeEdits: flushPracticeEdits,
      onToggleTheme,
      onToggleSidePane: () => setSidePanePref(!sidePaneOpen),
      onCloseSidePane: handleCloseSidePane,
      onSubmitClick: handleSubmitClick,
      onCopyWrongReview: handleCopyWrongReview,
      onCopySingleReview: handleCopySingleReview,
      onCopyDockSettledReview: handleCopyDockSettledReview,
      onNotify,
      onToggleFlag: () => {
        if (activeRun && currentQuestion) onToggleFlag?.(activeRun.id, currentQuestion.id)
      },
      onToggleStar: () => {
        if (currentQuestion) onToggleStar?.(currentQuestion.canonicalId)
      },
      onToggleOption: (optId) => {
        if (!activeRun || !currentQuestion || isSubjectiveQuestion(currentQuestion)) return
        return onToggleOption(activeRun.id, currentQuestion.id, currentQuestion.type, optId)
      },
      onToggleExclude: (optId, override) => {
        if (!activeRun || isSubjectiveQuestion(currentQuestion)) return
        onToggleExclude(activeRun.id, currentQuestion.id, optId, override)
      },
      onChangeTextAnswer: (value) => {
        if (!activeRun || !currentQuestion) return
        cancelAutoAdvance()
        commitDebouncedTextInput(value)
      },
      onBlurTextAnswer: flushTextAnswer,
      onUpdateSubjectiveGrade: (update) => {
        onUpdateSubjectiveGrade?.(run.id, currentQuestion.id, update, isSettled)
      },
      onOpenAiImport: handleOpenAiImport,
      onCheckCurrentInStudyMode: handleCheckCurrentInStudyMode,
      onToggleAutoAdvance,
      onGoToIndex: goToIndex,
      onCancelAutoAdvance: cancelAutoAdvance,
      onLightboxOpenChange: setOptionLightboxOpen,
      onChangeGridFilter: setGridFilter,
      onOpenDrawer: () => {
        cancelAutoAdvance()
        setDrawerOpen(true)
      },
      onCloseDrawer: () => setDrawerOpen(false),
      onCloseSummary: () => setSummaryOpen(false),
      onEditQuestionFromSummary: handleSummaryEdit,
      onConfirmSubmit: handleFinalSubmit,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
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
      theme,
      syncConnected,
      syncing,
      resolvedSyncState,
      syncMeta,
      isOnline,
      isDesktop,
      sidePaneOpen,
      isSidePaneOverlay,
      hasSidePaneIndicator,
      autoAdvanceOnCorrect,
      disableCharacterShortcuts,
      handleCopyWrongReview,
      handleCopySingleReview,
      handleCopyDockSettledReview,
      onToggleFlag,
      onToggleStar,
      onToggleAutoAdvance,
      onUpdateRunTimer,
      onSyncNow,
      onToggleTheme,
      onNotify,
      onToggleOption,
      onToggleExclude,
      onUpdateSubjectiveGrade,
    ],
  )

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

  const workspaceClass = [
    'practiceWorkspace',
    isDesktop && activeCaseMaterial ? 'withCasePane' : '',
    isDesktop && sidePaneOpen ? 'withSidePane' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <PracticeProvider value={practiceContextValue}>
      <PracticeNoteProvider value={practiceNoteContextValue}>
        <div className="practiceShell" data-keyboard-open={keyboardOpen ? 'true' : 'false'}>
          <PracticeHeaderBar />

          {/* Responsive Study Workspace */}
          <div className={workspaceClass}>
            {/* DESKTOP CASE BACKGROUND SPLIT PANE (>= 960px) */}
            {isDesktop && activeCaseMaterial && (
              <Suspense fallback={null}>
                <CaseMaterialPane
                  material={activeCaseMaterial}
                  isDesktop
                  onLightboxOpenChange={setCaseLightboxOpen}
                  onDrawerOpenChange={setCaseDrawerOpen}
                />
              </Suspense>
            )}

            {/* MAIN READING PANE: Overview, Mobile Case Bar, Question Card, Explanation */}
            <main ref={readingPaneRef} className="readingPane">
              {settledRun && (
                <SettledOverviewCard
                  titleRef={reportTitleRef}
                  settledRun={settledRun}
                  settledMixedCount={settledMixedCount}
                  wrongOrSkipCount={wrongOrSkipCount}
                  flaggedCount={flaggedCount}
                  wrongAndFlaggedCount={wrongAndFlaggedCount}
                  pendingCount={pendingCount}
                  hasSubjectiveQuestions={hasSubjectiveQuestions}
                  onJumpToFirstPending={pendingCount > 0 ? handleJumpToFirstPending : undefined}
                  onOpenAiImport={hasSubjectiveQuestions ? handleOpenAiImport : undefined}
                  onCopyReviewScope={(scope) => copyReviewScope(scope)}
                  onRetestWrongFromRun={onRetestWrongFromRun}
                  collapsed={settledOverviewCollapsed}
                  onToggleCollapsed={() => setSettledOverviewCollapsed((collapsed) => !collapsed)}
                />
              )}

              {!isDesktop && activeCaseMaterial && (
                <Suspense fallback={null}>
                  <CaseMaterialPane
                    material={activeCaseMaterial}
                    isDesktop={false}
                    onLightboxOpenChange={setCaseLightboxOpen}
                    onDrawerOpenChange={setCaseDrawerOpen}
                  />
                </Suspense>
              )}

              <QuestionReadingCard />

              {isRevealed && currentScore && (
                <ResultExplanationPanel
                  pack={pack}
                  stats={stats}
                  currentQuestion={currentQuestion}
                  currentDraft={currentDraft}
                  currentSettledItem={currentSettledItem}
                  isSettled={isSettled}
                  shuffleOptions={Boolean(run.shuffleOptions)}
                  displayedOptions={displayedOptions}
                  effectiveCorrectOptionIds={effectiveCorrectOptionIds}
                  effectiveAcceptedAnswerSets={effectiveAcceptedAnswerSets}
                  currentSelected={currentSelected}
                  currentScore={currentScore}
                  linkedKps={linkedKps}
                  autoAdvancePending={autoAdvancePending}
                  onCancelAutoAdvance={cancelAutoAdvance}
                  onCopySingleReview={() => copyReviewScope('single')}
                  onOpenAiAssistant={handleOpenAiAssistant}
                  onCopyGradingPrompt={
                    isSubjectiveQuestion(currentQuestion)
                      ? () => copyReviewScope('single', { useGradingPreset: true })
                      : undefined
                  }
                  onUpdateSubjectiveGrade={
                    isSubjectiveQuestion(currentQuestion)
                      ? (update) => onUpdateSubjectiveGrade(run.id, currentQuestion.id, update, isSettled)
                      : undefined
                  }
                  onOpenAiImport={isSubjectiveQuestion(currentQuestion) ? handleOpenAiImport : undefined}
                  onStartKpPractice={onStartRun ? handleStartKpPractice : undefined}
                  onOpenLecture={
                    onOpenLecture
                      ? (kp, triggerEl) => {
                          cancelAutoAdvance()
                          const ref = currentQuestion.lectureRef
                          const matchesRef = Boolean(ref && ref.kpId === kp.id)
                          onOpenLecture({
                            subjectCode: pack.subject.code,
                            kpId: kp.id,
                            targetPage: matchesRef ? ref!.page : (kp.pageStart ?? undefined),
                            targetSectionId: matchesRef ? ref!.sectionId : undefined,
                            highlightQuestionId:
                              matchesRef && ref!.matchType === 'verbatim' ? currentQuestion.id : undefined,
                            matchType: matchesRef ? ref!.matchType : undefined,
                            triggerEl,
                          })
                        }
                      : undefined
                  }
                />
              )}

              {/* Mobile Inline Reasoning / Note Editor */}
              {!isDesktop && (
                <section className="mobileNoteSection" aria-label="思路、笔记与错因复盘">
                  <PracticeNoteEditor idSuffix="mobile" />
                </section>
              )}
            </main>

            {/* RIGHT PANE (Desktop Split-Screen Study Companion >= 960px) */}
            {isSidePaneOverlay && (
              <div className="sidePaneOverlayBackdrop" aria-hidden="true" onClick={handleCloseSidePane} />
            )}
            {isDesktop && sidePaneOpen && <PracticeSidePane />}
          </div>

          {/* Mobile Bottom Dock (< 960px) & Question Grid Drawer */}
          <PracticeMobileDockAndDrawer />

          <SubmitSummaryModal />

          {hasSubjectiveQuestions && aiImportState.open && (
            <Suspense fallback={null}>
              <AiGradeImportModal
                open
                runId={run.id}
                questions={questions}
                answerTextByQid={answerTextByQid}
                currentScoreByQid={currentScoreByQid}
                triggerEl={aiImportState.triggerEl}
                onClose={() => setAiImportState({ open: false, triggerEl: null })}
                onApply={(items, opts) => {
                  flushNote()
                  flushTextAnswer()
                  onApplyAiGrades(run.id, items, isSettled, opts)
                }}
                onBuildGradingPrompt={buildGradingPrompt}
                onOpenSettings={onOpenSettings ? handleOpenSettingsFromModal : undefined}
                onCopyGradingPrompt={() => copyReviewScope('subjective_grading', { useGradingPreset: true })}
                onNotify={onNotify}
              />
            </Suspense>
          )}

          {aiAssistantState.open && (
            <Suspense fallback={null}>
              <AiAssistantModal
                open
                initialMode={aiAssistantState.mode}
                questionLabel={`第 ${currentIndex + 1} 题 · ${currentQuestion.sourceLabel}`}
                triggerEl={aiAssistantState.triggerEl}
                buildPrompt={buildSingleAiPrompt}
                onClose={handleCloseAiAssistant}
                onOpenSettings={onOpenSettings ? handleOpenSettingsFromModal : undefined}
                onNotify={onNotify}
              />
            </Suspense>
          )}
        </div>
      </PracticeNoteProvider>
    </PracticeProvider>
  )
}
