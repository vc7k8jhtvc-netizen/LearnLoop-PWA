import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import { AutoSyncScheduler, getSyncVisualMeta, type AutoSyncTrigger } from '../lib/autoSync'
import { isValidSyncPassphrase } from '../lib/crypto'
import {
  GitHubSyncError,
  RemotePlaintextError,
  clearGitHubSyncCache,
  getSyncRetryAfterMs,
  isRetryableSyncError,
  promotePostClearLocalRecords,
  rotateSyncPassphrase,
  syncWithGitHub,
  type SyncOptions,
  type SyncResult,
} from '../lib/githubSync'
import { type ClearProgressOptions, canonicalProgressFingerprint, mergeProgress } from '../lib/merge'
import {
  acknowledgeProgressRevision,
  acknowledgeCloudClearOperation,
  buildSyncTargetBinding,
  getCloudClearOperationId,
  isSameSyncTarget,
  loadCloudClearOperations,
  saveCloudClearOperation,
  saveProgress,
  type SaveProgressResult,
} from '../lib/storage'
import type { LocalSettings, PendingCloudClear, SyncCredentials, SyncVisualState, SyncableProgress } from '../types'

export const MAX_SYNC_CHAIN_DEPTH = 4

function isNetworkOrAbortError(err: unknown): boolean {
  if (err instanceof TypeError) return true
  if (err instanceof Error && err.name === 'AbortError') return true
  if (err instanceof GitHubSyncError && err.retryable && err.status === undefined) {
    return true
  }
  return false
}

export function hasValidSyncCredentials(creds: SyncCredentials): boolean {
  return creds.githubToken.trim().length > 0 && isValidSyncPassphrase(creds.syncPassphrase)
}

export interface CloudSyncState {
  syncing: boolean
  syncPending: boolean
  syncError: boolean
}

export interface CloudSyncControllerDeps {
  getProgress: () => SyncableProgress
  setProgress: (next: SyncableProgress) => void
  getSettings: () => LocalSettings
  getCredentials: () => SyncCredentials
  persistLastSyncedAt: (syncedAt: number) => Promise<boolean> | boolean
  reconcileActiveRouteAfterMerge: (mergedLatest: SyncableProgress, sourceLabel: string) => void
  onMissingCredentials?: () => void
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
  onStateChange?: (state: CloudSyncState) => void
  syncWithGitHubFn?: (
    local: SyncableProgress,
    settings: LocalSettings,
    credentials: SyncCredentials,
    options?: SyncOptions,
  ) => Promise<SyncResult>
  saveProgressFn?: (progress: SyncableProgress) => Promise<SaveProgressResult | void>
  acknowledgeRevisionFn?: (revision: number) => void
  clearRemoteCacheFn?: () => void
  confirmPlaintextMigrationFn?: () => boolean | Promise<boolean>
  loadPendingCloudClearFn?: () => Promise<PendingCloudClear | PendingCloudClear[] | null>
  savePendingCloudClearFn?: (intent: PendingCloudClear) => Promise<void>
  clearPendingCloudClearFn?: (intent: PendingCloudClear) => Promise<void>
  onPendingClearChange?: (hasActive: boolean) => void
  isOfflineFn?: () => boolean
  isHiddenFn?: () => boolean
}

/**
 * Framework-agnostic cloud sync coordinator that preserves dirty state across
 * concurrent local edits, progress resets, and sync configuration changes.
 */
export class CloudSyncController {
  private readonly deps: CloudSyncControllerDeps
  private scheduler: AutoSyncScheduler | null = null

  private syncing = false
  private syncPending = false
  private syncError = false
  private syncingInFlight = false
  private syncConfigEpoch = 0
  private progressResetEpoch = 0
  private pendingResync: { silent: boolean } | null = null
  private readonly pendingCloudClears = new Map<string, PendingCloudClear>()
  private lastSyncedFingerprint: string | null = null
  private lastSilentErrorMsg: string | null = null

  constructor(deps: CloudSyncControllerDeps) {
    this.deps = deps
  }

  attachScheduler(scheduler: AutoSyncScheduler | null): void {
    this.scheduler = scheduler
    if (scheduler && this.hasActivePendingCloudClear()) {
      scheduler.markDirty()
    }
  }

