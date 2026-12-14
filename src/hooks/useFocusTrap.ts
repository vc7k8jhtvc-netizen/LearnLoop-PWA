import { useEffect, useRef } from 'preact/hooks'
import type { RefObject } from 'preact'

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const activeTrapStack: Array<() => void> = []
let savedBodyOverflow: string | null = null
let savedHtmlOverflow: string | null = null
let portalInertCount = 0
let savedAppAriaHidden: string | null = null
let savedAppHadInert = false

function setAppRootInert(inert: boolean): void {
  if (typeof document === 'undefined') return
  const appRoot = document.getElementById('app') as (HTMLElement & { inert?: boolean }) | null
  if (!appRoot) return
  if (inert) {
    if (portalInertCount === 0) {
      savedAppHadInert = Boolean(appRoot.inert) || appRoot.hasAttribute('inert')
      savedAppAriaHidden = appRoot.getAttribute('aria-hidden')
      if ('inert' in appRoot) appRoot.inert = true
      appRoot.setAttribute('inert', '')
      appRoot.setAttribute('aria-hidden', 'true')
    }
    portalInertCount += 1
  } else if (portalInertCount > 0) {
    portalInertCount -= 1
    if (portalInertCount === 0) {
      if (!savedAppHadInert) {
        if ('inert' in appRoot) appRoot.inert = false
        appRoot.removeAttribute('inert')
      }
      if (savedAppAriaHidden === null) {
        appRoot.removeAttribute('aria-hidden')
      } else {
        appRoot.setAttribute('aria-hidden', savedAppAriaHidden)
      }
      savedAppAriaHidden = null
      savedAppHadInert = false
    }
  }
}

function isVisibleFocusTarget(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el) return false
  const style = getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden' || el.hidden) return false
  return el.getClientRects().length > 0
}

function getVisibleFocusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisibleFocusTarget)
}

function isRestorableFocusTarget(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false
  if (el === document.body || el === document.documentElement) return false
  if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) return false
  return isVisibleFocusTarget(el)
}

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
 * applies inert to `#app` while an out-of-root portal modal is active, cycles Tab/Shift+Tab,
 * handles Escape, and restores focus safely on close.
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
  const triggerElRef = useRef(triggerEl)
  triggerElRef.current = triggerEl

  useEffect(() => {
    if (!active) return
    const activeEl = document.activeElement as HTMLElement | null
    const restoreTarget = isRestorableFocusTarget(triggerElRef.current)
      ? triggerElRef.current
      : isRestorableFocusTarget(activeEl)
        ? activeEl
        : null
    const appRoot = document.getElementById('app')
    const isOutOfAppPortal = Boolean(appRoot && containerRef.current && !appRoot.contains(containerRef.current))
    if (isOutOfAppPortal) {
      setAppRootInert(true)
    }

    const handleEscape = () => onEscapeRef.current()
    if (activeTrapStack.length === 0) {
      savedBodyOverflow = document.body.style.overflow
      savedHtmlOverflow = document.documentElement.style.overflow
      document.body.style.overflow = 'hidden'
      document.documentElement.style.overflow = 'hidden'
    }
    activeTrapStack.push(handleEscape)

    const initialTarget = initialFocusRef?.current
    if (isRestorableFocusTarget(initialTarget)) {
      initialTarget.focus()
    } else if (containerRef.current) {
      const visible = getVisibleFocusableElements(containerRef.current)
      if (visible.length > 0) {
        visible[0].focus()
      } else {
        if (!containerRef.current.hasAttribute('tabindex')) {
          containerRef.current.setAttribute('tabindex', '-1')
        }
        containerRef.current.focus()
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        if (activeTrapStack[activeTrapStack.length - 1] !== handleEscape) return
        e.preventDefault()
        handleEscape()
        return
      }
      const root = containerRef.current
      if (e.key === 'Tab' && root) {
        if (activeTrapStack[activeTrapStack.length - 1] !== handleEscape) return
        const focusable = getVisibleFocusableElements(root)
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
        document.documentElement.style.overflow = savedHtmlOverflow ?? ''
        savedBodyOverflow = null
        savedHtmlOverflow = null
      }
      if (isOutOfAppPortal) {
        setAppRootInert(false)
      }
      // Read lazily on unmount so callers can swap or mount fallback targets while dialog is open
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const fallbackRestoreTarget = fallbackRestoreRef?.current ?? null
      const target = isRestorableFocusTarget(restoreTarget)
        ? restoreTarget
        : isRestorableFocusTarget(fallbackRestoreTarget)
          ? fallbackRestoreTarget
          : null
      if (target) {
        target.focus()
      }
    }
  }, [active, containerRef, initialFocusRef, fallbackRestoreRef])
}
