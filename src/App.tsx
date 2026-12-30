import { lazy, Suspense } from 'preact/compat'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { CanonicalQuestionStat, KnowledgePoint, PracticeMode, ResolvedTheme, SyncableProgress } from './types'
import type { ClearProgressOptions } from './lib/merge/clearRecords'
import { createEmptyProgress } from './lib/progressSanitize'
import { buildSyncTargetBinding, isSameSyncTarget } from './lib/storage'
import {
  FOCUS_SUBJECT_CODE,
  collectHiddenSubjectCodesWithRecords,
  resolveFocusSubjectCode,
  resolveNeededSubjectCodes,
  selectVisibleSubjects,
} from './lib/examFocus'
import { resolveSettingsReturnRoute } from './lib/settingsReturnRoute'
import { type AppRoute, type HomeTabId, useHashRoute } from './hooks/useHashRoute'
import type { PracticeReturnSnapshot } from './components/practice/usePracticeUiState'
import { useThemeMode } from './hooks/useThemeMode'
import { useCloudSync } from './hooks/useCloudSync'
import { useHomeRunActions } from './hooks/progress/useHomeRunActions'
import { isPristineActiveRun } from './hooks/progress/activeRunMutations'
import { useStarActions } from './hooks/progress/useStarActions'
import { useProgressPersistence } from './hooks/useProgressPersistence'
import { useSubjectPacks } from './hooks/useSubjectPacks'
import { AppBottomTabBar, AppTopBar, AppUpdateBanner } from './components/AppShellChrome'
import { HomeView } from './components/HomeView'
import type { LectureOpenRequest } from './components/LectureDrawer'
import type { TableDrillSessionState } from './components/TableDrillDrawer'
import { AppToast, PlaintextMigrationDialog, usePlaintextMigrationDialog, useToast } from './components/app/AppOverlays'
import { useAppHydration } from './components/app/useAppHydration'
import { useAppSubjectStats } from './components/app/useAppSubjectStats'
import { useSettingsSyncConfig } from './components/app/useSettingsSyncConfig'
import { useSwLifecycle } from './components/app/useSwLifecycle'
import { RefreshIcon } from './components/Icons'

const PracticeView = lazy(() => import('./components/PracticeView').then((m) => ({ default: m.PracticeView })))
const LectureDrawer = lazy(() => import('./components/LectureDrawer').then((m) => ({ default: m.LectureDrawer })))
const TableDrillDrawer = lazy(() =>
  import('./components/TableDrillDrawer').then((m) => ({ default: m.TableDrillDrawer })),
)
const HistoryView = lazy(() => import('./components/HistoryView').then((m) => ({ default: m.HistoryView })))
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })))

const EMPTY_STATS = new Map<number, CanonicalQuestionStat>()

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

