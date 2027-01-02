import type { ActiveRun, RubricHitState, SettledRun, SyncableProgress } from '../../types'

// Older clients preserve the operation map on round trips. Existing cloud clear IDs are JSON arrays.
export function abandonActiveRunMarker(runId: string): string {
  return `abandon-active:${runId}`
}

const ABANDON_ACTIVE_AT_PREFIX = 'abandon-active-at:'

export function abandonActiveRunAtMarker(runId: string, at: number): string {
  return `${ABANDON_ACTIVE_AT_PREFIX}${runId}:${at}`
}

export function parseAbandonedActiveAtMarker(key: string): { runId: string; at: number } | null {
  if (!key.startsWith(ABANDON_ACTIVE_AT_PREFIX)) return null
  const rest = key.slice(ABANDON_ACTIVE_AT_PREFIX.length)
  const sep = rest.lastIndexOf(':')
  if (sep <= 0) return null
  const runId = rest.slice(0, sep)
  const tsStr = rest.slice(sep + 1)
  if (!isSafeObjectKey(runId) || !/^[1-9]\d*$/.test(tsStr)) return null
  const at = Number(tsStr)
  if (!Number.isSafeInteger(at) || !isValidBeijingTimestamp(at)) return null
  return { runId, at }
}

export function getAbandonedActiveAt(
  appliedCloudClears: Record<string, true> | undefined | null,
  runId: string,
): number {
  if (!appliedCloudClears || !isSafeObjectKey(runId)) return 0
  let maxAt = getOwn(appliedCloudClears, abandonActiveRunMarker(runId)) === true ? 1 : 0
  for (const [key, val] of Object.entries(appliedCloudClears)) {
    if (val !== true) continue
    const parsed = parseAbandonedActiveAtMarker(key)
    if (parsed && parsed.runId === runId && parsed.at > maxAt) {
      maxAt = parsed.at
    }
  }
  return maxAt
}

export function compactAppliedCloudClears(raw: Record<string, true> | undefined | null): Record<string, true> {
  if (!raw) return {}
  const staticKeys: string[] = []
  const maxAtByRun = new Map<string, number>()
  for (const [key, val] of Object.entries(raw)) {
    if (val !== true || !isSafeObjectKey(key)) continue
    if (key.startsWith(ABANDON_ACTIVE_AT_PREFIX)) {
      const parsed = parseAbandonedActiveAtMarker(key)
      if (!parsed) continue
      const prev = maxAtByRun.get(parsed.runId) ?? 0
      if (parsed.at > prev) maxAtByRun.set(parsed.runId, parsed.at)
    } else {
      staticKeys.push(key)
    }
  }
  const allKeys = [
    ...staticKeys,
    ...Array.from(maxAtByRun.entries(), ([runId, at]) => abandonActiveRunAtMarker(runId, at)),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const out: Record<string, true> = {}
  for (const key of allKeys) out[key] = true
  return out
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const MAX_RUBRIC_KEYS = 64
export const MAX_OTHER_ANSWERS = 32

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

const RESERVED_SUBJECT_NAMES = new Set([...Object.getOwnPropertyNames(Object.prototype), ...FORBIDDEN_OBJECT_KEYS])

/** Subject codes index plain pack maps; reject paths and Object.prototype method names. */
export function isSafeSubjectCode(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 64 &&
    /^[A-Za-z0-9_-]+$/.test(value) &&
    !RESERVED_SUBJECT_NAMES.has(value)
  )
}

export function getOwn<T>(rec: Readonly<Record<string, T>> | undefined | null, key: string): T | undefined {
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
