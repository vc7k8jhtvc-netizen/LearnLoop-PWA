import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { SyncableProgress } from '../../types'
import type { AppRoute, SettingsSectionId } from '../../hooks/useHashRoute'
import type { LectureOpenRequest } from '../LectureDrawer'
import type { PracticeReturnSnapshot } from '../practice/usePracticeUiState'
import { isPristineActiveRun } from '../../hooks/progress/activeRunMutations'
import { resolveSettingsReturnRoute } from '../../lib/settingsReturnRoute'

interface SettingsReturnTarget {
  route: AppRoute
  snapshot: PracticeReturnSnapshot | null
}

export function resetWindowScrollToTop(): void {
  if (typeof window === 'undefined') return
  if (typeof window.scrollTo === 'function') {
    window.scrollTo({ top: 0, behavior: 'auto' })
  }
  const scrollingEl = typeof document !== 'undefined' ? document.scrollingElement : null
  if (scrollingEl && typeof scrollingEl.scrollTop === 'number') scrollingEl.scrollTop = 0
}

interface UseAppNavigationParams {
  route: AppRoute
  routeRef: { current: AppRoute }
  navigateRoute: (next: AppRoute, opts?: { replace?: boolean }) => void
  canGoBackTo: (target: AppRoute) => boolean
  progress: SyncableProgress
  progressRef: { current: SyncableProgress }
  onExitPractice: () => void
  abandonPristineRunsRef: { current: (runId: string) => void }
  setJumpToPendingRunId: (runId: string | null) => void
  setLectureReq: (req: LectureOpenRequest | null) => void
  setLectureReturnToDrill: (visible: boolean) => void
}

/**
 * Centralizes route lifecycle effects, safe history navigation, practice return snapshots,
 * and the settings-to-practice handoff without leaking those transition details into App.
 */
