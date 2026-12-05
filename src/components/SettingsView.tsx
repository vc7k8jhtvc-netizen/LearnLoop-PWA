import type { ClearProgressOptions, RestoreProgressReport } from '../lib/merge'
import type { SwStatus } from '../lib/swRegister'
import type {
  LocalSettings,
  ManifestSubject,
  SubjectPack,
  SyncCredentials,
  SyncVisualState,
  SyncableProgress,
} from '../types'
import { AppearancePreferencesCard } from './settings/AppearancePreferencesCard'
import { CloudSyncSettingsCard } from './settings/CloudSyncSettingsCard'
import { LocalBackupCacheCard } from './settings/LocalBackupCacheCard'
import { PromptTemplateCard } from './settings/PromptTemplateCard'
import { ChevronRightIcon, CloudIcon, DownloadIcon, SettingsIcon, SparklesIcon } from './Icons'

const SETTINGS_SECTIONS = [
  { id: 'settings-appearance', label: '外观与刷题', Icon: SettingsIcon },
  { id: 'settings-sync', label: '云同步', Icon: CloudIcon },
  { id: 'settings-review', label: '复盘模板', Icon: SparklesIcon },
  { id: 'settings-backup', label: '备份与离线', Icon: DownloadIcon },
] as const

interface Props {
  settings: LocalSettings
  syncCredentials: SyncCredentials
  progress: SyncableProgress
  subjects: ManifestSubject[]
  packs: Record<string, SubjectPack>
  syncing: boolean
  syncConnected?: boolean
  isOnline?: boolean
  hasPendingCloudClear?: boolean
  syncVisualState?: SyncVisualState
  swStatus?: SwStatus
  onRetrySw?: () => void
  onApplySwUpdate?: () => void
  onUpdateSettings: (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)) => Promise<boolean>
  onUpdateCredentials: (next: SyncCredentials) => Promise<boolean>
  onUpdateSyncConfig: (settings: LocalSettings, credentials: SyncCredentials) => Promise<boolean>
  onSyncNow: () => void
  onUpdatePromptTemplate: (text: string) => void
  onImportProgress: (imported: SyncableProgress) => RestoreProgressReport
  onRestoreHistoryArchive: (imported: SyncableProgress) => number
  onClearProgress: (options: ClearProgressOptions) => Promise<void>
  onArchiveSettledRuns: (runFingerprints: Readonly<Record<string, string>>, now?: number) => number
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function SettingsView({
  settings,
  syncCredentials,
  progress,
  subjects,
  packs,
  syncing,
  syncConnected = false,
  isOnline = true,
  hasPendingCloudClear = false,
  syncVisualState,
  swStatus = { state: 'idle' },
  onRetrySw,
  onApplySwUpdate,
  onUpdateSettings,
  onUpdateCredentials,
  onUpdateSyncConfig,
  onSyncNow,
  onUpdatePromptTemplate,
  onImportProgress,
  onRestoreHistoryArchive,
  onClearProgress,
  onArchiveSettledRuns,
  onNotify,
}: Props) {
  return (
    <main className="pageWrap settingsPage">
      <header className="pageHeader">
        <h1 className="pageTitle">学习偏好与设置</h1>
        <span className="settingsVersion">v{typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'}</span>
      </header>

      <div className="settingsLayout">
        <nav className="settingsNav" aria-label="设置分类">
          {SETTINGS_SECTIONS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-controls={id}
              onClick={() => {
                const section = document.getElementById(id)
                section?.focus({ preventScroll: true })
                section?.scrollIntoView({ block: 'start' })
              }}
            >
              <Icon size={17} />
              <span>{label}</span>
              <ChevronRightIcon size={14} className="settingsNavArrow" />
            </button>
          ))}
        </nav>
        <div className="settingsSections">
          <AppearancePreferencesCard settings={settings} onUpdateSettings={onUpdateSettings} onNotify={onNotify} />

          <CloudSyncSettingsCard
            settings={settings}
            syncCredentials={syncCredentials}
            syncing={syncing}
            syncVisualState={syncVisualState}
            onUpdateCredentials={onUpdateCredentials}
            onUpdateSyncConfig={onUpdateSyncConfig}
            onSyncNow={onSyncNow}
            onNotify={onNotify}
          />

          <PromptTemplateCard
            committedTemplate={progress.promptTemplate?.text}
            onUpdatePromptTemplate={onUpdatePromptTemplate}
            onNotify={onNotify}
          />

          <LocalBackupCacheCard
            progress={progress}
            subjects={subjects}
            packs={packs}
            swStatus={swStatus}
            syncing={syncing}
            syncConnected={syncConnected}
            isOnline={isOnline}
            hasPendingCloudClear={hasPendingCloudClear}
            onRetrySw={onRetrySw}
            onApplySwUpdate={onApplySwUpdate}
            onImportProgress={onImportProgress}
            onRestoreHistoryArchive={onRestoreHistoryArchive}
            onClearProgress={onClearProgress}
            onArchiveSettledRuns={onArchiveSettledRuns}
            onNotify={onNotify}
          />
        </div>
      </div>
    </main>
  )
}
