import { getQuestionMaxScore, roundToHalf, scoreQuestion, scoreSubjectiveQuestion } from './scoring'
import {
  type StartRunOptions,
  filterEligibleQuestionIds,
  formatSkippedQuestionsNotice,
  normalizeSubtitleQuestionCount,
} from './runEligibility'
import type { ActiveRun, QuestionNoteRecord, RubricHitState, SettledItem, SettledRun, SubjectPack } from '../types'

export { type StartRunOptions, filterEligibleQuestionIds, formatSkippedQuestionsNotice, normalizeSubtitleQuestionCount }

export function recomputeSettledRunTotals(items: readonly SettledItem[]): {
  totalScore: number
  maxScore: number
  correctCount: number
  omissionCount: number
  wrongCount: number
  skippedCount: number
  pendingCount: number
} {
  let totalScore = 0
  let maxScore = 0
  let correctCount = 0
  let omissionCount = 0
  let wrongCount = 0
  let skippedCount = 0
  let pendingCount = 0
  for (const item of items) {
    totalScore += item.earnedScore
    maxScore += item.maxScore
    if (item.gradingStatus === 'pending') {
      pendingCount += 1
      skippedCount += 1
    } else if (item.outcome === 'correct') {
      correctCount += 1
    } else if (item.outcome === 'omission') {
      omissionCount += 1
    } else if (item.outcome === 'wrong') {
      wrongCount += 1
    } else {
      skippedCount += 1
    }
  }
  return {
    totalScore: roundToHalf(totalScore),
    maxScore: roundToHalf(maxScore),
    correctCount,
    omissionCount,
    wrongCount,
    skippedCount,
    pendingCount,
  }
}

