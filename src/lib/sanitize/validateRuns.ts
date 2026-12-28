import type {
  ActiveRun,
  DraftItem,
  GradingStatus,
  MistakeAnnotation,
  MistakeReason,
  PracticeMode,
  QuestionOutcome,
  QuestionType,
  RubricHitState,
  RunScopeKind,
  SettledItem,
  SettledRun,
} from '../../types'
import { isValidHalfStepScore, isValidQuestionType } from '../dataContract.mjs'
import { scoreAnswer, subjectiveOutcomeFromScore } from '../scoring'
import { isMistakeReason } from '../mistakeAnnotations'
import {
  MAX_OTHER_ANSWERS,
  isFiniteNum,
  isPlainObject,
  isPositiveIntArray,
  isStringArray,
  isValidBeijingTimestamp,
  sanitizeOptionIds,
  sanitizeRubricScores,
} from './primitives'

const VALID_MODES = new Set<PracticeMode>(['exam', 'study'])
const VALID_SCOPES = new Set<RunScopeKind>([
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
const VALID_OUTCOMES = new Set<QuestionOutcome>(['correct', 'omission', 'wrong', 'skipped'])
const VALID_GRADING_STATUSES = new Set<GradingStatus>(['auto', 'pending', 'self', 'ai_assisted'])
const VALID_SUBJECTIVE_STATUSES = new Set<GradingStatus>(['pending', 'self', 'ai_assisted'])
const SCORE_EPSILON = 1e-6
export const MAX_TEXT_ANSWER_LEN = 50_000
const MAX_AI_COMMENT_LEN = 4_000

function validateDraftItem(raw: unknown): DraftItem | null {
  if (!isPlainObject(raw)) return null
  if (!isStringArray(raw.selected) || !isStringArray(raw.excluded)) return null
  if (typeof raw.note !== 'string' || !isValidBeijingTimestamp(raw.updatedAt)) return null
  if (raw.noteUpdatedAt !== undefined && !isValidBeijingTimestamp(raw.noteUpdatedAt)) return null
  if (raw.revealed !== undefined && typeof raw.revealed !== 'boolean') return null
  if (raw.flagged !== undefined && typeof raw.flagged !== 'boolean') return null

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
    ...(raw.flagged === true ? { flagged: true } : {}),
    updatedAt: raw.updatedAt,
  }
}

export function validateActiveRun(runKey: string, raw: unknown): ActiveRun | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id || raw.id !== runKey) return null
  if (typeof raw.subjectCode !== 'string' || !raw.subjectCode) return null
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
    const cleanDraft = validateDraftItem(v)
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
    questionIds: [...raw.questionIds],
    currentIndex: raw.currentIndex,
    ...(isValidBeijingTimestamp(raw.currentIndexUpdatedAt) ? { currentIndexUpdatedAt: raw.currentIndexUpdatedAt } : {}),
    drafts,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
}

function isOutcomeConsistentWithScore(
  outcome: QuestionOutcome,
  selectedCount: number,
  earnedScore: number,
  maxScore: number,
): boolean {
  switch (outcome) {
    case 'correct':
      return selectedCount > 0 && Math.abs(earnedScore - maxScore) <= SCORE_EPSILON
    case 'omission':
      return selectedCount > 0 && earnedScore > 0 && earnedScore < maxScore - SCORE_EPSILON
    case 'wrong':
      return selectedCount > 0 && Math.abs(earnedScore) <= SCORE_EPSILON
    case 'skipped':
      return selectedCount === 0 && Math.abs(earnedScore) <= SCORE_EPSILON
  }
}

function isSubjectiveOutcomeConsistent(
  gradingStatus: GradingStatus,
  outcome: QuestionOutcome,
  earnedScore: number,
  maxScore: number,
): boolean {
  if (gradingStatus === 'pending') {
    return outcome === 'skipped' && Math.abs(earnedScore) <= SCORE_EPSILON
  }
  switch (outcome) {
    case 'correct':
      return Math.abs(earnedScore - maxScore) <= SCORE_EPSILON
    case 'omission':
      return earnedScore > 0 && earnedScore < maxScore - SCORE_EPSILON
    case 'wrong':
      return Math.abs(earnedScore) <= SCORE_EPSILON
    case 'skipped':
      return false
  }
}

