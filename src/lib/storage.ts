import type { FontScale, LocalSettings, SyncCredentials, SyncableProgress, ThemeMode } from '../types'
import { normalizeSyncPassphrase } from './crypto'
import {
  type SanitizeReport,
  canonicalProgressFingerprint,
  createEmptyProgress,
  mergeProgress,
  sanitizeProgressWithReport,
} from './merge'

const DB_NAME = 'learnloop-pwa-db'
const DB_VERSION = 1
const STORE_NAME = 'kv'
const PROGRESS_KEY = 'progress-v1'
const SETTINGS_KEY = 'settings-v1'
const SYNC_CREDS_KEY = 'sync-creds-v1'

export const THEME_LOCAL_KEY = 'learnloop:theme'
export const LEGACY_SETTINGS_LOCAL_KEY = 'learnloop:settings-v1'
export const SETTINGS_PREFS_LOCAL_KEY = 'learnloop:prefs-v1'
const PROGRESS_LOCAL_KEY = `learnloop:${PROGRESS_KEY}`
export const PROGRESS_RESET_SIGNAL_KEY = 'learnloop:progress-reset-at'
const DELETE_SENTINEL = Symbol('delete')
const PROGRESS_CHANNEL_NAME = 'learnloop-progress-sync'

export const DEFAULT_LOCAL_SETTINGS: LocalSettings = {
  githubOwner: 'vc7k8jhtvc-netizen',
  githubRepo: 'LearnLoop-PWA',
  githubBranch: 'sync',
  githubPath: 'progress.json',
  autoSyncOnSubmit: true,
  defaultMode: 'exam',
  theme: 'light',
}

interface StorageEnvelope<T> {
  __v: 1
  revision: number
  savedAt: number
  data: T
}

export interface SaveProgressResult {
  idbSaved: boolean
  localSaved: boolean
  revision: number
  data?: SyncableProgress
  mergedExternal?: boolean
}

let dbPromise: Promise<IDBDatabase> | null = null
const revisionsByKey = new Map<string, number>()
let appliedProgressRevision = 0
let hasAppliedProgressRevision = false
let progressResetEpoch = 0
let sharedBroadcastChannel: BroadcastChannel | null = null
const TAB_INSTANCE_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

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
  resolve: (res: SaveProgressResult) => void
  reject: (err: Error) => void
}

export type ProgressChangeKind = 'update' | 'reset'

function getSharedBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  if (sharedBroadcastChannel) return sharedBroadcastChannel
  try {
    sharedBroadcastChannel = new BroadcastChannel(PROGRESS_CHANNEL_NAME)
    return sharedBroadcastChannel
  } catch {
    return null
  }
}

function postProgressChannelMessage(payload: Record<string, unknown>): void {
  const ch = getSharedBroadcastChannel()
  if (!ch) return
  try {
    ch.postMessage({ ...payload, senderId: TAB_INSTANCE_ID })
  } catch {
    try {
      ch.close()
    } catch {
      // Ignore close failure
    }
    sharedBroadcastChannel = null
  }
}

function broadcastProgressUpdated(revision: number): void {
  postProgressChannelMessage({ type: 'progress-updated', revision })
}

function broadcastProgressReset(): void {
  postProgressChannelMessage({ type: 'progress-reset' })
}

const pendingWrites = new Map<string, PendingWrite[]>()
let writeLoopRunning = false

function cancelPendingProgressWrites(): void {
  progressResetEpoch += 1
  revisionsByKey.delete(PROGRESS_KEY)
  appliedProgressRevision = 0
  hasAppliedProgressRevision = false
  const queuedProgress = pendingWrites.get(PROGRESS_KEY)
  if (queuedProgress) {
    pendingWrites.delete(PROGRESS_KEY)
    const cancelErr = new Error('本地进度已重置，已取消待写入任务')
    for (const item of queuedProgress) item.reject(cancelErr)
  }
}

