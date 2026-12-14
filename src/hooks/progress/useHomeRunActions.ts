import { useCallback } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import { abandonActiveRun } from '../../lib/merge/abandonRun'
import {
  type StartRunOptions,
  filterEligibleQuestionIds,
  formatSkippedQuestionsNotice,
  normalizeSubtitleQuestionCount,
} from '../../lib/runEligibility'
import { shuffleQuestionsPreservingCases, shuffleWithSeed } from '../../lib/shuffle'
import type { ActiveRun, LocalSettings, SubjectPack, SyncableProgress } from '../../types'
import { generateRunId } from './shared'

interface UseHomeRunActionsOptions {
  currentSubjectCode: string
  packsRef: MutableRef<Record<string, SubjectPack>>
  settingsRef: MutableRef<LocalSettings>
  commitProgress: (
    updater: (prev: SyncableProgress) => SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ) => void
  setCurrentSubjectCode: (code: string) => void
  onNavigateToPractice: (runId: string, settled: boolean) => void
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
}

/**
 * Lightweight run-creation and draft-abandonment handlers for Home and Lecture/History entrypoints.
 */
export function useHomeRunActions({
  currentSubjectCode,
  packsRef,
  settingsRef,
  commitProgress,
  setCurrentSubjectCode,
  onNavigateToPractice,
  notify,
}: UseHomeRunActionsOptions) {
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

  const handleAbandonRun = useCallback(
    (runId: string) => {
      commitProgress((prev) => abandonActiveRun(prev, runId))
      notify('已清除该未完成练习', 'info')
    },
    [commitProgress, notify],
  )

  return {
    handleStartRun,
    handleAbandonRun,
  }
}
