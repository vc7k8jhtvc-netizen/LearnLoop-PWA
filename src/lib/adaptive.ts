import type {
  KnowledgePoint,
  KnowledgePointAdaptiveStat,
  Question,
  QuestionOutcome,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { scoreQuestion } from './scoring'

const DAY_MS = 24 * 60 * 60 * 1000
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const SAME_QUESTION_COOLDOWN_MS = 7 * DAY_MS
const MIN_EVIDENCE_QUESTIONS = 5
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
}

export interface AdaptiveReviewOptions {
  limit?: number
  nowMs?: number
  stats?: Map<number, KnowledgePointAdaptiveStat>
}

function beijingDayKey(ms: number): string {
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10)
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

function intervalForValidation(stat: KnowledgePointAdaptiveStat): number {
  if (stat.validationSteps <= 0) return 1
  const base = VALIDATION_INTERVALS[Math.min(stat.validationSteps - 1, VALIDATION_INTERVALS.length - 1)]
  return stat.distinctAnswered < MIN_EVIDENCE_QUESTIONS ? Math.min(base, 3) : base
}

function intervalForMaintenance(stat: KnowledgePointAdaptiveStat): number {
  const base =
    MAINTENANCE_INTERVALS[
      Math.min(Math.max(0, stat.validationSteps - 1), MAINTENANCE_INTERVALS.length - 1)
    ]
  return stat.distinctAnswered < MIN_EVIDENCE_QUESTIONS ? Math.min(base, 3) : base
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

/**
 * Derives knowledge-point-level spaced repetition state from all settled
 * objective-question runs. The original result snapshots remain untouched;
 * this function only derives current learning state from their selections.
 */
export function buildKnowledgePointAdaptiveStats(
  pack: SubjectPack,
  progress: SyncableProgress,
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
  const availableCanonicalsByKp = new Map<number, Set<number>>()
  for (const question of pack.questions) {
    questionById.set(question.id, question)
    if (!questionByCanonical.has(question.canonicalId)) {
      questionByCanonical.set(question.canonicalId, question)
    }
    if (question.isolated) continue
    const kpId = getPrimaryKnowledgePointIdFromMap(kpById, question)
    if (kpId === undefined) continue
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
    .filter((run) => run.subjectCode === pack.subject.code)
    .sort((a, b) => {
      if (a.settledAt !== b.settledAt) return a.settledAt - b.settledAt
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })

  for (const run of runs) {
    for (const item of run.items) {
      const question = questionById.get(item.questionId) ?? questionByCanonical.get(item.canonicalId)
      if (question?.isolated) continue
      const kpId = question ? getPrimaryKnowledgePointIdFromMap(kpById, question) : undefined
      if (kpId === undefined) continue
      const stat = stats.get(kpId)
      if (!stat) continue

      if (item.selected.length === 0) continue

      const canonicalId = question ? question.canonicalId : item.canonicalId
      const lastSeen = stat.lastSeenAtByQuestion[canonicalId] ?? 0
      if (run.settledAt > lastSeen) stat.lastSeenAtByQuestion[canonicalId] = run.settledAt

      const outcome: QuestionOutcome = question
        ? scoreQuestion(question, item.selected).outcome
        : item.outcome
      stat.attemptCount += 1
      if (!stat.answeredCanonicalIds.includes(canonicalId)) {
        stat.answeredCanonicalIds.push(canonicalId)
      }
      stat.distinctAnswered = stat.answeredCanonicalIds.length
      stat.latestOutcome = outcome
      stat.latestOutcomeByQuestion[canonicalId] = outcome
      stat.latestAt = run.settledAt

      if (outcome === 'wrong' || outcome === 'omission') {
        if (outcome === 'wrong') stat.wrongCount += 1
        else stat.omissionCount += 1
        resetValidation(stat, run.settledAt, canonicalId)
        continue
      }

      if (stat.lastWrongAt !== undefined && run.settledAt > stat.lastWrongAt) {
        const dayKey = beijingDayKey(run.settledAt)
        let advancedValidation = false
        if (dayKey !== stat.lastValidationDay) {
          if (!stat.validationQuestionIds.includes(canonicalId)) {
            stat.validationQuestionIds.push(canonicalId)
            stat.lastValidationDay = dayKey
            stat.validationSteps += 1
            advancedValidation = true
          } else if (
            allAvailableQuestionsValidated(
              availableCanonicalsByKp.get(kpId),
              stat.validationQuestionIds,
            )
          ) {
            stat.validationQuestionIds = [canonicalId]
            stat.lastValidationDay = dayKey
            if (
              (availableCanonicalsByKp.get(kpId)?.size ?? 0) === 1 ||
              stat.intervalDays < 3
            ) {
              stat.validationSteps += 1
            }
            stat.intervalDays = Math.max(
              3,
              stat.intervalDays > 0 ? stat.intervalDays : intervalForValidation(stat),
            )
            stat.nextReviewAt = run.settledAt + stat.intervalDays * DAY_MS
          }
        }
        if (advancedValidation || stat.nextReviewAt === undefined) {
          stat.intervalDays = intervalForValidation(stat)
          stat.nextReviewAt = run.settledAt + stat.intervalDays * DAY_MS + 1
        }
      } else if (stat.lastWrongAt === undefined) {
        const dayKey = beijingDayKey(run.settledAt)
        if (stat.validationSteps === 0) {
          stat.validationSteps = 1
          stat.validationQuestionIds = [canonicalId]
          stat.lastValidationDay = dayKey
          stat.intervalDays = intervalForMaintenance(stat)
          stat.nextReviewAt = run.settledAt + stat.intervalDays * DAY_MS + 1
        } else if (dayKey !== stat.lastValidationDay) {
          if (!stat.validationQuestionIds.includes(canonicalId)) {
            stat.validationQuestionIds.push(canonicalId)
            stat.lastValidationDay = dayKey
            stat.validationSteps += 1
            stat.intervalDays = intervalForMaintenance(stat)
            stat.nextReviewAt = run.settledAt + stat.intervalDays * DAY_MS + 1
          } else if (
            allAvailableQuestionsValidated(
              availableCanonicalsByKp.get(kpId),
              stat.validationQuestionIds,
            )
          ) {
            stat.validationQuestionIds = [canonicalId]
            stat.lastValidationDay = dayKey
            if (
              (availableCanonicalsByKp.get(kpId)?.size ?? 0) === 1 ||
              stat.intervalDays < 3
            ) {
              stat.validationSteps += 1
            }
            stat.intervalDays = Math.max(
              3,
              stat.intervalDays > 0 ? stat.intervalDays : intervalForMaintenance(stat),
            )
            stat.nextReviewAt = run.settledAt + stat.intervalDays * DAY_MS
          }
        }
      }
    }
  }

  for (const stat of stats.values()) {
    stat.distinctAnswered = stat.answeredCanonicalIds.length
    const outcomes = Object.values(stat.latestOutcomeByQuestion)
    stat.currentWrongCount = outcomes.filter((outcome) => outcome === 'wrong').length
    stat.currentOmissionCount = outcomes.filter((outcome) => outcome === 'omission').length
    stat.isDue = stat.nextReviewAt !== undefined && nowMs >= stat.nextReviewAt
    if (stat.attemptCount === 0) stat.status = 'unseen'
    else if (stat.currentWrongCount > 0 || stat.currentOmissionCount > 0) stat.status = 'weak'
    else if (stat.isDue) stat.status = 'due'
    else if (stat.distinctAnswered < MIN_EVIDENCE_QUESTIONS) stat.status = 'insufficient'
    else stat.status = 'stable'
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

function splitQuota(limit: number) {
  if (limit <= 0) return { weak: 0, due: 0, coverage: 0, maintenance: 0 }
  if (limit === 1) return { weak: 1, due: 0, coverage: 0, maintenance: 0 }
  const weak = Math.round(limit * 0.4)
  const due = Math.round(limit * 0.3)
  const coverage = Math.round(limit * 0.2)
  return {
    weak,
    due,
    coverage,
    maintenance: Math.max(0, limit - weak - due - coverage),
  }
}

/**
 * Builds an adaptive review set from weak, due, coverage and maintenance KPs.
 * It prefers unseen questions and avoids repeating the same question within
 * seven days unless that KP has no other eligible candidate.
 */
export function selectAdaptiveReviewQuestions(
  pack: SubjectPack,
  progress: SyncableProgress,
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

  function pickQuestion(kpId: number): Question | undefined {
    const stat = stats.get(kpId)
    if (!stat) return undefined
    const answeredSet = answeredSetByKp.get(kpId)
    const candidates = (questionsByKp.get(kpId) ?? [])
      .filter((q) => qById.has(q.id) && !selectedCanonicalIds.has(q.canonicalId))
      .sort((a, b) => {
        const currentWrongCanonicals = new Set(
          Object.entries(stat.latestOutcomeByQuestion)
            .filter(([, outcome]) => outcome === 'wrong' || outcome === 'omission')
            .map(([canonicalId]) => Number(canonicalId)),
        )
        const aWrong = currentWrongCanonicals.has(a.canonicalId) ? 0 : 1
        const bWrong = currentWrongCanonicals.has(b.canonicalId) ? 0 : 1
        const aSeen = stat.lastSeenAtByQuestion[a.canonicalId] ?? 0
        const bSeen = stat.lastSeenAtByQuestion[b.canonicalId] ?? 0
        const aUnseen = answeredSet?.has(a.canonicalId) ? 1 : 0
        const bUnseen = answeredSet?.has(b.canonicalId) ? 1 : 0
        return aWrong - bWrong || aUnseen - bUnseen || aSeen - bSeen || a.id - b.id
      })
    if (candidates.length === 0) return undefined
    const cooldownMs = stat.status === 'weak' ? DAY_MS : SAME_QUESTION_COOLDOWN_MS
    const freshCandidates = candidates.filter((q) => {
      const seenAt = stat.lastSeenAtByQuestion[q.canonicalId] ?? 0
      return seenAt === 0 || nowMs - seenAt >= cooldownMs
    })
    return (freshCandidates.length > 0 ? freshCandidates : candidates)[0]
  }

  function pickFromBucket(kpIds: number[], target: number): number {
    if (target <= 0 || kpIds.length === 0) return 0
    let picked = 0
    let madeProgress = true
    while (picked < target && madeProgress) {
      madeProgress = false
      for (const kpId of kpIds) {
        if (picked >= target) break
        const question = pickQuestion(kpId)
        if (!question) continue
        selectedCanonicalIds.add(question.canonicalId)
        selectedQuestionIds.push(question.id)
        picked += 1
        madeProgress = true
      }
    }
    return picked
  }

  const orderedStats = Array.from(stats.values()).filter((s) => s.questionCount > 0).sort(compareStats)
  const weakKps = orderedStats.filter((s) => s.status === 'weak')
  const dueKps = orderedStats.filter((s) => s.status === 'due')
  const coverageKps = orderedStats.filter((s) => s.status === 'unseen' || s.status === 'insufficient')
  const maintenanceKps = orderedStats.filter((s) => s.status === 'stable')
  const quotas = splitQuota(limit)

  let weakQuestionCount = pickFromBucket(weakKps.map((s) => s.kpId), quotas.weak)
  let dueQuestionCount = pickFromBucket(dueKps.map((s) => s.kpId), quotas.due)
  let coverageQuestionCount = pickFromBucket(
    coverageKps.map((s) => s.kpId),
    quotas.coverage,
  )
  let maintenanceQuestionCount = pickFromBucket(
    maintenanceKps.map((s) => s.kpId),
    quotas.maintenance,
  )

  // Fill any shortfall without leaving the eligible knowledge-point pool.
  const fillTarget = limit - selectedQuestionIds.length
  if (fillTarget > 0) {
    const fillKps = [...orderedStats].sort(compareStats)
    let madeProgress = true
    while (selectedQuestionIds.length < limit && madeProgress) {
      madeProgress = false
      for (const stat of fillKps) {
        if (selectedQuestionIds.length >= limit) break
        const question = pickQuestion(stat.kpId)
        if (!question) continue
        selectedCanonicalIds.add(question.canonicalId)
        selectedQuestionIds.push(question.id)
        if (stat.status === 'weak') weakQuestionCount += 1
        else if (stat.status === 'due') dueQuestionCount += 1
        else if (stat.status === 'unseen' || stat.status === 'insufficient') coverageQuestionCount += 1
        else maintenanceQuestionCount += 1
        madeProgress = true
      }
    }
  }

  const questions = selectedQuestionIds
    .map((id) => qById.get(id))
    .filter((q): q is Question => Boolean(q))
  const totalDistinctAnswered = orderedStats.reduce((sum, stat) => sum + stat.distinctAnswered, 0)

  return {
    questions,
    weakQuestionCount,
    dueQuestionCount,
    coverageQuestionCount,
    maintenanceQuestionCount,
    weakKpCount: weakKps.length,
    dueKpCount: dueKps.length,
    coverageKpCount: coverageKps.length,
    insufficientData: totalDistinctAnswered < MIN_EVIDENCE_QUESTIONS,
    shortfall: Math.max(0, limit - questions.length),
  }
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
 * or a question exits the 7-day cooldown window, or null if none are scheduled.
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
    for (const seenAt of Object.values(stat.lastSeenAtByQuestion)) {
      if (typeof seenAt === 'number' && Number.isFinite(seenAt) && seenAt > 0) {
        consider(seenAt + SAME_QUESTION_COOLDOWN_MS)
      }
    }
  }
  return earliest
}
