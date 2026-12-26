import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

export type HomeTabId = 'kp' | 'annual' | 'bank' | 'search'

export type SettingsSectionId = 'appearance' | 'sync' | 'ai' | 'backup'

export type AppRoute =
  | { view: 'home'; tab?: HomeTabId }
  | { view: 'history' }
  | { view: 'settings'; section?: SettingsSectionId }
  | { view: 'practice'; runId: string; settled: boolean }

function parseHomeTab(query: string): HomeTabId | undefined {
  if (!query) return undefined
  const params = new URLSearchParams(query)
  const raw = params.get('tab')
  if (raw === 'kp' || raw === 'annual' || raw === 'bank' || raw === 'search') {
    return raw
  }
  return undefined
}

function parseSettingsSection(query: string): SettingsSectionId | undefined {
  if (!query) return undefined
  const params = new URLSearchParams(query)
  const raw = params.get('section')
  if (raw === 'appearance' || raw === 'sync' || raw === 'ai' || raw === 'backup') {
    return raw
  }
  return undefined
}

export function routeToHash(route: AppRoute): string {
  if (route.view === 'history') return '#/history'
  if (route.view === 'settings') {
    return route.section ? `#/settings?section=${route.section}` : '#/settings'
  }
  if (route.view === 'practice') {
    const idPart = encodeURIComponent(route.runId)
    return route.settled ? `#/practice/${idPart}/settled` : `#/practice/${idPart}`
  }
  return route.tab && route.tab !== 'kp' ? `#/home?tab=${route.tab}` : '#/home'
}

export function parseHashToRoute(hash: string): AppRoute {
  const cleaned = hash.replace(/^#\/?/, '')
  const qIdx = cleaned.indexOf('?')
  const pathPart = qIdx >= 0 ? cleaned.slice(0, qIdx) : cleaned
  const queryPart = qIdx >= 0 ? cleaned.slice(qIdx + 1) : ''

  if (!pathPart || pathPart === 'home') {
    const tab = parseHomeTab(queryPart)
    return tab ? { view: 'home', tab } : { view: 'home' }
  }
  if (pathPart === 'history') return { view: 'history' }
  if (pathPart === 'settings') {
    const section = parseSettingsSection(queryPart)
    return section ? { view: 'settings', section } : { view: 'settings' }
  }
  if (pathPart.startsWith('practice/')) {
    const parts = pathPart.slice('practice/'.length).split('/').filter(Boolean)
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
 * Synchronizes pure hash routes (#/home, #/home?tab=..., #/history, #/settings, #/practice/<runId>)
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
    try {
      window.dispatchEvent(new Event('learnloop:routechange'))
    } catch {
      // Ignore custom-event failures in constrained environments.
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
      try {
        window.dispatchEvent(new Event('learnloop:routechange'))
      } catch {
        // Ignore custom-event failures in constrained environments.
      }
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
