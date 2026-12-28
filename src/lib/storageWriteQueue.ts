import type { LocalSettings, PendingCloudClear, SyncableProgress } from '../types'
import {
  STORE_NAME,
  type StorageEnvelope,
  getResetGeneration,
  hasIndexedDb,
  idbDeleteRaw,
  idbPutRaw,
  isIdbUnavailableError,
  readLocalStorageString,
  removeLocalStorageItem,
  unwrapEnvelope,
  withDbRetry,
  writeLocalStorageRaw,
  writeLocalStorageString,
} from './idbClient'
import { mergeProgressWithTombstoneProtection } from './merge/tombstoneProtection'
import { sanitizeProgressWithReport } from './progressSanitize'
import {
  PROGRESS_KEY,
  PROGRESS_LOCAL_KEY,
  TAB_INSTANCE_ID,
  broadcastProgressReset,
  broadcastProgressUpdated,
  broadcastStorageUpdated,
  newestResetGeneration,
  readLocalResetGeneration,
} from './storageBroadcast'
import { PENDING_CLOUD_CLEAR_KEY, PENDING_CLOUD_CLEAR_LOCAL_KEY, sanitizePendingCloudClear } from './storageCloudClear'
import {
  AI_CONFIG_KEY,
  SETTINGS_KEY,
  SETTINGS_PREFS_LOCAL_KEY,
  SYNC_CREDS_KEY,
  normalizeThemeMode,
  persistThemePreference,
  sanitizeSettingsForStorage,
} from './storageSettings'

export const DELETE_SENTINEL = Symbol('delete')

export interface SaveProgressResult {
  idbSaved: boolean
  localSaved: boolean
  revision: number
  data?: SyncableProgress
  mergedExternal?: boolean
}

interface PendingWrite {
  value: unknown
  epoch: number
  generation?: string
  resolve: (res: SaveProgressResult) => void
  reject: (err: Error) => void
}

export class ProgressResetError extends Error {
  constructor() {
    super('本地进度已在另一个页面重置，已取消旧的待写入任务')
  }
}

const revisionsByKey = new Map<string, number>()
let appliedProgressRevision = 0
let hasAppliedProgressRevision = false
let progressResetEpoch = 0
let progressGeneration: string | undefined
interface PendingCustomWrite {
  run: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (err: unknown) => void
}

type QueuedOp = { kind: 'write'; key: string; batch: PendingWrite[] } | { kind: 'custom'; item: PendingCustomWrite }

const queuedOps: QueuedOp[] = []
let writeLoopRunning = false
let progressWriteInFlight = false
let activeResetPromise: Promise<void> | null = null
let lastKnownMirror: { raw: string; envelope: ReturnType<typeof unwrapEnvelope<unknown>> } | null = null

function hasQueuedWriteForKey(key: string): boolean {
  return queuedOps.some((op) => op.kind === 'write' && op.key === key)
}

export function bumpRevision(key: string): number {
  const next = (revisionsByKey.get(key) ?? 0) + 1
  revisionsByKey.set(key, next)
  return next
}

export function observeRevision(key: string, revision: number): void {
  if (typeof revision !== 'number' || !Number.isFinite(revision)) return
  revisionsByKey.set(key, Math.max(revisionsByKey.get(key) ?? 0, revision))
}

/** Records the storage revision actually reflected in the current tab's memory snapshot. */
export function acknowledgeProgressRevision(revision: number): void {
  if (typeof revision !== 'number' || !Number.isFinite(revision) || revision < 0) return
  appliedProgressRevision = Math.max(appliedProgressRevision, revision)
  hasAppliedProgressRevision = true
}

export function getAppliedProgressState(): { revision: number; hasApplied: boolean } {
  return { revision: appliedProgressRevision, hasApplied: hasAppliedProgressRevision }
}

/** Returns true when a progress write is queued or currently flushing to IndexedDB/localStorage. */
export function hasPendingProgressWrite(): boolean {
  return progressWriteInFlight || hasQueuedWriteForKey(PROGRESS_KEY)
}

export function getProgressResetGeneration(): string | undefined {
  return progressGeneration
}

export function setProgressResetGeneration(next: string | undefined): void {
  progressGeneration = next
}

export function getProgressResetEpoch(): number {
  return progressResetEpoch
}

export function getActiveResetPromise(): Promise<void> | null {
  return activeResetPromise
}

export function setActiveResetPromise(next: Promise<void> | null): void {
  activeResetPromise = next
}

