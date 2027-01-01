import { useCallback, useEffect, useState } from 'preact/hooks'
import { applyArchiveSettledRuns, applyHistoryArchiveRestore, applyImportedProgress } from '../lib/historyMaintenance'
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
import type { SettingsSectionId } from '../hooks/useHashRoute'
import { AiAssistantSettingsCard } from './settings/AiAssistantSettingsCard'
import { AppearancePreferencesCard } from './settings/AppearancePreferencesCard'
import { CloudSyncSettingsCard } from './settings/CloudSyncSettingsCard'
import { LocalBackupCacheCard } from './settings/LocalBackupCacheCard'
import { ChevronLeftIcon, ChevronRightIcon, CloudIcon, DownloadIcon, SettingsIcon, SparklesIcon } from './Icons'
import '../styles/shared-content.css'
import '../styles/settings.css'

const SETTINGS_SECTIONS = [
  { id: 'settings-appearance', label: '外观与刷题', Icon: SettingsIcon },
  { id: 'settings-sync', label: '云同步', Icon: CloudIcon },
  { id: 'settings-ai', label: 'AI 助手', Icon: SparklesIcon },
  { id: 'settings-backup', label: '备份与离线', Icon: DownloadIcon },
] as const

interface Props {
  initialSection?: SettingsSectionId
  onSectionChange?: (section: SettingsSectionId) => void
  returnToPracticeLabel?: string
  onReturnToPractice?: () => void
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
  onRotatePassphrase?: (
    nextPassphrase: string,
    persistCredentials?: (next: SyncCredentials) => Promise<boolean>,
  ) => Promise<{ rotatedAt: number; sha?: string; credentialsSaved?: boolean }>
  onClearProgress: (options: ClearProgressOptions) => Promise<void>
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function SettingsView({
  initialSection,
  onSectionChange,
  returnToPracticeLabel,
  onReturnToPractice,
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
  const [activeSectionId, setActiveSectionId] = useState<string>(
    initialSection ? `settings-${initialSection}` : SETTINGS_SECTIONS[0].id,
  )

  useEffect(() => {
    if (!initialSection) return
    const targetId = `settings-${initialSection}`
    setActiveSectionId(targetId)
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(targetId)
      el?.scrollIntoView?.({ block: 'start' })
      el?.focus?.({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [initialSection])

  const onImportProgress = useCallback(
    (imported: SyncableProgress): RestoreProgressReport => applyImportedProgress(commitProgress, imported),
    [commitProgress],
  )

  const onRestoreHistoryArchive = useCallback(
    (imported: SyncableProgress, opts?: { silent?: boolean }): number =>
      applyHistoryArchiveRestore(commitProgress, imported, { silent: opts?.silent, notify: onNotify }),
    [commitProgress, onNotify],
  )

  const onArchiveSettledRuns = useCallback(
    (runFingerprints: Readonly<Record<string, string>>, now = Date.now()): number =>
      applyArchiveSettledRuns(commitProgress, runFingerprints, now),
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
      {returnToPracticeLabel && onReturnToPractice && (
        <div className="settingsReturnBanner" role="region" aria-label="返回来源练习">
          <button type="button" className="btn sm soft" data-nav-guard="" onClick={onReturnToPractice}>
            <ChevronLeftIcon size={15} />
            <span>{returnToPracticeLabel}</span>
          </button>
          <span>配置完成后可一键回到刚才的位置继续</span>
        </div>
      )}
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
                const sectionId = id.replace(/^settings-/, '') as SettingsSectionId
                onSectionChange?.(sectionId)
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
          <AppearancePreferencesCard
            settings={settings}
            subjects={subjects}
            onUpdateSettings={onUpdateSettings}
            onNotify={onNotify}
          />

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

          <AiAssistantSettingsCard onNotify={onNotify} />

          <LocalBackupCacheCard
            progress={progress}
            subjects={subjects}
            packs={packs}
            hiddenSubjectCodes={settings.hiddenSubjectCodes ?? []}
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
