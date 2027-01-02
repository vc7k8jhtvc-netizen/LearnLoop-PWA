import { useCallback, useEffect, useMemo, useRef, type MutableRef } from 'preact/hooks'
import { isPristineActiveRun } from '../../hooks/progress/activeRunMutations'
import type { OptionTap } from '../../hooks/progress/shared'
import type { StartRunOptions } from '../../hooks/progress/shared'
import type { SettingsSectionId } from '../../hooks/useHashRoute'
import { isSubjectiveQuestion, scoreQuestion } from '../../lib/scoring'
import { appendAiReplyToNote, AI_NOTE_MAX_CHARS } from '../../lib/aiNote'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  DraftItem,
  KnowledgePoint,
  Question,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../../types'
import type { AiAssistantMode, AiAssistantSessionSnapshot } from './AiAssistantModal'
import { flushAllMistakeAnnotations } from './MistakeAnnotationPanel'
import type { PracticeTimerHandle } from './PracticeTimerButton'
import { scrollPracticePaneToTop, scrollPracticeQuestionIntoView } from './usePracticeOverlays'

const AI_SESSION_CACHE_MAX = 20

export interface UsePracticeViewActionsParams {
  pack: SubjectPack
  stats: Map<number, CanonicalQuestionStat>
  progressRef: MutableRef<SyncableProgress>
  activeRun?: ActiveRun
  settledRun?: SettledRun
  isSettled: boolean
  isRevealed: boolean
  isDesktop: boolean
  questions: Question[]
  currentIndex: number
  currentQuestion?: Question
  currentSelected: string[]
  settledByQid: Map<number, SettledItem>
  prevSteppedIndex: number | null
  nextSteppedIndex: number | null
  navigationContext: string
  autoAdvanceOnCorrect: boolean
  instantCheckSingleChoice: boolean
  noteDraft: string
  textAnswerDraft: string
  /** Live draft getters let the draft state live below PracticeView without root re-renders. */
  getNoteDraft?: () => string
  getTextAnswerDraft?: () => string
  initialJumpToPending: boolean
  onConsumeInitialJumpToPending?: () => void
  reportTitleRef: MutableRef<HTMLHeadingElement | null>
  readingPaneRef: MutableRef<HTMLDivElement | null>
  summaryTriggerRef: MutableRef<HTMLElement | null>
  timerRef: MutableRef<PracticeTimerHandle | null>
  goToIndexRef: MutableRef<(idx: number) => void>
  cancelAutoAdvance: () => void
  scheduleAutoAdvance: (targetIdx: number, expectedContext: string) => void
  flushNote: () => void
  flushTextAnswer: () => void
  handleNoteChange: (value: string, immediate?: boolean) => void
  onUpdateDraft: (runId: string, questionId: number, patch: Partial<DraftItem>) => void
  onToggleOption: (
    runId: string,
    questionId: number,
    qType: Question['type'],
    optionId: string,
  ) => OptionTap | undefined
  onChangeRunMode: (runId: string, mode: 'exam' | 'study') => void
  onUpdateRunTimer?: (runId: string, patch: { elapsedMs: number }) => void
  onChangeIndex: (runId: string, index: number) => void
  onSubmitRun: (runId: string, finalMs?: number) => void
  onStartRun?: (opts: StartRunOptions) => void
  onAbandonPristineRun?: (runId: string) => void
  onOpenSettings?: (section?: SettingsSectionId) => void
  onExit: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
  setSettledIdx: (idx: number) => void
  setSettledOverviewCollapsed: (collapsed: boolean) => void
  setDrawerOpen: (open: boolean) => void
  setSummaryOpen: (open: boolean) => void
  setAiImportState: (state: { open: boolean; triggerEl: HTMLElement | null; autoStart?: boolean }) => void
  setAiAssistantMounted: (mounted: boolean) => void
  setAiAssistantState: (state: { open: boolean; mode: AiAssistantMode; triggerEl: HTMLElement | null }) => void
  setQuestionTransitionDir: (dir: 'next' | 'prev' | null) => void
  onResetGridFilter?: () => void
}

