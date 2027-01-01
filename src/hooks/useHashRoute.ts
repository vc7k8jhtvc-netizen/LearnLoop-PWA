import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { confirmUnsavedFormLeave, hasUnsavedFormGuard } from '../lib/unsavedFormGuard'
import {
  consumeOverlayHistoryCleanupTraversal,
  consumeTopOverlayBack,
  hasOverlayHistorySentinel,
  stripOverlayHistorySentinel,
} from './useFocusTrap'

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

const ROUTE_SESSION_STORAGE_KEY = 'learnloop:route-session'
const ROUTE_HISTORY_STATE_KEY = '__learnloopRoute'

export interface RouteHistoryMeta {
  sessionId: string
  fromHash: string
}

export interface LearnLoopHistoryState {
  [ROUTE_HISTORY_STATE_KEY]?: RouteHistoryMeta
}

interface PendingOverlayReplacement {
  fromHash: string
  hash: string
  state: Record<string, unknown>
}

let fallbackSessionId: string | null = null

function createRouteSessionId(): string {
  return `ll-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function getRouteSessionId(): string {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const existing = sessionStorage.getItem(ROUTE_SESSION_STORAGE_KEY)
      if (existing) return existing
      const created = createRouteSessionId()
      sessionStorage.setItem(ROUTE_SESSION_STORAGE_KEY, created)
      return created
    }
  } catch {
    // Storage can be blocked in private mode; fall back to a per-page id.
  }
  if (!fallbackSessionId) fallbackSessionId = createRouteSessionId()
  return fallbackSessionId
}

export function readRouteHistoryMeta(state: unknown): RouteHistoryMeta | null {
  if (!state || typeof state !== 'object') return null
  const meta = (state as LearnLoopHistoryState)[ROUTE_HISTORY_STATE_KEY]
  if (!meta || typeof meta !== 'object') return null
  if (typeof meta.sessionId !== 'string' || typeof meta.fromHash !== 'string') return null
  return meta
}

function buildHistoryState(previousState: unknown, meta: RouteHistoryMeta): Record<string, unknown> {
  const base =
    previousState && typeof previousState === 'object' && !Array.isArray(previousState)
      ? { ...(previousState as Record<string, unknown>) }
      : {}
  return { ...base, [ROUTE_HISTORY_STATE_KEY]: meta }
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
  const currentEntryStateRef = useRef<unknown>(
    typeof window !== 'undefined' && window.history ? window.history.state : null,
  )
  const pendingOverlayReplacementRef = useRef<PendingOverlayReplacement | null>(null)
  const sessionIdRef = useRef<string>('')
  if (!sessionIdRef.current) sessionIdRef.current = getRouteSessionId()

  const navigateRoute = useCallback((next: AppRoute, opts?: { replace?: boolean }) => {
    setRoute(next)
    if (typeof window === 'undefined') return
    const nextHash = routeToHash(next)
    const currentHash = window.location.hash || routeToHash(routeRef.current)
    lastHashRef.current = nextHash
    if (window.location.hash !== nextHash) {
      const rawState = window.history.state
      const overlaySentinel = hasOverlayHistorySentinel(rawState)
      const baseState = stripOverlayHistorySentinel(rawState)
      const existingMeta = readRouteHistoryMeta(baseState)
      const preserveOrigin = opts?.replace === true
      // A route navigation that also dismisses an overlay replaces the same-hash
      // sentinel so the underlying page remains the true browser-back target.
      const shouldReplace = preserveOrigin || overlaySentinel
      const fromHash = preserveOrigin ? (existingMeta?.fromHash ?? currentHash) : currentHash
      const state = buildHistoryState(baseState, {
        sessionId: sessionIdRef.current,
        fromHash,
      })
      if (preserveOrigin && overlaySentinel) {
        // Explicit replacements (for example settling a run while the submit summary is
        // open) must replace the route beneath the focus-trap sentinel. Neutralize the
        // top sentinel first so its unmount cleanup cannot traverse twice, then replace
        // the lower route entry as soon as history.back() lands on it.
        window.history.replaceState(baseState, '', currentHash)
        currentEntryStateRef.current = baseState
        pendingOverlayReplacementRef.current = { fromHash: currentHash, hash: nextHash, state }
        window.history.back()
        return
      } else if (shouldReplace) {
        window.history.replaceState(state, '', nextHash)
      } else {
        window.history.pushState(state, '', nextHash)
      }
      currentEntryStateRef.current = state
    } else {
      currentEntryStateRef.current = window.history?.state ?? null
    }
    try {
      window.dispatchEvent(new Event('learnloop:routechange'))
    } catch {
      // Ignore custom-event failures in constrained environments.
    }
  }, [])

  const canGoBackTo = useCallback((target: AppRoute): boolean => {
    if (typeof window === 'undefined') return false
    if (typeof window.history?.back !== 'function') return false
    const targetHash = routeToHash(target)
    if (targetHash === window.location.hash) return false
    const meta = readRouteHistoryMeta(window.history.state)
    return Boolean(meta && meta.sessionId === sessionIdRef.current && meta.fromHash === targetHash)
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!window.location.hash) {
      const initialHash = routeToHash(routeRef.current)
      lastHashRef.current = initialHash
      const state = buildHistoryState(window.history.state, {
        sessionId: sessionIdRef.current,
        fromHash: '',
      })
      window.history.replaceState(state, '', initialHash)
    } else {
      lastHashRef.current = window.location.hash
    }
    currentEntryStateRef.current = window.history?.state ?? null
    const restorePreviousHash = (prevHash: string) => {
      const previousState = currentEntryStateRef.current
      lastHashRef.current = prevHash
      try {
        if (typeof window.history?.pushState === 'function') {
          window.history.pushState(previousState, '', prevHash)
        } else {
          window.location.hash = prevHash
        }
      } catch {
        // Keep lastHashRef authoritative even if history is unavailable.
      }
    }
    const syncFromHash = (event?: Event) => {
      const currentHash = window.location.hash
      const pendingReplacement = pendingOverlayReplacementRef.current
      if (pendingReplacement && currentHash === pendingReplacement.fromHash) {
        pendingOverlayReplacementRef.current = null
        window.history.replaceState(pendingReplacement.state, '', pendingReplacement.hash)
        currentEntryStateRef.current = pendingReplacement.state
        lastHashRef.current = pendingReplacement.hash
        setRoute(parseHashToRoute(pendingReplacement.hash))
        try {
          window.dispatchEvent(new Event('learnloop:routechange'))
        } catch {
          // Ignore custom-event failures in constrained environments.
        }
        return
      }
      if (consumeOverlayHistoryCleanupTraversal()) return
      if (currentHash === lastHashRef.current) {
        // Same-hash history traversal (e.g. an overlay opened on the initial entry) still closes the top overlay.
        if (event?.type === 'popstate') consumeTopOverlayBack()
        return
      }
      const prevHash = lastHashRef.current
      // Browser back / edge-swipe closes the topmost overlay first instead of leaving the route.
      if (consumeTopOverlayBack()) {
        restorePreviousHash(prevHash)
        return
      }
      if (hasUnsavedFormGuard() && !confirmUnsavedFormLeave()) {
        restorePreviousHash(prevHash)
        return
      }
      currentEntryStateRef.current = window.history?.state ?? null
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
      pendingOverlayReplacementRef.current = null
      window.removeEventListener('popstate', syncFromHash)
      window.removeEventListener('hashchange', syncFromHash)
    }
  }, [])

  return { route, routeRef, navigateRoute, canGoBackTo }
}
