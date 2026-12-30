/**
 * Confirms before in-app navigation (bottom tabs, back buttons, links) when a
 * settings form has unsaved edits. Browser refresh/close is covered separately
 * by `beforeunload`; this only intercepts explicit navigation controls outside
 * the card and ignores same-page actions such as theme toggles, programmatic
 * clicks, and `a[download]` backup links.
 */
const NAV_TRIGGER_SELECTOR = '[data-nav-guard], a[href]:not([download]):not([target="_blank"])'

export function installUnsavedClickGuard(isDirty: () => boolean, getRoot: () => Element | null): () => void {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return () => {}
  }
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
    if (!window.confirm('当前有未保存的修改，确定离开吗？')) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  document.addEventListener('click', handleClick, true)
  return () => document.removeEventListener('click', handleClick, true)
}
