import type {
  FontScale,
  LocalSettings,
  PendingCloudClear,
  SyncCredentials,
  SyncTargetBinding,
  SyncableProgress,
  ThemeMode,
} from '../types'
import { formatRecoverySnapshotJson, parseImportedBackupWithReport } from './backupSnapshot'
import {
  STORE_NAME,
  type StorageEnvelope,
  getResetGeneration,
  hasIndexedDb,
  idbDeleteRaw,
  idbGetRaw,
  idbPutRaw,
  idbUpdateRaw,
  isIdbUnavailableError,
  readLocalStorageRaw,
  readLocalStorageString,
  removeLocalStorageItem,
  resetIdbClientForTests,
  unwrapEnvelope,
  withDbRetry,
  writeLocalStorageRaw,
} from './idbClient'
import { canonicalProgressFingerprint, createEmptyProgress, mergeProgress, sanitizeProgressWithReport } from './merge'

export { parseImportedBackupWithReport }

const PROGRESS_KEY = 'progress-v1'
const SETTINGS_KEY = 'settings-v1'
const SYNC_CREDS_KEY = 'sync-creds-v1'
const PENDING_CLOUD_CLEAR_KEY = 'pending-cloud-clear-v1'
const PENDING_CLOUD_CLEARS_KEY = 'pending-cloud-clears-v2'

export const THEME_LOCAL_KEY = 'learnloop:theme'
export const LEGACY_SETTINGS_LOCAL_KEY = 'learnloop:settings-v1'
export const SETTINGS_PREFS_LOCAL_KEY = 'learnloop:prefs-v1'
const PROGRESS_LOCAL_KEY = `learnloop:${PROGRESS_KEY}`
export const PENDING_CLOUD_CLEAR_LOCAL_KEY = 'learnloop:pending-cloud-clear-v1'
const PENDING_CLOUD_CLEAR_LOCAL_PREFIX = 'learnloop:pending-cloud-clear-v2:'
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
  generation?: string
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
  postProgressChannelMessage({ type: 'progress-reset', generation: progressGeneration })
}

function newestResetGeneration(a?: string, b?: string): string | undefined {
  return !a || (b && b > a) ? b : a
}

function readLocalResetGeneration(): string | undefined {
  return getResetGeneration(readLocalStorageString(PROGRESS_RESET_SIGNAL_KEY))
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
  const cleanups: Array<() => void> = []
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(PROGRESS_CHANNEL_NAME)
      ch.onmessage = (event: MessageEvent) => {
        const msg = event.data as { type?: string; revision?: number; senderId?: string; generation?: string } | null
        if (!msg || msg.senderId === TAB_INSTANCE_ID) return
        if (msg.type === 'progress-updated') {
          if (typeof msg.revision === 'number') {
            observeRevision(PROGRESS_KEY, msg.revision)
          }
          onExternalChange('update')
        } else if (msg.type === 'progress-reset') {
          const generation = getResetGeneration(msg.generation)
          if (generation && progressGeneration && generation <= progressGeneration) return
          progressGeneration = newestResetGeneration(progressGeneration, generation)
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
        const generation = getResetGeneration(e.newValue)
        if (generation && progressGeneration && generation <= progressGeneration) return
        progressGeneration = newestResetGeneration(progressGeneration, generation)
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

export function normalizeThemeMode(value: unknown): ThemeMode {
  if (value === 'dark' || value === 'light' || value === 'system') return value
  return 'light'
}

function persistThemePreference(theme: ThemeMode): void {
  try {
    globalThis.localStorage?.setItem(THEME_LOCAL_KEY, theme)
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
  const theme: ThemeMode = normalizeThemeMode(obj.theme)
  const defaultMode = obj.defaultMode === 'study' ? 'study' : 'exam'
  const fontScale: FontScale | undefined =
    obj.fontScale === 'large' || obj.fontScale === 'xlarge' ? obj.fontScale : undefined
  const rawStarredTables = Array.isArray(obj.starredTableIds) ? obj.starredTableIds : []
  const starredTableIds: string[] = []
  const seenTableIds = new Set<string>()
  for (const item of rawStarredTables) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 160 || seenTableIds.has(trimmed)) continue
    seenTableIds.add(trimmed)
    starredTableIds.push(trimmed)
    if (starredTableIds.length >= 500) break
  }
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
      typeof obj.autoSyncOnSubmit === 'boolean' ? obj.autoSyncOnSubmit : DEFAULT_LOCAL_SETTINGS.autoSyncOnSubmit,
    defaultMode,
    theme,
    ...(fontScale ? { fontScale } : {}),
    ...(typeof obj.lastSyncedAt === 'number' && Number.isFinite(obj.lastSyncedAt)
      ? { lastSyncedAt: obj.lastSyncedAt }
      : {}),
    ...(obj.shuffleQuestions === true ? { shuffleQuestions: true } : {}),
    ...(obj.shuffleOptions === true ? { shuffleOptions: true } : {}),
    ...(obj.autoAdvanceOnCorrect === true ? { autoAdvanceOnCorrect: true } : {}),
    ...(obj.disableCharacterShortcuts === true ? { disableCharacterShortcuts: true } : {}),
    ...(starredTableIds.length > 0 ? { starredTableIds } : {}),
  }
}

function sanitizeCredentials(raw: unknown): SyncCredentials {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    githubToken: typeof obj.githubToken === 'string' ? obj.githubToken.trim() : '',
    syncPassphrase: typeof obj.syncPassphrase === 'string' ? obj.syncPassphrase : '',
  }
}

