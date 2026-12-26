import type { CanonicalQuestionStat, Question, SettledRun, SubjectPack, SyncableProgress } from '../types'
import { isSubjectiveSettledItem, resolveEffectiveSubjectiveOutcome, scoreQuestion } from './scoring'

export const CONSOLIDATION_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000
export const MIN_CONSOLIDATION_GAP_MS = 24 * 60 * 60 * 1000

export function buildSubjectStatsFromSortedRuns(
  pack: SubjectPack,
  sortedRuns: readonly SettledRun[],
  nowMs: number,
): Map<number, CanonicalQuestionStat> {
  const qById = new Map<number, Question>()
  const qByCanonical = new Map<number, Question>()
  for (const q of pack.questions) {
    qById.set(q.id, q)
    if (!qByCanonical.has(q.canonicalId)) {
      qByCanonical.set(q.canonicalId, q)
    }
  }

  const stats = new Map<number, CanonicalQuestionStat>()
  const lastCorrectAtByCanonical = new Map<number, number>()

  for (const run of sortedRuns) {
    for (const item of run.items) {
      const currentQ = qById.get(item.questionId) ?? qByCanonical.get(item.canonicalId)
      const isSubj = currentQ?.type === 'short_answer' || isSubjectiveSettledItem(item)
      if (isSubj) {
        if (
          item.gradingStatus === 'pending' ||
          (item.gradingStatus !== 'self' && item.gradingStatus !== 'ai_assisted')
        ) {
          continue
        }
      } else if (item.selected.length === 0) {
        continue
      }
      const canonicalId = currentQ?.canonicalId ?? item.canonicalId
      const evaluated = isSubj
        ? resolveEffectiveSubjectiveOutcome(item)
        : currentQ
          ? scoreQuestion(currentQ, item.selected).outcome
          : item.outcome

      let stat = stats.get(canonicalId)
      if (!stat) {
        stat = {
          canonicalId,
          attemptCount: 0,
          correctCount: 0,
          omissionCount: 0,
          wrongCount: 0,
          consecutiveCorrect: 0,
          reviewStage: 'unseen',
          isDueForReview: false,
          hasWrong: false,
          hasOmission: false,
        }
        stats.set(canonicalId, stat)
      }

      stat.attemptCount += 1
      if (evaluated === 'correct') {
        stat.correctCount += 1
        if (stat.consecutiveCorrect === 0) {
          stat.consecutiveCorrect += 1
          lastCorrectAtByCanonical.set(canonicalId, run.settledAt)
        } else {
          const prevCorrectAt = lastCorrectAtByCanonical.get(canonicalId)
          if (prevCorrectAt === undefined || run.settledAt - prevCorrectAt >= MIN_CONSOLIDATION_GAP_MS) {
            stat.consecutiveCorrect += 1
            lastCorrectAtByCanonical.set(canonicalId, run.settledAt)
          }
        }
      } else if (evaluated === 'omission') {
        stat.omissionCount += 1
        stat.hasOmission = true
        stat.consecutiveCorrect = 0
        lastCorrectAtByCanonical.delete(canonicalId)
      } else if (evaluated === 'wrong') {
        stat.wrongCount += 1
        stat.hasWrong = true
        stat.consecutiveCorrect = 0
        lastCorrectAtByCanonical.delete(canonicalId)
      }

      if (stat.latestSettledAt === undefined || run.settledAt >= stat.latestSettledAt) {
        stat.latestSettledAt = run.settledAt
        stat.latestOutcome = evaluated
      }
    }
  }

  for (const stat of stats.values()) {
    if (stat.latestOutcome === 'wrong' || stat.latestOutcome === 'omission') {
      stat.reviewStage = 'wrong'
      stat.isDueForReview = true
    } else if (stat.attemptCount > 0 && stat.consecutiveCorrect < 2) {
      stat.reviewStage = 'consolidating'
      const nextAt =
        (lastCorrectAtByCanonical.get(stat.canonicalId) ?? stat.latestSettledAt ?? 0) + CONSOLIDATION_INTERVAL_MS
      stat.nextReviewAt = nextAt
      stat.isDueForReview = nowMs >= nextAt
    } else if (stat.attemptCount > 0) {
      stat.reviewStage = 'mastered'
      stat.isDueForReview = false
    }
  }

  return stats
}

/**
 * Returns the earliest future timestamp at which a consolidating question
 * becomes due for its 3-day spaced review, or null if none are pending.
 */
export function findNextConsolidationDueAt(stats: Map<number, CanonicalQuestionStat>, nowMs: number): number | null {
  let earliest: number | null = null
  for (const stat of stats.values()) {
    if (stat.reviewStage !== 'consolidating') continue
    const ts = stat.nextReviewAt
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= nowMs) continue
    if (earliest === null || ts < earliest) earliest = ts
  }
  return earliest
}

/**
 * Computes canonical question history across all settled runs for a subject,
 * re-evaluating historical selections against the current authoritative answer key
 * and deriving spaced-repetition consolidation state.
 */
