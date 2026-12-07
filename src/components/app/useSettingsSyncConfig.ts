import { useCallback, useRef, useState } from 'preact/hooks'
import type { LocalSettings, SyncCredentials } from '../../types'
import {
  DEFAULT_LOCAL_SETTINGS,
  THEME_LOCAL_KEY,
  sanitizeSettingsForStorage,
  saveSettings,
  saveSyncCredentials,
} from '../../lib/storage'

interface UseSettingsSyncConfigParams {
  hydratedRef: { current: boolean }
  onSyncConfigChangedRef: { current: (targetChanged: boolean) => void }
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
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
  return {
    ...DEFAULT_LOCAL_SETTINGS,
    ...(typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
      ? { theme: 'dark' as const }
      : {}),
  }
}

/**
 * Manages persisted local preferences and IndexedDB-only sync credentials with atomic rollback
 * on failed updates and sync-target change notifications.
 */
export function useSettingsSyncConfig({ hydratedRef, onSyncConfigChangedRef, notify }: UseSettingsSyncConfigParams) {
  const [settings, setSettings] = useState<LocalSettings>(readInitialLocalSettings)
  // Credentials are persisted solely inside IndexedDB (never written to localStorage)
  const [syncCreds, setSyncCreds] = useState<SyncCredentials>({
    githubToken: '',
    syncPassphrase: '',
  })

  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const syncCredsRef = useRef(syncCreds)
  syncCredsRef.current = syncCreds

  const persistSettingsWithSnapshot = useCallback(
    async (
      updater: LocalSettings | ((prev: LocalSettings) => LocalSettings),
    ): Promise<{ ok: boolean; prev: LocalSettings; next: LocalSettings }> => {
      const prev = settingsRef.current
      if (!hydratedRef.current) return { ok: false, prev, next: prev }
      const rawNext = typeof updater === 'function' ? updater(prev) : updater
      const next = sanitizeSettingsForStorage(rawNext)
      settingsRef.current = next
      setSettings(next)
      try {
        await saveSettings(next)
        return { ok: true, prev, next }
      } catch (err) {
        settingsRef.current = prev
        setSettings(prev)
        notify(err instanceof Error ? err.message : '本地设置保存失败', 'error')
        return { ok: false, prev, next: prev }
      }
    },
    [hydratedRef, notify],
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
      const targetChanged =
        prev.githubOwner.trim() !== next.githubOwner.trim() ||
        prev.githubRepo.trim() !== next.githubRepo.trim() ||
        prev.githubBranch.trim() !== next.githubBranch.trim() ||
        prev.githubPath.trim() !== next.githubPath.trim()
      if (targetChanged || prev.autoSyncOnSubmit !== next.autoSyncOnSubmit) {
        onSyncConfigChangedRef.current(targetChanged)
      }
      return true
    },
    [onSyncConfigChangedRef, persistSettingsWithSnapshot],
  )

  const updateSyncConfigBundle = useCallback(
    async (nextSettings: LocalSettings, nextCreds: SyncCredentials): Promise<boolean> => {
      const prevSettings = settingsRef.current
      const prevCreds = syncCredsRef.current
      const cleanSettings = sanitizeSettingsForStorage(nextSettings)
      const cleanCreds: SyncCredentials = {
        githubToken: nextCreds.githubToken.trim(),
        syncPassphrase: nextCreds.syncPassphrase,
      }
      try {
        await saveSettings(cleanSettings)
        await saveSyncCredentials(cleanCreds)
      } catch (err) {
        await Promise.allSettled([saveSettings(prevSettings), saveSyncCredentials(prevCreds)])
        settingsRef.current = prevSettings
        syncCredsRef.current = prevCreds
        setSettings(prevSettings)
        setSyncCreds(prevCreds)
        onSyncConfigChangedRef.current(true)
        notify(
          err instanceof Error
            ? `同步配置保存失败，已回滚原有配置：${err.message}`
            : '同步配置保存失败，已回滚原有配置',
          'error',
        )
        return false
      }
      settingsRef.current = cleanSettings
      syncCredsRef.current = cleanCreds
      setSettings(cleanSettings)
      setSyncCreds(cleanCreds)
      onSyncConfigChangedRef.current(true)
      return true
    },
    [notify, onSyncConfigChangedRef],
  )

  const updateSyncCreds = useCallback(
    async (next: SyncCredentials): Promise<boolean> => {
      const clean: SyncCredentials = {
        githubToken: next.githubToken.trim(),
        syncPassphrase: next.syncPassphrase,
      }
      try {
        await saveSyncCredentials(clean)
        syncCredsRef.current = clean
        setSyncCreds(clean)
        onSyncConfigChangedRef.current(true)
        return true
      } catch (err) {
        notify(err instanceof Error ? err.message : '同步密钥保存失败', 'error')
        return false
      }
    },
    [notify, onSyncConfigChangedRef],
  )

  return {
    settings,
    setSettings,
    settingsRef,
    syncCreds,
    setSyncCreds,
    syncCredsRef,
    persistSettingsOnly,
    commitSettings,
    updateSyncConfigBundle,
    updateSyncCreds,
  }
}
