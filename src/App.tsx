import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type {
  CanonicalQuestionStat,
  LocalSettings,
  PracticeMode,
  SyncCredentials,
  SyncableProgress,
  ThemeMode,
} from './types'
import { normalizeSyncPassphrase } from './lib/crypto'
import { canonicalProgressFingerprint, createEmptyProgress, mergeProgress } from './lib/merge'
import {
  DEFAULT_LOCAL_SETTINGS,
  acknowledgeProgressRevision,
  loadProgress,
  loadSettings,
  loadSyncCredentials,
  requestPersistentStorage,
  sanitizeSettingsForStorage,
  saveProgress,
  saveSettings,
  saveSyncCredentials,
  subscribeProgressChanges,
} from './lib/storage'
import { useCloudSync } from './hooks/useCloudSync'
import { useProgressActions } from './hooks/useProgressActions'
import { useReviewRefreshSchedule } from './hooks/useReviewRefreshClock'
import { useSubjectPacks } from './hooks/useSubjectPacks'
import { buildSubjectStats, findNextConsolidationDueAt } from './lib/stats'
import {
  applyServiceWorkerUpdate,
  checkForServiceWorkerUpdate,
  getSwStatus,
  registerAppServiceWorker,
  subscribeSwStatus,
  type SwStatus,
} from './lib/swRegister'
import { HomeView } from './components/HomeView'
import { PracticeView } from './components/PracticeView'
import { HistoryView } from './components/HistoryView'
import { SettingsView } from './components/SettingsView'
import {
  BookOpenIcon,
  BrandLogoIcon,
  ChartBarIcon,
  CloudIcon,
  CloudOffIcon,
  MoonIcon,
  RefreshIcon,
  SettingsIcon,
  SunIcon,
} from './components/Icons'

type AppRoute =
  | { view: 'home' }
  | { view: 'history' }
  | { view: 'settings' }
  | { view: 'practice'; runId: string; settled: boolean }

const EMPTY_STATS = new Map<number, CanonicalQuestionStat>()

function routeToHash(route: AppRoute): string {
  if (route.view === 'history') return '#/history'
  if (route.view === 'settings') return '#/settings'
  if (route.view === 'practice') {
    const idPart = encodeURIComponent(route.runId)
    return route.settled ? `#/practice/${idPart}/settled` : `#/practice/${idPart}`
  }
  return '#/home'
}

