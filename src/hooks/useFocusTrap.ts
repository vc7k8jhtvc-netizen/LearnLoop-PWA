import { useEffect, useRef } from 'preact/hooks'
import type { RefObject } from 'preact'

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

interface TrapEntry {
  handleEscape: () => void
  handleBack: () => void
  portalRoot: HTMLElement | null
  historySentinel: OverlayHistorySentinel | null
}

type InertElement = HTMLElement & { inert?: boolean }

const OVERLAY_SENTINEL_STATE_KEY = '__learnloopOverlaySentinel'

interface OverlayHistorySentinel {
  token: string
  hash: string
}

interface OverlayHistorySentinelState {
  [OVERLAY_SENTINEL_STATE_KEY]?: OverlayHistorySentinel
}

let nextOverlaySentinelId = 0
let pendingHistoryCleanupTraversals = 0

const activeTrapStack: TrapEntry[] = []
const savedInertState = new WeakMap<HTMLElement, { hadInert: boolean; ariaHidden: string | null }>()
const managedInertElements = new Set<HTMLElement>()
let savedBodyOverflow: string | null = null
let savedHtmlOverflow: string | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readOverlayHistorySentinel(state: unknown): OverlayHistorySentinel | null {
  if (!isRecord(state)) return null
  const raw = (state as OverlayHistorySentinelState)[OVERLAY_SENTINEL_STATE_KEY]
  if (!isRecord(raw) || typeof raw.token !== 'string' || typeof raw.hash !== 'string') return null
  return { token: raw.token, hash: raw.hash }
}

export function hasOverlayHistorySentinel(state: unknown): boolean {
  return readOverlayHistorySentinel(state) !== null
}

export function stripOverlayHistorySentinel<T>(state: T): T | Record<string, unknown> {
  if (!isRecord(state) || !(OVERLAY_SENTINEL_STATE_KEY in state)) return state
  const { [OVERLAY_SENTINEL_STATE_KEY]: _sentinel, ...rest } = state
  return rest
}

function pushOverlayHistorySentinel(): OverlayHistorySentinel | null {
  if (typeof window === 'undefined' || typeof window.history?.pushState !== 'function') return null
  const hash = window.location?.hash || '#/home'
  const token = `ll-overlay-${++nextOverlaySentinelId}`
  const previousState = isRecord(window.history.state) ? { ...window.history.state } : {}
  const sentinel: OverlayHistorySentinel = { token, hash }
  try {
    window.history.pushState({ ...previousState, [OVERLAY_SENTINEL_STATE_KEY]: sentinel }, '', hash)
    return sentinel
  } catch {
    return null
  }
}

function removeOverlayHistorySentinel(sentinel: OverlayHistorySentinel | null): void {
  if (!sentinel || typeof window === 'undefined' || typeof window.history?.back !== 'function') return
  if ((window.location?.hash || '#/home') !== sentinel.hash) return
  const current = readOverlayHistorySentinel(window.history.state)
  if (!current || current.token !== sentinel.token) return
  pendingHistoryCleanupTraversals += 1
  try {
    window.history.back()
  } catch {
    pendingHistoryCleanupTraversals = Math.max(0, pendingHistoryCleanupTraversals - 1)
  }
}

/**
 * Returns true when the current popstate belongs to a manually removed overlay sentinel.
 * The router must ignore that traversal so closing an inner overlay cannot close the one below it.
 */
export function consumeOverlayHistoryCleanupTraversal(): boolean {
  if (pendingHistoryCleanupTraversals <= 0) return false
  pendingHistoryCleanupTraversals -= 1
  return true
}

/**
 * Consumes a browser back / edge-swipe gesture for the topmost open overlay instead
 * of letting the route change underneath it. Returns false when no overlay is active.
 */
export function consumeTopOverlayBack(): boolean {
  const top = activeTrapStack[activeTrapStack.length - 1]
  if (!top) return false
  top.handleBack()
  return true
}

export function hasActiveOverlayTrap(): boolean {
  return activeTrapStack.length > 0
}

/** Test-only escape hatch for failed assertions that leave a trap mounted. */
export function resetFocusTrapForTests(): void {
  activeTrapStack.length = 0
  pendingHistoryCleanupTraversals = 0
  for (const el of Array.from(managedInertElements)) restoreInert(el)
  if (typeof document !== 'undefined') {
    if (savedBodyOverflow !== null) document.body.style.overflow = savedBodyOverflow
    if (savedHtmlOverflow !== null) document.documentElement.style.overflow = savedHtmlOverflow
  }
  savedBodyOverflow = null
  savedHtmlOverflow = null
}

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

function focusSafeLandmarkFallback(): void {
  if (typeof document === 'undefined') return
  const root = document.querySelector<HTMLElement>('main') ?? document.getElementById('app')
  if (!root) return
  const visible = getVisibleFocusableElements(root).filter((el) => el !== document.body)
  if (visible.length > 0) {
    visible[0].focus()
    return
  }
  const hadTabIndex = root.hasAttribute('tabindex')
  if (!hadTabIndex) root.setAttribute('tabindex', '-1')
  root.focus()
  if (!hadTabIndex) {
    root.addEventListener(
      'blur',
      () => {
        root.removeAttribute('tabindex')
      },
      { once: true },
    )
  }
}

export interface UseFocusTrapOptions {
  active: boolean
  containerRef: RefObject<HTMLElement>
  initialFocusRef?: RefObject<HTMLElement>
  triggerEl?: HTMLElement | null
  fallbackRestoreRef?: RefObject<HTMLElement>
  /** CSS selector used when both the original trigger and fallback ref are gone. */
  fallbackRestoreSelector?: string
  onEscape: () => void
  /** Optional separate handler for browser back / edge-swipe dismiss (defaults to onEscape). */
  onBack?: () => void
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
  fallbackRestoreSelector,
  onEscape,
  onBack,
}: UseFocusTrapOptions): void {
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape
  const onBackRef = useRef(onBack)
  onBackRef.current = onBack
  const triggerElRef = useRef(triggerEl)
  triggerElRef.current = triggerEl
  const fallbackRestoreSelectorRef = useRef(fallbackRestoreSelector)
  fallbackRestoreSelectorRef.current = fallbackRestoreSelector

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
    const handleBack = () => {
      if (onBackRef.current) onBackRef.current()
      else onEscapeRef.current()
    }
    const historySentinel = pushOverlayHistorySentinel()
    const entry: TrapEntry = { handleEscape, handleBack, portalRoot, historySentinel }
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
      removeOverlayHistorySentinel(historySentinel)
      // Read lazily on unmount so callers can swap or mount fallback targets while dialog is open
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const fallbackRestoreTarget = fallbackRestoreRef?.current ?? null
      const selectorTarget =
        fallbackRestoreSelectorRef.current && typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>(fallbackRestoreSelectorRef.current)
          : null
      const target = isRestorableFocusTarget(restoreTarget)
        ? restoreTarget
        : isRestorableFocusTarget(fallbackRestoreTarget)
          ? fallbackRestoreTarget
          : isRestorableFocusTarget(selectorTarget)
            ? selectorTarget
            : null
      if (target) {
        target.focus()
      } else {
        // Trigger unmounted or became hidden while the dialog was open: avoid stranding
        // keyboard/screen-reader users on <body> (also common after Safari tap-to-open).
        focusSafeLandmarkFallback()
      }
    }
  }, [active, containerRef, initialFocusRef, fallbackRestoreRef])
}
