import type { SyncableProgress } from '../types'
import {
  STORE_NAME,
  type StorageEnvelope,
  getResetGeneration,
  hasIndexedDb,
  readLocalStorageString,
  unwrapEnvelope,
  withDbRetry,
} from './idbClient'
import { mergeProgressWithTombstoneProtection } from './merge/tombstoneProtection'
import { sanitizeProgressWithReport } from './progressSanitize'
import {
  PROGRESS_DROP_QUARANTINE_KEY,
  buildProgressDropQuarantineRecord,
  createProgressDropQuarantineSource,
  rememberProgressDropQuarantineRecord,
  type ProgressDropQuarantineRecord,
  type ProgressDropSource,
} from './progressDropQuarantine'
import { ProgressResetError } from './storageErrors'
import { PROGRESS_KEY, PROGRESS_LOCAL_KEY, newestResetGeneration, readLocalResetGeneration } from './storageBroadcast'

let lastKnownMirror: { raw: string; envelope: ReturnType<typeof unwrapEnvelope<unknown>> } | null = null

export function resetKnownMirrorCache(): void {
  lastKnownMirror = null
}

export function rememberKnownMirror(raw: string, envelope: ReturnType<typeof unwrapEnvelope<unknown>>): void {
  lastKnownMirror = { raw, envelope }
}

export function sanitizeProgressSnapshot(raw: unknown): SyncableProgress | null {
  try {
    return sanitizeProgressWithReport(raw).progress
  } catch {
    return null
  }
}

export interface IdbPutProgressResult {
  data: SyncableProgress
  revision: number
  savedAt: number
  mergedExternal: boolean
  mirrorRaw: string | null
  mirrorRevision?: number
  mirrorWriteId?: string
  quarantineRecord?: ProgressDropQuarantineRecord | null
}

export function parseEnvelopeFromString(raw: string | null): ReturnType<typeof unwrapEnvelope<unknown>> {
  if (!raw) return null
  if (lastKnownMirror && lastKnownMirror.raw === raw) {
    return lastKnownMirror.envelope
  }
  try {
    const parsed = unwrapEnvelope<unknown>(JSON.parse(raw))
    lastKnownMirror = { raw, envelope: parsed }
    return parsed
  } catch {
    return null
  }
}