/**
 * Deterministic rubric-score/earned-score checks that do not require a pack snapshot.
 * Full-rubric recomputation needs the rubric item weights, which are not stored in
 * settled runs; these bounds hold for every valid rubric whose item scores sum to maxScore.
 */
function isRubricScoreBundleConsistent(
  rubricScores: Readonly<Record<string, RubricHitState>>,
  earnedScore: number,
  maxScore: number,
): boolean {
  const states = Object.values(rubricScores)
  if (states.length === 0) return true
  if (states.every((state) => state === 0)) return Math.abs(earnedScore) <= SCORE_EPSILON
  const hasFullHit = states.some((state) => state === 1)
  if (hasFullHit && earnedScore <= SCORE_EPSILON) return false
  if (states.every((state) => state === 1)) {
    return Math.abs(earnedScore - maxScore) <= SCORE_EPSILON
  }
  return earnedScore <= maxScore - 0.5 + SCORE_EPSILON
}

function validateMistakeAnnotation(raw: unknown): MistakeAnnotation | undefined {
  if (!isPlainObject(raw)) return undefined
  if (!Array.isArray(raw.reasons) || !raw.reasons.every(isMistakeReason)) return undefined
  if (typeof raw.note !== 'string' || !isValidBeijingTimestamp(raw.updatedAt)) return undefined
  const reasons = Array.from(new Set(raw.reasons as MistakeReason[])).sort()
  return {
    reasons,
    note: raw.note,
    updatedAt: raw.updatedAt,
  }
}

