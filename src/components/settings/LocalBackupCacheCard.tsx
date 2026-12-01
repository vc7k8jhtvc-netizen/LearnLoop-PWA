import { useRef } from 'preact/hooks'
import { downloadJsonFile, downloadTextFile } from '../../lib/download'
import { buildNotesMarkdownHandbook, type HandbookScope } from '../../lib/exportNotes'
import { parseImportedBackupWithReport } from '../../lib/storage'
import type { SwStatus } from '../../lib/swRegister'
import type { ManifestSubject, SubjectPack, SyncableProgress } from '../../types'
import { DownloadIcon, FileTextIcon, RefreshIcon, UploadIcon } from '../Icons'

interface Props {
  progress: SyncableProgress
  subjects: ManifestSubject[]
  packs: Record<string, SubjectPack>
  swStatus: SwStatus
  onRetrySw?: () => void
  onApplySwUpdate?: () => void
  onImportProgress: (imported: SyncableProgress) => void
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
  onRetrySw,
  onApplySwUpdate,
  onImportProgress,
  onNotify,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  function handleExportBackup() {
    const payload = JSON.stringify(progress, null, 2) + '\n'
    downloadJsonFile(`learnloop-progress-${getBeijingStamp()}.json`, payload)
    onNotify('已导出本地进度备份（不含 Token 与加密口令）', 'success')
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
    downloadTextFile(
      `${prefix}-${getBeijingStamp()}.md`,
      result.markdown,
      'text/markdown;charset=utf-8',
    )
    onNotify(`已导出 Markdown 手册（共 ${result.questionCount} 题）`, 'success')
  }

  async function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    try {
      const raw = await file.text()
      const report = parseImportedBackupWithReport(JSON.parse(raw))
      onImportProgress(report.progress)
      const droppedTotal =
        report.droppedActiveRuns +
        report.droppedSettledRuns +
        report.droppedNotes +
        report.droppedDeletedIds +
        report.droppedStarred
      if (droppedTotal > 0) {
        onNotify(
          `已合并导入有效记录，另有 ${droppedTotal} 条格式异常条目被自动隔离跳过`,
          'info',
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

  return (
    <section className="sectionCard">
      <div className="sectionHeadRow">
        <h2 className="sectionTitle">本地数据备份与离线缓存</h2>
        {swStatus.state === 'registered' && (
          <span className="statusPill connected">离线缓存已就绪</span>
        )}
        {swStatus.state === 'update_available' && (
          <span className="statusPill connected">发现新版本</span>
        )}
        {(swStatus.state === 'failed' || swStatus.state === 'unsupported') && (
          <span className="statusPill">离线缓存不可用</span>
        )}
      </div>
      <p className="sectionSub">所有做题记录默认保存在浏览器离线数据库中，随时可导出或无损合并。</p>

      {swStatus.state === 'update_available' && (
        <div className="securityCallout updateCallout" role="status">
          <strong>发现新版本离线缓存：</strong>
          后台已准备好最新应用与题库缓存，点击下方按钮即可平滑切换至新版本。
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

      <div className="settingsActions">
        <button type="button" className="btn soft" onClick={handleExportBackup}>
          <DownloadIcon size={15} />
          <span>导出进度备份</span>
        </button>
        <button
          type="button"
          className="btn soft"
          onClick={() => handleExportHandbook('wrong_and_notes')}
        >
          <FileTextIcon size={15} />
          <span>导出复习手册 (.md)</span>
        </button>
        <button
          type="button"
          className="btn soft"
          onClick={() => handleExportHandbook('notes')}
        >
          <FileTextIcon size={15} />
          <span>仅导出笔记 (.md)</span>
        </button>
        <button
          type="button"
          className="btn soft"
          onClick={() => fileInputRef.current?.click()}
        >
          <UploadIcon size={15} />
          <span>导入并合并</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />
      </div>
    </section>
  )
}