export function subscribeProgressChanges(
  onExternalChange: (kind: ProgressChangeKind) => void,
): () => void {
  const cleanups: Array<() => void> = []
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(PROGRESS_CHANNEL_NAME)
      ch.onmessage = (event: MessageEvent) => {
        const msg = event.data as { type?: string; revision?: number; senderId?: string } | null
        if (!msg || msg.senderId === TAB_INSTANCE_ID) return
        if (msg.type === 'progress-updated') {
          if (typeof msg.revision === 'number') {
            observeRevision(PROGRESS_KEY, msg.revision)
          }
          onExternalChange('update')
        } else if (msg.type === 'progress-reset') {
          cancelPendingProgressWrites()
          onExternalChange('reset')
        }
      }
      cleanups.push(() => ch.close())
    } catch {
      // Ignore restricted BroadcastChannel environments
    }
  }
  if (typeof window !== 'undefined') {
    const onStorage = (e: StorageEvent) => {
      if (e.key === PROGRESS_RESET_SIGNAL_KEY && e.newValue) {
        cancelPendingProgressWrites()
        onExternalChange('reset')
        return
      }
      if (e.key === PROGRESS_LOCAL_KEY) {
        if (e.newValue === null) {
          // Do not treat localStorage quota purge of the fallback mirror as a progress reset
          onExternalChange('update')
          return
        }
        try {
          const parsed = JSON.parse(e.newValue) as unknown
          const unwrapped = unwrapEnvelope<unknown>(parsed)
          if (unwrapped) {
            observeRevision(PROGRESS_KEY, unwrapped.revision)
          }
        } catch {
          // Ignore malformed mirror payload
        }
        onExternalChange('update')
      }
    }
    window.addEventListener('storage', onStorage)
    cleanups.push(() => window.removeEventListener('storage', onStorage))
  }
  return () => {
    for (const fn of cleanups) fn()
  }
}

function isEnvelope<T>(raw: unknown): raw is StorageEnvelope<T> {
  if (!raw || typeof raw !== 'object') return false
  const obj = raw as Record<string, unknown>
  return (
    obj.__v === 1 &&
    typeof obj.revision === 'number' &&
    typeof obj.savedAt === 'number' &&
    'data' in obj
  )
}

function unwrapEnvelope<T>(raw: unknown): {
  data: T
  revision: number
  savedAt: number
  wrapped: boolean
} | null {
  if (raw === undefined || raw === null) return null
  if (isEnvelope<T>(raw)) {
    return {
      data: raw.data,
      revision: raw.revision,
      savedAt: raw.savedAt,
      wrapped: true,
    }
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    return {
      data: raw as T,
      revision: 0,
      savedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : 0,
      wrapped: false,
    }
  }
  return null
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDb(): Promise<IDBDatabase> {
  if (!hasIndexedDb()) {
    return Promise.reject(new Error('IndexedDB unavailable'))
  }
  if (dbPromise) return dbPromise

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME)
      }
    }
    req.onsuccess = () => {
      const db = req.result
      db.onclose = () => {
        dbPromise = null
      }
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      resolve(db)
    }
    req.onerror = () => {
      dbPromise = null
      reject(req.error ?? new Error('IndexedDB open failed'))
    }
    req.onblocked = () => {
      dbPromise = null
      reject(new Error('IndexedDB open blocked'))
    }
  })

  return dbPromise
}

function isStaleConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return err.name === 'InvalidStateError' || err.name === 'AbortError'
}

async function withDbRetry<T>(op: (db: IDBDatabase) => Promise<T>): Promise<T> {
  let lastErr: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const db = await openDb()
      return await op(db)
    } catch (err) {
      lastErr = err
      if (attempt === 0 && isStaleConnectionError(err)) {
        dbPromise = null
        continue
      }
      throw err
    }
  }
  throw lastErr
}

async function idbGetRaw(key: string): Promise<unknown> {
  if (!hasIndexedDb()) return undefined
  return withDbRetry(
    (db) =>
      new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly')
        const req = tx.objectStore(STORE_NAME).get(key)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'))
      }),
  )
}

function isIdbUnavailableError(err: unknown): boolean {
  if (!hasIndexedDb()) return true
  return (
    err instanceof Error &&
    (err.name === 'SecurityError' ||
      err.name === 'InvalidStateError' ||
      err.message === 'IndexedDB unavailable' ||
      err.message === 'IndexedDB open failed' ||
      err.message === 'IndexedDB open blocked')
  )
}

async function idbPutRaw(key: string, value: unknown): Promise<void> {
  if (!hasIndexedDb()) {
    throw new Error('IndexedDB unavailable')
  }
  await withDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).put(value, key)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'))
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'))
      }),
  )
}

