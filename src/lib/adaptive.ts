import type {
  KnowledgePoint,
  KnowledgePointAdaptiveStat,
  Question,
  QuestionOutcome,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { beijingDayKey } from './dateTime'
import { isSubjectiveSettledItem, resolveEffectiveSubjectiveOutcome, scoreQuestion } from './scoring'
import { isValidBeijingTimestamp } from './progressSanitize'

const DAY_MS = 24 * 60 * 60 * 1000
const SAME_QUESTION_COOLDOWN_MS = DAY_MS
const MIN_EVIDENCE_QUESTIONS = 5
const MAX_INTERVAL_WITHOUT_EVIDENCE_DAYS = 3
const VALIDATION_INTERVALS = [3, 7, 14, 30] as const
const MAINTENANCE_INTERVALS = [1, 3, 7, 14, 30] as const

export interface AdaptiveReviewSelection {
  questions: Question[]
  weakQuestionCount: number
  dueQuestionCount: number
  coverageQuestionCount: number
  maintenanceQuestionCount: number
  weakKpCount: number
  dueKpCount: number
  coverageKpCount: number
  insufficientData: boolean
  shortfall: number
  nextCooldownEndAt?: number
  cooldownRemainingMs?: number
  cooldownSameBeijingDay?: boolean
}

export interface AdaptiveReviewOptions {
  limit?: number
  nowMs?: number
  stats?: Map<number, KnowledgePointAdaptiveStat>
}

function evidenceThreshold(stat: KnowledgePointAdaptiveStat): number {
  return stat.questionCount > 0 ? Math.min(MIN_EVIDENCE_QUESTIONS, stat.questionCount) : MIN_EVIDENCE_QUESTIONS
}

function kindPriority(kind: string): number {
  if (kind === 'topic') return 0
  if (kind === 'section') return 1
  return 2
}

function getPrimaryKnowledgePointIdFromMap(
  kpById: Map<number, KnowledgePoint>,
  question: Question,
): number | undefined {
  return Array.from(new Set(question.kpIds))
    .map((id) => kpById.get(id))
    .filter((kp): kp is KnowledgePoint => Boolean(kp))
    .sort((a, b) => kindPriority(a.kind) - kindPriority(b.kind) || a.id - b.id)[0]?.id
}

/**
 * Adaptive scheduling is knowledge-point based. A question with several
 * mappings is assigned to one primary KP so one answer cannot inflate several
 * knowledge-point histories at once.
 */
export function getPrimaryKnowledgePointId(
  pack: SubjectPack,
  question: Question,
  kpById?: Map<number, KnowledgePoint>,
): number | undefined {
  const map = kpById ?? new Map(pack.knowledgePoints.map((kp) => [kp.id, kp]))
  return getPrimaryKnowledgePointIdFromMap(map, question)
}

function emptyAdaptiveStat(kpId: number): KnowledgePointAdaptiveStat {
  return {
    kpId,
    questionCount: 0,
    attemptCount: 0,
    distinctAnswered: 0,
    wrongCount: 0,
    omissionCount: 0,
    currentWrongCount: 0,
    currentOmissionCount: 0,
    latestOutcomeByQuestion: {},
    intervalDays: 0,
    isDue: false,
    validationSteps: 0,
    status: 'unseen',
    memoryStage: 'unseen',
    coverageRatio: 0,
    answeredCanonicalIds: [],
    validationQuestionIds: [],
    lastSeenAtByQuestion: {},
  }
}

function resetValidation(stat: KnowledgePointAdaptiveStat, at: number, canonicalId: number) {
  stat.lastWrongAt = at
  stat.validationSteps = 0
  stat.validationQuestionIds = [canonicalId]
  stat.lastValidationDay = beijingDayKey(at)
  stat.intervalDays = 1
  stat.nextReviewAt = at
}

function downgradeValidationOnOmission(stat: KnowledgePointAdaptiveStat, at: number, canonicalId: number) {
  // MAINTENANCE_INTERVALS ([1,3,7,14,30]) is shifted +1 relative to VALIDATION_INTERVALS ([3,7,14,30]).
  // Normalize into VALIDATION_INTERVALS space before stepping back so recovery drops one real tier.
  const baseStep = stat.lastWrongAt === undefined ? Math.max(0, stat.validationSteps - 1) : stat.validationSteps
  stat.lastWrongAt = at
  stat.validationSteps = Math.max(0, baseStep - 2)
  stat.validationQuestionIds = [canonicalId]
  stat.lastValidationDay = beijingDayKey(at)
  stat.intervalDays = VALIDATION_INTERVALS[stat.validationSteps - 1] ?? 1
  stat.nextReviewAt = at
}

function advanceValidation(stat: KnowledgePointAdaptiveStat, at: number, dayKey: string) {
  const intervals = stat.lastWrongAt === undefined ? MAINTENANCE_INTERVALS : VALIDATION_INTERVALS
  // Cap the tier itself so meeting the evidence threshold can't unlock several intervals at once.
  const maxStep =
    stat.distinctAnswered < evidenceThreshold(stat)
      ? intervals.indexOf(MAX_INTERVAL_WITHOUT_EVIDENCE_DAYS) + 1
      : intervals.length
  stat.validationSteps = Math.min(stat.validationSteps + 1, maxStep)
  stat.lastValidationDay = dayKey
  stat.intervalDays = intervals[stat.validationSteps - 1]
  stat.nextReviewAt = at + stat.intervalDays * DAY_MS + 1
}

function allAvailableQuestionsValidated(
  availableCanonicals: Set<number> | undefined,
  validationQuestionIds: readonly number[],
): boolean {
  if (!availableCanonicals || availableCanonicals.size === 0) return false
  if (validationQuestionIds.length < availableCanonicals.size) return false
  const validated = new Set(validationQuestionIds)
  for (const cid of availableCanonicals) {
    if (!validated.has(cid)) return false
  }
  return true
}

function outcomeSeverity(outcome: QuestionOutcome): number {
  if (outcome === 'wrong') return 3
  if (outcome === 'omission') return 2
  if (outcome === 'correct') return 1
  return 0
}

/**
 * Derives knowledge-point-level spaced repetition state from all settled
 * objective-question runs. The original result snapshots remain untouched;
 * this function only derives current learning state from their selections.
 */
export function buildKnowledgePointAdaptiveStats(
  pack: SubjectPack,
  progress: Pick<SyncableProgress, 'settledRuns'>,
  nowMs = Date.now(),
): Map<number, KnowledgePointAdaptiveStat> {
  const stats = new Map<number, KnowledgePointAdaptiveStat>()
  const kpById = new Map<number, KnowledgePoint>()
  for (const kp of pack.knowledgePoints) {
    kpById.set(kp.id, kp)
    stats.set(kp.id, emptyAdaptiveStat(kp.id))
  }

  const questionById = new Map<number, Question>()
  const questionByCanonical = new Map<number, Question>()
  const primaryKpByQuestionId = new Map<number, number>()
  const availableCanonicalsByKp = new Map<number, Set<number>>()
  for (const question of pack.questions) {
    questionById.set(question.id, question)
    if (!questionByCanonical.has(question.canonicalId)) {
      questionByCanonical.set(question.canonicalId, question)
    }
    if (question.isolated) continue
    const kpId = getPrimaryKnowledgePointIdFromMap(kpById, question)
    if (kpId === undefined) continue
    primaryKpByQuestionId.set(question.id, kpId)
    const stat = stats.get(kpId)
    if (!stat) continue
    stat.questionCount += 1
    let set = availableCanonicalsByKp.get(kpId)
    if (!set) {
      set = new Set<number>()
      availableCanonicalsByKp.set(kpId, set)
    }
    set.add(question.canonicalId)
  }

  const runs: SettledRun[] = Object.values(progress.settledRuns)
    .filter((run) => run.subjectCode === pack.subject.code && isValidBeijingTimestamp(run.settledAt))
    .sort((a, b) => {
      if (a.settledAt !== b.settledAt) return a.settledAt - b.settledAt
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })

  for (const run of runs) {
    // Evaluate due state once per KP per run so later questions in the same review batch
    // are not blocked when an earlier non-advancing answer updates nextReviewAt.
    const dueAtRunStartByKp = new Map<number, boolean>()
    type RunEntry = {
      item: SettledItem
      canonicalId: number
      outcome: QuestionOutcome
    }
    const entriesByKp = new Map<number, RunEntry[]>()

    for (const item of run.items) {
      const question = questionById.get(item.questionId) ?? questionByCanonical.get(item.canonicalId)
      if (question?.isolated) continue
      const kpId = question
        ? (primaryKpByQuestionId.get(question.id) ?? getPrimaryKnowledgePointIdFromMap(kpById, question))
        : undefined
      if (kpId === undefined) continue
      const stat = stats.get(kpId)
      if (!stat) continue

      const isSubj = question?.type === 'short_answer' || isSubjectiveSettledItem(item)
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

      const canonicalId = question ? question.canonicalId : item.canonicalId
      // Subjective items are never re-scored against objective answer keys;
      // >=60% advances validation as 'correct', 50%-59.9% steps back as 'omission', <50% resets as 'wrong'.
      const outcome: QuestionOutcome = isSubj
        ? resolveEffectiveSubjectiveOutcome(item)
        : question
          ? scoreQuestion(question, item.selected).outcome
          : item.outcome
      let entries = entriesByKp.get(kpId)
      if (!entries) {
        entries = []
        entriesByKp.set(kpId, entries)
      }
      entries.push({ item, canonicalId, outcome })
    }

    // Aggregate all answers for the same (run, KP) pair in a deterministic order so
    // item ordering within a settled run cannot change scheduling results.
    for (const [kpId, rawEntries] of entriesByKp) {
      const stat = stats.get(kpId)
      if (!stat) continue
      const entries = [...rawEntries].sort(
        (a, b) => a.canonicalId - b.canonicalId || a.item.questionId - b.item.questionId,
      )
      const outcomeByCanonicalInRun = new Map<number, QuestionOutcome>()
      let runLatestOutcome: QuestionOutcome | undefined

      for (const entry of entries) {
        const { canonicalId, outcome } = entry
        const lastSeen = stat.lastSeenAtByQuestion[canonicalId]
        if (lastSeen === undefined || run.settledAt > lastSeen) stat.lastSeenAtByQuestion[canonicalId] = run.settledAt

        stat.attemptCount += 1
        if (!stat.answeredCanonicalIds.includes(canonicalId)) {
          stat.answeredCanonicalIds.push(canonicalId)
        }
        stat.distinctAnswered = stat.answeredCanonicalIds.length
        if (outcome === 'wrong') stat.wrongCount += 1
        else if (outcome === 'omission') stat.omissionCount += 1

        const existingRunOutcome = outcomeByCanonicalInRun.get(canonicalId)
        if (existingRunOutcome === undefined || outcomeSeverity(outcome) > outcomeSeverity(existingRunOutcome)) {
          outcomeByCanonicalInRun.set(canonicalId, outcome)
        }
        if (runLatestOutcome === undefined || outcomeSeverity(outcome) > outcomeSeverity(runLatestOutcome)) {
          runLatestOutcome = outcome
        }
      }
      for (const [canonicalId, outcome] of outcomeByCanonicalInRun) {
        stat.latestOutcomeByQuestion[canonicalId] = outcome
      }
      stat.latestOutcome = runLatestOutcome
      stat.latestAt = run.settledAt

      const wrongEntries = entries.filter((entry) => entry.outcome === 'wrong')
      if (wrongEntries.length > 0) {
        // Same-run adverse answers apply at most one reset, using the worst (wrong) tier.
        const representative = wrongEntries[wrongEntries.length - 1]
        resetValidation(stat, run.settledAt, representative.canonicalId)
        continue
      }
      const omissionEntries = entries.filter((entry) => entry.outcome === 'omission')
      if (omissionEntries.length > 0) {
        const representative = omissionEntries[omissionEntries.length - 1]
        downgradeValidationOnOmission(stat, run.settledAt, representative.canonicalId)
        continue
      }

      const correctEntries = entries.filter((entry) => entry.outcome === 'correct')
      if (correctEntries.length === 0) continue

      let isDueAtAttempt = dueAtRunStartByKp.get(kpId)
      if (isDueAtAttempt === undefined) {
        isDueAtAttempt = stat.nextReviewAt === undefined || run.settledAt >= stat.nextReviewAt
        dueAtRunStartByKp.set(kpId, isDueAtAttempt)
      }
      const dayKey = beijingDayKey(run.settledAt)

      for (const entry of correctEntries) {
        const canonicalId = entry.canonicalId
        const lastWrongAt = stat.lastWrongAt
        if (lastWrongAt === undefined && stat.validationSteps === 0) {
          stat.validationQuestionIds = [canonicalId]
          advanceValidation(stat, run.settledAt, dayKey)
          continue
        }
        if (lastWrongAt !== undefined && run.settledAt <= lastWrongAt) continue

        const isValidationDay = isDueAtAttempt && dayKey !== stat.lastValidationDay
        if (isValidationDay) {
          const alreadyValidated = stat.validationQuestionIds.includes(canonicalId)
          if (
            !alreadyValidated ||
            allAvailableQuestionsValidated(availableCanonicalsByKp.get(kpId), stat.validationQuestionIds)
          ) {
            if (alreadyValidated) stat.validationQuestionIds = []
            stat.validationQuestionIds.push(canonicalId)
            advanceValidation(stat, run.settledAt, dayKey)
            continue
          }
        }

        // Repeating a question without advancing schedules a cross-day check.
        if (
          (lastWrongAt !== undefined || isValidationDay) &&
          (stat.nextReviewAt === undefined || stat.nextReviewAt <= run.settledAt)
        ) {
          stat.nextReviewAt = run.settledAt + DAY_MS + 1
        }
      }
    }
  }

  for (const stat of stats.values()) {
    stat.distinctAnswered = stat.answeredCanonicalIds.length
    stat.coverageRatio = stat.questionCount > 0 ? Math.min(1, stat.distinctAnswered / stat.questionCount) : 0
    const outcomes = Object.values(stat.latestOutcomeByQuestion)
    stat.currentWrongCount = outcomes.filter((outcome) => outcome === 'wrong').length
    stat.currentOmissionCount = outcomes.filter((outcome) => outcome === 'omission').length
    stat.isDue = stat.nextReviewAt !== undefined && nowMs >= stat.nextReviewAt

    if (stat.attemptCount === 0) {
      stat.status = 'unseen'
      stat.memoryStage = 'unseen'
    } else if (stat.currentWrongCount > 0 || stat.currentOmissionCount > 0) {
      stat.status = 'weak'
      stat.memoryStage = 'relearning'
    } else {
      stat.memoryStage = stat.intervalDays >= 14 ? 'maintenance' : stat.intervalDays >= 3 ? 'review' : 'learning'
      if (stat.isDue) stat.status = 'due'
      else if (stat.distinctAnswered < evidenceThreshold(stat)) stat.status = 'insufficient'
      else stat.status = 'stable'
    }
  }

  return stats
}

function adaptivePriority(stat: KnowledgePointAdaptiveStat): number {
  if (stat.status === 'weak') return 0
  if (stat.status === 'due') return 1
  if (stat.status === 'unseen' || stat.status === 'insufficient') return 2
  return 3
}

function compareStats(a: KnowledgePointAdaptiveStat, b: KnowledgePointAdaptiveStat): number {
  return (
    adaptivePriority(a) - adaptivePriority(b) ||
    (a.nextReviewAt ?? Number.MAX_SAFE_INTEGER) - (b.nextReviewAt ?? Number.MAX_SAFE_INTEGER) ||
    b.wrongCount + b.omissionCount - (a.wrongCount + a.omissionCount) ||
    a.kpId - b.kpId
  )
}

function splitReviewQuota(limit: number) {
  if (limit <= 0) return { weak: 0, due: 0 }
  if (limit === 1) return { weak: 1, due: 0 }
  const weak = Math.round(limit * 0.6)
  return {
    weak,
    due: Math.max(0, limit - weak),
  }
}

/**
 * Builds an on-demand anti-forgetting review set strictly from already-learned
 * knowledge points that currently need repair (weak) or have crossed their
 * scheduled review boundary (due). Prefers a different question for due
 * checks and allows a repeat after one day if the pool is exhausted or cooling down.
 */
export function selectAdaptiveReviewQuestions(
  pack: SubjectPack,
  progress: Pick<SyncableProgress, 'settledRuns'>,
  eligibleQuestions: readonly Question[],
  opts: AdaptiveReviewOptions = {},
): AdaptiveReviewSelection {
  const limit = Math.max(0, Math.min(100, Math.floor(opts.limit ?? 15)))
  const nowMs = opts.nowMs ?? Date.now()
  const stats = opts.stats ?? buildKnowledgePointAdaptiveStats(pack, progress, nowMs)
  const kpById = new Map(pack.knowledgePoints.map((kp) => [kp.id, kp]))
  const qById = new Map(eligibleQuestions.map((q) => [q.id, q]))
  const questionsByKp = new Map<number, Question[]>()
  for (const question of eligibleQuestions) {
    const kpId = getPrimaryKnowledgePointIdFromMap(kpById, question)
    if (kpId === undefined) continue
    const list = questionsByKp.get(kpId) ?? []
    list.push(question)
    questionsByKp.set(kpId, list)
  }

  const answeredSetByKp = new Map<number, Set<number>>()
  for (const [kpId, stat] of stats.entries()) {
    answeredSetByKp.set(kpId, new Set(stat.answeredCanonicalIds))
  }

  const selectedCanonicalIds = new Set<number>()
  const selectedQuestionIds: number[] = []
  const pickedCountByKp = new Map<number, number>()
  const candidatesByKp = new Map<number, Question[]>()
  const cursorByKp = new Map<number, number>()

  function getSortedCandidates(kpId: number): Question[] {
    const cached = candidatesByKp.get(kpId)
    if (cached) return cached
    const stat = stats.get(kpId)
    if (!stat) {
      candidatesByKp.set(kpId, [])
      return []
    }
    const answeredSet = answeredSetByKp.get(kpId)
    const sorted = (questionsByKp.get(kpId) ?? [])
      .filter((q) => {
        if (!qById.has(q.id)) return false
        const seenAt = stat.lastSeenAtByQuestion[q.canonicalId]
        return seenAt === undefined || nowMs >= seenAt + SAME_QUESTION_COOLDOWN_MS
      })
      .sort((a, b) => {
        const aOutcome = stat.latestOutcomeByQuestion[a.canonicalId]
        const bOutcome = stat.latestOutcomeByQuestion[b.canonicalId]
        const aWrong = aOutcome === 'wrong' || aOutcome === 'omission' ? 0 : 1
        const bWrong = bOutcome === 'wrong' || bOutcome === 'omission' ? 0 : 1
        const aValidated = stat.status === 'due' && stat.validationQuestionIds.includes(a.canonicalId) ? 1 : 0
        const bValidated = stat.status === 'due' && stat.validationQuestionIds.includes(b.canonicalId) ? 1 : 0
        const aSeen = stat.lastSeenAtByQuestion[a.canonicalId] ?? 0
        const bSeen = stat.lastSeenAtByQuestion[b.canonicalId] ?? 0
        const aUnseen = answeredSet?.has(a.canonicalId) ? 1 : 0
        const bUnseen = answeredSet?.has(b.canonicalId) ? 1 : 0
        return aWrong - bWrong || aValidated - bValidated || aUnseen - bUnseen || aSeen - bSeen || a.id - b.id
      })
    candidatesByKp.set(kpId, sorted)
    return sorted
  }

  function pickQuestion(kpId: number, maxForKp: number): Question | undefined {
    const alreadyPicked = pickedCountByKp.get(kpId) ?? 0
    if (alreadyPicked >= maxForKp) return undefined
    const list = getSortedCandidates(kpId)
    let cursor = cursorByKp.get(kpId) ?? 0
    while (cursor < list.length) {
      const candidate = list[cursor++]
      if (!selectedCanonicalIds.has(candidate.canonicalId)) {
        cursorByKp.set(kpId, cursor)
        return candidate
      }
    }
    cursorByKp.set(kpId, cursor)
    return undefined
  }

  function pickFromBucket(
    kps: KnowledgePointAdaptiveStat[],
    target: number,
    capForStat: (s: KnowledgePointAdaptiveStat) => number,
  ): number {
    if (target <= 0 || kps.length === 0) return 0
    let picked = 0
    let madeProgress = true
    while (picked < target && madeProgress) {
      madeProgress = false
      for (const stat of kps) {
        if (picked >= target) break
        const question = pickQuestion(stat.kpId, capForStat(stat))
        if (!question) continue
        selectedCanonicalIds.add(question.canonicalId)
        selectedQuestionIds.push(question.id)
        pickedCountByKp.set(stat.kpId, (pickedCountByKp.get(stat.kpId) ?? 0) + 1)
        picked += 1
        madeProgress = true
      }
    }
    return picked
  }

  const orderedStats = Array.from(stats.values())
    .filter((s) => s.questionCount > 0)
    .sort(compareStats)
  const weakKps = orderedStats.filter((s) => s.status === 'weak')
  const dueKps = orderedStats.filter((s) => s.status === 'due')
  const coverageKps = orderedStats.filter((s) => s.status === 'unseen' || s.status === 'insufficient')

  const weakCap = (stat: KnowledgePointAdaptiveStat) => Math.max(1, stat.currentWrongCount + stat.currentOmissionCount)
  const dueCap = () => 1

  // Compute cooldown-eligible demand before selection mutates selectedCanonicalIds.
  const totalDemand =
    weakKps.reduce((sum, stat) => sum + Math.min(weakCap(stat), getSortedCandidates(stat.kpId).length), 0) +
    dueKps.reduce((sum, stat) => sum + Math.min(dueCap(), getSortedCandidates(stat.kpId).length), 0)

  const quotas = splitReviewQuota(limit)
  let weakQuestionCount = pickFromBucket(weakKps, quotas.weak, weakCap)
  let dueQuestionCount = pickFromBucket(dueKps, quotas.due, dueCap)

  // Overflow remaining capacity strictly within weak and due KPs (never unlearned or non-due KPs).
  const remainingAfterQuota = limit - selectedQuestionIds.length
  if (remainingAfterQuota > 0) {
    weakQuestionCount += pickFromBucket(weakKps, remainingAfterQuota, weakCap)
  }
  const remainingAfterWeakOverflow = limit - selectedQuestionIds.length
  if (remainingAfterWeakOverflow > 0) {
    dueQuestionCount += pickFromBucket(dueKps, remainingAfterWeakOverflow, dueCap)
  }

  const questions = selectedQuestionIds.map((id) => qById.get(id)).filter((q): q is Question => Boolean(q))
  const totalDistinctAnswered = orderedStats.reduce((sum, stat) => sum + stat.distinctAnswered, 0)
  const effectiveTarget = Math.min(limit, totalDemand)

  let nextCooldownEndAt: number | undefined
  let latestCoolingSeenAt: number | undefined
  if (questions.length === 0 && weakKps.length + dueKps.length > 0) {
    for (const stat of [...weakKps, ...dueKps]) {
      for (const q of questionsByKp.get(stat.kpId) ?? []) {
        if (!qById.has(q.id)) continue
        const seenAt = stat.lastSeenAtByQuestion[q.canonicalId]
        if (seenAt === undefined || nowMs >= seenAt + SAME_QUESTION_COOLDOWN_MS) continue
        const unlockAt = seenAt + SAME_QUESTION_COOLDOWN_MS
        if (nextCooldownEndAt === undefined || unlockAt < nextCooldownEndAt) {
          nextCooldownEndAt = unlockAt
        }
        if (latestCoolingSeenAt === undefined || seenAt > latestCoolingSeenAt) {
          latestCoolingSeenAt = seenAt
        }
      }
    }
  }
  const cooldownRemainingMs = nextCooldownEndAt !== undefined ? Math.max(0, nextCooldownEndAt - nowMs) : undefined
  const cooldownSameBeijingDay =
    latestCoolingSeenAt !== undefined ? beijingDayKey(latestCoolingSeenAt) === beijingDayKey(nowMs) : undefined

  return {
    questions,
    weakQuestionCount,
    dueQuestionCount,
    coverageQuestionCount: 0,
    maintenanceQuestionCount: 0,
    weakKpCount: weakKps.length,
    dueKpCount: dueKps.length,
    coverageKpCount: coverageKps.length,
    insufficientData: totalDistinctAnswered < MIN_EVIDENCE_QUESTIONS,
    shortfall: Math.max(0, effectiveTarget - questions.length),
    ...(nextCooldownEndAt !== undefined ? { nextCooldownEndAt, cooldownRemainingMs, cooldownSameBeijingDay } : {}),
  }
}

function formatCooldownRemaining(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000))
  if (totalMinutes < 60) return `约 ${totalMinutes} 分钟后`
  const hours = Math.ceil(ms / (60 * 60 * 1000))
  return `约 ${hours} 小时后`
}