export function buildSubjectStats(
  pack: SubjectPack,
  progress: SyncableProgress,
  nowMs = Date.now(),
): Map<number, CanonicalQuestionStat> {
  const runs = Object.values(progress.settledRuns)
    .filter((r) => r.subjectCode === pack.subject.code)
    .sort((a, b) => {
      if (a.settledAt !== b.settledAt) return a.settledAt - b.settledAt
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })

  return buildSubjectStatsFromSortedRuns(pack, runs, nowMs)
}

export interface SmartReviewSelection {
  questions: Question[]
  wrongCount: number
  dueConsolidatingCount: number
  futureConsolidatingCount: number
}

/**
 * Selects high-priority questions for spaced error elimination:
 * 1) Current wrong/omission items weighted by error frequency & recency
 * 2) Previously wrong items due for 3-day 2nd-confirmation review
 * 3) Falls back to upcoming consolidating items when (1) and (2) are empty
 */
export function selectSmartReviewQuestions(
  eligibleQuestions: readonly Question[],
  stats: Map<number, CanonicalQuestionStat>,
  opts?: { limit?: number },
): SmartReviewSelection {
  const limit = opts?.limit ?? 15
  const wrongQs: Question[] = []
  const dueConsolidatingQs: Question[] = []
  const futureConsolidatingQs: Question[] = []

  const seenCanonicals = new Set<number>()
  for (const q of eligibleQuestions) {
    if (seenCanonicals.has(q.canonicalId)) continue
    seenCanonicals.add(q.canonicalId)
    const st = stats.get(q.canonicalId)
    if (!st) continue
    if (st.reviewStage === 'wrong') {
      wrongQs.push(q)
    } else if (st.reviewStage === 'consolidating') {
      if (st.isDueForReview) dueConsolidatingQs.push(q)
      else futureConsolidatingQs.push(q)
    }
  }

  wrongQs.sort((a, b) => {
    const sa = stats.get(a.canonicalId)!
    const sb = stats.get(b.canonicalId)!
    const errDiff = sb.wrongCount + sb.omissionCount - (sa.wrongCount + sa.omissionCount)
    if (errDiff !== 0) return errDiff
    const tsDiff = (sb.latestSettledAt ?? 0) - (sa.latestSettledAt ?? 0)
    if (tsDiff !== 0) return tsDiff
    return a.id - b.id
  })

  dueConsolidatingQs.sort((a, b) => {
    const sa = stats.get(a.canonicalId)!
    const sb = stats.get(b.canonicalId)!
    const dueDiff = (sa.nextReviewAt ?? 0) - (sb.nextReviewAt ?? 0)
    if (dueDiff !== 0) return dueDiff
    const errDiff = sb.wrongCount + sb.omissionCount - (sa.wrongCount + sa.omissionCount)
    if (errDiff !== 0) return errDiff
    return a.id - b.id
  })

  futureConsolidatingQs.sort((a, b) => {
    const sa = stats.get(a.canonicalId)!
    const sb = stats.get(b.canonicalId)!
    const dueDiff = (sa.nextReviewAt ?? 0) - (sb.nextReviewAt ?? 0)
    if (dueDiff !== 0) return dueDiff
    return a.id - b.id
  })

  const prioritized = [...wrongQs, ...dueConsolidatingQs]
  const pool = prioritized.length > 0 ? prioritized : futureConsolidatingQs

  return {
    questions: pool.slice(0, Math.max(0, limit)),
    wrongCount: wrongQs.length,
    dueConsolidatingCount: dueConsolidatingQs.length,
    futureConsolidatingCount: futureConsolidatingQs.length,
  }
}

export interface YearSummary {
  /** Unique paper key: normally the year, or e.g. 2022-10 for a split sitting. */
  key?: string
  year: string
  paperKey?: string
  label?: string
  title?: string
  totalCount: number
  eligibleCount: number
  isolatedCount: number
  answeredCount: number
  correctLatestCount: number
  wrongLatestCount: number
  latestFullRun?: SettledRun
  latestRun?: SettledRun
  latestSubsetRun?: {
    run: SettledRun
    label: string
  }
}

function isFullAnnualPaperRun(run: SettledRun, paperKey: string, eligibleYearIds: Set<number>, label: string): boolean {
  if (run.scopeKind !== 'annual') return false
  if (run.isFullPaper === false) return false
  if (run.paperYear) {
    if (run.paperYear !== paperKey) return false
  } else {
    const legacyTitleMatches = paperKey.includes('-')
      ? run.title.includes(`${label}真题`)
      : run.title.includes(`${paperKey}年真题`) || run.title.includes(`${paperKey}年考试`)
    if (!legacyTitleMatches) return false
  }
  if (eligibleYearIds.size === 0 || run.questionIds.length !== eligibleYearIds.size) return false
  const runQidSet = new Set(run.questionIds)
  if (runQidSet.size !== eligibleYearIds.size) return false
  for (const qid of eligibleYearIds) {
    if (!runQidSet.has(qid)) return false
  }
  return true
}

