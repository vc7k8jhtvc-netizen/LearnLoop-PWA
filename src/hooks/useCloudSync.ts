import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import type { AutoSyncTrigger } from '../lib/autoSync'
import type { CloudSyncState } from '../features/cloudSync/controller'
import type { CloudSyncRuntime } from '../features/cloudSync/runtime'
import type { ClearProgressOptions } from '../lib/merge'
import { loadPendingPassphraseRotation } from '../lib/githubSync/pendingRotation'
import { hasValidSyncCredentials } from '../lib/syncCredentials'
import { buildSyncTargetBinding } from '../lib/storageSettings'
import { getSyncVisualMeta } from '../lib/syncVisual'
import type { LocalSettings, PendingCloudClear, SyncCredentials, SyncVisualState, SyncableProgress } from '../types'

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
  confirmPlaintextMigration?: (detail?: { summary?: string; sha?: string }) => boolean | Promise<boolean>
  persistRecoveredCredentials?: (next: SyncCredentials) => Promise<boolean>
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
}

function hasPendingIntent(intent: PendingCloudClear | PendingCloudClear[] | null | undefined): boolean {
  return Array.isArray(intent) ? intent.length > 0 : Boolean(intent)
}

/**
 * Lightweight cloud-sync status hook. The transport, scheduler, crypto, and
 * storage reconciliation code live in a feature chunk loaded only after sync
 * is enabled or a persisted clear operation needs recovery.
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
  persistRecoveredCredentials,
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
  const [hasPendingRotationRecovery, setHasPendingRotationRecovery] = useState(false)
  const mountedRef = useRef(true)
  const runtimeRef = useRef<CloudSyncRuntime | null>(null)
  const runtimePromiseRef = useRef<Promise<CloudSyncRuntime> | null>(null)
  const pendingCloudClearRef = useRef<PendingCloudClear | PendingCloudClear[] | null | undefined>(undefined)
  const startupSyncDoneRef = useRef(false)
  const pendingRotationAttemptedRef = useRef(false)
  const latestCallbacksRef = useRef({
    persistSettingsOnly,
    setProgress,
    reconcileActiveRouteAfterMerge,
    onMissingCredentials,
    confirmPlaintextMigration,
    persistRecoveredCredentials,
    notify,
  })
  latestCallbacksRef.current = {
    persistSettingsOnly,
    setProgress,
    reconcileActiveRouteAfterMerge,
    onMissingCredentials,
    confirmPlaintextMigration,
    persistRecoveredCredentials,
    notify,
  }

  const ensureRuntime = useCallback((): Promise<CloudSyncRuntime> => {
    if (runtimeRef.current) return Promise.resolve(runtimeRef.current)
    if (runtimePromiseRef.current) return runtimePromiseRef.current

    const promise = import('../features/cloudSync/runtime')
      .then(({ CloudSyncRuntime: Runtime }) => {
        if (!mountedRef.current) {
          throw new Error('云同步模块在页面卸载后才完成加载')
        }
        const runtime = new Runtime({
          controllerDeps: {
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
            confirmPlaintextMigrationFn: (detail) =>
              latestCallbacksRef.current.confirmPlaintextMigration?.(detail) ?? false,
            notify: (msg, tone, durationMs) => latestCallbacksRef.current.notify(msg, tone, durationMs),
            onPendingClearChange: setHasPendingCloudClear,
            onStateChange: (next) => setSyncState(next),
            ...(latestCallbacksRef.current.persistRecoveredCredentials
              ? {
                  persistRecoveredCredentialsFn: (next) =>
                    latestCallbacksRef.current.persistRecoveredCredentials!(next),
                }
              : {}),
          },
        })
        runtime.start()
        runtimeRef.current = runtime
        if (pendingCloudClearRef.current !== undefined) {
          runtime.hydratePendingCloudClear(pendingCloudClearRef.current)
        }
        return runtime
      })
      .catch((error) => {
        runtimePromiseRef.current = null
        throw error
      })

    runtimePromiseRef.current = promise
    return promise
  }, [progressRef, settingsRef, syncCredsRef])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      runtimeRef.current?.dispose()
      runtimeRef.current = null
      runtimePromiseRef.current = null
    }
  }, [])

  useEffect(() => {
    const onOnline = () => setIsOnline(true)
    const onOffline = () => setIsOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  const hydratePendingCloudClear = useCallback((intent: PendingCloudClear | PendingCloudClear[] | null) => {
    pendingCloudClearRef.current = intent
    setHasPendingCloudClear(hasPendingIntent(intent))
    runtimeRef.current?.hydratePendingCloudClear(intent)
  }, [])

  const syncTargetValid = Boolean(buildSyncTargetBinding(settingsRef.current))
  const syncConnected = hasValidSyncCredentials(syncCreds) && syncTargetValid

  // A crash can leave an interrupted passphrase rotation marker while local
  // credentials are still legacy/invalid. Load the runtime to recover it even
  // when normal sync is not yet connected.
  useEffect(() => {
    if (!hydrated || hasPendingRotationRecovery || !syncCreds.githubToken.trim() || !syncTargetValid) return
    let cancelled = false
    void loadPendingPassphraseRotation()
      .then((pending) => {
        if (cancelled || !pending) return
        setHasPendingRotationRecovery(true)
      })
      .catch(() => {
        // A persisted marker read failure must not block app startup.
      })
    return () => {
      cancelled = true
    }
  }, [hydrated, hasPendingRotationRecovery, syncCreds.githubToken, syncTargetValid])

  const shouldLoadRuntime = hydrated && (syncConnected || hasPendingCloudClear || hasPendingRotationRecovery)

  useEffect(() => {
    if (!shouldLoadRuntime) return
    void ensureRuntime().catch((error) => {
      if (!mountedRef.current) return
      latestCallbacksRef.current.notify(
        error instanceof Error ? `云同步模块加载失败：${error.message}` : '云同步模块加载失败',
        'error',
      )
    })
  }, [ensureRuntime, shouldLoadRuntime])

  useEffect(() => {
    if (!hydrated || !syncConnected || startupSyncDoneRef.current) return
    let cancelled = false
    void ensureRuntime()
      .then((runtime) => {
        if (cancelled || startupSyncDoneRef.current) return
        startupSyncDoneRef.current = true
        runtime.onStartup()
      })
      .catch(() => {
        // The load effect above already surfaces the actionable error.
      })
    return () => {
      cancelled = true
    }
  }, [ensureRuntime, hydrated, syncConnected])

  useEffect(() => {
    if (!hydrated || !hasPendingRotationRecovery || syncConnected) return
    if (!isOnline) {
      pendingRotationAttemptedRef.current = false
      return
    }
    if (pendingRotationAttemptedRef.current) return
    pendingRotationAttemptedRef.current = true
    let cancelled = false
    void ensureRuntime()
      .then((runtime) => {
        if (cancelled) return
        runtime.onStartup()
      })
      .catch(() => {
        // The runtime load effect above surfaces feature-chunk failures.
      })
    return () => {
      cancelled = true
    }
  }, [ensureRuntime, hasPendingRotationRecovery, hydrated, isOnline, syncConnected])

  const runSync = useCallback(
    async (
      silent = false,
      allowPlaintextMigration = false,
      chainDepth = 0,
      trigger?: AutoSyncTrigger,
    ): Promise<void> => {
      if (!hasValidSyncCredentials(syncCredsRef.current)) {
        if (!silent) latestCallbacksRef.current.onMissingCredentials?.()
        return
      }
      if (!buildSyncTargetBinding(settingsRef.current)) {
        if (!silent) {
          latestCallbacksRef.current.notify(
            '云同步目标配置无效，请检查 GitHub 用户名、仓库名、分支名与文件路径',
            'error',
          )
        }
        return
      }
      try {
        const runtime = await ensureRuntime()
        await runtime.runSync(silent, allowPlaintextMigration, chainDepth, trigger)
      } catch (error) {
        latestCallbacksRef.current.notify(error instanceof Error ? error.message : '云同步模块加载失败', 'error')
      }
    },
    [ensureRuntime, settingsRef, syncCredsRef],
  )

  const onLocalProgressMutated = useCallback(
    (next: SyncableProgress, opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' }) => {
      const runtime = runtimeRef.current
      if (runtime) {
        runtime.onLocalProgressMutated(next, opts)
        return
      }
      if (!hasValidSyncCredentials(syncCredsRef.current) && !hasPendingIntent(pendingCloudClearRef.current)) return
      void ensureRuntime()
        .then((loaded) => loaded.onLocalProgressMutated(next, opts))
        .catch(() => {
          // Background scheduling failures must not block local progress persistence.
        })
    },
    [ensureRuntime, syncCredsRef],
  )

  const onExternalProgressReset = useCallback(() => {
    runtimeRef.current?.onExternalProgressReset()
  }, [])

  const onSyncConfigChanged = useCallback((resetRemoteCache: boolean) => {
    const runtime = runtimeRef.current
    if (runtime) {
      runtime.onSyncConfigChanged(resetRemoteCache)
      return
    }
    if (runtimePromiseRef.current) {
      void runtimePromiseRef.current
        .then((loaded) => loaded.onSyncConfigChanged(resetRemoteCache))
        .catch(() => {
          // A failed feature-chunk load has no remote cache to invalidate.
        })
    }
  }, [])

  const onExitPractice = useCallback(() => {
    runtimeRef.current?.onExitPractice()
  }, [])

  const registerPendingCloudClear = useCallback(
    async (options: ClearProgressOptions, requestedAt?: number) => {
      const snapshot = progressRef.current
      const runtime = await ensureRuntime()
      return runtime.registerPendingCloudClear(options, requestedAt, snapshot)
    },
    [ensureRuntime, progressRef],
  )

  const rotatePassphrase = useCallback(
    async (nextPassphrase: string, persistCredentials?: (next: SyncCredentials) => Promise<boolean>) => {
      const runtime = await ensureRuntime()
      return persistCredentials
        ? runtime.rotatePassphrase(nextPassphrase, persistCredentials)
        : runtime.rotatePassphrase(nextPassphrase)
    },
    [ensureRuntime],
  )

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
    syncTargetValid,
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
