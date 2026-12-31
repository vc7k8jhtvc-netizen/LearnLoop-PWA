import type { FontScale, LocalSettings, SyncCredentials, SyncTargetBinding, ThemeMode } from '../types'
import {
  idbGetRaw,
  idbPutRaw,
  readLocalStorageRaw,
  readLocalStorageString,
  removeLocalStorageItem,
  unwrapEnvelope,
  writeLocalStorageRaw,
  writeLocalStorageString,
} from './idbClient'

export const SETTINGS_KEY = 'settings-v1'
export const SYNC_CREDS_KEY = 'sync-creds-v1'
export const AI_CONFIG_KEY = 'ai-config-v1'

export const THEME_LOCAL_KEY = 'learnloop:theme'
export const LEGACY_SETTINGS_LOCAL_KEY = 'learnloop:settings-v1'
export const SETTINGS_PREFS_LOCAL_KEY = 'learnloop:prefs-v1'
const LEGACY_SECRET_MIGRATION_KEY = 'learnloop:legacy-secret-migrated-v1'
const LEGACY_SECRET_MIGRATION_IDB_KEY = 'legacy-secret-migrated-v1'

export const DEFAULT_LOCAL_SETTINGS: LocalSettings = {
  githubOwner: 'vc7k8jhtvc-netizen',
  githubRepo: 'LearnLoop-PWA',
  githubBranch: 'sync',
  githubPath: 'progress.json',
  autoSyncOnSubmit: true,
  defaultMode: 'exam',
  theme: 'system',
}

export function normalizeThemeMode(value: unknown): ThemeMode {
  if (value === 'dark' || value === 'light' || value === 'system') return value
  return 'system'
}

function hasStoredThemeChoice(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const theme = (raw as Record<string, unknown>).theme
  return theme === 'dark' || theme === 'light' || theme === 'system'
}

export function persistThemePreference(theme: ThemeMode): void {
  try {
    globalThis.localStorage?.setItem(THEME_LOCAL_KEY, theme)
  } catch {
    // Ignore storage quota issues for lightweight theme hint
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
  const lastSubjectCode =
    typeof obj.lastSubjectCode === 'string' && /^[a-z0-9_-]{1,64}$/i.test(obj.lastSubjectCode.trim())
      ? obj.lastSubjectCode.trim()
      : undefined
  const rawHiddenSubjectCodes = Array.isArray(obj.hiddenSubjectCodes) ? obj.hiddenSubjectCodes : []
  const hiddenSubjectCodes: string[] = []
  const seenHiddenSubjectCodes = new Set<string>()
  for (const item of rawHiddenSubjectCodes) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > 64 || seenHiddenSubjectCodes.has(trimmed)) continue
    if (!/^[a-z0-9_-]+$/i.test(trimmed)) continue
    seenHiddenSubjectCodes.add(trimmed)
    hiddenSubjectCodes.push(trimmed)
    if (hiddenSubjectCodes.length >= 32) break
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
    ...(lastSubjectCode ? { lastSubjectCode } : {}),
    ...(hiddenSubjectCodes.length > 0 ? { hiddenSubjectCodes } : {}),
    ...(typeof obj.lastSyncedAt === 'number' && Number.isFinite(obj.lastSyncedAt)
      ? { lastSyncedAt: obj.lastSyncedAt }
      : {}),
    ...(obj.shuffleQuestions === true ? { shuffleQuestions: true } : {}),
    ...(obj.shuffleOptions === true ? { shuffleOptions: true } : {}),
    ...(obj.autoAdvanceOnCorrect === true ? { autoAdvanceOnCorrect: true } : {}),
    ...(obj.instantCheckSingleChoice === true ? { instantCheckSingleChoice: true } : {}),
    ...(obj.disableCharacterShortcuts === true ? { disableCharacterShortcuts: true } : {}),
    ...(starredTableIds.length > 0 ? { starredTableIds } : {}),
  }
}