/**
 * Normalizes the repository coordinates used to bind a persisted cloud-clear intent
 * to the exact remote target where the clear was initiated.
 */
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

/**
 * Shared strict relative path validator for GitHub sync targets and cloud-clear bindings.
 * Rejects empty segments, '.', '..', backslashes, and control characters instead of silently stripping them.
 */
export function normalizeStrictSyncPath(rawPath: string): string | null {
  if (typeof rawPath !== 'string') return null
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.includes('\\') || CONTROL_CHAR_RE.test(trimmed)) return null
  const stripped = trimmed.replace(/^\/+|\/+$/g, '')
  if (!stripped) return null
  const segments = stripped.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null
  return segments.join('/')
}

export function buildSyncTargetBinding(
  settings: Pick<LocalSettings, 'githubOwner' | 'githubRepo' | 'githubBranch' | 'githubPath'>,
): SyncTargetBinding | null {
  const owner = typeof settings.githubOwner === 'string' ? settings.githubOwner.trim() : ''
  const repo = typeof settings.githubRepo === 'string' ? settings.githubRepo.trim() : ''
  const branch = typeof settings.githubBranch === 'string' ? settings.githubBranch.trim() : ''
  const normalizedPath = normalizeStrictSyncPath(settings.githubPath)
  if (!owner || !/^[A-Za-z0-9-]+$/.test(owner)) return null
  if (!repo || !/^[A-Za-z0-9._-]+$/.test(repo) || repo === '.' || repo === '..') return null
  if (
    !branch ||
    branch.includes('\\') ||
    /[\x00-\x20\x7f~^:?*[\]]/.test(branch) ||
    branch.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    return null
  }
  if (!normalizedPath) return null
  return {
    owner,
    repo,
    branch,
    path: normalizedPath,
  }
}

/** Returns true when two sync target bindings refer to the same remote file. */
export function isSameSyncTarget(a: SyncTargetBinding, b: SyncTargetBinding): boolean {
  return (
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.repo.toLowerCase() === b.repo.toLowerCase() &&
    a.branch === b.branch &&
    a.path === b.path
  )
}

export function getCloudClearOperationId(intent: PendingCloudClear): string {
  if (intent.operationId) return intent.operationId
  const { owner, repo, branch, path } = intent.target
  return JSON.stringify([
    owner,
    repo,
    branch,
    path,
    intent.requestedAt,
    intent.includeNotes,
    intent.includeStarred,
    ...(intent.notesRequestedAt || intent.starredRequestedAt
      ? [intent.notesRequestedAt ?? null, intent.starredRequestedAt ?? null]
      : []),
  ])
}

