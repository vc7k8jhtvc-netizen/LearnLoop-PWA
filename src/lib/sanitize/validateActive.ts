import type { ActiveRun, DraftItem, GradingStatus, PracticeMode, RubricHitState, RunScopeKind } from '../../types'
import { isValidHalfStepScore } from '../dataContract.mjs'
import {
  MAX_AI_COMMENT_LEN,
  MAX_NOTE_TEXT_LEN,
  MAX_TEXT_ANSWER_LEN,
  VALID_GRADING_STATUSES,
  VALID_MODES,
  VALID_SCOPES,
  validateMistakeAnnotation,
} from './validationShared'
import {
  isFiniteNum,
  isPlainObject,
  isPositiveIntArray,
  isSafeSubjectCode,
  isStringArray,
  isValidBeijingTimestamp,
  sanitizeOptionIds,
  sanitizeRubricScores,
} from './primitives'

export function validateDraftItem(raw: unknown, onDroppedMeta?: () => void): DraftItem | null {
  if (!isPlainObject(raw)) return null
  if (!isStringArray(raw.selected) || !isStringArray(raw.excluded)) return null
  if (typeof raw.note !== 'string' || raw.note.length > MAX_NOTE_TEXT_LEN || !isValidBeijingTimestamp(raw.updatedAt)) {
    return null
  }
  if (raw.noteUpdatedAt !== undefined && !isValidBeijingTimestamp(raw.noteUpdatedAt)) return null
  if (raw.revealed !== undefined && typeof raw.revealed !== 'boolean') return null
  if (raw.revealedAt !== undefined && !isValidBeijingTimestamp(raw.revealedAt)) return null
  if (raw.flagged !== undefined && typeof raw.flagged !== 'boolean') return null
  if (raw.selectionUpdatedAt !== undefined && !isValidBeijingTimestamp(raw.selectionUpdatedAt)) return null
  if (raw.flaggedUpdatedAt !== undefined && !isValidBeijingTimestamp(raw.flaggedUpdatedAt)) return null

  let textAnswer: string | undefined
  if (raw.textAnswer !== undefined) {
    if (typeof raw.textAnswer !== 'string' || raw.textAnswer.length > MAX_TEXT_ANSWER_LEN) return null
    textAnswer = raw.textAnswer.replace(/\r\n?/g, '\n')
  }
  if (raw.textAnswerUpdatedAt !== undefined && !isValidBeijingTimestamp(raw.textAnswerUpdatedAt)) return null
  // One-time normalization for legacy drafts that predate dedicated timestamps: freeze
  // the legacy fallback (updatedAt) now, before later option edits advance updatedAt.
  // New edits always write explicit timestamps, so subsequent merges stay associative.
  const noteUpdatedAt =
    raw.noteUpdatedAt !== undefined ? raw.noteUpdatedAt : raw.note.trim().length > 0 ? raw.updatedAt : undefined
  const textAnswerUpdatedAt =
    textAnswer !== undefined
      ? raw.textAnswerUpdatedAt !== undefined
        ? raw.textAnswerUpdatedAt
        : raw.updatedAt
      : undefined

  let rubricScores: Record<string, RubricHitState> | undefined
  if (raw.rubricScores !== undefined) {
    const clean = sanitizeRubricScores(raw.rubricScores)
    if (!clean) return null
    if (Object.keys(clean).length > 0) rubricScores = clean
  }

  let manualScoreOverride: number | undefined
  if (raw.manualScoreOverride !== undefined) {
    if (!isValidHalfStepScore(raw.manualScoreOverride) || (raw.manualScoreOverride as number) > 200) return null
    manualScoreOverride = Math.round((raw.manualScoreOverride as number) * 2) / 2
  }

  let gradingStatus: GradingStatus | undefined
  if (raw.gradingStatus !== undefined) {
    if (!VALID_GRADING_STATUSES.has(raw.gradingStatus as GradingStatus)) return null
    gradingStatus = raw.gradingStatus as GradingStatus
  }

  let selfGradedAt: number | undefined
  if (raw.selfGradedAt !== undefined) {
    if (!isValidBeijingTimestamp(raw.selfGradedAt)) return null
    selfGradedAt = raw.selfGradedAt
  }

  let aiComment: string | undefined
  if (raw.aiComment !== undefined) {
    if (typeof raw.aiComment !== 'string' || raw.aiComment.length > MAX_AI_COMMENT_LEN) return null
    if (raw.aiComment.trim()) aiComment = raw.aiComment.replace(/\r\n?/g, '\n')
  }

  const mistakeAnnotation = validateMistakeAnnotation(raw.mistakeAnnotation)
  if (raw.mistakeAnnotation !== undefined && !mistakeAnnotation) onDroppedMeta?.()

  return {
    selected: sanitizeOptionIds(raw.selected),
    excluded: sanitizeOptionIds(raw.excluded),
    ...(textAnswer !== undefined ? { textAnswer } : {}),
    ...(textAnswerUpdatedAt !== undefined ? { textAnswerUpdatedAt } : {}),
    ...(rubricScores ? { rubricScores } : {}),
    ...(manualScoreOverride !== undefined ? { manualScoreOverride } : {}),
    ...(gradingStatus !== undefined ? { gradingStatus } : {}),
    ...(selfGradedAt !== undefined ? { selfGradedAt } : {}),
    ...(aiComment !== undefined ? { aiComment } : {}),
    note: raw.note,
    ...(noteUpdatedAt !== undefined ? { noteUpdatedAt } : {}),
    ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
    ...(raw.revealed === true ? { revealed: true } : {}),
    ...(raw.revealed === true && isValidBeijingTimestamp(raw.revealedAt) && raw.revealedAt > 0
      ? { revealedAt: raw.revealedAt }
      : {}),
    ...(raw.flagged === true ? { flagged: true } : {}),
    ...(isValidBeijingTimestamp(raw.selectionUpdatedAt) ? { selectionUpdatedAt: raw.selectionUpdatedAt } : {}),
    ...(isValidBeijingTimestamp(raw.flaggedUpdatedAt) ? { flaggedUpdatedAt: raw.flaggedUpdatedAt } : {}),
    updatedAt: raw.updatedAt,
  }
}

