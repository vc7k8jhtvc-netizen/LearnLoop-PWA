import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { LocalSettings, SyncCredentials } from '../../types'
import {
  DEFAULT_LOCAL_SETTINGS,
  THEME_LOCAL_KEY,
  sanitizeSettingsForStorage,
  saveSettings,
  saveSyncCredentials,
  saveSettingsWithCredentials,
  loadSettings,
  loadSyncCredentials,
} from '../../lib/storage'
import { normalizeSyncPassphrase, validateSyncPassphrase } from '../../lib/syncCredentials'
import { subscribeStorageUpdates } from '../../lib/storageBroadcast'
import {
  AI_CONFIG_KEY,
  SETTINGS_KEY,
  SYNC_CREDS_KEY,
  buildSyncTargetBinding,
  isSameSyncTargetSettings,
} from '../../lib/storageSettings'

interface UseSettingsSyncConfigParams {
  hydratedRef: { current: boolean }
  onSyncConfigChangedRef: { current: (targetChanged: boolean) => void }
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
}

function sameSyncCredentials(a: SyncCredentials, b: SyncCredentials): boolean {
  return a.githubToken.trim() === b.githubToken.trim() && a.syncPassphrase === b.syncPassphrase
}

function readInitialLocalSettings(): LocalSettings {
  try {
    const savedPref = typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_LOCAL_KEY) : null
    if (savedPref === 'dark' || savedPref === 'light' || savedPref === 'system') {
      return { ...DEFAULT_LOCAL_SETTINGS, theme: savedPref }
    }
  } catch {
    // Ignore storage read errors during initial boot
  }
  return { ...DEFAULT_LOCAL_SETTINGS }
}

/**
 * Manages persisted local preferences and IndexedDB-only sync credentials with atomic rollback
 * on failed updates and sync-target change notifications.
 */
