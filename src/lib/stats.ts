import type {
  CanonicalQuestionStat,
  KnowledgePoint,
  MistakeReason,
  MockExamPolicy,
  Question,
  ReviewStage,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { getKnowledgePointCategory } from './lectureLink'
import { buildCanonicalMistakeAnnotations, MISTAKE_REASON_OPTIONS } from './mistakeAnnotations'
import { isSubjectiveSettledItem, roundToHalf, scoreQuestion } from './scoring'
import { shuffleWithSeed } from './shuffle'

export const CONSOLIDATION_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000
export const MIN_CONSOLIDATION_GAP_MS = 24 * 60 * 60 * 1000

function buildSubjectStatsFromSortedRuns(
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
    const pickCases = (caseMap: Map<string, Question[]>, target: number, seed: string): Question[] => {
      const entries = Array.from(caseMap.entries()).map(([caseId, qs]) => ({
        caseId,
        year: qs[0]?.year ?? '',
        qs: sortCaseInternal(qs),
      }))
      if (target <= 0 || entries.length === 0) return []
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
      // Prefer spreading across distinct years first when enough years exist
      const picked: typeof entries = []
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
      return picked.flatMap((e) => e.qs)
    }
    return [
      ...pickCases(objCases, objCaseTarget, `${opts.seed}:obj_cases`),
      ...pickCases(subjCases, subjCaseTarget, `${opts.seed}:subj_cases`),
    ]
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

export interface TrendPoint {
  runId: string
  title: string
  subjectCode: string
  settledAt: number
  score: number
  maxScore: number
  pct: number
  isFullExam: boolean
}

export interface TypeBreakdown {
  singleTotal: number
  singleCorrect: number
  singlePct: number
  multiTotal: number
  multiCorrect: number
  multiOmission: number
  multiWrongOrSkipped: number
  multiCorrectPct: number
  multiOmissionPct: number
  multiWrongPct: number
  indefiniteTotal: number
  indefiniteCorrect: number
  indefiniteOmission: number
  indefiniteWrongOrSkipped: number
  indefiniteCorrectPct: number
  indefiniteOmissionPct: number
  indefiniteWrongPct: number
  subjectiveTotal: number
  subjectivePending: number
  subjectiveEarnedScore: number
  subjectiveMaxScore: number
  subjectiveScorePct: number
  subjectiveFullCount: number
  subjectivePartialCount: number
  subjectiveZeroCount: number
}

export interface WeakKpEntry {
  subjectCode: string
  subjectShortName: string
  kp: KnowledgePoint
  wrongCount: number
  attemptCount: number
  totalCount: number
  masteryPct: number
  wrongQuestionIds: number[]
}

export interface PartBreakdownEntry {
  subjectCode: string
  subjectShortName: string
  partLabel: string
  attemptedCount: number
  totalCount: number
  correctCount: number
  wrongCount: number
  masteryPct: number
  coveragePct: number
  wrongQuestionIds: number[]
}

export interface MistakeReasonSubjectBucket {
  subjectCode: string
  subjectShortName: string
  questionIds: number[]
}

export interface MistakeReasonBreakdownEntry {
  reason: MistakeReason
  label: string
  shortLabel: string
  questionCount: number
  pct: number
  subjects: MistakeReasonSubjectBucket[]
}

export interface MistakeReasonSummary {
  annotatedQuestionCount: number
  entries: MistakeReasonBreakdownEntry[]
}

export interface HistoryDiagnostics {
  trendPoints: TrendPoint[]
  hasFullExamTrend: boolean
  typeBreakdown: TypeBreakdown
  partBreakdown: PartBreakdownEntry[]
  weakKps: WeakKpEntry[]
  mistakeReasons: MistakeReasonSummary
  timedRunCount: number
  avgElapsedMs: number | null
  avgSecPerQuestion: number | null
}

/**
 * Computes score trend, single-vs-multiple choice breakdown, timing averages,
 * top weak knowledge points, and mistake-reason breakdown for the History diagnostics panel.
 */
export function buildHistoryDiagnostics(
  runs: readonly SettledRun[],
  packs: Record<string, SubjectPack>,
  filterSubject: string,
): HistoryDiagnostics {
  const scopedRuns = runs
    .filter((r) => filterSubject === 'all' || r.subjectCode === filterSubject)
    .sort((a, b) => {
      if (a.settledAt !== b.settledAt) return a.settledAt - b.settledAt
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })

  const isFullExamRun = (run: SettledRun) => {
    if (run.isFullPaper === true || run.scopeKind === 'mock') return true
    if (run.isFullPaper === false) return false
    if (run.maxScore !== 120 || run.mode !== 'exam') return false
    if (/(多选|客观案例|主观案例|不定项|未做|错题)/.test(run.title)) return false
    const pack = packs[run.subjectCode]
    const isCasePack = pack?.examConfig?.mockPolicy === 'case_3_3' || (pack?.caseMaterials?.length ?? 0) > 0
    return run.questionIds.length >= (isCasePack ? 35 : 100)
  }
  const fullCandidates = scopedRuns.filter(isFullExamRun)
  const hasFullExamTrend = fullCandidates.length > 0
  const trendSource = hasFullExamTrend
    ? fullCandidates.slice(-12)
    : scopedRuns.filter((r) => r.maxScore >= 20).slice(-12)

  const trendPoints: TrendPoint[] = trendSource.map((r) => ({
    runId: r.id,
    title: r.title,
    subjectCode: r.subjectCode,
    settledAt: r.settledAt,
    score: r.totalScore,
    maxScore: r.maxScore,
    pct: r.maxScore > 0 ? Math.round((r.totalScore / r.maxScore) * 100) : 0,
    isFullExam: isFullExamRun(r),
  }))

  const qTypeBySubject = new Map<string, Map<number, Question['type']>>()
  for (const [code, pack] of Object.entries(packs)) {
    qTypeBySubject.set(code, new Map(pack.questions.map((q) => [q.id, q.type])))
  }

  let singleTotal = 0
  let singleCorrect = 0
  let multiTotal = 0
  let multiCorrect = 0
  let multiOmission = 0
  let multiWrongOrSkipped = 0
  let indefiniteTotal = 0
  let indefiniteCorrect = 0
  let indefiniteOmission = 0
  let indefiniteWrongOrSkipped = 0
  let subjectiveTotal = 0
  let subjectivePending = 0
  let subjectiveEarnedScore = 0
  let subjectiveMaxScore = 0
  let subjectiveFullCount = 0
  let subjectivePartialCount = 0
  let subjectiveZeroCount = 0

  let timedRunCount = 0
  let sumElapsedMs = 0
  let sumAnsweredElapsedMs = 0
  let sumTimedQuestions = 0

  const runsBySubject = new Map<string, SettledRun[]>()

  for (const run of scopedRuns) {
    const subjectList = runsBySubject.get(run.subjectCode)
    if (subjectList) subjectList.push(run)
    else runsBySubject.set(run.subjectCode, [run])

    let answeredInRun = 0
    const qTypes = qTypeBySubject.get(run.subjectCode)
    for (const item of run.items) {
      const qType =
        item.questionType ??
        qTypes?.get(item.questionId) ??
        (isSubjectiveSettledItem(item) ? 'short_answer' : item.maxScore >= 2 ? 'multiple_choice' : 'single_choice')
      if (qType === 'short_answer') {
        if (item.gradingStatus === 'pending') {
          subjectivePending += 1
          continue
        }
        if (item.gradingStatus !== 'self' && item.gradingStatus !== 'ai_assisted') continue
        answeredInRun += 1
        subjectiveTotal += 1
        subjectiveEarnedScore += item.earnedScore
        subjectiveMaxScore += item.maxScore
        if (item.outcome === 'correct') subjectiveFullCount += 1
        else if (item.outcome === 'omission') subjectivePartialCount += 1
        else subjectiveZeroCount += 1
        continue
      }
      if (item.selected.length === 0) continue
      answeredInRun += 1
      if (qType === 'indefinite_choice') {
        indefiniteTotal += 1
        if (item.outcome === 'correct') indefiniteCorrect += 1
        else if (item.outcome === 'omission') indefiniteOmission += 1
        else indefiniteWrongOrSkipped += 1
      } else if (qType === 'multiple_choice') {
        multiTotal += 1
        if (item.outcome === 'correct') multiCorrect += 1
        else if (item.outcome === 'omission') multiOmission += 1
        else multiWrongOrSkipped += 1
      } else {
        singleTotal += 1
        if (item.outcome === 'correct') singleCorrect += 1
      }
    }

    if (typeof run.elapsedMs === 'number' && run.elapsedMs > 0 && run.items.length > 0) {
      timedRunCount += 1
      sumElapsedMs += run.elapsedMs
      if (answeredInRun > 0) {
        sumAnsweredElapsedMs += run.elapsedMs
        sumTimedQuestions += answeredInRun
      }
    }
  }

  const singlePct = singleTotal > 0 ? Math.round((singleCorrect / singleTotal) * 100) : 0
  const multiCorrectPct = multiTotal > 0 ? Math.round((multiCorrect / multiTotal) * 100) : 0
  const rawMultiOmissionPct = multiTotal > 0 ? Math.round((multiOmission / multiTotal) * 100) : 0
  const multiOmissionPct = Math.min(rawMultiOmissionPct, Math.max(0, 100 - multiCorrectPct))
  const multiWrongPct = multiTotal > 0 ? Math.max(0, 100 - multiCorrectPct - multiOmissionPct) : 0
  const indefiniteCorrectPct = indefiniteTotal > 0 ? Math.round((indefiniteCorrect / indefiniteTotal) * 100) : 0
  const rawIndefOmissionPct = indefiniteTotal > 0 ? Math.round((indefiniteOmission / indefiniteTotal) * 100) : 0
  const indefiniteOmissionPct = Math.min(rawIndefOmissionPct, Math.max(0, 100 - indefiniteCorrectPct))
  const indefiniteWrongPct = indefiniteTotal > 0 ? Math.max(0, 100 - indefiniteCorrectPct - indefiniteOmissionPct) : 0
  const subjectiveScorePct = subjectiveMaxScore > 0 ? Math.round((subjectiveEarnedScore / subjectiveMaxScore) * 100) : 0

  const partBreakdown: PartBreakdownEntry[] = []
  const weakKps: WeakKpEntry[] = []
  const subjectRank = (code: string) =>
    code === 'fire_technical' ? 0 : code === 'fire_comprehensive' ? 1 : code === 'fire_case' ? 2 : 3
  const targetPacks = (
    filterSubject === 'all' ? Object.values(packs) : packs[filterSubject] ? [packs[filterSubject]] : []
  ).sort(
    (a, b) =>
      subjectRank(a.subject.code) - subjectRank(b.subject.code) ||
      (a.subject.code < b.subject.code ? -1 : a.subject.code > b.subject.code ? 1 : 0),
  )

  let annotatedQuestionCount = 0
  const reasonAccum = new Map<
    MistakeReason,
    {
      questionCount: number
      subjects: Map<string, MistakeReasonSubjectBucket>
    }
  >()

  const nowMs = Date.now()
  for (const pack of targetPacks) {
    const subjectRuns = runsBySubject.get(pack.subject.code) ?? []
    const stats = buildSubjectStatsFromSortedRuns(pack, subjectRuns, nowMs)
    const activeAnnotations = buildCanonicalMistakeAnnotations(pack, subjectRuns)
    const seenAnnotatedCanonicals = new Set<number>()
    const kpById = new Map<number, KnowledgePoint>()
    const kpMap = new Map<
      number,
      { totalCount: number; attemptCount: number; correctCount: number; wrongIds: number[] }
    >()
    const partMap = new Map<
      string,
      { totalCount: number; attemptedCount: number; correctCount: number; wrongIds: number[] }
    >()
    for (const kp of pack.knowledgePoints) {
      kpById.set(kp.id, kp)
      kpMap.set(kp.id, { totalCount: 0, attemptCount: 0, correctCount: 0, wrongIds: [] })
      const partLabel = getKnowledgePointCategory(kp)
      if (!partMap.has(partLabel)) {
        partMap.set(partLabel, { totalCount: 0, attemptedCount: 0, correctCount: 0, wrongIds: [] })
      }
    }
    for (const q of pack.questions) {
      if (q.isolated) continue
      const st = stats.get(q.canonicalId)
      const primaryKp = q.kpIds.length > 0 ? kpById.get(q.kpIds[0]) : undefined
      const partLabel = primaryKp ? getKnowledgePointCategory(primaryKp) : '其他'
      let partBucket = partMap.get(partLabel)
      if (!partBucket) {
        partBucket = { totalCount: 0, attemptedCount: 0, correctCount: 0, wrongIds: [] }
        partMap.set(partLabel, partBucket)
      }
      partBucket.totalCount += 1
      if (st && st.attemptCount > 0) {
        partBucket.attemptedCount += 1
        if (st.latestOutcome === 'correct') partBucket.correctCount += 1
        else if (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission') {
          partBucket.wrongIds.push(q.id)
        }
      }
      for (const kpId of new Set(q.kpIds)) {
        const entry = kpMap.get(kpId)
        if (!entry) continue
        entry.totalCount += 1
        if (st && st.attemptCount > 0) {
          entry.attemptCount += 1
          if (st.latestOutcome === 'correct') entry.correctCount += 1
          else if (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission') {
            entry.wrongIds.push(q.id)
          }
        }
      }

      if (!seenAnnotatedCanonicals.has(q.canonicalId)) {
        const ann = activeAnnotations.get(q.canonicalId)
        if (ann && ann.reasons.length > 0) {
          seenAnnotatedCanonicals.add(q.canonicalId)
          annotatedQuestionCount += 1
          for (const reason of ann.reasons) {
            let bucket = reasonAccum.get(reason)
            if (!bucket) {
              bucket = { questionCount: 0, subjects: new Map() }
              reasonAccum.set(reason, bucket)
            }
            bucket.questionCount += 1
            let subBucket = bucket.subjects.get(pack.subject.code)
            if (!subBucket) {
              subBucket = {
                subjectCode: pack.subject.code,
                subjectShortName: pack.subject.shortName,
                questionIds: [],
              }
              bucket.subjects.set(pack.subject.code, subBucket)
            }
            subBucket.questionIds.push(q.id)
          }
        }
      }
    }
    for (const [partLabel, bucket] of partMap.entries()) {
      if (bucket.totalCount === 0) continue
      partBreakdown.push({
        subjectCode: pack.subject.code,
        subjectShortName: pack.subject.shortName,
        partLabel,
        attemptedCount: bucket.attemptedCount,
        totalCount: bucket.totalCount,
        correctCount: bucket.correctCount,
        wrongCount: bucket.wrongIds.length,
        masteryPct: bucket.attemptedCount > 0 ? Math.round((bucket.correctCount / bucket.attemptedCount) * 100) : 0,
        coveragePct: Math.round((bucket.attemptedCount / bucket.totalCount) * 100),
        wrongQuestionIds: bucket.wrongIds,
      })
    }
    for (const kp of pack.knowledgePoints) {
      const entry = kpMap.get(kp.id)
      if (!entry || entry.wrongIds.length === 0) continue
      const masteryPct = entry.attemptCount > 0 ? Math.round((entry.correctCount / entry.attemptCount) * 100) : 0
      weakKps.push({
        subjectCode: pack.subject.code,
        subjectShortName: pack.subject.shortName,
        kp,
        wrongCount: entry.wrongIds.length,
        attemptCount: entry.attemptCount,
        totalCount: entry.totalCount,
        masteryPct,
        wrongQuestionIds: entry.wrongIds,
      })
    }
  }

  weakKps.sort(
    (a, b) =>
      b.wrongCount - a.wrongCount || a.masteryPct - b.masteryPct || b.totalCount - a.totalCount || a.kp.id - b.kp.id,
  )

  const optionOrder = new Map(MISTAKE_REASON_OPTIONS.map((opt, idx) => [opt.value, idx]))
  const mistakeReasonEntries: MistakeReasonBreakdownEntry[] = []
  for (const option of MISTAKE_REASON_OPTIONS) {
    const bucket = reasonAccum.get(option.value)
    if (!bucket || bucket.questionCount === 0) continue
    mistakeReasonEntries.push({
      reason: option.value,
      label: option.label,
      shortLabel: option.short,
      questionCount: bucket.questionCount,
      pct: annotatedQuestionCount > 0 ? Math.round((bucket.questionCount / annotatedQuestionCount) * 100) : 0,
      subjects: Array.from(bucket.subjects.values()).sort(
        (a, b) =>
          subjectRank(a.subjectCode) - subjectRank(b.subjectCode) ||
          (a.subjectCode < b.subjectCode ? -1 : a.subjectCode > b.subjectCode ? 1 : 0),
      ),
    })
  }
  mistakeReasonEntries.sort(
    (a, b) =>
      b.questionCount - a.questionCount || (optionOrder.get(a.reason) ?? 99) - (optionOrder.get(b.reason) ?? 99),
  )

  return {
    trendPoints,
    hasFullExamTrend,
    typeBreakdown: {
      singleTotal,
      singleCorrect,
      singlePct,
      multiTotal,
      multiCorrect,
      multiOmission,
      multiWrongOrSkipped,
      multiCorrectPct,
      multiOmissionPct,
      multiWrongPct,
      indefiniteTotal,
      indefiniteCorrect,
      indefiniteOmission,
      indefiniteWrongOrSkipped,
      indefiniteCorrectPct,
      indefiniteOmissionPct,
      indefiniteWrongPct,
      subjectiveTotal,
      subjectivePending,
      subjectiveEarnedScore: roundToHalf(subjectiveEarnedScore),
      subjectiveMaxScore: roundToHalf(subjectiveMaxScore),
      subjectiveScorePct,
      subjectiveFullCount,
      subjectivePartialCount,
      subjectiveZeroCount,
    },
    partBreakdown,
    weakKps: weakKps.slice(0, 10),
    mistakeReasons: {
      annotatedQuestionCount,
      entries: mistakeReasonEntries,
    },
    timedRunCount,
    avgElapsedMs: timedRunCount > 0 ? Math.round(sumElapsedMs / timedRunCount) : null,
    avgSecPerQuestion:
      timedRunCount > 0 && sumTimedQuestions > 0
        ? Math.round((sumAnsweredElapsedMs / 1000 / sumTimedQuestions) * 10) / 10
        : null,
  }
}

export function formatDurationClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`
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
