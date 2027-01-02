import { pruneSettledRuns, restoreHistoryArchive } from './historyArchiveOps'
import { getOwn } from './sanitize/primitives'
import { type RestoreProgressReport, restoreProgressFromBackup } from './merge'
import { type StartRunOptions, filterEligibleQuestionIds, formatSkippedQuestionsNotice } from './runEligibility'
import type { SettledRun, SubjectPack, SyncableProgress } from '../types'

export type ProgressCommitter = (updater: (prev: SyncableProgress) => SyncableProgress) => void
export type NotifyFn = (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void

export type RetestWrongPlan =
  | { kind: 'notice'; message: string; tone: 'info' | 'error'; durationMs?: number }
  | {
      kind: 'start'
      start: StartRunOptions
      notice?: { message: string; tone: 'info'; durationMs?: number }
    }

/** Decides whether a settled run's wrong answers can be retested and, if so, builds the run options. */
export function planRetestWrongFromRun(run: SettledRun, packs: Readonly<Record<string, SubjectPack>>): RetestWrongPlan {
  const wrongIds = run.items
    .filter((it) => it.outcome !== 'correct' && it.gradingStatus !== 'pending')
    .map((it) => it.questionId)
  if (wrongIds.length === 0) {
    const hasPending = run.items.some((it) => it.gradingStatus === 'pending')
    return {
      kind: 'notice',
      message: hasPending ? '请先完成待评主观题自评后再重练错题' : '本轮已全部答对',
      tone: 'info',
    }
  }
  const pack = getOwn(packs, run.subjectCode)
  if (!pack) {
    return {
      kind: 'notice',
      message: '该科目题库尚未加载，请先返回学习页重试加载后再重练',
      tone: 'error',
    }
  }
  const { eligibleIds, isolatedIds, missingIds } = filterEligibleQuestionIds(pack, wrongIds)
  if (eligibleIds.length === 0) {
    return {
      kind: 'notice',
      message: '本轮错题均已被隔离或从当前题库移除，暂无可重练题目',
      tone: 'info',
    }
  }
  const notice =
    isolatedIds.length > 0 || missingIds.length > 0
      ? {
          message: formatSkippedQuestionsNotice(
            isolatedIds.length,
            missingIds.length,
            eligibleIds.length,
            '将重练其余',
          ),
          tone: 'info' as const,
          durationMs: 4500,
        }
      : undefined
  return {
    kind: 'start',
    notice,
    start: {
      subjectCode: run.subjectCode,
      title: `错题重练 · ${run.title}`,
      subtitle: `${pack.subject.shortName} · 共 ${eligibleIds.length} 题`,
      scopeKind: 'retest',
      questionIds: eligibleIds,
      suppressValidationNotice: true,
    },
  }
}

export function retestWrongFromRun(
  run: SettledRun,
  packs: Readonly<Record<string, SubjectPack>>,
  handlers: { notify: NotifyFn; startRun?: (opts: StartRunOptions) => void },
): void {
  const plan = planRetestWrongFromRun(run, packs)
  if (plan.kind === 'notice') {
    handlers.notify(plan.message, plan.tone, plan.durationMs)
    return
  }
  if (plan.notice) handlers.notify(plan.notice.message, plan.notice.tone, plan.notice.durationMs)
  handlers.startRun?.(plan.start)
}

export function pruneSettledRun(commitProgress: ProgressCommitter, runId: string): void {
  commitProgress((prev) => pruneSettledRuns(prev, [runId]).progress)
}

export function applyImportedProgress(
  commitProgress: ProgressCommitter,
  imported: SyncableProgress,
): RestoreProgressReport {
  let report: RestoreProgressReport | null = null
  commitProgress((prev) => {
    report = restoreProgressFromBackup(prev, imported)
    return report.progress
  })
  if (!report) {
    throw new Error('导入进度失败，请重试')
  }
  return report
}

export function applyHistoryArchiveRestore(
  commitProgress: ProgressCommitter,
  imported: SyncableProgress,
  opts?: { silent?: boolean; notify?: NotifyFn },
): number {
  let restoredCount = 0
  let restoredRunCount = 0
  let restoredNoteCount = 0
  commitProgress((prev) => {
    const restored = restoreHistoryArchive(prev, imported)
    restoredCount = restored.restoredCount
    restoredRunCount = restored.restoredRunIds.length
    restoredNoteCount = restored.restoredNoteCount
    return restoredCount > 0 ? restored.progress : prev
  })
  if (!opts?.silent) {
    const detail =
      restoredRunCount > 0 && restoredNoteCount > 0
        ? `已从历史归档恢复 ${restoredRunCount} 轮记录和 ${restoredNoteCount} 条笔记，并将恢复状态同步到云端合并逻辑`
        : restoredRunCount > 0
          ? `已从历史归档恢复 ${restoredRunCount} 轮记录，并将恢复状态同步到云端合并逻辑`
          : restoredNoteCount > 0
            ? `已从历史归档恢复 ${restoredNoteCount} 条笔记，并将恢复状态同步到云端合并逻辑`
            : '归档中没有可恢复的历史轮次或笔记'
    opts?.notify?.(detail, restoredCount > 0 ? 'success' : 'info')
  }
  return restoredCount
}

export function applyArchiveSettledRuns(
  commitProgress: ProgressCommitter,
  runFingerprints: Readonly<Record<string, string>>,
  now = Date.now(),
): number {
  let prunedCount = 0
  commitProgress((prev) => {
    const res = pruneSettledRuns(prev, Object.keys(runFingerprints), now, runFingerprints)
    prunedCount = res.prunedCount
    return prunedCount > 0 ? res.progress : prev
  })
  return prunedCount
}