export function sanitizeCredentials(raw: unknown): SyncCredentials {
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

export type SyncTargetSettings = Pick<LocalSettings, 'githubOwner' | 'githubRepo' | 'githubBranch' | 'githubPath'>

/**
 * Compares two raw sync-target settings using the same normalization as
 * `buildSyncTargetBinding`, falling back to trimmed text while a target is invalid/incomplete.
 */
export function isSameSyncTargetSettings(a: SyncTargetSettings, b: SyncTargetSettings): boolean {
  const targetA = buildSyncTargetBinding(a)
  const targetB = buildSyncTargetBinding(b)
  if (targetA && targetB) return isSameSyncTarget(targetA, targetB)
  return (
    a.githubOwner.trim() === b.githubOwner.trim() &&
    a.githubRepo.trim() === b.githubRepo.trim() &&
    a.githubBranch.trim() === b.githubBranch.trim() &&
    a.githubPath.trim() === b.githubPath.trim()
  )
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

export function pickNewerCandidate<T>(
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

export async function loadSettingsWithHandlers(handlers: {
  observeRevision: (key: string, revision: number) => void
  saveSyncCredentials: (creds: SyncCredentials) => Promise<void>
  enqueueSettingsScrub: (settings: LocalSettings) => Promise<void>
}): Promise<LocalSettings> {
  let migratedTheme: ThemeMode | undefined
  const hasLegacySecretMigrationMarker = async (): Promise<boolean> => {
    if (readLocalStorageString(LEGACY_SECRET_MIGRATION_KEY) === '1') return true
    try {
      const raw = await idbGetRaw(LEGACY_SECRET_MIGRATION_IDB_KEY)
      return Boolean(raw && typeof raw === 'object' && (raw as { migrated?: unknown }).migrated === true)
    } catch {
      return false
    }
  }
  const markLegacySecretMigrated = async (): Promise<void> => {
    writeLocalStorageString(LEGACY_SECRET_MIGRATION_KEY, '1')
    try {
      await idbPutRaw(LEGACY_SECRET_MIGRATION_IDB_KEY, { __v: 1, migrated: true, migratedAt: Date.now() })
    } catch {
      // The localStorage marker still prevents re-import when IDB is unavailable.
    }
  }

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
      if (legacyToken && !(await hasLegacySecretMigrationMarker())) {
        try {
          const credsRaw = await idbGetRaw(SYNC_CREDS_KEY)
          const credsUnwrapped = unwrapEnvelope<unknown>(credsRaw)
          if (credsUnwrapped) {
            handlers.observeRevision(SYNC_CREDS_KEY, credsUnwrapped.revision)
          }
          const existingCreds = credsUnwrapped
            ? sanitizeCredentials(credsUnwrapped.data)
            : { githubToken: '', syncPassphrase: '' }
          if (!existingCreds.githubToken) {
            await handlers.saveSyncCredentials({
              githubToken: legacyToken,
              syncPassphrase: existingCreds.syncPassphrase,
            })
          }
          // One-shot marker: even if scrubbing settings-v1 fails below, later
          // launches must never resurrect a legacy token the user later clears.
          await markLegacySecretMigrated()
        } catch {
          migratedOk = false
        }
      }

      const cleanIdb = sanitizeSettingsForStorage(rawObj)
      // Legacy snapshots stored before the theme field existed must not let the sanitizer
      // default (`system`) overwrite a theme recovered from legacy settings/localStorage.
      if (migratedTheme && !hasStoredThemeChoice(rawObj)) cleanIdb.theme = migratedTheme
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
    if (migratedTheme && !hasStoredThemeChoice(rawObj)) cleanLocal.theme = migratedTheme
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
    handlers.observeRevision(SETTINGS_KEY, winner.revision)
    settings = winner.data
  }

  // Scrub legacy secret fields only after picking the newest candidate across IDB & localStorage
  if (idbNeedsScrub) {
    await handlers.enqueueSettingsScrub(settings).catch(() => {})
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
