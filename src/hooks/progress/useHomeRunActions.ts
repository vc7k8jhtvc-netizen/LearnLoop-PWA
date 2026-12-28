import { useCallback } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import { abandonActiveRun } from '../../lib/merge/abandonRun'
import type { StartRunOptions } from '../../lib/runEligibility'
import type { LocalSettings, SubjectPack, SyncableProgress } from '../../types'
import { buildActiveRun } from './activeRunBuilder'
import { generateRunId } from './shared'

interface UseHomeRunActionsOptions {
  currentSubjectCode: string
  packsRef: MutableRef<Record<string, SubjectPack>>
  progressRef?: MutableRef<SyncableProgress>
  settingsRef: MutableRef<LocalSettings>
  commitProgress: (
    updater: (prev: SyncableProgress) => SyncableProgress,
    opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
  ) => void
  setCurrentSubjectCode: (code: string) => void
  onNavigateToPractice: (runId: string, settled: boolean) => void
  notify: (msg: string, tone?: 'info' | 'success' | 'error', durationMs?: number) => void
}

function hasSameQuestionSet(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  const setA = new Set(a)
  if (setA.size !== b.length) return false
  return b.every((id) => setA.has(id))
}

/**
 * Lightweight run-creation and draft-abandonment handlers for Home and Lecture/History entrypoints.
 */
export function useHomeRunActions({
  currentSubjectCode,
  packsRef,
  progressRef,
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
      if (progressRef && run.scopeKind !== 'mock') {
        const existing = Object.values(progressRef.current.activeRuns)
          .filter(
            (candidate) =>
              candidate.subjectCode === run.subjectCode &&
              candidate.scopeKind === run.scopeKind &&
              candidate.title === run.title &&
              candidate.mode === run.mode &&
              Boolean(candidate.shuffleQuestions) === Boolean(run.shuffleQuestions) &&
              Boolean(candidate.shuffleOptions) === Boolean(run.shuffleOptions) &&
              (candidate.timerLimitSec ?? 0) === (run.timerLimitSec ?? 0) &&
              hasSameQuestionSet(candidate.questionIds, run.questionIds),
          )
          .sort((a, b) => b.updatedAt - a.updatedAt)[0]
        if (existing) {
          setCurrentSubjectCode(subjectCode)
          onNavigateToPractice(existing.id, false)
          notify(`已为你续接未完成的「${existing.title}」`, 'info')
          return
        }
      }
      commitProgress((prev) => ({
        ...prev,
        updatedAt: Math.max(prev.updatedAt, now),
        activeRuns: { ...prev.activeRuns, [runId]: run },
      }))
      setCurrentSubjectCode(subjectCode)
      onNavigateToPractice(runId, false)
    },
    [
      commitProgress,
      currentSubjectCode,
      notify,
      onNavigateToPractice,
      packsRef,
      progressRef,
      setCurrentSubjectCode,
      settingsRef,
    ],
  )

  const handleAbandonRun = useCallback(
    (runId: string) => {
      commitProgress((prev) => abandonActiveRun(prev, runId))
      notify('已清除该未完成练习', 'info')
    },
    [commitProgress, notify],
  )

  const handleAbandonRuns = useCallback(
    (runIds: readonly string[], opts?: { silent?: boolean }) => {
      const uniqueIds = Array.from(new Set(runIds)).filter(Boolean)
      if (uniqueIds.length === 0) return
      const now = Date.now()
      commitProgress((prev) => {
        let next = prev
        for (const id of uniqueIds) {
          next = abandonActiveRun(next, id, now)
        }
        return next
      })
      if (!opts?.silent) {
        notify(`已清除 ${uniqueIds.length} 份未完成练习`, 'info')
      }
    },
    [commitProgress, notify],
  )

  return {
    handleStartRun,
    handleAbandonRun,
    handleAbandonRuns,
  }
}
