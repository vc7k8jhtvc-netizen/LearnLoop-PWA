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
 * practice-run, subjective-review, and maintenance action hooks.
 */
export function useProgressActions(options: UseProgressActionsOptions) {
  const practiceRunActions = usePracticeRunActions(options)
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
    ...subjectiveReviewActions,
    ...maintenanceActions,
  }
}
