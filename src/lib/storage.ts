import type { LocalSettings, PendingCloudClear, SyncCredentials, SyncableProgress } from '../types'
import {
  STORE_NAME,
  type StorageEnvelope,
  getResetGeneration,
  hasIndexedDb,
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
import { canonicalProgressFingerprint } from './merge/fingerprint'
import { mergeProgressWithTombstoneProtection } from './merge/tombstoneProtection'
import {
  type SanitizeReport,
  countDroppedSanitizeEntries,
  createEmptyProgress,
  sanitizeProgressWithReport,
} from './progressSanitize'
import {
  clearProgressDropQuarantine,
  createProgressDropQuarantineSource,
  quarantineDroppedProgressRuns,
} from './progressDropQuarantine'
import {
  PROGRESS_KEY,
  PROGRESS_LOCAL_KEY,
  PROGRESS_RESET_SIGNAL_KEY,
  type ProgressChangeKind,
  TAB_INSTANCE_ID,
  broadcastProgressReset,
  broadcastStorageUpdated,
  closeBroadcastChannelForTests,
  newestResetGeneration,
  readLocalResetGeneration,
  subscribeProgressChangesWithState,
} from './storageBroadcast'
import {
  PENDING_CLOUD_CLEAR_KEY,
  acknowledgeCloudClearOperation,
  getCloudClearOperationId,
  loadCloudClearOperationsWithObserver,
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
import {
  DELETE_SENTINEL,
  ProgressResetError,
  type SaveProgressResult,
  acknowledgeProgressRevision,
  bumpRevision,
  cancelPendingProgressWrites,
  enqueueSerializedWrite,
  enqueueWrite,
  getActiveResetPromise,
  getAppliedProgressState,
  getProgressResetEpoch,
  getProgressResetGeneration,
  hasPendingProgressWrite,
  observeRevision,
  resetWriteQueueStateForTests,
  sanitizeProgressSnapshot,
  setActiveResetPromise,
  setProgressResetGeneration,
} from './storageWriteQueue'

export {
  DEFAULT_LOCAL_SETTINGS,
  LEGACY_SETTINGS_LOCAL_KEY,
  PROGRESS_RESET_SIGNAL_KEY,
  SETTINGS_PREFS_LOCAL_KEY,
  THEME_LOCAL_KEY,
  type ProgressChangeKind,
  type SaveProgressResult,
  acknowledgeCloudClearOperation,
  acknowledgeProgressRevision,
  buildSyncTargetBinding,
  getCloudClearOperationId,
  getProgressResetGeneration,
  hasPendingProgressWrite,
  isSameSyncTarget,
  normalizeStrictSyncPath,
  normalizeThemeMode,
  sanitizeSettingsForStorage,
  saveCloudClearOperation,
}

export function subscribeProgressChanges(onExternalChange: (kind: ProgressChangeKind) => void): () => void {
  return subscribeProgressChangesWithState(
    {
      getGeneration: getProgressResetGeneration,
      setGeneration: setProgressResetGeneration,
      observeProgressRevision: (revision) => observeRevision(PROGRESS_KEY, revision),
      cancelPendingWrites: cancelPendingProgressWrites,
    },
    onExternalChange,
  )
}

export async function loadProgressWithRevision(): Promise<{
  progress: SyncableProgress
  idbRevision: number | null
}> {
  const startEpoch = getProgressResetEpoch()
  let idbSnapshot: ReturnType<typeof unwrapEnvelope<unknown>> = null

  try {
    idbSnapshot = unwrapEnvelope<unknown>(await idbGetRaw(PROGRESS_KEY))
  } catch {
    // Fall back to localStorage mirror below
  }

  if (getProgressResetEpoch() !== startEpoch) {
    // A reset completed while IndexedDB was being read. Do not acknowledge or
    // revive the pre-reset snapshot; restart against the post-reset stores.
    return loadProgressWithRevision()
  }

  const generation = newestResetGeneration(getResetGeneration(idbSnapshot?.resetGeneration), readLocalResetGeneration())
  if (generation !== getProgressResetGeneration()) {
    cancelPendingProgressWrites()
    setProgressResetGeneration(generation)
  }
  const local = unwrapEnvelope<unknown>(readLocalStorageRaw(PROGRESS_LOCAL_KEY))
  const idb = idbSnapshot && getResetGeneration(idbSnapshot.resetGeneration) === generation ? idbSnapshot : null
  const mirror = local && getResetGeneration(local.resetGeneration) === generation ? local : null
  const sanitizeWithReport = (raw: unknown): { report: SanitizeReport | null } => {
    try {
      return { report: sanitizeProgressWithReport(raw) }
    } catch {
      return { report: null }
    }
  }
  const idbSanitized = idb ? sanitizeWithReport(idb.data) : { report: null }
  const mirrorSanitized = mirror ? sanitizeWithReport(mirror.data) : { report: null }
  const idbReport = idbSanitized.report
  const mirrorReport = mirrorSanitized.report
  const droppedSources = []
  if (idb && (!idbReport || countDroppedSanitizeEntries(idbReport) > 0)) {
    droppedSources.push(createProgressDropQuarantineSource('IndexedDB', idb.data, idbReport))
  }
  if (mirror && (!mirrorReport || countDroppedSanitizeEntries(mirrorReport) > 0)) {
    droppedSources.push(createProgressDropQuarantineSource('本地镜像', mirror.data, mirrorReport))
  }
  if (droppedSources.length > 0) {
    try {
      await quarantineDroppedProgressRuns(droppedSources)
    } catch {
      // Quarantine is a best-effort recovery aid; never block loading valid progress.
    }
  }
  const idbProgress = idbReport?.progress ?? null
  const mirrorProgress = mirrorReport?.progress ?? null
  observeRevision(PROGRESS_KEY, Math.max(idb?.revision ?? 0, mirror?.revision ?? 0))
  const progress =
    idbProgress && mirrorProgress
      ? canonicalProgressFingerprint(idbProgress) === canonicalProgressFingerprint(mirrorProgress)
        ? idbProgress
        : mergeProgressWithTombstoneProtection(idbProgress, mirrorProgress)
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
  const currentGeneration = getProgressResetGeneration()
  if (
    getActiveResetPromise() ||
    newestResetGeneration(currentGeneration, readLocalResetGeneration()) !== currentGeneration
  ) {
    return false
  }
  let effectiveProgress = progress
  const existingLocal = unwrapEnvelope<unknown>(readLocalStorageRaw(PROGRESS_LOCAL_KEY))
  let nextRevision = bumpRevision(PROGRESS_KEY)
  const { revision: appliedRev, hasApplied } = getAppliedProgressState()
  if (
    existingLocal &&
    getResetGeneration(existingLocal.resetGeneration) === currentGeneration &&
    (existingLocal.mirrorWriteId || !hasApplied || existingLocal.revision > appliedRev)
  ) {
    const existingLocalProgress = sanitizeProgressSnapshot(existingLocal.data)
    if (existingLocalProgress) {
      effectiveProgress = mergeProgressWithTombstoneProtection(existingLocalProgress, progress)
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
    ...(currentGeneration ? { resetGeneration: currentGeneration } : {}),
  }
  return writeLocalStorageRaw(PROGRESS_LOCAL_KEY, envelope)
}

export async function saveProgress(progress: SyncableProgress): Promise<SaveProgressResult> {
  if (getActiveResetPromise()) throw new ProgressResetError()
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

/**
 * Persists sync target settings and credentials in one IndexedDB transaction so a
 * failed bundle can never leave the app pointing at a half-applied target.
 * Credentials remain IndexedDB-only; the non-secret settings mirror is updated
 * only after the transaction commits.
 */
export async function saveSettingsWithCredentials(
  settings: LocalSettings,
  credentials: SyncCredentials,
): Promise<void> {
  const cleanSettings = sanitizeSettingsForStorage(settings)
  const cleanCreds = sanitizeCredentials(credentials)
  const hasCreds = Boolean(cleanCreds.githubToken || cleanCreds.syncPassphrase)

  if (!hasIndexedDb()) {
    if (hasCreds) {
      throw new Error('当前浏览器环境不支持或禁止访问 IndexedDB，无法保存同步密钥')
    }
    await saveSettings(cleanSettings)
    return
  }

  await enqueueSerializedWrite(async () => {
    const savedAt = Date.now()
    const settingsRevision = bumpRevision(SETTINGS_KEY)
    const credsRevision = bumpRevision(SYNC_CREDS_KEY)
    try {
      await withDbRetry(
        (db) =>
          new Promise<void>((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite')
            const store = tx.objectStore(STORE_NAME)
            const settingsEnvelope: StorageEnvelope<LocalSettings> = {
              __v: 1,
              revision: settingsRevision,
              savedAt,
              data: cleanSettings,
            }
            store.put(settingsEnvelope, SETTINGS_KEY)
            if (hasCreds) {
              const credsEnvelope: StorageEnvelope<SyncCredentials> = {
                __v: 1,
                revision: credsRevision,
                savedAt,
                data: cleanCreds,
              }
              store.put(credsEnvelope, SYNC_CREDS_KEY)
            } else {
              store.delete(SYNC_CREDS_KEY)
            }
            tx.oncomplete = () => resolve()
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB bundle write failed'))
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB bundle write aborted'))
          }),
      )
    } catch (err) {
      if (!hasCreds && isIdbUnavailableError(err)) {
        persistThemePreference(normalizeThemeMode(cleanSettings.theme))
        const localSaved = writeLocalStorageRaw(SETTINGS_PREFS_LOCAL_KEY, {
          __v: 1,
          revision: settingsRevision,
          savedAt,
          data: cleanSettings,
        } satisfies StorageEnvelope<LocalSettings>)
        if (localSaved) {
          observeRevision(SETTINGS_KEY, settingsRevision)
          broadcastStorageUpdated(SETTINGS_KEY, settingsRevision)
          return
        }
      }
      const detail = err instanceof Error && err.message ? `：${err.message}` : ''
      throw new Error(`当前浏览器 IndexedDB 不可用，无法原子保存同步配置与本机密钥，原有配置保持不变${detail}`, {
        cause: err,
      })
    }

    observeRevision(SETTINGS_KEY, settingsRevision)
    observeRevision(SYNC_CREDS_KEY, credsRevision)
    persistThemePreference(normalizeThemeMode(cleanSettings.theme))
    writeLocalStorageRaw(SETTINGS_PREFS_LOCAL_KEY, {
      __v: 1,
      revision: settingsRevision,
      savedAt,
      data: cleanSettings,
    } satisfies StorageEnvelope<LocalSettings>)
    broadcastStorageUpdated(SETTINGS_KEY, settingsRevision)
    broadcastStorageUpdated(SYNC_CREDS_KEY, credsRevision)
  })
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

export async function resetProgressStorage(): Promise<void> {
  const prevReset = getActiveResetPromise()
  const runReset = (async () => {
    if (prevReset) {
      try {
        await prevReset
      } catch {
        // Continue with latest reset
      }
    }
    const previous = newestResetGeneration(readLocalResetGeneration(), getProgressResetGeneration())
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
    await clearProgressDropQuarantine()
    // Only cancel queued writes after the reset actually committed, so a failed
    // reset (for example IDB disk/quota errors) does not discard pending edits.
    cancelPendingProgressWrites()
    setProgressResetGeneration(generation)
    broadcastProgressReset(generation)
  })()
  setActiveResetPromise(runReset)
  try {
    await runReset
  } finally {
    if (getActiveResetPromise() === runReset) {
      setActiveResetPromise(null)
    }
  }
}

export function resetStorageStateForTests(): void {
  resetIdbClientForTests()
  resetWriteQueueStateForTests()
  closeBroadcastChannelForTests()
}
