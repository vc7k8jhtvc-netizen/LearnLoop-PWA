/**
 * Confirms before in-app navigation (bottom tabs, back buttons, links) when a
 * settings form has unsaved edits. Browser refresh/close is covered separately
 * by `beforeunload`; this only intercepts pointer clicks outside the card.
 */
export function installUnsavedClickGuard(isDirty: () => boolean, getRoot: () => Element | null): () => void {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return () => {}
  }
  const handleClick = (event: MouseEvent) => {
    if (!isDirty()) return
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    const root = getRoot()
    if (root && root.contains(target)) return
    // Portalled dialogs (e.g. clear/rotation confirmations) manage their own flow.
    if (target.closest('[role="dialog"], .actionDialogBackdrop')) return
    const navTarget = target.closest('button, a[href], [role="button"]')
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