export function useAppNavigation({
  route,
  routeRef,
  navigateRoute,
  canGoBackTo,
  progress,
  progressRef,
  onExitPractice,
  abandonPristineRunsRef,
  setJumpToPendingRunId,
  setLectureReq,
  setLectureReturnToDrill,
}: UseAppNavigationParams) {
  const routeRunId = route.view === 'practice' ? route.runId : null
  const routeSettled = route.view === 'practice' ? route.settled : null
  const practiceReturnRouteRef = useRef<AppRoute>({ view: 'home' })
  const settingsReturnRouteRef = useRef<SettingsReturnTarget | null>(null)
  const pendingPracticeRestoreRef = useRef<PracticeReturnSnapshot | null>(null)
  const [practiceRestoreSnapshot, setPracticeRestoreSnapshot] = useState<PracticeReturnSnapshot | null>(null)
  const prevRouteRef = useRef(route)
  const prevScrollViewRef = useRef(route.view)
  const prevViewForSettingsReturnRef = useRef(route.view)
  const prevRouteViewRef = useRef(route.view)
  const handledPristineExitRunRef = useRef<string | null>(null)

  useEffect(() => {
    setLectureReq(null)
    setLectureReturnToDrill(false)
  }, [route.view, routeRunId, routeSettled, setLectureReq, setLectureReturnToDrill])

  // Trigger exit-practice sync AFTER PracticeView unmounts and flushes debounced note & timer
  useEffect(() => {
    const prev = prevRouteRef.current
    prevRouteRef.current = route
    if (prev.view === 'practice' && !prev.settled && route.view !== 'practice') {
      const run = progressRef.current.activeRuns[prev.runId]
      if (
        route.view !== 'settings' &&
        run &&
        isPristineActiveRun(run) &&
        handledPristineExitRunRef.current !== prev.runId
      ) {
        abandonPristineRunsRef.current(prev.runId)
      }
      handledPristineExitRunRef.current = null
      onExitPractice()
    }
  }, [route, onExitPractice, abandonPristineRunsRef, progressRef])

  // Reset window scroll when switching top-level views (Practice keeps its own pane; Settings returns restore below).
  useEffect(() => {
    const prevView = prevScrollViewRef.current
    prevScrollViewRef.current = route.view
    if (prevView === route.view) return
    if (route.view === 'practice' && pendingPracticeRestoreRef.current) return
    resetWindowScrollToTop()
  }, [route.view])

  useEffect(() => {
    if (route.view !== 'practice' && pendingPracticeRestoreRef.current) {
      pendingPracticeRestoreRef.current = null
      setPracticeRestoreSnapshot(null)
    }
  }, [route.view])

  // Forget the practice return target once Settings is left; browser back to the same practice
  // still restores its saved question/overview/scroll snapshot, while other paths clear it.
  useEffect(() => {
    const prevView = prevViewForSettingsReturnRef.current
    prevViewForSettingsReturnRef.current = route.view
    if (prevView === 'settings' && route.view !== 'settings') {
      const entry = settingsReturnRouteRef.current
      settingsReturnRouteRef.current = null
      if (
        route.view === 'practice' &&
        entry?.snapshot &&
        entry.route.view === 'practice' &&
        entry.route.runId === route.runId &&
        !pendingPracticeRestoreRef.current
      ) {
        pendingPracticeRestoreRef.current = entry.snapshot
        setPracticeRestoreSnapshot(entry.snapshot)
      }
    }
  }, [route])

  const practiceSettled = route.view === 'practice' && route.settled
  const pageTitle =
    route.view === 'practice'
      ? practiceSettled
        ? '成绩报告 - LearnLoop'
        : '练习 - LearnLoop'
      : route.view === 'history'
        ? '学习记录 - LearnLoop'
        : route.view === 'settings'
          ? '设置 - LearnLoop'
          : '学习工作台 - LearnLoop'
  useEffect(() => {
    document.title = pageTitle
  }, [pageTitle])

  useEffect(() => {
    const prevView = prevRouteViewRef.current
    prevRouteViewRef.current = route.view
    if (prevView === route.view) return
    // Settled reports move focus to their own report heading inside PracticeView.
    if (route.view === 'practice' && route.settled) return
    // Same-view tabs and settings sections manage focus themselves; only top-level view changes move focus here.
    const frame = requestAnimationFrame(() => {
      const heading = document.querySelector<HTMLElement>('.pageTitle, .homeHero h1, .practiceBarTitle h1, main h1')
      if (!heading) return
      if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1')
      heading.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [route])

  const navigateBackOrReplace = useCallback(
    (target: AppRoute) => {
      if (canGoBackTo(target)) {
        window.history.back()
        return
      }
      navigateRoute(target, { replace: true })
    },
    [canGoBackTo, navigateRoute],
  )

  const handleNavigateToPractice = useCallback(
    (runId: string, settled: boolean, opts?: { jumpToPending?: boolean; returnTo?: AppRoute }) => {
      const current = routeRef.current
      if (current.view !== 'practice') {
        practiceReturnRouteRef.current = opts?.returnTo ?? current
      }
      setJumpToPendingRunId(opts?.jumpToPending ? runId : null)
      const isSettlingSameRun = current.view === 'practice' && current.runId === runId && settled
      navigateRoute({ view: 'practice', runId, settled }, { replace: isSettlingSameRun })
    },
    [navigateRoute, routeRef, setJumpToPendingRunId],
  )

  const handleConsumePracticeRestore = useCallback(() => {
    pendingPracticeRestoreRef.current = null
    setPracticeRestoreSnapshot(null)
  }, [])

  const handleReturnToPractice = useCallback(() => {
    const entry = settingsReturnRouteRef.current
    if (!entry) return
    const target = resolveSettingsReturnRoute(entry.route, progressRef.current)
    const snapshot = entry.snapshot ?? {}
    settingsReturnRouteRef.current = null
    if (!target || target.view !== 'practice') return
    pendingPracticeRestoreRef.current = snapshot
    setPracticeRestoreSnapshot(snapshot)
    navigateBackOrReplace(target)
  }, [navigateBackOrReplace, progressRef])

  const handleOpenSettingsFromPractice = useCallback(
    (section?: SettingsSectionId, snapshot?: PracticeReturnSnapshot) => {
      settingsReturnRouteRef.current = { route: routeRef.current, snapshot: snapshot ?? null }
      navigateRoute({ view: 'settings', section: section ?? 'ai' })
    },
    [navigateRoute, routeRef],
  )

  const handleExitPractice = useCallback(() => {
    navigateBackOrReplace(practiceReturnRouteRef.current)
  }, [navigateBackOrReplace])

  const markPristineRunHandled = useCallback((runId: string | null) => {
    handledPristineExitRunRef.current = runId
  }, [])

  const settingsReturnRoute = resolveSettingsReturnRoute(settingsReturnRouteRef.current?.route ?? null, progress)

  return {
    practiceRestoreSnapshot,
    handleConsumePracticeRestore,
    handleNavigateToPractice,
    handleReturnToPractice,
    handleOpenSettingsFromPractice,
    handleExitPractice,
    markPristineRunHandled,
    settingsReturnRoute,
  }
}
