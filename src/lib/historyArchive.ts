import type { QuestionNoteRecord, SettledRun, SyncableProgress } from '../types'
import {
  MAX_ENCRYPT_PLAINTEXT_BYTES,
  SYNC_PAYLOAD_WARN_BYTES,
  measureProgressPlaintextBytes,
  measureUtf8JsonBytes,
} from './crypto'
import { stableJson, cloneProgress, mergeProgress } from './merge'
import { getOwn, hasSubjectiveProgressData, isSafeObjectKey } from './progressSanitize'

import { HISTORY_ARCHIVE_FORMAT } from './historyArchiveFormat'
export { HISTORY_ARCHIVE_FORMAT }
export const HISTORY_RETENTION_RECOMMENDED_RUNS = 200

const MS_PER_DAY = 86_400_000

export type HistoryRetentionPolicy =
  { kind: 'keep_latest'; keepCount: number } | { kind: 'older_than_days'; maxAgeDays: number }

export type HistoryRetentionPresetId = 'keep_100' | 'keep_50' | 'keep_200' | 'days_180' | 'days_90'

export interface HistoryRetentionPreset {
  id: HistoryRetentionPresetId
  label: string
  policy: HistoryRetentionPolicy
}

export const HISTORY_RETENTION_PRESETS: readonly HistoryRetentionPreset[] = [
  { id: 'keep_100', label: '保留最近 100 轮', policy: { kind: 'keep_latest', keepCount: 100 } },
  { id: 'keep_50', label: '保留最近 50 轮', policy: { kind: 'keep_latest', keepCount: 50 } },
  { id: 'keep_200', label: '保留最近 200 轮', policy: { kind: 'keep_latest', keepCount: 200 } },
  { id: 'days_180', label: '归档 180 天前记录', policy: { kind: 'older_than_days', maxAgeDays: 180 } },
  { id: 'days_90', label: '归档 90 天前记录', policy: { kind: 'older_than_days', maxAgeDays: 90 } },
] as const

export interface ProgressStorageHealth {
  plaintextBytes: number
  settledRunsBytes: number
  settledRunCount: number
  deletedRunIdCount: number
  usageRatio: number
  status: 'healthy' | 'warning' | 'over_limit'
}

export interface HistoryArchivePreview {
  archiveRunIds: string[]
  archivedRunCount: number
  keptRunCount: number
  estimatedSavedBytes: number
  resultingPlaintextBytes: number
}

export interface HistoryArchiveSnapshot {
  format: typeof HISTORY_ARCHIVE_FORMAT
  exportedAt: string
  policy: HistoryRetentionPolicy
  archivedRunCount: number
  progress: SyncableProgress
}

export interface BuildHistoryArchiveResult {
  archive: HistoryArchiveSnapshot
  archiveJson: string
  prunedProgress: SyncableProgress
  archivedRunIds: string[]
  runFingerprints: Record<string, string>
  keptRunCount: number
  savedBytes: number
}

export interface RestoreHistoryArchiveResult {
  progress: SyncableProgress
  restoredRunIds: string[]
  restoredCount: number
  restoredAt: number
}

/**
 * Summarizes current sync payload size, settled run count, and threshold status
 * so users can archive early rounds before approaching sync limits.
 */
export function inspectProgressStorageHealth(progress: SyncableProgress): ProgressStorageHealth {
  const plaintextBytes = measureProgressPlaintextBytes(progress)
  const settledRunsBytes = measureUtf8JsonBytes(progress.settledRuns || {})
  const settledRunCount = Object.keys(progress.settledRuns || {}).length
  const deletedRunIdCount = Object.keys(progress.deletedRunIds || {}).length
  const usageRatio = plaintextBytes / MAX_ENCRYPT_PLAINTEXT_BYTES
  const status: ProgressStorageHealth['status'] =
    plaintextBytes > MAX_ENCRYPT_PLAINTEXT_BYTES
      ? 'over_limit'
      : plaintextBytes >= SYNC_PAYLOAD_WARN_BYTES || settledRunCount > HISTORY_RETENTION_RECOMMENDED_RUNS
        ? 'warning'
        : 'healthy'

  return {
    plaintextBytes,
    settledRunsBytes,
    settledRunCount,
    deletedRunIdCount,
    usageRatio,
    status,
  }
}

