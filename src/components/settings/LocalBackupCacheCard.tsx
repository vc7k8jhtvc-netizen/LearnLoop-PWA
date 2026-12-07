import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { formatByteSize } from '../../lib/crypto'
import { prepareBackupDownloads, readBackupFiles, type BackupDownload } from '../../lib/backupFile'
import { downloadBlobFile, downloadTextFile } from '../../lib/download'
import { buildNotesMarkdownHandbook, type HandbookScope } from '../../lib/exportNotes'
import {
  HISTORY_ARCHIVE_FORMAT,
  HISTORY_RETENTION_PRESETS,
  type HistoryRetentionPresetId,
  buildSettledRunArchive,
  inspectProgressStorageHealth,
  previewSettledRunArchive,
} from '../../lib/historyArchive'
import type { ClearProgressOptions, RestoreProgressReport } from '../../lib/merge'
import { parseImportedBackupWithReport } from '../../lib/storage'
import { getMediaCacheStatus, requestMediaPrecache, type MediaCacheStatus } from '../../lib/mediaCacheStatus'
import type { SwStatus } from '../../lib/swRegister'
import type { ManifestSubject, SubjectPack, SyncableProgress } from '../../types'
import { ActionDialog } from '../ActionDialog'
import { ChevronDownIcon, DownloadIcon, FileTextIcon, RefreshIcon, TrashIcon, UploadIcon } from '../Icons'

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
  onRestoreHistoryArchive: (imported: SyncableProgress) => number
  onClearProgress: (options: ClearProgressOptions) => Promise<void>
  onArchiveSettledRuns: (runFingerprints: Readonly<Record<string, string>>, now?: number) => number
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

