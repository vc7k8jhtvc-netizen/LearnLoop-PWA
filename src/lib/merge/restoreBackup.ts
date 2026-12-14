import type {
  ActiveRun,
  QuestionNoteRecord,
  SettledRun,
  StarredQuestionRecord,
  StarredTableRecord,
  SyncableProgress,
} from '../../types'
import { getOwn, isSafeObjectKey } from '../progressSanitize'
import { mergeSettledRun, settledRunImmutableKey } from './crdtRuns'
import { cloneActiveRun, cloneSettledRun, stableJson } from './fingerprint'
import { mergeProgress } from './mergeCore'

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
 * Explicit user backup restore. Unlike cloud CRDT merge, this intentionally revives
 * tombstoned records while assigning fresh run IDs so the old deletion tombstones
 * cannot immediately suppress the recovered history again.
 */
export function restoreProgressFromBackup(
  current: SyncableProgress,
  imported: SyncableProgress,
  now = Date.now(),
): RestoreProgressReport {
  const effectiveNow = Math.max(1, Math.floor(Number.isFinite(now) ? now : Date.now()))
  const occupiedRunIds = new Set<string>([
    ...Object.keys(current.activeRuns),
    ...Object.keys(current.settledRuns),
    ...Object.keys(current.deletedRunIds),
  ])
  let restoreSequence = 0
  const newRestoredId = (baseId: string) => {
    let candidate = `${baseId}-restored-${effectiveNow}`
    while (!isSafeObjectKey(candidate) || occupiedRunIds.has(candidate)) {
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
  let importedSettledCount = 0
  let restoredSettledCount = 0
  let skippedSettledCount = 0
  for (const runId of Object.keys(imported.settledRuns).filter(isSafeObjectKey)) {
    const source = getOwn(imported.settledRuns, runId)
    if (!source) continue
    const contentKey = settledRunImmutableKey({ ...source, id: '' })
    const existing = settledContent.get(contentKey)
    if (existing) {
      const merged = mergeSettledRun(existing, { ...source, id: existing.id })
      if (stableJson(merged.items) === stableJson(existing.items)) {
        skippedSettledCount += 1
      } else {
        settledRuns[existing.id] = merged
        settledContent.set(contentKey, merged)
        restoredSettledCount += 1
      }
      continue
    }
    const cloned = cloneSettledRun(source)
    if (occupiedRunIds.has(runId)) {
      cloned.id = newRestoredId(runId)
      restoredSettledCount += 1
    } else {
      occupiedRunIds.add(runId)
      importedSettledCount += 1
    }
    settledRuns[cloned.id] = cloned
    settledContent.set(contentKey, cloned)
  }

  const activeContent = new Set(Object.values(current.activeRuns).map((run) => stableJson({ ...run, id: '' })))
  const activeRuns: Record<string, ActiveRun> = {}
  let importedActiveCount = 0
  let restoredActiveCount = 0
  let skippedActiveCount = 0
  for (const runId of Object.keys(imported.activeRuns).filter(isSafeObjectKey)) {
    const source = getOwn(imported.activeRuns, runId)
    if (!source) continue
    const contentKey = stableJson({ ...source, id: '' })
    if (activeContent.has(contentKey)) {
      skippedActiveCount += 1
      continue
    }
    activeContent.add(contentKey)
    const cloned = cloneActiveRun(source)
    if (occupiedRunIds.has(runId)) {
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
        updatedAt: Math.max(source.updatedAt, existing?.updatedAt ?? 0, effectiveNow),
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
      updatedAt: Math.max(source.updatedAt, existing?.updatedAt ?? 0, effectiveNow),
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
      updatedAt: Math.max(source.updatedAt, existing?.updatedAt ?? 0, effectiveNow),
    }
  }

  const revivedImport: SyncableProgress = {
    ...imported,
    restoredRunIds: undefined,
    appliedCloudClears: undefined,
    updatedAt: effectiveNow,
    settledRuns,
    activeRuns,
    deletedRunIds: {},
    questionNotes,
    starredQuestions,
    starredTables,
  }
  const merged = mergeProgress(current, revivedImport)
  return {
    progress: { ...merged, updatedAt: Math.max(merged.updatedAt, effectiveNow) },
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
