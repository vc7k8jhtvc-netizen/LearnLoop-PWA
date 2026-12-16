import { useEffect, useMemo, useState } from 'preact/hooks'
import { prepareBackupDownloads, type BackupDownload } from '../../lib/backupFile'
import { downloadBlobFile } from '../../lib/download'
import {
  HISTORY_RETENTION_PRESETS,
  type HistoryRetentionPresetId,
  buildSettledRunArchive,
  inspectProgressStorageHealth,
  previewSettledRunArchive,
} from '../../lib/historyArchive'
import { formatByteSize } from '../../lib/payloadMetrics'
import type { SyncableProgress } from '../../types'
import { ChevronDownIcon, DownloadIcon, TrashIcon } from '../Icons'

interface HistoryArchiveSectionProps {
  progress: SyncableProgress
  getBeijingStamp: () => string
  onArchiveSettledRuns: (runFingerprints: Readonly<Record<string, string>>, now?: number) => number
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Storage health indicator and two-step settled-run export/prune archive workflow.
 */
export function HistoryArchiveSection({
  progress,
  getBeijingStamp,
  onArchiveSettledRuns,
  onNotify,
}: HistoryArchiveSectionProps) {
  const [retentionPresetId, setRetentionPresetId] = useState<HistoryRetentionPresetId>('keep_100')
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

  const selectedPolicy = useMemo(
    () =>
      (HISTORY_RETENTION_PRESETS.find((preset) => preset.id === retentionPresetId) ?? HISTORY_RETENTION_PRESETS[0])
        .policy,
    [retentionPresetId],
  )
  const archivePreview = useMemo(() => previewSettledRunArchive(progress, selectedPolicy), [progress, selectedPolicy])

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

  return (
    <>
      <div className="archiveRetentionRow">
        <div className="archiveHealthMeta">
          <span>
            历史归档占用：<b>{formatByteSize(storageHealth.plaintextBytes)}</b> / 24 MB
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
              ? `按当前策略将导出并归档 ${archivePreview.archivedRunCount} 轮早期记录（保留 ${archivePreview.keptRunCount} 轮），预计可释放空间约 ${formatByteSize(archivePreview.estimatedSavedBytes)}（精简后约 ${formatByteSize(archivePreview.resultingPlaintextBytes)}）；题目笔记、收藏夹与未交卷草稿均完整保留。`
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
    </>
  )
}
