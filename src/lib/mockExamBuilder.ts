import type { CanonicalQuestionStat, MockExamPolicy, Question, ReviewStage } from '../types'
import { getQuestionMaxScore } from './scoring'
import { shuffleWithSeed } from './shuffle'

function getWeakBucketIndex(stage: ReviewStage | undefined, isDue: boolean): number {
  if (stage === 'wrong') return 0
  if (stage === 'consolidating' && isDue) return 1
  if (!stage || stage === 'unseen') return 2
  if (stage === 'consolidating') return 3
  return 4
}

/**
 * Generates an official-format simulated exam across all eligible questions:
 * - standard: 120 points, 80 single + 20 multiple choice
 * - fire case: 120 points, 3 objective + 3 subjective cases
 * - other safety: 100 points, 20 single + 1 objective case + 3 subjective cases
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

  const useCasePolicy =
    opts.policy === 'case_3_3' ||
    opts.policy === 'other_safety_100' ||
    (opts.policy === undefined &&
      singles.length === 0 &&
      multis.length === 0 &&
      uniqueQuestions.some((q) => Boolean(q.caseId)))

  if (useCasePolicy) {
    const isOtherSafety = opts.policy === 'other_safety_100'
    const standaloneSingleTarget = opts.singleCount ?? (isOtherSafety ? 20 : 0)
    const objCaseTarget = opts.objectiveCaseCount ?? (isOtherSafety ? 1 : 3)
    const subjCaseTarget = opts.subjectiveCaseCount ?? 3
    const standaloneSingles = isOtherSafety
      ? pickByType(
          singles.filter((q) => !q.caseId),
          standaloneSingleTarget,
          `${opts.seed}:single`,
        )
      : []
    const caseTargetScore =
      (opts.fullScore ?? (isOtherSafety ? 100 : 120)) -
      standaloneSingles.reduce((sum, q) => sum + getQuestionMaxScore(q), 0)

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
    const scoreCaseWeakness = (qs: Question[]) => {
      let total = 0
      for (const q of qs) {
        const st = stats.get(q.canonicalId)
        const idx = getWeakBucketIndex(st?.reviewStage, Boolean(st?.isDueForReview))
        total += idx === 0 ? 4 : idx === 1 ? 3 : idx === 2 ? 2 : idx === 3 ? 1 : 0
      }
      return qs.length > 0 ? total / qs.length : 0
    }
    const prepareEntries = (caseMap: Map<string, Question[]>, seed: string) => {
      const entries = Array.from(caseMap.entries()).map(([caseId, qs]) => {
        const sorted = sortCaseInternal(qs)
        const points = sorted.reduce((sum, q) => sum + getQuestionMaxScore(q), 0)
        return { caseId, year: sorted[0]?.year ?? '', qs: sorted, points, weakScore: scoreCaseWeakness(sorted) }
      })
      let ordered = shuffleWithSeed(entries, seed)
      if (opts.strategy === 'weak_first') {
        ordered = [...ordered].sort((a, b) => b.weakScore - a.weakScore)
      }
      return ordered
    }

    const objOrdered = prepareEntries(objCases, `${opts.seed}:obj_cases`)
    const subjOrdered = prepareEntries(subjCases, `${opts.seed}:subj_cases`)
    const greedyPick = (ordered: typeof objOrdered, target: number) => {
      if (target <= 0 || ordered.length === 0) return [] as typeof objOrdered
      if (opts.strategy === 'weak_first') return ordered.slice(0, target)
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
    const buildCombos = (ordered: typeof objOrdered, target: number, limit = 2500) => {
      if (target <= 0 || ordered.length === 0) return [[] as typeof objOrdered]
      const k = Math.min(target, ordered.length)
      const results: Array<typeof objOrdered> = []
      const cur: typeof objOrdered = []
      const pool = ordered.slice(0, Math.min(ordered.length, 24))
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

    const defaultObj = greedyPick(objOrdered, objCaseTarget)
    const defaultSubj = greedyPick(subjOrdered, subjCaseTarget)
    const defaultCaseTotal = [...defaultObj, ...defaultSubj].reduce((sum, e) => sum + e.points, 0)
    if (
      (opts.strategy === 'weak_first' && Math.abs(defaultCaseTotal - caseTargetScore) < 1e-6) ||
      objOrdered.length < objCaseTarget ||
      subjOrdered.length < subjCaseTarget
    ) {
      return [...standaloneSingles, ...defaultObj.flatMap((e) => e.qs), ...defaultSubj.flatMap((e) => e.qs)]
    }

    const objCombos = buildCombos(objOrdered, objCaseTarget)
    const subjCombos = buildCombos(subjOrdered, subjCaseTarget)
    const weakFirst = opts.strategy === 'weak_first'
    const comboWeakScore = (entries: typeof objOrdered) => entries.reduce((sum, entry) => sum + entry.weakScore, 0)
    const maxWeakScore =
      objOrdered.slice(0, objCaseTarget).reduce((sum, entry) => sum + entry.weakScore, 0) +
      subjOrdered.slice(0, subjCaseTarget).reduce((sum, entry) => sum + entry.weakScore, 0)
    let bestObj = defaultObj
    let bestSubj = defaultSubj
    let bestDiff = Math.abs(defaultCaseTotal - caseTargetScore)
    let bestDistinctYears = new Set([...defaultObj, ...defaultSubj].map((e) => e.year)).size
    let bestWeakScore = comboWeakScore([...defaultObj, ...defaultSubj])
    for (const oc of objCombos) {
      const oPts = oc.reduce((sum, e) => sum + e.points, 0)
      const oWeak = comboWeakScore(oc)
      for (const sc of subjCombos) {
        const total = oPts + sc.reduce((sum, e) => sum + e.points, 0)
        const diff = Math.abs(total - caseTargetScore)
        const distinctYears = new Set([...oc, ...sc].map((e) => e.year)).size
        const weakScore = oWeak + comboWeakScore(sc)
        const sameDiff = Math.abs(diff - bestDiff) < 1e-6
        const betterTie = weakFirst
          ? weakScore > bestWeakScore + 1e-9 ||
            (Math.abs(weakScore - bestWeakScore) <= 1e-9 && distinctYears > bestDistinctYears)
          : distinctYears > bestDistinctYears
        if (diff + 1e-6 < bestDiff || (sameDiff && betterTie)) {
          bestDiff = diff
          bestDistinctYears = distinctYears
          bestWeakScore = weakScore
          bestObj = oc
          bestSubj = sc
          if (
            bestDiff < 1e-6 &&
            distinctYears >= objCaseTarget + subjCaseTarget &&
            (!weakFirst || bestWeakScore >= maxWeakScore - 1e-9)
          ) {
            return [...standaloneSingles, ...bestObj.flatMap((e) => e.qs), ...bestSubj.flatMap((e) => e.qs)]
          }
        }
      }
    }
    return [...standaloneSingles, ...bestObj.flatMap((e) => e.qs), ...bestSubj.flatMap((e) => e.qs)]
  }

  return [
    ...pickByType(singles, singleTarget, `${opts.seed}:single`),
    ...pickByType(multis, multiTarget, `${opts.seed}:multi`),
  ]
}