export function cancelPendingProgressWrites(): void {
  progressResetEpoch += 1
  revisionsByKey.delete(PROGRESS_KEY)
  appliedProgressRevision = 0
  hasAppliedProgressRevision = false
  progressWriteInFlight = false
  lastKnownMirror = null
  const cancelErr = new Error('本地进度已重置，已取消待写入任务')
  for (let i = queuedOps.length - 1; i >= 0; i -= 1) {
    const op = queuedOps[i]
    if (op.kind === 'write' && op.key === PROGRESS_KEY) {
      queuedOps.splice(i, 1)
      for (const item of op.batch) item.reject(cancelErr)
    }
  }
}

export function sanitizeProgressSnapshot(raw: unknown): SyncableProgress | null {
  try {
    return sanitizeProgressWithReport(raw).progress
  } catch {
    return null
  }
}

interface IdbPutProgressResult {
  data: SyncableProgress
  revision: number
  savedAt: number
  mergedExternal: boolean
  mirrorRaw: string | null
  mirrorRevision?: number
  mirrorWriteId?: string
}

function parseEnvelopeFromString(raw: string | null): ReturnType<typeof unwrapEnvelope<unknown>> {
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

async function idbPutProgressMerged(
  progress: SyncableProgress,
  baseAppliedRev: number,
  hasApplied: boolean,
  minNextRev: number,
  generation?: string,
): Promise<IdbPutProgressResult> {
  if (!hasIndexedDb()) {
    throw new Error('IndexedDB unavailable')
  }
  return withDbRetry(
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
            const shouldMerge = Boolean(
              existingUnwrapped && (!hasApplied || existingUnwrapped.revision > baseAppliedRev),
            )
            if (shouldMerge && existingUnwrapped) {
              const existingProgress = sanitizeProgressSnapshot(existingUnwrapped.data)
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
              const mirrorProgress = sanitizeProgressSnapshot(mirror.data)
              if (mirrorProgress) {
                finalData = mergeProgressWithTombstoneProtection(finalData, mirrorProgress)
                mergedExternal = true
              }
            }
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
}

async function flushWriteQueue(): Promise<void> {
  if (writeLoopRunning) return
  writeLoopRunning = true
  const loopPromise = (async () => {
    while (queuedOps.length > 0) {
      // A reset can start after an earlier batch completes. Reconcile before every
      // progress-bearing batch so queued writes never race the reset transaction.
      while (activeResetPromise) {
        const resetPromise = activeResetPromise
        try {
          await resetPromise
        } catch {
          // Proceed with subsequent writes even if a prior reset threw
        }
        if (activeResetPromise === resetPromise) break
      }
      const nextOp = queuedOps.shift()
      if (!nextOp) continue
      if (nextOp.kind === 'custom') {
        try {
          nextOp.item.resolve(await nextOp.item.run())
        } catch (err) {
          nextOp.item.reject(err)
        }
        continue
      }
      const { key, batch } = nextOp
      if (key === PROGRESS_KEY && batch[batch.length - 1]?.value !== DELETE_SENTINEL) {
        progressWriteInFlight = true
      }
      const latest = batch[batch.length - 1]
      const isDelete = latest.value === DELETE_SENTINEL
      if (key === PROGRESS_KEY && !isDelete && latest.epoch !== progressResetEpoch) {
        progressWriteInFlight = false
        const err = new Error('本地进度已重置，已取消旧的待写入任务')
        for (const item of batch) item.reject(err)
        continue
      }
      let revision = isDelete && key === PROGRESS_KEY ? 0 : bumpRevision(key)
      let effectiveValue = latest.value
      let effectiveSavedAt = Date.now()
      let mergedExternal = false
      let mergedMirrorRaw: string | null = null
      let mergedMirrorRevision: number | undefined
      let mergedMirrorWriteId: string | undefined
      const baseAppliedRev = appliedProgressRevision
      const hasApplied = hasAppliedProgressRevision

      let idbSaved = false
      let localSaved = false
      let attemptedLocalMirrorWrite = false
      let idbError: unknown = null

      try {
        if (isDelete) {
          await idbDeleteRaw(key)
        } else if (key === PROGRESS_KEY) {
          const merged = await idbPutProgressMerged(
            latest.value as SyncableProgress,
            baseAppliedRev,
            hasApplied,
            revision,
            latest.generation,
          )
          effectiveValue = merged.data
          revision = merged.revision
          effectiveSavedAt = merged.savedAt
          mergedExternal = merged.mergedExternal
          mergedMirrorRaw = merged.mirrorRaw
          mergedMirrorRevision = merged.mirrorRevision
          mergedMirrorWriteId = merged.mirrorWriteId
          observeRevision(PROGRESS_KEY, revision)
        } else {
          const envelope: StorageEnvelope<unknown> = {
            __v: 1,
            revision,
            savedAt: effectiveSavedAt,
            data: latest.value,
            ...(key === AI_CONFIG_KEY ? { schemaVersion: 2 } : {}),
          }
          await idbPutRaw(key, envelope)
        }
        idbSaved = true
      } catch (err) {
        idbError = err
      }

      // Re-check reset epoch after awaiting IDB so an in-flight write cannot resurrect cleared progress
      if (
        key === PROGRESS_KEY &&
        !isDelete &&
        (latest.epoch !== progressResetEpoch ||
          idbError instanceof ProgressResetError ||
          newestResetGeneration(latest.generation, readLocalResetGeneration()) !== latest.generation)
      ) {
        progressWriteInFlight = false
        const err = new ProgressResetError()
        for (const item of batch) item.reject(err)
        continue
      }

      const idbUnavailable = isIdbUnavailableError(idbError)

      if (key === PROGRESS_KEY) {
        if (isDelete) {
          localSaved = removeLocalStorageItem(PROGRESS_LOCAL_KEY)
          lastKnownMirror = null
        } else {
          if (!idbSaved) {
            const existingLocal = parseEnvelopeFromString(readLocalStorageString(PROGRESS_LOCAL_KEY))
            if (
              existingLocal &&
              getResetGeneration(existingLocal.resetGeneration) === latest.generation &&
              (existingLocal.mirrorWriteId || !hasApplied || existingLocal.revision > baseAppliedRev)
            ) {
              const existingLocalProgress = sanitizeProgressSnapshot(existingLocal.data)
              if (existingLocalProgress) {
                effectiveValue = mergeProgressWithTombstoneProtection(
                  existingLocalProgress,
                  effectiveValue as SyncableProgress,
                )
                mergedExternal = true
              }
              revision = Math.max(existingLocal.revision + 1, revision)
              observeRevision(PROGRESS_KEY, revision)
            }
          }
          let shouldWriteLocalMirror = !idbSaved
          if (idbSaved && !hasQueuedWriteForKey(PROGRESS_KEY)) {
            const currentMirrorRaw = readLocalStorageString(PROGRESS_LOCAL_KEY)
            if (currentMirrorRaw === mergedMirrorRaw) {
              shouldWriteLocalMirror = mergedMirrorRevision === undefined || mergedMirrorRevision < revision
            } else {
              const rawExistingLocal = parseEnvelopeFromString(currentMirrorRaw)
              const existingLocal =
                rawExistingLocal && getResetGeneration(rawExistingLocal.resetGeneration) === latest.generation
                  ? rawExistingLocal
                  : null
              shouldWriteLocalMirror =
                !existingLocal ||
                (existingLocal.revision < revision && existingLocal.mirrorWriteId === mergedMirrorWriteId)
            }
          }
          if (shouldWriteLocalMirror) {
            attemptedLocalMirrorWrite = true
            const envelope: StorageEnvelope<unknown> = {
              __v: 1,
              revision,
              savedAt: effectiveSavedAt,
              data: effectiveValue,
              ...(latest.generation ? { resetGeneration: latest.generation } : {}),
              ...(!idbSaved ? { mirrorWriteId: `${TAB_INSTANCE_ID}:${revision}` } : {}),
            }
            const serialized = JSON.stringify(envelope)
            localSaved = writeLocalStorageString(PROGRESS_LOCAL_KEY, serialized)
            if (localSaved) {
              try {
                lastKnownMirror = { raw: serialized, envelope: unwrapEnvelope<unknown>(JSON.parse(serialized)) }
              } catch {
                lastKnownMirror = null
              }
            }
          }
          // Purge stale oversized localStorage mirror when IDB succeeds but localStorage hits quota
          if (idbSaved && attemptedLocalMirrorWrite && !localSaved) {
            removeLocalStorageItem(PROGRESS_LOCAL_KEY)
            lastKnownMirror = null
          }
        }
      } else if (key === SETTINGS_KEY && !isDelete) {
        // Strict allowlist: sanitizeSettingsForStorage strips any token/passphrase before writing prefs
        const settings = sanitizeSettingsForStorage(latest.value)
        persistThemePreference(normalizeThemeMode(settings.theme))
        const envelope: StorageEnvelope<LocalSettings> = {
          __v: 1,
          revision,
          savedAt: Date.now(),
          data: settings,
        }
        localSaved = writeLocalStorageRaw(SETTINGS_PREFS_LOCAL_KEY, envelope)
      } else if (key === PENDING_CLOUD_CLEAR_KEY) {
        if (isDelete) {
          localSaved = removeLocalStorageItem(PENDING_CLOUD_CLEAR_LOCAL_KEY)
        } else {
          const intent = sanitizePendingCloudClear(latest.value)
          if (intent) {
            const envelope: StorageEnvelope<PendingCloudClear> = {
              __v: 1,
              revision,
              savedAt: effectiveSavedAt,
              data: intent,
            }
            localSaved = writeLocalStorageRaw(PENDING_CLOUD_CLEAR_LOCAL_KEY, envelope)
          }
        }
      }
      // SYNC_CREDS_KEY and AI_CONFIG_KEY are strictly IndexedDB-only and NEVER written to localStorage

      const succeeded =
        key === PROGRESS_KEY
          ? isDelete
            ? true
            : idbSaved || localSaved
          : key === SETTINGS_KEY
            ? idbSaved || localSaved
            : key === PENDING_CLOUD_CLEAR_KEY
              ? isDelete
                ? (idbSaved || idbUnavailable) && localSaved
                : idbSaved || localSaved
              : key === SYNC_CREDS_KEY || key === AI_CONFIG_KEY
                ? isDelete
                  ? idbSaved || !hasIndexedDb()
                  : idbSaved
                : idbSaved

      if (!succeeded) {
        const detail =
          idbError instanceof Error && idbError.message !== 'IndexedDB unavailable' ? `：${idbError.message}` : ''
        const err = new Error(
          key === SYNC_CREDS_KEY
            ? `当前浏览器环境不支持或禁止访问 IndexedDB，无法在本机持久化同步密钥${detail}`
            : key === AI_CONFIG_KEY
              ? `当前浏览器无法使用 IndexedDB，暂时无法安全保存 AI 配置${detail}`
              : `无法将学习数据保存到本地浏览器存储，请检查浏览器存储空间与权限${detail}`,
        )
        for (const item of batch) item.reject(err)
      } else {
        if (key === PROGRESS_KEY) {
          if (isDelete) {
            broadcastProgressReset(progressGeneration)
          } else {
            if (idbSaved && !mergedExternal) {
              appliedProgressRevision = revision
              hasAppliedProgressRevision = true
            }
            broadcastProgressUpdated(revision)
          }
        } else if (key === SETTINGS_KEY || key === SYNC_CREDS_KEY || key === AI_CONFIG_KEY) {
          broadcastStorageUpdated(key, revision)
        }
        const result: SaveProgressResult =
          key === PROGRESS_KEY && !isDelete
            ? {
                idbSaved,
                localSaved,
                revision,
                data: effectiveValue as SyncableProgress,
                mergedExternal,
              }
            : { idbSaved, localSaved, revision }
        for (const item of batch) item.resolve(result)
      }
      if (key === PROGRESS_KEY) {
        progressWriteInFlight = false
      }
    }
  })()
  try {
    await loopPromise
  } finally {
    writeLoopRunning = false
    progressWriteInFlight = false
    if (queuedOps.length > 0) {
      void flushWriteQueue()
    }
  }
}

export function enqueueWrite(key: string, value: unknown): Promise<SaveProgressResult> {
  const epoch = progressResetEpoch
  const entry: PendingWrite = {
    value,
    epoch,
    generation: progressGeneration,
    resolve: () => {},
    reject: () => {},
  }
  return new Promise<SaveProgressResult>((resolve, reject) => {
    entry.resolve = resolve
    entry.reject = reject
    // Coalesce only into a matching write after the last custom barrier
    for (let i = queuedOps.length - 1; i >= 0; i -= 1) {
      const op = queuedOps[i]
      if (op.kind === 'custom') break
      if (op.key === key) {
        op.batch.push(entry)
        void flushWriteQueue()
        return
      }
    }
    queuedOps.push({ kind: 'write', key, batch: [entry] })
    void flushWriteQueue()
  })
}

export function enqueueSerializedWrite<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queuedOps.push({
      kind: 'custom',
      item: {
        run,
        resolve: (value) => resolve(value as T),
        reject,
      },
    })
    void flushWriteQueue()
  })
}

export function resetWriteQueueStateForTests(): void {
  revisionsByKey.clear()
  appliedProgressRevision = 0
  hasAppliedProgressRevision = false
  progressResetEpoch = 0
  progressGeneration = undefined
  queuedOps.length = 0
  writeLoopRunning = false
  progressWriteInFlight = false
  activeResetPromise = null
  lastKnownMirror = null
}