async function idbPutProgressMerged(
  progress: SyncableProgress,
  baseAppliedRev: number,
  hasApplied: boolean,
  minNextRev: number,
): Promise<{
  data: SyncableProgress
  revision: number
  savedAt: number
  mergedExternal: boolean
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
      }>((resolve, reject) => {
        let settled = false
        let putSucceeded = false
        let txCompleted = false
        let resolvedPayload: {
          data: SyncableProgress
          revision: number
          savedAt: number
          mergedExternal: boolean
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
            const existingUnwrapped = unwrapEnvelope<unknown>(getReq.result)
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
            const finalRevision = Math.max(
              existingUnwrapped ? existingUnwrapped.revision + 1 : 0,
              minNextRev,
            )
            const savedAt = Date.now()
            const envelope: StorageEnvelope<SyncableProgress> = {
              __v: 1,
              revision: finalRevision,
              savedAt,
              data: finalData,
            }
            resolvedPayload = {
              data: finalData,
              revision: finalRevision,
              savedAt,
              mergedExternal,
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

async function idbDeleteRaw(key: string): Promise<void> {
  if (!hasIndexedDb()) {
    throw new Error('IndexedDB unavailable')
  }
  await withDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).delete(key)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'))
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete aborted'))
      }),
  )
}

function readLocalStorageRaw(storageKey: string): unknown {
  if (typeof localStorage === 'undefined') return undefined
  try {
    const raw = localStorage.getItem(storageKey)
    return raw ? JSON.parse(raw) : undefined
  } catch {
    return undefined
  }
}

function writeLocalStorageRaw(storageKey: string, value: unknown): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    localStorage.setItem(storageKey, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function persistThemePreference(theme: ThemeMode): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(THEME_LOCAL_KEY, theme)
  } catch {
    // Ignore storage quota issues for lightweight theme hint
  }
}

function sanitizeProgressSnapshot(raw: unknown): SyncableProgress | null {
  try {
    return sanitizeProgressWithReport(raw).progress
  } catch {
    return null
  }
}

export function sanitizeSettingsForStorage(raw: unknown): LocalSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const theme: ThemeMode = obj.theme === 'dark' ? 'dark' : 'light'
  const defaultMode = obj.defaultMode === 'study' ? 'study' : 'exam'
  const fontScale: FontScale | undefined =
    obj.fontScale === 'large' || obj.fontScale === 'xlarge' ? obj.fontScale : undefined
  return {
    githubOwner:
      typeof obj.githubOwner === 'string' && obj.githubOwner.trim()
        ? obj.githubOwner.trim()
        : DEFAULT_LOCAL_SETTINGS.githubOwner,
    githubRepo:
      typeof obj.githubRepo === 'string' && obj.githubRepo.trim()
        ? obj.githubRepo.trim()
        : DEFAULT_LOCAL_SETTINGS.githubRepo,
    githubBranch:
      typeof obj.githubBranch === 'string' && obj.githubBranch.trim()
        ? obj.githubBranch.trim()
        : DEFAULT_LOCAL_SETTINGS.githubBranch,
    githubPath:
      typeof obj.githubPath === 'string' && obj.githubPath.trim()
        ? obj.githubPath.trim()
        : DEFAULT_LOCAL_SETTINGS.githubPath,
    autoSyncOnSubmit:
      typeof obj.autoSyncOnSubmit === 'boolean'
        ? obj.autoSyncOnSubmit
        : DEFAULT_LOCAL_SETTINGS.autoSyncOnSubmit,
    defaultMode,
    theme,
    ...(fontScale ? { fontScale } : {}),
    ...(typeof obj.lastSyncedAt === 'number' && Number.isFinite(obj.lastSyncedAt)
      ? { lastSyncedAt: obj.lastSyncedAt }
      : {}),
    ...(obj.shuffleQuestions === true ? { shuffleQuestions: true } : {}),
    ...(obj.shuffleOptions === true ? { shuffleOptions: true } : {}),
    ...(obj.autoAdvanceOnCorrect === true ? { autoAdvanceOnCorrect: true } : {}),
  }
}