/** Merges two pending cloud-clear intents, preserving flags when targeting the same file. */
export function mergePendingCloudClear(
  existing: PendingCloudClear | null,
  incoming: PendingCloudClear,
): PendingCloudClear {
  if (existing && isSameSyncTarget(existing.target, incoming.target)) {
    const requestedAt = Math.max(existing.requestedAt, incoming.requestedAt)
    const notesRequestedAt = Math.max(
      existing.includeNotes ? (existing.notesRequestedAt ?? existing.requestedAt) : 0,
      incoming.includeNotes ? (incoming.notesRequestedAt ?? incoming.requestedAt) : 0,
    )
    const starredRequestedAt = Math.max(
      existing.includeStarred ? (existing.starredRequestedAt ?? existing.requestedAt) : 0,
      incoming.includeStarred ? (incoming.starredRequestedAt ?? incoming.requestedAt) : 0,
    )
    return {
      target: incoming.target,
      includeNotes: notesRequestedAt > 0,
      includeStarred: starredRequestedAt > 0,
      requestedAt,
      ...(notesRequestedAt > 0 && notesRequestedAt < requestedAt ? { notesRequestedAt } : {}),
      ...(starredRequestedAt > 0 && starredRequestedAt < requestedAt ? { starredRequestedAt } : {}),
    }
  }
  return {
    ...incoming,
    target: { ...incoming.target },
    includeNotes: Boolean(incoming.includeNotes),
    includeStarred: Boolean(incoming.includeStarred),
    requestedAt: incoming.requestedAt,
  }
}

