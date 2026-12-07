import {
  type OptionTap,
  type StartRunOptions,
  type SubjectiveGradeUpdate,
  type UseProgressActionsOptions,
  buildSettledRunFromActive,
  filterEligibleQuestionIds,
  normalizeSubtitleQuestionCount,
} from './progress/shared'
import { usePracticeRunActions } from './progress/usePracticeRunActions'
import { useProgressMaintenanceActions } from './progress/useProgressMaintenanceActions'
import { useStarActions } from './progress/useStarActions'
import { useSubjectiveReviewActions } from './progress/useSubjectiveReviewActions'

export {
  type OptionTap,
  type StartRunOptions,
  type SubjectiveGradeUpdate,
  type UseProgressActionsOptions,
  buildSettledRunFromActive,
  filterEligibleQuestionIds,
  normalizeSubtitleQuestionCount,
}

/**
 * Encapsulates all user practice/progress mutation handlers by composing focused
 * practice-run, starring, subjective-review, and maintenance action hooks.
 */
export function useProgressActions(options: UseProgressActionsOptions) {
  const practiceRunActions = usePracticeRunActions(options)
  const starActions = useStarActions({
    commitProgress: options.commitProgress,
    notify: options.notify,
  })
  const subjectiveReviewActions = useSubjectiveReviewActions({
    packsRef: options.packsRef,
    commitProgress: options.commitProgress,
    notify: options.notify,
  })
  const maintenanceActions = useProgressMaintenanceActions({
    packsRef: options.packsRef,
    progressRef: options.progressRef,
    commitProgress: options.commitProgress,
    notify: options.notify,
    handleStartRun: practiceRunActions.handleStartRun,
  })

  return {
    ...practiceRunActions,
    ...starActions,
    ...subjectiveReviewActions,
    ...maintenanceActions,
  }
}
