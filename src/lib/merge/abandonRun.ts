import type { SyncableProgress } from '../../types'
import { abandonActiveRunMarker, getOwn } from '../progressSanitize'

export function abandonActiveRun(progress: SyncableProgress, runId: string, now = Date.now()): SyncableProgress {
  if (!getOwn(progress.activeRuns, runId)) return progress
  const activeRuns = { ...progress.activeRuns }
  delete activeRuns[runId]
  return {
    ...progress,
    updatedAt: Math.max(progress.updatedAt, now),
    activeRuns,
    appliedCloudClears: { ...progress.appliedCloudClears, [abandonActiveRunMarker(runId)]: true },
  }
}
