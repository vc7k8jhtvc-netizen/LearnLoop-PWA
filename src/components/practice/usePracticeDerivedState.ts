import { useMemo } from 'preact/hooks'
import type { AiGradeQuestionScore } from '../../lib/aiGradeBinding'
import {
  classifyAnswer,
  formatAnswerMatchLabel,
  getQuestionMaxScore,
  isDraftAnswered,
  isSettledItemAnswered,
  isSettledItemPending,
  isSubjectiveQuestion,
  scoreQuestion,
  scoreSubjectiveQuestion,
} from '../../lib/scoring'
import { buildDisplayedOptions } from '../../lib/shuffle'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  CaseMaterial,
  DraftItem,
  Question,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../../types'

interface UsePracticeDerivedStateParams {
  pack: SubjectPack
  activeRun?: ActiveRun
  settledRun?: SettledRun
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  settledIdx: number
}

export interface CountPracticeRunNotesParams {
  questions: readonly Question[]
  activeRun?: ActiveRun
  settledRun?: SettledRun
  currentQuestionId?: number
  currentNoteDraft?: string
}

/**
 * Counts questions with a note or settled review note, preferring the live draft
 * for the current question so header counts update before debounced persistence.
 */
export function countPracticeRunNotes({
  questions,
  activeRun,
  settledRun,
  currentQuestionId,
  currentNoteDraft,
}: CountPracticeRunNotesParams): number {
  if (settledRun) {
    let count = 0
    for (const item of settledRun.items) {
      const isCurrent = currentQuestionId !== undefined && item.questionId === currentQuestionId
      const hasOriginal = item.note.trim().length > 0
      const reviewNote = isCurrent ? (currentNoteDraft ?? item.reviewNote ?? '') : (item.reviewNote ?? '')
      if (hasOriginal || reviewNote.trim().length > 0) count += 1
    }
    return count
  }
  if (!activeRun) return 0
  let count = 0
  for (const question of questions) {
    const isCurrent = currentQuestionId !== undefined && question.id === currentQuestionId
    const note = isCurrent
      ? (currentNoteDraft ?? activeRun.drafts[question.id]?.note ?? '')
      : (activeRun.drafts[question.id]?.note ?? '')
    if (note.trim().length > 0) count += 1
  }
  return count
}

/**
 * Derives current question, case material, displayed options, answer/score evaluations,
 * and progress counters for an active or settled practice run.
 */