function extractSubsetLabel(run: SettledRun): string {
  if (run.title.includes('客观案例') || run.title.includes('不定项')) return '客观案例'
  if (run.title.includes('主观案例')) return '主观案例'
  if (run.title.includes('多选')) return '多选'
  if (run.title.includes('未做')) return '未做'
  if (run.title.includes('错题') || run.scopeKind === 'wrong') return '错题'
  return '专项'
}

export function buildYearSummaries(
  pack: SubjectPack,
  progress: Pick<SyncableProgress, 'settledRuns'>,
  stats: Map<number, CanonicalQuestionStat>,
): YearSummary[] {
  const settledRuns = Object.values(progress.settledRuns)
    .filter((r) => r.subjectCode === pack.subject.code && (r.scopeKind === 'annual' || r.scopeKind === 'wrong'))
    .sort((a, b) => {
      if (a.settledAt !== b.settledAt) return b.settledAt - a.settledAt
      if (a.id === b.id) return 0
      return a.id > b.id ? -1 : 1
    })

  const questionsByYear = new Map<string, Question[]>()
  for (const q of pack.questions) {
    const list = questionsByYear.get(q.year)
    if (list) list.push(q)
    else questionsByYear.set(q.year, [q])
  }

  const summaries: YearSummary[] = []
  for (const year of pack.years) {
    const yearQuestions = questionsByYear.get(year) ?? []
    const questionsByPaper = new Map<string, Question[]>()
    for (const q of yearQuestions) {
      const key = q.paperKey?.trim() || year
      const list = questionsByPaper.get(key)
      if (list) list.push(q)
      else questionsByPaper.set(key, [q])
    }

    for (const [paperKey, qs] of questionsByPaper) {
      const eligible = qs.filter((q) => !q.isolated)
      const eligibleYearIds = new Set(eligible.map((q) => q.id))
      const label = qs.find((q) => q.paperLabel?.trim())?.paperLabel?.trim() || year
      const title = paperKey === year ? `${year} 年真题卷` : `${label}真题卷`

      let answeredCount = 0
      let correctLatestCount = 0
      let wrongLatestCount = 0
      for (const q of eligible) {
        const st = stats.get(q.canonicalId)
        if (st && st.attemptCount > 0) {
          answeredCount += 1
          if (st.latestOutcome === 'correct') correctLatestCount += 1
          else if (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission') wrongLatestCount += 1
        }
      }

      const yearRuns = settledRuns.filter((r) => {
        if (r.paperYear) return r.paperYear === paperKey
        if (paperKey !== year) {
          return (
            r.title.includes(`${label}真题`) ||
            (r.questionIds.length > 0 && r.questionIds.every((id) => eligibleYearIds.has(id)))
          )
        }
        if (r.title.includes(`${year}年真题`) || r.title.includes(`${year}年考试`)) return true
        return r.questionIds.length > 0 && r.questionIds.every((id) => eligibleYearIds.has(id))
      })
      const latestFullRun = yearRuns.find((r) => isFullAnnualPaperRun(r, paperKey, eligibleYearIds, label))
      const latestSubsetCandidate = yearRuns.find((r) => !isFullAnnualPaperRun(r, paperKey, eligibleYearIds, label))

      summaries.push({
        key: paperKey,
        year,
        ...(paperKey !== year ? { paperKey } : {}),
        label,
        title,
        totalCount: qs.length,
        eligibleCount: eligible.length,
        isolatedCount: qs.length - eligible.length,
        answeredCount,
        correctLatestCount,
        wrongLatestCount,
        latestFullRun,
        latestRun: latestFullRun,
        ...(latestSubsetCandidate
          ? {
              latestSubsetRun: {
                run: latestSubsetCandidate,
                label: extractSubsetLabel(latestSubsetCandidate),
              },
            }
          : {}),
      })
    }
  }
  return summaries
}

export interface KpSummary {
  kpId: number
  totalCount: number
  unseenCount: number
  wrongCount: number
  correctLatestCount: number
}

export function buildKpSummaries(pack: SubjectPack, stats: Map<number, CanonicalQuestionStat>): Map<number, KpSummary> {
  const map = new Map<number, KpSummary>()
  for (const kp of pack.knowledgePoints) {
    map.set(kp.id, {
      kpId: kp.id,
      totalCount: 0,
      unseenCount: 0,
      wrongCount: 0,
      correctLatestCount: 0,
    })
  }
  for (const q of pack.questions) {
    if (q.isolated) continue
    const st = stats.get(q.canonicalId)
    for (const kpId of new Set(q.kpIds)) {
      const entry = map.get(kpId)
      if (!entry) continue
      entry.totalCount += 1
      if (!st || st.attemptCount === 0) {
        entry.unseenCount += 1
      } else {
        if (st.latestOutcome === 'correct') entry.correctLatestCount += 1
        if (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission') entry.wrongCount += 1
      }
    }
  }
  return map
}

export function formatDurationHuman(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (hours > 0) return `${hours}小时${pad(mins)}分`
  if (mins > 0) return `${mins}分${pad(secs)}秒`
  return `${secs}秒`
}

export function formatDurationClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`
}
