import { scoreQuestion } from './scoring'
import type {
  ActiveRun,
  Question,
  QuestionNoteRecord,
  RunScopeKind,
  SettledItem,
  SettledRun,
  SubjectPack,
} from '../types'

export interface StartRunOptions {
  title: string
  subtitle: string
  scopeKind: RunScopeKind
  questionIds: number[]
  subjectCode?: string
  paperYear?: string
  isFullPaper?: boolean
  shuffleQuestions?: boolean
  shuffleOptions?: boolean
  timerLimitSec?: number
  suppressValidationNotice?: boolean
}

export function filterEligibleQuestionIds(
  pack: SubjectPack,
  rawIds: readonly number[],
): { eligibleIds: number[]; isolatedIds: number[]; missingIds: number[] } {
  const qById = new Map<number, Question>(pack.questions.map((q) => [q.id, q]))
  const seen = new Set<number>()
  const eligibleIds: number[] = []
  const isolatedIds: number[] = []
  const missingIds: number[] = []

  for (const id of rawIds) {
    if (seen.has(id)) continue
    seen.add(id)
    const q = qById.get(id)
    if (!q) {
      missingIds.push(id)
    } else if (q.isolated) {
      isolatedIds.push(id)
    } else {
      eligibleIds.push(id)
    }
  }
  return { eligibleIds, isolatedIds, missingIds }
}

export function normalizeSubtitleQuestionCount(subtitle: string, actualCount: number): string {
  if (/共\s*\d+\s*题/.test(subtitle)) {
    return subtitle.replace(/共\s*\d+\s*题/, `共 ${actualCount} 题`)
  }
  return subtitle.trim() ? `${subtitle} · 实际 ${actualCount} 题` : `共 ${actualCount} 题`
}

export function formatSkippedQuestionsNotice(
  isolatedCount: number,
  missingCount: number,
  actualCount: number,
  verb: string,
): string {
  const parts: string[] = []
  if (isolatedCount > 0) parts.push(`已过滤 ${isolatedCount} 道已隔离题`)
  if (missingCount > 0) parts.push(`已跳过 ${missingCount} 道当前题库缺失题`)
  return `${parts.join('、')}，${verb} ${actualCount} 题`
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

  let totalScore = 0
  let maxScore = 0
  let correctCount = 0
  let omissionCount = 0
  let wrongCount = 0
  let skippedCount = 0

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
    const selected = draft?.selected ?? []
    const res = scoreQuestion(q, selected)
    totalScore += res.earnedScore
    maxScore += res.maxScore
    if (res.outcome === 'correct') correctCount += 1
    else if (res.outcome === 'omission') omissionCount += 1
    else if (res.outcome === 'wrong') wrongCount += 1
    else skippedCount += 1

    const canonicalNoteTs = questionNotes[String(q.canonicalId)]?.updatedAt
    items.push({
      questionId: q.id,
      canonicalId: q.canonicalId,
      selected: [...selected],
      correctOptionIds: [...q.correctOptionIds],
      ...(q.acceptedAnswerSets ? { acceptedAnswerSets: q.acceptedAnswerSets } : {}),
      outcome: res.outcome,
      earnedScore: res.earnedScore,
      maxScore: res.maxScore,
      note: draft?.note ?? '',
      noteUpdatedAt: draft?.note
        ? (draft.noteUpdatedAt ?? canonicalNoteTs ?? draft.updatedAt ?? now)
        : (draft?.noteUpdatedAt ?? 0),
      ...(draft?.flagged ? { flagged: true } : {}),
    })
  }

  if (items.length === 0) {
    return { settled: null, missingQuestionIds }
  }

  const resolvedElapsedMs =
    typeof opts?.finalElapsedMs === 'number' &&
    Number.isFinite(opts.finalElapsedMs) &&
    opts.finalElapsedMs >= 0
      ? Math.max(active.elapsedMs ?? 0, Math.round(opts.finalElapsedMs))
      : active.elapsedMs

  const subtitle =
    missingQuestionIds.length > 0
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
      ...(resolvedElapsedMs !== undefined && resolvedElapsedMs > 0
        ? { elapsedMs: resolvedElapsedMs }
        : {}),
      ...(active.timerLimitSec ? { timerLimitSec: active.timerLimitSec } : {}),
      mode: active.mode,
      questionIds: items.map((it) => it.questionId),
      items,
      totalScore,
      maxScore,
      correctCount,
      omissionCount,
      wrongCount,
      skippedCount,
      startedAt: active.createdAt,
      settledAt: now,
      updatedAt: now,
    },
  }
}
