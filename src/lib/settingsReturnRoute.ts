import type { SyncableProgress } from '../types'
import type { AppRoute } from '../hooks/useHashRoute'

/**
 * Reconciles a stored Settings→Practice return route with the live progress snapshot:
 * a run settled while Settings was open should reopen as its report, and a deleted
 * or cleared run should not leave a dead shortcut behind.
 */
export function resolveSettingsReturnRoute(target: AppRoute | null, progress: SyncableProgress): AppRoute | null {
  if (!target || target.view !== 'practice') return null
  const hasActive = Object.prototype.hasOwnProperty.call(progress.activeRuns, target.runId)
  const hasSettled = Object.prototype.hasOwnProperty.call(progress.settledRuns, target.runId)
  if (target.settled) {
    if (hasSettled) return target
    return hasActive ? { view: 'practice', runId: target.runId, settled: false } : null
  }
  if (hasActive) return target
  return hasSettled ? { view: 'practice', runId: target.runId, settled: true } : null
}