export function useSettingsSyncConfig({ hydratedRef, onSyncConfigChangedRef, notify }: UseSettingsSyncConfigParams) {
  const [settings, setSettingsState] = useState<LocalSettings>(readInitialLocalSettings)
  // Credentials are persisted solely inside IndexedDB (never written to localStorage)
  const [syncCreds, setSyncCredsState] = useState<SyncCredentials>({
    githubToken: '',
    syncPassphrase: '',
  })

  const settingsRef = useRef(settings)
  const syncCredsRef = useRef(syncCreds)
  const persistenceQueueRef = useRef<Promise<void>>(Promise.resolve())
  const storageRefreshQueueRef = useRef<Promise<void>>(Promise.resolve())

  const enqueuePersistence = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    const result = persistenceQueueRef.current.catch(() => undefined).then(task)
    persistenceQueueRef.current = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }, [])

  const adoptSettings = useCallback((next: LocalSettings) => {
    settingsRef.current = next
    setSettingsState(next)
  }, [])

  const adoptSyncCreds = useCallback((next: SyncCredentials) => {
    syncCredsRef.current = next
    setSyncCredsState(next)
  }, [])

  useEffect(() => {
    return subscribeStorageUpdates([SETTINGS_KEY, SYNC_CREDS_KEY, AI_CONFIG_KEY], () => {
      if (!hydratedRef.current) return
      const refresh = storageRefreshQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          try {
            const [nextSettings, nextCreds] = await Promise.all([loadSettings(), loadSyncCredentials()])
            const prevSettings = settingsRef.current
            const prevCreds = syncCredsRef.current
            adoptSettings(nextSettings)
            adoptSyncCreds(nextCreds)
            if (!isSameSyncTargetSettings(prevSettings, nextSettings) || !sameSyncCredentials(prevCreds, nextCreds)) {
              onSyncConfigChangedRef.current(true)
            } else if (prevSettings.autoSyncOnSubmit !== nextSettings.autoSyncOnSubmit) {
              onSyncConfigChangedRef.current(false)
            }
          } catch {
            // Ignore cross-tab refresh failures; the next local save will retry storage reads.
          }
        })
      storageRefreshQueueRef.current = refresh
    })
  }, [adoptSettings, adoptSyncCreds, hydratedRef, onSyncConfigChangedRef])

  const persistSettingsWithSnapshot = useCallback(
    async (
      updater: LocalSettings | ((prev: LocalSettings) => LocalSettings),
    ): Promise<{ ok: boolean; prev: LocalSettings; next: LocalSettings }> => {
      return enqueuePersistence(async () => {
        const prev = settingsRef.current
        if (!hydratedRef.current) return { ok: false, prev, next: prev }
        const rawNext = typeof updater === 'function' ? updater(prev) : updater
        const next = sanitizeSettingsForStorage(rawNext)
        adoptSettings(next)
        try {
          await saveSettings(next)
          return { ok: true, prev, next }
        } catch (err) {
          adoptSettings(prev)
          notify(err instanceof Error ? err.message : '本地设置保存失败', 'error')
          return { ok: false, prev, next: prev }
        }
      })
    },
    [adoptSettings, enqueuePersistence, hydratedRef, notify],
  )

  const persistSettingsOnly = useCallback(
    async (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)): Promise<boolean> => {
      const { ok } = await persistSettingsWithSnapshot(updater)
      return ok
    },
    [persistSettingsWithSnapshot],
  )

  const commitSettings = useCallback(
    async (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)): Promise<boolean> => {
      const { ok, prev, next } = await persistSettingsWithSnapshot(updater)
      if (!ok) return false
      const targetChanged = !isSameSyncTargetSettings(prev, next)
      if (targetChanged || prev.autoSyncOnSubmit !== next.autoSyncOnSubmit) {
        onSyncConfigChangedRef.current(targetChanged)
      }
      return true
    },
    [onSyncConfigChangedRef, persistSettingsWithSnapshot],
  )

  const updateSyncConfigBundle = useCallback(
    async (nextSettings: LocalSettings, nextCreds: SyncCredentials): Promise<boolean> => {
      return enqueuePersistence(async () => {
        const prevSettings = settingsRef.current
        const prevCreds = syncCredsRef.current
        // Only take the sync-target fields from the form snapshot so stale form props
        // cannot overwrite a newer theme, font or other preference update.
        const cleanSettings = sanitizeSettingsForStorage({
          ...prevSettings,
          githubOwner: nextSettings.githubOwner,
          githubRepo: nextSettings.githubRepo,
          githubBranch: nextSettings.githubBranch,
          githubPath: nextSettings.githubPath,
          autoSyncOnSubmit: nextSettings.autoSyncOnSubmit,
        })
        const cleanCreds: SyncCredentials = {
          githubToken: nextCreds.githubToken.trim(),
          syncPassphrase: nextCreds.syncPassphrase,
        }
        const previousPassphrase = normalizeSyncPassphrase(prevCreds.syncPassphrase)
        const nextPassphrase = normalizeSyncPassphrase(cleanCreds.syncPassphrase)
        if (nextPassphrase.length > 0 && nextPassphrase !== previousPassphrase) {
          const validation = validateSyncPassphrase(nextPassphrase)
          if (!validation.ok) {
            notify(validation.issue.message, 'error')
            return false
          }
        }
        const canVerifyTarget = cleanCreds.githubToken.length > 0 && Boolean(buildSyncTargetBinding(cleanSettings))
        if (
          canVerifyTarget &&
          previousPassphrase.length > 0 &&
          nextPassphrase.length > 0 &&
          nextPassphrase !== previousPassphrase
        ) {
          try {
            const { verifySyncPassphraseForRemote } = await import('../../lib/githubSync')
            await verifySyncPassphraseForRemote(cleanSettings, cleanCreds)
          } catch (err) {
            notify(err instanceof Error ? err.message : '无法验证新的同步口令', 'error')
            return false
          }
        }
        adoptSettings(cleanSettings)
        adoptSyncCreds(cleanCreds)
        try {
          await saveSettingsWithCredentials(cleanSettings, cleanCreds)
        } catch (err) {
          adoptSettings(prevSettings)
          adoptSyncCreds(prevCreds)
          notify(
            err instanceof Error
              ? `同步配置保存失败，原有配置保持不变：${err.message}`
              : '同步配置保存失败，原有配置保持不变',
            'error',
          )
          return false
        }
        onSyncConfigChangedRef.current(true)
        return true
      })
    },
    [adoptSettings, adoptSyncCreds, enqueuePersistence, notify, onSyncConfigChangedRef],
  )

  const updateSyncCreds = useCallback(
    async (next: SyncCredentials): Promise<boolean> => {
      return enqueuePersistence(async () => {
        const prev = syncCredsRef.current
        const clean: SyncCredentials = {
          githubToken: next.githubToken.trim(),
          syncPassphrase: next.syncPassphrase,
        }
        const prevPassphrase = normalizeSyncPassphrase(prev.syncPassphrase)
        const nextPassphrase = normalizeSyncPassphrase(clean.syncPassphrase)
        if (nextPassphrase.length > 0 && nextPassphrase !== prevPassphrase) {
          const validation = validateSyncPassphrase(nextPassphrase)
          if (!validation.ok) {
            notify(validation.issue.message, 'error')
            return false
          }
        }
        adoptSyncCreds(clean)
        try {
          await saveSyncCredentials(clean)
          onSyncConfigChangedRef.current(true)
          return true
        } catch (err) {
          adoptSyncCreds(prev)
          notify(err instanceof Error ? err.message : '同步密钥保存失败', 'error')
          return false
        }
      })
    },
    [adoptSyncCreds, enqueuePersistence, notify, onSyncConfigChangedRef],
  )

  return {
    settings,
    setSettings: adoptSettings,
    settingsRef,
    syncCreds,
    setSyncCreds: adoptSyncCreds,
    syncCredsRef,
    persistSettingsOnly,
    commitSettings,
    updateSyncConfigBundle,
    updateSyncCreds,
  }
}
