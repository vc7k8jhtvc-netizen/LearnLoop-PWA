import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  DraftItem,
  KnowledgePoint,
  MistakeReason,
  Question,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncVisualState,
  SyncableProgress,
  ThemeMode,
} from '../types'
import {
  classifyAnswer,
  formatAnswerMatchLabel,
  scoreQuestion,
} from '../lib/scoring'
import { buildReviewPrompt, copyTextToClipboard, type ReviewEntry } from '../lib/prompt'
import { getSyncVisualMeta } from '../lib/autoSync'
import { buildDisplayedOptions } from '../lib/shuffle'
import { useDebouncedNote } from '../hooks/useDebouncedNote'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe'
import type { StartRunOptions } from '../hooks/useProgressActions'
import { ImageLightbox } from './ImageLightbox'
import { QuestionStem } from './QuestionStem'
import { PracticeTimerButton, type PracticeTimerHandle } from './practice/PracticeTimerButton'
import { QuestionGridPanel, type GridFilter } from './practice/QuestionGridPanel'
import { ResultExplanationPanel } from './practice/ResultExplanationPanel'
import { SettledOverviewCard, formatScoreValue } from './practice/SettledOverviewCard'
import { MistakeAnnotationPanel } from './practice/MistakeAnnotationPanel'
import { SubmitSummaryModal } from './practice/SubmitSummaryModal'
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  CloudOffIcon,
  EditNoteIcon,
  FastForwardIcon,
  FlagIcon,
  GridIcon,
  MoonIcon,
  RefreshIcon,
  SparklesIcon,
  StarIcon,
  SunIcon,
  XIcon,
} from './Icons'

