import type { Question, QuestionOutcome, QuestionType } from '../types'

export interface ScoreResult {
  outcome: QuestionOutcome
  earnedScore: number
  maxScore: number
  label: string
}

export function normalizeOptionIds(ids: readonly string[] | undefined | null): string[] {
  if (!ids || ids.length === 0) return []
  const unique = new Set<string>()
  for (const id of ids) {
    const cleaned = String(id).trim().toUpperCase()
    if (cleaned) unique.add(cleaned)
  }
  return Array.from(unique).sort()
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, idx) => v === b[idx])
}

/**
 * Scores a single or multiple choice question following official 一消 / 注安 rules:
 * - Single choice: max 1.0 pt; supports optional `acceptedAnswerSets` (e.g. [["A"],["D"]]).
 * - Multiple choice: max 2.0 pts; exact match = 2.0, strict non-empty subset = 0.5 * count (omission),
 *   any wrong option = 0 (wrong).
 * - Empty selection = skipped (0 pts).
 */
export function scoreAnswer(
  type: QuestionType,
  selectedRaw: readonly string[],
  correctRaw: readonly string[],
  acceptedAnswerSets?: readonly (readonly string[])[],
): ScoreResult {
  const maxScore = type === 'multiple_choice' ? 2 : 1
  const selected = normalizeOptionIds(selectedRaw)
  if (selected.length === 0) {
    return { outcome: 'skipped', earnedScore: 0, maxScore, label: '未作答' }
  }

  const normalizedAccepted =
    acceptedAnswerSets && acceptedAnswerSets.length > 0
      ? acceptedAnswerSets.map((s) => normalizeOptionIds(s)).filter((s) => s.length > 0)
      : []
  const candidateSets: string[][] =
    normalizedAccepted.length > 0 ? normalizedAccepted : [normalizeOptionIds(correctRaw)]

  if (type === 'single_choice') {
    const matched = candidateSets.some((set) => arraysEqual(selected, set))
    return matched
      ? { outcome: 'correct', earnedScore: 1, maxScore: 1, label: '正确' }
      : { outcome: 'wrong', earnedScore: 0, maxScore: 1, label: '错选' }
  }

  // Multiple choice: check exact match against any accepted set first
  if (candidateSets.some((set) => arraysEqual(selected, set))) {
    return { outcome: 'correct', earnedScore: 2, maxScore: 2, label: '全对' }
  }

  // Check strict subset (omission / 少选): every selected option must be in a valid answer set
  const isOmission = candidateSets.some(
    (set) => selected.length < set.length && selected.every((opt) => set.includes(opt)),
  )
  if (isOmission) {
    const cap = maxScore > 0.5 ? maxScore - 0.5 : maxScore
    const earned = Math.min(cap, selected.length * 0.5)
    return {
      outcome: 'omission',
      earnedScore: earned,
      maxScore: 2,
      label: `少选（+${earned}分）`,
    }
  }

  return { outcome: 'wrong', earnedScore: 0, maxScore: 2, label: '错选' }
}

export function scoreQuestion(question: Question, selectedRaw: readonly string[]): ScoreResult {
  return scoreAnswer(
    question.type,
    selectedRaw,
    question.correctOptionIds,
    question.acceptedAnswerSets,
  )
}

export type AnswerMatchType =
  | 'correct'
  | 'omission_only'
  | 'wrong_selection_only'
  | 'mixed'
  | 'skipped'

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
  const selected = normalizeOptionIds(selectedRaw)
  if (selected.length === 0) return 'skipped'

  const normalizedAccepted =
    acceptedAnswerSets && acceptedAnswerSets.length > 0
      ? acceptedAnswerSets.map((set) => normalizeOptionIds(set)).filter((set) => set.length > 0)
      : []
  const candidateSets: string[][] =
    normalizedAccepted.length > 0 ? normalizedAccepted : [normalizeOptionIds(correctRaw)]

  if (type === 'single_choice') {
    return candidateSets.some((set) => arraysEqual(selected, set))
      ? 'correct'
      : 'wrong_selection_only'
  }

  if (candidateSets.some((set) => arraysEqual(selected, set))) return 'correct'

  const primaryCorrect = normalizeOptionIds(correctRaw)
  const hasWrongSelection = selected.some((id) => !primaryCorrect.includes(id))
  const hasMissedCorrect = primaryCorrect.some((id) => !selected.includes(id))

  if (hasWrongSelection && hasMissedCorrect) return 'mixed'
  if (hasWrongSelection) return 'wrong_selection_only'
  if (hasMissedCorrect) return 'omission_only'
  return 'wrong_selection_only'
}

export function formatAnswerMatchLabel(
  matchType: AnswerMatchType,
  questionType: QuestionType,
): string {
  if (matchType === 'correct') {
    return questionType === 'multiple_choice' ? '全对' : '回答正确'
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
 * Highlights negative question-direction phrases in Chinese exam stems
 * so the learner never misreads reverse questions.
 */
const NEGATIVE_DIRECTION_RE =
  /(错误|有误|不正确|不符合|不属于|不包括|不准确|不合理|不恰当|不妥当|不妥|不合规|不合法|不满足|不具备|不具有|不适用|不要求|可不|可以排除|可排除|存在.{0,4}隐患|做法中.{0,3}错误)/g

export interface StemSegment {
  text: string
  highlight: boolean
}

export function splitStemDirections(text: string): StemSegment[] {
  const segments: StemSegment[] = []
  let lastIndex = 0
  for (const match of text.matchAll(NEGATIVE_DIRECTION_RE)) {
    const idx = match.index ?? 0
    if (idx > lastIndex) {
      segments.push({ text: text.slice(lastIndex, idx), highlight: false })
    }
    segments.push({ text: match[0], highlight: true })
    lastIndex = idx + match[0].length
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), highlight: false })
  }
  return segments.length > 0 ? segments : [{ text, highlight: false }]
}