  getPendingCloudClear(settings = this.deps.getSettings()): PendingCloudClear | null {
    const target = buildSyncTargetBinding(settings)
    if (!target) return null
    let first: PendingCloudClear | null = null
    for (const intent of this.pendingCloudClears.values()) {
      if (isSameSyncTarget(intent.target, target) && (!first || intent.requestedAt < first.requestedAt)) first = intent
    }
    return first
  }

  hasActivePendingCloudClear(settings = this.deps.getSettings()): boolean {
    return this.getPendingCloudClear(settings) !== null
  }

  hydratePendingCloudClear(saved: PendingCloudClear | PendingCloudClear[] | null): void {
    for (const intent of Array.isArray(saved) ? saved : saved ? [saved] : []) {
      this.pendingCloudClears.set(getCloudClearOperationId(intent), intent)
    }
    const active = this.hasActivePendingCloudClear()
    this.deps.onPendingClearChange?.(active)
    if (active) {
      this.scheduler?.markDirty()
      this.setSyncState({ syncPending: true })
    }
  }

  async registerPendingCloudClear(options: ClearProgressOptions, requestedAt = Date.now()): Promise<PendingCloudClear> {
    const target = buildSyncTargetBinding(this.deps.getSettings())
    if (!target) throw new Error('云端同步目标无效，请先检查同步设置')
    const incoming: PendingCloudClear = {
      target,
      operationId: `clear-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`,
      includeNotes: Boolean(options.includeNotes),
      includeStarred: Boolean(options.includeStarred),
      requestedAt,
    }
    await this.deps.savePendingCloudClearFn?.(incoming)
    this.hydratePendingCloudClear(incoming)
    return incoming
  }

  getState(): CloudSyncState {
    return {
      syncing: this.syncing,
      syncPending: this.syncPending,
      syncError: this.syncError,
    }
  }

  getLastSyncedFingerprint(): string | null {
    return this.lastSyncedFingerprint
  }

  private emitState(): void {
    this.deps.onStateChange?.(this.getState())
  }

  private cancelAfterProgressReset(): void {
    const keepDirty = this.hasActivePendingCloudClear() || (this.scheduler?.isDirty() ?? false)
    this.scheduler?.onSyncCancelled({ keepDirty, reschedule: keepDirty })
    this.pendingResync = null
    if (keepDirty) {
      this.scheduler?.markDirty()
    }
    this.setSyncState({ syncPending: keepDirty })
  }

  private setSyncState(patch: Partial<CloudSyncState>): void {
    let changed = false
    if (patch.syncing !== undefined && patch.syncing !== this.syncing) {
      this.syncing = patch.syncing
      changed = true
    }
    if (patch.syncPending !== undefined && patch.syncPending !== this.syncPending) {
      this.syncPending = patch.syncPending
      changed = true
    }
    if (patch.syncError !== undefined && patch.syncError !== this.syncError) {
      this.syncError = patch.syncError
      changed = true
    }
    if (changed) {
      this.emitState()
    }
  }

