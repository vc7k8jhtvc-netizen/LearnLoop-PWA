import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { formatDurationClock } from '../lib/stats'

export type TimerDisplayMode = 'countdown' | 'elapsed' | 'hidden'

export interface UsePracticeTimerOptions {
  runId: string
  initialElapsedMs: number
  timerLimitSec?: number
  isSettled: boolean
  onPersistElapsed: (runId: string, elapsedMs: number) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

const CHECKPOINT_INTERVAL_MS = 60_000

/**
 * Visibility-aware study & mock exam timer:
 * ticks in memory only while the page is visible, pauses and persists on background/exit,
 * and shows gentle 150-min countdown reminders without forcing submission.
 */
export function usePracticeTimer({
  runId,
  initialElapsedMs,
  timerLimitSec,
  isSettled,
  onPersistElapsed,
  onNotify,
}: UsePracticeTimerOptions) {
  const hasLimit = typeof timerLimitSec === 'number' && timerLimitSec > 0
  const limitMs = hasLimit ? timerLimitSec * 1000 : 0

  const [elapsedMs, setElapsedMs] = useState<number>(initialElapsedMs)
  const [displayMode, setDisplayMode] = useState<TimerDisplayMode>(() =>
    hasLimit ? 'countdown' : 'elapsed',
  )

  const baseElapsedRef = useRef<number>(initialElapsedMs)
  const activeStartRef = useRef<number | null>(null)
  const lastPersistedAtRef = useRef<number>(Date.now())
  const lastPersistedValueRef = useRef<number>(initialElapsedMs)
  const runIdRef = useRef(runId)
  runIdRef.current = runId

  const onPersistRef = useRef(onPersistElapsed)
  onPersistRef.current = onPersistElapsed
  const onNotifyRef = useRef(onNotify)
  onNotifyRef.current = onNotify

  const reminded30Ref = useRef(false)
  const reminded10Ref = useRef(false)
  const reminded0Ref = useRef(false)

  // Reset timer state when switching runs or when run settles
  useEffect(() => {
    baseElapsedRef.current = initialElapsedMs
    lastPersistedValueRef.current = initialElapsedMs
    lastPersistedAtRef.current = Date.now()
    setElapsedMs(initialElapsedMs)
    setDisplayMode(hasLimit ? 'countdown' : 'elapsed')

    if (hasLimit && limitMs > 0) {
      const rem = Math.max(0, limitMs - initialElapsedMs)
      reminded30Ref.current = limitMs <= 30 * 60_000 || rem <= 30 * 60_000
      reminded10Ref.current = limitMs <= 10 * 60_000 || rem <= 10 * 60_000
      reminded0Ref.current = rem <= 0
    } else {
      reminded30Ref.current = true
      reminded10Ref.current = true
      reminded0Ref.current = true
    }

    if (!isSettled && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
      activeStartRef.current = Date.now()
    } else {
      activeStartRef.current = null
    }
  }, [runId, isSettled, hasLimit, limitMs])

  // Sync upward if a remote merge advances stored elapsedMs
  useEffect(() => {
    if (isSettled) return
    const current =
      activeStartRef.current !== null
        ? baseElapsedRef.current + Math.max(0, Date.now() - activeStartRef.current)
        : baseElapsedRef.current
    if (initialElapsedMs > current + 2000) {
      baseElapsedRef.current = initialElapsedMs
      if (activeStartRef.current !== null) {
        activeStartRef.current = Date.now()
      }
      setElapsedMs(initialElapsedMs)
    }
  }, [initialElapsedMs, isSettled])

  const readLiveElapsedMs = useCallback((): number => {
    if (activeStartRef.current === null) return baseElapsedRef.current
    return baseElapsedRef.current + Math.max(0, Date.now() - activeStartRef.current)
  }, [])

  const getLatestElapsedMs = useCallback((): number => {
    const latest = Math.round(readLiveElapsedMs())
    baseElapsedRef.current = latest
    lastPersistedValueRef.current = Math.max(lastPersistedValueRef.current, latest)
    lastPersistedAtRef.current = Date.now()
    if (!isSettled && activeStartRef.current !== null) {
      activeStartRef.current = Date.now()
    }
    return latest
  }, [isSettled, readLiveElapsedMs])

  useEffect(() => {
    if (isSettled) return

    const pauseAndPersist = () => {
      const latest = Math.round(readLiveElapsedMs())
      baseElapsedRef.current = latest
      activeStartRef.current = null
      setElapsedMs(latest)
      const shouldPersist =
        lastPersistedValueRef.current === 0
          ? latest > 0
          : latest - lastPersistedValueRef.current >= 250
      if (shouldPersist) {
        lastPersistedValueRef.current = latest
        lastPersistedAtRef.current = Date.now()
        onPersistRef.current(runIdRef.current, latest)
      }
    }

    const resumeTimer = () => {
      if (activeStartRef.current === null) {
        activeStartRef.current = Date.now()
      }
    }

    const checkReminders = (latest: number) => {
      if (!hasLimit || limitMs <= 0) return
      const rem = Math.max(0, limitMs - latest)
      if (!reminded30Ref.current && rem <= 30 * 60_000 && rem > 10 * 60_000) {
        reminded30Ref.current = true
        onNotifyRef.current('距离模考参考时间还剩 30 分钟，注意把握节奏', 'info')
      }
      if (!reminded10Ref.current && rem <= 10 * 60_000 && rem > 0) {
        reminded10Ref.current = true
        onNotifyRef.current('距离模考参考时间仅剩 10 分钟，记得检查存疑题', 'info')
      }
      if (!reminded0Ref.current && rem === 0) {
        reminded0Ref.current = true
        onNotifyRef.current('模考参考时间已到，可继续作答或随时交卷', 'info')
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') pauseAndPersist()
      else resumeTimer()
    }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', pauseAndPersist)

    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      resumeTimer()
      const latest = Math.round(readLiveElapsedMs())
      setElapsedMs(latest)
      checkReminders(latest)
      if (
        Date.now() - lastPersistedAtRef.current >= CHECKPOINT_INTERVAL_MS &&
        latest > lastPersistedValueRef.current
      ) {
        lastPersistedValueRef.current = latest
        lastPersistedAtRef.current = Date.now()
        onPersistRef.current(runIdRef.current, latest)
      }
    }, 1000)

    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', pauseAndPersist)
      pauseAndPersist()
    }
  }, [isSettled, hasLimit, limitMs, readLiveElapsedMs])

  const toggleDisplayMode = useCallback(() => {
    setDisplayMode((prev) => {
      if (hasLimit) {
        if (prev === 'countdown') return 'elapsed'
        if (prev === 'elapsed') return 'hidden'
        return 'countdown'
      }
      return prev === 'elapsed' ? 'hidden' : 'elapsed'
    })
  }, [hasLimit])

  const remainingMs = hasLimit ? Math.max(0, limitMs - elapsedMs) : 0
  const isCountdown = hasLimit && displayMode === 'countdown'
  const isWarning = isCountdown && remainingMs <= 10 * 60_000
  const hidden = displayMode === 'hidden'
  const displayText = hidden
    ? '计时隐藏'
    : isCountdown
      ? `余 ${formatDurationClock(remainingMs)}`
      : formatDurationClock(elapsedMs)

  return {
    elapsedMs,
    remainingMs,
    displayMode,
    displayText,
    isCountdown,
    isWarning,
    hidden,
    toggleDisplayMode,
    getLatestElapsedMs,
  }
}
