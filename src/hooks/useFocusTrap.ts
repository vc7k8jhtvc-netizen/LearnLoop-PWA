import { useEffect, useRef } from 'preact/hooks'
import type { RefObject } from 'preact'

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export interface UseFocusTrapOptions {
  active: boolean
  containerRef: RefObject<HTMLElement>
  initialFocusRef?: RefObject<HTMLElement>
  triggerEl?: HTMLElement | null
  fallbackRestoreRef?: RefObject<HTMLElement>
  onEscape: () => void
}

/**
 * Accessible modal focus trap: locks body scroll, moves focus inside the container,
 * cycles Tab/Shift+Tab, handles Escape, and restores focus safely on close.
 */
export function useFocusTrap({
  active,
  containerRef,
  initialFocusRef,
  triggerEl,
  fallbackRestoreRef,
  onEscape,
}: UseFocusTrapOptions): void {
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape

  useEffect(() => {
    if (!active) return
    const restoreTarget = triggerEl ?? (document.activeElement as HTMLElement | null)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    initialFocusRef?.current?.focus()

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onEscapeRef.current()
        return
      }
      const root = containerRef.current
      if (e.key === 'Tab' && root) {
        const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        if (focusable.length === 0) {
          e.preventDefault()
          return
        }
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (e.shiftKey) {
          if (document.activeElement === first || !root.contains(document.activeElement)) {
            e.preventDefault()
            last.focus()
          }
        } else if (document.activeElement === last || !root.contains(document.activeElement)) {
          e.preventDefault()
          first.focus()
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = prevOverflow
      const target = restoreTarget?.isConnected
        ? restoreTarget
        : fallbackRestoreRef?.current
      if (target?.isConnected) {
        target.focus()
      }
    }
  }, [active, containerRef, initialFocusRef, triggerEl, fallbackRestoreRef])
}
