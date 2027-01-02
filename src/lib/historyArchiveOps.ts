import type { QuestionNoteRecord, SettledRun, SyncableProgress } from '../types'
import { cloneProgress, mergeProgress, stableJson } from './merge'
import { mergeSettledRun } from './merge/crdtRuns'
import { getOwn, hasSubjectiveProgressData, isSafeObjectKey } from './progressSanitize'

export interface RestoreHistoryArchiveResult {
  progress: SyncableProgress
  restoredRunIds: string[]
  restoredNoteCount: number
  restoredCount: number
  restoredAt: number
}

/**
 * Removes archived settled runs and records deletion tombstones so cloud sync
 * propagates the slimming across devices without resurrecting pruned history.
 */
export function pruneSettledRuns(
  progress: SyncableProgress,
  runIds: readonly string[],
  now = Date.now(),
  expectedFingerprints?: Readonly<Record<string, string>>,
): { progress: SyncableProgress; prunedCount: number } {
  const targetIds = new Set(runIds.filter(isSafeObjectKey))
  if (targetIds.size === 0) {
    return { progress, prunedCount: 0 }
  }

  const effectiveNow = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  const next = cloneProgress(progress)
  let prunedCount = 0

  for (const runId of targetIds) {
    const run = getOwn(next.settledRuns, runId)
    if (!run || (expectedFingerprints && expectedFingerprints[runId] !== stableJson(run))) continue
    delete next.settledRuns[runId]
    const existingTombstone = getOwn(next.deletedRunIds, runId) ?? 0
    const existingRestore = getOwn(next.restoredRunIds, runId) ?? 0
    if (next.restoredRunIds) {
      delete next.restoredRunIds[runId]
      if (Object.keys(next.restoredRunIds).length === 0) delete next.restoredRunIds
    }
    next.deletedRunIds[runId] = Math.max(
      existingTombstone,
      existingRestore + 1,
      effectiveNow,
      (Number.isFinite(run.updatedAt) ? run.updatedAt : 0) + 1,
    )
    prunedCount += 1
  }

  if (prunedCount === 0) {
    return { progress, prunedCount: 0 }
  }

  next.updatedAt = Math.max(next.updatedAt || 0, effectiveNow)
  return { progress: next, prunedCount }
}

/**
 * Explicitly restores an exported history archive without weakening deletion tombstones.
 * Tombstoned or missing runs receive a fresh restoration timestamp so stale cloud
 * tombstones cannot suppress them, while already-live runs are merged field-wise
 * without overwriting local edits or minting a higher restoration marker.
 */
export function restoreHistoryArchive(
  current: SyncableProgress,
  archived: SyncableProgress,
  now = Date.now(),
): RestoreHistoryArchiveResult {
  const candidateIds = Object.keys(archived.settledRuns || {})
    .filter(isSafeObjectKey)
    .sort()
  const revivedIds: string[] = []
  const liveMergeIds: string[] = []
  for (const runId of candidateIds) {
    const archivedRun = getOwn(archived.settledRuns, runId)
    if (!archivedRun) continue
    const existing = getOwn(current.settledRuns, runId)
    if (!existing) {
      revivedIds.push(runId)
      continue
    }
    const currentDeletedAt = getOwn(current.deletedRunIds, runId) ?? 0
    const currentRestoredAt = getOwn(current.restoredRunIds, runId) ?? 0
    if (currentDeletedAt > currentRestoredAt) {
      revivedIds.push(runId)
      continue
    }
    const mergedRun = mergeSettledRun(existing, archivedRun)
    if (stableJson(mergedRun.items) !== stableJson(existing.items)) {
      liveMergeIds.push(runId)
    }
  }

  const restoredRunIds = [...revivedIds, ...liveMergeIds].sort()
  const clonedArchived = cloneProgress(archived)
  const restoredNotes: Record<string, QuestionNoteRecord> = {}
  for (const key of Object.keys(clonedArchived.questionNotes || {}).filter(isSafeObjectKey)) {
    const source = getOwn(clonedArchived.questionNotes, key)
    if (!source || !source.text.trim()) continue
    const existing = getOwn(current.questionNotes, key)
    if (!existing) {
      restoredNotes[key] = { ...source }
    } else if (!existing.text.trim()) {
      // The note was cleared after the archive was exported: lift the archived
      // note just above the current clearing tombstone so LWW restores it.
      restoredNotes[key] = {
        ...source,
        updatedAt: Math.max(source.updatedAt, existing.updatedAt + 1),
      }
    } else if (source.updatedAt > existing.updatedAt) {
      // Keep a newer non-empty local note untouched; only older archived notes lose.
      restoredNotes[key] = { ...source }
    }
  }
  const restoredNoteCount = Object.keys(restoredNotes).length
  if (restoredRunIds.length === 0 && restoredNoteCount === 0) {
    return {
      progress: current,
      restoredRunIds: [],
      restoredNoteCount: 0,
      restoredCount: 0,
      restoredAt: 0,
    }
  }

  const effectiveNow = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  const restorationMarkers: Record<string, number> = {}
  const settledToRestore: Record<string, SettledRun> = {}
  for (const runId of revivedIds) {
    const run = getOwn(clonedArchived.settledRuns, runId)
    const currentDeletedAt = getOwn(current.deletedRunIds, runId) ?? 0
    const currentRestoredAt = getOwn(current.restoredRunIds, runId) ?? 0
    const archivedDeletedAt = getOwn(archived.deletedRunIds, runId) ?? 0
    const archivedRestoredAt = getOwn(archived.restoredRunIds, runId) ?? 0
    // Only locally tombstoned runs need a restoration marker to outrank the
    // deletion. Plain missing runs join the merge with their original
    // timestamps so other devices' newer edits are not overwritten.
    if (currentDeletedAt > 0) {
      restorationMarkers[runId] = Math.max(
        currentDeletedAt + 1,
        currentRestoredAt + 1,
        archivedDeletedAt + 1,
        archivedRestoredAt + 1,
        (run && Number.isFinite(run.updatedAt) ? run.updatedAt : 0) + 1,
      )
    }
    if (run) settledToRestore[runId] = run
  }
  for (const runId of liveMergeIds) {
    const existing = getOwn(current.settledRuns, runId)
    const archivedRun = getOwn(clonedArchived.settledRuns, runId)
    if (!existing || !archivedRun) continue
    settledToRestore[runId] = mergeSettledRun(existing, archivedRun)
    const currentRestoredAt = getOwn(current.restoredRunIds, runId) ?? 0
    if (currentRestoredAt > 0) restorationMarkers[runId] = currentRestoredAt
  }
  const restorationSnapshot: SyncableProgress = {
    schemaVersion: hasSubjectiveProgressData({}, settledToRestore) ? 2 : 1,
    updatedAt: Math.max(
      clonedArchived.updatedAt || 0,
      ...Object.values(restorationMarkers),
      ...Object.values(restoredNotes).map((note) => note.updatedAt),
    ),
    activeRuns: {},
    settledRuns: settledToRestore,
    deletedRunIds: {},
    ...(Object.keys(restorationMarkers).length > 0 ? { restoredRunIds: restorationMarkers } : {}),
    questionNotes: restoredNotes,
  }

  const merged = mergeProgress(current, restorationSnapshot)
  return {
    progress: merged,
    restoredRunIds,
    restoredNoteCount,
    restoredCount: restoredRunIds.length + restoredNoteCount,
    restoredAt: effectiveNow,
  }
}
