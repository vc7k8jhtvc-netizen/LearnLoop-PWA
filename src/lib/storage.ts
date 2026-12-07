import type { LocalSettings, PendingCloudClear, SyncCredentials, SyncableProgress } from '../types'
import { formatRecoverySnapshotJson, parseImportedBackupWithReport } from './backupSnapshot'
import {
  STORE_NAME,
  type StorageEnvelope,
  getResetGeneration,
  hasIndexedDb,
  idbDeleteRaw,
  idbGetRaw,
  idbPutRaw,
  isIdbUnavailableError,
  readLocalStorageRaw,
  removeLocalStorageItem,
  resetIdbClientForTests,
  unwrapEnvelope,
  withDbRetry,
  writeLocalStorageRaw,
} from './idbClient'
import { canonicalProgressFingerprint, createEmptyProgress, mergeProgress, sanitizeProgressWithReport } from './merge'
import {
  PROGRESS_KEY,
  PROGRESS_LOCAL_KEY,
  PROGRESS_RESET_SIGNAL_KEY,
  type ProgressChangeKind,
  TAB_INSTANCE_ID,
  broadcastProgressReset,
  broadcastProgressUpdated,
  closeBroadcastChannelForTests,
  newestResetGeneration,
  readLocalResetGeneration,
  subscribeProgressChangesWithState,
} from './storageBroadcast'
import {
  PENDING_CLOUD_CLEAR_KEY,
  PENDING_CLOUD_CLEAR_LOCAL_KEY,
  acknowledgeCloudClearOperation,
  getCloudClearOperationId,
  loadCloudClearOperationsWithObserver,
  loadPendingCloudClearWithObserver,
  mergePendingCloudClear,
  sanitizePendingCloudClear,
  saveCloudClearOperation,
} from './storageCloudClear'
import {
  DEFAULT_LOCAL_SETTINGS,
  LEGACY_SETTINGS_LOCAL_KEY,
  SETTINGS_KEY,
  SETTINGS_PREFS_LOCAL_KEY,
  SYNC_CREDS_KEY,
  THEME_LOCAL_KEY,
  buildSyncTargetBinding,
  isSameSyncTarget,
  loadSettingsWithHandlers,
  normalizeStrictSyncPath,
  normalizeThemeMode,
  persistThemePreference,
  sanitizeCredentials,
  sanitizeSettingsForStorage,
} from './storageSettings'

export {
  DEFAULT_LOCAL_SETTINGS,
  LEGACY_SETTINGS_LOCAL_KEY,
  PENDING_CLOUD_CLEAR_LOCAL_KEY,
  PROGRESS_RESET_SIGNAL_KEY,
  SETTINGS_PREFS_LOCAL_KEY,
  THEME_LOCAL_KEY,
  type ProgressChangeKind,
  acknowledgeCloudClearOperation,
  buildSyncTargetBinding,
  getCloudClearOperationId,
  isSameSyncTarget,
  mergePendingCloudClear,
  normalizeStrictSyncPath,
  normalizeThemeMode,
  parseImportedBackupWithReport,
  sanitizePendingCloudClear,
  sanitizeSettingsForStorage,
  saveCloudClearOperation,
}

const DELETE_SENTINEL = Symbol('delete')

export interface SaveProgressResult {
  idbSaved: boolean
  localSaved: boolean
  revision: number
  data?: SyncableProgress
  mergedExternal?: boolean
}

const revisionsByKey = new Map<string, number>()
let appliedProgressRevision = 0
let hasAppliedProgressRevision = false
let progressResetEpoch = 0
let progressGeneration: string | undefined

function bumpRevision(key: string): number {
  const next = (revisionsByKey.get(key) ?? 0) + 1
  revisionsByKey.set(key, next)
  return next
}

function observeRevision(key: string, revision: number): void {
  if (typeof revision !== 'number' || !Number.isFinite(revision)) return
  revisionsByKey.set(key, Math.max(revisionsByKey.get(key) ?? 0, revision))
}

/** Records the storage revision actually reflected in the current tab's memory snapshot. */
export function acknowledgeProgressRevision(revision: number): void {
  if (typeof revision !== 'number' || !Number.isFinite(revision) || revision < 0) return
  appliedProgressRevision = Math.max(appliedProgressRevision, revision)
  hasAppliedProgressRevision = true
}

interface PendingWrite {
  value: unknown
  epoch: number
  generation?: string
  resolve: (res: SaveProgressResult) => void
  reject: (err: Error) => void
}

