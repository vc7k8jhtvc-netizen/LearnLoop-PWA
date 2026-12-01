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
} from '../lib/githubSync'

function isNetworkOrAbortError(err: unknown): boolean {
  if (err instanceof TypeError) return true
  if (err instanceof Error && err.name === 'AbortError') return true
  if (err instanceof GitHubSyncError && err.retryable && err.status === undefined) {
    return true
  }
  return false
}
import { canonicalProgressFingerprint, mergeProgress } from '../lib/merge'
import { saveProgress } from '../lib/storage'
import type {
  LocalSettings,
  SyncCredentials,
  SyncVisualState,
  SyncableProgress,
} from '../types'

export function hasValidSyncCredentials(creds: SyncCredentials): boolean {
  return creds.githubToken.trim().length > 0 && isValidSyncPassphrase(creds.syncPassphrase)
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
  const [syncing, setSyncing] = useState(false)
  const [syncPending, setSyncPending] = useState(false)
  const [syncError, setSyncError] = useState(false)

  const syncingRef = useRef(false)
  const syncConfigEpochRef = useRef(0)
  const progressResetEpochRef = useRef(0)
  const pendingResyncRef = useRef<{ silent: boolean } | null>(null)
  const lastSyncedFingerprintRef = useRef<string | null>(null)
  const lastSilentErrorMsgRef = useRef<string | null>(null)
  const startupSyncDoneRef = useRef(false)
  const autoSyncRef = useRef<AutoSyncScheduler | null>(null)

  const runSync = useCallback(
    async (
      silent = false,
      allowPlaintextMigration = false,
      chainDepth = 0,
      trigger?: AutoSyncTrigger,
    ): Promise<void> => {
      const creds = syncCredsRef.current
      if (!hasValidSyncCredentials(creds)) {
        if (!silent) {
          onMissingCredentials?.()
        }
        return
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!silent) {
          notify('当前处于离线状态，学习进度已安全暂存在本机，恢复联网后将自动加密同步', 'info')
        }
        return
      }
      if (syncingRef.current) {
        pendingResyncRef.current = {
          silent: pendingResyncRef.current ? pendingResyncRef.current.silent && silent : silent,
        }
        return
      }
      if (!silent) {
        lastSilentErrorMsgRef.current = null
      }
      autoSyncRef.current?.onSyncStarted()
      const syncEpoch = syncConfigEpochRef.current
      const resetEpoch = progressResetEpochRef.current
      syncingRef.current = true
      setSyncing(true)
      setSyncError(false)
      let shouldRetryWithPlaintext = false
      let syncSucceeded = false
      try {
        const result = await syncWithGitHub(progressRef.current, settingsRef.current, creds, {
          allowPlaintextMigration,
        })
        // Discard stale sync result if progress was reset or sync config changed while in flight
        if (
          progressResetEpochRef.current !== resetEpoch ||
          syncConfigEpochRef.current !== syncEpoch
        ) {
          const wasReset = progressResetEpochRef.current !== resetEpoch
          autoSyncRef.current?.onSyncCancelled({ keepDirty: !wasReset })
          setSyncPending(wasReset ? false : (autoSyncRef.current?.isDirty() ?? true))
          return
        }

        // Re-merge with latest progressRef to preserve any local edits made while sync was in flight
        const mergedLatest = mergeProgress(progressRef.current, result.progress)
        progressRef.current = mergedLatest
        setProgress(mergedLatest)

        // Isolate local storage write failures from cloud sync failures so local I/O errors
        // never trip the permanent cloud sync circuit breaker
        try {
          await saveProgress(mergedLatest)
        } catch (saveErr) {
          if (progressResetEpochRef.current !== resetEpoch) {
            autoSyncRef.current?.onSyncCancelled({ keepDirty: false })
            setSyncPending(false)
            return
          }
          autoSyncRef.current?.onSyncCancelled({ keepDirty: true })
          setSyncPending(autoSyncRef.current?.isDirty() ?? true)
          const msg = saveErr instanceof Error ? saveErr.message : '本地保存同步进度失败'
          notify(msg, 'error')
          return
        }
        syncSucceeded = true

        reconcileActiveRouteAfterMerge(mergedLatest, '其他设备')

        const remoteFp = canonicalProgressFingerprint(result.progress)
        const latestFp = canonicalProgressFingerprint(mergedLatest)
        const configUnchanged = syncConfigEpochRef.current === syncEpoch
        if (configUnchanged) {
          lastSyncedFingerprintRef.current = remoteFp
        }
        lastSilentErrorMsgRef.current = null

        const stillDirty = !configUnchanged || latestFp !== remoteFp
        // If local edits happened while sync was in flight and aren't on remote yet, queue a follow-up push
        if (configUnchanged && stillDirty && chainDepth === 0) {
          pendingResyncRef.current = pendingResyncRef.current ?? { silent: true }
        }
        const pendingQueued = pendingResyncRef.current
        const willChainResync =
          Boolean(pendingQueued) && syncSucceeded && (chainDepth < 1 || !pendingQueued!.silent)
        autoSyncRef.current?.onSyncSucceeded({
          pushed: result.pushed,
          stillDirty,
          hasPendingResync: willChainResync,
        })
        setSyncPending(autoSyncRef.current?.isDirty() ?? stillDirty)

        if (configUnchanged) {
          const syncedAt = result.syncedAt
          void persistSettingsOnly((prev) => ({ ...prev, lastSyncedAt: syncedAt }))
        }

        if (!silent || result.upgradedFromPlaintext) {
          notify(result.summary, result.upgradedFromPlaintext ? 'info' : 'success')
        }
      } catch (err) {
        if (
          progressResetEpochRef.current !== resetEpoch ||
          syncConfigEpochRef.current !== syncEpoch
        ) {
          const wasReset = progressResetEpochRef.current !== resetEpoch
          autoSyncRef.current?.onSyncCancelled({ keepDirty: !wasReset })
          setSyncPending(wasReset ? false : (autoSyncRef.current?.isDirty() ?? false))
          return
        }
        if (err instanceof RemotePlaintextError && !silent && !allowPlaintextMigration) {
          shouldRetryWithPlaintext = window.confirm(
            '检测到远端进度文件为未加密明文（可能为历史旧版或外部写入）。是否确认将其合并到本地并立即加密覆写远端？如不确定请取消并检查同步仓库。',
          )
        }
        if (!shouldRetryWithPlaintext) {
          pendingResyncRef.current = null
          const isHidden =
            typeof document !== 'undefined' && document.visibilityState === 'hidden'
          const skipBackoff =
            (trigger === 'background_flush' || isHidden) && isNetworkOrAbortError(err)
          autoSyncRef.current?.onSyncFailed({
            retryable: isRetryableSyncError(err),
            retryAfterMs: getSyncRetryAfterMs(err),
            skipBackoff,
          })
          setSyncPending(autoSyncRef.current?.isDirty() ?? false)
          if (!skipBackoff) {
            setSyncError(true)
            const msg = err instanceof Error ? err.message : '同步失败'
            if (silent) {
              if (lastSilentErrorMsgRef.current !== msg) {
                lastSilentErrorMsgRef.current = msg
                notify(`自动同步未完成（本地已保存）：${msg}`, 'error')
              }
            } else {
              lastSilentErrorMsgRef.current = null
              notify(msg, 'error')
            }
          }
        }
      } finally {
        syncingRef.current = false
        setSyncing(false)
      }
      if (shouldRetryWithPlaintext) {
        await runSync(false, true, chainDepth)
        return
      }
      const queued = pendingResyncRef.current
      if (queued && syncSucceeded && (chainDepth < 1 || !queued.silent)) {
        pendingResyncRef.current = null
        await runSync(queued.silent, false, chainDepth + 1)
      } else {
        pendingResyncRef.current = null
      }
    },
    [
      notify,
      onMissingCredentials,
      persistSettingsOnly,
      progressRef,
      reconcileActiveRouteAfterMerge,
      setProgress,
      settingsRef,
      syncCredsRef,
    ],
  )

  const runSyncRef = useRef<
    (
      silent?: boolean,
      allowPlaintextMigration?: boolean,
      chainDepth?: number,
      trigger?: AutoSyncTrigger,
    ) => Promise<void>
  >(async () => {})
  runSyncRef.current = runSync

  // Full background auto-sync lifecycle: startup pull/push, foreground resume, background flush & online recovery
  useEffect(() => {
    const scheduler = new AutoSyncScheduler({
      isEnabled: () =>
        settingsRef.current.autoSyncOnSubmit && hasValidSyncCredentials(syncCredsRef.current),
      isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
      onTrigger: (trigger) => {
        void runSyncRef.current(true, false, 0, trigger)
      },
    })
    autoSyncRef.current = scheduler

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
      if (autoSyncRef.current === scheduler) {
        autoSyncRef.current = null
      }
    }
  }, [settingsRef, syncCredsRef])

  useEffect(() => {
    if (hydrated && !startupSyncDoneRef.current) {
      startupSyncDoneRef.current = true
      autoSyncRef.current?.onStartup()
    }
  }, [hydrated])

  const onLocalProgressMutated = useCallback(
    (
      next: SyncableProgress,
      opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
    ) => {
      const fp = canonicalProgressFingerprint(next)
      if (lastSyncedFingerprintRef.current === null || fp !== lastSyncedFingerprintRef.current) {
        setSyncPending(true)
        autoSyncRef.current?.onLocalProgressChanged(
          opts?.urgentSync ? { urgent: true, reason: opts.reason } : undefined,
        )
      }
    },
    [],
  )

  const onExternalProgressReset = useCallback(() => {
    progressResetEpochRef.current += 1
    pendingResyncRef.current = null
    lastSyncedFingerprintRef.current = null
    autoSyncRef.current?.resetDirty()
    setSyncPending(false)
  }, [])

  const onSyncConfigChanged = useCallback((resetRemoteCache: boolean) => {
    if (resetRemoteCache) {
      syncConfigEpochRef.current += 1
      clearGitHubSyncCache()
      lastSyncedFingerprintRef.current = null
      lastSilentErrorMsgRef.current = null
    }
    autoSyncRef.current?.onConfigChanged()
  }, [])

  const onExitPractice = useCallback(() => {
    autoSyncRef.current?.onExitPractice()
  }, [])

  const syncConnected = hasValidSyncCredentials(syncCreds)
  const syncVisualState: SyncVisualState = !syncConnected
    ? 'disconnected'
    : syncing
      ? 'syncing'
      : !isOnline && syncPending
        ? 'offline_dirty'
        : !isOnline
          ? 'offline'
          : syncError
            ? 'error'
            : syncPending
              ? 'pending'
              : 'synced'
  const syncMeta = getSyncVisualMeta(syncVisualState)

  return {
    isOnline,
    syncing,
    syncPending,
    syncError,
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
