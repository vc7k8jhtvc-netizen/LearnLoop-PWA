import { useEffect, useRef } from 'preact/hooks'

export const MAX_REVIEW_TIMER_DELAY_MS = 60 * 60 * 1000

/**
 * Computes a bounded setTimeout delay (at most 1 hour, strictly below the 32-bit
 * timer overflow limit) until the next review boundary, adding a 50ms margin
 * so Date.now() >= nextRefreshAt upon wakeup.
 */
export function computeReviewTimerDelayMs(
  nextRefreshAt: number | null,
  nowMs: number,
  maxDelayMs = MAX_REVIEW_TIMER_DELAY_MS,
): number | null {
  if (nextRefreshAt === null || !Number.isFinite(nextRefreshAt)) {
    return null
  }
  const remaining = Math.max(0, nextRefreshAt - nowMs)
  return remaining >= maxDelayMs ? maxDelayMs : remaining + 50
}

/**
 * Refreshes due review state both on a bounded timer toward the earliest
 * upcoming review timestamp and whenever the page returns to the foreground.
 */
export function resolveReviewTimerDelayMs(
  nextRefreshAt: number | null,
  nowMs: number,
  maxDelayMs = MAX_REVIEW_TIMER_DELAY_MS,
) : number | null {
  return computeReviewTimerDelayMs(nextRefreshAt, Math.max(nowMs, Date.now()), maxDelayMs)
}

export function useReviewRefreshSchedule(
  nextRefreshAt: number | null,
  nowMs: number,
  onRefresh: () => void,
): void {
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh

  useEffect(() => {
    if (typeof window === 'undefined') return
    const delayMs = resolveReviewTimerDelayMs(nextRefreshAt, nowMs)
    if (delayMs === null) return
    const timer = window.setTimeout(() => {
      onRefreshRef.current()
    }, delayMs)
    return () => {
      window.clearTimeout(timer)
    }
  }, [nextRefreshAt, nowMs])

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        onRefreshRef.current()
      }
    }
    const handlePageShow = () => {
      onRefreshRef.current()
    }
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('pageshow', handlePageShow)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('pageshow', handlePageShow)
    }
  }, [])
}
