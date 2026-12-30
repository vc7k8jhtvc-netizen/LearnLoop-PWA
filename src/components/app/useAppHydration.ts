import { useEffect } from 'preact/hooks'
import type { LocalSettings, PendingCloudClear, SyncCredentials, SyncableProgress } from '../../types'
import { migrateLegacyStarredTables } from '../../lib/merge/crdtRuns'
import { takeProgressDropNotice } from '../../lib/progressDropQuarantine'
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
        const dropNotice = takeProgressDropNotice()
        if (dropNotice) {
          const parts: string[] = []
          if (dropNotice.droppedSettledRuns > 0) parts.push(`已交卷 ${dropNotice.droppedSettledRuns} 轮`)
          if (dropNotice.droppedActiveRuns > 0) parts.push(`进行中 ${dropNotice.droppedActiveRuns} 轮`)
          const location = dropNotice.savedTo === 'memory' ? '仅保留在本次会话内存中' : '已隔离保留原始数据'
          notify(
            `检测到 ${dropNotice.droppedTotal} 条本地记录校验异常（${parts.join('、')}），本次未加载但${location}；原记录未被静默覆盖`,
            'error',
            8000,
          )
        }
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
