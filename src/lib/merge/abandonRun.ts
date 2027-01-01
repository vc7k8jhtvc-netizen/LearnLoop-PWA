import type { SyncableProgress } from '../../types'
import {
  abandonActiveRunAtMarker,
  abandonActiveRunMarker,
  compactAppliedCloudClears,
  getAbandonedActiveAt,
  getOwn,
} from '../progressSanitize'

export function restoredDraftId(id: string, at: number): string {
  return `${id}-restored-${at}`
}

/**
 * Returns the next deterministic identity in a draft's tombstone-restored lineage.
 * Repeated tombstone collisions increment the suffix so direct and stepwise remaps converge.
 */
export function nextTombstoneRestoredDraftId(id: string): string {
  const match = /^(.*)-restored(?:-([1-9]\d*))?$/.exec(id)
  if (!match || !match[1]) return `${id}-restored`
  const generation = match[2] ? Number(match[2]) : 1
  if (!Number.isSafeInteger(generation) || generation < 1) return `${id}-restored`
  return `${match[1]}-restored-${generation + 1}`
}

export function abandonActiveRun(progress: SyncableProgress, runId: string, now = Date.now()): SyncableProgress {
  const run = getOwn(progress.activeRuns, runId)
  if (!run) return progress
  const activeRuns = { ...progress.activeRuns }
  delete activeRuns[runId]
  const draftVersion = Math.max(run.updatedAt ?? 0, ...Object.values(run.drafts).map((draft) => draft?.updatedAt ?? 0))
  const effectiveNow = Math.max(
    2,
    Math.floor(Number.isFinite(now) ? now : Date.now()),
    (run.backupRestoreAt ?? 0) + 1,
    getAbandonedActiveAt(progress.appliedCloudClears, runId) + 1,
    draftVersion + 1,
  )
  return {
    ...progress,
    updatedAt: Math.max(progress.updatedAt, effectiveNow),
    activeRuns,
    appliedCloudClears: compactAppliedCloudClears({
      ...progress.appliedCloudClears,
      [abandonActiveRunMarker(runId)]: true,
      [abandonActiveRunAtMarker(runId, effectiveNow)]: true,
    }),
  }
}
