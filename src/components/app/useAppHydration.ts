import { useEffect } from 'preact/hooks'
import type { LocalSettings, PendingCloudClear, SyncCredentials, SyncableProgress } from '../../types'
import { migrateLegacyStarredTables } from '../../lib/merge/crdtRuns'
import {
  loadCloudClearOperations,
  loadProgress,
  loadSettings,
  loadSyncCredentials,
  requestPersistentStorage,
  sanitizeSettingsForStorage,
  saveProgress,
  saveSettings,
} from '../../lib/storage'

interface UseAppHydrationParams {
  externalSyncSeqRef: { current: number }
  progressRef: { current: SyncableProgress }
  settingsRef: { current: LocalSettings }
  syncCredsRef: { current: SyncCredentials }
  setProgress: (next: SyncableProgress) => void
  setSettings: (next: LocalSettings) => void
  setSyncCreds: (next: SyncCredentials) => void
  hydratePendingCloudClear: (ops: PendingCloudClear[]) => void
  setHydrated: (ready: boolean) => void
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
}

/**
 * Hydrates local progress, settings, IDB credentials, and pending cloud-clear intents once on boot,
 * including one-time migration of legacy LocalSettings.starredTableIds into CRDT progress.
 */
export function useAppHydration({
  externalSyncSeqRef,
  progressRef,
  settingsRef,
  syncCredsRef,
  setProgress,
  setSettings,
  setSyncCreds,
  hydratePendingCloudClear,
  setHydrated,
  notify,
}: UseAppHydrationParams) {
  useEffect(() => {
    requestPersistentStorage()
    let cancelled = false

    async function hydrateLocal() {
      try {
        const storedSettings = await loadSettings()
        const progressSeq = externalSyncSeqRef.current
        const [storedProgress, storedCreds, storedPendingClear] = await Promise.all([
          loadProgress(),
          loadSyncCredentials(),
          loadCloudClearOperations(),
        ])
        if (cancelled) return
        let initialSettings = storedSettings
        let initialProgress = storedProgress
        if (storedSettings.starredTableIds && storedSettings.starredTableIds.length > 0) {
          const migrated = migrateLegacyStarredTables(storedProgress, storedSettings.starredTableIds)
          let migrationPersisted = true
          if (migrated.migratedCount > 0) {
            try {
              const saved = await saveProgress(migrated.progress)
              if (cancelled) return
              initialProgress = saved.data ?? migrated.progress
            } catch {
              migrationPersisted = false
            }
          }
          if (migrationPersisted) {
            const { starredTableIds: _legacyStarred, ...restSettings } = storedSettings
            const cleanedSettings = sanitizeSettingsForStorage(restSettings)
            try {
              await saveSettings(cleanedSettings)
              if (cancelled) return
              initialSettings = cleanedSettings
            } catch {
              // Keep running even if legacy settings key cleanup fails; it retries safely on next boot.
            }
          }
        }
        if (externalSyncSeqRef.current === progressSeq) {
          progressRef.current = initialProgress
          setProgress(initialProgress)
        }
        settingsRef.current = initialSettings
        syncCredsRef.current = storedCreds
        setSettings(initialSettings)
        setSyncCreds(storedCreds)
        hydratePendingCloudClear(storedPendingClear)
        setHydrated(true)
      } catch (err) {
        if (cancelled) return
        setHydrated(true)
        notify(err instanceof Error ? err.message : '读取本地学习记录失败', 'error')
      }
    }

    void hydrateLocal()
    return () => {
      cancelled = true
    }
  }, [
    externalSyncSeqRef,
    hydratePendingCloudClear,
    notify,
    progressRef,
    setHydrated,
    setProgress,
    setSettings,
    setSyncCreds,
    settingsRef,
    syncCredsRef,
  ])
}
