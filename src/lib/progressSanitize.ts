import type {
  ActiveRun,
  QuestionNoteRecord,
  SettledRun,
  StarredQuestionRecord,
  StarredTableRecord,
  SyncableProgress,
} from '../types'
import {
  MAX_OTHER_ANSWERS,
  abandonActiveRunAtMarker,
  abandonActiveRunMarker,
  compactAppliedCloudClears,
  createEmptyProgress,
  getAbandonedActiveAt,
  getOwn,
  hasSubjectiveProgressData,
  isFiniteNum,
  isNonNegativeNum,
  isPlainObject,
  isPositiveIntArray,
  isSafeObjectKey,
  isStringArray,
  isValidBeijingTimestamp,
  parseAbandonedActiveAtMarker,
  sanitizeOptionIds,
  sanitizeRubricScores,
} from './sanitize/primitives'
import { validateActiveRun, validateSettledRun } from './sanitize/validateRuns'

export {
  MAX_OTHER_ANSWERS,
  abandonActiveRunAtMarker,
  abandonActiveRunMarker,
  compactAppliedCloudClears,
  createEmptyProgress,
  getAbandonedActiveAt,
  getOwn,
  hasSubjectiveProgressData,
  isFiniteNum,
  isNonNegativeNum,
  isPlainObject,
  isPositiveIntArray,
  isSafeObjectKey,
  isStringArray,
  isValidBeijingTimestamp,
  parseAbandonedActiveAtMarker,
  sanitizeOptionIds,
  sanitizeRubricScores,
}

export interface DroppedRunSnapshot {
  kind: 'active' | 'settled'
  runId: string
  raw: unknown
}

export interface SanitizeReport {
  progress: SyncableProgress
  droppedActiveRuns: number
  droppedSettledRuns: number
  droppedNotes: number
  droppedDeletedIds: number
  droppedRestoredIds: number
  droppedStarred: number
  droppedMeta: number
  /** Original run payloads dropped during sanitization, preserved for local recovery. */
  droppedRunSnapshots?: DroppedRunSnapshot[]
}

const MAX_STARRED_TABLES = 5_000
const MAX_STARRED_TABLE_ID_LEN = 160

/**
 * Deeply validates imported or stored SyncableProgress snapshots (schemaVersion 1 & 2),
 * quarantining malformed runs/notes instead of letting corrupt entries crash the UI.
 */
