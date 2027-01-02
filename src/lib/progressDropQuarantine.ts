import {
  countDroppedSanitizeEntries,
  createEmptyProgress,
  type DroppedRunSnapshot,
  type SanitizeReport,
} from './progressSanitize'
import {
  idbDeleteRaw,
  idbGetRaw,
  idbPutRaw,
  readLocalStorageRaw,
  removeLocalStorageItem,
  writeLocalStorageRaw,
} from './idbClient'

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
/** Last quarantined payload, kept even when both persistent backends reject the write. */
let memoryQuarantine: ProgressDropQuarantineRecord | null = null

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function sanitizeQuarantineRecord(raw: unknown): ProgressDropQuarantineRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (obj.__v !== 1) return null
  if (typeof obj.savedAt !== 'number' || !Number.isFinite(obj.savedAt) || obj.savedAt <= 0) return null
  if (typeof obj.reason !== 'string') return null
  if (
    !isNonNegativeInteger(obj.droppedActiveRuns) ||
    !isNonNegativeInteger(obj.droppedSettledRuns) ||
    !isNonNegativeInteger(obj.droppedTotal) ||
    !Array.isArray(obj.runs)
  ) {
    return null
  }
  const runs: DroppedRunSnapshot[] = []
  for (const entry of obj.runs) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    if ((item.kind !== 'active' && item.kind !== 'settled') || typeof item.runId !== 'string') continue
    runs.push({ kind: item.kind, runId: item.runId, raw: item.raw })
  }
  return {
    __v: 1,
    savedAt: obj.savedAt,
    reason: obj.reason,
    droppedActiveRuns: obj.droppedActiveRuns,
    droppedSettledRuns: obj.droppedSettledRuns,
    droppedTotal: obj.droppedTotal,
    runs,
  }
}

export interface ProgressDropSource {
  source: string
  report: SanitizeReport
  raw?: unknown
}

/**
 * Ensures non-run drops (notes/stars/tombstones/meta or an entirely invalid snapshot)
 * retain a raw payload in the quarantine record instead of only incrementing counters.
 */
export function createProgressDropQuarantineSource(
  source: string,
  raw: unknown,
  report: SanitizeReport | null,
): ProgressDropSource {
  if (!report) {
    return {
      source,
      raw,
      report: {
        progress: createEmptyProgress(),
        droppedActiveRuns: 1,
        droppedSettledRuns: 0,
        droppedNotes: 0,
        droppedDeletedIds: 0,
        droppedRestoredIds: 0,
        droppedStarred: 0,
        droppedMeta: 0,
        droppedRunSnapshots: [{ kind: 'active', runId: `__invalid_snapshot__:${source}`, raw }],
      },
    }
  }
  const runDropCount = report.droppedActiveRuns + report.droppedSettledRuns
  const snapshotCount = report.droppedRunSnapshots?.length ?? 0
  const hasOtherDrops = countDroppedSanitizeEntries(report) > runDropCount
  if (raw === undefined || (!hasOtherDrops && snapshotCount === runDropCount && runDropCount > 0)) {
    return { source, report }
  }
  return {
    source,
    raw,
    report: {
      ...report,
      droppedRunSnapshots: [
        ...(report.droppedRunSnapshots ?? []),
        { kind: 'active', runId: `__raw_snapshot__:${source}`, raw },
      ],
    },
  }
}

