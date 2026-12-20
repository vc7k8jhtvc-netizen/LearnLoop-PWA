import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

export interface ExitTransitionState {
  closing: boolean
  requestClose: () => void
  reset: () => void
}

/**
 * Coordinates a brief CSS exit animation before unmounting an overlay or drawer.
 * Falls back to immediate close when `prefers-reduced-motion: reduce` is active
 * or when running in non-browser test environments.
 */
export function useExitTransition(
  onClose: () => void,
  durationMs = 150,
  active = true,
  canClose = true,
): ExitTransitionState {
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)
  const mountedRef = useRef(true)
  const timerRef = useRef<number | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const canCloseRef = useRef(canClose)
  canCloseRef.current = canClose

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!active) {
      if (timerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      closingRef.current = false
      setClosing(false)
    }
  }, [active])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  const reset = useCallback(() => {
    if (timerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    closingRef.current = false
    setClosing(false)
  }, [])

  const requestClose = useCallback(() => {
    if (!canCloseRef.current || closingRef.current) return
    if (durationMs <= 0 || prefersReducedMotion()) {
      onCloseRef.current()
      return
    }
    closingRef.current = true
    setClosing(true)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      closingRef.current = false
      onCloseRef.current()
      if (mountedRef.current) {
        setClosing(false)
      }
    }, durationMs)
  }, [durationMs])

  return { closing, requestClose, reset }
}