function getBeijingStamp(): string {
  const now = new Date(Date.now() + 8 * 3600 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`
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
  const cancelClearRef = useRef<HTMLButtonElement | null>(null)
  const [includeNotes, setIncludeNotes] = useState(false)
  const [includeStarred, setIncludeStarred] = useState(false)
  const [clearTrigger, setClearTrigger] = useState<HTMLButtonElement | null>(null)
  const [confirmChecked, setConfirmChecked] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [mediaCaching, setMediaCaching] = useState(false)
  const [mediaStatus, setMediaStatus] = useState<MediaCacheStatus | null>(null)
  const [retentionPresetId, setRetentionPresetId] = useState<HistoryRetentionPresetId>('keep_100')
  const [backupParts, setBackupParts] = useState<BackupDownload[]>([])
  const [archiveParts, setArchiveParts] = useState<BackupDownload[]>([])
  const [pendingArchive, setPendingArchive] = useState<{
    runFingerprints: Record<string, string>
    archivedCount: number
  } | null>(null)
  const [archiveBackupConfirmed, setArchiveBackupConfirmed] = useState(false)

  const storageHealth = useMemo(() => inspectProgressStorageHealth(progress), [progress])
  const [archiveExpanded, setArchiveExpanded] = useState(() => storageHealth.status !== 'healthy')

  useEffect(() => {
    if (storageHealth.status !== 'healthy') {
      setArchiveExpanded(true)
    }
  }, [storageHealth.status])

  const offlineReady = swStatus.state === 'registered' || swStatus.state === 'update_available'
  useEffect(() => {
    if (!offlineReady) return
    let active = true
    let interval: number | null = null
    const stopPolling = () => {
      if (interval !== null) {
        window.clearInterval(interval)
        interval = null
      }
    }
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return
      const status = await getMediaCacheStatus()
      if (!active) return
      if (status) {
        setMediaStatus((prev) =>
          prev && prev.cached === status.cached && prev.total === status.total && prev.caching === status.caching
            ? prev
            : status,
        )
        if (status.cached === status.total && !status.caching) {
          stopPolling()
        }
      }
    }
    void refresh()
    interval = window.setInterval(refresh, 5000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      stopPolling()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [offlineReady])

  const selectedPolicy = useMemo(
    () =>
      (HISTORY_RETENTION_PRESETS.find((preset) => preset.id === retentionPresetId) ?? HISTORY_RETENTION_PRESETS[0])
        .policy,
    [retentionPresetId],
  )
  const archivePreview = useMemo(() => previewSettledRunArchive(progress, selectedPolicy), [progress, selectedPolicy])

  function handleExportBackup() {
    try {
      const files = prepareBackupDownloads(
        `learnloop-progress-${getBeijingStamp()}.json`,
        JSON.stringify(progress) + '\n',
      )
      setBackupParts(files.length > 1 ? files : [])
      if (files.length === 1) {
        downloadBlobFile(files[0].name, files[0].blob)
        onNotify('已导出本地进度备份（不含 Token 与加密口令）', 'success')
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
    downloadTextFile(`${prefix}-${getBeijingStamp()}.md`, result.markdown, 'text/markdown;charset=utf-8')
    onNotify(`已导出 Markdown 手册（共 ${result.questionCount} 题）`, 'success')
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
      let recoveredTotal = 0
      if (isHistoryArchive) {
        recoveredTotal = onRestoreHistoryArchive(report.progress)
        onNotify(`历史归档已恢复 ${recoveredTotal} 轮记录`, recoveredTotal > 0 ? 'success' : 'info')
      } else {
        const restored = onImportProgress(report.progress)
        recoveredTotal =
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
        onNotify(`备份恢复完成：恢复 ${recoveredTotal} 条有效内容，跳过 ${skippedTotal} 条重复或无效记录。`)
      }
      const droppedTotal =
        report.droppedActiveRuns +
        report.droppedSettledRuns +
        report.droppedNotes +
        report.droppedDeletedIds +
        report.droppedRestoredIds +
        report.droppedStarred
      if (droppedTotal > 0) {
        onNotify(`已合并导入有效记录，另有 ${droppedTotal} 条格式异常条目被自动隔离跳过`, 'info')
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
  const hasSelectedData =
    syncConnected ||
    hasLocalRuns ||
    (includeNotes && noteCount > 0) ||
    (includeStarred && (starredCount > 0 || starredTableCount > 0))
  const clearDisabled = clearing || syncing || !hasClearableData
  const canConfirmClear = confirmChecked && hasSelectedData && !clearing && !syncing

  function closeClearDialog() {
    setClearTrigger(null)
    setConfirmChecked(false)
    setIncludeNotes(false)
    setIncludeStarred(false)
  }

  async function handleConfirmClear() {
    if (!canConfirmClear) return
    setClearing(true)
    try {
      await onClearProgress({ includeNotes, includeStarred })
      closeClearDialog()
    } catch (error) {
      onNotify(error instanceof Error ? error.message : '保存云端清除请求失败，请重试', 'error')
    } finally {
      setClearing(false)
    }
  }

  function handlePrepareArchiveExport() {
    const now = Date.now()
    const result = buildSettledRunArchive(progress, selectedPolicy, now)
    if (result.archivedRunIds.length === 0) {
      onNotify('当前保留策略下暂无需要归档的早期轮次', 'info')
      return
    }
    try {
      const files = prepareBackupDownloads(
        `learnloop-history-archive-${getBeijingStamp()}.json`,
        JSON.stringify(result.archive) + '\n',
      )
      setArchiveParts(files.length > 1 ? files : [])
      if (files.length === 1) downloadBlobFile(files[0].name, files[0].blob)
    } catch (err) {
      onNotify(
        err instanceof Error ? `归档导出失败，未修改本地记录：${err.message}` : '归档导出失败，未修改本地记录',
        'error',
      )
      return
    }
    setPendingArchive({
      runFingerprints: result.runFingerprints,
      archivedCount: result.archivedRunIds.length,
    })
    setArchiveBackupConfirmed(false)
  }

  function handleConfirmArchivePrune() {
    if (!pendingArchive || !archiveBackupConfirmed || archiveParts.length > 0) return
    const prunedCount = onArchiveSettledRuns(pendingArchive.runFingerprints)
    if (prunedCount < pendingArchive.archivedCount) {
      onNotify(`已精简 ${prunedCount} 轮。部分轮次在导出后已变更，请重新导出后再精简。`, 'info')
    } else {
      onNotify(`已精简 ${prunedCount} 轮早期记录`, 'success')
    }
    setPendingArchive(null)
    setArchiveBackupConfirmed(false)
  }

  async function handlePrecacheMedia() {
    setMediaCaching(true)
    const status = await requestMediaPrecache()
    if (status) setMediaStatus(status)
    setMediaCaching(false)
    if (!status || status.cached < status.total) {
      onNotify('部分题图尚未缓存，请联网重试', 'error')
    }
  }

  const mediaBusy = mediaCaching || mediaStatus?.caching
  const allMediaCached = mediaStatus !== null && mediaStatus.cached === mediaStatus.total
  const backupPartDownloads = backupParts.length > 0 && (
    <div className="securityCallout">
      <p>请下载全部备份分卷。恢复时，在「导入并合并」中一次选择同组的全部文件。</p>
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
        {swStatus.state === 'registered' && <span className="statusPill connected">题库与讲义已缓存</span>}
        {swStatus.state === 'preparing' && <span className="statusPill">正在缓存题库与讲义</span>}
        {swStatus.state === 'update_available' && <span className="statusPill connected">发现新版本</span>}
        {(swStatus.state === 'failed' || swStatus.state === 'unsupported') && (
          <span className="statusPill">离线缓存不可用</span>
        )}
      </div>
      <p className="sectionSub">所有做题记录默认保存在浏览器离线数据库中，随时可导出或无损合并。</p>

      {swStatus.state === 'update_available' && (
        <div className="securityCallout updateCallout" role="status">
          <strong>发现新版本离线缓存：</strong>
          后台已准备好最新应用、题库与讲义。
          {onApplySwUpdate && (
            <div className="settingsActions" style={{ marginTop: 10 }}>
              <button type="button" className="btn sm primary" onClick={onApplySwUpdate}>
                <RefreshIcon size={14} />
                <span>立即更新并刷新</span>
              </button>
            </div>
          )}
        </div>
      )}

      {swStatus.state === 'registered' && swStatus.updateError && (
        <div className="securityCallout" role="status">
          <strong>后台更新未完成：</strong>
          {swStatus.updateError}。
          {onRetrySw && (
            <div className="settingsActions" style={{ marginTop: 10 }}>
              <button type="button" className="btn sm soft" onClick={onRetrySw}>
                <RefreshIcon size={14} />
                <span>重试更新检查</span>
              </button>
            </div>
          )}
        </div>
      )}

      {(swStatus.state === 'failed' || swStatus.state === 'unsupported') && (
        <div className="securityCallout" role="status">
          <strong>离线缓存不可用：</strong>
          {swStatus.reason}。你仍可正常在线刷题和同步记录，但断网后无法离线加载题库。
          {swStatus.state === 'failed' && onRetrySw && (
            <div className="settingsActions" style={{ marginTop: 10 }}>
              <button type="button" className="btn sm soft" onClick={onRetrySw}>
                <RefreshIcon size={14} />
                <span>重新检测离线缓存</span>
              </button>
            </div>
          )}
        </div>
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

      {offlineReady && (
        <div className="settingsActions">
          <span className="sectionSub" role="status">
            {mediaStatus ? `离线题图 ${mediaStatus.cached}/${mediaStatus.total}` : '离线题图状态暂不可用'}
          </span>
          {!allMediaCached && (
            <button
              type="button"
              className="btn sm soft"
              disabled={mediaBusy || !isOnline}
              onClick={handlePrecacheMedia}
            >
              <DownloadIcon size={14} />
              <span>{mediaBusy ? '正在缓存题图…' : '缓存全部题图供离线查看'}</span>
            </button>
          )}
        </div>
      )}

      <div className="settingsActions">
        <button type="button" className="btn soft" onClick={handleExportBackup}>
          <DownloadIcon size={15} />
          <span>导出进度备份</span>
        </button>
        <button type="button" className="btn soft" onClick={() => handleExportHandbook('wrong_and_notes')}>
          <FileTextIcon size={15} />
          <span>导出复习手册 (.md)</span>
        </button>
        <button type="button" className="btn soft" onClick={() => handleExportHandbook('notes')}>
          <FileTextIcon size={15} />
          <span>仅导出笔记 (.md)</span>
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

      {!clearTrigger && backupPartDownloads}

      <div className="archiveRetentionRow">
        <div className="archiveHealthMeta">
          <span>
            同步载荷：<b>{formatByteSize(storageHealth.plaintextBytes)}</b> / 24 MB
          </span>
          <span
            className={`statusPill ${
              storageHealth.status === 'over_limit'
                ? 'danger'
                : storageHealth.status === 'warning'
                  ? 'warn'
                  : 'connected'
            }`}
          >
            {storageHealth.status === 'over_limit'
              ? '超出上限'
              : storageHealth.status === 'warning'
                ? '建议归档'
                : '正常'}
          </span>
        </div>
        <button
          type="button"
          className="linkToggleBtn"
          aria-expanded={archiveExpanded}
          onClick={() => setArchiveExpanded((v) => !v)}
        >
          <span>历史轮次归档与保留</span>
          <ChevronDownIcon size={14} className={archiveExpanded ? 'rotated' : undefined} />
        </button>
      </div>

      {archiveExpanded && (
        <div className="archiveRetentionPanel" role="region" aria-label="历史轮次归档与保留">
          <div className="archiveSelectRow">
            <label htmlFor="history-retention-policy">保留策略</label>
            <select
              id="history-retention-policy"
              className="archivePolicySelect"
              value={retentionPresetId}
              onChange={(e) => {
                setRetentionPresetId((e.target as HTMLSelectElement).value as HistoryRetentionPresetId)
                setPendingArchive(null)
                setArchiveParts([])
                setArchiveBackupConfirmed(false)
              }}
            >
              {HISTORY_RETENTION_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>
          <p className="archivePreviewText">
            {archivePreview.archivedRunCount > 0
              ? `按当前策略将导出并归档 ${archivePreview.archivedRunCount} 轮早期记录（保留 ${archivePreview.keptRunCount} 轮），预计可精简载荷约 ${formatByteSize(archivePreview.estimatedSavedBytes)}（精简后约 ${formatByteSize(archivePreview.resultingPlaintextBytes)}）；题目笔记、收藏夹与未交卷草稿均完整保留。`
              : `当前共 ${storageHealth.settledRunCount} 轮已结算记录，符合保留策略，暂无可归档的早期轮次。`}
          </p>
          <div className="settingsActions" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="btn sm soft"
              disabled={archivePreview.archivedRunCount === 0}
              onClick={handlePrepareArchiveExport}
            >
              <DownloadIcon size={14} />
              <span>第一步：导出归档文件</span>
            </button>
          </div>
          {pendingArchive && (
            <div className="securityCallout dangerCallout" role="region" aria-label="归档精简二次确认">
              <div>
                <strong>归档精简二次确认：</strong>
                已准备 {pendingArchive.archivedCount}{' '}
                轮早期记录。请先确认归档文件已经保存到你信任的位置。确认后会精简导出后未变更的轮次。
              </div>
              {archiveParts.length > 0 && (
                <div className="settingsActions">
                  <button
                    type="button"
                    className="btn sm soft"
                    onClick={() => {
                      const [file, ...remaining] = archiveParts
                      downloadBlobFile(file.name, file.blob)
                      setArchiveParts(remaining)
                    }}
                  >
                    下载下一归档分卷（剩余 {archiveParts.length} 份）
                  </button>
                </div>
              )}
              <label className="checkboxRow dangerConfirmCheckbox">
                <input
                  type="checkbox"
                  checked={archiveBackupConfirmed}
                  disabled={archiveParts.length > 0}
                  onChange={(e) => setArchiveBackupConfirmed((e.target as HTMLInputElement).checked)}
                />
                <span>我已确认归档文件保存成功，同意继续精简这 {pendingArchive.archivedCount} 轮记录</span>
              </label>
              <div className="settingsActions">
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() => {
                    setPendingArchive(null)
                    setArchiveParts([])
                    setArchiveBackupConfirmed(false)
                  }}
                >
                  取消归档精简
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={!archiveBackupConfirmed || archiveParts.length > 0}
                  onClick={handleConfirmArchivePrune}
                >
                  <TrashIcon size={14} />
                  <span>第二步：确认精简本地记录</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {hasPendingCloudClear && (
        <div className="securityCallout" role="status">
          <strong>待同步云端清除：</strong>
          恢复联网或下次同步时将自动清除远端对应学习记录。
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
        <ActionDialog
          title="清除学习记录"
          triggerEl={clearTrigger}
          initialFocusRef={cancelClearRef}
          fallbackRestoreRef={sectionTitleRef}
          onClose={() => {
            if (!clearing) closeClearDialog()
          }}
          description={
            <>
              <p className="clearRecordsWarning">
                <strong>此操作无法撤销。</strong>
                将清除本机 {settledCount} 轮已结算记录和 {activeCount}{' '}
                份进行中草稿，以及相关错题统计和薄弱考点诊断。建议先导出备份。
              </p>
              <p>
                {syncConnected
                  ? isOnline
                    ? 'GitHub 云端对应记录也会清除，并同步到其他已连接设备。'
                    : '当前离线。恢复联网后将自动清除 GitHub 云端对应记录。'
                  : '本次仅清除本机数据。重新连接含旧记录的云端仓库后，可再次执行清除。'}
              </p>
            </>
          }
        >
          <div className="clearRecordsOptions">
            <label className="checkboxRow">
              <input
                type="checkbox"
                checked={includeNotes}
                disabled={clearing}
                onChange={(e) => {
                  setIncludeNotes(e.currentTarget.checked)
                  setConfirmChecked(false)
                }}
              />
              <span>同时清除全部题目笔记（当前 {noteCount} 条）</span>
            </label>
            <label className="checkboxRow">
              <input
                type="checkbox"
                checked={includeStarred}
                disabled={clearing}
                onChange={(e) => {
                  setIncludeStarred(e.currentTarget.checked)
                  setConfirmChecked(false)
                }}
              />
              <span>
                同时清空全部收藏题目与条文表（当前 {starredCount} 题
                {starredTableCount > 0 ? ` · ${starredTableCount} 张表` : ''}）
              </span>
            </label>
            <label className="checkboxRow dangerConfirmCheckbox">
              <input
                type="checkbox"
                checked={confirmChecked}
                disabled={clearing || !hasSelectedData}
                onChange={(e) => setConfirmChecked(e.currentTarget.checked)}
              />
              <span>我确认永久清除所选记录{syncConnected ? '并同步到云端' : ''}</span>
            </label>
          </div>
          {backupPartDownloads}
          <div className="actionDialogActions">
            <button
              type="button"
              className="btn soft clearRecordsBackup"
              disabled={clearing}
              onClick={handleExportBackup}
            >
              <DownloadIcon size={14} />
              <span>先导出备份</span>
            </button>
            <button
              ref={cancelClearRef}
              type="button"
              className="btn ghost"
              disabled={clearing}
              onClick={closeClearDialog}
            >
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={!canConfirmClear}
              onClick={() => void handleConfirmClear()}
            >
              <TrashIcon size={14} />
              <span>{clearing ? (syncConnected && isOnline ? '正在清除并同步…' : '正在清除…') : '确认永久清除'}</span>
            </button>
          </div>
        </ActionDialog>
      )}
    </section>
  )
}
