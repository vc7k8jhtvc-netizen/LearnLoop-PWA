/**
 * Confirms before in-app navigation (bottom tabs, back buttons, links) when a
 * settings form has unsaved edits. Browser refresh/close is covered separately
 * by `beforeunload`; this intercepts explicit navigation controls outside the
 * card and ignores same-page actions such as theme toggles, programmatic
 * clicks, and `a[download]` backup links.
 *
 * The active dirty-check callbacks are also registered globally so history
 * traversal (browser back / edge swipe) can consult them before switching routes.
 */
const NAV_TRIGGER_SELECTOR = '[data-nav-guard], a[href]:not([download]):not([target="_blank"])'
const UNSAVED_CONFIRM_MESSAGE = '当前有未保存的修改，确定离开吗？'

const activeDirtyGuards = new Set<() => boolean>()

/** Returns true while any mounted settings form reports unsaved edits. */
export function hasUnsavedFormGuard(): boolean {
  for (const isDirty of activeDirtyGuards) {
    try {
      if (isDirty()) return true
    } catch {
      // A broken guard must never block navigation permanently.
    }
  }
  return false
}

/** Prompts once for all dirty forms; returns true when navigation may proceed. */
export function confirmUnsavedFormLeave(message = UNSAVED_CONFIRM_MESSAGE): boolean {
  if (!hasUnsavedFormGuard()) return true
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true
  return window.confirm(message)
}

export function resetUnsavedFormGuardsForTests(): void {
  activeDirtyGuards.clear()
}

export function installUnsavedClickGuard(isDirty: () => boolean, getRoot: () => Element | null): () => void {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return () => {}
  }
  activeDirtyGuards.add(isDirty)
  const handleClick = (event: MouseEvent) => {
    if (!isDirty()) return
    // Programmatic clicks (e.g. the temporary download anchor) never leave the page.
    if (event.isTrusted === false) return
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    const root = getRoot()
    if (root && root.contains(target)) return
    // Portalled dialogs (e.g. clear/rotation confirmations) manage their own flow.
    if (target.closest('[role="dialog"], .actionDialogBackdrop')) return
    if (target.closest('a[download]')) return
    const navTarget = target.closest(NAV_TRIGGER_SELECTOR)
    if (!navTarget) return
    if (typeof window === 'undefined' || typeof window.confirm !== 'function') return
    if (!window.confirm(UNSAVED_CONFIRM_MESSAGE)) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  document.addEventListener('click', handleClick, true)
  return () => {
    activeDirtyGuards.delete(isDirty)
    document.removeEventListener('click', handleClick, true)
  }
}