/** Validates and normalizes an untrusted persisted PendingCloudClear record. */
export function sanitizePendingCloudClear(raw: unknown): PendingCloudClear | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (!obj.target || typeof obj.target !== 'object' || Array.isArray(obj.target)) return null
  const t = obj.target as Record<string, unknown>
  const target = buildSyncTargetBinding({
    githubOwner: typeof t.owner === 'string' ? t.owner : '',
    githubRepo: typeof t.repo === 'string' ? t.repo : '',
    githubBranch: typeof t.branch === 'string' ? t.branch : '',
    githubPath: typeof t.path === 'string' ? t.path : '',
  })
  if (!target) return null
  if (typeof obj.includeNotes !== 'boolean' || typeof obj.includeStarred !== 'boolean') {
    return null
  }
  if (typeof obj.requestedAt !== 'number' || !Number.isFinite(obj.requestedAt) || obj.requestedAt <= 0) {
    return null
  }
  const requestedAt = Math.floor(obj.requestedAt)
  const scopeTimestamps = [obj.notesRequestedAt, obj.starredRequestedAt]
  if (
    scopeTimestamps.some(
      (value) =>
        value !== undefined &&
        (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > requestedAt),
    )
  ) {
    return null
  }
  return {
    target,
    ...(typeof obj.operationId === 'string' && /^clear-[a-f0-9-]+$/i.test(obj.operationId)
      ? { operationId: obj.operationId }
      : {}),
    includeNotes: obj.includeNotes,
    includeStarred: obj.includeStarred,
    requestedAt,
    ...(obj.includeNotes && typeof obj.notesRequestedAt === 'number' ? { notesRequestedAt: obj.notesRequestedAt } : {}),
    ...(obj.includeStarred && typeof obj.starredRequestedAt === 'number'
      ? { starredRequestedAt: obj.starredRequestedAt }
      : {}),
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
              broadcastProgressReset()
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
  const candidates: Array<{
    data: PendingCloudClear
    revision: number
    updatedAt: number
    savedAt: number
  }> = []

  try {
    const idbRaw = await idbGetRaw(PENDING_CLOUD_CLEAR_KEY)
    const unwrapped = unwrapEnvelope<unknown>(idbRaw)
    if (unwrapped) {
      const valid = sanitizePendingCloudClear(unwrapped.data)
      if (valid) {
        candidates.push({
          data: valid,
          revision: unwrapped.revision,
          updatedAt: valid.requestedAt,
          savedAt: unwrapped.savedAt,
        })
      }
    }
  } catch {
    // Fall back to localStorage mirror below
  }

  const localRaw = readLocalStorageRaw(PENDING_CLOUD_CLEAR_LOCAL_KEY)
  const localUnwrapped = unwrapEnvelope<unknown>(localRaw)
  if (localUnwrapped) {
    const valid = sanitizePendingCloudClear(localUnwrapped.data)
    if (valid) {
      candidates.push({
        data: valid,
        revision: localUnwrapped.revision,
        updatedAt: valid.requestedAt,
        savedAt: localUnwrapped.savedAt,
      })
    }
  }

  const winner = pickNewerCandidate(candidates)
  if (winner) {
    observeRevision(PENDING_CLOUD_CLEAR_KEY, winner.revision)
    return winner.data
  }
  return null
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

function sanitizeCloudClearOperations(raw: unknown): PendingCloudClear[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map(sanitizePendingCloudClear)
    .filter((intent): intent is PendingCloudClear => Boolean(intent?.operationId))
}

export async function loadCloudClearOperations(): Promise<PendingCloudClear[]> {
  const operations = new Map<string, PendingCloudClear>()
  const legacy = await loadPendingCloudClear()
  if (legacy) operations.set(getCloudClearOperationId(legacy), legacy)
  try {
    for (const intent of sanitizeCloudClearOperations(await idbGetRaw(PENDING_CLOUD_CLEARS_KEY))) {
      operations.set(getCloudClearOperationId(intent), intent)
    }
  } catch {
    // The local mirror also carries independently keyed operations.
  }
  try {
    const storage = globalThis.localStorage
    for (let i = 0; storage && i < storage.length; i++) {
      const key = storage.key(i)
      if (!key?.startsWith(PENDING_CLOUD_CLEAR_LOCAL_PREFIX)) continue
      const intent = sanitizePendingCloudClear(readLocalStorageRaw(key))
      if (intent?.operationId && key === PENDING_CLOUD_CLEAR_LOCAL_PREFIX + intent.operationId) {
        operations.set(intent.operationId, intent)
      }
    }
  } catch {
    // IndexedDB remains the primary store.
  }
  return Array.from(operations.values())
}

export async function saveCloudClearOperation(intent: PendingCloudClear): Promise<void> {
  const clean = sanitizePendingCloudClear(intent)
  if (!clean?.operationId) throw new Error('无效的待清除云端同步意图')
  let idbSaved = false
  try {
    await idbUpdateRaw(PENDING_CLOUD_CLEARS_KEY, (raw) => {
      const existing = sanitizeCloudClearOperations(raw)
      return [...existing.filter((item) => item.operationId !== clean.operationId), clean]
    })
    idbSaved = true
  } catch {
    // A separate local key prevents concurrent confirmations from overwriting each other.
  }
  const localSaved = writeLocalStorageRaw(PENDING_CLOUD_CLEAR_LOCAL_PREFIX + clean.operationId, clean)
  if (!idbSaved && !localSaved) throw new Error('无法保存云端清除请求，请检查浏览器存储后重试')
}

export async function acknowledgeCloudClearOperation(intent: PendingCloudClear): Promise<void> {
  const operationId = getCloudClearOperationId(intent)
  try {
    if (intent.operationId) {
      await idbUpdateRaw(PENDING_CLOUD_CLEARS_KEY, (raw) =>
        sanitizeCloudClearOperations(raw).filter((item) => item.operationId !== operationId),
      )
    } else {
      await idbUpdateRaw(PENDING_CLOUD_CLEAR_KEY, (raw) => {
        const existing = sanitizePendingCloudClear(unwrapEnvelope<unknown>(raw)?.data)
        return existing && getCloudClearOperationId(existing) === operationId ? undefined : raw
      })
    }
  } catch (error) {
    if (!isIdbUnavailableError(error)) throw error
  }

  const key = intent.operationId ? PENDING_CLOUD_CLEAR_LOCAL_PREFIX + intent.operationId : PENDING_CLOUD_CLEAR_LOCAL_KEY
  const existing = intent.operationId
    ? sanitizePendingCloudClear(readLocalStorageRaw(key))
    : sanitizePendingCloudClear(unwrapEnvelope<unknown>(readLocalStorageRaw(key))?.data)
  if ((!existing || getCloudClearOperationId(existing) === operationId) && !removeLocalStorageItem(key)) {
    throw new Error('无法安全移除已执行的云端清除标记')
  }
  if (intent.operationId) {
    const legacyExisting = sanitizePendingCloudClear(
      unwrapEnvelope<unknown>(readLocalStorageRaw(PENDING_CLOUD_CLEAR_LOCAL_KEY))?.data,
    )
    if (legacyExisting && getCloudClearOperationId(legacyExisting) === operationId) {
      removeLocalStorageItem(PENDING_CLOUD_CLEAR_LOCAL_KEY)
    }
    try {
      await idbUpdateRaw(PENDING_CLOUD_CLEAR_KEY, (raw) => {
        const legacyIdb = sanitizePendingCloudClear(unwrapEnvelope<unknown>(raw)?.data)
        return legacyIdb && getCloudClearOperationId(legacyIdb) === operationId ? undefined : raw
      })
    } catch (error) {
      if (!isIdbUnavailableError(error)) throw error
    }
  }
}

export async function loadSettings(): Promise<LocalSettings> {
  let migratedTheme: ThemeMode | undefined

  // Purge legacy localStorage settings blob that could previously hold githubToken
  const legacyRaw = readLocalStorageString(LEGACY_SETTINGS_LOCAL_KEY)
  if (legacyRaw !== null) {
    try {
      const parsed = JSON.parse(legacyRaw) as Record<string, unknown> | null
      if (parsed && (parsed.theme === 'dark' || parsed.theme === 'light' || parsed.theme === 'system')) {
        migratedTheme = parsed.theme
      }
    } catch {
      // Ignore malformed legacy data and purge it below.
    }
    removeLocalStorageItem(LEGACY_SETTINGS_LOCAL_KEY)
  }
  const storedTheme = readLocalStorageString(THEME_LOCAL_KEY)
  if (storedTheme === 'dark' || storedTheme === 'light' || storedTheme === 'system') {
    migratedTheme = storedTheme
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
      const legacyToken = rawObj && typeof rawObj.githubToken === 'string' ? rawObj.githubToken.trim() : ''
      const hasLegacySecrets =
        rawObj && typeof rawObj === 'object' && ('githubToken' in rawObj || 'syncPassphrase' in rawObj)

      let migratedOk = true
      if (legacyToken) {
        try {
          const credsRaw = await idbGetRaw(SYNC_CREDS_KEY)
          const credsUnwrapped = unwrapEnvelope<unknown>(credsRaw)
          if (credsUnwrapped) {
            observeRevision(SYNC_CREDS_KEY, credsUnwrapped.revision)
          }
          const existingCreds = credsUnwrapped
            ? sanitizeCredentials(credsUnwrapped.data)
            : { githubToken: '', syncPassphrase: '' }
          if (!existingCreds.githubToken) {
            await saveSyncCredentials({
              githubToken: legacyToken,
              syncPassphrase: existingCreds.syncPassphrase,
            })
          }
        } catch {
          migratedOk = false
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
    if (rawObj && typeof rawObj === 'object' && ('githubToken' in rawObj || 'syncPassphrase' in rawObj)) {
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

  persistThemePreference(normalizeThemeMode(settings.theme))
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

export async function exportRawStorageSnapshot(): Promise<string> {
  let idbProgress: unknown = null
  let idbSettings: unknown = null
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
    broadcastProgressReset()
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
  if (sharedBroadcastChannel) {
    try {
      sharedBroadcastChannel.close()
    } catch {
      // Ignore close error
    }
    sharedBroadcastChannel = null
  }
}
