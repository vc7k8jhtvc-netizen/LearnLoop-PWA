import type {
  CanonicalQuestionStat,
  Question,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { scoreQuestion } from './scoring'

/**
 * Computes canonical question history across all settled runs for a subject,
 * re-evaluating historical selections against the current authoritative answer key.
 */
export function buildSubjectStats(
  pack: SubjectPack,
  progress: SyncableProgress,
): Map<number, CanonicalQuestionStat> {
  const qById = new Map<number, Question>()
  const qByCanonical = new Map<number, Question>()
  for (const q of pack.questions) {
    qById.set(q.id, q)
    if (!qByCanonical.has(q.canonicalId)) {
      qByCanonical.set(q.canonicalId, q)
    }
  }

  const runs = Object.values(progress.settledRuns)
    .filter((r) => r.subjectCode === pack.subject.code)
    .sort((a, b) => a.settledAt - b.settledAt || a.id.localeCompare(b.id))

  const stats = new Map<number, CanonicalQuestionStat>()

  for (const run of runs) {
    for (const item of run.items) {
      if (item.selected.length === 0) continue
      const currentQ = qById.get(item.questionId) ?? qByCanonical.get(item.canonicalId)
      const canonicalId = currentQ?.canonicalId ?? item.canonicalId
      const evaluated = currentQ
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
          hasWrong: false,
          hasOmission: false,
        }
        stats.set(canonicalId, stat)
      }

      stat.attemptCount += 1
      if (evaluated === 'correct') {
        stat.correctCount += 1
      } else if (evaluated === 'omission') {
        stat.omissionCount += 1
        stat.hasOmission = true
      } else if (evaluated === 'wrong') {
        stat.wrongCount += 1
        stat.hasWrong = true
      }

      if (stat.latestSettledAt === undefined || run.settledAt >= stat.latestSettledAt) {
        stat.latestSettledAt = run.settledAt
        stat.latestOutcome = evaluated
      }
    }
  }

  return stats
}

export interface YearSummary {
  year: string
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

function isFullAnnualPaperRun(
  run: SettledRun,
  year: string,
  eligibleYearIds: Set<number>,
): boolean {
  if (run.scopeKind !== 'annual') return false
  if (run.isFullPaper === false) return false
  if (run.paperYear && run.paperYear !== year) return false
  if (run.isFullPaper === true && run.paperYear === year) return true
  if (/(多选|未做|错题)/.test(run.title)) return false
  if (eligibleYearIds.size === 0 || run.questionIds.length < eligibleYearIds.size) return false
  const runQidSet = new Set(run.questionIds)
  for (const qid of eligibleYearIds) {
    if (!runQidSet.has(qid)) return false
  }
  return true
}

function extractSubsetLabel(run: SettledRun): string {
  if (run.title.includes('多选')) return '多选'
  if (run.title.includes('未做')) return '未做'
  if (run.title.includes('错题') || run.scopeKind === 'wrong') return '错题'
  return '专项'
}

export function buildYearSummaries(
  pack: SubjectPack,
  progress: SyncableProgress,
  stats: Map<number, CanonicalQuestionStat>,
): YearSummary[] {
  const settledRuns = Object.values(progress.settledRuns)
    .filter(
      (r) =>
        r.subjectCode === pack.subject.code &&
        (r.scopeKind === 'annual' || r.scopeKind === 'wrong'),
    )
    .sort((a, b) => b.settledAt - a.settledAt || b.id.localeCompare(a.id))

  return pack.years.map((year) => {
    const qs = pack.questions.filter((q) => q.year === year)
    const eligible = qs.filter((q) => !q.isolated)
    const eligibleYearIds = new Set(eligible.map((q) => q.id))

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
      if (r.paperYear) return r.paperYear === year
      if (r.title.includes(`${year}年`)) return true
      if (r.scopeKind !== 'annual') return false
      return r.questionIds.length > 0 && r.questionIds.every((id) => eligibleYearIds.has(id))
    })

    const latestFullRun = yearRuns.find((r) => isFullAnnualPaperRun(r, year, eligibleYearIds))
    const latestSubsetCandidate = yearRuns.find(
      (r) => !isFullAnnualPaperRun(r, year, eligibleYearIds),
    )

    return {
      year,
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
    }
  })
}

export interface KpSummary {
  kpId: number
  totalCount: number
  unseenCount: number
  wrongCount: number
  correctLatestCount: number
}

export function buildKpSummaries(
  pack: SubjectPack,
  stats: Map<number, CanonicalQuestionStat>,
): Map<number, KpSummary> {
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
