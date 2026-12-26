import type {
  DraftItem,
  GradingStatus,
  Question,
  QuestionOutcome,
  QuestionType,
  RubricHitState,
  RubricItem,
  SettledItem,
} from '../types'
import { isAnswerSetSizeValid } from './dataContract.mjs'

export interface ScoreResult {
  outcome: QuestionOutcome
  earnedScore: number
  maxScore: number
  label: string
}

export interface SubjectiveScoreResult extends ScoreResult {
  gradingStatus: GradingStatus
  rubricRawSum: number
  hitFullCount: number
  hitHalfCount: number
  totalRubricCount: number
  usedOverride: boolean
}

/** Display only. Never round a failing score up to the 60% threshold. */
export function displayScorePercent(pct: number): number {
  const rounded = Math.round(pct * 10) / 10
  return pct < 60 && rounded >= 60 ? 59.9 : rounded
}

export function pendingScore(items: readonly SettledItem[]): number {
  return items.reduce((total, item) => total + (isSettledItemPending(item) ? item.maxScore : 0), 0)
}

export function roundToHalf(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 2) / 2 || 0
}

export function isChoiceQuestionType(type: QuestionType): boolean {
  return type === 'single_choice' || type === 'multiple_choice' || type === 'indefinite_choice'
}

export function isMultiSelectQuestionType(type: QuestionType): boolean {
  return type === 'multiple_choice' || type === 'indefinite_choice'
}

export function isSubjectiveQuestion(question: Pick<Question, 'type'> | undefined | null): boolean {
  return question?.type === 'short_answer'
}

export function isSubjectiveSettledItem(
  item: Pick<SettledItem, 'questionType' | 'gradingStatus' | 'correctOptionIds'>,
): boolean {
  return (
    item.questionType === 'short_answer' ||
    item.gradingStatus === 'pending' ||
    item.gradingStatus === 'self' ||
    item.gradingStatus === 'ai_assisted' ||
    item.correctOptionIds.length === 0
  )
}

export function getQuestionTypeLabel(type: QuestionType, short = false): string {
  switch (type) {
    case 'single_choice':
      return short ? '单选' : '单选题'
    case 'multiple_choice':
      return short ? '多选' : '多选题'
    case 'indefinite_choice':
      return short ? '不定项' : '不定项选择题'
    case 'short_answer':
      return short ? '主观题' : '主观简答题'
  }
}

export function getQuestionMaxScore(question: Pick<Question, 'type' | 'maxScore'>): number {
  if (typeof question.maxScore === 'number' && Number.isFinite(question.maxScore) && question.maxScore > 0) {
    return Math.max(0.5, roundToHalf(question.maxScore))
  }
  if (question.type === 'multiple_choice' || question.type === 'indefinite_choice') return 2
  if (question.type === 'short_answer') return 4
  return 1
}

export function isDraftAnswered(question: Pick<Question, 'type'> | undefined, draft: DraftItem | undefined): boolean {
  if (!draft) return false
  if (question?.type === 'short_answer') {
    const hasText = Boolean(draft.textAnswer && draft.textAnswer.trim().length > 0)
    const hasGrade =
      draft.gradingStatus === 'self' ||
      draft.gradingStatus === 'ai_assisted' ||
      (draft.rubricScores !== undefined && Object.keys(draft.rubricScores).length > 0) ||
      typeof draft.manualScoreOverride === 'number'
    return hasText || hasGrade
  }
  return draft.selected.length > 0
}

export function isSettledItemPending(item: Pick<SettledItem, 'gradingStatus'> | undefined): boolean {
  return item?.gradingStatus === 'pending'
}

export function isSettledItemAnswered(item: SettledItem): boolean {
  if (isSubjectiveSettledItem(item)) {
    if (item.gradingStatus === 'pending') return false
    return item.gradingStatus === 'self' || item.gradingStatus === 'ai_assisted'
  }
  return item.selected.length > 0
}

