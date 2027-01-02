import type {
  CanonicalQuestionStat,
  KnowledgePoint,
  MistakeReason,
  Question,
  SettledRun,
  SubjectPack,
} from '../../types'
import { getPrimaryKnowledgePointId } from '../adaptive'
import { getOwn } from '../sanitize/primitives'
import { runUsesEstimatedScore } from '../estimatedScore'
import { getKnowledgePointCategory } from '../lectureLink'
import { buildCanonicalMistakeAnnotations, MISTAKE_REASON_OPTIONS } from '../mistakeAnnotations'
import { displayScorePercent, isSubjectiveSettledItem, roundToHalf } from '../scoring'
import { buildSubjectStatsFromSortedRuns } from '../stats'
import type {
  HistoryDiagnostics,
  MistakeReasonBreakdownEntry,
  MistakeReasonSubjectBucket,
  MistakeReasonSummary,
  PartBreakdownEntry,
  TrendPoint,
  TypeBreakdown,
  WeakKpEntry,
} from './types'

function subjectRank(code: string): number {
  return code === 'fire_technical' ? 0 : code === 'fire_comprehensive' ? 1 : code === 'fire_case' ? 2 : 3
}

function buildTrendDiagnostics(
  scopedRuns: readonly SettledRun[],
  packs: Record<string, SubjectPack>,
): { trendPoints: TrendPoint[]; hasFullExamTrend: boolean } {
  const isFullExamRun = (run: SettledRun) => {
    if (run.isFullPaper === true) return true
    if (run.isFullPaper === false) return false
    if (run.mode !== 'exam') return false
    if (/(多选|客观案例|主观案例|不定项|未做|错题)/.test(run.title)) return false
    const pack = getOwn(packs, run.subjectCode)
    const examConfig = pack?.examConfig
    const fullScore = examConfig?.fullScore ?? 120
    const isCasePack = examConfig?.mockPolicy === 'case_3_3' || (pack?.caseMaterials?.length ?? 0) > 0
    const isOtherSafety = examConfig?.mockPolicy === 'other_safety_100'
    if (run.scopeKind === 'mock') {
      if (Math.abs(run.maxScore - fullScore) > 1e-6) return false
      const minQuestionCount = isOtherSafety ? 30 : isCasePack ? 35 : 100
      return run.questionIds.length >= minQuestionCount
    }
    if (Math.abs(run.maxScore - fullScore) > 1e-6) return false
    return run.questionIds.length >= (isCasePack ? 35 : 100)
  }
  const complete = scopedRuns.filter((run) => !run.items.some((item) => item.gradingStatus === 'pending'))
  const fullCandidates = complete.filter(isFullExamRun)
  const hasFullExamTrend = fullCandidates.length > 0
  const trendSource = hasFullExamTrend ? fullCandidates.slice(-12) : complete.filter((r) => r.maxScore >= 20).slice(-12)

  const trendPoints: TrendPoint[] = trendSource.map((r) => ({
    runId: r.id,
    title: r.title,
    subjectCode: r.subjectCode,
    settledAt: r.settledAt,
    score: r.totalScore,
    maxScore: r.maxScore,
    pct: r.maxScore > 0 ? displayScorePercent((r.totalScore / r.maxScore) * 100) : 0,
    isFullExam: isFullExamRun(r),
    ...(runUsesEstimatedScore(r, getOwn(packs, r.subjectCode)) ? { hasEstimatedScore: true } : {}),
  }))
  return { trendPoints, hasFullExamTrend }
}

