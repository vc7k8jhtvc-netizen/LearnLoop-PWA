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
  syncWithGitHub,
  type SyncOptions,
  type SyncResult,
} from '../lib/githubSync'
import {
  type ClearProgressOptions,
  canonicalProgressFingerprint,
  mergeProgress,
} from '../lib/merge'
import {
  acknowledgeProgressRevision,
  saveProgress,
  type SaveProgressResult,
} from '../lib/storage'
import type {
  LocalSettings,
  SyncCredentials,
  SyncVisualState,
  SyncableProgress,
} from '../types'

function isNetworkOrAbortError(err: unknown): boolean {
  if (err instanceof TypeError) return true
  if (err instanceof Error && err.name === 'AbortError') return true
  if (err instanceof GitHubSyncError && err.retryable && err.status === undefined) {
    return true
  }
  return false
}

function mergeClearOptions(
  a?: ClearProgressOptions,
  b?: ClearProgressOptions,
): ClearProgressOptions | undefined {
  if (!a && !b) return undefined
  return {
    ...(a?.includeNotes || b?.includeNotes ? { includeNotes: true } : {}),
    ...(a?.includeStarred || b?.includeStarred ? { includeStarred: true } : {}),
  }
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
  confirmPlaintextMigrationFn?: () => boolean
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
  private pendingResync: { silent: boolean; clearOptions?: ClearProgressOptions } | null = null
  private lastSyncedFingerprint: string | null = null
  private lastSilentErrorMsg: string | null = null

  constructor(deps: CloudSyncControllerDeps) {
    this.deps = deps
  }

  attachScheduler(scheduler: AutoSyncScheduler | null): void {
    this.scheduler = scheduler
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
    syncOptions?: { clearOptions?: ClearProgressOptions },
  ): Promise<void> {
    const creds = this.deps.getCredentials()
    if (!hasValidSyncCredentials(creds)) {
      if (!silent) {
        this.deps.onMissingCredentials?.()
      }
      return
    }
    const isOffline =
      this.deps.isOfflineFn?.() ??
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    if (isOffline) {
      if (!silent) {
        this.deps.notify(
          '当前处于离线状态，学习进度已安全暂存在本机，恢复联网后将自动加密同步',
          'info',
        )
      }
      return
    }
    if (this.syncingInFlight) {
      const mergedClear = mergeClearOptions(
        this.pendingResync?.clearOptions,
        syncOptions?.clearOptions,
      )
      this.pendingResync = {
        silent: this.pendingResync ? this.pendingResync.silent && silent : silent,
        ...(mergedClear ? { clearOptions: mergedClear } : {}),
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
    let syncSucceeded = false
    let cancelledByConfig = false

    const syncFn = this.deps.syncWithGitHubFn ?? syncWithGitHub
    const saveFn = this.deps.saveProgressFn ?? saveProgress
    const ackRevFn = this.deps.acknowledgeRevisionFn ?? acknowledgeProgressRevision

    try {
      const result = await syncFn(this.deps.getProgress(), this.deps.getSettings(), creds, {
        allowPlaintextMigration,
        ...(syncOptions?.clearOptions ? { clearOptions: syncOptions.clearOptions } : {}),
      })

      if (this.progressResetEpoch !== resetEpoch) {
        this.scheduler?.onSyncCancelled({ keepDirty: false })
        this.pendingResync = null
        this.setSyncState({ syncPending: false })
        return
      }
      if (this.syncConfigEpoch !== syncEpoch) {
        cancelledByConfig = true
        this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
        this.setSyncState({ syncPending: true })
        return
      }

      // Re-merge with latest progress to preserve any local edits made while sync was in flight
      const mergedLatest = mergeProgress(this.deps.getProgress(), result.progress)
      this.deps.setProgress(mergedLatest)

      // Isolate local storage write failures from cloud sync failures so local I/O errors
      // never trip the permanent cloud sync circuit breaker
      let saveResult: SaveProgressResult | void
      try {
        saveResult = await saveFn(mergedLatest)
      } catch (saveErr) {
        if (this.progressResetEpoch !== resetEpoch) {
          this.scheduler?.onSyncCancelled({ keepDirty: false })
          this.pendingResync = null
          this.setSyncState({ syncPending: false })
          return
        }
        if (this.syncConfigEpoch !== syncEpoch) {
          cancelledByConfig = true
          this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
          this.setSyncState({ syncPending: true })
          return
        }
        this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
        this.setSyncState({ syncPending: this.scheduler?.isDirty() ?? true })
        const msg = saveErr instanceof Error ? saveErr.message : '本地保存同步进度失败'
        this.deps.notify(msg, 'error')
        return
      }

      // Re-check reset & config epochs after awaiting local storage write
      if (this.progressResetEpoch !== resetEpoch) {
        this.scheduler?.onSyncCancelled({ keepDirty: false })
        this.pendingResync = null
        this.setSyncState({ syncPending: false })
        return
      }
      if (this.syncConfigEpoch !== syncEpoch) {
        cancelledByConfig = true
        this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
        this.setSyncState({ syncPending: true })
        return
      }

      if (saveResult?.mergedExternal && saveResult.data) {
        const adopted = mergeProgress(this.deps.getProgress(), saveResult.data)
        this.deps.setProgress(adopted)
        if (canonicalProgressFingerprint(adopted) === canonicalProgressFingerprint(saveResult.data)) {
          ackRevFn(saveResult.revision)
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

      const stillDirty = latestFp !== remoteFp
      if (stillDirty && chainDepth === 0) {
        this.pendingResync = this.pendingResync ?? { silent: true }
      }
      const pendingQueued = this.pendingResync
      const willChainResync =
        Boolean(pendingQueued) &&
        syncSucceeded &&
        (chainDepth < 1 || !pendingQueued!.silent || Boolean(pendingQueued!.clearOptions))
      this.scheduler?.onSyncSucceeded({
        pushed: result.pushed,
        stillDirty,
        hasPendingResync: willChainResync,
      })
      this.setSyncState({ syncPending: this.scheduler?.isDirty() ?? stillDirty })

      void this.deps.persistLastSyncedAt(result.syncedAt)

      if (!silent || result.upgradedFromPlaintext) {
        this.deps.notify(result.summary, result.upgradedFromPlaintext ? 'info' : 'success')
      }
    } catch (err) {
      if (this.progressResetEpoch !== resetEpoch) {
        this.scheduler?.onSyncCancelled({ keepDirty: false })
        this.pendingResync = null
        this.setSyncState({ syncPending: false })
        return
      }
      if (this.syncConfigEpoch !== syncEpoch) {
        cancelledByConfig = true
        this.scheduler?.onSyncCancelled({ keepDirty: true, reschedule: true })
        this.setSyncState({ syncPending: true })
        return
      }
      if (err instanceof RemotePlaintextError && !silent && !allowPlaintextMigration) {
        const confirmFn =
          this.deps.confirmPlaintextMigrationFn ??
          (() =>
            window.confirm(
              '检测到远端进度文件为未加密明文（可能为历史旧版或外部写入）。是否确认将其合并到本地并立即加密覆写远端？如不确定请取消并检查同步仓库。',
            ))
        shouldRetryWithPlaintext = confirmFn()
      }
      if (!shouldRetryWithPlaintext) {
        this.pendingResync = null
        const isHidden =
          this.deps.isHiddenFn?.() ??
          (typeof document !== 'undefined' && document.visibilityState === 'hidden')
        const skipBackoff =
          (trigger === 'background_flush' || isHidden) && isNetworkOrAbortError(err)
        this.scheduler?.onSyncFailed({
          retryable: isRetryableSyncError(err),
          retryAfterMs: getSyncRetryAfterMs(err),
          skipBackoff,
        })
        this.setSyncState({ syncPending: this.scheduler?.isDirty() ?? false })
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

    if (shouldRetryWithPlaintext) {
      await this.runSync(false, true, chainDepth, undefined, syncOptions)
      return
    }
    const queued = this.pendingResync
    if (
      queued &&
      ((syncSucceeded && (chainDepth < 1 || !queued.silent || Boolean(queued.clearOptions))) ||
        (cancelledByConfig && (!queued.silent || Boolean(queued.clearOptions))))
    ) {
      this.pendingResync = null
      await this.runSync(
        queued.silent,
        false,
        chainDepth + 1,
        undefined,
        queued.clearOptions ? { clearOptions: queued.clearOptions } : undefined,
      )
    } else {
      this.pendingResync = null
    }
  }

  onLocalProgressMutated(
    next: SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ): void {
    const fp = canonicalProgressFingerprint(next)
    if (this.lastSyncedFingerprint === null || fp !== this.lastSyncedFingerprint) {
      this.setSyncState({ syncPending: true })
      this.scheduler?.onLocalProgressChanged(
        opts?.urgentSync ? { urgent: true, reason: opts.reason } : undefined,
      )
    }
  }

  onExternalProgressReset(): void {
    this.progressResetEpoch += 1
    this.pendingResync = null
    this.lastSyncedFingerprint = null
    this.scheduler?.resetDirty()
    this.setSyncState({ syncPending: false })
  }

  onSyncConfigChanged(resetRemoteCache: boolean): void {
    if (resetRemoteCache) {
      this.syncConfigEpoch += 1
      ;(this.deps.clearRemoteCacheFn ?? clearGitHubSyncCache)()
      this.lastSyncedFingerprint = null
      this.lastSilentErrorMsg = null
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
  persistSettingsOnly: (
    updater: LocalSettings | ((prev: LocalSettings) => LocalSettings),
  ) => Promise<boolean>
  setProgress: (next: SyncableProgress) => void
  reconcileActiveRouteAfterMerge: (mergedLatest: SyncableProgress, sourceLabel: string) => void
  onMissingCredentials?: () => void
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
  const startupSyncDoneRef = useRef(false)
  const latestCallbacksRef = useRef({
    persistSettingsOnly,
    setProgress,
    reconcileActiveRouteAfterMerge,
    onMissingCredentials,
    notify,
  })
  latestCallbacksRef.current = {
    persistSettingsOnly,
    setProgress,
    reconcileActiveRouteAfterMerge,
    onMissingCredentials,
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
      notify: (msg, tone, durationMs) => latestCallbacksRef.current.notify(msg, tone, durationMs),
      onStateChange: (next) => setSyncState(next),
    })
  }

  // Full background auto-sync lifecycle: startup pull/push, foreground resume, background flush & online recovery
  useEffect(() => {
    const controller = controllerRef.current!
    const scheduler = new AutoSyncScheduler({
      isEnabled: () =>
        settingsRef.current.autoSyncOnSubmit && hasValidSyncCredentials(syncCredsRef.current),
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
      syncOptions?: { clearOptions?: ClearProgressOptions },
    ): Promise<void> => {
      await controllerRef.current?.runSync(
        silent,
        allowPlaintextMigration,
        chainDepth,
        trigger,
        syncOptions,
      )
    },
    [],
  )

  const onLocalProgressMutated = useCallback(
    (
      next: SyncableProgress,
      opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
    ) => {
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
    syncConnected,
    syncVisualState,
    syncMeta,
    runSync,
    onLocalProgressMutated,
    onExternalProgressReset,
    onSyncConfigChanged,
    onExitPractice,
  }
}