export function normalizeOptionIds(ids: readonly string[] | undefined | null): string[] {
  if (!ids || ids.length === 0) return []
  const unique = new Set<string>()
  for (const id of ids) {
    if (typeof id !== 'string') continue
    const cleaned = id.trim().toUpperCase()
    if (cleaned) unique.add(cleaned)
  }
  return Array.from(unique).sort()
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, idx) => v === b[idx])
}

export function normalizeAcceptedAnswerSets(
  type: QuestionType,
  raw: unknown,
  optionIds?: ReadonlySet<string>,
): string[][] {
  if (type === 'short_answer' || !Array.isArray(raw)) return []
  return raw
    .filter(Array.isArray)
    .map((set) => normalizeOptionIds(set))
    .filter((set) => isAnswerSetSizeValid(type, set.length) && (!optionIds || set.every((id) => optionIds.has(id))))
}

function getCandidateAnswerSets(type: QuestionType, correct: readonly string[], alternates: unknown): string[][] {
  const primary = normalizeOptionIds(correct)
  const candidates = [
    ...(primary.length > 0 && isAnswerSetSizeValid(type, primary.length) ? [primary] : []),
    ...normalizeAcceptedAnswerSets(type, alternates),
  ]
  const seen = new Set<string>()
  const unique = candidates.filter((set) => {
    const key = set.join('|')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return unique.length > 0 ? unique : [primary]
}

export function selectAnswerSetForReview(
  type: QuestionType,
  selectedRaw: readonly string[],
  correct: readonly string[],
  alternates: unknown,
): string[] {
  if (type === 'short_answer') return []
  const selected = normalizeOptionIds(selectedRaw)
  const candidates = getCandidateAnswerSets(type, correct, alternates)
  const exact = candidates.find((set) => arraysEqual(selected, set))
  if (exact) return exact
  const omissions = candidates.filter((set) => selected.every((id) => set.includes(id)))
  if (omissions.length) return omissions.reduce((best, set) => (set.length < best.length ? set : best))
  const complete = candidates.filter((set) => set.every((id) => selected.includes(id)))
  if (complete.length) return complete.reduce((best, set) => (set.length > best.length ? set : best))
  const difference = (set: string[]) =>
    selected.length + set.length - 2 * set.filter((id) => selected.includes(id)).length
  return candidates.reduce((best, set) => (difference(set) < difference(best) ? set : best))
}

/**
 * Scores a choice question following official 一消 / 注安 rules:
 * - Single choice: max 1.0 pt; supports optional `acceptedAnswerSets` (e.g. [["A"],["D"]]).
 * - Multiple / indefinite choice: max 2.0 pts; exact match = 2.0, strict non-empty subset =
 *   min(maxScore - 0.5, 0.5 * count) (omission), any wrong option = 0 (wrong).
 * - Empty selection = skipped (0 pts).
 * - Short answer should be scored via `scoreSubjectiveQuestion`; calling `scoreAnswer` returns pending/skipped baseline.
 */
export function scoreAnswer(
  type: QuestionType,
  selectedRaw: readonly string[],
  correctRaw: readonly string[],
  acceptedAnswerSets?: readonly (readonly string[])[],
  customMaxScore?: number,
): ScoreResult {
  const hasValidCustomMax = typeof customMaxScore === 'number' && Number.isFinite(customMaxScore) && customMaxScore > 0
  if (type === 'short_answer') {
    const maxScore = hasValidCustomMax ? Math.max(0.5, roundToHalf(customMaxScore)) : 4
    return { outcome: 'skipped', earnedScore: 0, maxScore, label: '待自评' }
  }

  const maxScore = hasValidCustomMax
    ? Math.max(0.5, roundToHalf(customMaxScore))
    : type === 'multiple_choice' || type === 'indefinite_choice'
      ? 2
      : 1
  const selected = normalizeOptionIds(selectedRaw)
  if (selected.length === 0) {
    return { outcome: 'skipped', earnedScore: 0, maxScore, label: '未作答' }
  }

  const candidateSets = getCandidateAnswerSets(type, correctRaw, acceptedAnswerSets)

  if (type === 'single_choice') {
    const matched = candidateSets.some((set) => arraysEqual(selected, set))
    return matched
      ? { outcome: 'correct', earnedScore: maxScore, maxScore, label: '正确' }
      : { outcome: 'wrong', earnedScore: 0, maxScore, label: '错选' }
  }

  // Multiple & indefinite choice: exact match against any accepted set
  if (candidateSets.some((set) => arraysEqual(selected, set))) {
    return { outcome: 'correct', earnedScore: maxScore, maxScore, label: '全对' }
  }

  // Strict non-empty subset (omission / 少选): 0.5 pt per correct pick, capped at maxScore - 0.5 (1.5 for 2pt)
  const isOmission = candidateSets.some(
    (set) => selected.length < set.length && selected.every((opt) => set.includes(opt)),
  )
  if (isOmission) {
    if (maxScore <= 0.5) {
      return { outcome: 'wrong', earnedScore: 0, maxScore, label: '错选' }
    }
    const cap = maxScore - 0.5
    const earned = Math.min(cap, selected.length * 0.5)
    return {
      outcome: 'omission',
      earnedScore: earned,
      maxScore,
      label: `少选（+${earned}分）`,
    }
  }

  return { outcome: 'wrong', earnedScore: 0, maxScore, label: '错选' }
}

export function scoreQuestion(question: Question, selectedRaw: readonly string[]): ScoreResult {
  return scoreAnswer(
    question.type,
    selectedRaw,
    question.correctOptionIds,
    question.acceptedAnswerSets,
    question.maxScore,
  )
}

export function subjectiveOutcomeFromScore(earnedScore: number, maxScore: number): QuestionOutcome {
  if (Math.abs(earnedScore - maxScore) <= 1e-6) return 'correct'
  if (earnedScore > 1e-6) return 'omission'
  return 'wrong'
}

/**
 * Evaluates graded subjective items for longitudinal mastery, review bank, and adaptive
 * scheduling without altering persisted `SettledItem.outcome` full-score semantics.
 * >= 60% counts as passing ('correct'), < 50% counts as 'wrong', and [50%, 60%) counts as 'omission'.
 */
export function resolveEffectiveSubjectiveOutcome(
  item: { outcome: QuestionOutcome; earnedScore: number; maxScore: number },
  opts?: { passAtRatio?: number; failBelowRatio?: number },
): QuestionOutcome {
  if (item.outcome === 'skipped') return 'skipped'
  const passAtRatio = opts?.passAtRatio ?? 0.6
  const failBelowRatio = opts?.failBelowRatio ?? 0.5
  if (item.maxScore > 0) {
    const ratio = item.earnedScore / item.maxScore
    if (ratio >= passAtRatio - 1e-9) return 'correct'
    if (item.earnedScore <= 1e-6 || ratio < failBelowRatio - 1e-9) return 'wrong'
    return 'omission'
  }
  return item.outcome
}

/**
 * Scores a subjective `short_answer` question from 3-state rubric hits (0 | 0.5 | 1)
 * and/or an optional `manualScoreOverride` (snapped to 0.5 step and clamped to [0, maxScore]).
 */
export function scoreSubjectiveQuestion(params: {
  rubric?: readonly RubricItem[]
  maxScore: number
  rubricScores?: Readonly<Record<string, RubricHitState>>
  manualScoreOverride?: number
  gradingStatus?: GradingStatus
}): SubjectiveScoreResult {
  const maxScore = Math.max(0.5, roundToHalf(params.maxScore))
  const rubric = params.rubric ?? []
  const scoresMap = params.rubricScores ?? {}

  let rawSum = 0
  let hitFullCount = 0
  let hitHalfCount = 0
  for (const item of rubric) {
    const state = Object.prototype.hasOwnProperty.call(scoresMap, item.id) ? scoresMap[item.id] : 0
    if (state === 1) {
      rawSum += item.score
      hitFullCount += 1
    } else if (state === 0.5) {
      rawSum += item.score * 0.5
      hitHalfCount += 1
    }
  }
  const roundedRubricSum = Math.min(maxScore, Math.max(0, Math.floor((rawSum + 1e-9) * 2) / 2))

  const isPending = params.gradingStatus === 'pending' || params.gradingStatus === undefined
  const hasOverride = typeof params.manualScoreOverride === 'number' && Number.isFinite(params.manualScoreOverride)
  const resolvedStatus: GradingStatus =
    params.gradingStatus === 'ai_assisted'
      ? 'ai_assisted'
      : params.gradingStatus === 'self'
        ? 'self'
        : isPending
          ? 'pending'
          : 'self'

  if (resolvedStatus === 'pending') {
    return {
      outcome: 'skipped',
      earnedScore: 0,
      maxScore,
      label: '待自评',
      gradingStatus: 'pending',
      rubricRawSum: roundedRubricSum,
      hitFullCount,
      hitHalfCount,
      totalRubricCount: rubric.length,
      usedOverride: false,
    }
  }

  const earnedScore = hasOverride
    ? Math.min(maxScore, Math.max(0, roundToHalf(params.manualScoreOverride!)))
    : roundedRubricSum
  const outcome = subjectiveOutcomeFromScore(earnedScore, maxScore)
  const label =
    outcome === 'correct'
      ? `满分（${earnedScore}/${maxScore}分）`
      : outcome === 'omission'
        ? `部分得分（${earnedScore}/${maxScore}分）`
        : `未得分（0/${maxScore}分）`

  return {
    outcome,
    earnedScore,
    maxScore,
    label,
    gradingStatus: resolvedStatus,
    rubricRawSum: roundedRubricSum,
    hitFullCount,
    hitHalfCount,
    totalRubricCount: rubric.length,
    usedOverride: hasOverride,
  }
}

export type AnswerMatchType = 'correct' | 'omission_only' | 'wrong_selection_only' | 'mixed' | 'skipped'

/**
 * Classifies an answer beyond the coarse scoring outcome. This is presentation
 * metadata only: scoring and persisted outcomes remain unchanged and backwards
 * compatible.
 */
export function classifyAnswer(
  type: QuestionType,
  selectedRaw: readonly string[],
  correctRaw: readonly string[],
  acceptedAnswerSets?: readonly (readonly string[])[],
): AnswerMatchType {
  if (type === 'short_answer') return 'skipped'
  const selected = normalizeOptionIds(selectedRaw)
  if (selected.length === 0) return 'skipped'

  const candidateSets = getCandidateAnswerSets(type, correctRaw, acceptedAnswerSets)

  if (type === 'single_choice') {
    return candidateSets.some((set) => arraysEqual(selected, set)) ? 'correct' : 'wrong_selection_only'
  }

  if (candidateSets.some((set) => arraysEqual(selected, set))) return 'correct'

  if (candidateSets.some((set) => selected.length < set.length && selected.every((id) => set.includes(id)))) {
    return 'omission_only'
  }

  if (candidateSets.some((set) => set.every((id) => selected.includes(id)))) {
    return 'wrong_selection_only'
  }

  return 'mixed'
}

export function formatAnswerMatchLabel(matchType: AnswerMatchType, questionType: QuestionType): string {
  if (questionType === 'short_answer') {
    if (matchType === 'correct') return '满分'
    if (matchType === 'omission_only') return '部分得分'
    if (matchType === 'wrong_selection_only' || matchType === 'mixed') return '未得分'
    return '待自评'
  }
  if (matchType === 'correct') {
    return questionType === 'multiple_choice' || questionType === 'indefinite_choice' ? '全对' : '回答正确'
  }
  if (matchType === 'omission_only') return '漏选'
  if (matchType === 'wrong_selection_only') return '错选'
  if (matchType === 'mixed') return '错选 + 漏选'
  return '未作答'
}

export function formatCorrectAnswer(
  correctOptionIds: readonly string[],
  acceptedAnswerSets?: readonly (readonly string[])[],
): string {
  const normalizedAccepted =
    acceptedAnswerSets && acceptedAnswerSets.length > 0
      ? acceptedAnswerSets.map((set) => normalizeOptionIds(set)).filter((set) => set.length > 0)
      : []
  if (normalizedAccepted.length > 0) {
    return normalizedAccepted.map((set) => set.join('')).join(' 或 ')
  }
  return normalizeOptionIds(correctOptionIds).join('')
}

/**
 * Highlights negative question-direction phrases in the final interrogative clause
 * of Chinese exam stems so the learner never misreads reverse questions without
 * false-highlighting negative background statements.
 */
const NEGATIVE_DIRECTION_RE =
  /(错误|有误|不正确|不符合|不属于|不包括|不准确|不合理|不恰当|不妥当|不妥|不合规|不合法|不满足|不具备|不具有|不适用|不要求|可不|可以排除|可排除|不能排除|存在.{0,4}隐患)/g

export interface StemSegment {
  text: string
  highlight: boolean
}

export function splitStemDirections(text: string): StemSegment[] {
  const trimmedBody = text.replace(/[。！？\s]+$/, '')
  const clauseSepIdx = Math.max(
    trimmedBody.lastIndexOf('。'),
    trimmedBody.lastIndexOf('；'),
    trimmedBody.lastIndexOf('，'),
  )
  const clauseStart = clauseSepIdx >= 0 ? clauseSepIdx + 1 : 0
  const matches = Array.from(text.slice(clauseStart).matchAll(NEGATIVE_DIRECTION_RE))
  if (matches.length === 0) {
    return [{ text, highlight: false }]
  }
  const target = matches[matches.length - 1]
  const start = clauseStart + (target.index ?? 0)
  const end = start + target[0].length
  const segments: StemSegment[] = []
  if (start > 0) {
    segments.push({ text: text.slice(0, start), highlight: false })
  }
  segments.push({ text: text.slice(start, end), highlight: true })
  if (end < text.length) {
    segments.push({ text: text.slice(end), highlight: false })
  }
  return segments
}

const REFERENCE_ANSWER_PREFIX_RE = /^(?:【参考答案】|参考答案[:：])\s*/
const EXPLANATION_CONTINUATION_PREFIX_RE =
  /^[\s\n]*(?:【(?:参考)?解析】|(?:参考)?解析[:：]|规范依据(?:与拓展解析)?[:：])\s*/

/**
 * Removes duplicated reference-answer text at the start of a subjective question's
 * explanation so UI panels, prompts, and Markdown exports avoid printing it twice.
 */
export function stripDuplicateReferenceAnswer(referenceAnswer: string | undefined, explanation: string): string {
  const rawExpl = explanation.replace(/\r\n/g, '\n').trim()
  const ref = (referenceAnswer ?? '').replace(/\r\n/g, '\n').trim()
  if (!rawExpl || !ref) return rawExpl
  const normalizedExpl = rawExpl.replace(REFERENCE_ANSWER_PREFIX_RE, '')
  if (normalizedExpl === ref || normalizedExpl.replace(/\s+/g, '') === ref.replace(/\s+/g, '')) {
    return ''
  }
  if (normalizedExpl.startsWith(ref)) {
    return normalizedExpl.slice(ref.length).replace(EXPLANATION_CONTINUATION_PREFIX_RE, '').trim()
  }
  return rawExpl
}