function buildTypeAndTimingDiagnostics(
  scopedRuns: readonly SettledRun[],
  packs: Record<string, SubjectPack>,
): {
  runsBySubject: Map<string, SettledRun[]>
  typeBreakdown: TypeBreakdown
  timedRunCount: number
  avgElapsedMs: number | null
  avgSecPerQuestion: number | null
} {
  const qTypeBySubject = new Map<string, Map<number, Question['type']>>()
  for (const [code, pack] of Object.entries(packs)) {
    qTypeBySubject.set(code, new Map(pack.questions.map((q) => [q.id, q.type])))
  }

  let singleTotal = 0
  let singleCorrect = 0
  let singleWrongOrSkipped = 0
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
          if ((item.textAnswer ?? '').trim().length > 0) answeredInRun += 1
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
      const answered = item.selected.length > 0
      if (answered) answeredInRun += 1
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
        else singleWrongOrSkipped += 1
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
  const singleWrongPct = singleTotal > 0 ? Math.max(0, 100 - singlePct) : 0
  const multiCorrectPct = multiTotal > 0 ? Math.round((multiCorrect / multiTotal) * 100) : 0
  const rawMultiOmissionPct = multiTotal > 0 ? Math.round((multiOmission / multiTotal) * 100) : 0
  const multiOmissionPct = Math.min(rawMultiOmissionPct, Math.max(0, 100 - multiCorrectPct))
  const multiWrongPct = multiTotal > 0 ? Math.max(0, 100 - multiCorrectPct - multiOmissionPct) : 0
  const indefiniteCorrectPct = indefiniteTotal > 0 ? Math.round((indefiniteCorrect / indefiniteTotal) * 100) : 0
  const rawIndefOmissionPct = indefiniteTotal > 0 ? Math.round((indefiniteOmission / indefiniteTotal) * 100) : 0
  const indefiniteOmissionPct = Math.min(rawIndefOmissionPct, Math.max(0, 100 - indefiniteCorrectPct))
  const indefiniteWrongPct = indefiniteTotal > 0 ? Math.max(0, 100 - indefiniteCorrectPct - indefiniteOmissionPct) : 0
  const subjectiveScorePct = subjectiveMaxScore > 0 ? Math.round((subjectiveEarnedScore / subjectiveMaxScore) * 100) : 0

  return {
    runsBySubject,
    typeBreakdown: {
      singleTotal,
      singleCorrect,
      singleWrongOrSkipped,
      singlePct,
      singleWrongPct,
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
    timedRunCount,
    avgElapsedMs: timedRunCount > 0 ? Math.round(sumElapsedMs / timedRunCount) : null,
    avgSecPerQuestion:
      timedRunCount > 0 && sumTimedQuestions > 0
        ? Math.round((sumAnsweredElapsedMs / 1000 / sumTimedQuestions) * 10) / 10
        : null,
  }
}

function buildMasteryAndMistakeDiagnostics(
  packs: Record<string, SubjectPack>,
  runsBySubject: Map<string, SettledRun[]>,
  filterSubject: string,
  statsBySubject?: Record<string, Map<number, CanonicalQuestionStat>>,
): {
  partBreakdown: PartBreakdownEntry[]
  weakKps: WeakKpEntry[]
  mistakeReasons: MistakeReasonSummary
} {
  const partBreakdown: PartBreakdownEntry[] = []
  const weakKps: WeakKpEntry[] = []
  const selectedPack = filterSubject === 'all' ? undefined : getOwn(packs, filterSubject)
  const targetPacks = (filterSubject === 'all' ? Object.values(packs) : selectedPack ? [selectedPack] : []).sort(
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
    const stats = statsBySubject?.[pack.subject.code] ?? buildSubjectStatsFromSortedRuns(pack, subjectRuns, nowMs)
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
      const primaryKpId = getPrimaryKnowledgePointId(pack, q, kpById)
      const primaryKp = primaryKpId !== undefined ? kpById.get(primaryKpId) : undefined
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
    partBreakdown,
    weakKps: weakKps.slice(0, 10),
    mistakeReasons: {
      annotatedQuestionCount,
      entries: mistakeReasonEntries,
    },
  }
}

/**
 * Computes score trend, single-vs-multiple choice breakdown, timing averages,
 * top weak knowledge points, and mistake-reason breakdown for the History diagnostics panel.
 */
export function buildHistoryDiagnostics(
  runs: readonly SettledRun[],
  packs: Record<string, SubjectPack>,
  filterSubject: string,
  statsBySubject?: Record<string, Map<number, CanonicalQuestionStat>>,
): HistoryDiagnostics {
  const scopedRuns = runs
    .filter((r) => filterSubject === 'all' || r.subjectCode === filterSubject)
    .sort((a, b) => {
      if (a.settledAt !== b.settledAt) return a.settledAt - b.settledAt
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })

  const { trendPoints, hasFullExamTrend } = buildTrendDiagnostics(scopedRuns, packs)
  const { runsBySubject, typeBreakdown, timedRunCount, avgElapsedMs, avgSecPerQuestion } =
    buildTypeAndTimingDiagnostics(scopedRuns, packs)
  const { partBreakdown, weakKps, mistakeReasons } = buildMasteryAndMistakeDiagnostics(
    packs,
    runsBySubject,
    filterSubject,
    statsBySubject,
  )

  return {
    trendPoints,
    hasFullExamTrend,
    typeBreakdown,
    partBreakdown,
    weakKps,
    mistakeReasons,
    timedRunCount,
    avgElapsedMs,
    avgSecPerQuestion,
  }
}
