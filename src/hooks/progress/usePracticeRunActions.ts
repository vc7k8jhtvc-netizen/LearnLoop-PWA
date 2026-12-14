import { useCallback } from 'preact/hooks'
import {
  type StartRunOptions,
  buildSettledRunFromActive,
  filterEligibleQuestionIds,
  formatSkippedQuestionsNotice,
  normalizeSubtitleQuestionCount,
} from '../../lib/runBuilder'
import { shuffleQuestionsPreservingCases, shuffleWithSeed } from '../../lib/shuffle'
import type { ActiveRun, DraftItem, QuestionType } from '../../types'
import {
  applyChangeIndex,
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
      let rawQuestionIds = [...opts.questionIds]
      let subtitle = opts.subtitle

      if (pack) {
        const { eligibleIds, isolatedIds, missingIds } = filterEligibleQuestionIds(pack, opts.questionIds)
        if (eligibleIds.length === 0) {
          if (isolatedIds.length > 0 && missingIds.length === 0) {
            notify('所选题目均已被隔离，当前无法创建练习', 'info')
          } else if (missingIds.length > 0 && isolatedIds.length === 0) {
            notify('所选题目在当前题库中已缺失，无法创建练习', 'error')
          } else if (isolatedIds.length > 0 || missingIds.length > 0) {
            notify('所选题目均已隔离或缺失，当前没有可练习题目', 'info')
          } else {
            notify('暂无可练习题目', 'info')
          }
          return
        }
        if (isolatedIds.length > 0 || missingIds.length > 0) {
          rawQuestionIds = eligibleIds
          subtitle = normalizeSubtitleQuestionCount(opts.subtitle, eligibleIds.length)
          if (!opts.suppressValidationNotice) {
            notify(
              formatSkippedQuestionsNotice(isolatedIds.length, missingIds.length, eligibleIds.length, '本次实练'),
              'info',
              4500,
            )
          }
        }
      } else if (rawQuestionIds.length === 0) {
        notify('暂无可练习题目', 'info')
        return
      }

      const now = Date.now()
      const runId = generateRunId()
      const useShuffleQuestions = opts.shuffleQuestions ?? Boolean(settingsRef.current.shuffleQuestions)
      const useShuffleOptions = opts.shuffleOptions ?? Boolean(settingsRef.current.shuffleOptions)
      const questionIds =
        useShuffleQuestions && rawQuestionIds.length > 1
          ? pack?.caseMaterials && pack.caseMaterials.length > 0
            ? shuffleQuestionsPreservingCases(
                rawQuestionIds,
                new Map(pack.questions.map((q) => [q.id, q])),
                `q:${runId}`,
              )
            : shuffleWithSeed(rawQuestionIds, `q:${runId}`)
          : rawQuestionIds

      const resolvedMode = opts.mode ?? (opts.scopeKind === 'mock' ? 'exam' : settingsRef.current.defaultMode)
      const defaultTimerLimit =
        opts.timerLimitSec !== undefined
          ? opts.timerLimitSec
          : resolvedMode === 'exam' && (opts.isFullPaper || opts.scopeKind === 'mock')
            ? (pack?.examConfig?.durationSec ?? 9000)
            : undefined

      const newRun: ActiveRun = {
        id: runId,
        subjectCode,
        title: opts.title,
        subtitle,
        scopeKind: opts.scopeKind,
        ...(opts.paperYear ? { paperYear: opts.paperYear } : {}),
        ...(opts.isFullPaper !== undefined ? { isFullPaper: opts.isFullPaper } : {}),
        ...(useShuffleQuestions ? { shuffleQuestions: true } : {}),
        ...(useShuffleOptions ? { shuffleOptions: true } : {}),
        ...(defaultTimerLimit && defaultTimerLimit > 0 ? { timerLimitSec: defaultTimerLimit } : {}),
        mode: resolvedMode,
        questionIds,
        currentIndex: 0,
        currentIndexUpdatedAt: now,
        drafts: {},
        createdAt: now,
        updatedAt: now,
      }
      commitProgress((prev) => ({
        ...prev,
        updatedAt: Math.max(prev.updatedAt, now),
        activeRuns: { ...prev.activeRuns, [runId]: newRun },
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
  }
}