export function validateActiveRun(
  runKey: string,
  raw: unknown,
  opts?: { onDroppedMeta?: () => void },
): ActiveRun | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id || raw.id !== runKey) return null
  if (!isSafeSubjectCode(raw.subjectCode)) return null
  if (typeof raw.title !== 'string' || typeof raw.subtitle !== 'string') return null
  if (!VALID_SCOPES.has(raw.scopeKind as RunScopeKind)) return null
  if (!VALID_MODES.has(raw.mode as PracticeMode)) return null
  if (!isPositiveIntArray(raw.questionIds) || raw.questionIds.length === 0) return null
  const questionIdSet = new Set(raw.questionIds)
  if (questionIdSet.size !== raw.questionIds.length) return null
  if (
    typeof raw.currentIndex !== 'number' ||
    !Number.isInteger(raw.currentIndex) ||
    raw.currentIndex < 0 ||
    raw.currentIndex >= raw.questionIds.length
  ) {
    return null
  }
  if (!isValidBeijingTimestamp(raw.createdAt) || !isValidBeijingTimestamp(raw.updatedAt)) return null
  if (raw.elapsedMs !== undefined && (!isFiniteNum(raw.elapsedMs) || raw.elapsedMs < 0)) return null
  if (raw.timerLimitSec !== undefined && (!isFiniteNum(raw.timerLimitSec) || raw.timerLimitSec < 0)) return null
  if (!isPlainObject(raw.drafts)) return null

  const drafts: Record<number, DraftItem> = {}
  for (const [k, v] of Object.entries(raw.drafts)) {
    const qid = Number(k)
    if (!Number.isInteger(qid) || qid <= 0 || String(qid) !== k || !questionIdSet.has(qid)) {
      return null
    }
    const cleanDraft = validateDraftItem(v, opts?.onDroppedMeta)
    if (!cleanDraft) return null
    drafts[qid] = cleanDraft
  }

  return {
    id: raw.id,
    ...(isValidBeijingTimestamp(raw.backupRestoreAt) && raw.backupRestoreAt > 0
      ? { backupRestoreAt: raw.backupRestoreAt }
      : {}),
    subjectCode: raw.subjectCode,
    title: raw.title,
    subtitle: raw.subtitle,
    scopeKind: raw.scopeKind as RunScopeKind,
    ...(typeof raw.paperYear === 'string' && raw.paperYear ? { paperYear: raw.paperYear } : {}),
    ...(typeof raw.isFullPaper === 'boolean' ? { isFullPaper: raw.isFullPaper } : {}),
    ...(typeof raw.shuffleQuestions === 'boolean' ? { shuffleQuestions: raw.shuffleQuestions } : {}),
    ...(typeof raw.shuffleOptions === 'boolean' ? { shuffleOptions: raw.shuffleOptions } : {}),
    ...(isFiniteNum(raw.elapsedMs) && raw.elapsedMs > 0 ? { elapsedMs: raw.elapsedMs } : {}),
    ...(isFiniteNum(raw.timerLimitSec) && raw.timerLimitSec >= 0 ? { timerLimitSec: raw.timerLimitSec } : {}),
    mode: raw.mode as PracticeMode,
    ...(isValidBeijingTimestamp(raw.modeChangedAt) && raw.modeChangedAt > 0
      ? { modeChangedAt: raw.modeChangedAt }
      : {}),
    questionIds: [...raw.questionIds],
    currentIndex: raw.currentIndex,
    ...(isValidBeijingTimestamp(raw.currentIndexUpdatedAt) ? { currentIndexUpdatedAt: raw.currentIndexUpdatedAt } : {}),
    drafts,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
}