  async runSync(
    silent = false,
    allowPlaintextMigration = false,
    chainDepth = 0,
    trigger?: AutoSyncTrigger,
    expectedPlaintextSha?: string,
  ): Promise<void> {
    const creds = this.deps.getCredentials()
    const settingsAtStart = this.deps.getSettings()
    const targetAtStart = buildSyncTargetBinding(settingsAtStart)
    if (!hasValidSyncCredentials(creds)) {
      if (!silent) {
        this.deps.onMissingCredentials?.()
      }
      return
    }
    const retryDelay = this.scheduler?.getServerRetryDelay() ?? 0
    if (retryDelay > 0) {
      if (!silent) this.deps.notify(`GitHub 正在限流，请在 ${Math.ceil(retryDelay / 1000)} 秒后重试`, 'info')
      return
    }
    const isOffline = this.deps.isOfflineFn?.() ?? (typeof navigator !== 'undefined' && navigator.onLine === false)
    if (isOffline) {
      if (!silent) {
        this.deps.notify('当前处于离线状态，学习进度已安全暂存在本机，恢复联网后将自动加密同步', 'info')
      }
      return
    }
    if (this.syncingInFlight) {
      this.pendingResync = {
        silent: this.pendingResync ? this.pendingResync.silent && silent : silent,
      }
      return
    }
    if (!silent) {
      this.lastSilentErrorMsg = null
    }
    this.scheduler?.onSyncStarted()
    const syncEpoch = this.syncConfigEpoch
    const resetEpoch = this.progressResetEpoch
    this.syncingInFlight = true
    this.setSyncState({ syncing: true, syncError: false })

    let shouldRetryWithPlaintext = false
    let plaintextRetrySha: string | undefined
    let syncSucceeded = false
    let cancelledByConfig = false

    const syncFn = this.deps.syncWithGitHubFn ?? syncWithGitHub
    const saveFn = this.deps.saveProgressFn ?? saveProgress
    const ackRevFn = this.deps.acknowledgeRevisionFn ?? acknowledgeProgressRevision

    syncFlow: {
      try {
        if (this.deps.loadPendingCloudClearFn) {
          try {
            this.hydratePendingCloudClear(await this.deps.loadPendingCloudClearFn())
          } catch {
            // Ignore storage read error; continue with in-memory pendingCloudClear
          }
        }

        if (this.progressResetEpoch !== resetEpoch) {
          this.cancelAfterProgressReset()
          return
        }
        const currentTarget = buildSyncTargetBinding(this.deps.getSettings())
        if (
          this.syncConfigEpoch !== syncEpoch ||
          (targetAtStart && currentTarget && !isSameSyncTarget(targetAtStart, currentTarget))
        ) {
          cancelledByConfig = true
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({ syncPending: true })
          break syncFlow
        }
        const consumedPendingClear = this.getPendingCloudClear(settingsAtStart)
        const effectiveClearOptions = consumedPendingClear
          ? {
              ...(consumedPendingClear.includeNotes ? { includeNotes: true } : {}),
              ...(consumedPendingClear.includeStarred ? { includeStarred: true } : {}),
            }
          : undefined

        const beforeRequest = this.deps.getProgress()
        const result = await syncFn(beforeRequest, settingsAtStart, creds, {
          allowPlaintextMigration,
          ...(expectedPlaintextSha ? { expectedPlaintextSha } : {}),
          ...(effectiveClearOptions ? { clearOptions: effectiveClearOptions } : {}),
          ...(consumedPendingClear
            ? {
                clearRequestedAt: consumedPendingClear.requestedAt,
                notesRequestedAt: consumedPendingClear.notesRequestedAt,
                starredRequestedAt: consumedPendingClear.starredRequestedAt,
                clearOperationId: getCloudClearOperationId(consumedPendingClear),
              }
            : {}),
        })

        if (this.progressResetEpoch !== resetEpoch) {
          this.cancelAfterProgressReset()
          return
        }
        if (this.syncConfigEpoch !== syncEpoch) {
          cancelledByConfig = true
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({ syncPending: true })
          break syncFlow
        }

        // Re-merge with latest progress to preserve any local edits made while sync was in flight
        const currentProgress = this.deps.getProgress()
        const latestLocal =
          consumedPendingClear && currentProgress !== beforeRequest
            ? promotePostClearLocalRecords(
                currentProgress,
                result.progress,
                consumedPendingClear.requestedAt,
                consumedPendingClear,
                beforeRequest,
              )
            : currentProgress
        const mergedLatest = mergeProgress(latestLocal, result.progress)
        this.deps.setProgress(mergedLatest)

        // Isolate local storage write failures from cloud sync failures so local I/O errors
        // never trip the permanent cloud sync circuit breaker
        let saveResult: SaveProgressResult | void
        try {
          saveResult = await saveFn(mergedLatest)
        } catch (saveErr) {
          if (this.progressResetEpoch !== resetEpoch) {
            this.cancelAfterProgressReset()
            return
          }
          if (this.syncConfigEpoch !== syncEpoch) {
            cancelledByConfig = true
            this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
            this.setSyncState({ syncPending: true })
            break syncFlow
          }
          this.pendingResync = null
          if (this.hasActivePendingCloudClear()) {
            this.scheduler?.markDirty()
          }
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({
            syncPending: this.hasActivePendingCloudClear() || (this.scheduler?.isDirty() ?? true),
          })
          const msg = saveErr instanceof Error ? saveErr.message : '本地保存同步进度失败'
          this.deps.notify(msg, 'error')
          return
        }

        // Re-check reset & config epochs after awaiting local storage write
        if (this.progressResetEpoch !== resetEpoch) {
          this.cancelAfterProgressReset()
          return
        }
        if (this.syncConfigEpoch !== syncEpoch) {
          cancelledByConfig = true
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({ syncPending: true })
          break syncFlow
        }

        if (saveResult?.mergedExternal && saveResult.data) {
          const adopted = mergeProgress(this.deps.getProgress(), saveResult.data)
          this.deps.setProgress(adopted)
          if (
            saveResult.idbSaved &&
            canonicalProgressFingerprint(adopted) === canonicalProgressFingerprint(saveResult.data)
          ) {
            ackRevFn(saveResult.revision)
          }
        }

        // Only clear persisted clear intent once BOTH remote write and local save have succeeded.
        // A failed two-store deletion must keep the in-memory intent so a later sync retries it.
        if (consumedPendingClear) {
          if (this.deps.clearPendingCloudClearFn) {
            try {
              await this.deps.clearPendingCloudClearFn(consumedPendingClear)
            } catch (clearErr) {
              this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
              this.setSyncState({ syncPending: true })
              this.deps.notify(
                clearErr instanceof Error
                  ? `云端记录已清除，但待清除标记未能安全删除：${clearErr.message}`
                  : '云端记录已清除，但待清除标记未能安全删除；下次同步将继续重试',
                'error',
              )
              break syncFlow
            }
          }
          this.pendingCloudClears.delete(getCloudClearOperationId(consumedPendingClear))
          this.deps.onPendingClearChange?.(this.hasActivePendingCloudClear())
          const resetAdvanced = this.progressResetEpoch !== resetEpoch
          const configAdvanced = this.syncConfigEpoch !== syncEpoch
          if (resetAdvanced || configAdvanced) {
            if (resetAdvanced) {
              this.cancelAfterProgressReset()
            } else {
              cancelledByConfig = true
              this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
              this.setSyncState({ syncPending: true })
            }
            break syncFlow
          }
        }

        // Re-read current progress AFTER saveProgress resolves so edits made during local I/O remain dirty
        const latestProgress = this.deps.getProgress()
        this.deps.reconcileActiveRouteAfterMerge(latestProgress, '其他设备')

        const remoteFp = canonicalProgressFingerprint(result.progress)
        const latestFp = canonicalProgressFingerprint(latestProgress)
        this.lastSyncedFingerprint = remoteFp
        this.lastSilentErrorMsg = null
        syncSucceeded = true

        const remainingClearActive = this.hasActivePendingCloudClear()
        if (remainingClearActive) {
          this.pendingResync = {
            silent: this.pendingResync ? this.pendingResync.silent : false,
          }
        }

        const stillDirty = latestFp !== remoteFp || remainingClearActive
        if (stillDirty && chainDepth === 0) {
          this.pendingResync = this.pendingResync ?? { silent: true }
        }
        const pendingQueued = this.pendingResync
        const willChainResync =
          Boolean(pendingQueued) &&
          syncSucceeded &&
          chainDepth < MAX_SYNC_CHAIN_DEPTH &&
          (chainDepth < 1 || !pendingQueued!.silent || remainingClearActive)
        this.scheduler?.onSyncSucceeded({
          pushed: result.pushed,
          stillDirty,
          hasPendingResync: willChainResync,
        })
        this.setSyncState({
          syncPending: remainingClearActive || (this.scheduler?.isDirty() ?? stillDirty),
        })

        void this.deps.persistLastSyncedAt(result.syncedAt)

        if (!silent || result.upgradedFromPlaintext || Boolean(consumedPendingClear)) {
          this.deps.notify(result.summary, result.upgradedFromPlaintext ? 'info' : 'success')
        }
      } catch (err) {
        if (this.progressResetEpoch !== resetEpoch) {
          this.cancelAfterProgressReset()
          return
        }
        if (this.syncConfigEpoch !== syncEpoch) {
          cancelledByConfig = true
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({ syncPending: true })
          break syncFlow
        }
        if (err instanceof RemotePlaintextError && !silent && !allowPlaintextMigration) {
          const confirmFn = this.deps.confirmPlaintextMigrationFn
          shouldRetryWithPlaintext = confirmFn ? Boolean(await confirmFn()) : false
          if (shouldRetryWithPlaintext) plaintextRetrySha = err.sha
          if (this.progressResetEpoch !== resetEpoch) {
            this.cancelAfterProgressReset()
            return
          }
          if (this.syncConfigEpoch !== syncEpoch) {
            cancelledByConfig = true
            this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
            this.setSyncState({ syncPending: true })
            break syncFlow
          }
        }
        if (!shouldRetryWithPlaintext) {
          this.pendingResync = null
          if (this.hasActivePendingCloudClear()) {
            this.scheduler?.markDirty()
          }
          const isHidden =
            this.deps.isHiddenFn?.() ?? (typeof document !== 'undefined' && document.visibilityState === 'hidden')
          const skipBackoff = trigger === 'background_flush' && isHidden && isNetworkOrAbortError(err)

          this.scheduler?.onSyncFailed({
            retryable: isRetryableSyncError(err),
            retryAfterMs: getSyncRetryAfterMs(err),
            skipBackoff,
          })
          this.setSyncState({
            syncPending: this.hasActivePendingCloudClear() || (this.scheduler?.isDirty() ?? false),
          })
          if (!skipBackoff) {
            this.setSyncState({ syncError: true })
            const msg = err instanceof Error ? err.message : '同步失败'
            if (silent) {
              if (this.lastSilentErrorMsg !== msg) {
                this.lastSilentErrorMsg = msg
                this.deps.notify(`自动同步未完成（本地已保存）：${msg}`, 'error')
              }
            } else {
              this.lastSilentErrorMsg = null
              this.deps.notify(msg, 'error')
            }
          }
        }
      } finally {
        this.syncingInFlight = false
        this.setSyncState({ syncing: false })
      }
    }

    if (shouldRetryWithPlaintext) {
      await this.runSync(false, true, chainDepth, trigger, plaintextRetrySha)
      return
    }
    const queued = this.pendingResync
    const canChain =
      queued &&
      chainDepth < MAX_SYNC_CHAIN_DEPTH &&
      ((syncSucceeded && (chainDepth < 1 || !queued.silent || this.hasActivePendingCloudClear())) ||
        (cancelledByConfig && (!queued.silent || this.hasActivePendingCloudClear())))
    if (canChain && queued) {
      this.pendingResync = null
      await this.runSync(queued.silent, false, chainDepth + 1)
    } else {
      if (queued && chainDepth >= MAX_SYNC_CHAIN_DEPTH) {
        this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
        this.setSyncState({ syncPending: true })
      }
      this.pendingResync = null
    }
  }

