import { useRef, useState } from 'preact/hooks'
import { prepareBackupDownloads, readBackupFiles, type BackupDownload } from '../../lib/backupFile'
import { formatBeijingFileStamp } from '../../lib/dateTime'
import { downloadBlobFile, downloadTextFile } from '../../lib/download'
import { buildNotesMarkdownHandbook, type HandbookScope } from '../../lib/exportNotes'
import { HISTORY_ARCHIVE_FORMAT } from '../../lib/historyArchiveFormat'
import { type ClearProgressOptions, type RestoreProgressReport, countDroppedSanitizeEntries } from '../../lib/merge'
import { parseImportedBackupWithReport } from '../../lib/storageRecovery'
import type { SwStatus } from '../../lib/swRegister'
import type { ManifestSubject, SubjectPack, SyncableProgress } from '../../types'
import { DownloadIcon, FileTextIcon, TrashIcon, UploadIcon } from '../Icons'
import { ClearRecordsDialog } from './ClearRecordsDialog'
import { HistoryArchiveSection } from './HistoryArchiveSection'
import { MediaCacheControls, SwStatusBadge, SwStatusCallouts } from './SwMediaCacheSection'

export function isNonStandaloneIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const platform = navigator.platform || ''
  const maxTouchPoints = navigator.maxTouchPoints || 0
  const isIos = /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1)
  if (!isIos) return false
  const nav = navigator as Navigator & { standalone?: boolean }
  const standalone =
    nav.standalone === true ||
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches)
  return !standalone
}

