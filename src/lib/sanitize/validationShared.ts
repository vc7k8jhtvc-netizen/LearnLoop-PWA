import type {
  GradingStatus,
  MistakeAnnotation,
  MistakeReason,
  PracticeMode,
  QuestionOutcome,
  RunScopeKind,
} from '../../types'
import { isMistakeReason } from '../mistakeAnnotations'
import { isPlainObject, isValidBeijingTimestamp } from './primitives'

export const VALID_MODES = new Set<PracticeMode>(['exam', 'study'])
export const VALID_SCOPES = new Set<RunScopeKind>([
  'annual',
  'kp',
  'wrong',
  'notes',
  'retest',
  'search',
  'mock',
  'adaptive',
  'all',
])
export const VALID_OUTCOMES = new Set<QuestionOutcome>(['correct', 'omission', 'wrong', 'skipped'])
export const VALID_GRADING_STATUSES = new Set<GradingStatus>(['auto', 'pending', 'self', 'ai_assisted'])
export const VALID_SUBJECTIVE_STATUSES = new Set<GradingStatus>(['pending', 'self', 'ai_assisted'])
export const SCORE_EPSILON = 1e-6
export const MAX_TEXT_ANSWER_LEN = 50_000
export const MAX_AI_COMMENT_LEN = 4_000
/** Upper bound for free-form note fields (draft notes, settled notes, review notes, indexed notes, prompt template). */
export const MAX_NOTE_TEXT_LEN = 100_000

export function validateMistakeAnnotation(raw: unknown): MistakeAnnotation | undefined {
  if (!isPlainObject(raw)) return undefined
  if (!Array.isArray(raw.reasons) || !raw.reasons.every(isMistakeReason)) return undefined
  if (typeof raw.note !== 'string' || raw.note.length > MAX_NOTE_TEXT_LEN || !isValidBeijingTimestamp(raw.updatedAt)) {
    return undefined
  }
  const reasons = Array.from(new Set(raw.reasons as MistakeReason[])).sort()
  return {
    reasons,
    note: raw.note,
    updatedAt: raw.updatedAt,
  }
}
