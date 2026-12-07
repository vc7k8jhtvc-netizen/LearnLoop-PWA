import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  DraftItem,
  KnowledgePoint,
  MistakeReason,
  QuestionType,
  SettledRun,
  SubjectPack,
  SyncVisualState,
  SyncableProgress,
  ResolvedTheme,
} from '../types'
import type { ParsedAiGradeItem } from '../lib/aiGradeImport'
import { getQuestionMaxScore, isSubjectiveQuestion, scoreQuestion, scoreSubjectiveQuestion } from '../lib/scoring'
import { buildReviewPrompt, copyTextToClipboard, PROMPT_PRESETS } from '../lib/prompt'
import { getSyncVisualMeta } from '../lib/syncVisual'
import { useDebouncedNote } from '../hooks/useDebouncedNote'
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe'
import { usePracticeShortcuts } from '../hooks/usePracticeShortcuts'
import type { ProgressSaveState } from '../hooks/useProgressPersistence'
import type { OptionTap, StartRunOptions, SubjectiveGradeUpdate } from '../hooks/useProgressActions'
import type { LectureOpenRequest } from './LectureDrawer'
import { AiGradeImportModal } from './practice/AiGradeImportModal'
import { CaseMaterialPane } from './practice/CaseMaterialPane'
import { PracticeProvider, type PracticeContextValue } from './practice/PracticeContext'
import { PracticeHeaderBar } from './practice/PracticeHeaderBar'
import { PracticeMobileDockAndDrawer } from './practice/PracticeMobileDockAndDrawer'
import { flushAllMistakeAnnotations, flushMistakeAnnotation } from './practice/MistakeAnnotationPanel'
import { PracticeNoteEditor } from './practice/PracticeNoteEditor'
import { PracticeSidePane } from './practice/PracticeSidePane'
import type { PracticeTimerHandle } from './practice/PracticeTimerButton'
import type { GridFilter } from './practice/QuestionGridPanel'
import { QuestionReadingCard } from './practice/QuestionReadingCard'
import { ResultExplanationPanel } from './practice/ResultExplanationPanel'
import { SettledOverviewCard } from './practice/SettledOverviewCard'
import { SubmitSummaryModal } from './practice/SubmitSummaryModal'
import { collectPracticeReviewEntries, type PracticeReviewScope } from './practice/practiceReviewHelper'
import { usePracticeDerivedState } from './practice/usePracticeDerivedState'
import '../styles/practice.css'

interface Props {
  saveState?: ProgressSaveState
  pack: SubjectPack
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
  onToggleAutoAdvance?: () => void
  onSyncNow?: () => void
  onToggleTheme: () => void
  onUpdateDraft: (runId: string, questionId: number, patch: Partial<DraftItem>) => void
  onToggleOption: (
    runId: string,
    questionId: number,
    questionType: QuestionType,
    optionId: string,
  ) => OptionTap | undefined
  onToggleExclude: (runId: string, questionId: number, optionId: string, tap?: OptionTap) => void
  onChangeTextAnswer?: (runId: string, questionId: number, textAnswer: string) => void
  onUpdateSubjectiveGrade?: (
    runId: string,
    questionId: number,
    update: SubjectiveGradeUpdate,
    isSettled?: boolean,
  ) => void
  onApplyAiGrades?: (
    runId: string,
    parsedItems: readonly ParsedAiGradeItem[],
    isSettled: boolean,
    opts?: { appendCommentToNote?: boolean },
  ) => void
  onToggleFlag?: (runId: string, questionId: number) => void
  onUpdateRunTimer?: (runId: string, patch: { elapsedMs?: number; timerLimitSec?: number }) => void
  onToggleStar?: (canonicalId: number) => void
  onChangeIndex: (runId: string, index: number) => void
  onSubmitRun: (runId: string, finalElapsedMs?: number) => void
  onUpdateSettledReviewNote: (runId: string, questionId: number, canonicalId: number, note: string) => void
  onUpdateMistakeAnnotation: (runId: string, questionId: number, reasons: MistakeReason[], note: string) => void
  onRetestWrongFromRun: (run: SettledRun) => void
  onStartRun?: (opts: StartRunOptions) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onExit: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const AUTO_ADVANCE_DELAY_MS = 900

function useIsDesktop(query = '(min-width: 960px)'): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false
    }
    return window.matchMedia(query).matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(query)
    const update = () => setIsDesktop(mq.matches)
    update()
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', update)
      return () => mq.removeEventListener('change', update)
    }
    mq.addListener(update)
    return () => mq.removeListener(update)
  }, [query])

  return isDesktop
}

