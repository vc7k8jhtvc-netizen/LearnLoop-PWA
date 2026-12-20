import { useEffect, useRef } from 'preact/hooks'
import type { RefObject } from 'preact'

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

interface TrapEntry {
  handleEscape: () => void
  portalRoot: HTMLElement | null
}

type InertElement = HTMLElement & { inert?: boolean }

const activeTrapStack: TrapEntry[] = []
const savedInertState = new WeakMap<HTMLElement, { hadInert: boolean; ariaHidden: string | null }>()
const managedInertElements = new Set<HTMLElement>()
let savedBodyOverflow: string | null = null
let savedHtmlOverflow: string | null = null

function findPortalRoot(container: HTMLElement | null, appRoot: HTMLElement | null): HTMLElement | null {
  if (typeof document === 'undefined' || !container || !appRoot || appRoot.contains(container)) {
    return null
  }
  let node: HTMLElement | null = container
  while (node && node.parentElement && node.parentElement !== document.body) {
    node = node.parentElement
  }
  return node && node.parentElement === document.body ? node : null
}

function applyInert(el: HTMLElement): void {
  if (!savedInertState.has(el)) {
    const target = el as InertElement
    savedInertState.set(el, {
      hadInert: Boolean(target.inert) || el.hasAttribute('inert'),
      ariaHidden: el.getAttribute('aria-hidden'),
    })
  }
  const target = el as InertElement
  if ('inert' in target) target.inert = true
  el.setAttribute('inert', '')
  el.setAttribute('aria-hidden', 'true')
  managedInertElements.add(el)
}

function restoreInert(el: HTMLElement): void {
  const saved = savedInertState.get(el)
  if (!saved) {
    managedInertElements.delete(el)
    return
  }
  const target = el as InertElement
  if (!saved.hadInert) {
    if ('inert' in target) target.inert = false
    el.removeAttribute('inert')
  }
  if (saved.ariaHidden === null) {
    el.removeAttribute('aria-hidden')
  } else {
    el.setAttribute('aria-hidden', saved.ariaHidden)
  }
  savedInertState.delete(el)
  managedInertElements.delete(el)
}

function syncPortalInertState(): void {
  if (typeof document === 'undefined') return
  const appRoot = document.getElementById('app')
  const hasPortalTrap = activeTrapStack.some((entry) => entry.portalRoot !== null)
  const topPortalRoot = activeTrapStack.length > 0 ? activeTrapStack[activeTrapStack.length - 1].portalRoot : null
  const shouldBeInert = new Set<HTMLElement>()

  if (hasPortalTrap) {
    if (appRoot) shouldBeInert.add(appRoot)
    for (const entry of activeTrapStack) {
      if (entry.portalRoot && entry.portalRoot !== topPortalRoot) {
        shouldBeInert.add(entry.portalRoot)
      }
    }
  }

  for (const el of Array.from(managedInertElements)) {
    if (!shouldBeInert.has(el)) {
      restoreInert(el)
    }
  }
  for (const el of shouldBeInert) {
    applyInert(el)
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
 * applies inert to `#app` and underlying portals while an out-of-root portal modal is active,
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
    const portalRoot = findPortalRoot(containerRef.current, appRoot)

    const handleEscape = () => onEscapeRef.current()
    const entry: TrapEntry = { handleEscape, portalRoot }
    if (activeTrapStack.length === 0) {
      savedBodyOverflow = document.body.style.overflow
      savedHtmlOverflow = document.documentElement.style.overflow
      document.body.style.overflow = 'hidden'
      document.documentElement.style.overflow = 'hidden'
    }
    activeTrapStack.push(entry)
    syncPortalInertState()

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
        if (activeTrapStack[activeTrapStack.length - 1] !== entry) return
        e.preventDefault()
        handleEscape()
        return
      }
      const root = containerRef.current
      if (e.key === 'Tab' && root) {
        if (activeTrapStack[activeTrapStack.length - 1] !== entry) return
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
      const stackIdx = activeTrapStack.lastIndexOf(entry)
      if (stackIdx !== -1) {
        activeTrapStack.splice(stackIdx, 1)
      }
      if (activeTrapStack.length === 0 && savedBodyOverflow !== null) {
        document.body.style.overflow = savedBodyOverflow
        document.documentElement.style.overflow = savedHtmlOverflow ?? ''
        savedBodyOverflow = null
        savedHtmlOverflow = null
      }
      syncPortalInertState()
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