export function adaptiveReviewEmptyHint(review: AdaptiveReviewSelection): string | undefined {
  if (review.questions.length > 0) return undefined
  if (review.weakKpCount + review.dueKpCount > 0) {
    if (review.cooldownRemainingMs !== undefined) {
      const waitLabel = formatCooldownRemaining(review.cooldownRemainingMs)
      if (review.cooldownSameBeijingDay === false) {
        return `今日温故暂无任务：待修复/到期考点仍在 24 小时冷却期内，${waitLabel}可再次巩固`
      }
      return `今日温故暂无任务：待修复/到期考点冷却结束后可再次巩固（${waitLabel}）`
    }
    return '今日温故暂无任务：待修复/到期考点今日已练过，冷却结束后明日再来巩固'
  }
  if (review.insufficientData) return '今日温故暂无任务：先完成一组练习，薄弱和到期考点会在这里安排复习'
  return '今日温故暂无任务：目前没有待修复或到期的考点'
}

export function adaptiveStatLabel(stat: KnowledgePointAdaptiveStat | undefined): string {
  if (!stat || stat.attemptCount === 0) return '未练'
  if (stat.status === 'weak') return '待修复'
  if (stat.status === 'due') return '待复习'
  if (stat.status === 'insufficient') return '证据不足'
  return '维护中'
}

/**
 * Returns the earliest future timestamp at which a KP becomes due for review
 * or a question exits the cooldown window, or null if none are scheduled.
 */
export function findNextAdaptiveRefreshAt(
  stats: Map<number, KnowledgePointAdaptiveStat>,
  nowMs: number,
): number | null {
  let earliest: number | null = null
  const consider = (ts: number | undefined) => {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= nowMs) return
    if (earliest === null || ts < earliest) earliest = ts
  }
  for (const stat of stats.values()) {
    consider(stat.nextReviewAt)
    if (stat.status !== 'weak' && !stat.isDue) continue
    for (const seenAt of Object.values(stat.lastSeenAtByQuestion)) {
      if (typeof seenAt === 'number' && Number.isFinite(seenAt) && seenAt >= 0) {
        consider(seenAt + SAME_QUESTION_COOLDOWN_MS)
      }
    }
  }
  return earliest
}