  async rotatePassphrase(nextPassphrase: string): Promise<{ rotatedAt: number; sha?: string }> {
    if (this.syncingInFlight) {
      throw new Error('当前正在同步中，请等待本次同步完成后再轮换口令')
    }
    const settingsAtStart = this.deps.getSettings()
    const credsAtStart = this.deps.getCredentials()
    this.scheduler?.onSyncStarted()
    this.syncingInFlight = true
    this.setSyncState({ syncing: true, syncError: false })
    try {
      const result = await rotateSyncPassphrase(settingsAtStart, credsAtStart, nextPassphrase)
      this.scheduler?.onSyncCancelled({
        keepDirty: this.hasActivePendingCloudClear() || Boolean(this.pendingResync),
        reschedule: this.hasActivePendingCloudClear() || Boolean(this.pendingResync),
      })
      return result
    } catch (err) {
      this.scheduler?.onSyncCancelled({
        keepDirty: this.hasActivePendingCloudClear() || Boolean(this.pendingResync),
        reschedule: this.hasActivePendingCloudClear() || Boolean(this.pendingResync),
      })
      throw err
    } finally {
      this.syncingInFlight = false
      this.setSyncState({ syncing: false })
    }
  }

  onLocalProgressMutated(
    next: SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ): void {
    const fp = canonicalProgressFingerprint(next)
    if (this.lastSyncedFingerprint === null || fp !== this.lastSyncedFingerprint) {
      this.setSyncState({ syncPending: true })
      this.scheduler?.onLocalProgressChanged(opts?.urgentSync ? { urgent: true, reason: opts.reason } : undefined)
    }
  }

