import type { DroppedRunSnapshot, SanitizeReport } from './progressSanitize'
import { idbPutRaw, writeLocalStorageRaw } from './idbClient'

export const PROGRESS_DROP_QUARANTINE_KEY = 'progress-drop-quarantine-v1'
export const PROGRESS_DROP_QUARANTINE_LOCAL_KEY = 'learnloop:progress-drop-quarantine-v1'

export interface ProgressDropQuarantineRecord {
  __v: 1
  savedAt: number
  reason: string
  droppedActiveRuns: number
  droppedSettledRuns: number
  droppedTotal: number
  runs: DroppedRunSnapshot[]
}

export interface ProgressDropNotice {
  droppedActiveRuns: number
  droppedSettledRuns: number
  droppedTotal: number
  savedAt: number
  savedTo: 'indexedDB' | 'localStorage' | 'memory'
}

let pendingNotice: ProgressDropNotice | null = null

/**
 * Persists raw run payloads that failed sanitization before they are silently
 * dropped from the active in-memory snapshot. Uses a dedicated IndexedDB key and
 * a localStorage fallback; failures never block app startup.
 */
export async function quarantineDroppedProgressRuns(
  sources: ReadonlyArray<{ source: string; report: SanitizeReport }>,
): Promise<ProgressDropNotice | null> {
  let extraActiveRuns = 0
  let extraSettledRuns = 0
  const runMap = new Map<string, DroppedRunSnapshot>()
  const sourceLabels: string[] = []
  for (const { source, report } of sources) {
    if (report.droppedActiveRuns === 0 && report.droppedSettledRuns === 0) continue
    if (!sourceLabels.includes(source)) sourceLabels.push(source)
    const snapshots = report.droppedRunSnapshots ?? []
    const activeSnapshots = snapshots.filter((snapshot) => snapshot.kind === 'active').length
    const settledSnapshots = snapshots.filter((snapshot) => snapshot.kind === 'settled').length
    // Count container-level failures that have no individual run snapshot.
    extraActiveRuns += Math.max(0, report.droppedActiveRuns - activeSnapshots)
    extraSettledRuns += Math.max(0, report.droppedSettledRuns - settledSnapshots)
    for (const snapshot of snapshots) {
      const key = `${snapshot.kind}:${snapshot.runId}`
      if (!runMap.has(key)) runMap.set(key, snapshot)
    }
  }
  const uniqueActiveRuns = Array.from(runMap.values()).filter((snapshot) => snapshot.kind === 'active').length
  const uniqueSettledRuns = Array.from(runMap.values()).filter((snapshot) => snapshot.kind === 'settled').length
  const droppedActiveRuns = uniqueActiveRuns + extraActiveRuns
  const droppedSettledRuns = uniqueSettledRuns + extraSettledRuns
  const droppedTotal = droppedActiveRuns + droppedSettledRuns
  if (droppedTotal === 0) return null

  const savedAt = Date.now()
  const record: ProgressDropQuarantineRecord = {
    __v: 1,
    savedAt,
    reason: `本地学习记录加载校验未通过（来源：${sourceLabels.join('、') || 'local'}）`,
    droppedActiveRuns,
    droppedSettledRuns,
    droppedTotal,
    runs: Array.from(runMap.values()),
  }

  let savedTo: ProgressDropNotice['savedTo'] = 'memory'
  try {
    await idbPutRaw(PROGRESS_DROP_QUARANTINE_KEY, record)
    savedTo = 'indexedDB'
  } catch {
    if (writeLocalStorageRaw(PROGRESS_DROP_QUARANTINE_LOCAL_KEY, record)) {
      savedTo = 'localStorage'
    }
  }
  pendingNotice = { droppedActiveRuns, droppedSettledRuns, droppedTotal, savedAt, savedTo }
  return pendingNotice
}

/** Returns and clears the pending drop notice for the current app session. */
export function takeProgressDropNotice(): ProgressDropNotice | null {
  const notice = pendingNotice
  pendingNotice = null
  return notice
}

export function resetProgressDropNoticeForTests(): void {
  pendingNotice = null
}
