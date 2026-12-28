import { useEffect, useState } from 'preact/hooks'

export function useIsDesktop(query = '(min-width: 960px)'): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false
    }
    return window.matchMedia(query).matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(query)
    const update = () => setIsDesktop(mq.matches)
    update()
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', update)
      return () => mq.removeEventListener('change', update)
    }
    mq.addListener(update)
    return () => mq.removeListener(update)
  }, [query])

  return isDesktop
}

export function scrollPracticePaneToTop(pane: HTMLDivElement | null): void {
  if (pane) {
    const overflowY = window.getComputedStyle(pane).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') {
      pane.scrollTop = 0
      return
    }
  }
  window.scrollTo({ top: 0, behavior: 'auto' })
}

export function scrollPracticeQuestionIntoView(pane: HTMLDivElement | null, question: HTMLElement | null): void {
  if (!pane || !question) {
    scrollPracticePaneToTop(pane)
    return
  }
  const overflowY = window.getComputedStyle(pane).overflowY
  if (overflowY === 'auto' || overflowY === 'scroll') {
    const paneRect = pane.getBoundingClientRect()
    const questionRect = question.getBoundingClientRect()
    const nextTop = pane.scrollTop + questionRect.top - paneRect.top - 12
    pane.scrollTo({ top: Math.max(0, nextTop), behavior: 'auto' })
    return
  }
  question.scrollIntoView({ block: 'start', behavior: 'auto' })
}

/**
 * Decides whether a settled review question should be scrolled into view:
 * desktop split view follows real question navigation (not the initial overview),
 * while mobile also follows explicit collapse-to-question actions.
 */
export function shouldScrollSettledQuestionIntoView(params: {
  isDesktop: boolean
  questionChanged: boolean
  settledOverviewCollapsed: boolean
}): boolean {
  if (params.isDesktop) return params.questionChanged
  return params.questionChanged || params.settledOverviewCollapsed
}

/**
 * Detects iOS soft keyboard via visualViewport (ignoring pinch-zoom) so the mobile dock steps out of the way.
 */
export function useSoftKeyboardOpen(): boolean {
  const [keyboardOpen, setKeyboardOpen] = useState(false)

  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const check = () => {
      if (vv.scale > 1.05) {
        setKeyboardOpen(false)
        return
      }
      const diff = window.innerHeight - vv.height
      setKeyboardOpen(diff > 140)
    }
    vv.addEventListener('resize', check)
    return () => vv.removeEventListener('resize', check)
  }, [])

  return keyboardOpen
}

interface UseSidePaneOverlayEscapeParams {
  active: boolean
  blocked: boolean
  onClose: () => void
}

/**
 * Closes the tablet-width (960–1199px) overlaid side pane on Escape when no higher modal is open.
 */
export function useSidePaneOverlayEscape({ active, blocked, onClose }: UseSidePaneOverlayEscapeParams) {
  useEffect(() => {
    if (!active || blocked) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.key !== 'Escape') return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, blocked, onClose])
}
