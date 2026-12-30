import { useEffect, useMemo } from 'preact/hooks'
import type { AppRoute } from '../../hooks/useHashRoute'
import {
  collectHiddenSubjectCodesWithRecords,
  resolveNeededSubjectCodes,
  type HiddenSubjectCodes,
} from '../../lib/examFocus'
import type { CanonicalQuestionStat, ManifestSubject, SubjectPack, SyncableProgress } from '../../types'

const EMPTY_STATS = new Map<number, CanonicalQuestionStat>()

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

  const practiceActiveRun =
    route.view === 'practice' &&
    !route.settled &&
    Object.prototype.hasOwnProperty.call(progress.activeRuns, route.runId)
      ? progress.activeRuns[route.runId]
      : undefined
  const practiceSettledRun =
    route.view === 'practice' &&
    route.settled &&
    Object.prototype.hasOwnProperty.call(progress.settledRuns, route.runId)
      ? progress.settledRuns[route.runId]
      : undefined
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
