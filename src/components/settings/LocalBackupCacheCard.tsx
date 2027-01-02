import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useSubjectPackDirectoryState } from '../../hooks/useSubjectPacks'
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

export interface HandbookSubjectLoadSummary {
  total: number
  loaded: number
  allLoaded: boolean
  missing: ManifestSubject[]
  loading: ManifestSubject[]
  failed: ManifestSubject[]
}

export function summarizeHandbookSubjectLoad({
  subjects,
  packs,
  loadingSubjects,
  packErrors,
}: {
  subjects: readonly ManifestSubject[]
  packs: Record<string, SubjectPack>
  loadingSubjects?: Record<string, boolean>
  packErrors?: Record<string, string>
}): HandbookSubjectLoadSummary {
  let loaded = 0
  const missing: ManifestSubject[] = []
  const loading: ManifestSubject[] = []
  const failed: ManifestSubject[] = []
  for (const subject of subjects) {
    if (packs[subject.code]) {
      loaded += 1
      continue
    }
    missing.push(subject)
    if (loadingSubjects?.[subject.code]) loading.push(subject)
    else if (packErrors?.[subject.code]) failed.push(subject)
  }
  return {
    total: subjects.length,
    loaded,
    allLoaded: missing.length === 0,
    missing,
    loading,
    failed,
  }
}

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
  loadingSubjects?: Record<string, boolean>
  packErrors?: Record<string, string>
  hiddenSubjectCodes?: readonly string[]
  swStatus: SwStatus
  syncing?: boolean
  syncConnected?: boolean
  isOnline?: boolean
  hasPendingCloudClear?: boolean
  onRetrySw?: () => void
  onApplySwUpdate?: () => void
  onLoadSubjects?: (codes: readonly string[]) => void
  onRetrySubjects?: (codes: readonly string[]) => void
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
  loadingSubjects,
  packErrors,
  hiddenSubjectCodes = [],
  swStatus,
  syncing = false,
  syncConnected = false,
  isOnline = true,
  hasPendingCloudClear = false,
  onRetrySw,
  onApplySwUpdate,
  onLoadSubjects,
  onRetrySubjects,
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
  const [pendingExportScope, setPendingExportScope] = useState<HandbookScope | null>(null)
  const dispatchedLoadStateRef = useRef<HandbookSubjectLoadSummary | null>(null)
  const directoryState = useSubjectPackDirectoryState()
  const resolvedLoadingSubjects = loadingSubjects ?? directoryState.loadingSubjects
  const resolvedPackErrors = packErrors ?? directoryState.packErrors
  const loadMissingSubjects = onLoadSubjects ?? directoryState.loadSubjects
  const retryMissingSubjects = onRetrySubjects ?? directoryState.retrySubjects

  const subjectLoad = useMemo(
    () =>
      summarizeHandbookSubjectLoad({
        subjects,
        packs,
        loadingSubjects: resolvedLoadingSubjects,
        packErrors: resolvedPackErrors,
      }),
    [subjects, packs, resolvedLoadingSubjects, resolvedPackErrors],
  )
  const exportBusy = pendingExportScope !== null || subjectLoad.loading.length > 0

  const loadSubjectBatch = useCallback(
    (failedCodes: readonly string[], missingCodes: readonly string[]): boolean => {
      const failed = Array.from(new Set(failedCodes))
      const missing = Array.from(new Set(missingCodes))
      if (failed.length === 0 && missing.length === 0) return false
      dispatchedLoadStateRef.current = subjectLoad
      if (retryMissingSubjects) {
        if (failed.length > 0) retryMissingSubjects(failed)
        if (missing.length > 0) {
          if (!loadMissingSubjects) return false
          loadMissingSubjects(missing)
        }
        return true
      }
      if (!loadMissingSubjects) return false
      loadMissingSubjects([...failed, ...missing])
      return true
    },
    [loadMissingSubjects, retryMissingSubjects, subjectLoad],
  )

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

  const runHandbookExport = useCallback(
    (scope: HandbookScope) => {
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
    },
    [subjects, packs, progress, onNotify],
  )

  const pendingSubjectGroups = useCallback(() => {
    const loadingCodes = new Set(subjectLoad.loading.map((subject) => subject.code))
    const failedCodes = subjectLoad.failed
      .filter((subject) => !loadingCodes.has(subject.code))
      .map((subject) => subject.code)
    const failedSet = new Set(failedCodes)
    const missingCodes = subjectLoad.missing
      .filter((subject) => !loadingCodes.has(subject.code) && !failedSet.has(subject.code))
      .map((subject) => subject.code)
    return { failedCodes, missingCodes }
  }, [subjectLoad])

  function handleExportHandbook(scope: HandbookScope) {
    if (exportBusy) return
    if (subjectLoad.allLoaded) {
      runHandbookExport(scope)
      return
    }
    const canAutoLoad = Boolean(loadMissingSubjects || retryMissingSubjects) || directoryState.subjects.length > 0
    if (!canAutoLoad) {
      onNotify('部分科目题库尚未加载完成，请稍后重试再导出', 'error')
      return
    }
    const { failedCodes, missingCodes } = pendingSubjectGroups()
    if (!loadSubjectBatch(failedCodes, missingCodes)) {
      onNotify('部分科目题库尚未加载完成，请稍后重试再导出', 'error')
      return
    }
    setPendingExportScope(scope)
    onNotify(
      `已加载 ${subjectLoad.loaded}/${subjectLoad.total} 科题库，正在加载缺失科目，完成后将自动导出复习手册`,
      'info',
    )
  }

  useEffect(() => {
    if (!pendingExportScope) return
    if (subjectLoad.loading.length > 0) return
    if (subjectLoad.failed.length > 0) {
      if (dispatchedLoadStateRef.current === subjectLoad) return
      dispatchedLoadStateRef.current = null
      setPendingExportScope(null)
      onNotify(
        `仍有 ${subjectLoad.failed.length} 科题库加载失败（${subjectLoad.failed.map((s) => s.shortName).join('、')}），请重试后再导出`,
        'error',
      )
      return
    }
    if (!subjectLoad.allLoaded) {
      const { missingCodes } = pendingSubjectGroups()
      if (missingCodes.length === 0 || !loadSubjectBatch([], missingCodes)) {
        setPendingExportScope(null)
        onNotify('部分科目题库尚未加载完成，请稍后重试再导出', 'error')
      }
      return
    }
    const scope = pendingExportScope
    dispatchedLoadStateRef.current = null
    setPendingExportScope(null)
    runHandbookExport(scope)
  }, [pendingExportScope, subjectLoad, runHandbookExport, onNotify, loadSubjectBatch, pendingSubjectGroups])

  function handleLoadMissingSubjects() {
    if (exportBusy) return
    const canAutoLoad = Boolean(loadMissingSubjects || retryMissingSubjects) || directoryState.subjects.length > 0
    if (!canAutoLoad) {
      onNotify('请先等待题库加载完成', 'info')
      return
    }
    const { failedCodes, missingCodes } = pendingSubjectGroups()
    if (failedCodes.length === 0 && missingCodes.length === 0) return
    if (!loadSubjectBatch(failedCodes, missingCodes)) {
      onNotify('部分科目题库尚未加载完成，请稍后重试', 'error')
      return
    }
    if (failedCodes.length > 0 && missingCodes.length > 0) {
      onNotify(`正在重试加载 ${failedCodes.length} 科失败题库，并继续加载 ${missingCodes.length} 科缺失题库`, 'info')
    } else {
      onNotify(
        failedCodes.length > 0
          ? `正在重试加载 ${failedCodes.length} 科失败题库`
          : `正在加载 ${missingCodes.length} 科缺失题库`,
        'info',
      )
    }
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
        onNotify(`历史归档已恢复 ${recoveredTotal} 项记录${droppedSuffix}`, recoveredTotal > 0 ? 'success' : 'info')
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
        hiddenSubjectCodes={hiddenSubjectCodes}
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
        {subjectLoad.total > 0 && (
          <div className="settingsHint exportSubjectStatus" role="status" aria-live="polite">
            <span>
              题库加载进度：已加载 {subjectLoad.loaded}/{subjectLoad.total} 科
              {subjectLoad.loading.length > 0
                ? `（正在加载：${subjectLoad.loading.map((s) => s.shortName).join('、')}）`
                : ''}
              {subjectLoad.failed.length > 0 && subjectLoad.loading.length === 0
                ? `（加载失败：${subjectLoad.failed.map((s) => s.shortName).join('、')}）`
                : ''}
            </span>
            {!subjectLoad.allLoaded && (
              <button
                type="button"
                className="btn sm soft"
                disabled={exportBusy || subjectLoad.loading.length > 0}
                onClick={handleLoadMissingSubjects}
              >
                {subjectLoad.failed.length > 0 ? '重试加载失败科目' : '加载缺失科目'}
              </button>
            )}
          </div>
        )}
        <div className="settingsActions">
          <button
            type="button"
            className="btn ghost"
            disabled={exportBusy}
            onClick={() => handleExportHandbook('wrong_and_notes')}
          >
            <FileTextIcon size={15} />
            <span>导出复习手册 (.md)</span>
          </button>
          <button
            type="button"
            className="btn ghost"
            disabled={exportBusy}
            onClick={() => handleExportHandbook('notes')}
          >
            <FileTextIcon size={15} />
            <span>仅导出笔记 (.md)</span>
          </button>
        </div>
        {pendingExportScope !== null && (
          <p className="settingsHint" role="status">
            正在等待科目题库加载完成，加载完成后会自动继续导出…
          </p>
        )}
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