  onExternalProgressReset(): void {
    this.progressResetEpoch += 1
    this.pendingResync = null
    this.lastSyncedFingerprint = null
    const hasActiveClear = this.hasActivePendingCloudClear()
    this.deps.onPendingClearChange?.(hasActiveClear)
    if (hasActiveClear) {
      this.scheduler?.markDirty()
      this.setSyncState({ syncPending: true })
    } else {
      this.scheduler?.resetDirty()
      this.setSyncState({ syncPending: false })
    }
  }

  onSyncConfigChanged(resetRemoteCache: boolean): void {
    if (resetRemoteCache) {
      this.syncConfigEpoch += 1
      ;(this.deps.clearRemoteCacheFn ?? clearGitHubSyncCache)()
      this.pendingResync = null
      this.lastSyncedFingerprint = null
      this.lastSilentErrorMsg = null
    }
    const hasActiveClear = this.hasActivePendingCloudClear()
    this.deps.onPendingClearChange?.(hasActiveClear)
    if (hasActiveClear) {
      this.scheduler?.markDirty()
      this.setSyncState({ syncPending: true })
    }
    this.scheduler?.onConfigChanged()
  }

  onExitPractice(): void {
    this.scheduler?.onExitPractice()
  }

  onStartup(): void {
    this.scheduler?.onStartup()
  }
}

