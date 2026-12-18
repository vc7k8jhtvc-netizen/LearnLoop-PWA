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
