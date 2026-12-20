import type { ComponentChildren, RefObject } from 'preact'
import { useRef, useState } from 'preact/hooks'
import type { ClearProgressOptions } from '../../lib/merge'
import { ActionDialog } from '../ActionDialog'
import { DownloadIcon, TrashIcon } from '../Icons'

interface ClearRecordsDialogProps {
  triggerEl: HTMLButtonElement
  fallbackRestoreRef: RefObject<HTMLElement>
  settledCount: number
  activeCount: number
  noteCount: number
  starredCount: number
  starredTableCount: number
  syncConnected: boolean
  isOnline: boolean
  syncing: boolean
  backupPartDownloads: ComponentChildren
  onExportBackup: () => void
  onClearProgress: (options: ClearProgressOptions) => Promise<void>
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
  onClose: () => void
}

/**
 * Confirmation dialog for permanently clearing local (and optionally synced cloud) learning records.
 */
export function ClearRecordsDialog({
  triggerEl,
  fallbackRestoreRef,
  settledCount,
  activeCount,
  noteCount,
  starredCount,
  starredTableCount,
  syncConnected,
  isOnline,
  syncing,
  backupPartDownloads,
  onExportBackup,
  onClearProgress,
  onNotify,
  onClose,
}: ClearRecordsDialogProps) {
  const cancelClearRef = useRef<HTMLButtonElement | null>(null)
  const [includeNotes, setIncludeNotes] = useState(false)
  const [includeStarred, setIncludeStarred] = useState(false)
  const [confirmChecked, setConfirmChecked] = useState(false)
  const [clearing, setClearing] = useState(false)

  const hasLocalRuns = settledCount > 0 || activeCount > 0
  const hasSelectedData =
    syncConnected ||
    hasLocalRuns ||
    (includeNotes && noteCount > 0) ||
    (includeStarred && (starredCount > 0 || starredTableCount > 0))
  const canConfirmClear = confirmChecked && hasSelectedData && !clearing && !syncing

  async function handleConfirmClear() {
    if (!canConfirmClear) return
    setClearing(true)
    try {
      await onClearProgress({ includeNotes, includeStarred })
      onClose()
    } catch (error) {
      onNotify(error instanceof Error ? error.message : '保存云端清除请求失败，请重试', 'error')
    } finally {
      setClearing(false)
    }
  }

  return (
    <ActionDialog
      title="清除学习记录"
      triggerEl={triggerEl}
      initialFocusRef={cancelClearRef}
      fallbackRestoreRef={fallbackRestoreRef}
      canClose={!clearing}
      onClose={() => {
        if (!clearing) onClose()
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
                ? '同步到 GitHub 后，会清除其他设备上的对应记录。未同步到本机的新记录及后续更新会保留。'
                : '当前离线。联网后仅清除本次确认的记录，其他设备新增或更新的内容会保留。'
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
        <button type="button" className="btn soft clearRecordsBackup" disabled={clearing} onClick={onExportBackup}>
          <DownloadIcon size={14} />
          <span>先导出备份</span>
        </button>
        <button ref={cancelClearRef} type="button" className="btn ghost" disabled={clearing} onClick={onClose}>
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
  )
}
