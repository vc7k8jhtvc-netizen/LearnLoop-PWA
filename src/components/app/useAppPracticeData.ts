import { useEffect, useMemo } from 'preact/hooks'
import type { AppRoute } from '../../hooks/useHashRoute'
import {
  collectHiddenSubjectCodesWithRecords,
  resolveNeededSubjectCodes,
  type HiddenSubjectCodes,
} from '../../lib/examFocus'
import type { CanonicalQuestionStat, ManifestSubject, SubjectPack, SyncableProgress } from '../../types'

const EMPTY_STATS = new Map<number, CanonicalQuestionStat>()

/**
 * Resolves a practice run from either active or settled storage. Browser history
 * can expose a stale active URL after a run was settled beneath an overlay
 * sentinel, so URL flags must not make an existing settled report disappear.
 */
export function resolvePracticeRunForRoute(
  runId: string,
  routeSettled: boolean,
  progress: Pick<SyncableProgress, 'activeRuns' | 'settledRuns'>,
): {
  activeRun: SyncableProgress['activeRuns'][string] | undefined
  settledRun: SyncableProgress['settledRuns'][string] | undefined
} {
  const activeRun = Object.prototype.hasOwnProperty.call(progress.activeRuns, runId)
    ? progress.activeRuns[runId]
    : undefined
  const settledRun = Object.prototype.hasOwnProperty.call(progress.settledRuns, runId)
    ? progress.settledRuns[runId]
    : undefined
  const useSettled = Boolean(settledRun) && (routeSettled || !activeRun)
  return useSettled ? { activeRun: undefined, settledRun } : { activeRun, settledRun: undefined }
}

interface UseAppPracticeDataParams {
  subjects: ManifestSubject[]
  packs: Record<string, SubjectPack>
  statsBySubject: Record<string, Map<number, CanonicalQuestionStat>>
  visibleSubjects: ManifestSubject[]
  focusedSubjectCode: string
  route: AppRoute
  progress: SyncableProgress
  hiddenSubjectCodes: HiddenSubjectCodes
  loadingManifest: boolean
  initError: string | null
  loadingSubjects: Record<string, boolean>
  packErrors: Record<string, string>
  loadSingleSubject: (
    subject: ManifestSubject,
    opts?: { silentError?: boolean; isMounted?: () => boolean },
  ) => Promise<SubjectPack | null>
}

/**
 * Resolves the current and practice packs/stats and schedules only the subjects required by
 * the active route, including hidden subjects that still own history records.
 */
export function useAppPracticeData({
  subjects,
  packs,
  statsBySubject,
  visibleSubjects,
  focusedSubjectCode,
  route,
  progress,
  hiddenSubjectCodes,
  loadingManifest,
  initError,
  loadingSubjects,
  packErrors,
  loadSingleSubject,
}: UseAppPracticeDataParams) {
  const currentPack = packs[focusedSubjectCode] ?? null
  const currentStats = statsBySubject[focusedSubjectCode] ?? EMPTY_STATS
  const currentSubject = visibleSubjects.find((subject) => subject.code === focusedSubjectCode)

  const routeRun =
    route.view === 'practice'
      ? resolvePracticeRunForRoute(route.runId, route.settled, progress)
      : { activeRun: undefined, settledRun: undefined }
  const practiceActiveRun = routeRun.activeRun
  const practiceSettledRun = routeRun.settledRun
  const practiceSubjectCode = practiceActiveRun?.subjectCode ?? practiceSettledRun?.subjectCode ?? focusedSubjectCode
  const practicePack = packs[practiceSubjectCode] ?? null
  const practiceStats = statsBySubject[practiceSubjectCode] ?? EMPTY_STATS

  const { activeRuns: progressActiveRuns, settledRuns: progressSettledRuns } = progress
  const hiddenRecordSubjectCodes = useMemo(
    () =>
      collectHiddenSubjectCodesWithRecords(
        { activeRuns: progressActiveRuns, settledRuns: progressSettledRuns },
        hiddenSubjectCodes,
      ),
    [progressActiveRuns, progressSettledRuns, hiddenSubjectCodes],
  )

  // On-demand load when user switches subject or enters Practice/History/Settings before idle preload finishes
  useEffect(() => {
    if (loadingManifest || initError || subjects.length === 0) return
    const neededCodes = resolveNeededSubjectCodes({
      subjects,
      view: route.view,
      focusedSubjectCode,
      practiceSubjectCode,
      hiddenRecordSubjectCodes,
      hiddenSubjectCodes,
    })
    for (const code of neededCodes) {
      if (packs[code] || loadingSubjects[code] || packErrors[code]) continue
      const target = subjects.find((subject) => subject.code === code)
      if (target) {
        void loadSingleSubject(target)
      }
    }
  }, [
    loadingManifest,
    initError,
    subjects,
    focusedSubjectCode,
    practiceSubjectCode,
    hiddenRecordSubjectCodes,
    hiddenSubjectCodes,
    route.view,
    packs,
    loadingSubjects,
    packErrors,
    loadSingleSubject,
  ])

  return {
    currentSubject,
    currentPack,
    currentStats,
    practiceActiveRun,
    practiceSettledRun,
    practiceSubjectCode,
    practicePack,
    practiceStats,
  }
}
