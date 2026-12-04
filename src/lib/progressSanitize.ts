import type {
  ActiveRun,
  DraftItem,
  MistakeAnnotation,
  MistakeReason,
  PracticeMode,
  QuestionNoteRecord,
  QuestionOutcome,
  RunScopeKind,
  SettledItem,
  SettledRun,
  StarredQuestionRecord,
  SyncableProgress,
} from '../types'
import { isMistakeReason } from './mistakeAnnotations'

// Older clients preserve the operation map on round trips. Existing cloud clear IDs are JSON arrays.
export function abandonActiveRunMarker(runId: string): string {
  return `abandon-active:${runId}`
}

export interface SanitizeReport {
  progress: SyncableProgress
  droppedActiveRuns: number
  droppedSettledRuns: number
  droppedNotes: number
  droppedDeletedIds: number
  droppedRestoredIds: number
  droppedStarred: number
}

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
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SCORE_EPSILON = 1e-6

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

export function isFiniteNum(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val)
}

export function isNonNegativeNum(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

export function isValidBeijingTimestamp(value: unknown): value is number {
  return isNonNegativeNum(value) && value + BEIJING_OFFSET_MS <= 8_640_000_000_000_000
}

export function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every((x) => typeof x === 'string')
}

export function sanitizeOptionIds(arr: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of arr) {
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export function isPositiveIntArray(val: unknown): val is number[] {
  return Array.isArray(val) && val.every((x) => Number.isInteger(x) && x > 0)
}

export function isSafeObjectKey(key: string): boolean {
  return Boolean(key) && !FORBIDDEN_OBJECT_KEYS.has(key)
}

export function getOwn<T>(rec: Record<string, T> | undefined | null, key: string): T | undefined {
  if (!rec || !isSafeObjectKey(key)) return undefined
  return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined
}

export function createEmptyProgress(): SyncableProgress {
  return {
    schemaVersion: 1,
    updatedAt: 0,
    activeRuns: {},
    settledRuns: {},
    deletedRunIds: {},
    questionNotes: {},
  }
}

function validateDraftItem(raw: unknown): DraftItem | null {
  if (!isPlainObject(raw)) return null
  if (!isStringArray(raw.selected) || !isStringArray(raw.excluded)) return null
  if (typeof raw.note !== 'string' || !isNonNegativeNum(raw.updatedAt)) return null
  if (raw.noteUpdatedAt !== undefined && !isNonNegativeNum(raw.noteUpdatedAt)) return null
  if (raw.revealed !== undefined && typeof raw.revealed !== 'boolean') return null
  if (raw.flagged !== undefined && typeof raw.flagged !== 'boolean') return null

  return {
    selected: sanitizeOptionIds(raw.selected),
    excluded: sanitizeOptionIds(raw.excluded),
    note: raw.note,
    ...(raw.noteUpdatedAt !== undefined ? { noteUpdatedAt: raw.noteUpdatedAt } : {}),
    ...(raw.revealed === true ? { revealed: true } : {}),
    ...(raw.flagged === true ? { flagged: true } : {}),
    updatedAt: raw.updatedAt,
  }
}

function validateActiveRun(runKey: string, raw: unknown): ActiveRun | null {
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
  if (!isNonNegativeNum(raw.createdAt) || !isNonNegativeNum(raw.updatedAt)) return null
  if (raw.elapsedMs !== undefined && (!isFiniteNum(raw.elapsedMs) || raw.elapsedMs < 0)) return null
  if (raw.timerLimitSec !== undefined && (!isFiniteNum(raw.timerLimitSec) || raw.timerLimitSec < 0)) {
    return null
  }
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
    ...(isNonNegativeNum(raw.currentIndexUpdatedAt) ? { currentIndexUpdatedAt: raw.currentIndexUpdatedAt } : {}),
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

function validateMistakeAnnotation(raw: unknown): MistakeAnnotation | undefined {
  if (!isPlainObject(raw)) return undefined
  if (!Array.isArray(raw.reasons) || !raw.reasons.every(isMistakeReason)) return undefined
  if (typeof raw.note !== 'string' || !isFiniteNum(raw.updatedAt) || raw.updatedAt < 0) return undefined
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
  if (!isStringArray(raw.selected) || !isStringArray(raw.correctOptionIds)) return null
  const selected = sanitizeOptionIds(raw.selected)
  const correctOptionIds = sanitizeOptionIds(raw.correctOptionIds)
  if (correctOptionIds.length === 0) return null
  if (!VALID_OUTCOMES.has(raw.outcome as QuestionOutcome)) return null
  if (
    !isFiniteNum(raw.earnedScore) ||
    raw.earnedScore < 0 ||
    !isFiniteNum(raw.maxScore) ||
    raw.maxScore <= 0 ||
    raw.earnedScore > raw.maxScore + SCORE_EPSILON ||
    !isNonNegativeNum(raw.noteUpdatedAt)
  ) {
    return null
  }
  if (!isOutcomeConsistentWithScore(raw.outcome as QuestionOutcome, selected.length, raw.earnedScore, raw.maxScore)) {
    return null
  }
  if (typeof raw.note !== 'string') return null
  if (raw.flagged !== undefined && typeof raw.flagged !== 'boolean') return null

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

  const reviewNote = typeof raw.reviewNote === 'string' ? raw.reviewNote : undefined
  const reviewNoteUpdatedAt =
    reviewNote !== undefined && isNonNegativeNum(raw.reviewNoteUpdatedAt) && raw.reviewNoteUpdatedAt > 0
      ? raw.reviewNoteUpdatedAt
      : undefined

  const mistakeAnnotation = validateMistakeAnnotation(raw.mistakeAnnotation)
  return {
    questionId: raw.questionId as number,
    canonicalId: raw.canonicalId as number,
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

function validateSettledRun(runKey: string, raw: unknown): SettledRun | null {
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
    !isValidBeijingTimestamp(raw.startedAt) ||
    !isValidBeijingTimestamp(raw.settledAt) ||
    !isValidBeijingTimestamp(raw.updatedAt)
  ) {
    return null
  }
  if (raw.elapsedMs !== undefined && (!isFiniteNum(raw.elapsedMs) || raw.elapsedMs < 0)) return null
  if (raw.timerLimitSec !== undefined && (!isFiniteNum(raw.timerLimitSec) || raw.timerLimitSec < 0)) {
    return null
  }

  const items: SettledItem[] = []
  const seenItemQids = new Set<number>()
  let sumEarned = 0
  let sumMax = 0
  let actualCorrect = 0
  let actualOmission = 0
  let actualWrong = 0
  let actualSkipped = 0

  for (const rawItem of raw.items) {
    const clean = validateSettledItem(rawItem)
    if (!clean) return null
    if (!questionIdSet.has(clean.questionId) || seenItemQids.has(clean.questionId)) {
      return null
    }
    seenItemQids.add(clean.questionId)
    sumEarned += clean.earnedScore
    sumMax += clean.maxScore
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
    raw.skippedCount !== actualSkipped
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
    items,
    totalScore: raw.totalScore,
    maxScore: raw.maxScore,
    correctCount: raw.correctCount,
    omissionCount: raw.omissionCount,
    wrongCount: raw.wrongCount,
    skippedCount: raw.skippedCount,
    startedAt: raw.startedAt,
    settledAt: raw.settledAt,
    updatedAt: raw.updatedAt,
  }
}

/**
 * Deeply validates imported or stored SyncableProgress snapshots,
 * quarantining malformed runs/notes instead of letting corrupt entries crash the UI.
 */
export function sanitizeProgressWithReport(raw: unknown): SanitizeReport {
  if (!isPlainObject(raw)) {
    throw new Error('导入文件格式无效：不是 JSON 对象')
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(`不支持的备份版本：${String(raw.schemaVersion ?? '未知')}`)
  }

  let droppedActiveRuns = 0
  let droppedSettledRuns = 0
  let droppedNotes = 0
  let droppedDeletedIds = 0
  let droppedRestoredIds = 0
  let droppedStarred = 0

  const activeRuns: Record<string, ActiveRun> = {}
  if (isPlainObject(raw.activeRuns)) {
    for (const [key, val] of Object.entries(raw.activeRuns)) {
      const clean = isSafeObjectKey(key) ? validateActiveRun(key, val) : null
      if (clean) activeRuns[key] = clean
      else droppedActiveRuns += 1
    }
  } else if (raw.activeRuns !== undefined) {
    droppedActiveRuns += 1
  }

  const settledRuns: Record<string, SettledRun> = {}
  if (isPlainObject(raw.settledRuns)) {
    for (const [key, val] of Object.entries(raw.settledRuns)) {
      const clean = isSafeObjectKey(key) ? validateSettledRun(key, val) : null
      if (clean) settledRuns[key] = clean
      else droppedSettledRuns += 1
    }
  } else if (raw.settledRuns !== undefined) {
    droppedSettledRuns += 1
  }

  const deletedRunIds: Record<string, number> = {}
  if (isPlainObject(raw.deletedRunIds)) {
    for (const [key, val] of Object.entries(raw.deletedRunIds)) {
      if (isSafeObjectKey(key) && isFiniteNum(val) && val > 0) {
        deletedRunIds[key] = val
      } else {
        droppedDeletedIds += 1
      }
    }
  } else if (raw.deletedRunIds !== undefined) {
    droppedDeletedIds += 1
  }

  const restoredRunIds: Record<string, number> = {}
  if (isPlainObject(raw.restoredRunIds)) {
    for (const [key, val] of Object.entries(raw.restoredRunIds)) {
      if (isSafeObjectKey(key) && isFiniteNum(val) && val >= 0) {
        restoredRunIds[key] = val
      } else {
        droppedRestoredIds += 1
      }
    }
  } else if (raw.restoredRunIds !== undefined) {
    droppedRestoredIds += 1
  }

  const appliedCloudClears: Record<string, true> = {}
  if (isPlainObject(raw.appliedCloudClears)) {
    for (const [id, applied] of Object.entries(raw.appliedCloudClears)) {
      if (isSafeObjectKey(id) && applied === true) appliedCloudClears[id] = true
    }
  }
  for (const runId of Object.keys(activeRuns)) {
    if (getOwn(appliedCloudClears, abandonActiveRunMarker(runId))) delete activeRuns[runId]
  }

  // Normalize runId conflicts by timestamp: a newer restoration can outrank an older
  // deletion tombstone, while settled runs always outrank active drafts.
  const runIdsWithDeletionOrRestore = new Set([...Object.keys(deletedRunIds), ...Object.keys(restoredRunIds)])
  for (const runId of runIdsWithDeletionOrRestore) {
    const deletedAt = getOwn(deletedRunIds, runId) ?? 0
    const restoredAt = getOwn(restoredRunIds, runId) ?? 0
    if (restoredAt <= deletedAt) {
      delete settledRuns[runId]
      delete activeRuns[runId]
    } else {
      // Restored history is settled-only; never let the marker revive an active draft.
      delete activeRuns[runId]
    }
  }
  for (const runId of Object.keys(settledRuns)) {
    if (Object.prototype.hasOwnProperty.call(activeRuns, runId)) {
      delete activeRuns[runId]
    }
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  if (isPlainObject(raw.questionNotes)) {
    for (const [key, val] of Object.entries(raw.questionNotes)) {
      if (
        isSafeObjectKey(key) &&
        isPlainObject(val) &&
        Number.isInteger(val.canonicalId) &&
        (val.canonicalId as number) > 0 &&
        key === String(val.canonicalId) &&
        typeof val.text === 'string' &&
        isNonNegativeNum(val.updatedAt)
      ) {
        questionNotes[key] = {
          canonicalId: val.canonicalId as number,
          text: val.text,
          updatedAt: val.updatedAt,
        }
      } else {
        droppedNotes += 1
      }
    }
  } else if (raw.questionNotes !== undefined) {
    droppedNotes += 1
  }

  const starredQuestions: Record<string, StarredQuestionRecord> = {}
  if (isPlainObject(raw.starredQuestions)) {
    for (const [key, val] of Object.entries(raw.starredQuestions)) {
      if (
        isSafeObjectKey(key) &&
        isPlainObject(val) &&
        Number.isInteger(val.canonicalId) &&
        (val.canonicalId as number) > 0 &&
        key === String(val.canonicalId) &&
        typeof val.starred === 'boolean' &&
        isNonNegativeNum(val.updatedAt)
      ) {
        starredQuestions[key] = {
          canonicalId: val.canonicalId as number,
          starred: val.starred,
          updatedAt: val.updatedAt,
        }
      } else {
        droppedStarred += 1
      }
    }
  } else if (raw.starredQuestions !== undefined) {
    droppedStarred += 1
  }

  let promptTemplate: SyncableProgress['promptTemplate']
  if (isPlainObject(raw.promptTemplate) && typeof raw.promptTemplate.text === 'string') {
    promptTemplate = {
      text: raw.promptTemplate.text,
      updatedAt: isNonNegativeNum(raw.promptTemplate.updatedAt) ? raw.promptTemplate.updatedAt : 0,
    }
  }

  return {
    progress: {
      schemaVersion: 1,
      updatedAt: isNonNegativeNum(raw.updatedAt) ? raw.updatedAt : Date.now(),
      activeRuns,
      settledRuns,
      deletedRunIds,
      ...(Object.keys(restoredRunIds).length > 0 ? { restoredRunIds } : {}),
      ...(Object.keys(appliedCloudClears).length > 0 ? { appliedCloudClears } : {}),
      questionNotes,
      ...(Object.keys(starredQuestions).length > 0 ? { starredQuestions } : {}),
      ...(promptTemplate ? { promptTemplate } : {}),
    },
    droppedActiveRuns,
    droppedSettledRuns,
    droppedNotes,
    droppedDeletedIds,
    droppedRestoredIds,
    droppedStarred,
  }
}

export function sanitizeImportedProgress(raw: unknown): SyncableProgress {
  return sanitizeProgressWithReport(raw).progress
}