export function usePracticeViewActions({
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
  onResetGridFilter,
}: UsePracticeViewActionsParams) {
  const summaryEditTimerRef = useRef<number | null>(null)
  const aiSessionCacheRef = useRef(new Map<string, AiAssistantSessionSnapshot>())
  const currentIndexRef = useRef(currentIndex)
  currentIndexRef.current = currentIndex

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
  const goPrevRef = useRef(handleGoPrev)
  goPrevRef.current = handleGoPrev
  const goNextRef = useRef(handleGoNext)
  goNextRef.current = handleGoNext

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
    const latestNoteDraft = getNoteDraft ? getNoteDraft() : noteDraft
    const latestTextAnswerDraft = getTextAnswerDraft ? getTextAnswerDraft() : textAnswerDraft
    const latestRun = !isSettled && activeRun ? progressRef.current.activeRuns[activeRun.id] : undefined
    if (latestRun && isPristineActiveRun(latestRun) && !latestNoteDraft.trim() && !latestTextAnswerDraft.trim()) {
      onAbandonPristineRun?.(latestRun.id)
    }
    onExit()
  }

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
    (rId: string, qId: number, qType: Question['type'], optionId: string) => {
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
    flushAllMistakeAnnotations()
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
    flushAllMistakeAnnotations()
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
    onResetGridFilter?.()
    onChangeRunMode(activeRun.id, mode)
    onNotify(mode === 'study' ? '已切换为「逐题看」模式' : '已切换为「模考」模式', 'info')
  }

  function scrollToCurrentQuestionCard(focus: boolean) {
    requestAnimationFrame(() => {
      const pane = readingPaneRef.current
      const questionEl = pane?.querySelector<HTMLElement>('.questionCard') ?? null
      if (questionEl) {
        scrollPracticeQuestionIntoView(pane, questionEl)
        if (focus) questionEl.focus({ preventScroll: true })
        return
      }
      scrollPracticePaneToTop(pane)
    })
  }

  function handleSummaryEdit(index: number) {
    setSummaryOpen(false)
    if (summaryEditTimerRef.current !== null) {
      window.clearTimeout(summaryEditTimerRef.current)
    }
    summaryEditTimerRef.current = window.setTimeout(() => {
      summaryEditTimerRef.current = null
      goToIndexRef.current(index)
      scrollToCurrentQuestionCard(true)
    }, 0)
  }

  function handleJumpToFirstPending() {
    if (!settledRun) return
    const idx = questions.findIndex((q) => settledByQid.get(q.id)?.gradingStatus === 'pending')
    if (idx >= 0) {
      goToIndex(idx)
      if (isSettled) scrollToCurrentQuestionCard(true)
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
    const initialResults = snapshot?.initialResults
    const threads = snapshot?.threads
    if (initialResults && threads) {
      const hasInitialResult = Object.keys(initialResults).length > 0
      const hasThreads = Object.values(threads).some((turns) => (turns?.length ?? 0) > 0)
      if (!hasInitialResult && !hasThreads) {
        cache.delete(key)
        return
      }
    }
    cache.delete(key)
    cache.set(key, snapshot)
    while (cache.size > AI_SESSION_CACHE_MAX) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined) break
      cache.delete(oldestKey)
    }
  }, [])

  function handleAppendAiReplyToNote(text: string) {
    const currentNote = getNoteDraft ? getNoteDraft() : noteDraft
    const result = appendAiReplyToNote(currentNote, text)
    if (result.reason === 'empty') return
    if (result.reason === 'no_space') {
      onNotify('笔记已接近 12000 字上限，未能追加；请精简笔记后再试', 'error')
      return
    }
    const clamped = result.note.length > AI_NOTE_MAX_CHARS ? result.note.slice(0, AI_NOTE_MAX_CHARS) : result.note
    handleNoteChange(clamped, true)
    const truncated = result.truncated || clamped.length < result.note.length
    onNotify(truncated ? '笔记空间有限，已追加截断后的 AI 回复' : '已追加到本题笔记', truncated ? 'info' : 'success')
  }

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

  const latestActions = {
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
    handleAppendAiReplyToNote,
    handleOpenSettingsFromModal,
    handleStartKpPractice,
  }
  const latestActionsRef = useRef(latestActions)
  latestActionsRef.current = latestActions
  // Stable public actions keep PracticeContext from rebuilding on every keystroke/state change.
  const stableActions = useMemo(
    () => ({
      goToIndex: (idx: number) => latestActionsRef.current.goToIndex(idx),
      handleGoPrev: () => latestActionsRef.current.handleGoPrev(),
      handleGoNext: () => latestActionsRef.current.handleGoNext(),
      flushPracticeEdits: () => latestActionsRef.current.flushPracticeEdits(),
      handleExitView: () => latestActionsRef.current.handleExitView(),
      handleToggleOption: (rId: string, qId: number, qType: Question['type'], optionId: string) =>
        latestActionsRef.current.handleToggleOption(rId, qId, qType, optionId),
      handleCheckCurrentInStudyMode: () => latestActionsRef.current.handleCheckCurrentInStudyMode(),
      handleSubmitClick: (event?: Event) => latestActionsRef.current.handleSubmitClick(event),
      handleFinalSubmit: () => latestActionsRef.current.handleFinalSubmit(),
      handleQuickSubmit: () => latestActionsRef.current.handleQuickSubmit(),
      handleSwitchRunMode: (mode: 'exam' | 'study') => latestActionsRef.current.handleSwitchRunMode(mode),
      handleSummaryEdit: (index: number) => latestActionsRef.current.handleSummaryEdit(index),
      handleJumpToFirstPending: () => latestActionsRef.current.handleJumpToFirstPending(),
      handleJumpNextPending: () => latestActionsRef.current.handleJumpNextPending(),
      handleScrollToSettledReport: () => latestActionsRef.current.handleScrollToSettledReport(),
      handleOpenAiImport: (triggerEl: HTMLElement | null, opts?: { autoStart?: boolean }) =>
        latestActionsRef.current.handleOpenAiImport(triggerEl, opts),
      handleOpenAiAssistant: (mode: AiAssistantMode, triggerEl: HTMLElement | null) =>
        latestActionsRef.current.handleOpenAiAssistant(mode, triggerEl),
      handleCloseAiAssistant: () => latestActionsRef.current.handleCloseAiAssistant(),
      handleAppendAiReplyToNote: (text: string) => latestActionsRef.current.handleAppendAiReplyToNote(text),
      handleOpenSettingsFromModal: () => latestActionsRef.current.handleOpenSettingsFromModal(),
      handleStartKpPractice: (kp: KnowledgePoint, mode: 'all' | 'unseen' | 'wrong') =>
        latestActionsRef.current.handleStartKpPractice(kp, mode),
    }),
    [],
  )

  return {
    aiSessionCacheRef,
    canSwitchRunMode,
    goPrevRef,
    goNextRef,
    ...stableActions,
    handleAiSessionChange,
  }
}