export function buildProgressDropQuarantineRecord(
  sources: ReadonlyArray<ProgressDropSource>,
  savedAt = Date.now(),
): ProgressDropQuarantineRecord | null {
  let extraActiveRuns = 0
  let extraSettledRuns = 0
  const runMap = new Map<string, DroppedRunSnapshot>()
  const sourceLabels: string[] = []
  for (const { source, report } of sources) {
    const snapshots = report.droppedRunSnapshots ?? []
    if (report.droppedActiveRuns === 0 && report.droppedSettledRuns === 0 && snapshots.length === 0) continue
    if (!sourceLabels.includes(source)) sourceLabels.push(source)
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

  return {
    __v: 1,
    savedAt,
    reason: `本地学习记录加载校验未通过（来源：${sourceLabels.join('、') || 'local'}）`,
    droppedActiveRuns,
    droppedSettledRuns,
    droppedTotal,
    runs: Array.from(runMap.values()),
  }
}

export function rememberProgressDropQuarantineRecord(
  record: ProgressDropQuarantineRecord,
  savedTo: ProgressDropNotice['savedTo'] = 'indexedDB',
): void {
  memoryQuarantine = record
  pendingNotice = {
    droppedActiveRuns: record.droppedActiveRuns,
    droppedSettledRuns: record.droppedSettledRuns,
    droppedTotal: record.droppedTotal,
    savedAt: record.savedAt,
    savedTo,
  }
}

/**
 * Persists raw run payloads that failed sanitization before they are silently
 * dropped from the active in-memory snapshot. Uses a dedicated IndexedDB key and
 * a localStorage fallback; failures never block app startup. The record is also
 * retained in memory so a dual-backend failure stays recoverable for the session.
 */
export async function quarantineDroppedProgressRuns(
  sources: ReadonlyArray<ProgressDropSource>,
): Promise<ProgressDropNotice | null> {
  const savedAt = Date.now()
  const record = buildProgressDropQuarantineRecord(sources, savedAt)
  if (!record) return null
  memoryQuarantine = record

  let savedTo: ProgressDropNotice['savedTo'] = 'memory'
  try {
    await idbPutRaw(PROGRESS_DROP_QUARANTINE_KEY, record)
    savedTo = 'indexedDB'
  } catch {
    if (writeLocalStorageRaw(PROGRESS_DROP_QUARANTINE_LOCAL_KEY, record)) {
      savedTo = 'localStorage'
    }
  }
  pendingNotice = {
    droppedActiveRuns: record.droppedActiveRuns,
    droppedSettledRuns: record.droppedSettledRuns,
    droppedTotal: record.droppedTotal,
    savedAt,
    savedTo,
  }
  return pendingNotice
}

/** Returns the in-memory quarantine record, including dual-backend failure fallbacks. */
export function getInMemoryProgressDropQuarantine(): ProgressDropQuarantineRecord | null {
  return memoryQuarantine
}

/**
 * Reads the most recent quarantine record from IndexedDB, the localStorage mirror,
 * or the in-memory fallback, so recovery exports and inspection can surface it.
 */
export async function loadProgressDropQuarantine(): Promise<ProgressDropQuarantineRecord | null> {
  try {
    const idbRecord = sanitizeQuarantineRecord(await idbGetRaw(PROGRESS_DROP_QUARANTINE_KEY))
    if (idbRecord) return idbRecord
  } catch {
    // Fall through to localStorage and memory.
  }
  const localRecord = sanitizeQuarantineRecord(readLocalStorageRaw(PROGRESS_DROP_QUARANTINE_LOCAL_KEY))
  if (localRecord) return localRecord
  return memoryQuarantine
}

/** Clears persisted and in-memory quarantine data (used by progress reset). */
export async function clearProgressDropQuarantine(): Promise<void> {
  memoryQuarantine = null
  pendingNotice = null
  try {
    await idbDeleteRaw(PROGRESS_DROP_QUARANTINE_KEY)
  } catch {
    // Best-effort cleanup: reset must still proceed when one backend is unavailable.
  }
  removeLocalStorageItem(PROGRESS_DROP_QUARANTINE_LOCAL_KEY)
}

/** Returns and clears the pending drop notice for the current app session. */
export function takeProgressDropNotice(): ProgressDropNotice | null {
  const notice = pendingNotice
  pendingNotice = null
  return notice
}

export function resetProgressDropNoticeForTests(): void {
  pendingNotice = null
  memoryQuarantine = null
}
