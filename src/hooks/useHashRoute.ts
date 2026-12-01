import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

export type AppRoute =
  | { view: 'home' }
  | { view: 'history' }
  | { view: 'settings' }
  | { view: 'practice'; runId: string; settled: boolean }

export function routeToHash(route: AppRoute): string {
  if (route.view === 'history') return '#/history'
  if (route.view === 'settings') return '#/settings'
  if (route.view === 'practice') {
    const idPart = encodeURIComponent(route.runId)
    return route.settled ? `#/practice/${idPart}/settled` : `#/practice/${idPart}`
  }
  return '#/home'
}

export function parseHashToRoute(hash: string): AppRoute {
  const cleaned = hash.replace(/^#\/?/, '')
  if (!cleaned || cleaned === 'home') return { view: 'home' }
  if (cleaned === 'history') return { view: 'history' }
  if (cleaned === 'settings') return { view: 'settings' }
  if (cleaned.startsWith('practice/')) {
    const parts = cleaned.slice('practice/'.length).split('/').filter(Boolean)
    const rawRunId = parts[0]
    if (!rawRunId) return { view: 'home' }
    try {
      const runId = decodeURIComponent(rawRunId)
      const settled = parts[1] === 'settled'
      return runId ? { view: 'practice', runId, settled } : { view: 'home' }
    } catch {
      return { view: 'home' }
    }
  }
  return { view: 'home' }
}

/**
 * Synchronizes pure hash routes (#/home, #/history, #/settings, #/practice/<runId>)
 * with browser back/forward navigation without mutating location.pathname.
 */
export function useHashRoute() {
  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window !== 'undefined' ? parseHashToRoute(window.location.hash) : { view: 'home' },
  )
  const routeRef = useRef(route)
  routeRef.current = route
  const lastHashRef = useRef(typeof window !== 'undefined' ? window.location.hash : '')

  const navigateRoute = useCallback((next: AppRoute, opts?: { replace?: boolean }) => {
    setRoute(next)
    if (typeof window === 'undefined') return
    const nextHash = routeToHash(next)
    lastHashRef.current = nextHash
    if (window.location.hash !== nextHash) {
      if (opts?.replace) {
        window.history.replaceState(null, '', nextHash)
      } else {
        window.history.pushState(null, '', nextHash)
      }
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!window.location.hash) {
      const initialHash = routeToHash(routeRef.current)
      lastHashRef.current = initialHash
      window.history.replaceState(null, '', initialHash)
    } else {
      lastHashRef.current = window.location.hash
    }
    const syncFromHash = () => {
      const currentHash = window.location.hash
      if (currentHash === lastHashRef.current) return
      lastHashRef.current = currentHash
      setRoute(parseHashToRoute(currentHash))
    }
    window.addEventListener('popstate', syncFromHash)
    window.addEventListener('hashchange', syncFromHash)
    return () => {
      window.removeEventListener('popstate', syncFromHash)
      window.removeEventListener('hashchange', syncFromHash)
    }
  }, [])

  return { route, routeRef, navigateRoute }
}