export interface UseCloudSyncOptions {
  progressRef: MutableRef<SyncableProgress>
  settingsRef: MutableRef<LocalSettings>
  syncCreds: SyncCredentials
  syncCredsRef: MutableRef<SyncCredentials>
  hydrated: boolean
  persistSettingsOnly: (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)) => Promise<boolean>
  setProgress: (next: SyncableProgress) => void
  reconcileActiveRouteAfterMerge: (mergedLatest: SyncableProgress, sourceLabel: string) => void
  onMissingCredentials?: () => void
  confirmPlaintextMigration?: () => boolean | Promise<boolean>
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
}

/**
 * Coordinates background/manual encrypted GitHub sync, online/visibility lifecycle listeners,
 * retry/resync chaining, and sync status presentation.
 */
export function useCloudSync({
  progressRef,
  settingsRef,
  syncCreds,
  syncCredsRef,
  hydrated,
  persistSettingsOnly,
  setProgress,
  reconcileActiveRouteAfterMerge,
  onMissingCredentials,
  confirmPlaintextMigration,
  notify,
}: UseCloudSyncOptions) {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  )
  const [syncState, setSyncState] = useState<CloudSyncState>({
    syncing: false,
    syncPending: false,
    syncError: false,
  })
  const [hasPendingCloudClear, setHasPendingCloudClear] = useState(false)
  const startupSyncDoneRef = useRef(false)
  const latestCallbacksRef = useRef({
    persistSettingsOnly,
    setProgress,
    reconcileActiveRouteAfterMerge,
    onMissingCredentials,
    confirmPlaintextMigration,
    notify,
  })
  latestCallbacksRef.current = {
    persistSettingsOnly,
    setProgress,
    reconcileActiveRouteAfterMerge,
    onMissingCredentials,
    confirmPlaintextMigration,
    notify,
  }

  const controllerRef = useRef<CloudSyncController | null>(null)
  if (!controllerRef.current) {
    controllerRef.current = new CloudSyncController({
      getProgress: () => progressRef.current,
      setProgress: (next) => {
        progressRef.current = next
        latestCallbacksRef.current.setProgress(next)
      },
      getSettings: () => settingsRef.current,
      getCredentials: () => syncCredsRef.current,
      persistLastSyncedAt: (syncedAt) =>
        latestCallbacksRef.current.persistSettingsOnly((prev) => ({ ...prev, lastSyncedAt: syncedAt })),
      reconcileActiveRouteAfterMerge: (mergedLatest, sourceLabel) =>
        latestCallbacksRef.current.reconcileActiveRouteAfterMerge(mergedLatest, sourceLabel),
      onMissingCredentials: () => latestCallbacksRef.current.onMissingCredentials?.(),
      confirmPlaintextMigrationFn: () => latestCallbacksRef.current.confirmPlaintextMigration?.() ?? false,
      notify: (msg, tone, durationMs) => latestCallbacksRef.current.notify(msg, tone, durationMs),
      loadPendingCloudClearFn: loadCloudClearOperations,
      savePendingCloudClearFn: saveCloudClearOperation,
      clearPendingCloudClearFn: acknowledgeCloudClearOperation,
      onPendingClearChange: setHasPendingCloudClear,
      onStateChange: (next) => setSyncState(next),
    })
  }

  // Full background auto-sync lifecycle: startup pull/push, foreground resume, background flush & online recovery
  useEffect(() => {
    const controller = controllerRef.current!
    const scheduler = new AutoSyncScheduler({
      isEnabled: () =>
        hasValidSyncCredentials(syncCredsRef.current) &&
        (settingsRef.current.autoSyncOnSubmit || controller.hasActivePendingCloudClear()),
      isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
      onTrigger: (trigger) => {
        void controller.runSync(true, false, 0, trigger)
      },
    })
    controller.attachScheduler(scheduler)

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        scheduler.onVisibilityHidden()
      } else if (document.visibilityState === 'visible') {
        scheduler.onVisibilityVisible()
      }
    }
    const onPageHide = () => {
      scheduler.onVisibilityHidden()
    }
    const onOnline = () => {
      setIsOnline(true)
      scheduler.onOnline()
    }
    const onOffline = () => {
      setIsOnline(false)
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      scheduler.dispose()
      controller.attachScheduler(null)
    }
  }, [settingsRef, syncCredsRef])

  useEffect(() => {
    if (hydrated && !startupSyncDoneRef.current) {
      startupSyncDoneRef.current = true
      controllerRef.current?.onStartup()
    }
  }, [hydrated])

  const runSync = useCallback(
    async (
      silent = false,
      allowPlaintextMigration = false,
      chainDepth = 0,
      trigger?: AutoSyncTrigger,
    ): Promise<void> => {
      await controllerRef.current?.runSync(silent, allowPlaintextMigration, chainDepth, trigger)
    },
    [],
  )

  const onLocalProgressMutated = useCallback(
    (next: SyncableProgress, opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' }) => {
      controllerRef.current?.onLocalProgressMutated(next, opts)
    },
    [],
  )

  const onExternalProgressReset = useCallback(() => {
    controllerRef.current?.onExternalProgressReset()
  }, [])

  const onSyncConfigChanged = useCallback((resetRemoteCache: boolean) => {
    controllerRef.current?.onSyncConfigChanged(resetRemoteCache)
  }, [])

  const onExitPractice = useCallback(() => {
    controllerRef.current?.onExitPractice()
  }, [])

  const hydratePendingCloudClear = useCallback((intent: PendingCloudClear | PendingCloudClear[] | null) => {
    controllerRef.current?.hydratePendingCloudClear(intent)
  }, [])

  const registerPendingCloudClear = useCallback(async (options: ClearProgressOptions, requestedAt?: number) => {
    return (await controllerRef.current?.registerPendingCloudClear(options, requestedAt)) ?? null
  }, [])

  const rotatePassphrase = useCallback(async (nextPassphrase: string) => {
    if (!controllerRef.current) {
      throw new Error('同步控制器尚未初始化')
    }
    return controllerRef.current.rotatePassphrase(nextPassphrase)
  }, [])

  const syncConnected = hasValidSyncCredentials(syncCreds)
  const syncVisualState: SyncVisualState = !syncConnected
    ? 'disconnected'
    : syncState.syncing
      ? 'syncing'
      : !isOnline && syncState.syncPending
        ? 'offline_dirty'
        : !isOnline
          ? 'offline'
          : syncState.syncError
            ? 'error'
            : syncState.syncPending
              ? 'pending'
              : 'synced'
  const syncMeta = getSyncVisualMeta(syncVisualState)

  return {
    isOnline,
    syncing: syncState.syncing,
    syncPending: syncState.syncPending,
    syncError: syncState.syncError,
    hasPendingCloudClear,
    syncConnected,
    syncVisualState,
    syncMeta,
    runSync,
    rotatePassphrase,
    hydratePendingCloudClear,
    registerPendingCloudClear,
    onLocalProgressMutated,
    onExternalProgressReset,
    onSyncConfigChanged,
    onExitPractice,
  }
}
