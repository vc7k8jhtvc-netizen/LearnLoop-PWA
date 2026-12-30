import type { FontScale, PracticeMode, ThemeMode } from './progress'

// Sync/settings/local credential contracts.
export type SyncVisualState = 'disconnected' | 'syncing' | 'offline_dirty' | 'offline' | 'error' | 'pending' | 'synced'

export interface LocalSettings {
  githubOwner: string
  githubRepo: string
  githubBranch: string
  githubPath: string
  autoSyncOnSubmit: boolean
  defaultMode: PracticeMode
  theme?: ThemeMode
  fontScale?: FontScale
  lastSyncedAt?: number
  shuffleQuestions?: boolean
  shuffleOptions?: boolean
  autoAdvanceOnCorrect?: boolean
  instantCheckSingleChoice?: boolean
  disableCharacterShortcuts?: boolean
  lastSubjectCode?: string
  /** 用户在设置中关闭显示的科目代码；未设置或为空表示显示全部科目。 */
  hiddenSubjectCodes?: string[]
  /** @deprecated Legacy local-only starred table list migrated into SyncableProgress.starredTables. */
  starredTableIds?: string[]
}

export interface SyncCredentials {
  githubToken: string
  syncPassphrase: string
}

export interface SyncTargetBinding {
  owner: string
  repo: string
  branch: string
  path: string
}

export interface PendingCloudClear {
  /** Record identities and versions observed at confirmation. Absent for legacy requests. */
  clearVersions?: Record<string, number>
  target: SyncTargetBinding
  operationId?: string
  includeNotes: boolean
  includeStarred: boolean
  requestedAt: number
  notesRequestedAt?: number
  starredRequestedAt?: number
}