class ProgressResetError extends Error {
  constructor() {
    super('本地进度已在另一个页面重置，已取消旧的待写入任务')
  }
}

const pendingWrites = new Map<string, PendingWrite[]>()
let writeLoopRunning = false
let progressWriteInFlight = false

/** Returns true when a progress write is queued or currently flushing to IndexedDB/localStorage. */
export function hasPendingProgressWrite(): boolean {
  return progressWriteInFlight || pendingWrites.has(PROGRESS_KEY)
}

export function getProgressResetGeneration(): string | undefined {
  return progressGeneration
}

function cancelPendingProgressWrites(): void {
  progressResetEpoch += 1
  revisionsByKey.delete(PROGRESS_KEY)
  appliedProgressRevision = 0
  hasAppliedProgressRevision = false
  progressWriteInFlight = false
  const queuedProgress = pendingWrites.get(PROGRESS_KEY)
  if (queuedProgress) {
    pendingWrites.delete(PROGRESS_KEY)
    const cancelErr = new Error('本地进度已重置，已取消待写入任务')
    for (const item of queuedProgress) item.reject(cancelErr)
  }
}

export function subscribeProgressChanges(onExternalChange: (kind: ProgressChangeKind) => void): () => void {
  return subscribeProgressChangesWithState(
    {
      getGeneration: () => progressGeneration,
      setGeneration: (next) => {
        progressGeneration = next
      },
      observeProgressRevision: (revision) => observeRevision(PROGRESS_KEY, revision),
      cancelPendingWrites: cancelPendingProgressWrites,
    },
    onExternalChange,
  )
}

