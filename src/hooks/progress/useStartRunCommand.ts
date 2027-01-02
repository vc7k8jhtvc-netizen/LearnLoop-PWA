import { useCallback } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import { getOwn } from '../../lib/progressSanitize'
import type { StartRunOptions } from '../../lib/runEligibility'
import type { LocalSettings, SubjectPack, SyncableProgress } from '../../types'
import { buildActiveRun } from './activeRunBuilder'
import { generateRunId } from './shared'

export interface UseStartRunCommandOptions {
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
  reuseMatchingDraft?: boolean
}

function hasSameQuestionSet(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  const setA = new Set(a)
  if (setA.size !== b.length) return false
  return b.every((id) => setA.has(id))
}

function findMatchingDraft(progress: SyncableProgress, run: ReturnType<typeof buildActiveRun>['run']) {
  if (!run || run.scopeKind === 'mock') return undefined
  return Object.values(progress.activeRuns)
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
}

/**
 * Shared run-creation command used by Home, Lecture/History, and Practice entrypoints.
 * Only Home opts into resuming an equivalent unfinished draft.
 */
export function useStartRunCommand({
  currentSubjectCode,
  packsRef,
  progressRef,
  settingsRef,
  commitProgress,
  setCurrentSubjectCode,
  onNavigateToPractice,
  notify,
  reuseMatchingDraft = false,
}: UseStartRunCommandOptions) {
  return useCallback(
    (opts: StartRunOptions) => {
      const subjectCode = opts.subjectCode ?? currentSubjectCode
      const pack = getOwn(packsRef.current, subjectCode)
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

      const existing = reuseMatchingDraft && progressRef ? findMatchingDraft(progressRef.current, run) : undefined
      if (existing) {
        setCurrentSubjectCode(subjectCode)
        onNavigateToPractice(existing.id, false)
        notify(`已为你续接未完成的「${existing.title}」`, 'info')
        return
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
      reuseMatchingDraft,
      setCurrentSubjectCode,
      settingsRef,
    ],
  )
}
