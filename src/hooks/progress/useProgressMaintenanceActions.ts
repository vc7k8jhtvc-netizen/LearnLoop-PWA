import { useCallback } from 'preact/hooks'
import { pruneSettledRuns, restoreHistoryArchive } from '../../lib/historyArchiveOps'
import {
  type ClearProgressOptions,
  type ClearProgressResult,
  type RestoreProgressReport,
  abandonActiveRun,
  clearProgressRecords,
  restoreProgressFromBackup,
} from '../../lib/merge'
import { type StartRunOptions, filterEligibleQuestionIds, formatSkippedQuestionsNotice } from '../../lib/runBuilder'
import type { SettledRun, SyncableProgress } from '../../types'
import type { UseProgressActionsOptions } from './shared'

type ProgressMaintenanceDeps = Pick<
  UseProgressActionsOptions,
  'packsRef' | 'progressRef' | 'commitProgress' | 'notify'
> & {
  handleStartRun: (opts: StartRunOptions) => void
}

/**
 * Progress housekeeping and history lifecycle handlers: abandoning active runs,
 * deleting or archiving settled runs, wrong-question retests, prompt template updates,
 * backup/archive restore, and clearing records.
 */
export function useProgressMaintenanceActions({
  packsRef,
  progressRef,
  commitProgress,
  notify,
  handleStartRun,
}: ProgressMaintenanceDeps) {
  const handleAbandonRun = useCallback(
    (runId: string) => {
      commitProgress((prev) => abandonActiveRun(prev, runId))
      notify('已清除该未完成练习', 'info')
    },
    [commitProgress, notify],
  )

  const handleDeleteSettledRun = useCallback(
    (runId: string) => {
      commitProgress((prev) => pruneSettledRuns(prev, [runId]).progress)
      notify('已删除该条练习记录', 'info')
    },
    [commitProgress, notify],
  )

  const handleRetestWrongFromRun = useCallback(
    (run: SettledRun) => {
      const wrongIds = run.items
        .filter((it) => it.outcome !== 'correct' && it.gradingStatus !== 'pending')
        .map((it) => it.questionId)
      if (wrongIds.length === 0) {
        const hasPending = run.items.some((it) => it.gradingStatus === 'pending')
        notify(hasPending ? '请先完成待评主观题自评后再重练错题' : '本轮已全部答对', 'info')
        return
      }
      const pack = packsRef.current[run.subjectCode]
      if (!pack) {
        notify('该科目题库尚未加载，请先返回学习页重试加载后再重练', 'error')
        return
      }
      const { eligibleIds, isolatedIds, missingIds } = filterEligibleQuestionIds(pack, wrongIds)
      if (eligibleIds.length === 0) {
        notify('本轮错题均已被隔离或从当前题库移除，暂无可重练题目', 'info')
        return
      }
      if (isolatedIds.length > 0 || missingIds.length > 0) {
        notify(
          formatSkippedQuestionsNotice(isolatedIds.length, missingIds.length, eligibleIds.length, '将重练其余'),
          'info',
          4500,
        )
      }
      handleStartRun({
        subjectCode: run.subjectCode,
        title: `错题重练 · ${run.title}`,
        subtitle: `${pack.subject.shortName} · 共 ${eligibleIds.length} 题`,
        scopeKind: 'retest',
        questionIds: eligibleIds,
        suppressValidationNotice: true,
      })
    },
    [handleStartRun, notify, packsRef],
  )

  const handleUpdatePromptTemplate = useCallback(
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

  const handleImportProgress = useCallback(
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

  const handleRestoreHistoryArchive = useCallback(
    (imported: SyncableProgress, opts?: { silent?: boolean }): number => {
      let restoredCount = 0
      commitProgress((prev) => {
        const restored = restoreHistoryArchive(prev, imported)
        restoredCount = restored.restoredCount
        return restoredCount > 0 ? restored.progress : prev
      })
      if (!opts?.silent) {
        notify(
          restoredCount > 0
            ? `已从历史归档恢复 ${restoredCount} 轮记录，并将恢复状态同步到云端合并逻辑`
            : '归档中没有可恢复的历史轮次',
          restoredCount > 0 ? 'success' : 'info',
        )
      }
      return restoredCount
    },
    [commitProgress, notify],
  )

  const handleClearLearningRecords = useCallback(
    (options: ClearProgressOptions = {}, now = Date.now()): ClearProgressResult => {
      let result: ClearProgressResult = {
        progress: progressRef.current,
        clearedSettledCount: 0,
        clearedActiveCount: 0,
        clearedNoteCount: 0,
        clearedStarredCount: 0,
        changed: false,
      }
      commitProgress((prev) => {
        result = clearProgressRecords(prev, options, now)
        return result.changed ? result.progress : prev
      })
      return result
    },
    [commitProgress, progressRef],
  )

  const handleArchiveSettledRuns = useCallback(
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

  return {
    handleAbandonRun,
    handleDeleteSettledRun,
    handleRetestWrongFromRun,
    handleUpdatePromptTemplate,
    handleImportProgress,
    handleRestoreHistoryArchive,
    handleClearLearningRecords,
    handleArchiveSettledRuns,
  }
}
