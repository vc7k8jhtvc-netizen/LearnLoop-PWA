import type { SyncableProgress } from '../../types'
import { abandonActiveRunMarker, getOwn } from '../progressSanitize'

export function restoredDraftId(id: string, at: number): string {
  return `${id}-restored-${at}`
}

export function abandonActiveRun(progress: SyncableProgress, runId: string, now = Date.now()): SyncableProgress {
  const run = getOwn(progress.activeRuns, runId)
  if (!run) return progress
  const activeRuns = { ...progress.activeRuns }
  delete activeRuns[runId]
  return {
    ...progress,
    updatedAt: Math.max(progress.updatedAt, now),
    activeRuns,
    appliedCloudClears: {
      ...progress.appliedCloudClears,
      [abandonActiveRunMarker(runId)]: true,
      ...(run.backupRestoreAt ? { [abandonActiveRunMarker(restoredDraftId(runId, run.backupRestoreAt))]: true } : {}),
    },
  }
}
