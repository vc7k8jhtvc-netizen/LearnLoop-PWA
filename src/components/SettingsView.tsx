import { useCallback, useEffect, useState } from 'preact/hooks'
import { pruneSettledRuns, restoreHistoryArchive } from '../lib/historyArchiveOps'
import { type ClearProgressOptions, type RestoreProgressReport, restoreProgressFromBackup } from '../lib/merge'
import type { SwStatus } from '../lib/swRegister'
import type {
  LocalSettings,
  ManifestSubject,
  SubjectPack,
  SyncCredentials,
  SyncVisualState,
  SyncableProgress,
} from '../types'
import { AiAssistantSettingsCard } from './settings/AiAssistantSettingsCard'
import { AppearancePreferencesCard } from './settings/AppearancePreferencesCard'
import { CloudSyncSettingsCard } from './settings/CloudSyncSettingsCard'
import { LocalBackupCacheCard } from './settings/LocalBackupCacheCard'
import { PromptTemplateCard } from './settings/PromptTemplateCard'
import { ChevronRightIcon, CloudIcon, DownloadIcon, SettingsIcon, SparklesIcon } from './Icons'
import '../styles/shared-content.css'
import '../styles/settings.css'

const SETTINGS_SECTIONS = [
  { id: 'settings-appearance', label: '外观与刷题', Icon: SettingsIcon },
  { id: 'settings-sync', label: '云同步', Icon: CloudIcon },
  { id: 'settings-review', label: '复盘模板', Icon: SparklesIcon },
  { id: 'settings-ai', label: 'AI 助手', Icon: SparklesIcon },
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
  commitProgress: (updater: (prev: SyncableProgress) => SyncableProgress) => void
  onRetrySw?: () => void
  onApplySwUpdate?: () => void
  onUpdateSettings: (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)) => Promise<boolean>
  onUpdateCredentials: (next: SyncCredentials) => Promise<boolean>
  onUpdateSyncConfig: (settings: LocalSettings, credentials: SyncCredentials) => Promise<boolean>
  onSyncNow: () => void
  onRotatePassphrase?: (nextPassphrase: string) => Promise<{ rotatedAt: number; sha?: string }>
  onClearProgress: (options: ClearProgressOptions) => Promise<void>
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
  commitProgress,
  onRetrySw,
  onApplySwUpdate,
  onUpdateSettings,
  onUpdateCredentials,
  onUpdateSyncConfig,
  onSyncNow,
  onRotatePassphrase,
  onClearProgress,
  onNotify,
}: Props) {
  const [activeSectionId, setActiveSectionId] = useState<string>(SETTINGS_SECTIONS[0].id)

  const onUpdatePromptTemplate = useCallback(
    (text: string) => {
      const now = Date.now()
      commitProgress((prev) => {
        const editedAt = Math.max(now, (prev.promptTemplate?.updatedAt ?? 0) + 1)
        return {
          ...prev,
          updatedAt: Math.max(prev.updatedAt, editedAt),
          promptTemplate: { text, updatedAt: editedAt },
        }
      })
    },
    [commitProgress],
  )

  const onImportProgress = useCallback(
    (imported: SyncableProgress): RestoreProgressReport => {
      let report: RestoreProgressReport | null = null
      commitProgress((prev) => {
        report = restoreProgressFromBackup(prev, imported)
        return report.progress
      })
      if (!report) {
        throw new Error('导入进度失败，请重试')
      }
      return report
    },
    [commitProgress],
  )

  const onRestoreHistoryArchive = useCallback(
    (imported: SyncableProgress, opts?: { silent?: boolean }): number => {
      let restoredCount = 0
      commitProgress((prev) => {
        const restored = restoreHistoryArchive(prev, imported)
        restoredCount = restored.restoredCount
        return restoredCount > 0 ? restored.progress : prev
      })
      if (!opts?.silent) {
        onNotify(
          restoredCount > 0
            ? `已从历史归档恢复 ${restoredCount} 轮记录，并将恢复状态同步到云端合并逻辑`
            : '归档中没有可恢复的历史轮次',
          restoredCount > 0 ? 'success' : 'info',
        )
      }
      return restoredCount
    },
    [commitProgress, onNotify],
  )

  const onArchiveSettledRuns = useCallback(
    (runFingerprints: Readonly<Record<string, string>>, now = Date.now()): number => {
      let prunedCount = 0
      commitProgress((prev) => {
        const res = pruneSettledRuns(prev, Object.keys(runFingerprints), now, runFingerprints)
        prunedCount = res.prunedCount
        return prunedCount > 0 ? res.progress : prev
      })
      return prunedCount
    },
    [commitProgress],
  )

  useEffect(() => {
    const elements = SETTINGS_SECTIONS.map(({ id }) => document.getElementById(id)).filter(
      (el): el is HTMLElement => el !== null,
    )
    if (elements.length === 0 || typeof IntersectionObserver === 'undefined') return

    const visibleRatios = new Map<string, number>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          visibleRatios.set(entry.target.id, entry.isIntersecting ? entry.intersectionRatio : 0)
        }
        let bestId = ''
        let bestRatio = 0
        for (const { id } of SETTINGS_SECTIONS) {
          const ratio = visibleRatios.get(id) ?? 0
          if (ratio > bestRatio) {
            bestRatio = ratio
            bestId = id
          }
        }
        if (bestId) {
          setActiveSectionId(bestId)
        }
      },
      { rootMargin: '-12% 0px -55% 0px', threshold: [0, 0.2, 0.5, 0.8, 1] },
    )
    for (const el of elements) observer.observe(el)
    return () => observer.disconnect()
  }, [])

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
              className={activeSectionId === id ? 'active' : undefined}
              aria-current={activeSectionId === id ? 'location' : undefined}
              aria-controls={id}
              onClick={() => {
                setActiveSectionId(id)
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
            onRotatePassphrase={onRotatePassphrase}
            onNotify={onNotify}
          />

          <PromptTemplateCard
            committedTemplate={progress.promptTemplate?.text}
            onUpdatePromptTemplate={onUpdatePromptTemplate}
            onNotify={onNotify}
          />

          <AiAssistantSettingsCard onNotify={onNotify} />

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