interface Props {
  progress: SyncableProgress
  subjects: ManifestSubject[]
  packs: Record<string, SubjectPack>
  swStatus: SwStatus
  syncing?: boolean
  syncConnected?: boolean
  isOnline?: boolean
  hasPendingCloudClear?: boolean
  onRetrySw?: () => void
  onApplySwUpdate?: () => void
  onImportProgress: (imported: SyncableProgress) => RestoreProgressReport
  onRestoreHistoryArchive: (imported: SyncableProgress, opts?: { silent?: boolean }) => number
  onClearProgress: (options: ClearProgressOptions) => Promise<void>
  onArchiveSettledRuns: (runFingerprints: Readonly<Record<string, string>>, now?: number) => number
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Settings section for Service Worker offline cache diagnostics/updates,
 * progress summary stats, JSON backup import/export, and Markdown handbooks.
 */
export function LocalBackupCacheCard({
  progress,
  subjects,
  packs,
  swStatus,
  syncing = false,
  syncConnected = false,
  isOnline = true,
  hasPendingCloudClear = false,
  onRetrySw,
  onApplySwUpdate,
  onImportProgress,
  onRestoreHistoryArchive,
  onClearProgress,
  onArchiveSettledRuns,
  onNotify,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const sectionTitleRef = useRef<HTMLHeadingElement | null>(null)
  const [clearTrigger, setClearTrigger] = useState<HTMLButtonElement | null>(null)
  const [backupParts, setBackupParts] = useState<BackupDownload[]>([])

  const offlineReady = swStatus.state === 'registered' || swStatus.state === 'update_available'

  function handleExportBackup() {
    try {
      const files = prepareBackupDownloads(
        `learnloop-progress-${formatBeijingFileStamp()}.json`,
        JSON.stringify(progress) + '\n',
      )
      setBackupParts(files.length > 1 ? files : [])
      if (files.length === 1) {
        downloadBlobFile(files[0].name, files[0].blob)
        onNotify('已导出本地进度备份（明文 JSON，不含 Token 与加密口令）', 'success')
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '备份导出失败', 'error')
    }
  }

  function handleExportHandbook(scope: HandbookScope) {
    const result = buildNotesMarkdownHandbook({
      subjects,
      packs,
      progress,
      scope,
    })
    if (result.questionCount === 0) {
      onNotify('当前暂无可导出的笔记或错题', 'info')
      return
    }
    const prefix = scope === 'notes' ? 'learnloop-notes' : 'learnloop-handbook'
    downloadTextFile(`${prefix}-${formatBeijingFileStamp()}.md`, result.markdown, 'text/markdown;charset=utf-8')
    onNotify(`已导出明文 Markdown 手册（共 ${result.questionCount} 题，请妥善保管）`, 'success')
  }

  async function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement
    const files = Array.from(input.files ?? [])
    if (files.length === 0) return
    try {
      const raw = await readBackupFiles(files)
      const parsed = JSON.parse(raw) as unknown
      const report = parseImportedBackupWithReport(parsed)
      const isHistoryArchive =
        Boolean(parsed) &&
        typeof parsed === 'object' &&
        (parsed as { format?: unknown }).format === HISTORY_ARCHIVE_FORMAT
      const droppedTotal = countDroppedSanitizeEntries(report)
      const droppedSuffix = droppedTotal > 0 ? `（另有 ${droppedTotal} 条格式异常条目被自动隔离跳过）` : ''
      if (isHistoryArchive) {
        const recoveredTotal = onRestoreHistoryArchive(report.progress, { silent: true })
        onNotify(`历史归档已恢复 ${recoveredTotal} 轮记录${droppedSuffix}`, recoveredTotal > 0 ? 'success' : 'info')
      } else {
        const restored = onImportProgress(report.progress)
        const recoveredTotal =
          restored.importedSettledCount +
          restored.restoredSettledCount +
          restored.importedActiveCount +
          restored.restoredActiveCount +
          restored.restoredNoteCount +
          restored.restoredStarredCount
        const skippedTotal =
          restored.skippedSettledCount +
          restored.skippedActiveCount +
          restored.skippedNoteCount +
          restored.skippedStarredCount
        onNotify(
          `备份恢复完成：恢复 ${recoveredTotal} 条有效内容，跳过 ${skippedTotal} 条重复或无效记录${droppedSuffix}。`,
        )
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入失败：无效的 JSON 文件', 'error')
    } finally {
      input.value = ''
    }
  }

  const settledCount = Object.keys(progress.settledRuns).length
  const activeCount = Object.keys(progress.activeRuns).length
  const noteCount = Object.values(progress.questionNotes).filter((n) => n.text.trim()).length
  const starredCount = Object.values(progress.starredQuestions ?? {}).filter((s) => s.starred).length
  const starredTableCount = Object.values(progress.starredTables ?? {}).filter((s) => s.starred).length
  const hasLocalRuns = settledCount > 0 || activeCount > 0
  const hasClearableData = syncConnected || hasLocalRuns || noteCount > 0 || starredCount > 0 || starredTableCount > 0
  const clearDisabled = syncing || !hasClearableData

  const backupPartDownloads = backupParts.length > 0 && (
    <div className="securityCallout">
      <p>请下载全部备份分卷（明文 JSON），恢复时一次选中同组全部文件。</p>
      <div className="settingsActions">
        {backupParts.map((file, i) => (
          <button
            key={file.name}
            type="button"
            className="btn sm soft"
            onClick={() => downloadBlobFile(file.name, file.blob)}
          >
            下载分卷 {i + 1} / {backupParts.length}
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <section id="settings-backup" className="sectionCard" tabIndex={-1} aria-labelledby="backup-cache-title">
      <div className="sectionHeadRow">
        <h2 id="backup-cache-title" ref={sectionTitleRef} className="sectionTitle" tabIndex={-1}>
          本地数据备份与离线缓存
        </h2>
        <SwStatusBadge swStatus={swStatus} />
      </div>
      <p className="sectionSub">所有做题记录默认保存在浏览器离线数据库中，随时可导出或无损合并。</p>

      <SwStatusCallouts swStatus={swStatus} onRetrySw={onRetrySw} onApplySwUpdate={onApplySwUpdate} />

      {isNonStandaloneIosSafari() && (
        <p className="settingsHint" role="note">
          建议「添加到主屏幕」：普通标签页 7 天未访问可能被 Safari 清理本地数据。
        </p>
      )}

      <div className="dataStatsRow">
        <div className="dataStatChip">
          <strong>{settledCount}</strong>
          <span>已结算轮次</span>
        </div>
        <div className="dataStatChip">
          <strong>{activeCount}</strong>
          <span>进行中草稿</span>
        </div>
        <div className="dataStatChip">
          <strong>{noteCount}</strong>
          <span>题目笔记</span>
        </div>
        <div className="dataStatChip">
          <strong>{starredCount}</strong>
          <span>收藏题目</span>
        </div>
      </div>

      <MediaCacheControls
        offlineReady={offlineReady}
        dataDeferred={swStatus.state === 'registered' && Boolean(swStatus.dataDeferred)}
        isOnline={isOnline}
        onNotify={onNotify}
      />

      <div className="settingsExportGroup">
        <span className="settingsGroupLabel">备份与迁移</span>
        <div className="settingsActions">
          <button type="button" className="btn primary" onClick={handleExportBackup}>
            <DownloadIcon size={15} />
            <span>导出进度备份</span>
          </button>
          <button type="button" className="btn soft" onClick={() => fileInputRef.current?.click()}>
            <UploadIcon size={15} />
            <span>导入并合并</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json,.llpart"
            multiple
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />
        </div>
      </div>

      <div className="settingsExportGroup">
        <span className="settingsGroupLabel">导出可读资料</span>
        <div className="settingsActions">
          <button type="button" className="btn ghost" onClick={() => handleExportHandbook('wrong_and_notes')}>
            <FileTextIcon size={15} />
            <span>导出复习手册 (.md)</span>
          </button>
          <button type="button" className="btn ghost" onClick={() => handleExportHandbook('notes')}>
            <FileTextIcon size={15} />
            <span>仅导出笔记 (.md)</span>
          </button>
        </div>
      </div>

      {!clearTrigger && backupPartDownloads}

      <details className="settingsDetails">
        <summary>导出文件说明</summary>
        <ul>
          <li>导出的 JSON 与 Markdown 为未加密明文（不含 Token 与口令），请妥善保管，勿公开分享。</li>
        </ul>
      </details>

      <HistoryArchiveSection
        progress={progress}
        getBeijingStamp={formatBeijingFileStamp}
        onArchiveSettledRuns={onArchiveSettledRuns}
        onNotify={onNotify}
      />

      {hasPendingCloudClear && (
        <div className="securityCallout" role="status">
          <strong>待同步云端清除：</strong>
          联网后自动清除远端对应记录。
        </div>
      )}

      <div className="settingsActions">
        <button
          type="button"
          className="btn dangerOutline"
          aria-haspopup="dialog"
          disabled={clearDisabled}
          onClick={(event) => setClearTrigger(event.currentTarget)}
        >
          <TrashIcon size={15} />
          <span>清除学习记录…</span>
        </button>
      </div>

      {clearTrigger && (
        <ClearRecordsDialog
          triggerEl={clearTrigger}
          fallbackRestoreRef={sectionTitleRef}
          settledCount={settledCount}
          activeCount={activeCount}
          noteCount={noteCount}
          starredCount={starredCount}
          starredTableCount={starredTableCount}
          syncConnected={syncConnected}
          isOnline={isOnline}
          syncing={syncing}
          backupPartDownloads={backupPartDownloads}
          onExportBackup={handleExportBackup}
          onClearProgress={onClearProgress}
          onNotify={onNotify}
          onClose={() => setClearTrigger(null)}
        />
      )}
    </section>
  )
}