export function buildSettledRunFromActive(
  active: ActiveRun,
  pack: SubjectPack,
  questionNotes: Record<string, QuestionNoteRecord>,
  opts?: { now?: number; finalElapsedMs?: number },
): { settled: SettledRun | null; missingQuestionIds: number[] } {
  const qById = new Map(pack.questions.map((q) => [q.id, q]))
  const now = opts?.now ?? Date.now()
  const missingQuestionIds: number[] = []

  const items: SettledItem[] = []
  const seenQuestionIds = new Set<number>()
  for (const qid of active.questionIds) {
    if (seenQuestionIds.has(qid)) continue
    seenQuestionIds.add(qid)
    const q = qById.get(qid)
    if (!q) {
      missingQuestionIds.push(qid)
      continue
    }
    const draft = active.drafts[qid]
    const canonicalNoteTs = questionNotes[String(q.canonicalId)]?.updatedAt
    const noteUpdatedAt = draft?.note
      ? (draft.noteUpdatedAt ?? canonicalNoteTs ?? draft.updatedAt ?? now)
      : (draft?.noteUpdatedAt ?? 0)

    if (q.type === 'short_answer') {
      const qMax = getQuestionMaxScore(q)
      const isGradedInStudy =
        active.mode === 'study' && (draft?.gradingStatus === 'self' || draft?.gradingStatus === 'ai_assisted')
      const rawRubricScores = isGradedInStudy ? draft?.rubricScores : undefined
      const rubricScores = (() => {
        if (!rawRubricScores || Object.keys(rawRubricScores).length === 0) return rawRubricScores
        if (!q.rubric || q.rubric.length === 0) return undefined
        const completed: Record<string, RubricHitState> = {}
        for (const item of q.rubric) {
          // Only rubric ids present on the current question are persisted; unknown/stale
          // keys from older pack versions are dropped so strict sanitization agrees with
          // the score computed from the whitelisted rubric.
          completed[item.id] = Object.prototype.hasOwnProperty.call(rawRubricScores, item.id)
            ? rawRubricScores[item.id]
            : 0
        }
        return completed
      })()
      const subRes = scoreSubjectiveQuestion({
        rubric: q.rubric,
        maxScore: qMax,
        rubricScores,
        manualScoreOverride: isGradedInStudy ? draft?.manualScoreOverride : undefined,
        gradingStatus: isGradedInStudy ? draft.gradingStatus : 'pending',
      })
      items.push({
        questionId: q.id,
        canonicalId: q.canonicalId,
        questionType: 'short_answer',
        selected: [],
        correctOptionIds: [],
        textAnswer: draft?.textAnswer ?? '',
        gradingStatus: subRes.gradingStatus,
        ...(isGradedInStudy && rubricScores && Object.keys(rubricScores).length > 0
          ? { rubricScores: { ...rubricScores } }
          : {}),
        ...(isGradedInStudy &&
        typeof draft?.manualScoreOverride === 'number' &&
        Number.isFinite(draft.manualScoreOverride)
          ? { manualScoreOverride: Math.min(qMax, Math.max(0, roundToHalf(draft.manualScoreOverride))) }
          : {}),
        ...(isGradedInStudy ? { selfGradedAt: draft?.selfGradedAt ?? now } : {}),
        ...(isGradedInStudy && draft?.aiComment ? { aiComment: draft.aiComment } : {}),
        outcome: subRes.outcome,
        earnedScore: subRes.earnedScore,
        maxScore: subRes.maxScore,
        note: draft?.note ?? '',
        noteUpdatedAt,
        ...(draft?.mistakeAnnotation &&
        (draft.mistakeAnnotation.reasons.length > 0 || draft.mistakeAnnotation.note.trim())
          ? {
              mistakeAnnotation: {
                reasons: [...draft.mistakeAnnotation.reasons],
                note: draft.mistakeAnnotation.note,
                updatedAt: draft.mistakeAnnotation.updatedAt,
              },
            }
          : {}),
        ...(draft?.flagged ? { flagged: true } : {}),
      })
      continue
    }

    const selected = draft?.selected ?? []
    const res = scoreQuestion(q, selected)
    items.push({
      questionId: q.id,
      canonicalId: q.canonicalId,
      ...(q.type === 'indefinite_choice' ? { questionType: 'indefinite_choice' as const } : {}),
      selected: [...selected],
      correctOptionIds: [...q.correctOptionIds],
      ...(q.acceptedAnswerSets ? { acceptedAnswerSets: q.acceptedAnswerSets } : {}),
      outcome: res.outcome,
      earnedScore: res.earnedScore,
      maxScore: res.maxScore,
      note: draft?.note ?? '',
      noteUpdatedAt,
      ...(draft?.mistakeAnnotation &&
      (draft.mistakeAnnotation.reasons.length > 0 || draft.mistakeAnnotation.note.trim())
        ? {
            mistakeAnnotation: {
              reasons: [...draft.mistakeAnnotation.reasons],
              note: draft.mistakeAnnotation.note,
              updatedAt: draft.mistakeAnnotation.updatedAt,
            },
          }
        : {}),
      ...(draft?.flagged ? { flagged: true } : {}),
    })
  }

  if (items.length === 0) {
    return { settled: null, missingQuestionIds }
  }

  const totals = recomputeSettledRunTotals(items)
  const resolvedElapsedMs =
    typeof opts?.finalElapsedMs === 'number' && Number.isFinite(opts.finalElapsedMs) && opts.finalElapsedMs >= 0
      ? Math.max(active.elapsedMs ?? 0, Math.round(opts.finalElapsedMs))
      : active.elapsedMs

  const subtitle =
    missingQuestionIds.length > 0 || items.length !== active.questionIds.length
      ? normalizeSubtitleQuestionCount(active.subtitle, items.length)
      : active.subtitle

  return {
    missingQuestionIds,
    settled: {
      id: active.id,
      subjectCode: active.subjectCode,
      title: active.title,
      subtitle,
      scopeKind: active.scopeKind,
      ...(active.paperYear ? { paperYear: active.paperYear } : {}),
      ...(active.isFullPaper !== undefined ? { isFullPaper: active.isFullPaper } : {}),
      ...(active.shuffleQuestions ? { shuffleQuestions: true } : {}),
      ...(active.shuffleOptions ? { shuffleOptions: true } : {}),
      ...(resolvedElapsedMs !== undefined && resolvedElapsedMs > 0 ? { elapsedMs: resolvedElapsedMs } : {}),
      ...(active.timerLimitSec ? { timerLimitSec: active.timerLimitSec } : {}),
      mode: active.mode,
      questionIds: items.map((it) => it.questionId),
      items,
      totalScore: totals.totalScore,
      maxScore: totals.maxScore,
      correctCount: totals.correctCount,
      omissionCount: totals.omissionCount,
      wrongCount: totals.wrongCount,
      skippedCount: totals.skippedCount,
      ...(totals.pendingCount > 0 ? { pendingCount: totals.pendingCount } : {}),
      startedAt: active.createdAt,
      settledAt: now,
      updatedAt: now,
    },
  }
}