function parseHashToRoute(hash: string): AppRoute {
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

export function App() {
  const [currentSubjectCode, setCurrentSubjectCode] = useState<string>('fire_technical')
  const [swStatus, setSwStatus] = useState<SwStatus>(() => getSwStatus())
  const [swUpdateDismissed, setSwUpdateDismissed] = useState(false)

  const [progress, setProgress] = useState<SyncableProgress>(createEmptyProgress)
  const [settings, setSettings] = useState<LocalSettings>(() => ({
    ...DEFAULT_LOCAL_SETTINGS,
    ...(typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
      ? { theme: 'dark' as const }
      : {}),
  }))
  // Credentials are persisted solely inside IndexedDB (never written to localStorage)
  const [syncCreds, setSyncCreds] = useState<SyncCredentials>({
    githubToken: '',
    syncPassphrase: '',
  })
  const [hydrated, setHydrated] = useState(false)

  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window !== 'undefined' ? parseHashToRoute(window.location.hash) : { view: 'home' },
  )
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'success' | 'error' } | null>(
    null,
  )

  const toastTimerRef = useRef<number | null>(null)
  const hydratedRef = useRef(hydrated)
  hydratedRef.current = hydrated
  const notifiedSwFailureRef = useRef<string | null>(null)
  const routeRef = useRef(route)
  routeRef.current = route
  const prevRouteRef = useRef(route)
  const externalSyncSeqRef = useRef(0)
  const lastHashRef = useRef(typeof window !== 'undefined' ? window.location.hash : '')
  const currentSubjectCodeRef = useRef(currentSubjectCode)
  currentSubjectCodeRef.current = currentSubjectCode
  const progressRef = useRef(progress)
  progressRef.current = progress
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const syncCredsRef = useRef(syncCreds)
  syncCredsRef.current = syncCreds

  const theme: ThemeMode = settings.theme === 'dark' ? 'dark' : 'light'

  // Apply theme & reading font scale to document root (and PWA status bar)
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const themeColor = theme === 'dark' ? '#0F141F' : '#f5f7fb'
    document.querySelectorAll('meta[name="theme-color"]').forEach((metaTheme) => {
      metaTheme.setAttribute('content', themeColor)
    })
    const appleStatus = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
    if (appleStatus) {
      appleStatus.setAttribute('content', theme === 'dark' ? 'black-translucent' : 'default')
    }
  }, [theme])

  useEffect(() => {
    document.documentElement.dataset.fontScale = settings.fontScale ?? 'normal'
  }, [settings.fontScale])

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

  const notify = useCallback(
    (msg: string, tone: 'info' | 'success' | 'error' = 'info', durationMs = 3600) => {
      setToast({ msg, tone })
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
      toastTimerRef.current = window.setTimeout(() => setToast(null), durationMs)
    },
    [],
  )

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current)
      }
    }
  }, [])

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
    [navigateRoute, notify],
  )

  const persistSettingsWithSnapshot = useCallback(
    async (
      updater: LocalSettings | ((prev: LocalSettings) => LocalSettings),
    ): Promise<{ ok: boolean; prev: LocalSettings; next: LocalSettings }> => {
      const prev = settingsRef.current
      if (!hydratedRef.current) return { ok: false, prev, next: prev }
      const rawNext = typeof updater === 'function' ? updater(prev) : updater
      const next = sanitizeSettingsForStorage(rawNext)
      settingsRef.current = next
      setSettings(next)
      try {
        await saveSettings(next)
        return { ok: true, prev, next }
      } catch (err) {
        settingsRef.current = prev
        setSettings(prev)
        notify(err instanceof Error ? err.message : '本地设置保存失败', 'error')
        return { ok: false, prev, next: prev }
      }
    },
    [notify],
  )

  const persistSettingsOnly = useCallback(
    async (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)): Promise<boolean> => {
      const { ok } = await persistSettingsWithSnapshot(updater)
      return ok
    },
    [persistSettingsWithSnapshot],
  )

  const handleMissingSyncCredentials = useCallback(() => {
    navigateRoute({ view: 'settings' })
    notify('请在设置中填入 GitHub Token 与至少 8 位加密口令以开启加密云同步', 'info')
  }, [navigateRoute, notify])

  const {
    isOnline,
    syncing,
    syncError,
    syncConnected,
    syncVisualState,
    syncMeta,
    runSync,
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
    notify,
  })

  // Sync external progress updates or resets saved by other tabs in the same browser
  useEffect(() => {
    return subscribeProgressChanges((kind) => {
      if (kind === 'reset') {
        externalSyncSeqRef.current += 1
        const empty = createEmptyProgress()
        progressRef.current = empty
        setProgress(empty)
        onExternalProgressReset()
        if (routeRef.current.view === 'practice') {
          navigateRoute({ view: 'home' }, { replace: true })
        }
        return
      }
      const seq = ++externalSyncSeqRef.current
      void loadProgress()
        .then((external) => {
          if (externalSyncSeqRef.current !== seq) return
          const merged = mergeProgress(progressRef.current, external)
          progressRef.current = merged
          setProgress(merged)
          reconcileActiveRouteAfterMerge(merged, '其他标签页')
          if (canonicalProgressFingerprint(merged) !== canonicalProgressFingerprint(external)) {
            void saveProgress(merged).catch(() => {})
            onLocalProgressMutated(merged)
          }
        })
        .catch(() => {})
    })
  }, [navigateRoute, onExternalProgressReset, onLocalProgressMutated, reconcileActiveRouteAfterMerge])

  // Sync Hash routes (#/home, #/history, #/settings, #/practice/<runId>) with browser back/forward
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

  // Trigger exit-practice sync AFTER PracticeView unmounts and flushes debounced note & timer
  useEffect(() => {
    const prev = prevRouteRef.current
    prevRouteRef.current = route
    if (prev.view === 'practice' && !prev.settled && route.view !== 'practice') {
      onExitPractice()
    }
  }, [route, onExitPractice])

  // Periodically check for Service Worker updates when returning to foreground (e.g. iOS Standalone PWA)
  useEffect(() => {
    if (!import.meta.env.PROD || typeof document === 'undefined') return
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkForServiceWorkerUpdate()
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  useEffect(() => {
    return subscribeSwStatus((next) => {
      setSwStatus(next)
      if (next.state === 'update_available') {
        setSwUpdateDismissed(false)
      } else if (next.state === 'failed' && notifiedSwFailureRef.current !== next.reason) {
        notifiedSwFailureRef.current = next.reason
        notify(
          '离线缓存不可用：当前仍可在线刷题，但断网后无法离线使用（详情见设置）',
          'error',
          6000,
        )
      } else if (next.state === 'registered') {
        notifiedSwFailureRef.current = null
      }
    })
  }, [notify])

  // Step 1: Hydrate local storage once on initial mount (decoupled from pack reloads)
  useEffect(() => {
    requestPersistentStorage()
    let cancelled = false

    async function hydrateLocal() {
      try {
        const storedSettings = await loadSettings()
        const [storedProgress, storedCreds] = await Promise.all([
          loadProgress(),
          loadSyncCredentials(),
        ])
        if (cancelled) return
        progressRef.current = storedProgress
        settingsRef.current = storedSettings
        syncCredsRef.current = storedCreds
        setProgress(storedProgress)
        setSettings(storedSettings)
        setSyncCreds(storedCreds)
        setHydrated(true)
      } catch (err) {
        if (cancelled) return
        setHydrated(true)
        notify(err instanceof Error ? err.message : '读取本地学习记录失败', 'error')
      }
    }

    void hydrateLocal()
    return () => {
      cancelled = true
    }
  }, [notify])

  const {
    subjects,
    packs,
    packsRef,
    loadingManifest,
    loadingSubjects,
    initError,
    packErrors,
    loadSingleSubject,
    handleRetryBootstrap,
    handleRetrySubject,
  } = useSubjectPacks({
    currentSubjectCodeRef,
    setCurrentSubjectCode,
    notify,
  })

  const handleRetrySw = useCallback(async () => {
    if (!import.meta.env.PROD) {
      notify('开发模式下不启用 Service Worker 离线缓存', 'info')
      return
    }
    const status = await registerAppServiceWorker({ force: true })
    setSwStatus(status)
    if (status.state === 'registered') {
      notify('离线缓存已重新启用', 'success')
    }
  }, [notify])

  const handleApplySwUpdate = useCallback(() => {
    if (applyServiceWorkerUpdate()) {
      notify('正在切换至新版本并刷新…', 'info')
    } else {
      window.location.reload()
    }
  }, [notify])

  const commitProgress = useCallback(
    (
      updater: (prev: SyncableProgress) => SyncableProgress,
      opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
    ) => {
      const next = updater(progressRef.current)
      if (next === progressRef.current) return
      progressRef.current = next
      setProgress(next)
      const seqAtSave = externalSyncSeqRef.current
      void saveProgress(next)
        .then((res) => {
          if (res.mergedExternal && res.data && externalSyncSeqRef.current === seqAtSave) {
            const merged = mergeProgress(progressRef.current, res.data)
            progressRef.current = merged
            setProgress(merged)
            reconcileActiveRouteAfterMerge(merged, '其他标签页')
            if (canonicalProgressFingerprint(merged) === canonicalProgressFingerprint(res.data)) {
              acknowledgeProgressRevision(res.revision)
            } else {
              void saveProgress(merged).catch(() => {})
              onLocalProgressMutated(merged)
            }
          }
        })
        .catch((err) => {
          notify(err instanceof Error ? err.message : '本地进度保存失败，请检查存储空间', 'error')
        })
      onLocalProgressMutated(next, opts)
    },
    [notify, onLocalProgressMutated, reconcileActiveRouteAfterMerge],
  )

  const commitSettings = useCallback(
    async (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)): Promise<boolean> => {
      const { ok, prev, next } = await persistSettingsWithSnapshot(updater)
      if (!ok) return false
      const targetChanged =
        prev.githubOwner.trim() !== next.githubOwner.trim() ||
        prev.githubRepo.trim() !== next.githubRepo.trim() ||
        prev.githubBranch.trim() !== next.githubBranch.trim() ||
        prev.githubPath.trim() !== next.githubPath.trim()
      if (targetChanged || prev.autoSyncOnSubmit !== next.autoSyncOnSubmit) {
        onSyncConfigChanged(targetChanged)
      }
      return true
    },
    [onSyncConfigChanged, persistSettingsWithSnapshot],
  )

  const updateSyncCreds = useCallback(
    async (next: SyncCredentials): Promise<boolean> => {
      const clean: SyncCredentials = {
        githubToken: next.githubToken.trim(),
        syncPassphrase: normalizeSyncPassphrase(next.syncPassphrase),
      }
      try {
        await saveSyncCredentials(clean)
        syncCredsRef.current = clean
        setSyncCreds(clean)
        onSyncConfigChanged(true)
        return true
      } catch (err) {
        notify(err instanceof Error ? err.message : '同步密钥保存失败', 'error')
        return false
      }
    },
    [notify, onSyncConfigChanged],
  )

  const handleToggleTheme = useCallback(() => {
    void commitSettings((prev) => ({
      ...prev,
      theme: prev.theme === 'dark' ? 'light' : 'dark',
    }))
  }, [commitSettings])

  const handleNavigateToPractice = useCallback(
    (runId: string, settled: boolean) => {
      const isSettlingSameRun =
        routeRef.current.view === 'practice' && routeRef.current.runId === runId && settled
      navigateRoute({ view: 'practice', runId, settled }, { replace: isSettlingSameRun })
    },
    [navigateRoute],
  )

  const {
    handleStartRun,
    handleUpdateDraft,
    handleToggleOption,
    handleToggleExclude,
    handleToggleFlag,
    handleUpdateRunTimer,
    handleToggleStar,
    handleChangeIndex,
    handleSubmitRun,
    handleUpdateSettledReviewNote,
    handleUpdateMistakeAnnotation,
    handleAbandonRun,
    handleDeleteSettledRun,
    handleRetestWrongFromRun,
    handleUpdatePromptTemplate,
    handleImportProgress,
  } = useProgressActions({
    currentSubjectCode,
    packsRef,
    progressRef,
    settingsRef,
    commitProgress,
    setCurrentSubjectCode,
    onNavigateToPractice: handleNavigateToPractice,
    notify,
  })

  const [statsNowMs, setStatsNowMs] = useState(() => Date.now())
  const refreshStatsNow = useCallback(() => setStatsNowMs(Date.now()), [])

  const statsBySubject = useMemo(() => {
    const result: Record<string, Map<number, CanonicalQuestionStat>> = {}
    const settledSnapshot = { ...progressRef.current, settledRuns: progress.settledRuns }
    for (const [code, pack] of Object.entries(packs)) {
      result[code] = buildSubjectStats(pack, settledSnapshot, statsNowMs)
    }
    return result
  }, [packs, progress.settledRuns, statsNowMs])

  const nextConsolidationDueAt = useMemo(() => {
    let earliest: number | null = null
    for (const subjectStats of Object.values(statsBySubject)) {
      const candidate = findNextConsolidationDueAt(subjectStats, statsNowMs)
      if (candidate !== null && (earliest === null || candidate < earliest)) {
        earliest = candidate
      }
    }
    return earliest
  }, [statsBySubject, statsNowMs])
  useReviewRefreshSchedule(nextConsolidationDueAt, statsNowMs, refreshStatsNow)

  const currentPack = packs[currentSubjectCode] ?? null
  const currentStats = statsBySubject[currentSubjectCode] ?? EMPTY_STATS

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
  const practiceSubjectCode =
    practiceActiveRun?.subjectCode ?? practiceSettledRun?.subjectCode ?? currentSubjectCode
  const practicePack = packs[practiceSubjectCode] ?? null
  const practiceStats = statsBySubject[practiceSubjectCode] ?? EMPTY_STATS

  // On-demand load when user switches subject or enters Practice/History/Settings before idle preload finishes
  useEffect(() => {
    if (loadingManifest || initError || subjects.length === 0) return
    const neededCodes = new Set<string>([currentSubjectCode])
    if (route.view === 'practice') {
      neededCodes.add(practiceSubjectCode)
    } else if (route.view === 'history' || route.view === 'settings') {
      for (const sub of subjects) {
        neededCodes.add(sub.code)
      }
    }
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
    currentSubjectCode,
    practiceSubjectCode,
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

  const toastNode = toast ? (
    <div className={`toast ${toast.tone}`} role={toast.tone === 'error' ? 'alert' : 'status'}>
      {toast.msg}
    </div>
  ) : null

  // Practice View renders full-screen without global topbar / bottom tab bar
  if (route.view === 'practice') {
    if ((practiceActiveRun || practiceSettledRun) && practicePack) {
      return (
        <>
          <PracticeView
            pack={practicePack}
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
            onToggleAutoAdvance={handleToggleAutoAdvanceOnCorrect}
            onSyncNow={() => void runSync(false)}
            onToggleTheme={handleToggleTheme}
            onUpdateDraft={handleUpdateDraft}
            onToggleOption={handleToggleOption}
            onToggleExclude={handleToggleExclude}
            onToggleFlag={handleToggleFlag}
            onUpdateRunTimer={handleUpdateRunTimer}
            onToggleStar={handleToggleStar}
            onChangeIndex={handleChangeIndex}
            onSubmitRun={handleSubmitRun}
            onUpdateSettledReviewNote={handleUpdateSettledReviewNote}
            onUpdateMistakeAnnotation={handleUpdateMistakeAnnotation}
            onRetestWrongFromRun={handleRetestWrongFromRun}
            onStartRun={handleStartRun}
            onExit={() => {
              navigateRoute({ view: 'home' })
            }}
            onNotify={notify}
          />
          {toastNode}
        </>
      )
    }

    const hasRun = Boolean(practiceActiveRun || practiceSettledRun)
    const missingPackMsg = packErrors[practiceSubjectCode] ?? null
    const loadingPracticePack =
      !hydrated || loadingManifest || Boolean(loadingSubjects[practiceSubjectCode])

    return (
      <>
        <main className="pageWrap">
          <div className="emptyState">
            <p>
              {loadingPracticePack
                ? '正在加载题库数据…'
                : hasRun && !practicePack
                  ? missingPackMsg || '该练习所属科目题库未能加载，请重试加载题库。'
                  : '该练习记录已失效或已被同步删除。'}
            </p>
            <div className="errorStateActions">
              {hasRun && !practicePack && !loadingPracticePack && (
                <button
                  type="button"
                  className="btn soft"
                  onClick={() => handleRetrySubject(practiceSubjectCode)}
                >
                  <RefreshIcon size={15} />
                  <span>重新加载题库</span>
                </button>
              )}
              <button
                type="button"
                className="btn primary"
                onClick={() => navigateRoute({ view: 'home' })}
              >
                返回学习主页
              </button>
            </div>
          </div>
        </main>
        {toastNode}
      </>
    )
  }

  return (
    <div className="appShell">
      {/* Top App Bar */}
      <header className="topbar">
        <div className="topbarInner">
          <button
            type="button"
            className="brandBtn"
            onClick={() => navigateRoute({ view: 'home' })}
          >
            <span className="brandMark" aria-hidden="true">
              <BrandLogoIcon size={20} />
            </span>
            <span className="brandText">
              <span className="brandName">LearnLoop</span>
              <span className="brandSub">一消学习空间</span>
            </span>
          </button>

          {/* Desktop Center Navigation */}
          <nav className="desktopNav" aria-label="主导航">
            <button
              type="button"
              className={`desktopNavItem${route.view === 'home' ? ' active' : ''}`}
              aria-current={route.view === 'home' ? 'page' : undefined}
              onClick={() => navigateRoute({ view: 'home' })}
            >
              <BookOpenIcon size={16} />
              <span>学习</span>
            </button>
            <button
              type="button"
              className={`desktopNavItem${route.view === 'history' ? ' active' : ''}`}
              aria-current={route.view === 'history' ? 'page' : undefined}
              onClick={() => navigateRoute({ view: 'history' })}
            >
              <ChartBarIcon size={16} />
              <span>记录</span>
            </button>
            <button
              type="button"
              className={`desktopNavItem${route.view === 'settings' ? ' active' : ''}`}
              aria-current={route.view === 'settings' ? 'page' : undefined}
              onClick={() => navigateRoute({ view: 'settings' })}
            >
              <SettingsIcon size={16} />
              <span>设置</span>
            </button>
          </nav>

          {/* App Utility Actions */}
          <div className="topbarTools">
            <button
              type="button"
              className="iconToolBtn"
              disabled={!hydrated}
              onClick={handleToggleTheme}
              title={theme === 'dark' ? '切换为清爽日间模式' : '切换为护眼暗夜模式'}
              aria-label={theme === 'dark' ? '切换为清爽日间模式' : '切换为护眼暗夜模式'}
            >
              {theme === 'dark' ? <SunIcon size={18} /> : <MoonIcon size={18} />}
            </button>

            <button
              type="button"
              className={`iconToolBtn syncIconBtn${syncConnected ? ' connected' : ''}${syncMeta.modifierClass}`}
              disabled={!hydrated || syncing}
              onClick={() => void runSync(false)}
              title={syncMeta.title}
              aria-label={syncMeta.ariaLabel}
            >
              {syncVisualState === 'syncing' ? (
                <RefreshIcon size={18} className="spin" />
              ) : syncMeta.isOffline ? (
                <CloudOffIcon size={18} />
              ) : (
                <CloudIcon size={18} />
              )}
              {(syncConnected || syncError) && <span className="syncBadgeDot" aria-hidden="true" />}
            </button>
          </div>
        </div>
      </header>

      {swStatus.state === 'update_available' && !swUpdateDismissed && (
        <div className="updateBannerWrap">
          <div className="updateBanner" role="status">
            <div className="updateBannerText">
              <strong>发现新版本</strong>
              <span>已下载最新离线缓存，刷新即可生效</span>
            </div>
            <div className="updateBannerActions">
              <button type="button" className="btn sm primary" onClick={handleApplySwUpdate}>
                立即更新并刷新
              </button>
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => setSwUpdateDismissed(true)}
              >
                稍后
              </button>
            </div>
          </div>
        </div>
      )}

      {!hydrated ? (
        <main className="pageWrap">
          <div className="emptyState">正在打开你的学习空间…</div>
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
              <button
                type="button"
                className="btn soft"
                onClick={() => navigateRoute({ view: 'settings' })}
              >
                前往设置导出本地备份
              </button>
            </div>
          </div>
        </main>
      ) : route.view === 'home' ? (
        <HomeView
          subjects={subjects}
          currentSubjectCode={currentSubjectCode}
          onSelectSubject={setCurrentSubjectCode}
          pack={currentPack}
          packs={packs}
          loadingPack={loadingManifest || Boolean(loadingSubjects[currentSubjectCode])}
          packError={packErrors[currentSubjectCode] ?? null}
          onRetryLoadPacks={() => handleRetrySubject(currentSubjectCode)}
          progress={progress}
          stats={currentStats}
          statsBySubject={statsBySubject}
          practiceMode={settings.defaultMode}
          shuffleQuestions={Boolean(settings.shuffleQuestions)}
          shuffleOptions={Boolean(settings.shuffleOptions)}
          onChangePracticeMode={handleChangePracticeMode}
          onToggleShuffleQuestions={handleToggleShuffleQuestions}
          onToggleShuffleOptions={handleToggleShuffleOptions}
          onToggleStar={handleToggleStar}
          onStartRun={handleStartRun}
          onResumeRun={(runId) => navigateRoute({ view: 'practice', runId, settled: false })}
          onAbandonRun={handleAbandonRun}
          onNotify={notify}
        />
      ) : route.view === 'history' ? (
        <HistoryView
          subjects={subjects}
          packs={packs}
          progress={progress}
          statsBySubject={statsBySubject}
          onOpenSettledRun={(runId) => navigateRoute({ view: 'practice', runId, settled: true })}
          onRetestWrongFromRun={handleRetestWrongFromRun}
          onStartRun={handleStartRun}
          onDeleteRun={handleDeleteSettledRun}
          onNotify={notify}
        />
      ) : (
        <SettingsView
          settings={settings}
          syncCredentials={syncCreds}
          progress={progress}
          subjects={subjects}
          packs={packs}
          syncing={syncing}
          syncVisualState={syncVisualState}
          swStatus={swStatus}
          onRetrySw={() => void handleRetrySw()}
          onApplySwUpdate={handleApplySwUpdate}
          onUpdateSettings={commitSettings}
          onUpdateCredentials={updateSyncCreds}
          onSyncNow={() => void runSync(false)}
          onUpdatePromptTemplate={handleUpdatePromptTemplate}
          onImportProgress={handleImportProgress}
          onNotify={notify}
        />
      )}

      {/* Mobile Native Bottom Tab Bar */}
      <nav className="bottomTabBar" aria-label="底部导航">
        <button
          type="button"
          className={`bottomTabItem${route.view === 'home' ? ' active' : ''}`}
          aria-current={route.view === 'home' ? 'page' : undefined}
          onClick={() => navigateRoute({ view: 'home' })}
        >
          <span className="bottomTabIcon">
            <BookOpenIcon size={20} />
          </span>
          <span className="bottomTabLabel">学习</span>
        </button>
        <button
          type="button"
          className={`bottomTabItem${route.view === 'history' ? ' active' : ''}`}
          aria-current={route.view === 'history' ? 'page' : undefined}
          onClick={() => navigateRoute({ view: 'history' })}
        >
          <span className="bottomTabIcon">
            <ChartBarIcon size={20} />
          </span>
          <span className="bottomTabLabel">记录</span>
        </button>
        <button
          type="button"
          className={`bottomTabItem${route.view === 'settings' ? ' active' : ''}`}
          aria-current={route.view === 'settings' ? 'page' : undefined}
          onClick={() => navigateRoute({ view: 'settings' })}
        >
          <span className="bottomTabIcon">
            <SettingsIcon size={20} />
          </span>
          <span className="bottomTabLabel">设置</span>
        </button>
      </nav>

      {toastNode}
    </div>
  )
}
