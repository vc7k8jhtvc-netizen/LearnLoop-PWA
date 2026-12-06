import { useEffect, useRef } from 'preact/hooks'
import type { RefObject } from 'preact'
import { evaluateHorizontalSwipe } from '../lib/swipe'

function hasHorizontallyScrollableAncestor(el: EventTarget | null, boundary: HTMLElement): boolean {
  let node: Element | null = el instanceof Element ? el : el instanceof Node ? el.parentElement : null

  while (node && node !== boundary) {
    if (node instanceof HTMLElement && node.scrollWidth > node.clientWidth + 4) {
      const overflowX = window.getComputedStyle(node).overflowX
      if (overflowX === 'auto' || overflowX === 'scroll') return true
    }
    node = node.parentElement
  }
  return false
}

export interface UseHorizontalSwipeOptions {
  targetRef: RefObject<HTMLElement>
  enabled: boolean
  blocked: boolean
  contextKey: string
  onSwipeNext: () => void
  onSwipePrev: () => void
}

/**
 * Passive touch-gesture detector for horizontal question navigation with
 * vertical scroll, pinch-zoom, text selection, and horizontal scroll container guards.
 */
export function useHorizontalSwipe({
  targetRef,
  enabled,
  blocked,
  contextKey,
  onSwipeNext,
  onSwipePrev,
}: UseHorizontalSwipeOptions): void {
  const blockedRef = useRef(blocked)
  blockedRef.current = blocked
  const contextRef = useRef(contextKey)
  contextRef.current = contextKey
  const onNextRef = useRef(onSwipeNext)
  onNextRef.current = onSwipeNext
  const onPrevRef = useRef(onSwipePrev)
  onPrevRef.current = onSwipePrev
  const stateRef = useRef<{
    x: number
    y: number
    time: number
    contextKey: string
    lock: 'horizontal' | 'vertical' | null
  } | null>(null)

  useEffect(() => {
    if (!enabled) return
    const pane = targetRef.current
    if (!pane) return

    const onTouchStart = (e: TouchEvent) => {
      stateRef.current = null
      if (blockedRef.current || e.touches.length !== 1) {
        stateRef.current = null
        return
      }
      if ((window.visualViewport?.scale ?? 1) > 1.05) return
      const target = e.target
      const targetElement = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
      const touchX = e.touches[0].clientX
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0
      if (touchX < 20 || (viewportWidth > 0 && touchX > viewportWidth - 20)) {
        return
      }
      if (
        targetElement &&
        (targetElement.closest(
          'textarea, input, select, [contenteditable="true"], [contenteditable=""], [role="dialog"]',
        ) ||
          hasHorizontallyScrollableAncestor(target, pane))
      ) {
        return
      }

      const selectedText = window.getSelection?.()?.toString().trim()
      if (selectedText) return
      stateRef.current = {
        x: touchX,
        y: e.touches[0].clientY,
        time: performance.now(),
        contextKey: contextRef.current,
        lock: null,
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      const st = stateRef.current
      if (!st) return
      if (e.touches.length !== 1) {
        stateRef.current = null
        return
      }
      if (st.lock === null) {
        const dx = e.touches[0].clientX - st.x
        const dy = e.touches[0].clientY - st.y
        if (Math.abs(dx) > 12 || Math.abs(dy) > 12) {
          st.lock = Math.abs(dy) >= Math.abs(dx) * 0.75 ? 'vertical' : 'horizontal'
        }
      }
    }

    const onTouchEnd = (e: TouchEvent) => {
      const st = stateRef.current
      stateRef.current = null
      if (!st || st.contextKey !== contextRef.current || st.lock === 'vertical' || blockedRef.current) return
      if ((window.visualViewport?.scale ?? 1) > 1.05) return
      if (window.getSelection?.()?.toString().trim()) return
      const touch = e.changedTouches[0]
      if (!touch) return
      const dir = evaluateHorizontalSwipe({
        dx: touch.clientX - st.x,
        dy: touch.clientY - st.y,
        durationMs: performance.now() - st.time,
      })
      if (dir === 'next') {
        onNextRef.current()
      } else if (dir === 'prev') {
        onPrevRef.current()
      }
    }

    const onTouchCancel = () => {
      stateRef.current = null
    }

    pane.addEventListener('touchstart', onTouchStart, { passive: true })
    pane.addEventListener('touchmove', onTouchMove, { passive: true })
    pane.addEventListener('touchend', onTouchEnd, { passive: true })
    pane.addEventListener('touchcancel', onTouchCancel, { passive: true })
    return () => {
      pane.removeEventListener('touchstart', onTouchStart)
      pane.removeEventListener('touchmove', onTouchMove)
      pane.removeEventListener('touchend', onTouchEnd)
      pane.removeEventListener('touchcancel', onTouchCancel)
    }
  }, [targetRef, enabled])
}
