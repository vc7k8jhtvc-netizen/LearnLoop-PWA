import { useCallback } from 'preact/hooks'
import { retestWrongFromRun } from '../../lib/historyMaintenance'
import type { SettledRun } from '../../types'
import type { StartRunOptions, UseProgressActionsOptions } from './shared'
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
      retestWrongFromRun(run, packsRef.current, { notify, startRun: onStartRun })
    },
    [notify, onStartRun, packsRef],
  )

  return {
    ...runActions,
    ...subjectiveActions,
    handleRetestWrongFromRun,
  }
}
