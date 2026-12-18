import { useCallback, useMemo, useRef, useState, type MutableRef } from 'preact/hooks'
import { useReviewRefreshSchedule } from '../../hooks/useReviewRefreshClock'
import { buildSubjectStats, findNextConsolidationDueAt } from '../../lib/stats'
import type { CanonicalQuestionStat, SubjectPack, SyncableProgress } from '../../types'

export function useAppSubjectStats({
  progress,
  progressRef,
  packs,
}: {
  progress: SyncableProgress
  progressRef: MutableRef<SyncableProgress>
  packs: Record<string, SubjectPack>
}) {
  const [statsRefreshTick, setStatsRefreshTick] = useState(0)
  const refreshStatsNow = useCallback(() => setStatsRefreshTick((tick) => tick + 1), [])
  const statsNowRef = useRef<{ settledRuns: SyncableProgress['settledRuns']; tick: number; nowMs: number }>({
    settledRuns: progress.settledRuns,
    tick: statsRefreshTick,
    nowMs: Date.now(),
  })
  if (statsNowRef.current.settledRuns !== progress.settledRuns || statsNowRef.current.tick !== statsRefreshTick) {
    statsNowRef.current = {
      settledRuns: progress.settledRuns,
      tick: statsRefreshTick,
      nowMs: Date.now(),
    }
  }
  const statsNowMs = statsNowRef.current.nowMs
  const statsCacheRef = useRef<{
    settledRuns: SyncableProgress['settledRuns']
    nowMs: number
    bySubject: Record<string, { pack: SubjectPack; stats: Map<number, CanonicalQuestionStat> }>
  }>({ settledRuns: progress.settledRuns, nowMs: statsNowMs, bySubject: {} })

  const statsBySubject = useMemo(() => {
    const cache = statsCacheRef.current
    const canReuse = cache.settledRuns === progress.settledRuns && cache.nowMs === statsNowMs
    const nextCache: Record<string, { pack: SubjectPack; stats: Map<number, CanonicalQuestionStat> }> = {}
    const result: Record<string, Map<number, CanonicalQuestionStat>> = {}
    const settledSnapshot = { ...progressRef.current, settledRuns: progress.settledRuns }
    for (const [code, pack] of Object.entries(packs)) {
      const cached = canReuse ? cache.bySubject[code] : undefined
      if (cached && cached.pack === pack) {
        result[code] = cached.stats
        nextCache[code] = cached
      } else {
        const computed = buildSubjectStats(pack, settledSnapshot, statsNowMs)
        result[code] = computed
        nextCache[code] = { pack, stats: computed }
      }
    }
    statsCacheRef.current = { settledRuns: progress.settledRuns, nowMs: statsNowMs, bySubject: nextCache }
    return result
  }, [packs, progress.settledRuns, progressRef, statsNowMs])

  const nextConsolidationDueAt = useMemo(() => {
    let earliest: number | null = null
    for (const subjectStats of Object.values(statsBySubject)) {
      const candidate = findNextConsolidationDueAt(subjectStats, statsNowMs)
      if (candidate !== null && (earliest === null || candidate < earliest)) {
        earliest = candidate
      }
    }
    return earliest
  }, [statsBySubject, statsNowMs])
  useReviewRefreshSchedule(nextConsolidationDueAt, statsNowMs, refreshStatsNow)

  return { statsBySubject, statsNowMs }
}