function validateSettledItem(raw: unknown): SettledItem | null {
  if (!isPlainObject(raw)) return null
  if (!Number.isInteger(raw.questionId) || (raw.questionId as number) <= 0) return null
  if (!Number.isInteger(raw.canonicalId) || (raw.canonicalId as number) <= 0) return null
  if (raw.questionType !== undefined && !isValidQuestionType(raw.questionType)) return null
  if (!isStringArray(raw.selected) || !isStringArray(raw.correctOptionIds)) return null

  const questionType = raw.questionType as QuestionType | undefined
  if (
    questionType !== undefined &&
    questionType !== 'short_answer' &&
    raw.gradingStatus !== undefined &&
    raw.gradingStatus !== 'auto'
  ) {
    return null
  }
  const selected = sanitizeOptionIds(raw.selected)
  const correctOptionIds = sanitizeOptionIds(raw.correctOptionIds)
  const isSubjective =
    questionType === 'short_answer' ||
    (raw.gradingStatus !== undefined && VALID_SUBJECTIVE_STATUSES.has(raw.gradingStatus as GradingStatus))

  if (!VALID_OUTCOMES.has(raw.outcome as QuestionOutcome)) return null
  if (
    !isFiniteNum(raw.earnedScore) ||
    raw.earnedScore < 0 ||
    !isFiniteNum(raw.maxScore) ||
    raw.maxScore <= 0 ||
    raw.earnedScore > raw.maxScore + SCORE_EPSILON ||
    !isValidBeijingTimestamp(raw.noteUpdatedAt)
  ) {
    return null
  }
  if (typeof raw.note !== 'string') return null
  if (raw.flagged !== undefined && typeof raw.flagged !== 'boolean') return null

  if (isSubjective) {
    if (correctOptionIds.length > 0 || selected.length > 0) return null
    const gradingStatus: GradingStatus =
      raw.gradingStatus !== undefined ? (raw.gradingStatus as GradingStatus) : 'pending'
    if (!VALID_SUBJECTIVE_STATUSES.has(gradingStatus)) return null
    if (!isValidHalfStepScore(raw.earnedScore) || !isValidHalfStepScore(raw.maxScore)) return null
    if (!isSubjectiveOutcomeConsistent(gradingStatus, raw.outcome as QuestionOutcome, raw.earnedScore, raw.maxScore)) {
      return null
    }
    let textAnswer = ''
    if (raw.textAnswer !== undefined) {
      if (typeof raw.textAnswer !== 'string' || raw.textAnswer.length > MAX_TEXT_ANSWER_LEN) return null
      textAnswer = raw.textAnswer.replace(/\r\n?/g, '\n')
    }
    const otherAnswers = Array.isArray(raw.otherAnswers)
      ? [
          ...new Set(
            raw.otherAnswers
              .filter((v): v is string => typeof v === 'string' && v.length <= MAX_TEXT_ANSWER_LEN)
              .map((v) => v.replace(/\r\n?/g, '\n'))
              .filter((v) => v !== textAnswer),
          ),
        ]
          .sort()
          .slice(0, MAX_OTHER_ANSWERS)
      : []
    let rubricScores: Record<string, RubricHitState> | undefined
    if (raw.rubricScores !== undefined) {
      const clean = sanitizeRubricScores(raw.rubricScores)
      if (!clean) return null
      if (Object.keys(clean).length > 0) rubricScores = clean
    }
    let manualScoreOverride: number | undefined
    if (raw.manualScoreOverride !== undefined) {
      if (
        !isValidHalfStepScore(raw.manualScoreOverride) ||
        (raw.manualScoreOverride as number) > raw.maxScore + SCORE_EPSILON
      ) {
        return null
      }
      manualScoreOverride = Math.round((raw.manualScoreOverride as number) * 2) / 2
    }
    if (manualScoreOverride !== undefined) {
      if (gradingStatus === 'pending') return null
      if (Math.abs(raw.earnedScore - manualScoreOverride) > SCORE_EPSILON) return null
      if (raw.outcome !== subjectiveOutcomeFromScore(raw.earnedScore, raw.maxScore)) return null
    } else if (
      gradingStatus !== 'pending' &&
      rubricScores &&
      !isRubricScoreBundleConsistent(rubricScores, raw.earnedScore, raw.maxScore)
    ) {
      return null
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

    const rawReviewNote = typeof raw.reviewNote === 'string' ? raw.reviewNote : undefined
    const reviewNoteUpdatedAt =
      rawReviewNote !== undefined && isValidBeijingTimestamp(raw.reviewNoteUpdatedAt) && raw.reviewNoteUpdatedAt > 0
        ? raw.reviewNoteUpdatedAt
        : undefined
    const reviewNote =
      rawReviewNote !== undefined && (rawReviewNote !== '' || reviewNoteUpdatedAt !== undefined)
        ? rawReviewNote
        : undefined
    const mistakeAnnotation = validateMistakeAnnotation(raw.mistakeAnnotation)
    return {
      questionId: raw.questionId as number,
      canonicalId: raw.canonicalId as number,
      questionType: 'short_answer',
      selected: [],
      correctOptionIds: [],
      textAnswer,
      ...(otherAnswers.length ? { otherAnswers } : {}),
      gradingStatus,
      ...(rubricScores ? { rubricScores } : {}),
      ...(manualScoreOverride !== undefined ? { manualScoreOverride } : {}),
      ...(selfGradedAt !== undefined ? { selfGradedAt } : {}),
      ...(aiComment !== undefined ? { aiComment } : {}),
      outcome: raw.outcome as QuestionOutcome,
      earnedScore: Math.round(raw.earnedScore * 2) / 2,
      maxScore: Math.round(raw.maxScore * 2) / 2,
      note: raw.note,
      noteUpdatedAt: raw.noteUpdatedAt,
      ...(reviewNote !== undefined ? { reviewNote } : {}),
      ...(reviewNoteUpdatedAt !== undefined ? { reviewNoteUpdatedAt } : {}),
      ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
      ...(raw.flagged === true ? { flagged: true } : {}),
    }
  }

  // Objective item validation (preserves strict v1 contract)
  if (raw.gradingStatus !== undefined && raw.gradingStatus !== 'auto') return null
  if (correctOptionIds.length === 0) return null
  if (!isOutcomeConsistentWithScore(raw.outcome as QuestionOutcome, selected.length, raw.earnedScore, raw.maxScore)) {
    return null
  }

  let acceptedAnswerSets: string[][] | undefined
  if (raw.acceptedAnswerSets !== undefined) {
    if (!Array.isArray(raw.acceptedAnswerSets) || !raw.acceptedAnswerSets.every(isStringArray)) {
      return null
    }
    const cleanedSets = raw.acceptedAnswerSets.map((s) => sanitizeOptionIds(s)).filter((s) => s.length > 0)
    if (cleanedSets.length > 0) {
      acceptedAnswerSets = cleanedSets
    }
  }

  const inferredType: QuestionType =
    questionType ??
    (acceptedAnswerSets?.some((set) => set.length > 1) || correctOptionIds.length > 1
      ? 'multiple_choice'
      : 'single_choice')
  const expectedScore = scoreAnswer(inferredType, selected, correctOptionIds, acceptedAnswerSets, raw.maxScore)
  if (expectedScore.outcome !== raw.outcome || Math.abs(expectedScore.earnedScore - raw.earnedScore) > SCORE_EPSILON) {
    return null
  }

  const rawReviewNote = typeof raw.reviewNote === 'string' ? raw.reviewNote : undefined
  const reviewNoteUpdatedAt =
    rawReviewNote !== undefined && isValidBeijingTimestamp(raw.reviewNoteUpdatedAt) && raw.reviewNoteUpdatedAt > 0
      ? (raw.reviewNoteUpdatedAt as number)
      : undefined
  const reviewNote =
    rawReviewNote !== undefined && (rawReviewNote !== '' || reviewNoteUpdatedAt !== undefined)
      ? rawReviewNote
      : undefined

  const mistakeAnnotation = validateMistakeAnnotation(raw.mistakeAnnotation)
  return {
    questionId: raw.questionId as number,
    canonicalId: raw.canonicalId as number,
    ...(questionType ? { questionType } : {}),
    selected,
    correctOptionIds,
    ...(acceptedAnswerSets ? { acceptedAnswerSets } : {}),
    outcome: raw.outcome as QuestionOutcome,
    earnedScore: raw.earnedScore,
    maxScore: raw.maxScore,
    note: raw.note,
    noteUpdatedAt: raw.noteUpdatedAt,
    ...(reviewNote !== undefined ? { reviewNote } : {}),
    ...(reviewNoteUpdatedAt !== undefined ? { reviewNoteUpdatedAt } : {}),
    ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
    ...(raw.flagged === true ? { flagged: true } : {}),
  }
}

export function validateSettledRun(runKey: string, raw: unknown): SettledRun | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id || raw.id !== runKey) return null
  if (typeof raw.subjectCode !== 'string' || !raw.subjectCode) return null
  if (typeof raw.title !== 'string' || typeof raw.subtitle !== 'string') return null
  if (!VALID_SCOPES.has(raw.scopeKind as RunScopeKind)) return null
  if (!VALID_MODES.has(raw.mode as PracticeMode)) return null
  if (!isPositiveIntArray(raw.questionIds) || raw.questionIds.length === 0) return null
  const questionIdSet = new Set(raw.questionIds)
  if (questionIdSet.size !== raw.questionIds.length) return null
  if (!Array.isArray(raw.items) || raw.items.length !== raw.questionIds.length) return null
  if (
    !isFiniteNum(raw.totalScore) ||
    raw.totalScore < 0 ||
    !isFiniteNum(raw.maxScore) ||
    raw.maxScore < 0 ||
    typeof raw.correctCount !== 'number' ||
    !Number.isInteger(raw.correctCount) ||
    raw.correctCount < 0 ||
    typeof raw.omissionCount !== 'number' ||
    !Number.isInteger(raw.omissionCount) ||
    raw.omissionCount < 0 ||
    typeof raw.wrongCount !== 'number' ||
    !Number.isInteger(raw.wrongCount) ||
    raw.wrongCount < 0 ||
    typeof raw.skippedCount !== 'number' ||
    !Number.isInteger(raw.skippedCount) ||
    raw.skippedCount < 0 ||
    (raw.pendingCount !== undefined &&
      (typeof raw.pendingCount !== 'number' || !Number.isInteger(raw.pendingCount) || raw.pendingCount < 0)) ||
    !isValidBeijingTimestamp(raw.startedAt) ||
    !isValidBeijingTimestamp(raw.settledAt) ||
    !isValidBeijingTimestamp(raw.updatedAt)
  ) {
    return null
  }
  if (raw.elapsedMs !== undefined && (!isFiniteNum(raw.elapsedMs) || raw.elapsedMs < 0)) return null
  if (raw.timerLimitSec !== undefined && (!isFiniteNum(raw.timerLimitSec) || raw.timerLimitSec < 0)) return null

  const items: SettledItem[] = []
  const seenItemQids = new Set<number>()
  let sumEarned = 0
  let sumMax = 0
  let actualCorrect = 0
  let actualOmission = 0
  let actualWrong = 0
  let actualSkipped = 0
  let actualPending = 0

  for (const rawItem of raw.items) {
    const clean = validateSettledItem(rawItem)
    if (!clean) return null
    if (!questionIdSet.has(clean.questionId) || seenItemQids.has(clean.questionId)) {
      return null
    }
    seenItemQids.add(clean.questionId)
    sumEarned += clean.earnedScore
    sumMax += clean.maxScore
    if (clean.gradingStatus === 'pending') actualPending += 1
    if (clean.outcome === 'correct') actualCorrect += 1
    else if (clean.outcome === 'omission') actualOmission += 1
    else if (clean.outcome === 'wrong') actualWrong += 1
    else actualSkipped += 1
    items.push(clean)
  }

  if (seenItemQids.size !== questionIdSet.size) return null
  if (
    raw.correctCount !== actualCorrect ||
    raw.omissionCount !== actualOmission ||
    raw.wrongCount !== actualWrong ||
    raw.skippedCount !== actualSkipped ||
    (raw.pendingCount !== undefined && raw.pendingCount !== actualPending)
  ) {
    return null
  }
  if (
    Math.abs(raw.totalScore - sumEarned) > SCORE_EPSILON ||
    Math.abs(raw.maxScore - sumMax) > SCORE_EPSILON ||
    raw.totalScore > raw.maxScore + SCORE_EPSILON
  ) {
    return null
  }

  const itemsByQuestionId = new Map(items.map((item) => [item.questionId, item]))
  const orderedItems = (raw.questionIds as number[]).map((questionId) => itemsByQuestionId.get(questionId)!)
  return {
    id: raw.id,
    subjectCode: raw.subjectCode,
    title: raw.title,
    subtitle: raw.subtitle,
    scopeKind: raw.scopeKind as RunScopeKind,
    ...(typeof raw.paperYear === 'string' && raw.paperYear ? { paperYear: raw.paperYear } : {}),
    ...(typeof raw.isFullPaper === 'boolean' ? { isFullPaper: raw.isFullPaper } : {}),
    ...(typeof raw.shuffleQuestions === 'boolean' ? { shuffleQuestions: raw.shuffleQuestions } : {}),
    ...(typeof raw.shuffleOptions === 'boolean' ? { shuffleOptions: raw.shuffleOptions } : {}),
    ...(isFiniteNum(raw.elapsedMs) && raw.elapsedMs >= 0 ? { elapsedMs: raw.elapsedMs } : {}),
    ...(isFiniteNum(raw.timerLimitSec) && raw.timerLimitSec >= 0 ? { timerLimitSec: raw.timerLimitSec } : {}),
    mode: raw.mode as PracticeMode,
    questionIds: [...raw.questionIds],
    items: orderedItems,
    totalScore: raw.totalScore,
    maxScore: raw.maxScore,
    correctCount: raw.correctCount,
    omissionCount: raw.omissionCount,
    wrongCount: raw.wrongCount,
    skippedCount: raw.skippedCount,
    ...(actualPending > 0 ? { pendingCount: actualPending } : {}),
    startedAt: raw.startedAt,
    settledAt: raw.settledAt,
    updatedAt: raw.updatedAt,
  }
}