export async function idbPutProgressMerged(
  progress: SyncableProgress,
  baseAppliedRev: number,
  hasApplied: boolean,
  minNextRev: number,
  generation?: string,
): Promise<IdbPutProgressResult> {
  if (!hasIndexedDb()) {
    throw new Error('IndexedDB unavailable')
  }
  const result = await withDbRetry(
    (db) =>
      new Promise<IdbPutProgressResult>((resolve, reject) => {
        let settled = false
        let putSucceeded = false
        let txCompleted = false
        let resolvedPayload: IdbPutProgressResult | null = null

        const fail = (err: Error) => {
          if (settled) return
          settled = true
          reject(err)
        }

        const maybeFinish = () => {
          if (settled || !putSucceeded || !txCompleted || !resolvedPayload) return
          settled = true
          resolve(resolvedPayload)
        }

        const tx = db.transaction(STORE_NAME, 'readwrite')
        const store = tx.objectStore(STORE_NAME)

        tx.oncomplete = () => {
          txCompleted = true
          maybeFinish()
        }
        tx.onerror = () => fail(tx.error ?? new Error('IndexedDB write failed'))
        tx.onabort = () => fail(tx.error ?? new Error('IndexedDB write aborted'))

        const getReq = store.get(PROGRESS_KEY)
        getReq.onerror = () => fail(getReq.error ?? new Error('IndexedDB read failed'))
        getReq.onsuccess = () => {
          try {
            const existing = unwrapEnvelope<unknown>(getReq.result)
            const idbGeneration = getResetGeneration(existing?.resetGeneration)
            if (newestResetGeneration(idbGeneration, readLocalResetGeneration()) !== generation) {
              fail(new ProgressResetError())
              return
            }
            const existingUnwrapped = idbGeneration === generation ? existing : null
            let finalData = progress
            let mergedExternal = false
            const droppedSources: ProgressDropSource[] = []
            const reportDrops = (raw: unknown, source: string): SyncableProgress | null => {
              try {
                const report = sanitizeProgressWithReport(raw)
                let reportsDrops = false
                for (const key of [
                  'droppedNotes',
                  'droppedDeletedIds',
                  'droppedRestoredIds',
                  'droppedStarred',
                  'droppedMeta',
                ] as const) {
                  if ((report[key] ?? 0) > 0) reportsDrops = true
                }
                if (report.droppedActiveRuns > 0 || report.droppedSettledRuns > 0) reportsDrops = true
                if (reportsDrops) droppedSources.push(createProgressDropQuarantineSource(source, raw, report))
                return report.progress
              } catch {
                droppedSources.push(createProgressDropQuarantineSource(source, raw, null))
                return null
              }
            }
            const shouldMerge = Boolean(
              existingUnwrapped && (!hasApplied || existingUnwrapped.revision > baseAppliedRev),
            )
            if (shouldMerge && existingUnwrapped) {
              const existingProgress = reportDrops(existingUnwrapped.data, 'IndexedDB 合并')
              if (existingProgress) {
                finalData = mergeProgressWithTombstoneProtection(existingProgress, progress)
                mergedExternal = true
              }
            }
            const mirrorRaw = readLocalStorageString(PROGRESS_LOCAL_KEY)
            const mirrorSnapshot = parseEnvelopeFromString(mirrorRaw)
            const mirror = getResetGeneration(mirrorSnapshot?.resetGeneration) === generation ? mirrorSnapshot : null
            if (
              mirror &&
              (mirror.mirrorWriteId ||
                ((!hasApplied || mirror.revision > baseAppliedRev) &&
                  mirror.revision >= (existingUnwrapped?.revision ?? 0)))
            ) {
              const mirrorProgress = reportDrops(mirror.data, '本地镜像合并')
              if (mirrorProgress) {
                finalData = mergeProgressWithTombstoneProtection(finalData, mirrorProgress)
                mergedExternal = true
              }
            }
            const quarantineRecord = buildProgressDropQuarantineRecord(droppedSources)
            const finalRevision = Math.max(
              (existingUnwrapped?.revision ?? 0) + 1,
              (mirror?.revision ?? 0) + 1,
              minNextRev,
            )
            const savedAt = Date.now()
            const envelope: StorageEnvelope<SyncableProgress> = {
              __v: 1,
              revision: finalRevision,
              savedAt,
              data: finalData,
              ...(generation ? { resetGeneration: generation } : {}),
            }
            resolvedPayload = {
              data: finalData,
              revision: finalRevision,
              savedAt,
              mergedExternal,
              mirrorRaw,
              mirrorRevision: mirror?.revision,
              mirrorWriteId: mirror?.mirrorWriteId,
              ...(quarantineRecord ? { quarantineRecord } : {}),
            }
            if (quarantineRecord) {
              store.put(quarantineRecord, PROGRESS_DROP_QUARANTINE_KEY)
            }
            const putReq = store.put(envelope, PROGRESS_KEY)
            putReq.onsuccess = () => {
              putSucceeded = true
              maybeFinish()
            }
            putReq.onerror = () => fail(putReq.error ?? new Error('IndexedDB write failed'))
          } catch (err) {
            try {
              tx.abort()
            } catch {
              // Ignore abort failure
            }
            fail(err instanceof Error ? err : new Error('IndexedDB merge write failed'))
          }
        }
      }),
  )
  if (result.quarantineRecord) {
    rememberProgressDropQuarantineRecord(result.quarantineRecord, 'indexedDB')
  }
  return result
}
