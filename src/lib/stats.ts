import type {
  CanonicalQuestionStat,
  MockExamPolicy,
  Question,
  ReviewStage,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { getQuestionMaxScore, isSubjectiveSettledItem, scoreQuestion } from './scoring'
import { shuffleWithSeed } from './shuffle'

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
      const evaluated = isSubj ? item.outcome : currentQ ? scoreQuestion(currentQ, item.selected).outcome : item.outcome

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
        if (stat.consecutiveCorrect === 0 || (!stat.hasWrong && !stat.hasOmission)) {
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
    } else if ((stat.hasWrong || stat.hasOmission) && stat.consecutiveCorrect < 2) {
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

function getWeakBucketIndex(stage: ReviewStage | undefined, isDue: boolean): number {
  if (stage === 'wrong') return 0
  if (stage === 'consolidating' && isDue) return 1
  if (!stage || stage === 'unseen') return 2
  if (stage === 'consolidating') return 3
  return 4
}

/**
 * Generates an official-format 120-point simulated exam (80 single + 20 multiple choice)
 * across all eligible questions in a subject.
 */
export function buildMockExamQuestions(
  eligibleQuestions: readonly Question[],
  stats: Map<number, CanonicalQuestionStat>,
  opts: {
    strategy: 'balanced' | 'weak_first'
    seed: string
    policy?: MockExamPolicy
    singleCount?: number
    multiCount?: number
    objectiveCaseCount?: number
    subjectiveCaseCount?: number
    fullScore?: number
  },
): Question[] {
  const singleTarget = opts.singleCount ?? 80
  const multiTarget = opts.multiCount ?? 20
  const uniqueQuestions: Question[] = []
  const seenCanonicals = new Set<number>()
  for (const q of eligibleQuestions) {
    if (seenCanonicals.has(q.canonicalId)) continue
    seenCanonicals.add(q.canonicalId)
    uniqueQuestions.push(q)
  }

  const singles = uniqueQuestions.filter((q) => q.type === 'single_choice')
  const multis = uniqueQuestions.filter((q) => q.type === 'multiple_choice')
  const useCasePolicy =
    opts.policy === 'case_3_3' ||
    (opts.policy === undefined &&
      singles.length === 0 &&
      multis.length === 0 &&
      uniqueQuestions.some((q) => Boolean(q.caseId)))

  if (useCasePolicy) {
    const objCaseTarget = opts.objectiveCaseCount ?? 3
    const subjCaseTarget = opts.subjectiveCaseCount ?? 3
    const objCases = new Map<string, Question[]>()
    const subjCases = new Map<string, Question[]>()
    for (const q of uniqueQuestions) {
      if (!q.caseId) continue
      const targetMap = q.type === 'short_answer' ? subjCases : objCases
      const list = targetMap.get(q.caseId)
      if (list) list.push(q)
      else targetMap.set(q.caseId, [q])
    }
    const sortCaseInternal = (qs: Question[]) => [...qs].sort((a, b) => a.questionNo - b.questionNo || a.id - b.id)
    const prepareEntries = (caseMap: Map<string, Question[]>, seed: string) => {
      const entries = Array.from(caseMap.entries()).map(([caseId, qs]) => {
        const sorted = sortCaseInternal(qs)
        const points = sorted.reduce((sum, q) => sum + getQuestionMaxScore(q), 0)
        return { caseId, year: sorted[0]?.year ?? '', qs: sorted, points }
      })
      let ordered = shuffleWithSeed(entries, seed)
      if (opts.strategy === 'weak_first') {
        const scoreCase = (qs: Question[]) => {
          let total = 0
          for (const q of qs) {
            const st = stats.get(q.canonicalId)
            const idx = getWeakBucketIndex(st?.reviewStage, Boolean(st?.isDueForReview))
            total += idx === 0 ? 4 : idx === 1 ? 3 : idx === 2 ? 2 : idx === 3 ? 1 : 0
          }
          return qs.length > 0 ? total / qs.length : 0
        }
        ordered = [...ordered].sort((a, b) => scoreCase(b.qs) - scoreCase(a.qs))
      }
      return ordered
    }
    const objOrdered = prepareEntries(objCases, `${opts.seed}:obj_cases`)
    const subjOrdered = prepareEntries(subjCases, `${opts.seed}:subj_cases`)
    const greedyPick = (ordered: typeof objOrdered, target: number) => {
      if (target <= 0 || ordered.length === 0) return [] as typeof objOrdered
      const picked: typeof objOrdered = []
      const usedYears = new Set<string>()
      for (const entry of ordered) {
        if (picked.length >= target) break
        if (!usedYears.has(entry.year)) {
          picked.push(entry)
          usedYears.add(entry.year)
        }
      }
      if (picked.length < target) {
        const pickedIds = new Set(picked.map((e) => e.caseId))
        for (const entry of ordered) {
          if (picked.length >= target) break
          if (!pickedIds.has(entry.caseId)) picked.push(entry)
        }
      }
      return picked
    }
    const buildCombos = (ordered: typeof objOrdered, target: number, limit = 90) => {
      if (target <= 0 || ordered.length === 0) return [[] as typeof objOrdered]
      const k = Math.min(target, ordered.length)
      const results: Array<typeof objOrdered> = []
      const cur: typeof objOrdered = []
      const pool = ordered.slice(0, Math.min(ordered.length, 18))
      const dfs = (start: number) => {
        if (results.length >= limit) return
        if (cur.length === k) {
          results.push([...cur])
          return
        }
        for (let i = start; i <= pool.length - (k - cur.length); i++) {
          cur.push(pool[i])
          dfs(i + 1)
          cur.pop()
          if (results.length >= limit) return
        }
      }
      dfs(0)
      return results
    }
    const targetFullScore = opts.fullScore ?? 120
    const defaultObj = greedyPick(objOrdered, objCaseTarget)
    const defaultSubj = greedyPick(subjOrdered, subjCaseTarget)
    const defaultTotal = [...defaultObj, ...defaultSubj].reduce((s, e) => s + e.points, 0)
    if (
      Math.abs(defaultTotal - targetFullScore) < 1e-6 ||
      objOrdered.length < objCaseTarget ||
      subjOrdered.length < subjCaseTarget
    ) {
      return [...defaultObj.flatMap((e) => e.qs), ...defaultSubj.flatMap((e) => e.qs)]
    }
    const objCombos = buildCombos(objOrdered, objCaseTarget, 90)
    const subjCombos = buildCombos(subjOrdered, subjCaseTarget, 90)
    let bestObj = defaultObj
    let bestSubj = defaultSubj
    let bestDiff = Math.abs(defaultTotal - targetFullScore)
    let bestDistinctYears = new Set(defaultObj.map((e) => e.year)).size + new Set(defaultSubj.map((e) => e.year)).size
    for (const oc of objCombos) {
      const oPts = oc.reduce((s, e) => s + e.points, 0)
      const oYears = new Set(oc.map((e) => e.year)).size
      for (const sc of subjCombos) {
        const total = oPts + sc.reduce((s, e) => s + e.points, 0)
        const diff = Math.abs(total - targetFullScore)
        const distinctYears = oYears + new Set(sc.map((e) => e.year)).size
        if (diff + 1e-6 < bestDiff || (Math.abs(diff - bestDiff) < 1e-6 && distinctYears > bestDistinctYears)) {
          bestDiff = diff
          bestDistinctYears = distinctYears
          bestObj = oc
          bestSubj = sc
          if (bestDiff < 1e-6 && distinctYears >= objCaseTarget + subjCaseTarget) {
            return [...bestObj.flatMap((e) => e.qs), ...bestSubj.flatMap((e) => e.qs)]
          }
        }
      }
    }
    return [...bestObj.flatMap((e) => e.qs), ...bestSubj.flatMap((e) => e.qs)]
  }

  const pickByType = (pool: Question[], count: number, typeSeed: string): Question[] => {
    if (count <= 0 || pool.length === 0) return []
    if (opts.strategy === 'balanced') {
      return shuffleWithSeed(pool, typeSeed).slice(0, count)
    }
    const buckets: Question[][] = [[], [], [], [], []]
    for (const q of pool) {
      const st = stats.get(q.canonicalId)
      const idx = getWeakBucketIndex(st?.reviewStage, Boolean(st?.isDueForReview))
      buckets[idx].push(q)
    }
    const ordered: Question[] = []
    for (let i = 0; i < buckets.length; i++) {
      if (buckets[i].length > 0) {
        ordered.push(...shuffleWithSeed(buckets[i], `${typeSeed}:b${i}`))
      }
    }
    return shuffleWithSeed(ordered.slice(0, count), `${typeSeed}:final`)
  }

  return [
    ...pickByType(singles, singleTarget, `${opts.seed}:single`),
    ...pickByType(multis, multiTarget, `${opts.seed}:multi`),
  ]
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

function isFullAnnualPaperRun(run: SettledRun, year: string, eligibleYearIds: Set<number>): boolean {
  if (run.scopeKind !== 'annual') return false
  if (run.isFullPaper === false) return false
  if (run.paperYear && run.paperYear !== year) return false
  if (run.isFullPaper === true && run.paperYear === year) return true
  if (/(多选|客观案例|主观案例|不定项|未做|错题)/.test(run.title)) return false
  if (eligibleYearIds.size === 0 || run.questionIds.length < eligibleYearIds.size) return false
  const runQidSet = new Set(run.questionIds)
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
  progress: SyncableProgress,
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

  return pack.years.map((year) => {
    const qs = questionsByYear.get(year) ?? []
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
      if (r.title.includes(`${year}年真题`) || r.title.includes(`${year}年考试`)) return true
      return r.questionIds.length > 0 && r.questionIds.every((id) => eligibleYearIds.has(id))
    })

    const latestFullRun = yearRuns.find((r) => isFullAnnualPaperRun(r, year, eligibleYearIds))
    const latestSubsetCandidate = yearRuns.find((r) => !isFullAnnualPaperRun(r, year, eligibleYearIds))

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

export {
  buildHistoryDiagnostics,
  type HistoryDiagnostics,
  type MistakeReasonBreakdownEntry,
  type MistakeReasonSubjectBucket,
  type MistakeReasonSummary,
  type PartBreakdownEntry,
  type TrendPoint,
  type TypeBreakdown,
  type WeakKpEntry,
} from './historyDiagnostics'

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
