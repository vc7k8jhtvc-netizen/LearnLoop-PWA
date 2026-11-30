import { useEffect, useRef } from 'preact/hooks'
import type { RefObject } from 'preact'

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const activeTrapStack: Array<() => void> = []
let savedBodyOverflow: string | null = null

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
    const handleEscape = () => onEscapeRef.current()
    if (activeTrapStack.length === 0) {
      savedBodyOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    activeTrapStack.push(handleEscape)
    initialFocusRef?.current?.focus()

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (activeTrapStack[activeTrapStack.length - 1] !== handleEscape) return
        e.preventDefault()
        handleEscape()
        return
      }
      const root = containerRef.current
      if (e.key === 'Tab' && root) {
        if (activeTrapStack[activeTrapStack.length - 1] !== handleEscape) return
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
      const stackIdx = activeTrapStack.lastIndexOf(handleEscape)
      if (stackIdx !== -1) {
        activeTrapStack.splice(stackIdx, 1)
      }
      if (activeTrapStack.length === 0 && savedBodyOverflow !== null) {
        document.body.style.overflow = savedBodyOverflow
        savedBodyOverflow = null
      }
      const target = restoreTarget?.isConnected
        ? restoreTarget
        : fallbackRestoreRef?.current
      if (target?.isConnected) {
        target.focus()
      }
    }
  }, [active, containerRef, initialFocusRef, triggerEl, fallbackRestoreRef])
}
