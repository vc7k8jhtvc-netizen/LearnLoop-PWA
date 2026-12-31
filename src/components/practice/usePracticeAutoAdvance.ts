import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

const AUTO_ADVANCE_DELAY_MS = 1500

interface UsePracticeAutoAdvanceParams {
  autoAdvanceOnCorrect: boolean
  navigationContextRef: { current: string }
  goToIndexRef: { current: (index: number) => void }
  /** Extra guard (e.g. open case drawer/lightbox/expanded background) that must prevent auto-advance. */
  isBlockedRef?: { current: boolean }
}

/**
 * Manages study-mode auto-advance scheduling after a correct answer,
 * automatically cancelling on unmount, tab hide, pagehide, or preference toggle.
 */
export function usePracticeAutoAdvance({
  autoAdvanceOnCorrect,
  navigationContextRef,
  goToIndexRef,
  isBlockedRef,
}: UsePracticeAutoAdvanceParams) {
  const [autoAdvancePending, setAutoAdvancePending] = useState(false)
  const timerRef = useRef<number | null>(null)

  const cancelAutoAdvance = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setAutoAdvancePending(false)
  }, [])

  const scheduleAutoAdvance = useCallback(
    (targetIdx: number, expectedContext: string) => {
      cancelAutoAdvance()
      setAutoAdvancePending(true)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        setAutoAdvancePending(false)
        if (
          navigationContextRef.current === expectedContext &&
          document.visibilityState !== 'hidden' &&
          !isBlockedRef?.current
        ) {
          goToIndexRef.current(targetIdx)
        }
      }, AUTO_ADVANCE_DELAY_MS)
    },
    [cancelAutoAdvance, goToIndexRef, isBlockedRef, navigationContextRef],
  )

  useEffect(() => {
    return () => {
      cancelAutoAdvance()
    }
  }, [cancelAutoAdvance])

  useEffect(() => {
    if (!autoAdvanceOnCorrect) cancelAutoAdvance()
  }, [autoAdvanceOnCorrect, cancelAutoAdvance])

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') cancelAutoAdvance()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', cancelAutoAdvance)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', cancelAutoAdvance)
    }
  }, [cancelAutoAdvance])

  return {
    autoAdvancePending,
    cancelAutoAdvance,
    scheduleAutoAdvance,
  }
}
