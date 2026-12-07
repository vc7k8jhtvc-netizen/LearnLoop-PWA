import type { ActiveRun, RubricHitState, SettledRun, SyncableProgress } from '../../types'

// Older clients preserve the operation map on round trips. Existing cloud clear IDs are JSON arrays.
export function abandonActiveRunMarker(runId: string): string {
  return `abandon-active:${runId}`
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const MAX_RUBRIC_KEYS = 64

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

export function isFiniteNum(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val)
}

export function isNonNegativeNum(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0
}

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

export function sanitizeRubricScores(raw: unknown): Record<string, RubricHitState> | null {
  if (!isPlainObject(raw)) return null
  const entries = Object.entries(raw)
  if (entries.length > MAX_RUBRIC_KEYS) return null
  const out: Record<string, RubricHitState> = {}
  for (const [k, v] of entries) {
    if (!isSafeObjectKey(k) || k.length > 64) return null
    if (v !== 0 && v !== 0.5 && v !== 1) return null
    out[k] = v
  }
  return out
}

export function hasSubjectiveProgressData(
  activeRuns: Record<string, ActiveRun>,
  settledRuns: Record<string, SettledRun>,
): boolean {
  for (const run of Object.values(activeRuns)) {
    for (const draft of Object.values(run.drafts)) {
      if (
        draft.textAnswer !== undefined ||
        draft.rubricScores !== undefined ||
        draft.manualScoreOverride !== undefined ||
        draft.gradingStatus !== undefined ||
        draft.selfGradedAt !== undefined ||
        draft.aiComment !== undefined
      ) {
        return true
      }
    }
  }
  for (const run of Object.values(settledRuns)) {
    if (run.pendingCount !== undefined && run.pendingCount > 0) return true
    for (const item of run.items) {
      if (
        item.questionType === 'short_answer' ||
        item.questionType === 'indefinite_choice' ||
        item.textAnswer !== undefined ||
        item.gradingStatus !== undefined ||
        item.rubricScores !== undefined ||
        item.manualScoreOverride !== undefined ||
        item.selfGradedAt !== undefined ||
        item.aiComment !== undefined
      ) {
        return true
      }
    }
  }
  return false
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