export function App() {
  const [currentSubjectCode, setCurrentSubjectCode] = useState<string>(FOCUS_SUBJECT_CODE)
  const [lectureReq, setLectureReq] = useState<LectureOpenRequest | null>(null)
  const [lectureReturnToDrill, setLectureReturnToDrill] = useState(false)
  const [tableDrillTrigger, setTableDrillTrigger] = useState<HTMLElement | null | undefined>(undefined)
  const [jumpToPendingRunId, setJumpToPendingRunId] = useState<string | null>(null)
  const [progress, setProgress] = useState<SyncableProgress>(createEmptyProgress)
  const [hydrated, setHydrated] = useState(false)
  const [practiceRestoreSnapshot, setPracticeRestoreSnapshot] = useState<PracticeReturnSnapshot | null>(null)

  const { route, routeRef, navigateRoute, canGoBackTo } = useHashRoute()
  const { toast, notify } = useToast()
  const {
    dialog: plaintextMigrationDialog,
    confirmPlaintextMigration,
    resolveDialog: resolvePlaintextMigration,
  } = usePlaintextMigrationDialog()

  const hydratedRef = useRef(hydrated)
  hydratedRef.current = hydrated
  const prevRouteRef = useRef(route)
  const practiceReturnRouteRef = useRef<AppRoute>({ view: 'home' })
  const settingsReturnRouteRef = useRef<SettingsReturnTarget | null>(null)
  const pendingPracticeRestoreRef = useRef<PracticeReturnSnapshot | null>(null)
  const prevScrollViewRef = useRef(route.view)
  const prevViewForSettingsReturnRef = useRef(route.view)
  const tableDrillSessionRef = useRef<TableDrillSessionState | null>(null)
  const handledPristineExitRunRef = useRef<string | null>(null)
  const abandonPristineRunsRef = useRef<(runId: string) => void>(() => {})
  const prevRouteViewRef = useRef(route.view)
  const currentSubjectCodeRef = useRef(currentSubjectCode)
  currentSubjectCodeRef.current = currentSubjectCode
  const progressRef = useRef(progress)
  progressRef.current = progress
  const onSyncConfigChangedRef = useRef<(targetChanged: boolean) => void>(() => {})

  const {
    settings,
    setSettings,
    settingsRef,
    syncCreds,
    setSyncCreds,
    syncCredsRef,
    persistSettingsOnly,
    commitSettings,
    updateSyncConfigBundle,
    updateSyncCreds,
  } = useSettingsSyncConfig({
    hydratedRef,
    onSyncConfigChangedRef,
    notify,
  })

  const { swStatus, swUpdateDismissed, dismissSwUpdate, handleRetrySw, handleApplySwUpdate } = useSwLifecycle({
    notify,
  })

  const reconcileActiveRouteAfterMerge = useCallback(
    (mergedLatest: SyncableProgress, sourceLabel: string) => {
      const currentRoute = routeRef.current
      if (
        currentRoute.view === 'practice' &&
        !currentRoute.settled &&
        !mergedLatest.activeRuns[currentRoute.runId] &&
        mergedLatest.settledRuns[currentRoute.runId]
      ) {
        const next: AppRoute = { view: 'practice', runId: currentRoute.runId, settled: true }
        navigateRoute(next, { replace: true })
        notify(`该练习已在${sourceLabel}交卷，已自动切换为成绩报告`, 'info')
      }
    },
    [navigateRoute, notify, routeRef],
  )

  const handleMissingSyncCredentials = useCallback(() => {
    navigateRoute({ view: 'settings' })
    notify('请在设置中填入 GitHub Token 与至少 8 位加密口令以开启加密云同步', 'info')
  }, [navigateRoute, notify])

  const {
    isOnline,
    syncing,
    syncError,
    hasPendingCloudClear,
    syncConnected,
    syncVisualState,
    syncMeta,
    runSync,
    rotatePassphrase,
    hydratePendingCloudClear,
    registerPendingCloudClear,
    onLocalProgressMutated,
    onExternalProgressReset,
    onSyncConfigChanged,
    onExitPractice,
  } = useCloudSync({
    progressRef,
    settingsRef,
    syncCreds,
    syncCredsRef,
    hydrated,
    persistSettingsOnly,
    setProgress,
    reconcileActiveRouteAfterMerge,
    onMissingCredentials: handleMissingSyncCredentials,
    confirmPlaintextMigration,
    notify,
  })
  onSyncConfigChangedRef.current = onSyncConfigChanged

  const handleExternalProgressReset = useCallback(() => {
    onExternalProgressReset()
    if (routeRef.current.view === 'practice') {
      navigateRoute({ view: 'home' }, { replace: true })
    }
  }, [navigateRoute, onExternalProgressReset, routeRef])

  const handleExternalProgressMerge = useCallback(
    (next: SyncableProgress) => reconcileActiveRouteAfterMerge(next, '其他标签页'),
    [reconcileActiveRouteAfterMerge],
  )

  const handleProgressSaveError = useCallback(
    (error: unknown) => notify(error instanceof Error ? error.message : '本地进度保存失败，请检查存储空间', 'error'),
    [notify],
  )

  const {
    commitProgress,
    sequenceRef: externalSyncSeqRef,
    saveState,
  } = useProgressPersistence({
    progressRef,
    hydratedRef,
    setProgress,
    onMerged: handleExternalProgressMerge,
    onReset: handleExternalProgressReset,
    onLocalMutation: onLocalProgressMutated,
    onSaveError: handleProgressSaveError,
  })

  const routeRunId = route.view === 'practice' ? route.runId : null
  const routeSettled = route.view === 'practice' ? route.settled : null
  useEffect(() => {
    setLectureReq(null)
    setLectureReturnToDrill(false)
  }, [route.view, routeRunId, routeSettled])

  // Trigger exit-practice sync AFTER PracticeView unmounts and flushes debounced note & timer
  useEffect(() => {
    const prev = prevRouteRef.current
    prevRouteRef.current = route
    if (prev.view === 'practice' && !prev.settled && route.view !== 'practice') {
      const run = progressRef.current.activeRuns[prev.runId]
      if (run && isPristineActiveRun(run) && handledPristineExitRunRef.current !== prev.runId) {
        abandonPristineRunsRef.current(prev.runId)
      }
      handledPristineExitRunRef.current = null
      onExitPractice()
    }
  }, [route, onExitPractice])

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

  // Step 1: Hydrate local storage once on initial mount (decoupled from pack reloads)
  useAppHydration({
    externalSyncSeqRef,
    progressRef,
    settingsRef,
    syncCredsRef,
    setProgress,
    setSettings,
    setSyncCreds,
    hydratePendingCloudClear,
    setHydrated,
    notify,
  })

  const hiddenSubjectCodes = useMemo(() => new Set(settings.hiddenSubjectCodes ?? []), [settings.hiddenSubjectCodes])
  const {
    subjects,
    packs,
    packsRef,
    loadingManifest,
    loadingSubjects,
    initError,
    packErrors,
    loadSingleSubject,
    ensureAllSubjectsLoaded,
    handleRetryBootstrap,
    handleRetrySubject,
  } = useSubjectPacks({
    currentSubjectCodeRef,
    setCurrentSubjectCode,
    notify,
    hiddenSubjectCodes,
  })
  const visibleSubjects = useMemo(
    () => selectVisibleSubjects(subjects, hiddenSubjectCodes),
    [subjects, hiddenSubjectCodes],
  )
  const focusedSubjectCode = useMemo(
    () => resolveFocusSubjectCode(subjects, currentSubjectCode, hiddenSubjectCodes),
    [subjects, currentSubjectCode, hiddenSubjectCodes],
  )

  const userSelectedSubjectRef = useRef(false)
  const restoredLastSubjectRef = useRef(false)

  useEffect(() => {
    if (!hydrated || restoredLastSubjectRef.current || userSelectedSubjectRef.current) return
    if (subjects.length === 0) return
    restoredLastSubjectRef.current = true
    const nextCode = resolveFocusSubjectCode(
      subjects,
      settings.lastSubjectCode ?? currentSubjectCodeRef.current,
      hiddenSubjectCodes,
    )
    if (nextCode !== currentSubjectCodeRef.current) {
      currentSubjectCodeRef.current = nextCode
      setCurrentSubjectCode(nextCode)
    }
  }, [hydrated, settings.lastSubjectCode, subjects, hiddenSubjectCodes])

  useEffect(() => {
    if (subjects.length === 0 || focusedSubjectCode === currentSubjectCode) return
    currentSubjectCodeRef.current = focusedSubjectCode
    setCurrentSubjectCode(focusedSubjectCode)
  }, [focusedSubjectCode, currentSubjectCode, subjects.length])

  const handleSelectSubject = useCallback(
    (code: string) => {
      userSelectedSubjectRef.current = true
      setCurrentSubjectCode(code)
      void commitSettings((prev) => (prev.lastSubjectCode === code ? prev : { ...prev, lastSubjectCode: code }))
    },
    [commitSettings],
  )

  const handleApplyResolvedTheme = useCallback(
    (nextTheme: ResolvedTheme) => {
      void commitSettings((prev) => ({
        ...prev,
        theme: nextTheme,
      }))
    },
    [commitSettings],
  )

  const { theme, toggleTheme: handleToggleTheme } = useThemeMode({
    themeSetting: settings.theme,
    fontScale: settings.fontScale,
    onUpdateTheme: handleApplyResolvedTheme,
  })

  const handleHomeTabChange = useCallback(
    (nextTab: HomeTabId) => {
      navigateRoute(nextTab === 'kp' ? { view: 'home' } : { view: 'home', tab: nextTab }, { replace: true })
    },
    [navigateRoute],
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
    [navigateRoute, routeRef],
  )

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
  }, [navigateBackOrReplace])

  const { handleStartRun, handleAbandonRun, handleAbandonRuns } = useHomeRunActions({
    currentSubjectCode,
    packsRef,
    progressRef,
    settingsRef,
    commitProgress,
    setCurrentSubjectCode,
    onNavigateToPractice: handleNavigateToPractice,
    notify,
  })
  abandonPristineRunsRef.current = (runId) => {
    handledPristineExitRunRef.current = runId
    void handleAbandonRuns([runId], { silent: true })
  }
  const { handleToggleStar, handleToggleStarTable } = useStarActions({
    commitProgress,
    notify,
  })

  const handleClearProgress = useCallback(
    async (options: ClearProgressOptions): Promise<void> => {
      const now = Date.now()
      // Load the lazily split clear helpers before persisting any cloud-clear intent:
      // if the chunk fails to load, no pending clear may survive to affect the cloud.
      const { clearProgressRecords, clearProgressRecordsUpTo } = await import('./lib/merge/clearRecords')
      const intent = syncConnected ? await registerPendingCloudClear(options, now) : null
      let changed = false
      commitProgress((prev) => {
        const res = intent
          ? clearProgressRecordsUpTo(prev, options, now, intent)
          : clearProgressRecords(prev, options, now)
        changed = res.changed
        return res.changed ? res.progress : prev
      })
      if (intent) {
        const currentTarget = buildSyncTargetBinding(settingsRef.current)
        if (!currentTarget || !isSameSyncTarget(currentTarget, intent.target)) {
          notify('已清除本机学习记录；待同步清除已保存，切回原同步位置后执行', 'info', 4500)
        } else if (isOnline) {
          await runSync(false)
        } else {
          notify('已清除本机学习记录；当前离线，恢复联网后将自动同步清除云端对应记录', 'info', 4500)
        }
        return
      }
      if (changed) {
        notify('已永久清除本机学习记录', 'success')
      } else {
        notify('当前暂无可清除的学习记录', 'info')
      }
    },
    [commitProgress, isOnline, notify, registerPendingCloudClear, runSync, settingsRef, syncConnected],
  )

  const { statsBySubject } = useAppSubjectStats({
    progress,
    progressRef,
    packs,
  })

  const currentPack = packs[focusedSubjectCode] ?? null
  const currentStats = statsBySubject[focusedSubjectCode] ?? EMPTY_STATS

  const practiceActiveRun =
    route.view === 'practice' &&
    !route.settled &&
    Object.prototype.hasOwnProperty.call(progress.activeRuns, route.runId)
      ? progress.activeRuns[route.runId]
      : undefined
  const practiceSettledRun =
    route.view === 'practice' &&
    route.settled &&
    Object.prototype.hasOwnProperty.call(progress.settledRuns, route.runId)
      ? progress.settledRuns[route.runId]
      : undefined
  const practiceSubjectCode = practiceActiveRun?.subjectCode ?? practiceSettledRun?.subjectCode ?? focusedSubjectCode
  const practicePack = packs[practiceSubjectCode] ?? null
  const practiceStats = statsBySubject[practiceSubjectCode] ?? EMPTY_STATS

  const { activeRuns: progressActiveRuns, settledRuns: progressSettledRuns } = progress
  const hiddenRecordSubjectCodes = useMemo(
    () =>
      collectHiddenSubjectCodesWithRecords(
        { activeRuns: progressActiveRuns, settledRuns: progressSettledRuns },
        hiddenSubjectCodes,
      ),
    [progressActiveRuns, progressSettledRuns, hiddenSubjectCodes],
  )

  // On-demand load when user switches subject or enters Practice/History/Settings before idle preload finishes
  useEffect(() => {
    if (loadingManifest || initError || subjects.length === 0) return
    const neededCodes = resolveNeededSubjectCodes({
      subjects,
      view: route.view,
      focusedSubjectCode,
      practiceSubjectCode,
      hiddenRecordSubjectCodes,
      hiddenSubjectCodes,
    })
    for (const code of neededCodes) {
      if (packs[code] || loadingSubjects[code] || packErrors[code]) continue
      const target = subjects.find((s) => s.code === code)
      if (target) {
        void loadSingleSubject(target)
      }
    }
  }, [
    loadingManifest,
    initError,
    subjects,
    focusedSubjectCode,
    practiceSubjectCode,
    hiddenRecordSubjectCodes,
    hiddenSubjectCodes,
    route.view,
    packs,
    loadingSubjects,
    packErrors,
    loadSingleSubject,
  ])

  function handleChangePracticeMode(mode: PracticeMode) {
    void commitSettings((prev) => ({ ...prev, defaultMode: mode }))
  }

  function handleToggleShuffleQuestions() {
    void commitSettings((prev) => ({ ...prev, shuffleQuestions: !prev.shuffleQuestions }))
  }

  function handleToggleShuffleOptions() {
    void commitSettings((prev) => ({ ...prev, shuffleOptions: !prev.shuffleOptions }))
  }

  function handleToggleAutoAdvanceOnCorrect() {
    void commitSettings((prev) => ({ ...prev, autoAdvanceOnCorrect: !prev.autoAdvanceOnCorrect }))
  }

  function handleToggleInstantCheckSingleChoice() {
    void commitSettings((prev) => ({ ...prev, instantCheckSingleChoice: !prev.instantCheckSingleChoice }))
  }

  useEffect(() => {
    setTableDrillTrigger(undefined)
  }, [route.view, focusedSubjectCode])

  function handleStartLectureKpPractice(subjectCode: string, kp: KnowledgePoint) {
    const targetPack = packsRef.current[subjectCode]
    if (!targetPack) return
    const qs = targetPack.questions.filter((q) => !q.isolated && q.kpIds.includes(kp.id))
    if (qs.length === 0) {
      notify('该讲义考点暂无关联真题', 'info')
      return
    }
    handleStartRun({
      subjectCode,
      title: kp.title,
      subtitle: `${targetPack.subject.shortName} · 讲义专项 · ${qs.length} 题`,
      scopeKind: 'kp',
      questionIds: qs.map((q) => q.id),
    })
  }

  function handleStartLectureQuestionPractice(subjectCode: string, questionId: number) {
    const targetPack = packsRef.current[subjectCode]
    if (!targetPack) return
    const q = targetPack.questions.find((item) => item.id === questionId && !item.isolated)
    if (!q) {
      notify('题库中未找到对应可练习题目', 'info')
      return
    }
    handleStartRun({
      subjectCode,
      title: `讲义原题 · ${q.sourceLabel}`,
      subtitle: `${targetPack.subject.shortName} · 1 题`,
      scopeKind: 'kp',
      questionIds: [q.id],
    })
  }

  const currentSubject = visibleSubjects.find((s) => s.code === focusedSubjectCode)
  const starredTableIds = useMemo(
    () =>
      Object.values(progress.starredTables ?? {})
        .filter((s) => s.starred)
        .map((s) => s.tableId)
        .sort(),
    [progress.starredTables],
  )
  const currentSubjectStarredTableCount = useMemo(
    () => starredTableIds.filter((id) => id.startsWith(`${focusedSubjectCode}:`)).length,
    [starredTableIds, focusedSubjectCode],
  )

  const lectureDrawerNode = lectureReq ? (
    <Suspense fallback={null}>
      <LectureDrawer
        request={lectureReq}
        subject={subjects.find((s) => s.code === lectureReq.subjectCode)}
        pack={packs[lectureReq.subjectCode] ?? null}
        stats={statsBySubject[lectureReq.subjectCode]}
        inPractice={route.view === 'practice'}
        returnLabel={lectureReturnToDrill ? '返回规范表抽查' : undefined}
        onReturnToPrevious={
          lectureReturnToDrill
            ? () => {
                setLectureReq(null)
                setLectureReturnToDrill(false)
                setTableDrillTrigger(null)
              }
            : undefined
        }
        onClose={() => {
          setLectureReq(null)
          setLectureReturnToDrill(false)
        }}
        onStartKpPractice={handleStartLectureKpPractice}
        onStartQuestionPractice={handleStartLectureQuestionPractice}
      />
    </Suspense>
  ) : null

  const tableDrillDrawerNode =
    tableDrillTrigger !== undefined && currentSubject && currentPack ? (
      <Suspense fallback={null}>
        <TableDrillDrawer
          subject={currentSubject}
          pack={currentPack}
          starredTableIds={starredTableIds}
          triggerEl={tableDrillTrigger}
          initialState={tableDrillSessionRef.current}
          onStateChange={(state) => {
            tableDrillSessionRef.current = state
          }}
          onToggleStarTable={handleToggleStarTable}
          onOpenLecture={(req) => {
            setLectureReturnToDrill(true)
            setLectureReq(req)
          }}
          onClose={() => setTableDrillTrigger(undefined)}
        />
      </Suspense>
    ) : null

  const plaintextMigrationDialogNode = (
    <PlaintextMigrationDialog dialog={plaintextMigrationDialog} onResolve={resolvePlaintextMigration} />
  )
  const toastNode = <AppToast toast={toast} />

  const hasRun = Boolean(practiceActiveRun || practiceSettledRun)
  const settingsReturnRoute = resolveSettingsReturnRoute(settingsReturnRouteRef.current?.route ?? null, progress)
  const missingPackMsg = packErrors[practiceSubjectCode] ?? null
  const loadingPracticePack = !hydrated || loadingManifest || Boolean(loadingSubjects[practiceSubjectCode])

  // Practice View renders full-screen without global topbar / bottom tab bar
  if (route.view === 'practice') {
    if ((practiceActiveRun || practiceSettledRun) && practicePack) {
      return (
        <>
          <Suspense
            fallback={
              <main className="pageWrap">
                <div className="emptyState" role="status" aria-live="polite">
                  正在进入练习工作台…
                </div>
              </main>
            }
          >
            <PracticeView
              saveState={saveState}
              pack={practicePack}
              packsRef={packsRef}
              progressRef={progressRef}
              settingsRef={settingsRef}
              activeRun={practiceActiveRun}
              settledRun={practiceSettledRun}
              progress={progress}
              stats={practiceStats}
              theme={theme}
              syncConnected={syncConnected}
              syncing={syncing}
              syncVisualState={syncVisualState}
              isOnline={isOnline}
              autoAdvanceOnCorrect={Boolean(settings.autoAdvanceOnCorrect)}
              instantCheckSingleChoice={Boolean(settings.instantCheckSingleChoice)}
              disableCharacterShortcuts={Boolean(settings.disableCharacterShortcuts)}
              lectureOpen={Boolean(lectureReq)}
              initialJumpToPending={Boolean(practiceSettledRun && jumpToPendingRunId === practiceSettledRun.id)}
              onConsumeInitialJumpToPending={() => setJumpToPendingRunId(null)}
              restoreSnapshot={practiceRestoreSnapshot}
              onConsumeRestoreSnapshot={handleConsumePracticeRestore}
              commitProgress={commitProgress}
              setCurrentSubjectCode={setCurrentSubjectCode}
              onNavigateToPractice={handleNavigateToPractice}
              onToggleAutoAdvance={handleToggleAutoAdvanceOnCorrect}
              onToggleInstantCheckSingleChoice={handleToggleInstantCheckSingleChoice}
              onSyncNow={() => void runSync(false)}
              onToggleTheme={handleToggleTheme}
              onToggleStar={handleToggleStar}
              onStartRun={handleStartRun}
              onAbandonPristineRun={(runId) => {
                handledPristineExitRunRef.current = runId
                handleAbandonRuns([runId], { silent: true })
              }}
              onOpenLecture={(req) => {
                setLectureReturnToDrill(false)
                setLectureReq(req)
              }}
              onOpenSettings={(section, snapshot) => {
                settingsReturnRouteRef.current = { route: routeRef.current, snapshot: snapshot ?? null }
                navigateRoute({ view: 'settings', section: section ?? 'ai' })
              }}
              onExit={() => {
                navigateBackOrReplace(practiceReturnRouteRef.current)
              }}
              onNotify={notify}
            />
          </Suspense>
          {lectureDrawerNode}
          {plaintextMigrationDialogNode}
          {toastNode}
        </>
      )
    }
  }

  return (
    <div className="appShell">
      <AppTopBar
        activeView={route.view}
        hydrated={hydrated}
        theme={theme}
        syncConnected={syncConnected}
        syncing={syncing}
        syncError={syncError}
        syncVisualState={syncVisualState}
        syncMeta={syncMeta}
        onNavigate={(next) => navigateRoute(next)}
        onToggleTheme={handleToggleTheme}
        onSyncNow={() => void runSync(false)}
      />

      <div className="appMainSlot">
        {swStatus.state === 'update_available' && !swUpdateDismissed && (
          <AppUpdateBanner onApply={handleApplySwUpdate} onDismiss={dismissSwUpdate} />
        )}

        {!hydrated ? (
          <main className="pageWrap">
            <div className="emptyState">正在打开你的学习空间…</div>
          </main>
        ) : route.view === 'practice' ? (
          <main className="pageWrap">
            <header className="pageHeader">
              <h1 className="pageTitle">
                {loadingPracticePack ? '正在加载练习…' : hasRun && !practicePack ? '题库加载失败' : '练习记录不可用'}
              </h1>
            </header>
            <div className="emptyState">
              <p>
                {loadingPracticePack
                  ? '正在加载题库数据…'
                  : hasRun && !practicePack
                    ? missingPackMsg || '该练习所属科目题库未能加载，请重试加载题库。'
                    : '该练习记录已失效或已被同步删除：可能本地记录被清理，或云同步在另一台设备上移除了它。'}
              </p>
              <div className="errorStateActions">
                {hasRun && !practicePack && !loadingPracticePack && (
                  <button type="button" className="btn soft" onClick={() => handleRetrySubject(practiceSubjectCode)}>
                    <RefreshIcon size={15} />
                    <span>重新加载题库</span>
                  </button>
                )}
                <button type="button" className="btn primary" onClick={() => navigateRoute({ view: 'home' })}>
                  返回学习主页
                </button>
                <button type="button" className="btn soft" onClick={() => navigateRoute({ view: 'history' })}>
                  查看学习记录
                </button>
              </div>
            </div>
          </main>
        ) : route.view === 'home' && initError ? (
          <main className="pageWrap">
            <div className="emptyState errorStateCard" role="alert">
              <p className="errorStateTitle">离线题库索引加载失败</p>
              <p className="errorStateDetail">{initError}</p>
              <div className="errorStateActions">
                <button type="button" className="btn primary" onClick={handleRetryBootstrap}>
                  <RefreshIcon size={15} />
                  <span>重新加载题库</span>
                </button>
                <button type="button" className="btn soft" onClick={() => navigateRoute({ view: 'settings' })}>
                  前往设置导出本地备份
                </button>
              </div>
            </div>
          </main>
        ) : route.view === 'home' ? (
          <HomeView
            subjects={visibleSubjects}
            currentSubjectCode={focusedSubjectCode}
            onSelectSubject={handleSelectSubject}
            pack={currentPack}
            packs={packs}
            loadingPack={loadingManifest || Boolean(loadingSubjects[focusedSubjectCode])}
            packError={packErrors[focusedSubjectCode] ?? null}
            onRetryLoadPacks={() => handleRetrySubject(focusedSubjectCode)}
            onEnsureAllSubjectsLoaded={ensureAllSubjectsLoaded}
            progress={progress}
            stats={currentStats}
            statsBySubject={statsBySubject}
            practiceMode={settings.defaultMode}
            shuffleQuestions={Boolean(settings.shuffleQuestions)}
            shuffleOptions={Boolean(settings.shuffleOptions)}
            instantCheckSingleChoice={Boolean(settings.instantCheckSingleChoice)}
            onChangePracticeMode={handleChangePracticeMode}
            onToggleShuffleQuestions={handleToggleShuffleQuestions}
            onToggleShuffleOptions={handleToggleShuffleOptions}
            onToggleInstantCheckSingleChoice={handleToggleInstantCheckSingleChoice}
            onToggleStar={handleToggleStar}
            onStartRun={handleStartRun}
            onOpenSettledRun={(runId, jumpToPending) => handleNavigateToPractice(runId, true, { jumpToPending })}
            initialTab={route.tab}
            onTabChange={handleHomeTabChange}
            onOpenLecture={(req) => {
              setLectureReturnToDrill(false)
              setLectureReq(req)
            }}
            onOpenTableDrill={(el) => setTableDrillTrigger(el ?? null)}
            starredTableCount={currentSubjectStarredTableCount}
            onResumeRun={(runId) => handleNavigateToPractice(runId, false)}
            onAbandonRun={handleAbandonRun}
            onAbandonRuns={(runIds) => handleAbandonRuns(runIds)}
            onNotify={notify}
          />
        ) : route.view === 'history' ? (
          <Suspense
            fallback={
              <main className="pageWrap">
                <div className="emptyState">正在加载学习记录…</div>
              </main>
            }
          >
            <HistoryView
              subjects={visibleSubjects}
              hiddenSubjectCodes={settings.hiddenSubjectCodes}
              packs={packs}
              progress={progress}
              statsBySubject={statsBySubject}
              commitProgress={commitProgress}
              onOpenSettledRun={(runId, jumpToPending) => handleNavigateToPractice(runId, true, { jumpToPending })}
              onStartRun={handleStartRun}
              onOpenLecture={(req) => {
                setLectureReturnToDrill(false)
                setLectureReq(req)
              }}
              onGoStudy={() => navigateRoute({ view: 'home' })}
              onNotify={notify}
            />
          </Suspense>
        ) : (
          <Suspense
            fallback={
              <main className="pageWrap">
                <div className="emptyState">正在加载设置…</div>
              </main>
            }
          >
            <SettingsView
              initialSection={route.section}
              onSectionChange={(section) => navigateRoute({ view: 'settings', section }, { replace: true })}
              returnToPracticeLabel={
                settingsReturnRoute?.view === 'practice'
                  ? settingsReturnRoute.settled
                    ? '返回成绩报告'
                    : '返回刚才的练习'
                  : undefined
              }
              onReturnToPractice={settingsReturnRoute?.view === 'practice' ? handleReturnToPractice : undefined}
              settings={settings}
              syncCredentials={syncCreds}
              progress={progress}
              subjects={subjects}
              packs={packs}
              syncing={syncing}
              syncConnected={syncConnected}
              isOnline={isOnline}
              hasPendingCloudClear={hasPendingCloudClear}
              syncVisualState={syncVisualState}
              swStatus={swStatus}
              commitProgress={commitProgress}
              onRetrySw={() => void handleRetrySw()}
              onApplySwUpdate={handleApplySwUpdate}
              onUpdateSettings={commitSettings}
              onUpdateCredentials={updateSyncCreds}
              onUpdateSyncConfig={updateSyncConfigBundle}
              onSyncNow={() => void runSync(false)}
              onRotatePassphrase={rotatePassphrase}
              onClearProgress={handleClearProgress}
              onNotify={notify}
            />
          </Suspense>
        )}
      </div>

      <AppBottomTabBar activeView={route.view} onNavigate={(next) => navigateRoute(next)} />

      {lectureDrawerNode}
      {tableDrillDrawerNode}
      {plaintextMigrationDialogNode}
      {toastNode}
    </div>
  )
}