function scrollPracticePaneToTop(pane: HTMLDivElement | null): void {
  if (pane) {
    const overflowY = window.getComputedStyle(pane).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') {
      pane.scrollTop = 0
      return
    }
  }
  window.scrollTo({ top: 0, behavior: 'auto' })
}

export function PracticeView({
  saveState = 'saved',
  pack,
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
  onToggleAutoAdvance,
  onSyncNow,
  onToggleTheme,
  onUpdateDraft,
  onToggleOption,
  onToggleExclude,
  onChangeTextAnswer,
  onUpdateSubjectiveGrade,
  onApplyAiGrades,
  onToggleFlag,
  onUpdateRunTimer,
  onToggleStar,
  onChangeIndex,
  onSubmitRun,
  onUpdateSettledReviewNote,
  onUpdateMistakeAnnotation,
  onRetestWrongFromRun,
  onStartRun,
  onOpenLecture,
  onExit,
  onNotify,
}: Props) {
  const [settledIdx, setSettledIdx] = useState(0)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [caseDrawerOpen, setCaseDrawerOpen] = useState(false)
  const [caseLightboxOpen, setCaseLightboxOpen] = useState(false)
  const [aiImportState, setAiImportState] = useState<{ open: boolean; triggerEl: HTMLElement | null }>({
    open: false,
    triggerEl: null,
  })
  const [sidePanePref, setSidePanePref] = useState<boolean | null>(null)
  const reportTitleRef = useRef<HTMLHeadingElement | null>(null)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [gridFilter, setGridFilter] = useState<GridFilter>('all')
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  const [optionLightboxOpen, setOptionLightboxOpen] = useState(false)
  const [resetTapToken, setResetTapToken] = useState(0)
  const [autoAdvancePending, setAutoAdvancePending] = useState(false)
  const isDesktop = useIsDesktop()
  const isWideDesktop = useIsDesktop('(min-width: 1200px)')

  const autoAdvanceTimerRef = useRef<number | null>(null)
  const readingPaneRef = useRef<HTMLDivElement | null>(null)
  const summaryTriggerRef = useRef<HTMLElement | null>(null)
  const summaryEditTimerRef = useRef<number | null>(null)
  const timerRef = useRef<PracticeTimerHandle | null>(null)

  const cancelAutoAdvance = useCallback(() => {
    if (autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current)
      autoAdvanceTimerRef.current = null
    }
    setAutoAdvancePending(false)
  }, [])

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
    answeredCount,
    pendingCount,
    flaggedCount,
    unansweredCount,
    settledMixedCount,
    wrongAndFlaggedCount,
    wrongOrSkipCount,
    progressAnswered,
    progressPct,
    qStat,
    linkedKps,
  } = usePracticeDerivedState({
    pack,
    activeRun,
    settledRun,
    progress,
    stats,
    settledIdx,
  })

  const sidePaneOpen = sidePanePref ?? !activeCaseMaterial
  const isSidePaneOverlay = isDesktop && !isWideDesktop && Boolean(activeCaseMaterial) && sidePaneOpen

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
    if (!currentQuestion) return ''
    const saved = progress.questionNotes[String(currentQuestion.canonicalId)]?.text?.trim() ?? ''
    if (!saved || saved === noteDraft.trim()) return ''
    return saved
  }, [currentQuestion, progress.questionNotes, noteDraft])

  const currentScoreByQid = useMemo(() => {
    const map = new Map<number, { earnedScore?: number; gradingStatus?: string }>()
    if (settledRun) {
      for (const it of settledRun.items) {
        map.set(it.questionId, { earnedScore: it.earnedScore, gradingStatus: it.gradingStatus })
      }
      return map
    }
    if (activeRun) {
      for (const q of questions) {
        if (q.type !== 'short_answer') continue
        const d = activeRun.drafts[q.id]
        if (!d || (d.gradingStatus !== 'self' && d.gradingStatus !== 'ai_assisted')) {
          map.set(q.id, { gradingStatus: 'pending' })
          continue
        }
        const scored = scoreSubjectiveQuestion({
          rubric: q.rubric,
          maxScore: getQuestionMaxScore(q),
          rubricScores: d.rubricScores,
          manualScoreOverride: d.manualScoreOverride,
          gradingStatus: d.gradingStatus,
        })
        map.set(q.id, { earnedScore: scored.earnedScore, gradingStatus: d.gradingStatus })
      }
    }
    return map
  }, [settledRun, activeRun, questions])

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
    setGridFilter('all')
    setDrawerOpen(false)
    setSummaryOpen(false)
    setAiImportState({ open: false, triggerEl: null })
  }, [run.id, isSettled, cancelAutoAdvance])

  useEffect(() => {
    setSidePanePref(null)
  }, [run.id])

  const hasHigherModalOpen =
    drawerOpen ||
    caseDrawerOpen ||
    caseLightboxOpen ||
    aiImportState.open ||
    summaryOpen ||
    optionLightboxOpen ||
    lectureOpen

  useEffect(() => {
    if (!isSidePaneOverlay || hasHigherModalOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.key !== 'Escape') return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      e.preventDefault()
      setSidePanePref(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isSidePaneOverlay, hasHigherModalOpen])

  // Cancel pending auto-advance and scroll active reading pane to top on question switch
  // (CaseMaterialPane maintains its own scrollTop independently within the same caseId)
  useEffect(() => {
    cancelAutoAdvance()
    scrollPracticePaneToTop(readingPaneRef.current)
  }, [currentQuestion?.id, cancelAutoAdvance])

  useEffect(() => {
    return () => {
      cancelAutoAdvance()
      if (summaryEditTimerRef.current !== null) {
        window.clearTimeout(summaryEditTimerRef.current)
        summaryEditTimerRef.current = null
      }
    }
  }, [cancelAutoAdvance])

  useEffect(() => {
    if (!autoAdvanceOnCorrect) cancelAutoAdvance()
  }, [autoAdvanceOnCorrect, cancelAutoAdvance])

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') cancelAutoAdvance()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', cancelAutoAdvance)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', cancelAutoAdvance)
    }
  }, [cancelAutoAdvance])

  // Detect iOS soft keyboard via visualViewport (ignoring pinch-zoom) so mobile dock steps out of the way
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const check = () => {
      if (vv.scale > 1.05) {
        setKeyboardOpen(false)
        return
      }
      const diff = window.innerHeight - vv.height
      setKeyboardOpen(diff > 140)
    }
    vv.addEventListener('resize', check)
    return () => vv.removeEventListener('resize', check)
  }, [])

  function goToIndex(idx: number) {
    cancelAutoAdvance()
    flushNote()
    if (questions.length === 0) return
    const clamped = Math.max(0, Math.min(questions.length - 1, idx))
    if (isSettled) {
      setSettledIdx(clamped)
    } else if (activeRun) {
      onChangeIndex(activeRun.id, activeRun.questionIds.indexOf(questions[clamped].id))
    }
  }

  const goToIndexRef = useRef(goToIndex)
  goToIndexRef.current = goToIndex
  const currentIndexRef = useRef(currentIndex)
  currentIndexRef.current = currentIndex
  const questionsLengthRef = useRef(questions.length)
  questionsLengthRef.current = questions.length
  const navigationContext = `${run.id}:${isSettled}:${currentQuestion?.id}`
  const navigationContextRef = useRef(navigationContext)
  navigationContextRef.current = navigationContext
  useHorizontalSwipe({
    targetRef: readingPaneRef,
    enabled: Boolean(currentQuestion),
    blocked:
      drawerOpen ||
      caseDrawerOpen ||
      caseLightboxOpen ||
      aiImportState.open ||
      summaryOpen ||
      optionLightboxOpen ||
      lectureOpen,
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

  function handleNoteChange(value: string, immediate = false) {
    if (!currentQuestion) return
    cancelAutoAdvance()
    commitDebouncedNoteInput(value, immediate)
  }

  function handleCheckCurrentInStudyMode() {
    if (!activeRun || !currentQuestion) return
    if (isSubjectiveQuestion(currentQuestion)) {
      flushNote()
      onUpdateDraft(activeRun.id, currentQuestion.id, { revealed: true })
      cancelAutoAdvance()
      return
    }
    if (currentSelected.length === 0) {
      onNotify('请先选择一个答案再核对', 'info')
      return
    }
    flushNote()
    const checkRes = scoreQuestion(currentQuestion, currentSelected)
    onUpdateDraft(activeRun.id, currentQuestion.id, { revealed: true })
    cancelAutoAdvance()
    if (autoAdvanceOnCorrect && checkRes.outcome === 'correct' && currentIndex < questions.length - 1) {
      const targetIdx = currentIndex + 1
      setAutoAdvancePending(true)
      autoAdvanceTimerRef.current = window.setTimeout(() => {
        autoAdvanceTimerRef.current = null
        setAutoAdvancePending(false)
        if (navigationContextRef.current === navigationContext && document.visibilityState !== 'hidden') {
          goToIndexRef.current(targetIdx)
        }
      }, AUTO_ADVANCE_DELAY_MS)
    }
  }

  function handleSubmitClick(e?: Event) {
    if (!activeRun) return
    cancelAutoAdvance()
    flushNote()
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
    setAiImportState({ open: true, triggerEl })
  }

  function handleStartKpPractice(kp: KnowledgePoint, mode: 'all' | 'unseen' | 'wrong') {
    if (!onStartRun) return
    cancelAutoAdvance()
    flushNote()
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
    blocked:
      drawerOpen ||
      caseDrawerOpen ||
      caseLightboxOpen ||
      aiImportState.open ||
      summaryOpen ||
      optionLightboxOpen ||
      lectureOpen,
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

  async function copyReviewScope(scope: PracticeReviewScope, opts?: { useGradingPreset?: boolean }) {
    if (!currentQuestion) return
    cancelAutoAdvance()
    flushNote()
    const flushedAnnotation = flushMistakeAnnotation(`${run.id}:${currentQuestion.id}`)
    const currentSettledItemForReview =
      flushedAnnotation && currentSettledItem
        ? { ...currentSettledItem, mistakeAnnotation: flushedAnnotation }
        : currentSettledItem
    const settledRunForReview =
      flushedAnnotation && settledRun
        ? {
            ...settledRun,
            items: settledRun.items.map((item) =>
              item.questionId === currentQuestion.id ? { ...item, mistakeAnnotation: flushedAnnotation } : item,
            ),
          }
        : settledRun

    const { entries, scopeLabel } = collectPracticeReviewEntries({
      scope,
      currentQuestion,
      currentIndex,
      isSettled,
      currentDraft,
      currentSettledItem: currentSettledItemForReview,
      settledRun: settledRunForReview,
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

    if (entries.length === 0) {
      onNotify('没有符合条件的题目可复制', 'info')
      return
    }

    const useCaseGrading = Boolean(opts?.useGradingPreset || scope === 'subjective_grading')
    const template = useCaseGrading
      ? (PROMPT_PRESETS.find((p) => p.id === 'case_grading')?.text ?? progress.promptTemplate?.text)
      : progress.promptTemplate?.text

    const text = buildReviewPrompt({
      subjectName: pack.subject.name,
      runTitle: run.title,
      entries,
      kpById,
      caseMaterials: pack.caseMaterials,
      template,
      scopeLabel,
    })
    const ok = await copyTextToClipboard(text)
    onNotify(
      ok
        ? useCaseGrading
          ? `已复制 ${entries.length} 道主观题判分 Prompt（含去重案例背景与 JSON 模板）`
          : `已复制 ${entries.length} 题 AI 复盘内容，直接粘贴给任意 AI 即可`
        : '复制失败，请检查浏览器剪贴板权限',
      ok ? 'success' : 'error',
    )
  }

  if (!currentQuestion) {
    return (
      <div className="pageWrap">
        <div className="emptyState">
          未找到这道练习的题目数据。
          <div style={{ marginTop: 14 }}>
            <button type="button" className="btn primary" onClick={handleExitView}>
              返回学习主页
            </button>
          </div>
        </div>
      </div>
    )
  }

  const resolvedSyncState: SyncVisualState =
    syncVisualState ?? (syncConnected ? (!isOnline ? 'offline' : 'synced') : 'disconnected')
  const syncMeta = getSyncVisualMeta(resolvedSyncState)

  const practiceContextValue: PracticeContextValue = {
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
    currentQuestion,
    currentDraft,
    qStat,
    currentSettledItem,
    settledByQid,
    displayedOptions,
    selected: currentSelected,
    excluded: currentExcluded,
    textAnswer: currentTextAnswer,
    flagged: currentFlagged,
    starred: currentStarred,
    effectiveCorrectOptionIds,
    effectiveAcceptedAnswerSets,
    resetTapToken,
    answeredCount,
    unansweredCount,
    pendingCount,
    flaggedCount,
    noteCount,
    wrongOrSkipCount,
    hasSubjectiveQuestions,
    progressAnswered,
    progressPct,
    originalSettledNote,
    noteDraft,
    noteDirty,
    saveState,
    prevSavedNote,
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
    onCloseSidePane: () => setSidePanePref(false),
    onSubmitClick: handleSubmitClick,
    onCopyWrongReview: () => void copyReviewScope('wrong'),
    onCopySingleReview: () => void copyReviewScope('single'),
    onCopyDockSettledReview: () => void copyReviewScope(wrongOrSkipCount > 0 ? 'wrong' : 'single'),
    onNotify,
    onToggleFlag: () => {
      if (activeRun) onToggleFlag?.(activeRun.id, currentQuestion.id)
    },
    onToggleStar: () => onToggleStar?.(currentQuestion.canonicalId),
    onToggleOption: (optId) => {
      if (!activeRun || isSubjectiveQuestion(currentQuestion)) return
      return onToggleOption(activeRun.id, currentQuestion.id, currentQuestion.type, optId)
    },
    onToggleExclude: (optId, override) => {
      if (!activeRun || isSubjectiveQuestion(currentQuestion)) return
      onToggleExclude(activeRun.id, currentQuestion.id, optId, override)
    },
    onChangeTextAnswer: (value) => {
      if (!activeRun) return
      if (onChangeTextAnswer) {
        onChangeTextAnswer(activeRun.id, currentQuestion.id, value)
      } else {
        onUpdateDraft(activeRun.id, currentQuestion.id, { textAnswer: value })
      }
    },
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
    onNoteChange: handleNoteChange,
    onFlushNote: flushNote,
    onUpdateMistakeAnnotation,
    onOpenDrawer: () => {
      cancelAutoAdvance()
      setDrawerOpen(true)
    },
    onCloseDrawer: () => setDrawerOpen(false),
    onCloseSummary: () => setSummaryOpen(false),
    onEditQuestionFromSummary: handleSummaryEdit,
    onConfirmSubmit: handleFinalSubmit,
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
      <div className="practiceShell" data-keyboard-open={keyboardOpen ? 'true' : 'false'}>
        <PracticeHeaderBar />

        {/* Responsive Study Workspace */}
        <div className={workspaceClass}>
          {/* DESKTOP CASE BACKGROUND SPLIT PANE (>= 960px) */}
          {isDesktop && activeCaseMaterial && (
            <CaseMaterialPane
              material={activeCaseMaterial}
              isDesktop
              onLightboxOpenChange={setCaseLightboxOpen}
              onDrawerOpenChange={setCaseDrawerOpen}
            />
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
                onOpenAiImport={hasSubjectiveQuestions && onApplyAiGrades ? handleOpenAiImport : undefined}
                onCopyReviewScope={(scope) => void copyReviewScope(scope)}
                onRetestWrongFromRun={onRetestWrongFromRun}
              />
            )}

            {!isDesktop && activeCaseMaterial && (
              <CaseMaterialPane
                material={activeCaseMaterial}
                isDesktop={false}
                onLightboxOpenChange={setCaseLightboxOpen}
                onDrawerOpenChange={setCaseDrawerOpen}
              />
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
                onCopySingleReview={() => void copyReviewScope('single')}
                onCopyGradingPrompt={
                  isSubjectiveQuestion(currentQuestion)
                    ? () => void copyReviewScope('single', { useGradingPreset: true })
                    : undefined
                }
                onUpdateSubjectiveGrade={
                  isSubjectiveQuestion(currentQuestion) && onUpdateSubjectiveGrade
                    ? (update) => onUpdateSubjectiveGrade(run.id, currentQuestion.id, update, isSettled)
                    : undefined
                }
                onOpenAiImport={
                  isSubjectiveQuestion(currentQuestion) && onApplyAiGrades ? handleOpenAiImport : undefined
                }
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
            <div className="sidePaneOverlayBackdrop" aria-hidden="true" onClick={() => setSidePanePref(false)} />
          )}
          {isDesktop && sidePaneOpen && <PracticeSidePane />}
        </div>

        {/* Mobile Bottom Dock (< 960px) & Question Grid Drawer */}
        <PracticeMobileDockAndDrawer />

        <SubmitSummaryModal />

        {hasSubjectiveQuestions && onApplyAiGrades && (
          <AiGradeImportModal
            open={aiImportState.open}
            questions={questions}
            currentScoreByQid={currentScoreByQid}
            triggerEl={aiImportState.triggerEl}
            onClose={() => setAiImportState({ open: false, triggerEl: null })}
            onApply={(items, opts) => {
              flushNote()
              onApplyAiGrades(run.id, items, isSettled, opts)
            }}
            onCopyGradingPrompt={() => void copyReviewScope('subjective_grading', { useGradingPreset: true })}
            onNotify={onNotify}
          />
        )}
      </div>
    </PracticeProvider>
  )
}
