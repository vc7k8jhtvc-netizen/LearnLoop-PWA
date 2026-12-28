import { useEffect, useState } from 'preact/hooks'

export interface VisualViewportFit {
  height: number
  top: number
}

interface VisualViewportLike {
  scale: number
  height: number
  offsetTop?: number
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

/**
 * Tracks the iOS soft-keyboard inset via `visualViewport` so a modal backdrop
 * can shrink to the visible area instead of hiding behind the keyboard.
 * Returns null unless the viewport is unzoomed and shrunk by more than 140px.
 */
export function useVisualViewportFit(enabled: boolean): VisualViewportFit | null {
  const [fit, setFit] = useState<VisualViewportFit | null>(null)

  useEffect(() => {
    if (!enabled) {
      setFit(null)
      return
    }
    if (typeof window === 'undefined') {
      setFit(null)
      return
    }
    const viewport = (window as unknown as { visualViewport?: VisualViewportLike | null }).visualViewport
    if (!viewport || typeof viewport.addEventListener !== 'function') {
      setFit(null)
      return
    }

    const update = () => {
      if (viewport.scale <= 1.05 && window.innerHeight - viewport.height > 140) {
        setFit({ height: viewport.height, top: viewport.offsetTop ?? 0 })
      } else {
        setFit(null)
      }
    }

    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener?.('resize', update)
      viewport.removeEventListener?.('scroll', update)
    }
  }, [enabled])

  return fit
}