/**
 * Selects settled runs eligible for archiving in deterministic oldest-first order.
 */
export function selectRunsToArchive(
  progress: SyncableProgress,
  policy: HistoryRetentionPolicy,
  now = Date.now(),
): SettledRun[] {
  const effectiveNow = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  const runs: SettledRun[] = []
  for (const runId of Object.keys(progress.settledRuns || {})) {
    if (!isSafeObjectKey(runId)) continue
    const run = getOwn(progress.settledRuns, runId)
    if (run) runs.push(run)
  }

  runs.sort((a, b) => {
    if (a.settledAt !== b.settledAt) return a.settledAt - b.settledAt
    if (a.id === b.id) return 0
    return a.id < b.id ? -1 : 1
  })

  if (policy.kind === 'keep_latest') {
    const keepCount = Math.max(0, Math.floor(policy.keepCount))
    const pruneCount = Math.max(0, runs.length - keepCount)
    return runs.slice(0, pruneCount)
  }

  const maxAgeDays = Math.max(1, Math.floor(policy.maxAgeDays))
  const cutoff = effectiveNow - maxAgeDays * MS_PER_DAY
  return runs.filter((run) => run.settledAt < cutoff)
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
 * Previews how many runs will be archived and how many plaintext bytes will be freed.
 */
export function previewSettledRunArchive(
  progress: SyncableProgress,
  policy: HistoryRetentionPolicy,
  now = Date.now(),
): HistoryArchivePreview {
  const selected = selectRunsToArchive(progress, policy, now)
  const archiveRunIds = selected.map((r) => r.id)
  const beforeBytes = measureProgressPlaintextBytes(progress)
  if (archiveRunIds.length === 0) {
    return {
      archiveRunIds: [],
      archivedRunCount: 0,
      keptRunCount: Object.keys(progress.settledRuns || {}).length,
      estimatedSavedBytes: 0,
      resultingPlaintextBytes: beforeBytes,
    }
  }

  const pruned = pruneSettledRuns(progress, archiveRunIds, now).progress
  const resultingPlaintextBytes = measureProgressPlaintextBytes(pruned)
  return {
    archiveRunIds,
    archivedRunCount: archiveRunIds.length,
    keptRunCount: Object.keys(pruned.settledRuns).length,
    estimatedSavedBytes: Math.max(0, beforeBytes - resultingPlaintextBytes),
    resultingPlaintextBytes,
  }
}

/**
 * Builds a re-importable JSON archive of older settled runs (plus their referenced notes)
 * alongside the tombstone-pruned progress snapshot.
 */
export function buildSettledRunArchive(
  progress: SyncableProgress,
  policy: HistoryRetentionPolicy,
  now = Date.now(),
): BuildHistoryArchiveResult {
  const effectiveNow = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  const selected = selectRunsToArchive(progress, policy, effectiveNow)
  const archiveRunIds = selected.map((r) => r.id)

  const archivedRunsRecord: Record<string, SettledRun> = {}
  const referencedCanonicalKeys = new Set<string>()
  let maxArchivedUpdatedAt = effectiveNow

  // Clone via a minimal SyncableProgress so cloneProgress performs full deep cloning of items
  const clonedSource = cloneProgress({
    schemaVersion: 1,
    updatedAt: progress.updatedAt,
    activeRuns: {},
    settledRuns: Object.fromEntries(selected.map((run) => [run.id, run])),
    deletedRunIds: {},
    questionNotes: {},
  })

  for (const run of selected) {
    const clonedRun = getOwn(clonedSource.settledRuns, run.id)
    if (!clonedRun) continue
    archivedRunsRecord[run.id] = clonedRun
    if (Number.isFinite(clonedRun.updatedAt) && clonedRun.updatedAt > maxArchivedUpdatedAt) {
      maxArchivedUpdatedAt = clonedRun.updatedAt
    }
    for (const item of clonedRun.items) {
      referencedCanonicalKeys.add(String(item.canonicalId))
    }
  }

  const referencedNotes: Record<string, QuestionNoteRecord> = {}
  for (const key of referencedCanonicalKeys) {
    if (!isSafeObjectKey(key)) continue
    const note = getOwn(progress.questionNotes, key)
    if (note) {
      referencedNotes[key] = { ...note }
    }
  }

  const archiveProgress: SyncableProgress = {
    schemaVersion: hasSubjectiveProgressData({}, archivedRunsRecord) ? 2 : 1,
    updatedAt: maxArchivedUpdatedAt,
    activeRuns: {},
    settledRuns: archivedRunsRecord,
    deletedRunIds: {},
    questionNotes: referencedNotes,
  }

  const archive: HistoryArchiveSnapshot = {
    format: HISTORY_ARCHIVE_FORMAT,
    exportedAt: new Date(effectiveNow).toISOString(),
    policy,
    archivedRunCount: archiveRunIds.length,
    progress: archiveProgress,
  }

  const beforeBytes = measureProgressPlaintextBytes(progress)
  const pruned = pruneSettledRuns(progress, archiveRunIds, effectiveNow)
  const afterBytes = archiveRunIds.length > 0 ? measureProgressPlaintextBytes(pruned.progress) : beforeBytes

  return {
    archive,
    archiveJson: JSON.stringify(archive, null, 2) + '\n',
    prunedProgress: pruned.progress,
    archivedRunIds: archiveRunIds,
    runFingerprints: Object.fromEntries(selected.map((run) => [run.id, stableJson(run)])),
    keptRunCount: Object.keys(pruned.progress.settledRuns).length,
    savedBytes: Math.max(0, beforeBytes - afterBytes),
  }
}

/**
 * Explicitly restores an exported history archive without weakening deletion tombstones.
 * Each restored run gets a fresh restoration timestamp so stale cloud tombstones cannot
 * suppress it, while later deletions can still win through the same LWW comparison.
 */
export function restoreHistoryArchive(
  current: SyncableProgress,
  archived: SyncableProgress,
  now = Date.now(),
): RestoreHistoryArchiveResult {
  const restoredRunIds = Object.keys(archived.settledRuns || {})
    .filter(isSafeObjectKey)
    .sort()
  if (restoredRunIds.length === 0) {
    return {
      progress: current,
      restoredRunIds: [],
      restoredCount: 0,
      restoredAt: 0,
    }
  }

  let restoredAt = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  for (const runId of restoredRunIds) {
    const run = getOwn(archived.settledRuns, runId)
    const currentDeletedAt = getOwn(current.deletedRunIds, runId) ?? 0
    const archivedDeletedAt = getOwn(archived.deletedRunIds, runId) ?? 0
    const archivedRestoredAt = getOwn(archived.restoredRunIds, runId) ?? 0
    restoredAt = Math.max(
      restoredAt,
      currentDeletedAt + 1,
      archivedDeletedAt + 1,
      archivedRestoredAt + 1,
      (run && Number.isFinite(run.updatedAt) ? run.updatedAt : 0) + 1,
    )
  }

  const clonedArchived = cloneProgress(archived)
  const restorationMarkers: Record<string, number> = {}
  for (const runId of restoredRunIds) {
    restorationMarkers[runId] = restoredAt
  }
  const restorationSnapshot: SyncableProgress = {
    schemaVersion: hasSubjectiveProgressData({}, clonedArchived.settledRuns) ? 2 : 1,
    updatedAt: Math.max(clonedArchived.updatedAt || 0, restoredAt),
    activeRuns: {},
    settledRuns: clonedArchived.settledRuns,
    deletedRunIds: {},
    restoredRunIds: restorationMarkers,
    questionNotes: clonedArchived.questionNotes,
  }

  const merged = mergeProgress(current, restorationSnapshot)
  return {
    progress: {
      ...merged,
      updatedAt: Math.max(merged.updatedAt || 0, restoredAt),
    },
    restoredRunIds,
    restoredCount: restoredRunIds.length,
    restoredAt,
  }
}