interface Props {
  pack: SubjectPack
  activeRun?: ActiveRun
  settledRun?: SettledRun
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  theme: ThemeMode
  syncConnected?: boolean
  syncing?: boolean
  syncVisualState?: SyncVisualState
  isOnline?: boolean
  autoAdvanceOnCorrect?: boolean
  onToggleAutoAdvance?: () => void
  onSyncNow?: () => void
  onToggleTheme: () => void
  onUpdateDraft: (runId: string, questionId: number, patch: Partial<DraftItem>) => void
  onToggleOption: (
    runId: string,
    questionId: number,
    questionType: 'single_choice' | 'multiple_choice',
    optionId: string,
  ) => void
  onToggleExclude: (
    runId: string,
    questionId: number,
    optionId: string,
    override?: { restoreSelected: string[]; targetExcluded: boolean },
  ) => void
  onToggleFlag?: (runId: string, questionId: number) => void
  onUpdateRunTimer?: (runId: string, patch: { elapsedMs?: number; timerLimitSec?: number }) => void
  onToggleStar?: (canonicalId: number) => void
  onChangeIndex: (runId: string, index: number) => void
  onSubmitRun: (runId: string, finalElapsedMs?: number) => void
  onUpdateSettledReviewNote: (runId: string, questionId: number, canonicalId: number, note: string) => void
  onUpdateMistakeAnnotation: (
    runId: string,
    questionId: number,
    reasons: MistakeReason[],
    note: string,
  ) => void
  onRetestWrongFromRun: (run: SettledRun) => void
  onStartRun?: (opts: StartRunOptions) => void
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

export function PracticeView({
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
  onToggleAutoAdvance,
  onSyncNow,
  onToggleTheme,
  onUpdateDraft,
  onToggleOption,
  onToggleExclude,
  onToggleFlag,
  onUpdateRunTimer,
  onToggleStar,
  onChangeIndex,
  onSubmitRun,
  onUpdateSettledReviewNote,
  onUpdateMistakeAnnotation,
  onRetestWrongFromRun,
  onStartRun,
  onExit,
  onNotify,
}: Props) {
  const isSettled = Boolean(settledRun)
  const run = (settledRun ?? activeRun)!
  const [settledIdx, setSettledIdx] = useState(0)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [noticeOpen, setNoticeOpen] = useState(false)
  const [gridFilter, setGridFilter] = useState<GridFilter>('all')
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  const [zoomOptImage, setZoomOptImage] = useState<{
    src: string
    alt: string
    triggerEl: HTMLElement | null
  } | null>(null)
  const [autoAdvancePending, setAutoAdvancePending] = useState(false)
  const isDesktop = useIsDesktop()

  const autoAdvanceTimerRef = useRef<number | null>(null)
  const readingPaneRef = useRef<HTMLDivElement | null>(null)
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null)
  const drawerSheetRef = useRef<HTMLDivElement | null>(null)
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null)
  const summaryTriggerRef = useRef<HTMLElement | null>(null)
  const summaryEditTimerRef = useRef<number | null>(null)

  const cancelAutoAdvance = useCallback(() => {
    if (autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current)
      autoAdvanceTimerRef.current = null
    }
    setAutoAdvancePending(false)
  }, [])

  const lastTapRef = useRef<{
    questionId: number
    optionId: string
    time: number
    prevSelected: string[]
    wasExcluded: boolean
  } | null>(null)

  const timerRef = useRef<PracticeTimerHandle | null>(null)

  const qById = useMemo(() => new Map(pack.questions.map((q) => [q.id, q])), [pack])
  const kpById = useMemo(() => new Map(pack.knowledgePoints.map((k) => [k.id, k])), [pack])

  const questions: Question[] = useMemo(
    () => run.questionIds.map((id) => qById.get(id)).filter((q): q is Question => Boolean(q)),
    [run.questionIds, qById],
  )

  const rawIndex = isSettled ? settledIdx : activeRun!.currentIndex
  const currentIndex =
    questions.length > 0 ? Math.max(0, Math.min(rawIndex, questions.length - 1)) : 0

  const settledByQid = useMemo(() => {
    const map = new Map<number, SettledItem>()
    if (settledRun) {
      for (const item of settledRun.items) map.set(item.questionId, item)
    }
    return map
  }, [settledRun])

  const currentQuestion = questions[currentIndex]

  const displayedOptions = useMemo(
    () =>
      currentQuestion
        ? buildDisplayedOptions(
            currentQuestion.options,
            run.shuffleOptions ? `${run.id}:${currentQuestion.id}` : undefined,
          )
        : [],
    [currentQuestion, run.id, run.shuffleOptions],
  )

  const currentDraft: DraftItem | undefined =
    !isSettled && activeRun && currentQuestion ? activeRun.drafts[currentQuestion.id] : undefined
  const currentSettledItem: SettledItem | undefined =
    isSettled && currentQuestion ? settledByQid.get(currentQuestion.id) : undefined

  const currentSelected = isSettled
    ? currentSettledItem?.selected ?? []
    : currentDraft?.selected ?? []
  const currentExcluded = isSettled ? [] : currentDraft?.excluded ?? []
  const currentFlagged = Boolean(
    isSettled ? currentSettledItem?.flagged : currentDraft?.flagged,
  )
  const currentStarred = Boolean(
    currentQuestion && progress.starredQuestions?.[String(currentQuestion.canonicalId)]?.starred,
  )
  const originalSettledNote = isSettled ? currentSettledItem?.note ?? '' : ''
  const committedNote = isSettled
    ? currentSettledItem?.reviewNote ?? ''
    : currentDraft?.note ?? ''

  const { noteDraft, noteDirty, handleNoteInput: commitDebouncedNoteInput, flushNote } = useDebouncedNote({
    runId: run.id,
    questionId: currentQuestion?.id,
    canonicalId: currentQuestion?.canonicalId,
    isSettled,
    committedNote,
    onCommitActiveNote: (rId, qId, note) => onUpdateDraft(rId, qId, { note }),
    onCommitSettledReviewNote: onUpdateSettledReviewNote,
  })

  // Reset transient per-run UI state when switching runs or transitioning active -> settled
  useEffect(() => {
    cancelAutoAdvance()
    setSettledIdx(0)
    setGridFilter('all')
    setDrawerOpen(false)
    setSummaryOpen(false)
  }, [run.id, isSettled, cancelAutoAdvance])

  // Reset expandable notice, cancel pending auto-advance, and scroll active container to top
  useEffect(() => {
    cancelAutoAdvance()
    lastTapRef.current = null
    setNoticeOpen(false)
    setZoomOptImage(null)
    const pane = readingPaneRef.current
    if (pane) {
      const overflowY = window.getComputedStyle(pane).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') {
        pane.scrollTop = 0
        return
      }
    }
    window.scrollTo({ top: 0, behavior: 'auto' })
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

  useFocusTrap({
    active: drawerOpen,
    containerRef: drawerSheetRef,
    initialFocusRef: drawerCloseBtnRef,
    fallbackRestoreRef: drawerTriggerRef,
    onEscape: () => setDrawerOpen(false),
  })

  function goToIndex(idx: number) {
    cancelAutoAdvance()
    flushNote()
    if (questions.length === 0) return
    const clamped = Math.max(0, Math.min(questions.length - 1, idx))
    if (isSettled) {
      setSettledIdx(clamped)
    } else if (activeRun) {
      onChangeIndex(activeRun.id, clamped)
    }
  }

  const goToIndexRef = useRef(goToIndex)
  goToIndexRef.current = goToIndex
  const currentIndexRef = useRef(currentIndex)
  currentIndexRef.current = currentIndex
  const questionsLengthRef = useRef(questions.length)
  questionsLengthRef.current = questions.length
  useHorizontalSwipe({
    targetRef: readingPaneRef,
    enabled: Boolean(currentQuestion),
    blocked: drawerOpen || summaryOpen || Boolean(zoomOptImage),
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

  function handleExitView() {
    cancelAutoAdvance()
    flushNote()
    if (!isSettled && activeRun) {
      const latestMs = timerRef.current?.flush()
      if (latestMs !== undefined) {
        onUpdateRunTimer?.(activeRun.id, { elapsedMs: latestMs })
      }
    }
    onExit()
  }

  const isRevealed = isSettled || Boolean(activeRun?.mode === 'study' && currentDraft?.revealed)

  const effectiveCorrectOptionIds = useMemo(
    () =>
      isSettled && currentSettledItem
        ? currentSettledItem.correctOptionIds
        : (currentQuestion?.correctOptionIds ?? []),
    [isSettled, currentSettledItem, currentQuestion],
  )
  const effectiveAcceptedAnswerSets = useMemo(
    () =>
      isSettled && currentSettledItem
        ? currentSettledItem.acceptedAnswerSets
        : currentQuestion?.acceptedAnswerSets,
    [isSettled, currentSettledItem, currentQuestion],
  )

  const currentMatchType = useMemo(() => {
    if (!currentQuestion || !isRevealed) return null
    return classifyAnswer(
      currentQuestion.type,
      currentSelected,
      effectiveCorrectOptionIds,
      effectiveAcceptedAnswerSets,
    )
  }, [
    currentQuestion,
    isRevealed,
    currentSelected,
    effectiveCorrectOptionIds,
    effectiveAcceptedAnswerSets,
  ])

  const currentScore = useMemo(() => {
    if (!currentQuestion || !isRevealed) return null
    if (isSettled && currentSettledItem) {
      return {
        outcome: currentSettledItem.outcome,
        earnedScore: currentSettledItem.earnedScore,
        maxScore: currentSettledItem.maxScore,
        label:
          currentMatchType === 'omission_only'
            ? `漏选（+${currentSettledItem.earnedScore}分）`
            : formatAnswerMatchLabel(currentMatchType ?? 'skipped', currentQuestion.type),
      }
    }
    const score = scoreQuestion(currentQuestion, currentSelected)
    return {
      ...score,
      label:
        score.outcome === 'omission'
          ? `漏选（+${score.earnedScore}分）`
          : formatAnswerMatchLabel(currentMatchType ?? 'skipped', currentQuestion.type),
    }
  }, [currentQuestion, isRevealed, isSettled, currentSettledItem, currentSelected, currentMatchType])

  const answeredCount = useMemo(() => {
    if (settledRun) {
      return settledRun.items.filter((it) => it.selected.length > 0).length
    }
    if (!activeRun) return 0
    return questions.filter((q) => (activeRun.drafts[q.id]?.selected.length ?? 0) > 0).length
  }, [activeRun, settledRun, questions])

  const flaggedCount = useMemo(() => {
    if (settledRun) {
      return settledRun.items.filter((it) => Boolean(it.flagged)).length
    }
    if (!activeRun) return 0
    return questions.filter((q) => Boolean(activeRun.drafts[q.id]?.flagged)).length
  }, [activeRun, settledRun, questions])

  const noteCount = useMemo(() => {
    if (settledRun) return settledRun.items.filter((item) => item.note.trim().length > 0).length
    if (!activeRun) return 0
    return questions.reduce((count, q) => {
      const note = q.id === currentQuestion?.id ? noteDraft : activeRun.drafts[q.id]?.note ?? ''
      return note.trim().length > 0 ? count + 1 : count
    }, 0)
  }, [settledRun, activeRun, questions, currentQuestion?.id, noteDraft])

  const unansweredCount = Math.max(0, questions.length - answeredCount)

  const settledMixedCount = useMemo(() => {
    if (!settledRun) return 0
    return settledRun.items.reduce((count, item) => {
      const question = qById.get(item.questionId)
      if (!question) return count
      return classifyAnswer(
        question.type,
        item.selected,
        item.correctOptionIds,
        item.acceptedAnswerSets,
      ) === 'mixed'
        ? count + 1
        : count
    }, 0)
  }, [settledRun, qById])

  const wrongAndFlaggedCount = useMemo(() => {
    if (!settledRun) return 0
    return settledRun.items.filter((it) => it.outcome !== 'correct' || Boolean(it.flagged)).length
  }, [settledRun])

  const prevSavedNote = useMemo(() => {
    if (!currentQuestion) return ''
    const saved = progress.questionNotes[String(currentQuestion.canonicalId)]?.text?.trim() ?? ''
    if (!saved || saved === noteDraft.trim()) return ''
    return saved
  }, [currentQuestion, progress.questionNotes, noteDraft])

  function handleOptionClick(optionId: string) {
    if (!activeRun || !currentQuestion || isRevealed) return
    lastTapRef.current = null
    onToggleOption(activeRun.id, currentQuestion.id, currentQuestion.type, optionId)
  }

  function handleOptionButtonClick(optionId: string) {
    if (!activeRun || !currentQuestion || isRevealed) return
    const now = Date.now()
    const prevTap = lastTapRef.current
    if (
      prevTap &&
      prevTap.questionId === currentQuestion.id &&
      prevTap.optionId === optionId &&
      now - prevTap.time <= 300
    ) {
      lastTapRef.current = null
      onToggleExclude(activeRun.id, currentQuestion.id, optionId, {
        restoreSelected: prevTap.prevSelected,
        targetExcluded: !prevTap.wasExcluded,
      })
      return
    }

    lastTapRef.current = {
      questionId: currentQuestion.id,
      optionId,
      time: now,
      prevSelected: [...currentSelected],
      wasExcluded: currentExcluded.includes(optionId),
    }
    onToggleOption(activeRun.id, currentQuestion.id, currentQuestion.type, optionId)
  }

  function handleToggleExclude(optionId: string) {
    if (!activeRun || !currentQuestion || isRevealed) return
    lastTapRef.current = null
    onToggleExclude(activeRun.id, currentQuestion.id, optionId)
  }

  function handleNoteChange(value: string, immediate = false) {
    if (!currentQuestion) return
    cancelAutoAdvance()
    commitDebouncedNoteInput(value, immediate)
  }

  function handleCheckCurrentInStudyMode() {
    if (!activeRun || !currentQuestion) return
    if (currentSelected.length === 0) {
      onNotify('请先选择一个答案再核对', 'info')
      return
    }
    flushNote()
    const checkRes = scoreQuestion(currentQuestion, currentSelected)
    onUpdateDraft(activeRun.id, currentQuestion.id, { revealed: true })
    cancelAutoAdvance()
    if (
      autoAdvanceOnCorrect &&
      checkRes.outcome === 'correct' &&
      currentIndex < questions.length - 1
    ) {
      const targetIdx = currentIndex + 1
      setAutoAdvancePending(true)
      autoAdvanceTimerRef.current = window.setTimeout(() => {
        autoAdvanceTimerRef.current = null
        setAutoAdvancePending(false)
        goToIndexRef.current(targetIdx)
      }, AUTO_ADVANCE_DELAY_MS)
    }
  }

  function handleSubmitClick() {
    if (!activeRun) return
    cancelAutoAdvance()
    flushNote()
    const latestMs = timerRef.current?.flush()
    if (latestMs !== undefined) {
      onUpdateRunTimer?.(activeRun.id, { elapsedMs: latestMs })
    }
    summaryTriggerRef.current = document.activeElement as HTMLElement | null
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
      const pane = readingPaneRef.current
      if (pane) {
        const overflowY = window.getComputedStyle(pane).overflowY
        if (overflowY === 'auto' || overflowY === 'scroll') {
          pane.scrollTop = 0
          return
        }
      }
      window.scrollTo({ top: 0, behavior: 'auto' })
    }, 0)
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
      if (mode === 'wrong')
        return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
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

  // Desktop keyboard shortcuts (ignored inside inputs/textareas or modal dialogs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (drawerOpen || summaryOpen) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        goToIndex(currentIndex - 1)
        return
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        goToIndex(currentIndex + 1)
        return
      }
      if (e.key.toUpperCase() === 'F' && !isSettled && activeRun && currentQuestion) {
        e.preventDefault()
        onToggleFlag?.(activeRun.id, currentQuestion.id)
        return
      }
      if (e.key === 'Enter' && !isSettled && activeRun) {
        if (
          target &&
          (target.tagName === 'BUTTON' ||
            target.tagName === 'A' ||
            target.tagName === 'SUMMARY' ||
            target.getAttribute('role') === 'button' ||
            target.closest('button, a, summary, [role="button"]'))
        ) {
          return
        }
        e.preventDefault()
        if (activeRun.mode === 'study' && !isRevealed && currentSelected.length > 0) {
          handleCheckCurrentInStudyMode()
        } else if (currentIndex < questions.length - 1) {
          goToIndex(currentIndex + 1)
        }
        return
      }

      if (!isRevealed && currentQuestion) {
        const keyUpper = e.key.toUpperCase()
        const digitIdx = ['1', '2', '3', '4', '5'].indexOf(keyUpper)
        const match =
          digitIdx >= 0
            ? displayedOptions[digitIdx]
            : displayedOptions.find((d) => d.displayLetter === keyUpper)
        if (match) {
          e.preventDefault()
          handleOptionClick(match.originalId)
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    drawerOpen,
    summaryOpen,
    currentIndex,
    questions.length,
    isSettled,
    activeRun,
    isRevealed,
    currentQuestion,
    displayedOptions,
    currentSelected,
    autoAdvanceOnCorrect,
    onToggleFlag,
  ])

  async function copyReviewScope(scope: 'single' | 'wrong' | 'wrong_or_flagged' | 'all') {
    if (!currentQuestion) return
    cancelAutoAdvance()
    flushNote()

    let entries: ReviewEntry[] = []
    let scopeLabel = ''

    if (scope === 'single') {
      const score = currentScore ?? scoreQuestion(currentQuestion, currentSelected)
      entries = [
        {
          index: currentIndex,
          question: currentQuestion,
          selected: currentSelected,
          outcome: score.outcome,
          earnedScore: score.earnedScore,
          maxScore: score.maxScore,
          note: isSettled ? currentSettledItem?.note ?? '' : noteDraft,
          ...(isSettled && currentSettledItem?.reviewNote !== undefined
            ? { reviewNote: currentSettledItem.reviewNote }
            : {}),
          ...(isSettled && currentSettledItem?.mistakeAnnotation
            ? { mistakeAnnotation: currentSettledItem.mistakeAnnotation }
            : {}),
          flagged: currentFlagged,
          historyStat: stats.get(currentQuestion.canonicalId),
          ...(run.shuffleOptions ? { displayedOptions } : {}),
        },
      ]
      scopeLabel = `第 ${currentIndex + 1} 题单题复盘`
    } else if (settledRun) {
      const raw = settledRun.items
        .map((item, idx): ReviewEntry | null => {
          const q = qById.get(item.questionId)
          if (!q) return null
          return {
            index: idx,
            question: q,
            selected: item.selected,
            outcome: item.outcome,
            earnedScore: item.earnedScore,
            maxScore: item.maxScore,
            note: item.note,
            ...(item.questionId === currentQuestion.id && noteDraft !== item.reviewNote
              ? { reviewNote: noteDraft }
              : item.reviewNote !== undefined
                ? { reviewNote: item.reviewNote }
                : {}),
            ...(item.mistakeAnnotation ? { mistakeAnnotation: item.mistakeAnnotation } : {}),
            flagged: Boolean(item.flagged),
            historyStat: stats.get(q.canonicalId),
            ...(settledRun.shuffleOptions
              ? { displayedOptions: buildDisplayedOptions(q.options, `${settledRun.id}:${q.id}`) }
              : {}),
          }
        })
        .filter((x): x is ReviewEntry => Boolean(x))

      if (scope === 'wrong') {
        entries = raw.filter((e) => e.outcome !== 'correct')
        scopeLabel = '错题与未全对题'
      } else if (scope === 'wrong_or_flagged') {
        entries = raw.filter((e) => e.outcome !== 'correct' || Boolean(e.flagged))
        scopeLabel = '错题与存疑题'
      } else {
        entries = raw
        scopeLabel = '本轮全部题目'
      }
    }

    if (entries.length === 0) {
      onNotify('没有符合条件的题目可复制', 'info')
      return
    }

    const text = buildReviewPrompt({
      subjectName: pack.subject.name,
      runTitle: run.title,
      entries,
      kpById,
      template: progress.promptTemplate?.text,
      scopeLabel,
    })
    const ok = await copyTextToClipboard(text)
    onNotify(
      ok
        ? `已复制 ${entries.length} 题 AI 复盘内容，直接粘贴给任意 AI 即可`
        : '复制失败，请检查浏览器剪贴板权限',
      ok ? 'success' : 'error',
    )
  }

  function getOptionStateClass(optId: string): string {
    const isChosen = currentSelected.includes(optId)
    if (!isRevealed) {
      if (isChosen) return 'selected'
      if (currentExcluded.includes(optId)) return 'excluded'
      return ''
    }

    const acceptedSets =
      effectiveAcceptedAnswerSets && effectiveAcceptedAnswerSets.length > 0
        ? effectiveAcceptedAnswerSets
        : [effectiveCorrectOptionIds]
    const inAnyCorrect = acceptedSets.some((set) => set.includes(optId))

    if (isChosen && inAnyCorrect) return 'correctChoice'
    if (isChosen && !inAnyCorrect) return 'wrongChoice'
    if (!isChosen && inAnyCorrect) return 'missedCorrect'
    return ''
  }

  function renderOptionStatusMark(stateCls: string) {
    if (stateCls === 'selected') {
      return (
        <span className="optEndMark selected">
          <CheckIcon size={15} strokeWidth={2.5} />
        </span>
      )
    }
    if (stateCls === 'correctChoice') {
      return (
        <span className="optEndMark correct">
          <CheckIcon size={16} strokeWidth={2.6} />
          <span className="srOnly">已选，正确</span>
        </span>
      )
    }
    if (stateCls === 'wrongChoice') {
      return (
        <span className="optEndMark wrong">
          <XIcon size={16} strokeWidth={2.5} />
          <span className="srOnly">已选，错误</span>
        </span>
      )
    }
    if (stateCls === 'excluded') {
      return <span className="optExcludedPill">已排除</span>
    }
    if (stateCls === 'missedCorrect') {
      return (
        <span className="optMissedPill">
          {currentQuestion?.type === 'multiple_choice' ? '漏选' : '正解'}
        </span>
      )
    }
    return null
  }

  function renderNoteEditor(idSuffix: string) {
    const isSettledEditor = isSettled && Boolean(currentSettledItem)
    const statusText = noteDirty
      ? '正在保存…'
      : noteDraft.trim().length > 0
        ? `${noteDraft.length} 字 · 已保存`
        : isSettledEditor
          ? '可补充复盘内容'
          : '自动保存在本地'
    return (
      <>
        {isSettledEditor && originalSettledNote.trim() && (
          <div className="originalNoteReadonly">
            <span>首次提交笔记（只读）</span>
            <p>{originalSettledNote}</p>
          </div>
        )}
        <div className="noteHeader">
          <label htmlFor={`note-input-${idSuffix}`}>
            <EditNoteIcon size={14} />
            <span>{isSettledEditor ? '复盘补记' : '思路与笔记'}</span>
          </label>
          <span className="noteStatus">{statusText}</span>
        </div>
        <textarea
          id={`note-input-${idSuffix}`}
          className="noteTextarea"
          maxLength={12000}
          value={noteDraft}
          onFocus={() => cancelAutoAdvance()}
          onInput={(e) => handleNoteChange((e.target as HTMLTextAreaElement).value)}
          onBlur={() => flushNote()}
          placeholder={
            isSettledEditor
              ? '补充交卷后的复盘结论；不会覆盖首次提交笔记…'
              : '记录判断依据、规范口诀或易混考点（AI 复盘时会自动带上）…'
          }
        />
        {prevSavedNote && (
          <div className="prevNoteHint">
            <span>
              历史笔记：{prevSavedNote.slice(0, 68)}
              {prevSavedNote.length > 68 ? '…' : ''}
            </span>
            <button
              type="button"
              onClick={() =>
                handleNoteChange(
                  noteDraft.trim() ? `${noteDraft}

${prevSavedNote}` : prevSavedNote,
                  true,
                )
              }
            >
              引用填入
            </button>
          </div>
        )}
        {isSettledEditor &&
          currentSettledItem &&
          currentSettledItem.outcome !== 'correct' && (
            <MistakeAnnotationPanel
              key={`${run.id}:${currentQuestion.id}`}
              annotation={currentSettledItem.mistakeAnnotation}
              idSuffix={idSuffix}
              onSave={(reasons, annotationNote) =>
                onUpdateMistakeAnnotation(
                  run.id,
                  currentQuestion.id,
                  reasons,
                  annotationNote,
                )
              }
            />
          )}
      </>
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

  const progressAnswered = isSettled ? questions.length : answeredCount
  const progressPct = questions.length > 0 ? Math.round((progressAnswered / questions.length) * 100) : 0
  const qStat = stats.get(currentQuestion.canonicalId)
  const linkedKps = currentQuestion.kpIds
    .map((id) => kpById.get(id))
    .filter((k): k is NonNullable<typeof k> => Boolean(k))
  const wrongOrSkipCount = settledRun
    ? settledRun.wrongCount + settledRun.omissionCount + settledRun.skippedCount
    : 0

  const resolvedSyncState: SyncVisualState =
    syncVisualState ?? (syncConnected ? (!isOnline ? 'offline' : 'synced') : 'disconnected')
  const syncMeta = getSyncVisualMeta(resolvedSyncState)

  return (
    <div className="practiceShell" data-keyboard-open={keyboardOpen ? 'true' : 'false'}>
      {/* Sticky Top Focus Bar */}
      <header className="practiceBar">
        <div className="practiceBarInner">
          <button
            type="button"
            className="practiceBackBtn"
            aria-label="返回"
            onClick={handleExitView}
          >
            <ChevronLeftIcon size={18} />
            <span>返回</span>
          </button>

          <div className="practiceBarTitle">
            <strong>{run.title}</strong>
            <span>
              {isSettled
                ? `已完成 · ${formatScoreValue(settledRun!.totalScore)} / ${formatScoreValue(settledRun!.maxScore)} 分`
                : `已答 ${answeredCount} / ${questions.length} · 留空 ${unansweredCount}${flaggedCount > 0 ? ` · 存疑 ${flaggedCount}` : ''} · 笔记 ${noteCount} · ${activeRun!.mode === 'study' ? '逐题即看' : '模考交卷'}`}
              {resolvedSyncState === 'offline_dirty'
                ? ' · 离线暂存'
                : !isOnline
                  ? ' · 离线'
                  : ''}
            </span>
          </div>

          <div className="practiceBarRight">
            {!isSettled && (
              <PracticeTimerButton
                ref={timerRef}
                runId={run.id}
                initialElapsedMs={activeRun?.elapsedMs ?? 0}
                timerLimitSec={run.timerLimitSec}
                isSettled={isSettled}
                onPersistElapsed={(rId, ms) => onUpdateRunTimer?.(rId, { elapsedMs: ms })}
                onNotify={onNotify}
              />
            )}

            {syncConnected && onSyncNow && (
              <button
                type="button"
                className={`iconToolBtn sm syncIconBtn connected${syncMeta.modifierClass}`}
                disabled={syncing}
                onClick={() => {
                  flushNote()
                  onSyncNow()
                }}
                title={syncMeta.title}
                aria-label={syncMeta.ariaLabel}
              >
                {resolvedSyncState === 'syncing' ? (
                  <RefreshIcon size={16} className="spin" />
                ) : syncMeta.isOffline ? (
                  <CloudOffIcon size={16} />
                ) : (
                  <CloudIcon size={16} />
                )}
                <span className="syncBadgeDot" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              className="iconToolBtn sm"
              onClick={onToggleTheme}
              title={theme === 'dark' ? '切换清爽日间' : '切换护眼暗夜'}
              aria-label={theme === 'dark' ? '切换清爽日间' : '切换护眼暗夜'}
            >
              {theme === 'dark' ? <SunIcon size={16} /> : <MoonIcon size={16} />}
            </button>

            {!isSettled && (
              <button type="button" className="btn sm primary" onClick={handleSubmitClick}>
                交卷
              </button>
            )}
            {isSettled && wrongOrSkipCount > 0 && (
              <button
                type="button"
                className="btn sm ai"
                title="错题复盘"
                onClick={() => copyReviewScope('wrong')}
              >
                <SparklesIcon size={14} />
                <span className="hideOnTiny">错题复盘</span>
              </button>
            )}
          </div>
        </div>
        <div
          className="practiceProgressLine"
          role="progressbar"
          aria-label="本轮作答进度"
          aria-valuemin={0}
          aria-valuemax={questions.length}
          aria-valuenow={progressAnswered}
          aria-valuetext={isSettled ? `本轮已结算，共 ${questions.length} 题` : `已答 ${answeredCount} / ${questions.length} 题`}
        >
          <i style={{ width: `${progressPct}%` }} />
        </div>
      </header>

      {/* Responsive Study Workspace */}
      <div className="practiceWorkspace">
        {/* LEFT PANE: Reading Card, Options, Explanation */}
        <main ref={readingPaneRef} className="readingPane">
          {settledRun && (
            <SettledOverviewCard
              settledRun={settledRun}
              settledMixedCount={settledMixedCount}
              wrongOrSkipCount={wrongOrSkipCount}
              flaggedCount={flaggedCount}
              wrongAndFlaggedCount={wrongAndFlaggedCount}
              onCopyReviewScope={copyReviewScope}
              onRetestWrongFromRun={onRetestWrongFromRun}
            />
          )}

          {/* Paper-like Question Reading Card */}
          <article className="questionCard">
            {/* Metadata Header */}
            <div className="qMetaRow">
              <span className="qOrdinalBadge">
                <b>{currentIndex + 1}</b>
                <small>/ {questions.length}</small>
              </span>

              <span
                className={`typeBadge ${currentQuestion.type === 'multiple_choice' ? 'multi' : 'single'}`}
              >
                {currentQuestion.type === 'multiple_choice' ? '多选题 · 2分' : '单选题 · 1分'}
              </span>

              <span className="chip">{currentQuestion.sourceLabel}</span>

              {qStat && qStat.attemptCount > 0 && (
                <span
                  className={`chip${qStat.latestOutcome === 'wrong' ? ' wrong' : qStat.latestOutcome === 'omission' ? ' omission' : ''}`}
                >
                  做过 {qStat.attemptCount} 次 · 错 {qStat.wrongCount}
                  {qStat.omissionCount > 0 ? ` · 少选 ${qStat.omissionCount}` : ''}
                </span>
              )}

              {currentQuestion.notice && (
                <button
                  type="button"
                  className="chip warn interactive"
                  aria-expanded={noticeOpen}
                  onClick={() => {
                    cancelAutoAdvance()
                    setNoticeOpen((v) => !v)
                  }}
                >
                  <AlertTriangleIcon size={12} />
                  <span>{currentQuestion.notice.label}</span>
                  <ChevronDownIcon size={12} className={noticeOpen ? 'rotated' : undefined} />
                </button>
              )}

              <div className="qActionGroup">
                {!isSettled && activeRun && onToggleFlag && (
                  <button
                    type="button"
                    className={`qActionBtn${currentFlagged ? ' flagged' : ''}`}
                    aria-pressed={currentFlagged}
                    title="标记存疑以便交卷前复查（快捷键 F）"
                    onClick={() => onToggleFlag(activeRun.id, currentQuestion.id)}
                  >
                    <FlagIcon size={13} filled={currentFlagged} />
                    <span>{currentFlagged ? '已标疑' : '存疑'}</span>
                  </button>
                )}
                {isSettled && currentFlagged && (
                  <span className="qFlagStaticBadge">
                    <FlagIcon size={12} filled />
                    <span>曾标疑</span>
                  </span>
                )}
                {onToggleStar && (
                  <button
                    type="button"
                    className={`qActionBtn${currentStarred ? ' starred' : ''}`}
                    aria-pressed={currentStarred}
                    title={currentStarred ? '取消收藏' : '加入收藏夹'}
                    onClick={() => onToggleStar(currentQuestion.canonicalId)}
                  >
                    <StarIcon size={13} filled={currentStarred} />
                    <span>{currentStarred ? '已收藏' : '收藏'}</span>
                  </button>
                )}
              </div>
            </div>

            {currentQuestion.notice && noticeOpen && (
              <div className="noticePanel">
                <strong>{currentQuestion.notice.label}：</strong>
                {currentQuestion.notice.detail}
              </div>
            )}

            {/* Question Stem */}
            <QuestionStem
              key={currentQuestion.id}
              stem={currentQuestion.stem}
              imagePaths={currentQuestion.imagePaths}
              onOpenImage={cancelAutoAdvance}
            />

            {/* Options */}
            <div className="optionsList" role="group" aria-label="题目选项">
              {displayedOptions.map((item) => {
                const opt = item.option
                const stateCls = getOptionStateClass(item.originalId)
                const isSelected = currentSelected.includes(item.originalId)
                const showOriginalTag = Boolean(isRevealed && run.shuffleOptions)

                const buttonEl = (
                  <button
                    key={item.originalId}
                    type="button"
                    className={`optBtn ${stateCls}`}
                    aria-pressed={isSelected}
                    disabled={isRevealed}
                    onClick={() => handleOptionButtonClick(item.originalId)}
                    onContextMenu={(e) => {
                      if (!isRevealed) {
                        e.preventDefault()
                        handleToggleExclude(item.originalId)
                      }
                    }}
                  >
                    <span className="optLetter">{item.displayLetter}</span>
                    <span className="optContent">
                      <span className="optText">{opt.text}</span>
                      {opt.imagePath && (
                        <img
                          src={opt.imagePath}
                          alt={`选项 ${item.displayLetter} 配图`}
                          className="optImage"
                          loading="lazy"
                        />
                      )}
                    </span>
                    {showOriginalTag && (
                      <span className="optOrigTag">原{item.originalId}</span>
                    )}
                    {renderOptionStatusMark(stateCls)}
                  </button>
                )

                if (!opt.imagePath) return buttonEl

                return (
                  <div key={item.originalId} className="optRow">
                    {buttonEl}
                    <button
                      type="button"
                      className="btn sm soft optZoomBtn"
                      aria-label={`查看选项 ${item.displayLetter} 配图大图`}
                      onClick={(e) => {
                        cancelAutoAdvance()
                        setZoomOptImage({
                          src: opt.imagePath!,
                          alt: `选项 ${item.displayLetter} 配图`,
                          triggerEl: e.currentTarget,
                        })
                      }}
                    >
                      大图
                    </button>
                  </div>
                )
              })}
            </div>
            {zoomOptImage && (
              <ImageLightbox
                src={zoomOptImage.src}
                alt={zoomOptImage.alt}
                triggerEl={zoomOptImage.triggerEl}
                onClose={() => setZoomOptImage(null)}
              />
            )}

            {/* Study Mode Check Button */}
            {!isSettled && activeRun?.mode === 'study' && !isRevealed && (
              <div className="studyCheckWrap">
                <button
                  type="button"
                  className="btn lg primary full"
                  disabled={currentSelected.length === 0}
                  onClick={handleCheckCurrentInStudyMode}
                >
                  <CheckCircleIcon size={17} />
                  <span>核对本题答案</span>
                </button>
                {onToggleAutoAdvance && (
                  <div className="studyAutoAdvanceBar">
                    <button
                      type="button"
                      className={`shuffleToggleChip${autoAdvanceOnCorrect ? ' active' : ''}`}
                      aria-pressed={autoAdvanceOnCorrect}
                      onClick={onToggleAutoAdvance}
                    >
                      <FastForwardIcon size={13} />
                      <span>答对自动跳题</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Desktop Question Card Footer Navigation (>= 960px) */}
            <div className="desktopCardNav">
              <button
                type="button"
                className="btn soft"
                disabled={currentIndex === 0}
                onClick={() => goToIndex(currentIndex - 1)}
              >
                <ChevronLeftIcon size={16} />
                <span>上一题</span>
              </button>

              {currentIndex < questions.length - 1 ? (
                <button
                  type="button"
                  className="btn primary desktopNextBtn"
                  onClick={() => goToIndex(currentIndex + 1)}
                >
                  <span>下一题</span>
                  <ChevronRightIcon size={16} />
                </button>
              ) : !isSettled ? (
                <button
                  type="button"
                  className="btn primary desktopNextBtn"
                  onClick={handleSubmitClick}
                >
                  查看交卷摘要
                </button>
              ) : (
                <button
                  type="button"
                  className="btn ai desktopNextBtn"
                  onClick={() => copyReviewScope(wrongOrSkipCount > 0 ? 'wrong' : 'single')}
                >
                  <SparklesIcon size={15} />
                  <span>复制 AI 复盘</span>
                </button>
              )}
            </div>
          </article>

          {isRevealed && currentScore && (
            <ResultExplanationPanel
              pack={pack}
              stats={stats}
              currentQuestion={currentQuestion}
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
              onStartKpPractice={onStartRun ? handleStartKpPractice : undefined}
            />
          )}

          {/* Mobile Inline Reasoning / Note Editor */}
          {!isDesktop && (
            <section className="mobileNoteSection" aria-label="思路、笔记与错因复盘">
              {renderNoteEditor('mobile')}
            </section>
          )}
        </main>

        {/* RIGHT PANE (Desktop Split-Screen Study Companion >= 960px) */}
        {isDesktop && (
        <aside className="sidePane" aria-label="题卡与笔记栏">
          <div className="sideCard sidePaneGridBox">
            <div className="sideCardHead">
              <span className="sideCardTitle">
                <GridIcon size={14} />
                <span>
                  答题卡（{answeredCount}/{questions.length}）
                </span>
              </span>
              <div className="modeSegment compact" role="group" aria-label="筛选答题卡题号">
                {(
                  [
                    ['all', '全'],
                    ['wrong', '错'],
                    ['flagged', '疑'],
                    ['notes', '记'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={gridFilter === k}
                    className={gridFilter === k ? 'active' : ''}
                    onClick={() => setGridFilter(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <div className="sidePaneGridScroll">
              <QuestionGridPanel
                questions={questions}
                currentIndex={currentIndex}
                currentQuestionId={currentQuestion.id}
                noteDraft={noteDraft}
                gridFilter={gridFilter}
                activeRun={activeRun}
                settledByQid={settledByQid}
                onSelectIndex={goToIndex}
              />
            </div>
          </div>

          <div className="sideCard sidePaneNoteBox">{renderNoteEditor('desktop')}</div>

          <div className="sidePaneFooter">
            {!isSettled && activeRun?.mode === 'study' && !isRevealed && (
              <button
                type="button"
                className="btn primary full"
                disabled={currentSelected.length === 0}
                onClick={handleCheckCurrentInStudyMode}
              >
                <CheckCircleIcon size={16} />
                <span>核对本题答案</span>
              </button>
            )}

            {!isSettled && (
              <button type="button" className="btn primary full" onClick={handleSubmitClick}>
                检查并交卷（已答 {answeredCount}/{questions.length}）
              </button>
            )}

            {isRevealed && (
              <button
                type="button"
                className="btn ai full"
                onClick={() => copyReviewScope('single')}
              >
                <SparklesIcon size={15} />
                <span>复制本题 AI 复盘</span>
              </button>
            )}

            <div className="shortcutHint">快捷键：A–E / 1–5 选项 · Enter 核对/下题 · F 标疑 · 双击 / 右键排除 · ← / → 切题</div>
          </div>
        </aside>
        )}
      </div>

      {/* Mobile Bottom Dock (< 960px) */}
      <footer className="mobileDock">
        <div className="mobileDockMain">
          <button
            type="button"
            className="btn soft"
            disabled={currentIndex === 0}
            onClick={() => goToIndex(currentIndex - 1)}
          >
            <ChevronLeftIcon size={17} />
            <span>上一题</span>
          </button>

          <button
            ref={drawerTriggerRef}
            type="button"
            className="btn dockGridBtn"
            onClick={() => {
              cancelAutoAdvance()
              setDrawerOpen(true)
            }}
            aria-label={`打开答题卡 ${currentIndex + 1} / ${questions.length}`}
            aria-expanded={drawerOpen}
          >
            <GridIcon size={15} />
            <span>
              {currentIndex + 1} / {questions.length}
            </span>
          </button>

          {currentIndex < questions.length - 1 ? (
            <button
              type="button"
              className="btn primary"
              onClick={() => goToIndex(currentIndex + 1)}
            >
              <span>下一题</span>
              <ChevronRightIcon size={17} />
            </button>
          ) : !isSettled ? (
            <button type="button" className="btn primary" onClick={handleSubmitClick}>
              查看摘要
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={() => copyReviewScope(wrongOrSkipCount > 0 ? 'wrong' : 'single')}
            >
              <SparklesIcon size={15} />
              <span>AI 复盘</span>
            </button>
          )}
        </div>

        <div className="mobileDockSub">
          {!isSettled && (
            <button type="button" onClick={handleSubmitClick}>
              查看交卷摘要（已答 {answeredCount}/{questions.length}）
            </button>
          )}
          {isRevealed && (
            <button type="button" onClick={() => copyReviewScope('single')}>
              复制本题 AI 复盘
            </button>
          )}
        </div>
      </footer>

      {/* Mobile Question Grid Drawer */}
      {drawerOpen && (
        <div className="drawerBackdrop" onClick={() => setDrawerOpen(false)}>
          <div
            ref={drawerSheetRef}
            className="drawerSheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="practice-drawer-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="drawerHandle" aria-hidden="true" />
            <div className="drawerHead">
              <strong id="practice-drawer-title">
                答题卡（已答 {answeredCount} / {questions.length}）
              </strong>
              <button
                ref={drawerCloseBtnRef}
                type="button"
                className="iconToolBtn sm"
                aria-label="关闭答题卡"
                onClick={() => setDrawerOpen(false)}
              >
                <XIcon size={16} />
              </button>
            </div>
            <div className="pillTabs" style={{ marginBottom: 14 }} role="group" aria-label="筛选题号">
              {(
                [
                  ['all', '全部'],
                  ['wrong', '错题'],
                  ['flagged', '存疑'],
                  ['notes', '笔记'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={gridFilter === k}
                  className={`pillTab${gridFilter === k ? ' active' : ''}`}
                  onClick={() => setGridFilter(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="drawerBody">
              <QuestionGridPanel
                questions={questions}
                currentIndex={currentIndex}
                currentQuestionId={currentQuestion.id}
                noteDraft={noteDraft}
                gridFilter={gridFilter}
                activeRun={activeRun}
                settledByQid={settledByQid}
                onSelectIndex={(idx) => {
                  goToIndex(idx)
                  setDrawerOpen(false)
                }}
              />
            </div>
          </div>
        </div>
      )}

      <SubmitSummaryModal
        open={summaryOpen}
        activeRun={activeRun}
        isSettled={isSettled}
        questions={questions}
        currentQuestionId={currentQuestion.id}
        noteDraft={noteDraft}
        answeredCount={answeredCount}
        unansweredCount={unansweredCount}
        flaggedCount={flaggedCount}
        noteCount={noteCount}
        triggerEl={summaryTriggerRef.current}
        fallbackRestoreRef={summaryTriggerRef}
        onClose={() => setSummaryOpen(false)}
        onEditQuestion={handleSummaryEdit}
        onConfirmSubmit={handleFinalSubmit}
      />
    </div>
  )
}
