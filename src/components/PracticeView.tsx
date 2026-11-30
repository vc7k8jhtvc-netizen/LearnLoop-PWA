import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  DraftItem,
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
  formatCorrectAnswer,
  normalizeOptionIds,
  scoreQuestion,
} from '../lib/scoring'
import { buildReviewPrompt, copyTextToClipboard, type ReviewEntry } from '../lib/prompt'
import { getSyncVisualMeta } from '../lib/autoSync'
import {
  buildDisplayedOptions,
  formatDisplayedAnswerIds,
  formatDisplayedCorrectAnswer,
} from '../lib/shuffle'
import { useDebouncedNote } from '../hooks/useDebouncedNote'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe'
import { ImageLightbox } from './ImageLightbox'
import { ExplanationText } from './ExplanationText'
import { QuestionStem } from './QuestionStem'
import {
  AlertTriangleIcon,
  AwardIcon,
  BookmarkIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  CloudOffIcon,
  EditNoteIcon,
  FastForwardIcon,
  GridIcon,
  MoonIcon,
  RefreshIcon,
  RotateCcwIcon,
  SparklesIcon,
  SunIcon,
  TargetIcon,
  XCircleIcon,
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
  onChangeIndex: (runId: string, index: number) => void
  onSubmitRun: (runId: string) => void
  onUpdateSettledNote: (runId: string, questionId: number, canonicalId: number, note: string) => void
  onRetestWrongFromRun: (run: SettledRun) => void
  onExit: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

type GridFilter = 'all' | 'wrong' | 'notes'

const AUTO_ADVANCE_DELAY_MS = 900

function formatScoreValue(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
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
  onChangeIndex,
  onSubmitRun,
  onUpdateSettledNote,
  onRetestWrongFromRun,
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

  const autoAdvanceTimerRef = useRef<number | null>(null)
  const readingPaneRef = useRef<HTMLDivElement | null>(null)
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null)
  const drawerSheetRef = useRef<HTMLDivElement | null>(null)
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null)
  const summarySheetRef = useRef<HTMLDivElement | null>(null)
  const summaryCloseBtnRef = useRef<HTMLButtonElement | null>(null)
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
  const committedNote = isSettled ? currentSettledItem?.note ?? '' : currentDraft?.note ?? ''

  const { noteDraft, noteDirty, handleNoteInput: commitDebouncedNoteInput, flushNote } = useDebouncedNote({
    runId: run.id,
    questionId: currentQuestion?.id,
    canonicalId: currentQuestion?.canonicalId,
    isSettled,
    committedNote,
    onCommitActiveNote: (rId, qId, note) => onUpdateDraft(rId, qId, { note }),
    onCommitSettledNote: onUpdateSettledNote,
  })

  // Reset transient per-run UI state when switching runs or transitioning active -> settled
  useEffect(() => {
    cancelAutoAdvance()
    setSettledIdx(0)
    setGridFilter('all')
    setDrawerOpen(false)
    setSummaryOpen(false)
  }, [run.id, isSettled])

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

  useFocusTrap({
    active: summaryOpen && Boolean(activeRun) && !isSettled,
    containerRef: summarySheetRef,
    initialFocusRef: summaryCloseBtnRef,
    triggerEl: summaryTriggerRef.current,
    fallbackRestoreRef: summaryTriggerRef,
    onEscape: () => setSummaryOpen(false),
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
        label: currentMatchType === 'omission_only'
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

  const summaryEntries = useMemo(() => {
    if (!summaryOpen || !activeRun || isSettled) return []
    return questions.map((question, index) => {
      const draft = activeRun.drafts[question.id]
      const selected = draft?.selected ?? []
      const note = question.id === currentQuestion?.id ? noteDraft : draft?.note ?? ''
      const displayed = buildDisplayedOptions(
        question.options,
        run.shuffleOptions ? `${run.id}:${question.id}` : undefined,
      )
      return {
        index,
        question,
        selected,
        note,
        answerLabel: selected.length > 0 ? formatDisplayedAnswerIds(selected, displayed) : '',
      }
    })
  }, [
    summaryOpen,
    activeRun,
    isSettled,
    questions,
    currentQuestion?.id,
    noteDraft,
    run.shuffleOptions,
    run.id,
  ])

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
    summaryTriggerRef.current = document.activeElement as HTMLElement | null
    setDrawerOpen(false)
    setSummaryOpen(true)
  }

  function handleFinalSubmit() {
    if (!activeRun) return
    cancelAutoAdvance()
    flushNote()
    setSummaryOpen(false)
    onSubmitRun(activeRun.id)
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

  // Desktop keyboard shortcuts (ignored inside inputs/textareas or modal dialogs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (drawerOpen || summaryOpen) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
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
      if (e.key === 'Enter' && !isSettled && activeRun) {
        if (target && (target.tagName === 'BUTTON' || target.tagName === 'A' || target.closest('button, a'))) {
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
    settledRun,
    isRevealed,
    currentQuestion,
    displayedOptions,
    currentSelected,
    currentExcluded,
    autoAdvanceOnCorrect,
  ])

  async function copyReviewScope(scope: 'single' | 'wrong' | 'all') {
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
          note: noteDraft,
          ...(run.shuffleOptions ? { displayedOptions } : {}),
        },
      ]
      scopeLabel = `第 ${currentIndex + 1} 题单题复盘`
    } else if (settledRun) {
      const raw = settledRun.items
        .map((item, idx) => {
          const q = qById.get(item.questionId)
          if (!q) return null
          return {
            index: idx,
            question: q,
            selected: item.selected,
            outcome: item.outcome,
            earnedScore: item.earnedScore,
            maxScore: item.maxScore,
            note: item.questionId === currentQuestion.id ? noteDraft : item.note,
            ...(settledRun.shuffleOptions
              ? { displayedOptions: buildDisplayedOptions(q.options, `${settledRun.id}:${q.id}`) }
              : {}),
          }
        })
        .filter((x): x is ReviewEntry => Boolean(x))

      entries = scope === 'wrong' ? raw.filter((e) => e.outcome !== 'correct') : raw
      scopeLabel = scope === 'wrong' ? '错题与未全对题' : '本轮全部题目'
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

  function renderQuestionGrid(onPick?: () => void) {
    const buttons = questions
      .map((q, idx) => {
          const settledItem = settledByQid.get(q.id)
          const draft = activeRun?.drafts[q.id]
          const noteText =
            q.id === currentQuestion?.id ? noteDraft : settledItem?.note ?? draft?.note ?? ''
          const hasNote = Boolean(noteText.trim())

          if (gridFilter === 'wrong') {
            const out =
              settledItem?.outcome ??
              (draft?.revealed ? scoreQuestion(q, draft.selected).outcome : undefined)
            if (!out || out === 'correct') return null
          }
          if (gridFilter === 'notes' && !hasNote) return null

          let stateClass = ''
          if (settledItem) {
            stateClass = settledItem.outcome === 'skipped' ? '' : settledItem.outcome
          } else if (draft?.revealed && activeRun?.mode === 'study') {
            const res = scoreQuestion(q, draft.selected)
            stateClass = res.outcome === 'skipped' ? '' : res.outcome
          } else if (draft && draft.selected.length > 0) {
            stateClass = 'answered'
          }

          return (
            <button
              key={q.id}
              type="button"
              className={`qGridBtn ${stateClass}${idx === currentIndex ? ' current' : ''}${hasNote ? ' hasNote' : ''}`}
              aria-current={idx === currentIndex ? 'step' : undefined}
              aria-label={`跳到第 ${idx + 1} 题`}
              onClick={() => {
                goToIndex(idx)
                onPick?.()
              }}
            >
              {idx + 1}
            </button>
          )
        })
      .filter(Boolean)

    if (buttons.length === 0) {
      return <div className="emptyState">当前筛选条件下暂无题目</div>
    }
    return <div className="qGrid">{buttons}</div>
  }

  function renderNoteEditor(idSuffix: string) {
    const statusText = noteDirty
      ? '正在保存…'
      : noteDraft.trim().length > 0
        ? `${noteDraft.length} 字 · 已保存`
        : '自动保存在本地'
    return (
      <>
        <div className="noteHeader">
          <label htmlFor={`note-input-${idSuffix}`}>
            <EditNoteIcon size={14} />
            <span>思路与笔记</span>
          </label>
          <span className="noteStatus">{statusText}</span>
        </div>
        <textarea
          id={`note-input-${idSuffix}`}
          className="noteTextarea"
          value={noteDraft}
          onFocus={() => cancelAutoAdvance()}
          onInput={(e) => handleNoteChange((e.target as HTMLTextAreaElement).value)}
          onBlur={() => flushNote()}
          placeholder="记录判断依据、规范口诀或易混考点（AI 复盘时会自动带上）…"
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
                  noteDraft.trim() ? `${noteDraft}\n\n${prevSavedNote}` : prevSavedNote,
                  true,
                )
              }
            >
              引用填入
            </button>
          </div>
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

  // Settled overview ring & 60% passing-line feedback (72/120 official exam vs scoped reference line)
  const settledRatio =
    settledRun && settledRun.maxScore > 0 ? settledRun.totalScore / settledRun.maxScore : 0
  const settledPct = Math.round(settledRatio * 100)
  const settledPassed = settledRatio >= 0.6
  const isStandardFullExam = Boolean(settledRun && settledRun.maxScore === 120)
  const passLineScore = settledRun ? Math.ceil(settledRun.maxScore * 0.6 * 10) / 10 : 0
  const gapToPass = settledRun
    ? Math.max(0, Math.round((passLineScore - settledRun.totalScore) * 10) / 10)
    : 0
  const passLineLabel = isStandardFullExam
    ? '官方及格线 72 分'
    : `本轮 60% 参考线（${formatScoreValue(passLineScore)}分）`
  const passHeadline =
    settledPct >= 80
      ? `表现出色！远超${passLineLabel}`
      : settledPassed
        ? `已达${passLineLabel}，稳步推进`
        : `距${passLineLabel}差 ${formatScoreValue(gapToPass)} 分`

  const sRingR = 38
  const sRingC = 2 * Math.PI * sRingR
  const sRingOffset = sRingC * (1 - Math.min(1, settledRatio))
  const resolvedSyncState: SyncVisualState =
    syncVisualState ?? (syncConnected ? (!isOnline ? 'offline' : 'synced') : 'disconnected')
  const syncMeta = getSyncVisualMeta(resolvedSyncState)

  return (
    <div className="practiceShell" data-keyboard-open={keyboardOpen ? 'true' : 'false'}>
      {/* Sticky Top Focus Bar */}
      <header className="practiceBar">
        <div className="practiceBarInner">
          <button type="button" className="practiceBackBtn" onClick={handleExitView}>
            <ChevronLeftIcon size={18} />
            <span>返回</span>
          </button>

          <div className="practiceBarTitle">
            <strong>{run.title}</strong>
            <span>
              {isSettled
                ? `已完成 · ${formatScoreValue(settledRun!.totalScore)} / ${formatScoreValue(settledRun!.maxScore)} 分`
                : `已答 ${answeredCount} / ${questions.length} · 留空 ${unansweredCount} · 笔记 ${noteCount} · ${activeRun!.mode === 'study' ? '逐题即看' : '模考交卷'}`}
              {resolvedSyncState === 'offline_dirty'
                ? ' · 离线暂存'
                : !isOnline
                  ? ' · 离线'
                  : ''}
            </span>
          </div>

          <div className="practiceBarRight">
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
          {/* Settled Report Card */}
          {settledRun && (
            <section
              className={`settledOverview ${settledPassed ? 'passed' : 'needsWork'}`}
              aria-label="本轮成绩报告"
            >
              <div className="settledTopRow">
                <div className="settledRingWrap">
                  <svg width="92" height="92" viewBox="0 0 92 92" className="progressRingSvg" aria-hidden="true">
                    <circle cx="46" cy="46" r={sRingR} className="progressRingBg" />
                    <circle
                      cx="46"
                      cy="46"
                      r={sRingR}
                      className={`settledRingFill ${settledPassed ? 'pass' : 'warn'}`}
                      stroke-dasharray={sRingC}
                      stroke-dashoffset={sRingOffset}
                    />
                  </svg>
                  <div className="progressRingCenter">
                    <strong>{settledPct}%</strong>
                    <span>得分率</span>
                  </div>
                </div>

                <div className="settledSummaryMain">
                  <div className={`passStatusHeadline ${settledPassed ? 'pass' : 'warn'}`}>
                    {settledPassed ? <AwardIcon size={17} /> : <TargetIcon size={17} />}
                    <span>{passHeadline}</span>
                  </div>

                  <div className="settledScoreLine">
                    <strong>{formatScoreValue(settledRun.totalScore)}</strong>
                    <span>/ {formatScoreValue(settledRun.maxScore)} 分</span>
                  </div>

                  <div className="settledMiniStats">
                    <span className="chip correct">正确 {settledRun.correctCount}</span>
                    <span className="chip omission">少选 {settledRun.omissionCount}</span>
                    <span className="chip wrong">错误 {settledRun.wrongCount}</span>
                    {settledMixedCount > 0 && (
                      <span className="chip wrong">其中错漏混合 {settledMixedCount}</span>
                    )}
                    {settledRun.skippedCount > 0 && (
                      <span className="chip">未答 {settledRun.skippedCount}</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="settledActionRow">
                {wrongOrSkipCount > 0 && (
                  <button
                    type="button"
                    className="btn sm primary"
                    onClick={() => copyReviewScope('wrong')}
                  >
                    <SparklesIcon size={14} />
                    <span>复制错题 AI 复盘 ({wrongOrSkipCount})</span>
                  </button>
                )}
                {wrongOrSkipCount > 0 && (
                  <button
                    type="button"
                    className="btn sm soft"
                    onClick={() => onRetestWrongFromRun(settledRun)}
                  >
                    <RotateCcwIcon size={13} />
                    <span>重练错题</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() => copyReviewScope('all')}
                >
                  复制整轮 ({settledRun.items.length})
                </button>
              </div>
            </section>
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

          {/* Revealed Result, Explanation & Linked Lecture KPs */}
          {isRevealed && currentScore && (() => {
            const settledCorrectLabel = formatCorrectAnswer(
              effectiveCorrectOptionIds,
              effectiveAcceptedAnswerSets,
            )
            const packCorrectLabel = formatCorrectAnswer(
              currentQuestion.correctOptionIds,
              currentQuestion.acceptedAnswerSets,
            )
            const hasErrataDiff = Boolean(
              isSettled && currentSettledItem && packCorrectLabel !== settledCorrectLabel,
            )
            return (
            <section className="resultPanel" aria-label="解析与关联讲义">
              <div className={`resultBanner ${currentScore.outcome}`}>
                <div className="resultVerdict">
                  <span className="resultVerdictIcon">
                    {currentScore.outcome === 'correct' ? (
                      <CheckCircleIcon size={20} />
                    ) : currentScore.outcome === 'wrong' ? (
                      <XCircleIcon size={20} />
                    ) : (
                      <AlertTriangleIcon size={20} />
                    )}
                  </span>
                  <div>
                    <strong>{currentScore.label}</strong>
                    <div className="answerCompareRow">
                      <span>
                        参考答案
                        <b className="ansPill correct">
                          {run.shuffleOptions
                            ? formatDisplayedCorrectAnswer(
                                effectiveCorrectOptionIds,
                                effectiveAcceptedAnswerSets,
                                displayedOptions,
                              )
                            : settledCorrectLabel}
                        </b>
                        {run.shuffleOptions && (
                          <small className="origAnsHint">（原卷 {settledCorrectLabel}）</small>
                        )}
                        {hasErrataDiff && (
                          <small className="origAnsHint">
                            （题库勘误：
                            {run.shuffleOptions
                              ? `${formatDisplayedCorrectAnswer(
                                  currentQuestion.correctOptionIds,
                                  currentQuestion.acceptedAnswerSets,
                                  displayedOptions,
                                )} / 原卷 ${packCorrectLabel}`
                              : packCorrectLabel}
                            ）
                          </small>
                        )}
                      </span>
                      <span>
                        你的作答
                        <b className={`ansPill ${currentScore.outcome}`}>
                          {currentSelected.length > 0
                            ? run.shuffleOptions
                              ? formatDisplayedAnswerIds(currentSelected, displayedOptions)
                              : normalizeOptionIds(currentSelected).join('')
                            : '未作答'}
                        </b>
                        {run.shuffleOptions && currentSelected.length > 0 && (
                          <small className="origAnsHint">
                            （原卷 {normalizeOptionIds(currentSelected).join('')}）
                          </small>
                        )}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="resultBannerActions">
                  {autoAdvancePending && (
                    <div className="autoAdvanceNotice" role="status">
                      <span>答对了，即将跳转下一题…</span>
                      <button
                        type="button"
                        className="btn sm ghost"
                        onClick={cancelAutoAdvance}
                      >
                        留在本题
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    className="btn sm ai"
                    onClick={() => copyReviewScope('single')}
                  >
                    <SparklesIcon size={14} />
                    <span>AI 复盘本题</span>
                  </button>
                </div>
              </div>

              <div className="explanationBody">
                <div className="explanationHeading">参考解析</div>
                <ExplanationText
                  text={
                    currentQuestion.explanation.trim() ||
                    '题源暂未提供解析，可点击上方 AI 复盘深度拆解本题。'
                  }
                />

                {linkedKps.length > 0 && (
                  <div className="kpChipsBlock" aria-label="关联讲义考点">
                    {linkedKps.map((kp) => {
                      const pages =
                        kp.pageStart !== null
                          ? kp.pageEnd && kp.pageEnd !== kp.pageStart
                            ? `P${kp.pageStart}–P${kp.pageEnd}`
                            : `P${kp.pageStart}`
                          : ''
                      return (
                        <span key={kp.id} className="kpTagChip">
                          <BookmarkIcon size={12} />
                          <span>{kp.title}</span>
                          {pages && <em>{pages}</em>}
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>
            </section>
            )
          })()}

          {/* Mobile Inline Reasoning / Note Editor */}
          <section className="mobileNoteSection" aria-label="思路与笔记">
            {renderNoteEditor('mobile')}
          </section>
        </main>

        {/* RIGHT PANE (Desktop Split-Screen Study Companion >= 960px) */}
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
            <div className="sidePaneGridScroll">{renderQuestionGrid()}</div>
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

            <div className="shortcutHint">快捷键：A–E 选项 · 双击 / 右键排除 · ← / → 切题</div>
          </div>
        </aside>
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
                  ['wrong', '错题 / 少选'],
                  ['notes', '有笔记'],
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
            <div className="drawerBody">{renderQuestionGrid(() => setDrawerOpen(false))}</div>
          </div>
        </div>
      )}

      {/* Pre-submit summary: edit answers before final scoring */}
      {summaryOpen && activeRun && !isSettled && (
        <div
          className="summaryBackdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setSummaryOpen(false)
          }}
        >
          <section
            ref={summarySheetRef}
            className="summarySheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="practice-summary-title"
            aria-describedby="practice-summary-description"
          >
            <header className="summaryHead">
              <div className="summaryHeadTop">
                <div>
                  <span className="summaryEyebrow">交卷前核对</span>
                  <h2 id="practice-summary-title">确认本轮作答</h2>
                </div>
                <button
                  ref={summaryCloseBtnRef}
                  type="button"
                  className="iconToolBtn sm"
                  aria-label="关闭交卷摘要"
                  onClick={() => setSummaryOpen(false)}
                >
                  <XIcon size={16} />
                </button>
              </div>

              <p id="practice-summary-description" className="summaryIntro">
                {unansweredCount > 0
                  ? `还有 ${unansweredCount} 题留空，交卷后将按跳过计分。请先核对题号和笔记。`
                  : '全部题目均已作答。交卷后将固定本轮成绩与作答（交卷后仍可继续补充笔记）。'}
              </p>

              <div className="summaryStats" aria-label="本轮作答统计">
                <div className="summaryStat">
                  <strong>{answeredCount}</strong>
                  <span>已答 / {questions.length}</span>
                </div>
                <div className={`summaryStat${unansweredCount > 0 ? ' warn' : ''}`}>
                  <strong>{unansweredCount}</strong>
                  <span>留空</span>
                </div>
                <div className="summaryStat notes">
                  <strong>{noteCount}</strong>
                  <span>有笔记</span>
                </div>
              </div>
            </header>

            <div className="summaryBody">
              {summaryEntries.map((entry) => {
                const compactStem = entry.question.stem.replace(/\s+/g, ' ').trim()
                return (
                  <button
                    key={entry.question.id}
                    type="button"
                    className={`summaryItem${entry.answerLabel ? '' : ' unanswered'}`}
                    onClick={() => handleSummaryEdit(entry.index)}
                  >
                    <span className="summaryItemNo">{entry.index + 1}</span>
                    <span className="summaryItemMain">
                      <span className="summaryItemTop">
                        <span className="summaryType">
                          {entry.question.type === 'multiple_choice' ? '多选' : '单选'}
                        </span>
                        <span className={`summaryStatus${entry.answerLabel ? ' answered' : ''}`}>
                          {entry.answerLabel ? '已答' : '留空'}
                        </span>
                      </span>
                      <span className="summaryStem">
                        {compactStem.slice(0, 120)}
                        {compactStem.length > 120 ? '…' : ''}
                      </span>
                      <span className="summaryAnswer">
                        作答 <b>{entry.answerLabel || '未作答'}</b>
                      </span>
                      {entry.note.trim() && (
                        <span className="summaryNote">笔记：{entry.note}</span>
                      )}
                    </span>
                    <span className="summaryEditText">修改</span>
                  </button>
                )
              })}
            </div>

            <footer className="summaryFooter">
              <button
                type="button"
                className="btn soft summaryBackEdit"
                onClick={() => setSummaryOpen(false)}
              >
                返回修改
              </button>
              <button type="button" className="btn primary summarySubmit" onClick={handleFinalSubmit}>
                确认交卷
              </button>
            </footer>
          </section>
        </div>
      )}
    </div>
  )
}
