import { useCallback } from 'preact/hooks'
import { type StartRunOptions, buildSettledRunFromActive } from '../../lib/runBuilder'
import type { DraftItem, PracticeMode, QuestionType } from '../../types'
import { buildActiveRun } from './activeRunBuilder'
import {
  applyChangeIndex,
  applyChangeRunMode,
  applyChangeTextAnswer,
  applyDraftPatch,
  applyToggleExclude,
  applyToggleFlag,
  applyToggleOption,
  applyUpdateRunTimer,
} from './activeRunMutations'
import {
  type OptionTap,
  type UseProgressActionsOptions,
  generateRunId,
  getOwnRecord,
  resolveSchemaVersion,
} from './shared'

/**
 * Practice session lifecycle and active-run interaction handlers: starting runs,
 * draft updates, option selection/exclusion, navigation, flags, timer updates,
 * text answers, and submission.
 */
export function usePracticeRunActions({
  currentSubjectCode,
  packsRef,
  progressRef,
  settingsRef,
  commitProgress,
  setCurrentSubjectCode,
  onNavigateToPractice,
  notify,
}: UseProgressActionsOptions) {
  const handleStartRun = useCallback(
    (opts: StartRunOptions) => {
      const subjectCode = opts.subjectCode ?? currentSubjectCode
      const pack = packsRef.current[subjectCode]
      const now = Date.now()
      const runId = generateRunId()
      const built = buildActiveRun({
        options: opts,
        subjectCode,
        pack,
        settings: settingsRef.current,
        runId,
        now,
      })
      if (built.notice) {
        if (built.notice.durationMs !== undefined) {
          notify(built.notice.message, built.notice.tone, built.notice.durationMs)
        } else {
          notify(built.notice.message, built.notice.tone)
        }
      }
      const run = built.run
      if (!run) return
      commitProgress((prev) => ({
        ...prev,
        updatedAt: Math.max(prev.updatedAt, now),
        activeRuns: { ...prev.activeRuns, [runId]: run },
      }))
      setCurrentSubjectCode(subjectCode)
      onNavigateToPractice(runId, false)
    },
    [commitProgress, currentSubjectCode, notify, onNavigateToPractice, packsRef, setCurrentSubjectCode, settingsRef],
  )

  const handleUpdateDraft = useCallback(
    (runId: string, questionId: number, patch: Partial<DraftItem>) => {
      const now = Date.now()
      commitProgress((prev) => applyDraftPatch(prev, packsRef.current, runId, questionId, patch, now))
    },
    [commitProgress, packsRef],
  )

  const handleToggleOption = useCallback(
    (runId: string, questionId: number, questionType: QuestionType, optionId: string): OptionTap | undefined => {
      if (questionType === 'short_answer') return undefined
      const now = Date.now()
      let tap: OptionTap | undefined
      commitProgress((prev) => {
        const res = applyToggleOption(prev, runId, questionId, questionType, optionId, now)
        tap = res.tap
        return res.next
      })
      return tap
    },
    [commitProgress],
  )

  const handleToggleExclude = useCallback(
    (runId: string, questionId: number, optionId: string, tap?: OptionTap) => {
      const now = Date.now()
      commitProgress((prev) => applyToggleExclude(prev, runId, questionId, optionId, now, tap))
    },
    [commitProgress],
  )

  const handleChangeIndex = useCallback(
    (runId: string, index: number) => {
      const now = Date.now()
      commitProgress((prev) => applyChangeIndex(prev, runId, index, now))
    },
    [commitProgress],
  )

  const handleToggleFlag = useCallback(
    (runId: string, questionId: number) => {
      const now = Date.now()
      commitProgress((prev) => applyToggleFlag(prev, runId, questionId, now))
    },
    [commitProgress],
  )

  const handleUpdateRunTimer = useCallback(
    (runId: string, patch: { elapsedMs?: number; timerLimitSec?: number }) => {
      const now = Date.now()
      commitProgress((prev) => applyUpdateRunTimer(prev, runId, patch, now))
    },
    [commitProgress],
  )

  const handleSubmitRun = useCallback(
    (runId: string, finalElapsedMs?: number) => {
      const active = getOwnRecord(progressRef.current.activeRuns, runId)
      if (!active) return
      const pack = packsRef.current[active.subjectCode]
      if (!pack) return
      const now = Date.now()
      const { settled, missingQuestionIds } = buildSettledRunFromActive(
        active,
        pack,
        progressRef.current.questionNotes,
        { now, finalElapsedMs },
      )

      if (!settled) {
        notify('未找到有效题目数据，无法交卷', 'error')
        return
      }

      commitProgress(
        (prev) => {
          const nextActive = { ...prev.activeRuns }
          delete nextActive[runId]
          const nextSettled = { ...prev.settledRuns, [runId]: settled }
          return {
            ...prev,
            schemaVersion: resolveSchemaVersion(prev.schemaVersion, nextActive, nextSettled),
            updatedAt: Math.max(prev.updatedAt, now),
            activeRuns: nextActive,
            settledRuns: nextSettled,
          }
        },
        { urgentSync: true, reason: 'submit' },
      )

      onNavigateToPractice(runId, true)
      const pendingSuffix =
        settled.pendingCount && settled.pendingCount > 0 ? `（另有 ${settled.pendingCount} 道主观题待自评）` : ''
      if (missingQuestionIds.length > 0) {
        notify(
          `交卷完成：${settled.totalScore} / ${settled.maxScore} 分${pendingSuffix}（已自动排除 ${missingQuestionIds.length} 道当前题库缺失题，实计 ${settled.items.length} 题）`,
          'info',
          5000,
        )
      } else {
        notify(`交卷完成：${settled.totalScore} / ${settled.maxScore} 分${pendingSuffix}`, 'success')
      }
    },
    [commitProgress, notify, onNavigateToPractice, packsRef, progressRef],
  )

  const handleChangeTextAnswer = useCallback(
    (runId: string, questionId: number, textAnswer: string) => {
      const now = Date.now()
      commitProgress((prev) => applyChangeTextAnswer(prev, runId, questionId, textAnswer, now))
    },
    [commitProgress],
  )

  const handleChangeRunMode = useCallback(
    (runId: string, mode: PracticeMode) => {
      const now = Date.now()
      commitProgress((prev) => applyChangeRunMode(prev, runId, mode, now))
    },
    [commitProgress],
  )

  return {
    handleStartRun,
    handleUpdateDraft,
    handleToggleOption,
    handleToggleExclude,
    handleChangeIndex,
    handleToggleFlag,
    handleUpdateRunTimer,
    handleSubmitRun,
    handleChangeTextAnswer,
    handleChangeRunMode,
  }
}