function sanitizeCredentials(raw: unknown): SyncCredentials {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    githubToken: typeof obj.githubToken === 'string' ? obj.githubToken.trim() : '',
    syncPassphrase: normalizeSyncPassphrase(obj.syncPassphrase),
  }
}

function pickNewerCandidate<T>(
  candidates: Array<{
    data: T
    revision: number
    updatedAt: number
    savedAt: number
  }>,
): { data: T; revision: number } | null {
  if (candidates.length === 0) return null
  candidates.sort((a, b) => {
    if (a.revision !== b.revision) return b.revision - a.revision
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt
    return b.savedAt - a.savedAt
  })
  return { data: candidates[0].data, revision: candidates[0].revision }
}

async function flushWriteQueue(): Promise<void> {
  if (writeLoopRunning) return
  writeLoopRunning = true
  try {
    while (pendingWrites.size > 0) {
      const entries = Array.from(pendingWrites.entries())
      pendingWrites.clear()
      for (const [key, batch] of entries) {
        const latest = batch[batch.length - 1]
        const isDelete = latest.value === DELETE_SENTINEL
        if (key === PROGRESS_KEY && !isDelete && latest.epoch !== progressResetEpoch) {
          const err = new Error('本地进度已重置，已取消旧的待写入任务')
          for (const item of batch) item.reject(err)
          continue
        }
        let revision = isDelete && key === PROGRESS_KEY ? 0 : bumpRevision(key)
        let effectiveValue = latest.value
        let effectiveSavedAt = Date.now()
        let mergedExternal = false
        const baseAppliedRev = appliedProgressRevision
        const hasApplied = hasAppliedProgressRevision

        let idbSaved = false
        let localSaved = false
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
            )
            effectiveValue = merged.data
            revision = merged.revision
            effectiveSavedAt = merged.savedAt
            mergedExternal = merged.mergedExternal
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
        if (key === PROGRESS_KEY && !isDelete && latest.epoch !== progressResetEpoch) {
          if (idbSaved) {
            try {
              await idbDeleteRaw(PROGRESS_KEY)
            } catch {
              // Ignore best-effort cleanup failure
            }
          }
          const err = new Error('本地进度已重置，已取消旧的待写入任务')
          for (const item of batch) item.reject(err)
          continue
        }

        const idbUnavailable = isIdbUnavailableError(idbError)

        if (key === PROGRESS_KEY) {
          if (isDelete) {
            if (typeof localStorage !== 'undefined') {
              try {
                localStorage.removeItem(PROGRESS_LOCAL_KEY)
                localSaved = true
              } catch {
                // Ignore restricted storage
              }
            }
          } else {
            if (!idbSaved) {
              const existingLocal = unwrapEnvelope<unknown>(readLocalStorageRaw(PROGRESS_LOCAL_KEY))
              if (
                existingLocal &&
                (!hasApplied || existingLocal.revision > baseAppliedRev)
              ) {
                const existingLocalProgress = sanitizeProgressSnapshot(existingLocal.data)
                if (existingLocalProgress) {
                  effectiveValue = mergeProgress(
                    existingLocalProgress,
                    effectiveValue as SyncableProgress,
                  )
                  mergedExternal = true
                }
                revision = Math.max(existingLocal.revision + 1, revision)
                observeRevision(PROGRESS_KEY, revision)
              }
            }
            const envelope: StorageEnvelope<unknown> = {
              __v: 1,
              revision,
              savedAt: effectiveSavedAt,
              data: effectiveValue,
            }
            localSaved = writeLocalStorageRaw(PROGRESS_LOCAL_KEY, envelope)
            // Purge stale oversized localStorage mirror when IDB succeeds but localStorage hits quota
            if (idbSaved && !localSaved && typeof localStorage !== 'undefined') {
              try {
                localStorage.removeItem(PROGRESS_LOCAL_KEY)
              } catch {
                // Ignore restricted storage
              }
            }
          }
        } else if (key === SETTINGS_KEY && !isDelete) {
          // Strict allowlist: sanitizeSettingsForStorage strips any token/passphrase before writing prefs
          const settings = sanitizeSettingsForStorage(latest.value)
          persistThemePreference(settings.theme === 'dark' ? 'dark' : 'light')
          const envelope: StorageEnvelope<LocalSettings> = {
            __v: 1,
            revision,
            savedAt: Date.now(),
            data: settings,
          }
          localSaved = writeLocalStorageRaw(SETTINGS_PREFS_LOCAL_KEY, envelope)
        }
        // SYNC_CREDS_KEY is strictly IndexedDB-only and NEVER written to localStorage

        const succeeded =
          key === PROGRESS_KEY
            ? isDelete
              ? true
              : idbSaved || localSaved
            : key === SETTINGS_KEY
              ? idbSaved || localSaved
              : key === SYNC_CREDS_KEY
                ? isDelete
                  ? idbSaved || idbUnavailable
                  : idbSaved
                : idbSaved

        if (!succeeded) {
          const detail =
            idbError instanceof Error && idbError.message !== 'IndexedDB unavailable'
              ? `：${idbError.message}`
              : ''
          const err = new Error(
            key === SYNC_CREDS_KEY
              ? `当前浏览器环境不支持或禁止访问 IndexedDB，无法在本机持久化同步密钥${detail}`
              : `无法将学习数据保存到本地浏览器存储，请检查浏览器存储空间与权限${detail}`,
          )
          for (const item of batch) item.reject(err)
        } else {
          if (key === PROGRESS_KEY) {
            if (isDelete) {
              broadcastProgressReset()
            } else {
              if (!mergedExternal) {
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
      }
    }
  } finally {
    writeLoopRunning = false
    if (pendingWrites.size > 0) {
      void flushWriteQueue()
    }
  }
}

function enqueueWrite(key: string, value: unknown): Promise<SaveProgressResult> {
  const epoch = progressResetEpoch
  return new Promise<SaveProgressResult>((resolve, reject) => {
    const queue = pendingWrites.get(key) ?? []
    queue.push({ value, epoch, resolve, reject })
    pendingWrites.set(key, queue)
    void flushWriteQueue()
  })
}

export async function loadProgress(): Promise<SyncableProgress> {
  const candidates: Array<{
    data: SyncableProgress
    revision: number
    updatedAt: number
    savedAt: number
  }> = []

  try {
    const idbRaw = await idbGetRaw(PROGRESS_KEY)
    const unwrapped = unwrapEnvelope<unknown>(idbRaw)
    if (unwrapped) {
      const valid = sanitizeProgressSnapshot(unwrapped.data)
      if (valid) {
        candidates.push({
          data: valid,
          revision: unwrapped.revision,
          updatedAt: valid.updatedAt,
          savedAt: unwrapped.savedAt,
        })
      }
    }
  } catch {
    // Fall back to localStorage mirror below
  }

  const localRaw = readLocalStorageRaw(PROGRESS_LOCAL_KEY)
  const localUnwrapped = unwrapEnvelope<unknown>(localRaw)
  if (localUnwrapped) {
    const valid = sanitizeProgressSnapshot(localUnwrapped.data)
    if (valid) {
      candidates.push({
        data: valid,
        revision: localUnwrapped.revision,
        updatedAt: valid.updatedAt,
        savedAt: localUnwrapped.savedAt,
      })
    }
  }

  const winner = pickNewerCandidate(candidates)
  if (winner) {
    observeRevision(PROGRESS_KEY, winner.revision)
    acknowledgeProgressRevision(winner.revision)
    return winner.data
  }
  appliedProgressRevision = 0
  hasAppliedProgressRevision = true
  return createEmptyProgress()
}

export async function saveProgress(progress: SyncableProgress): Promise<SaveProgressResult> {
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

export async function loadSettings(): Promise<LocalSettings> {
  let migratedTheme: ThemeMode | undefined

  // Purge legacy localStorage settings blob that could previously hold githubToken
  if (typeof localStorage !== 'undefined') {
    try {
      const legacyRaw = localStorage.getItem(LEGACY_SETTINGS_LOCAL_KEY)
      if (legacyRaw !== null) {
        try {
          const parsed = JSON.parse(legacyRaw) as Record<string, unknown> | null
          if (parsed && (parsed.theme === 'dark' || parsed.theme === 'light')) {
            migratedTheme = parsed.theme
          }
        } catch {
          // Ignore malformed legacy entry; purge it unconditionally
        }
        localStorage.removeItem(LEGACY_SETTINGS_LOCAL_KEY)
      }
      const storedTheme = localStorage.getItem(THEME_LOCAL_KEY)
      if (storedTheme === 'dark' || storedTheme === 'light') {
        migratedTheme = storedTheme
      }
    } catch {
      // Ignore restricted storage access
    }
  }

  const candidates: Array<{
    data: LocalSettings
    revision: number
    updatedAt: number
    savedAt: number
  }> = []

  let idbNeedsScrub = false
  let localNeedsScrub = false

  try {
    const idbRaw = await idbGetRaw(SETTINGS_KEY)
    const unwrapped = unwrapEnvelope<Record<string, unknown>>(idbRaw)
    if (unwrapped) {
      const rawObj = unwrapped.data
      const legacyToken =
        rawObj && typeof rawObj.githubToken === 'string' ? rawObj.githubToken.trim() : ''
      const hasLegacySecrets =
        rawObj &&
        typeof rawObj === 'object' &&
        ('githubToken' in rawObj || 'syncPassphrase' in rawObj)

      let migratedOk = true
      if (legacyToken) {
        const existingCreds = await loadSyncCredentials()
        if (!existingCreds.githubToken) {
          try {
            await saveSyncCredentials({
              githubToken: legacyToken,
              syncPassphrase: existingCreds.syncPassphrase,
            })
          } catch {
            migratedOk = false
          }
        }
      }

      const cleanIdb = sanitizeSettingsForStorage(rawObj)
      candidates.push({
        data: cleanIdb,
        revision: unwrapped.revision,
        updatedAt: 0,
        savedAt: unwrapped.savedAt,
      })
      if ((hasLegacySecrets || !unwrapped.wrapped) && migratedOk) {
        idbNeedsScrub = true
      }
    }
  } catch {
    // Fall back to localStorage non-secret settings mirror below
  }

  const prefsLocalRaw = readLocalStorageRaw(SETTINGS_PREFS_LOCAL_KEY)
  const prefsUnwrapped = unwrapEnvelope<Record<string, unknown>>(prefsLocalRaw)
  if (prefsUnwrapped) {
    const rawObj = prefsUnwrapped.data
    const cleanLocal = sanitizeSettingsForStorage(rawObj)
    if (
      rawObj &&
      typeof rawObj === 'object' &&
      ('githubToken' in rawObj || 'syncPassphrase' in rawObj)
    ) {
      localNeedsScrub = true
    }
    candidates.push({
      data: cleanLocal,
      revision: prefsUnwrapped.revision,
      updatedAt: 0,
      savedAt: prefsUnwrapped.savedAt,
    })
  }

  let settings: LocalSettings = {
    ...DEFAULT_LOCAL_SETTINGS,
    ...(migratedTheme ? { theme: migratedTheme } : {}),
  }
  const winner = pickNewerCandidate(candidates)
  if (winner) {
    observeRevision(SETTINGS_KEY, winner.revision)
    settings = winner.data
  }

  // Scrub legacy secret fields only after picking the newest candidate across IDB & localStorage
  if (idbNeedsScrub) {
    await enqueueWrite(SETTINGS_KEY, settings).catch(() => {})
  } else if (localNeedsScrub && prefsUnwrapped) {
    writeLocalStorageRaw(SETTINGS_PREFS_LOCAL_KEY, {
      __v: 1,
      revision: winner ? winner.revision : prefsUnwrapped.revision,
      savedAt: Date.now(),
      data: settings,
    })
  }

  persistThemePreference(settings.theme === 'dark' ? 'dark' : 'light')
  return settings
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

function createSafeJsonReplacer(): (this: unknown, key: string, value: unknown) => unknown {
  const ancestors: object[] = []
  return function (this: unknown, _key: string, value: unknown) {
    if (typeof value === 'bigint') {
      return value.toString()
    }
    if (typeof value !== 'object' || value === null) {
      return value
    }
    while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
      ancestors.pop()
    }
    if (ancestors.includes(value)) {
      return '[Circular]'
    }
    ancestors.push(value)
    return value
  }
}

export async function exportRawStorageSnapshot(): Promise<string> {
  let idbProgress: unknown = null
  let idbSettings: unknown = null
  try {
    idbProgress = (await idbGetRaw(PROGRESS_KEY)) ?? null
  } catch {
    idbProgress = null
  }
  try {
    idbSettings = (await idbGetRaw(SETTINGS_KEY)) ?? null
  } catch {
    idbSettings = null
  }
  const localProgress = readLocalStorageRaw(PROGRESS_LOCAL_KEY) ?? null

  // Explicitly exclude sync-creds-v1 so PAT & passphrase never appear in recovery exports
  return (
    JSON.stringify(
      {
        format: 'learnloop-recovery-snapshot',
        exportedAt: new Date().toISOString(),
        idbProgress,
        localProgress,
        idbSettings: idbSettings ? sanitizeSettingsForStorage(unwrapEnvelope(idbSettings)?.data) : null,
      },
      createSafeJsonReplacer(),
      2,
    ) + '\n'
  )
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw)
}

/**
 * Parses either a standard SyncableProgress backup, a StorageEnvelope wrapper,
 * or an ErrorBoundary recovery snapshot container into a sanitized report.
 */
export function parseImportedBackupWithReport(raw: unknown): SanitizeReport {
  if (!isPlainRecord(raw)) {
    return sanitizeProgressWithReport(raw)
  }
  if ('schemaVersion' in raw) {
    return sanitizeProgressWithReport(raw)
  }
  if (raw.format === 'learnloop-recovery-snapshot' || 'idbProgress' in raw || 'localProgress' in raw) {
    const candidates: Array<{ report: SanitizeReport; revision: number; savedAt: number }> = []
    let hasNonEmptySlot = false
    let firstError: unknown = null

    for (const slot of [raw.idbProgress, raw.localProgress]) {
      if (slot === null || slot === undefined) continue
      hasNonEmptySlot = true
      const unwrapped = unwrapEnvelope<unknown>(slot)
      if (!unwrapped) {
        if (!firstError) {
          firstError = new Error('恢复备份中的进度数据格式无效，无法导入')
        }
        continue
      }
      try {
        const report = sanitizeProgressWithReport(unwrapped.data)
        candidates.push({
          report,
          revision: unwrapped.revision,
          savedAt: unwrapped.savedAt,
        })
      } catch (err) {
        if (!firstError) firstError = err
      }
    }

    if (candidates.length === 0) {
      if (!hasNonEmptySlot) {
        throw new Error('恢复备份中不包含可导入的学习进度数据')
      }
      throw firstError instanceof Error
        ? firstError
        : new Error('恢复备份中的进度数据格式无效，无法导入')
    }
    if (candidates.length === 1) {
      return candidates[0].report
    }
    candidates.sort((a, b) => {
      if (a.revision !== b.revision) return b.revision - a.revision
      if (a.report.progress.updatedAt !== b.report.progress.updatedAt) {
        return b.report.progress.updatedAt - a.report.progress.updatedAt
      }
      return b.savedAt - a.savedAt
    })
    const [winner, other] = candidates
    if (
      winner.revision === other.revision &&
      canonicalProgressFingerprint(winner.report.progress) !==
        canonicalProgressFingerprint(other.report.progress)
    ) {
      return {
        ...winner.report,
        progress: mergeProgress(other.report.progress, winner.report.progress),
      }
    }
    return winner.report
  }
  if (isEnvelope(raw)) {
    return sanitizeProgressWithReport(raw.data)
  }
  return sanitizeProgressWithReport(raw)
}

export async function resetProgressStorage(): Promise<void> {
  cancelPendingProgressWrites()
  if (hasIndexedDb()) {
    try {
      await idbDeleteRaw(PROGRESS_KEY)
    } catch (err) {
      if (!isIdbUnavailableError(err)) {
        throw err
      }
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(PROGRESS_RESET_SIGNAL_KEY, `${Date.now()}:${TAB_INSTANCE_ID}`)
    } catch {
      // Ignore restricted storage
    }
    try {
      localStorage.removeItem(PROGRESS_LOCAL_KEY)
    } catch {
      // Ignore restricted storage
    }
  }
  broadcastProgressReset()
}

export function resetStorageStateForTests(): void {
  dbPromise = null
  revisionsByKey.clear()
  appliedProgressRevision = 0
  hasAppliedProgressRevision = false
  progressResetEpoch = 0
  pendingWrites.clear()
  writeLoopRunning = false
  if (sharedBroadcastChannel) {
    try {
      sharedBroadcastChannel.close()
    } catch {
      // Ignore close error
    }
    sharedBroadcastChannel = null
  }
}
