import { useCallback } from 'preact/hooks'
import type { MutableRef } from 'preact/hooks'
import { abandonActiveRun } from '../../lib/merge/abandonRun'
import type { LocalSettings, SubjectPack, SyncableProgress } from '../../types'
import { useStartRunCommand } from './useStartRunCommand'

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
  const handleStartRun = useStartRunCommand({
    currentSubjectCode,
    packsRef,
    progressRef,
    settingsRef,
    commitProgress,
    setCurrentSubjectCode,
    onNavigateToPractice,
    notify,
    reuseMatchingDraft: true,
  })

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
