import type {
  ActiveRun,
  QuestionNoteRecord,
  SettledRun,
  StarredQuestionRecord,
  StarredTableRecord,
  SyncableProgress,
} from '../../types'
import { getAbandonedActiveAt, getOwn, isSafeObjectKey } from '../progressSanitize'
import { mergeSettledRun, settledRunImmutableKey } from './crdtRuns'
import { cloneActiveRun, cloneSettledRun, stableJson } from './fingerprint'
import { mergeProgress } from './mergeCore'
import { restoredDraftId } from './abandonRun'

export interface RestoreProgressReport {
  progress: SyncableProgress
  importedSettledCount: number
  restoredSettledCount: number
  skippedSettledCount: number
  importedActiveCount: number
  restoredActiveCount: number
  skippedActiveCount: number
  importedNoteCount: number
  restoredNoteCount: number
  skippedNoteCount: number
  importedStarredCount: number
  restoredStarredCount: number
  skippedStarredCount: number
}

/**
 * Explicit user backup restore. Tombstoned local runs are revived under fresh
 * run IDs (or carried restoration markers) so local deletion tombstones cannot
 * immediately suppress the recovered history again. Ordinary imports keep their
 * original timestamps and markers so they participate in CRDT merge normally
 * instead of masquerading as fresh edits from the importing device.
 */
