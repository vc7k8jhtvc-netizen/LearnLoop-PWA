import { useCallback } from 'preact/hooks'
import { type StartRunOptions, filterEligibleQuestionIds, formatSkippedQuestionsNotice } from '../../lib/runEligibility'
import type { SettledRun } from '../../types'
import type { UseProgressActionsOptions } from './shared'
import { usePracticeRunActions } from './usePracticeRunActions'
import { useSubjectiveReviewActions } from './useSubjectiveReviewActions'

export type UsePracticeSessionActionsOptions = UseProgressActionsOptions & {
  onStartRun: (opts: StartRunOptions) => void
}

/**
 * Practice-only mutation hook loaded lazily with PracticeView, keeping active-run
 * scoring, subjective review, and retest handlers out of the initial Home bundle.
 */
export function usePracticeSessionActions(options: UsePracticeSessionActionsOptions) {
  const { packsRef, notify, onStartRun } = options
  const runActions = usePracticeRunActions(options)
  const subjectiveActions = useSubjectiveReviewActions({
    packsRef,
    commitProgress: options.commitProgress,
    notify,
  })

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
      onStartRun({
        subjectCode: run.subjectCode,
        title: `错题重练 · ${run.title}`,
        subtitle: `${pack.subject.shortName} · 共 ${eligibleIds.length} 题`,
        scopeKind: 'retest',
        questionIds: eligibleIds,
        suppressValidationNotice: true,
      })
    },
    [notify, onStartRun, packsRef],
  )

  return {
    ...runActions,
    ...subjectiveActions,
    handleRetestWrongFromRun,
  }
}