function sanitizeProgressSnapshot(raw: unknown): SyncableProgress | null {
  try {
    return sanitizeProgressWithReport(raw).progress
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
): Promise<{
  data: SyncableProgress
  revision: number
  savedAt: number
  mergedExternal: boolean
  mirrorWriteId?: string
}> {
  if (!hasIndexedDb()) {
    throw new Error('IndexedDB unavailable')
  }
  return withDbRetry(
    (db) =>
      new Promise<{
        data: SyncableProgress
        revision: number
        savedAt: number
        mergedExternal: boolean
        mirrorWriteId?: string
      }>((resolve, reject) => {
        let settled = false
        let putSucceeded = false
        let txCompleted = false
        let resolvedPayload: {
          data: SyncableProgress
          revision: number
          savedAt: number
          mergedExternal: boolean
          mirrorWriteId?: string
        } | null = null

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
                finalData = mergeProgress(existingProgress, progress)
                mergedExternal = true
              }
            }
            const mirrorSnapshot = unwrapEnvelope<unknown>(readLocalStorageRaw(PROGRESS_LOCAL_KEY))
            const mirror = getResetGeneration(mirrorSnapshot?.resetGeneration) === generation ? mirrorSnapshot : null
            if (
              mirror &&
              (mirror.mirrorWriteId ||
                ((!hasApplied || mirror.revision > baseAppliedRev) &&
                  mirror.revision >= (existingUnwrapped?.revision ?? 0)))
            ) {
              const mirrorProgress = sanitizeProgressSnapshot(mirror.data)
              if (mirrorProgress) {
                finalData = mergeProgress(finalData, mirrorProgress)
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

let activeResetPromise: Promise<void> | null = null

async function flushWriteQueue(): Promise<void> {
  if (writeLoopRunning) return
  writeLoopRunning = true
  const loopPromise = (async () => {
    while (pendingWrites.size > 0) {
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
      const entries = Array.from(pendingWrites.entries())
      pendingWrites.clear()
      if (entries.some(([k, b]) => k === PROGRESS_KEY && b[b.length - 1]?.value !== DELETE_SENTINEL)) {
        progressWriteInFlight = true
      }
      for (const [key, batch] of entries) {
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
            mergedMirrorWriteId = merged.mirrorWriteId
            observeRevision(PROGRESS_KEY, revision)
          } else {
            const envelope: StorageEnvelope<unknown> = {
              __v: 1,
              revision,
              savedAt: effectiveSavedAt,
              data: latest.value,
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
          } else {
            if (!idbSaved) {
              const existingLocal = unwrapEnvelope<unknown>(readLocalStorageRaw(PROGRESS_LOCAL_KEY))
              if (
                existingLocal &&
                getResetGeneration(existingLocal.resetGeneration) === latest.generation &&
                (existingLocal.mirrorWriteId || !hasApplied || existingLocal.revision > baseAppliedRev)
              ) {
                const existingLocalProgress = sanitizeProgressSnapshot(existingLocal.data)
                if (existingLocalProgress) {
                  effectiveValue = mergeProgress(existingLocalProgress, effectiveValue as SyncableProgress)
                  mergedExternal = true
                }
                revision = Math.max(existingLocal.revision + 1, revision)
                observeRevision(PROGRESS_KEY, revision)
              }
            }
            const rawExistingLocal = unwrapEnvelope<unknown>(readLocalStorageRaw(PROGRESS_LOCAL_KEY))
            const existingLocal =
              rawExistingLocal && getResetGeneration(rawExistingLocal.resetGeneration) === latest.generation
                ? rawExistingLocal
                : null
            const shouldWriteLocalMirror =
              !idbSaved ||
              (!pendingWrites.has(PROGRESS_KEY) &&
                (!existingLocal ||
                  (existingLocal.revision < revision && existingLocal.mirrorWriteId === mergedMirrorWriteId)))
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
              localSaved = writeLocalStorageRaw(PROGRESS_LOCAL_KEY, envelope)
            }
            // Purge stale oversized localStorage mirror when IDB succeeds but localStorage hits quota
            if (idbSaved && attemptedLocalMirrorWrite && !localSaved) {
              removeLocalStorageItem(PROGRESS_LOCAL_KEY)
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
        // SYNC_CREDS_KEY is strictly IndexedDB-only and NEVER written to localStorage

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
                : key === SYNC_CREDS_KEY
                  ? isDelete
                    ? idbSaved || idbUnavailable
                    : idbSaved
                  : idbSaved

        if (!succeeded) {
          const detail =
            idbError instanceof Error && idbError.message !== 'IndexedDB unavailable' ? `：${idbError.message}` : ''
          const err = new Error(
            key === SYNC_CREDS_KEY
              ? `当前浏览器环境不支持或禁止访问 IndexedDB，无法在本机持久化同步密钥${detail}`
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
    }
  })()
  try {
    await loopPromise
  } finally {
    writeLoopRunning = false
    progressWriteInFlight = false
    if (pendingWrites.size > 0) {
      void flushWriteQueue()
    }
  }
}

function enqueueWrite(key: string, value: unknown): Promise<SaveProgressResult> {
  const epoch = progressResetEpoch
  return new Promise<SaveProgressResult>((resolve, reject) => {
    const queue = pendingWrites.get(key) ?? []
    queue.push({ value, epoch, generation: progressGeneration, resolve, reject })
    pendingWrites.set(key, queue)
    void flushWriteQueue()
  })
}

export async function loadProgressWithRevision(): Promise<{
  progress: SyncableProgress
  idbRevision: number | null
}> {
  const startEpoch = progressResetEpoch
  let idbSnapshot: ReturnType<typeof unwrapEnvelope<unknown>> = null

  try {
    idbSnapshot = unwrapEnvelope<unknown>(await idbGetRaw(PROGRESS_KEY))
  } catch {
    // Fall back to localStorage mirror below
  }

  if (progressResetEpoch !== startEpoch) {
    // A reset completed while IndexedDB was being read. Do not acknowledge or
    // revive the pre-reset snapshot; restart against the post-reset stores.
    return loadProgressWithRevision()
  }

  const generation = newestResetGeneration(getResetGeneration(idbSnapshot?.resetGeneration), readLocalResetGeneration())
  if (generation !== progressGeneration) {
    cancelPendingProgressWrites()
    progressGeneration = generation
  }
  const local = unwrapEnvelope<unknown>(readLocalStorageRaw(PROGRESS_LOCAL_KEY))
  const idb = idbSnapshot && getResetGeneration(idbSnapshot.resetGeneration) === generation ? idbSnapshot : null
  const mirror = local && getResetGeneration(local.resetGeneration) === generation ? local : null
  const idbProgress = idb && sanitizeProgressSnapshot(idb.data)
  const mirrorProgress = mirror && sanitizeProgressSnapshot(mirror.data)
  observeRevision(PROGRESS_KEY, Math.max(idb?.revision ?? 0, mirror?.revision ?? 0))
  const progress =
    idbProgress && mirrorProgress
      ? canonicalProgressFingerprint(idbProgress) === canonicalProgressFingerprint(mirrorProgress)
        ? idbProgress
        : mergeProgress(idbProgress, mirrorProgress)
      : (idbProgress ?? mirrorProgress ?? createEmptyProgress())
  return { progress, idbRevision: idb && idbProgress ? idb.revision : null }
}

export async function loadProgress(): Promise<SyncableProgress> {
  const { progress, idbRevision } = await loadProgressWithRevision()
  if (idbRevision !== null) acknowledgeProgressRevision(idbRevision)
  return progress
}

/**
 * Synchronously flushes the latest progress snapshot into the localStorage mirror.
 * Intended for pagehide / visibilitychange handlers where async IndexedDB transactions
 * may be aborted by the browser before committing.
 */
export function flushProgressMirrorSync(progress: SyncableProgress): boolean {
  if (
    activeResetPromise ||
    newestResetGeneration(progressGeneration, readLocalResetGeneration()) !== progressGeneration
  ) {
    return false
  }
  let effectiveProgress = progress
  const existingLocal = unwrapEnvelope<unknown>(readLocalStorageRaw(PROGRESS_LOCAL_KEY))
  let nextRevision = bumpRevision(PROGRESS_KEY)
  if (
    existingLocal &&
    getResetGeneration(existingLocal.resetGeneration) === progressGeneration &&
    (existingLocal.mirrorWriteId || !hasAppliedProgressRevision || existingLocal.revision > appliedProgressRevision)
  ) {
    const existingLocalProgress = sanitizeProgressSnapshot(existingLocal.data)
    if (existingLocalProgress) {
      effectiveProgress = mergeProgress(existingLocalProgress, progress)
    }
    nextRevision = Math.max(existingLocal.revision + 1, nextRevision)
    observeRevision(PROGRESS_KEY, nextRevision)
  }
  const envelope: StorageEnvelope<SyncableProgress> = {
    __v: 1,
    revision: nextRevision,
    savedAt: Date.now(),
    data: effectiveProgress,
    mirrorWriteId: `${TAB_INSTANCE_ID}:${nextRevision}`,
    ...(progressGeneration ? { resetGeneration: progressGeneration } : {}),
  }
  return writeLocalStorageRaw(PROGRESS_LOCAL_KEY, envelope)
}

export async function saveProgress(progress: SyncableProgress): Promise<SaveProgressResult> {
  if (activeResetPromise) throw new ProgressResetError()
  return enqueueWrite(PROGRESS_KEY, progress)
}

export async function loadSyncCredentials(): Promise<SyncCredentials> {
  try {
    const idbRaw = await idbGetRaw(SYNC_CREDS_KEY)
    const unwrapped = unwrapEnvelope<unknown>(idbRaw)
    if (unwrapped) {
      observeRevision(SYNC_CREDS_KEY, unwrapped.revision)
      return sanitizeCredentials(unwrapped.data)
    }
  } catch {
    // Fall back to empty credentials if IndexedDB is unavailable
  }
  return { githubToken: '', syncPassphrase: '' }
}

export async function saveSyncCredentials(creds: SyncCredentials): Promise<void> {
  const clean = sanitizeCredentials(creds)
  if (!clean.githubToken && !clean.syncPassphrase) {
    await enqueueWrite(SYNC_CREDS_KEY, DELETE_SENTINEL)
    return
  }
  await enqueueWrite(SYNC_CREDS_KEY, clean)
}

export async function clearSyncCredentials(): Promise<void> {
  await enqueueWrite(SYNC_CREDS_KEY, DELETE_SENTINEL)
}

export async function loadPendingCloudClear(): Promise<PendingCloudClear | null> {
  return loadPendingCloudClearWithObserver((revision) => observeRevision(PENDING_CLOUD_CLEAR_KEY, revision))
}

export async function savePendingCloudClear(intent: PendingCloudClear): Promise<void> {
  const clean = sanitizePendingCloudClear(intent)
  if (!clean) {
    throw new Error('无效的待清除云端同步意图')
  }
  await enqueueWrite(PENDING_CLOUD_CLEAR_KEY, clean)
}

export async function clearPendingCloudClear(): Promise<void> {
  await enqueueWrite(PENDING_CLOUD_CLEAR_KEY, DELETE_SENTINEL)
}

export async function loadCloudClearOperations(): Promise<PendingCloudClear[]> {
  return loadCloudClearOperationsWithObserver((revision) => observeRevision(PENDING_CLOUD_CLEAR_KEY, revision))
}

export async function loadSettings(): Promise<LocalSettings> {
  return loadSettingsWithHandlers({
    observeRevision,
    saveSyncCredentials,
    enqueueSettingsScrub: async (settings) => {
      await enqueueWrite(SETTINGS_KEY, settings)
    },
  })
}

export async function saveSettings(settings: LocalSettings): Promise<void> {
  const clean = sanitizeSettingsForStorage(settings)
  await enqueueWrite(SETTINGS_KEY, clean)
}

export function requestPersistentStorage(): void {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    void navigator.storage.persist().catch(() => {})
  }
}

export async function exportRawStorageSnapshot(): Promise<string> {
  let idbProgress: unknown
  let idbSettings: unknown
  let idbProgressError: unknown = null
  try {
    idbProgress = (await idbGetRaw(PROGRESS_KEY)) ?? null
  } catch (err) {
    idbProgress = null
    idbProgressError = err
  }
  try {
    idbSettings = (await idbGetRaw(SETTINGS_KEY)) ?? null
  } catch {
    idbSettings = null
  }
  const localProgress = readLocalStorageRaw(PROGRESS_LOCAL_KEY) ?? null
  const localUnwrapped = unwrapEnvelope<unknown>(localProgress)
  const hasLocalProgressFallback = Boolean(localUnwrapped && sanitizeProgressSnapshot(localUnwrapped.data))
  if (idbProgressError && !hasLocalProgressFallback) {
    const detail = idbProgressError instanceof Error && idbProgressError.message ? `：${idbProgressError.message}` : ''
    throw new Error(`无法读取 IndexedDB 学习进度，且没有有效的本地镜像可备份${detail}`)
  }

  // Explicitly exclude sync-creds-v1 so PAT & passphrase never appear in recovery exports
  return formatRecoverySnapshotJson({
    idbProgress,
    localProgress,
    idbSettings: idbSettings ? sanitizeSettingsForStorage(unwrapEnvelope(idbSettings)?.data) : null,
  })
}

export async function resetProgressStorage(): Promise<void> {
  cancelPendingProgressWrites()
  const prevReset = activeResetPromise
  const runReset = (async () => {
    if (prevReset) {
      try {
        await prevReset
      } catch {
        // Continue with latest reset
      }
    }
    const previous = newestResetGeneration(readLocalResetGeneration(), progressGeneration)
    const previousTime = Number(previous?.split(':')[1] ?? 0)
    const now = Math.max(previousTime + 1, Date.now())
    const generation = `r1:${String(now).padStart(16, '0')}:${TAB_INSTANCE_ID}`
    let idbReset = false
    if (hasIndexedDb()) {
      try {
        const envelope: StorageEnvelope<SyncableProgress> = {
          __v: 1,
          revision: 0,
          savedAt: now,
          data: { ...createEmptyProgress(), updatedAt: now },
          resetGeneration: generation,
        }
        await idbPutRaw(PROGRESS_KEY, envelope)
        idbReset = true
      } catch (err) {
        if (!isIdbUnavailableError(err)) {
          throw err
        }
      }
    }
    let localReset = false
    try {
      const storage = globalThis.localStorage
      if (storage) {
        storage.setItem(PROGRESS_RESET_SIGNAL_KEY, generation)
        localReset = true
        const mirror = unwrapEnvelope<unknown>(readLocalStorageRaw(PROGRESS_LOCAL_KEY))
        if (getResetGeneration(mirror?.resetGeneration) !== generation) removeLocalStorageItem(PROGRESS_LOCAL_KEY)
      }
    } catch {
      // The IndexedDB reset generation also excludes a stale mirror.
    }
    if (!idbReset && !localReset) throw new Error('无法将本地进度重置写入浏览器存储')
    progressGeneration = generation
    broadcastProgressReset(progressGeneration)
  })()
  activeResetPromise = runReset
  try {
    await runReset
  } finally {
    if (activeResetPromise === runReset) {
      activeResetPromise = null
    }
  }
}

export function resetStorageStateForTests(): void {
  resetIdbClientForTests()
  revisionsByKey.clear()
  appliedProgressRevision = 0
  hasAppliedProgressRevision = false
  progressResetEpoch = 0
  progressGeneration = undefined
  pendingWrites.clear()
  writeLoopRunning = false
  progressWriteInFlight = false
  activeResetPromise = null
  closeBroadcastChannelForTests()
}