export function restoreProgressFromBackup(
  current: SyncableProgress,
  imported: SyncableProgress,
  now = Date.now(),
): RestoreProgressReport {
  const effectiveNow = Math.max(2, Math.floor(Number.isFinite(now) ? now : Date.now()))
  const occupiedRunIds = new Set<string>([
    ...Object.keys(current.activeRuns),
    ...Object.keys(current.settledRuns),
    ...Object.keys(current.deletedRunIds),
    ...Object.keys(current.restoredRunIds ?? {}),
  ])
  let restoreSequence = 0
  const newRestoredId = (baseId: string) => {
    let candidate = restoredDraftId(baseId, effectiveNow)
    while (
      !isSafeObjectKey(candidate) ||
      occupiedRunIds.has(candidate) ||
      getAbandonedActiveAt(current.appliedCloudClears, candidate) > 0
    ) {
      restoreSequence += 1
      candidate = `${baseId}-restored-${effectiveNow}-${restoreSequence}`
    }
    occupiedRunIds.add(candidate)
    return candidate
  }

  const settledContent = new Map(
    Object.values(current.settledRuns).map((run) => [settledRunImmutableKey({ ...run, id: '' }), run]),
  )
  const settledRuns: Record<string, SettledRun> = {}
  const restoredRunIds: Record<string, number> = {}
  let importedSettledCount = 0
  let restoredSettledCount = 0
  let skippedSettledCount = 0
  for (const runId of Object.keys(imported.settledRuns).filter(isSafeObjectKey)) {
    const source = getOwn(imported.settledRuns, runId)
    if (!source) continue
    const contentKey = settledRunImmutableKey({ ...source, id: '' })
    const existing = settledContent.get(contentKey)
    const revival = getOwn(imported.restoredRunIds, runId)
    const validRevival = typeof revival === 'number' && Number.isFinite(revival) && revival > 0 ? revival : 0
    const localDeletedAt = getOwn(current.deletedRunIds, runId) ?? 0
    const revivesLocalDeletion =
      validRevival > 0 &&
      validRevival > localDeletedAt &&
      !getOwn(current.activeRuns, runId) &&
      !getOwn(current.settledRuns, runId) &&
      !getOwn(settledRuns, runId)
    if (validRevival > 0 && (existing?.id === runId || (!existing && revivesLocalDeletion))) {
      restoredRunIds[runId] = Math.max(getOwn(restoredRunIds, runId) ?? 0, validRevival)
    }
    if (existing) {
      const merged = mergeSettledRun(existing, { ...source, id: existing.id })
      if (stableJson(merged.items) === stableJson(existing.items)) {
        skippedSettledCount += 1
      } else {
        settledRuns[existing.id] = merged
        settledContent.set(contentKey, merged)
        const effectiveRestoreAt = Math.max(
          getOwn(current.restoredRunIds, existing.id) ?? 0,
          existing.id === runId ? validRevival : 0,
        )
        if (effectiveRestoreAt > 0) restoredRunIds[existing.id] = effectiveRestoreAt
        restoredSettledCount += 1
      }
      continue
    }
    const cloned = cloneSettledRun(source)
    if (occupiedRunIds.has(runId) && !revivesLocalDeletion) {
      cloned.id = newRestoredId(runId)
      restoredSettledCount += 1
    } else {
      occupiedRunIds.add(runId)
      importedSettledCount += 1
      // Ordinary imports stay marker-free. Only an explicit restoration marker
      // already present in the source archive is carried forward.
      if (validRevival > 0) {
        restoredRunIds[runId] = Math.max(getOwn(restoredRunIds, runId) ?? 0, validRevival)
      }
    }
    settledRuns[cloned.id] = cloned
    settledContent.set(contentKey, cloned)
  }

  const draftKey = (run: ActiveRun) => stableJson({ ...run, id: '', backupRestoreAt: undefined })
  const activeContent = new Set(Object.values(current.activeRuns).map(draftKey))
  const activeRuns: Record<string, ActiveRun> = {}
  let importedActiveCount = 0
  let restoredActiveCount = 0
  let skippedActiveCount = 0
  for (const runId of Object.keys(imported.activeRuns).filter(isSafeObjectKey)) {
    const source = getOwn(imported.activeRuns, runId)
    if (!source) continue
    const contentKey = draftKey(source)
    if (activeContent.has(contentKey)) {
      skippedActiveCount += 1
      continue
    }
    activeContent.add(contentKey)
    const cloned = cloneActiveRun(source)
    // Do not manufacture a fresh restore timestamp for the importing device.
    // Conflicting local IDs are moved to a fresh identity instead.
    delete cloned.backupRestoreAt
    const abandonedAt = getAbandonedActiveAt(current.appliedCloudClears, runId)
    if (occupiedRunIds.has(runId) || abandonedAt > 0) {
      cloned.id = newRestoredId(runId)
      restoredActiveCount += 1
    } else {
      occupiedRunIds.add(runId)
      importedActiveCount += 1
    }
    activeRuns[cloned.id] = cloned
  }

  const questionNotes: Record<string, QuestionNoteRecord> = {}
  let importedNoteCount = 0
  let restoredNoteCount = 0
  let skippedNoteCount = 0
  for (const key of Object.keys(imported.questionNotes).filter(isSafeObjectKey)) {
    const source = getOwn(imported.questionNotes, key)
    if (!source) continue
    if (!source.text.trim()) {
      skippedNoteCount += 1
      continue
    }
    const existing = getOwn(current.questionNotes, key)
    if (existing?.text.trim() === source.text.trim()) {
      skippedNoteCount += 1
      continue
    }
    if (!existing || !existing.text.trim() || existing.updatedAt < source.updatedAt) {
      importedNoteCount += 1
      restoredNoteCount += 1
      questionNotes[key] = {
        ...source,
        // Only beat an empty local note tombstone; otherwise keep the backup's
        // original timestamp so remote edits after import still win.
        updatedAt:
          existing && !existing.text.trim() && existing.updatedAt >= source.updatedAt
            ? Math.max(source.updatedAt, existing.updatedAt + 1, effectiveNow)
            : source.updatedAt,
      }
    } else {
      skippedNoteCount += 1
    }
  }

  const starredQuestions: Record<string, StarredQuestionRecord> = {}
  let importedStarredCount = 0
  let restoredStarredCount = 0
  let skippedStarredCount = 0
  for (const key of Object.keys(imported.starredQuestions ?? {}).filter(isSafeObjectKey)) {
    const source = getOwn(imported.starredQuestions, key)
    if (!source || !source.starred) {
      skippedStarredCount += 1
      continue
    }
    const existing = getOwn(current.starredQuestions, key)
    if (existing?.starred) {
      skippedStarredCount += 1
      continue
    }
    importedStarredCount += 1
    restoredStarredCount += 1
    starredQuestions[key] = {
      ...source,
      starred: true,
      updatedAt:
        existing && existing.updatedAt >= source.updatedAt
          ? Math.max(source.updatedAt, existing.updatedAt + 1, effectiveNow)
          : source.updatedAt,
    }
  }

  const starredTables: Record<string, StarredTableRecord> = {}
  for (const key of Object.keys(imported.starredTables ?? {}).filter(isSafeObjectKey)) {
    const source = getOwn(imported.starredTables, key)
    if (!source || !source.starred) {
      skippedStarredCount += 1
      continue
    }
    const existing = getOwn(current.starredTables, key)
    if (existing?.starred) {
      skippedStarredCount += 1
      continue
    }
    importedStarredCount += 1
    restoredStarredCount += 1
    starredTables[key] = {
      ...source,
      starred: true,
      updatedAt:
        existing && existing.updatedAt >= source.updatedAt
          ? Math.max(source.updatedAt, existing.updatedAt + 1, effectiveNow)
          : source.updatedAt,
    }
  }

  const revivedImport: SyncableProgress = {
    ...imported,
    ...(Object.keys(restoredRunIds).length > 0 ? { restoredRunIds } : { restoredRunIds: undefined }),
    appliedCloudClears: undefined,
    updatedAt: Math.max(current.updatedAt || 0, imported.updatedAt || 0),
    settledRuns,
    activeRuns,
    deletedRunIds: {},
    questionNotes,
    starredQuestions,
    starredTables,
  }
  const merged = mergeProgress(current, revivedImport)
  // Report what survived the merge, including when a legacy backup has conflicting markers.
  for (const id of Object.keys(activeRuns)) {
    if (getOwn(merged.activeRuns, id)) continue
    if (getOwn(imported.activeRuns, id)) importedActiveCount--
    else restoredActiveCount--
    skippedActiveCount++
  }
  return {
    progress: merged,
    importedSettledCount,
    restoredSettledCount,
    skippedSettledCount,
    importedActiveCount,
    restoredActiveCount,
    skippedActiveCount,
    importedNoteCount,
    restoredNoteCount,
    skippedNoteCount,
    importedStarredCount,
    restoredStarredCount,
    skippedStarredCount,
  }
}
