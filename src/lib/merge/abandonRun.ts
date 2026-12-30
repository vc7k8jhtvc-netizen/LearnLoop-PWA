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