export function usePracticeDerivedState({
  pack,
  activeRun,
  settledRun,
  progress,
  stats,
  settledIdx,
}: UsePracticeDerivedStateParams) {
  const isSettled = Boolean(settledRun)
  const run = (settledRun ?? activeRun)!

  const qById = useMemo(() => new Map(pack.questions.map((q) => [q.id, q])), [pack])
  const kpById = useMemo(() => new Map(pack.knowledgePoints.map((k) => [k.id, k])), [pack])
  const caseMaterialsById = useMemo(
    () => new Map<string, CaseMaterial>((pack.caseMaterials ?? []).map((cm) => [cm.id, cm])),
    [pack.caseMaterials],
  )

  const questions: Question[] = useMemo(
    () => run.questionIds.map((id) => qById.get(id)).filter((q): q is Question => Boolean(q)),
    [run.questionIds, qById],
  )
  const missingQuestionCount = useMemo(
    () => (activeRun ? activeRun.questionIds.filter((id) => !qById.has(id)).length : 0),
    [activeRun, qById],
  )

  const hasSubjectiveQuestions = useMemo(() => questions.some((q) => q.type === 'short_answer'), [questions])
  const resolvedSettledItems = useMemo(() => {
    if (!settledRun) return []
    const resolvedQuestionIds = new Set(questions.map((question) => question.id))
    return settledRun.items.filter((item) => resolvedQuestionIds.has(item.questionId))
  }, [settledRun, questions])

  const rawIndex =
    activeRun && !isSettled
      ? activeRun.questionIds.slice(0, activeRun.currentIndex).filter((id) => qById.has(id)).length
      : settledIdx
  const currentIndex = questions.length > 0 ? Math.max(0, Math.min(rawIndex, questions.length - 1)) : 0

  const settledByQid = useMemo(() => {
    const map = new Map<number, SettledItem>()
    if (settledRun) {
      for (const item of settledRun.items) map.set(item.questionId, item)
    }
    return map
  }, [settledRun])

  const currentQuestion = questions[currentIndex]
  const activeCaseMaterial = currentQuestion?.caseId ? caseMaterialsById.get(currentQuestion.caseId) : undefined

  const displayedOptions = useMemo(
    () =>
      currentQuestion && currentQuestion.type !== 'short_answer'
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

  const currentSelected = useMemo(
    () => (isSettled ? (currentSettledItem?.selected ?? []) : (currentDraft?.selected ?? [])),
    [isSettled, currentSettledItem?.selected, currentDraft?.selected],
  )
  const currentTextAnswer = isSettled ? (currentSettledItem?.textAnswer ?? '') : (currentDraft?.textAnswer ?? '')
  const currentExcluded = isSettled ? [] : (currentDraft?.excluded ?? [])
  const currentFlagged = Boolean(isSettled ? currentSettledItem?.flagged : currentDraft?.flagged)
  const currentStarred = Boolean(
    currentQuestion && progress.starredQuestions?.[String(currentQuestion.canonicalId)]?.starred,
  )
  const originalSettledNote = isSettled ? (currentSettledItem?.note ?? '') : ''
  const committedNote = isSettled ? (currentSettledItem?.reviewNote ?? '') : (currentDraft?.note ?? '')

  const isRevealed = isSettled || Boolean(activeRun?.mode === 'study' && currentDraft?.revealed)

  const effectiveCorrectOptionIds = useMemo(
    () =>
      isSettled && currentSettledItem ? currentSettledItem.correctOptionIds : (currentQuestion?.correctOptionIds ?? []),
    [isSettled, currentSettledItem, currentQuestion],
  )
  const effectiveAcceptedAnswerSets = useMemo(
    () =>
      isSettled && currentSettledItem ? currentSettledItem.acceptedAnswerSets : currentQuestion?.acceptedAnswerSets,
    [isSettled, currentSettledItem, currentQuestion],
  )

  const currentMatchType = useMemo(() => {
    if (!currentQuestion || !isRevealed || isSubjectiveQuestion(currentQuestion)) return null
    return classifyAnswer(currentQuestion.type, currentSelected, effectiveCorrectOptionIds, effectiveAcceptedAnswerSets)
  }, [currentQuestion, isRevealed, currentSelected, effectiveCorrectOptionIds, effectiveAcceptedAnswerSets])

  const currentScore = useMemo(() => {
    if (!currentQuestion || !isRevealed) return null
    if (isSubjectiveQuestion(currentQuestion)) {
      if (isSettled && currentSettledItem) {
        // 已交卷主观题以保存的分数快照为准，避免题库评分要点改版后单题分数与总分不一致。
        const gradingStatus =
          currentSettledItem.gradingStatus ?? (currentSettledItem.outcome === 'skipped' ? 'pending' : 'self')
        const earnedScore = currentSettledItem.earnedScore
        const maxScore = currentSettledItem.maxScore
        const outcome = gradingStatus === 'pending' ? 'skipped' : currentSettledItem.outcome
        const label =
          gradingStatus === 'pending' || outcome === 'skipped'
            ? '待自评'
            : outcome === 'correct'
              ? `满分（${earnedScore}/${maxScore}分）`
              : outcome === 'omission'
                ? `部分得分（${earnedScore}/${maxScore}分）`
                : `未得分（0/${maxScore}分）`
        return {
          outcome,
          earnedScore,
          maxScore,
          label,
          gradingStatus,
        }
      }
      const maxScore = getQuestionMaxScore(currentQuestion)
      const rubricScores = currentDraft?.rubricScores
      const manualScoreOverride = currentDraft?.manualScoreOverride
      const gradingStatus = currentDraft?.gradingStatus ?? 'pending'
      const subj = scoreSubjectiveQuestion({
        rubric: currentQuestion.rubric,
        maxScore,
        rubricScores,
        manualScoreOverride,
        gradingStatus,
      })
      return {
        outcome: subj.outcome,
        earnedScore: subj.earnedScore,
        maxScore: subj.maxScore,
        label: subj.label,
        gradingStatus: subj.gradingStatus,
      }
    }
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
  }, [currentQuestion, isRevealed, isSettled, currentSettledItem, currentDraft, currentSelected, currentMatchType])

  const answeredCount = useMemo(() => {
    if (settledRun) {
      return resolvedSettledItems.filter((it) => isSettledItemAnswered(it)).length
    }
    if (!activeRun) return 0
    return questions.filter((q) => isDraftAnswered(q, activeRun.drafts[q.id])).length
  }, [activeRun, resolvedSettledItems, settledRun, questions])

  const pendingCount = useMemo(() => {
    if (settledRun) {
      return resolvedSettledItems.filter((it) => isSettledItemPending(it)).length
    }
    return 0
  }, [resolvedSettledItems, settledRun])

  const flaggedCount = useMemo(() => {
    if (settledRun) {
      return resolvedSettledItems.filter((it) => Boolean(it.flagged)).length
    }
    if (!activeRun) return 0
    return questions.filter((q) => Boolean(activeRun.drafts[q.id]?.flagged)).length
  }, [activeRun, resolvedSettledItems, settledRun, questions])

  const unansweredCount = Math.max(0, questions.length - answeredCount)

  const settledMixedCount = useMemo(() => {
    if (!settledRun) return 0
    return settledRun.items.reduce((count, item) => {
      const question = qById.get(item.questionId)
      if (!question || question.type === 'short_answer') return count
      return classifyAnswer(question.type, item.selected, item.correctOptionIds, item.acceptedAnswerSets) === 'mixed'
        ? count + 1
        : count
    }, 0)
  }, [settledRun, qById])

  const wrongOrSkipCount = settledRun
    ? resolvedSettledItems.filter((item) => item.gradingStatus === 'pending' || item.outcome !== 'correct').length
    : 0
  const pendingMaxScore = settledRun
    ? resolvedSettledItems.reduce((sum, item) => sum + (isSettledItemPending(item) ? item.maxScore : 0), 0)
    : 0
  const progressAnswered = isSettled ? questions.length : answeredCount
  const progressPct = questions.length > 0 ? Math.round((progressAnswered / questions.length) * 100) : 0
  const qStat = currentQuestion ? stats.get(currentQuestion.canonicalId) : undefined
  const linkedKps = useMemo(
    () =>
      currentQuestion
        ? currentQuestion.kpIds.map((id) => kpById.get(id)).filter((k): k is NonNullable<typeof k> => Boolean(k))
        : [],
    [currentQuestion, kpById],
  )

  const currentScoreByQid = useMemo(() => {
    const map = new Map<number, AiGradeQuestionScore>()
    if (settledRun) {
      for (const it of settledRun.items) {
        map.set(it.questionId, {
          earnedScore: it.earnedScore,
          gradingStatus: it.gradingStatus,
          selfGradedAt: it.selfGradedAt,
          rubricScores: it.rubricScores,
          manualScoreOverride: it.manualScoreOverride,
          aiComment: it.aiComment,
        })
      }
      return map
    }
    if (activeRun) {
      for (const q of questions) {
        if (q.type !== 'short_answer') continue
        const d = activeRun.drafts[q.id]
        if (!d || (d.gradingStatus !== 'self' && d.gradingStatus !== 'ai_assisted')) {
          map.set(q.id, {
            gradingStatus: 'pending',
            selfGradedAt: d?.selfGradedAt,
            rubricScores: d?.rubricScores,
            manualScoreOverride: d?.manualScoreOverride,
            aiComment: d?.aiComment,
          })
          continue
        }
        const scored = scoreSubjectiveQuestion({
          rubric: q.rubric,
          maxScore: getQuestionMaxScore(q),
          rubricScores: d.rubricScores,
          manualScoreOverride: d.manualScoreOverride,
          gradingStatus: d.gradingStatus,
        })
        map.set(q.id, {
          earnedScore: scored.earnedScore,
          gradingStatus: d.gradingStatus,
          selfGradedAt: d.selfGradedAt,
          rubricScores: d.rubricScores,
          manualScoreOverride: d.manualScoreOverride,
          aiComment: d.aiComment,
        })
      }
    }
    return map
  }, [settledRun, activeRun, questions])

  return {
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
    unansweredCount,
    settledMixedCount,
    wrongOrSkipCount,
    progressAnswered,
    progressPct,
    qStat,
    linkedKps,
  }
}