export function sanitizeProgressWithReport(raw: unknown): SanitizeReport {
  if (!isPlainObject(raw)) {
    throw new Error('导入文件格式无效：不是 JSON 对象')
  }
  if (raw.schemaVersion !== 1 && raw.schemaVersion !== 2) {
    throw new Error(`不支持的备份版本：${String(raw.schemaVersion ?? '未知')}`)
  }

  let droppedActiveRuns = 0
  let droppedSettledRuns = 0
  let droppedNotes = 0
  let droppedDeletedIds = 0
  let droppedRestoredIds = 0
  let droppedStarred = 0
  let droppedMeta = 0
  const droppedRunSnapshots: DroppedRunSnapshot[] = []

  const activeRuns: Record<string, ActiveRun> = {}
  if (isPlainObject(raw.activeRuns)) {
    for (const [key, val] of Object.entries(raw.activeRuns)) {
      const clean = isSafeObjectKey(key) ? validateActiveRun(key, val) : null
      if (clean) activeRuns[key] = clean
      else {
        droppedActiveRuns += 1
        droppedRunSnapshots.push({ kind: 'active', runId: key, raw: val })
      }
    }
  } else if (raw.activeRuns !== undefined) {
    droppedActiveRuns += 1
  }

  const settledRuns: Record<string, SettledRun> = {}
  if (isPlainObject(raw.settledRuns)) {
    for (const [key, val] of Object.entries(raw.settledRuns)) {
      const clean = isSafeObjectKey(key) ? validateSettledRun(key, val) : null
      if (clean) settledRuns[key] = clean
      else {
        droppedSettledRuns += 1
        droppedRunSnapshots.push({ kind: 'settled', runId: key, raw: val })
      }
    }
  } else if (raw.settledRuns !== undefined) {
    droppedSettledRuns += 1
  }

  const deletedRunIds: Record<string, number> = {}
  if (isPlainObject(raw.deletedRunIds)) {
    for (const [key, val] of Object.entries(raw.deletedRunIds)) {
      if (isSafeObjectKey(key) && isValidBeijingTimestamp(val) && val > 0) {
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
      if (isSafeObjectKey(key) && isValidBeijingTimestamp(val) && val > 0) {
        restoredRunIds[key] = val
      } else {
        droppedRestoredIds += 1
      }
    }
  } else if (raw.restoredRunIds !== undefined) {
    droppedRestoredIds += 1
  }

  const rawAppliedCloudClears: Record<string, true> = {}
  if (isPlainObject(raw.appliedCloudClears)) {
    for (const [id, applied] of Object.entries(raw.appliedCloudClears)) {
      if (
        isSafeObjectKey(id) &&
        applied === true &&
        (!id.startsWith('abandon-active-at:') || parseAbandonedActiveAtMarker(id) !== null)
      ) {
        rawAppliedCloudClears[id] = true
      } else {
        droppedMeta += 1
      }
    }
  } else if (raw.appliedCloudClears !== undefined) {
    droppedMeta += 1
  }
  const appliedCloudClears = compactAppliedCloudClears(rawAppliedCloudClears)
  for (const runId of Object.keys(activeRuns)) {
    const abandonedAt = getAbandonedActiveAt(appliedCloudClears, runId)
    const activeRestoredAt = activeRuns[runId]?.backupRestoreAt ?? 0
    if (abandonedAt > 0 && abandonedAt >= activeRestoredAt) delete activeRuns[runId]
  }

  // Normalize runId conflicts by timestamp: a newer restoration can outrank an older
  // deletion tombstone, while settled runs always outrank active drafts.
  const runIdsWithDeletionOrRestore = new Set([...Object.keys(deletedRunIds), ...Object.keys(restoredRunIds)])
  for (const runId of runIdsWithDeletionOrRestore) {
    const deletedAt = getOwn(deletedRunIds, runId) ?? 0
    const restoredAt = getOwn(restoredRunIds, runId) ?? 0
    if (deletedAt > 0 && restoredAt <= deletedAt) {
      delete settledRuns[runId]
      delete activeRuns[runId]
    } else if (restoredAt > 0) {
      // Restored history is settled-only; never let the marker revive an active draft.
      delete activeRuns[runId]
    }
  }
  for (const runId of Object.keys(settledRuns)) {
    if (Object.prototype.hasOwnProperty.call(activeRuns, runId)) {
      delete activeRuns[runId]
    }
  }
  // Restoration markers only carry meaning alongside the settled content they restored.
  // Orphan markers (after a later deletion or from damaged imports) would otherwise make
  // binary merges order-dependent.
  for (const runId of Object.keys(restoredRunIds)) {
    if (!Object.prototype.hasOwnProperty.call(settledRuns, runId)) {
      delete restoredRunIds[runId]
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
        isValidBeijingTimestamp(val.updatedAt)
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
        isValidBeijingTimestamp(val.updatedAt)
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

  const starredTables: Record<string, StarredTableRecord> = {}
  if (isPlainObject(raw.starredTables)) {
    const validTableEntries: Array<{ key: string; record: StarredTableRecord }> = []
    for (const [key, val] of Object.entries(raw.starredTables)) {
      if (
        isSafeObjectKey(key) &&
        isPlainObject(val) &&
        typeof val.tableId === 'string' &&
        val.tableId === key &&
        val.tableId.trim() === key &&
        key.length > 0 &&
        key.length <= MAX_STARRED_TABLE_ID_LEN &&
        typeof val.starred === 'boolean' &&
        isValidBeijingTimestamp(val.updatedAt)
      ) {
        validTableEntries.push({
          key,
          record: {
            tableId: key,
            starred: val.starred,
            updatedAt: val.updatedAt,
          },
        })
      } else {
        droppedStarred += 1
      }
    }
    if (validTableEntries.length > MAX_STARRED_TABLES) {
      validTableEntries.sort(
        (a, b) => b.record.updatedAt - a.record.updatedAt || (b.key < a.key ? -1 : b.key > a.key ? 1 : 0),
      )
      droppedStarred += validTableEntries.length - MAX_STARRED_TABLES
      validTableEntries.length = MAX_STARRED_TABLES
    }
    for (const { key, record } of validTableEntries) {
      starredTables[key] = record
    }
  } else if (raw.starredTables !== undefined) {
    droppedStarred += 1
  }

  let promptTemplate: SyncableProgress['promptTemplate']
  if (isPlainObject(raw.promptTemplate) && typeof raw.promptTemplate.text === 'string') {
    promptTemplate = {
      text: raw.promptTemplate.text,
      updatedAt: isValidBeijingTimestamp(raw.promptTemplate.updatedAt) ? raw.promptTemplate.updatedAt : 0,
    }
  } else if (raw.promptTemplate !== undefined) {
    droppedMeta += 1
  }

  const schemaVersion: 1 | 2 = raw.schemaVersion === 2 || hasSubjectiveProgressData(activeRuns, settledRuns) ? 2 : 1

  return {
    progress: {
      schemaVersion,
      updatedAt: isValidBeijingTimestamp(raw.updatedAt) ? raw.updatedAt : Date.now(),
      activeRuns,
      settledRuns,
      deletedRunIds,
      ...(Object.keys(restoredRunIds).length > 0 ? { restoredRunIds } : {}),
      ...(Object.keys(appliedCloudClears).length > 0 ? { appliedCloudClears } : {}),
      questionNotes,
      ...(Object.keys(starredQuestions).length > 0 ? { starredQuestions } : {}),
      ...(Object.keys(starredTables).length > 0 ? { starredTables } : {}),
      ...(promptTemplate ? { promptTemplate } : {}),
    },
    droppedActiveRuns,
    droppedSettledRuns,
    droppedNotes,
    droppedDeletedIds,
    droppedRestoredIds,
    droppedStarred,
    droppedMeta,
    ...(droppedRunSnapshots.length > 0 ? { droppedRunSnapshots } : {}),
  }
}

export function countDroppedSanitizeEntries(
  report: Pick<
    SanitizeReport,
    | 'droppedActiveRuns'
    | 'droppedSettledRuns'
    | 'droppedNotes'
    | 'droppedDeletedIds'
    | 'droppedRestoredIds'
    | 'droppedStarred'
  > &
    Partial<Pick<SanitizeReport, 'droppedMeta'>>,
): number {
  return (
    report.droppedActiveRuns +
    report.droppedSettledRuns +
    report.droppedNotes +
    report.droppedDeletedIds +
    report.droppedRestoredIds +
    report.droppedStarred +
    (report.droppedMeta ?? 0)
  )
}

export function sanitizeImportedProgress(raw: unknown): SyncableProgress {
  return sanitizeProgressWithReport(raw).progress
}
