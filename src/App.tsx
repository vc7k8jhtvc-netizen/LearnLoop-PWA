import { lazy, Suspense } from 'preact/compat'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type {
  CanonicalQuestionStat,
  KnowledgePoint,
  LocalSettings,
  PracticeMode,
  SyncCredentials,
  SyncableProgress,
  ResolvedTheme,
} from './types'
import { type ClearProgressOptions, createEmptyProgress, migrateLegacyStarredTables } from './lib/merge'
import {
  DEFAULT_LOCAL_SETTINGS,
  THEME_LOCAL_KEY,
  buildSyncTargetBinding,
  isSameSyncTarget,
  loadCloudClearOperations,
  loadProgress,
  loadSettings,
  loadSyncCredentials,
  requestPersistentStorage,
  sanitizeSettingsForStorage,
  saveProgress,
  saveSettings,
  saveSyncCredentials,
} from './lib/storage'
import { type AppRoute, type HomeTabId, useHashRoute } from './hooks/useHashRoute'
import { useThemeMode } from './hooks/useThemeMode'
import { useCloudSync } from './hooks/useCloudSync'
import { useProgressActions } from './hooks/useProgressActions'
import { useProgressPersistence } from './hooks/useProgressPersistence'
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
import { ActionDialog } from './components/ActionDialog'
import { AppBottomTabBar, AppTopBar, AppUpdateBanner } from './components/AppShellChrome'
import { HomeView } from './components/HomeView'
import type { LectureOpenRequest } from './components/LectureDrawer'
const PracticeView = lazy(() => import('./components/PracticeView').then((m) => ({ default: m.PracticeView })))
const LectureDrawer = lazy(() => import('./components/LectureDrawer').then((m) => ({ default: m.LectureDrawer })))
const TableDrillDrawer = lazy(() =>
  import('./components/TableDrillDrawer').then((m) => ({ default: m.TableDrillDrawer })),
)
const HistoryView = lazy(() => import('./components/HistoryView').then((m) => ({ default: m.HistoryView })))
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })))
import { RefreshIcon } from './components/Icons'

const EMPTY_STATS = new Map<number, CanonicalQuestionStat>()

export function App() {
  const [currentSubjectCode, setCurrentSubjectCode] = useState<string>('fire_technical')
  const [swStatus, setSwStatus] = useState<SwStatus>(() => getSwStatus())
  const [swUpdateDismissed, setSwUpdateDismissed] = useState(false)
  const [lectureReq, setLectureReq] = useState<LectureOpenRequest | null>(null)
  const [tableDrillTrigger, setTableDrillTrigger] = useState<HTMLElement | null | undefined>(undefined)

  const [progress, setProgress] = useState<SyncableProgress>(createEmptyProgress)
  const [settings, setSettings] = useState<LocalSettings>(() => {
    try {
      const savedPref = typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_LOCAL_KEY) : null
      if (savedPref === 'dark' || savedPref === 'light' || savedPref === 'system') {
        return { ...DEFAULT_LOCAL_SETTINGS, theme: savedPref }
      }
    } catch {
      // Ignore storage read errors during initial boot
    }
    return {
      ...DEFAULT_LOCAL_SETTINGS,
      ...(typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
        ? { theme: 'dark' as const }
        : {}),
    }
  })
  const [plaintextMigrationDialog, setPlaintextMigrationDialog] = useState<{
    triggerEl: HTMLElement | null
    resolve: (ok: boolean) => void
  } | null>(null)
  const plaintextMigrationResolverRef = useRef<((ok: boolean) => void) | null>(null)
  // Credentials are persisted solely inside IndexedDB (never written to localStorage)
  const [syncCreds, setSyncCreds] = useState<SyncCredentials>({
    githubToken: '',
    syncPassphrase: '',
  })
  const [hydrated, setHydrated] = useState(false)

  const { route, routeRef, navigateRoute } = useHashRoute()
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'success' | 'error' } | null>(null)

  const toastTimerRef = useRef<number | null>(null)
  const hydratedRef = useRef(hydrated)
  hydratedRef.current = hydrated
  const notifiedSwFailureRef = useRef<string | null>(null)
  const prevRouteRef = useRef(route)
  const currentSubjectCodeRef = useRef(currentSubjectCode)
  currentSubjectCodeRef.current = currentSubjectCode
  const progressRef = useRef(progress)
  progressRef.current = progress
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const syncCredsRef = useRef(syncCreds)
  syncCredsRef.current = syncCreds

  const notify = useCallback((msg: string, tone: 'info' | 'success' | 'error' = 'info', durationMs = 3600) => {
    setToast({ msg, tone })
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), durationMs)
  }, [])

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
    [navigateRoute, notify, routeRef],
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

  const confirmPlaintextMigration = useCallback(() => {
    return new Promise<boolean>((resolve) => {
      plaintextMigrationResolverRef.current?.(false)
      plaintextMigrationResolverRef.current = resolve
      setPlaintextMigrationDialog({
        triggerEl: document.activeElement instanceof HTMLElement ? document.activeElement : null,
        resolve,
      })
    })
  }, [])

  useEffect(() => {
    return () => {
      plaintextMigrationResolverRef.current?.(false)
      plaintextMigrationResolverRef.current = null
    }
  }, [])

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
  }, [route.view, routeRunId, routeSettled])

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
        notify('离线缓存不可用：当前仍可在线刷题，但断网后无法离线使用（详情见设置）', 'error', 6000)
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
        const progressSeq = externalSyncSeqRef.current
        const [storedProgress, storedCreds, storedPendingClear] = await Promise.all([
          loadProgress(),
          loadSyncCredentials(),
          loadCloudClearOperations(),
        ])
        if (cancelled) return
        let initialSettings = storedSettings
        let initialProgress = storedProgress
        if (storedSettings.starredTableIds && storedSettings.starredTableIds.length > 0) {
          const migrated = migrateLegacyStarredTables(storedProgress, storedSettings.starredTableIds)
          let migrationPersisted = true
          if (migrated.migratedCount > 0) {
            try {
              const saved = await saveProgress(migrated.progress)
              if (cancelled) return
              initialProgress = saved.data ?? migrated.progress
            } catch {
              migrationPersisted = false
            }
          }
          if (migrationPersisted) {
            const { starredTableIds: _legacyStarred, ...restSettings } = storedSettings
            const cleanedSettings = sanitizeSettingsForStorage(restSettings)
            try {
              await saveSettings(cleanedSettings)
              if (cancelled) return
              initialSettings = cleanedSettings
            } catch {
              // Keep running even if legacy settings key cleanup fails; it retries safely on next boot.
            }
          }
        }
        if (externalSyncSeqRef.current === progressSeq) {
          progressRef.current = initialProgress
          setProgress(initialProgress)
        }
        settingsRef.current = initialSettings
        syncCredsRef.current = storedCreds
        setSettings(initialSettings)
        setSyncCreds(storedCreds)
        hydratePendingCloudClear(storedPendingClear)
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
  }, [externalSyncSeqRef, hydratePendingCloudClear, notify])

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

  const updateSyncConfigBundle = useCallback(
    async (nextSettings: LocalSettings, nextCreds: SyncCredentials): Promise<boolean> => {
      const prevSettings = settingsRef.current
      const prevCreds = syncCredsRef.current
      const cleanSettings = sanitizeSettingsForStorage(nextSettings)
      const cleanCreds: SyncCredentials = {
        githubToken: nextCreds.githubToken.trim(),
        syncPassphrase: nextCreds.syncPassphrase,
      }
      try {
        await saveSettings(cleanSettings)
        await saveSyncCredentials(cleanCreds)
      } catch (err) {
        await Promise.allSettled([saveSettings(prevSettings), saveSyncCredentials(prevCreds)])
        settingsRef.current = prevSettings
        syncCredsRef.current = prevCreds
        setSettings(prevSettings)
        setSyncCreds(prevCreds)
        onSyncConfigChanged(true)
        notify(
          err instanceof Error
            ? `同步配置保存失败，已回滚原有配置：${err.message}`
            : '同步配置保存失败，已回滚原有配置',
          'error',
        )
        return false
      }
      settingsRef.current = cleanSettings
      syncCredsRef.current = cleanCreds
      setSettings(cleanSettings)
      setSyncCreds(cleanCreds)
      onSyncConfigChanged(true)
      return true
    },
    [notify, onSyncConfigChanged],
  )

  const updateSyncCreds = useCallback(
    async (next: SyncCredentials): Promise<boolean> => {
      const clean: SyncCredentials = {
        githubToken: next.githubToken.trim(),
        syncPassphrase: next.syncPassphrase,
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
    (runId: string, settled: boolean) => {
      const isSettlingSameRun = routeRef.current.view === 'practice' && routeRef.current.runId === runId && settled
      navigateRoute({ view: 'practice', runId, settled }, { replace: isSettlingSameRun })
    },
    [navigateRoute, routeRef],
  )

  const {
    handleStartRun,
    handleUpdateDraft,
    handleToggleOption,
    handleToggleExclude,
    handleToggleFlag,
    handleUpdateRunTimer,
    handleToggleStar,
    handleToggleStarTable,
    handleChangeIndex,
    handleSubmitRun,
    handleChangeTextAnswer,
    handleUpdateSubjectiveGrade,
    handleApplyAiGrades,
    handleUpdateSettledReviewNote,
    handleUpdateMistakeAnnotation,
    handleAbandonRun,
    handleDeleteSettledRun,
    handleRetestWrongFromRun,
    handleUpdatePromptTemplate,
    handleImportProgress,
    handleRestoreHistoryArchive,
    handleClearLearningRecords,
    handleArchiveSettledRuns,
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

  const handleClearProgress = useCallback(
    async (options: ClearProgressOptions): Promise<void> => {
      const now = Date.now()
      // Capture and persist the destination before any local destructive change.
      const intent = syncConnected ? await registerPendingCloudClear(options, now) : null
      const cleared = handleClearLearningRecords(options, now)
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
      if (cleared.changed) {
        notify('已永久清除本机学习记录', 'success')
      } else {
        notify('当前暂无可清除的学习记录', 'info')
      }
    },
    [handleClearLearningRecords, isOnline, notify, registerPendingCloudClear, runSync, syncConnected],
  )

  const [statsNowMs, setStatsNowMs] = useState(() => Date.now())
  const refreshStatsNow = useCallback(() => setStatsNowMs(Date.now()), [])

  useEffect(() => {
    setStatsNowMs(Date.now())
  }, [progress.settledRuns])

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
  const practiceSubjectCode = practiceActiveRun?.subjectCode ?? practiceSettledRun?.subjectCode ?? currentSubjectCode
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

  useEffect(() => {
    setTableDrillTrigger(undefined)
  }, [route.view])

  useEffect(() => {
    setTableDrillTrigger(undefined)
  }, [currentSubjectCode])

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

  const currentSubject = subjects.find((s) => s.code === currentSubjectCode)
  const starredTableIds = useMemo(
    () =>
      Object.values(progress.starredTables ?? {})
        .filter((s) => s.starred)
        .map((s) => s.tableId)
        .sort(),
    [progress.starredTables],
  )
  const currentSubjectStarredTableCount = useMemo(
    () => starredTableIds.filter((id) => id.startsWith(`${currentSubjectCode}:`)).length,
    [starredTableIds, currentSubjectCode],
  )

  const lectureDrawerNode = lectureReq ? (
    <Suspense fallback={null}>
      <LectureDrawer
        request={lectureReq}
        subject={subjects.find((s) => s.code === lectureReq.subjectCode)}
        pack={packs[lectureReq.subjectCode] ?? null}
        stats={statsBySubject[lectureReq.subjectCode]}
        onClose={() => setLectureReq(null)}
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
          onToggleStarTable={handleToggleStarTable}
          onOpenLecture={setLectureReq}
          onClose={() => setTableDrillTrigger(undefined)}
        />
      </Suspense>
    ) : null

  const plaintextMigrationDialogNode = plaintextMigrationDialog ? (
    <ActionDialog
      title="确认加密迁移远端明文"
      description="检测到远端进度文件为未加密明文（可能为历史旧版或外部写入）。是否确认将其合并到本地并立即加密覆写远端？如不确定请取消并检查同步仓库。"
      triggerEl={plaintextMigrationDialog.triggerEl}
      onClose={() => {
        const res = plaintextMigrationDialog.resolve
        plaintextMigrationResolverRef.current = null
        setPlaintextMigrationDialog(null)
        res(false)
      }}
    >
      <div className="actionDialogActions">
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            const res = plaintextMigrationDialog.resolve
            plaintextMigrationResolverRef.current = null
            setPlaintextMigrationDialog(null)
            res(false)
          }}
        >
          取消
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            const res = plaintextMigrationDialog.resolve
            plaintextMigrationResolverRef.current = null
            setPlaintextMigrationDialog(null)
            res(true)
          }}
        >
          合并并加密覆写
        </button>
      </div>
    </ActionDialog>
  ) : null

  const toastNode = (
    <>
      <div className="srOnly" role="status" aria-live="polite" aria-atomic="true">
        {toast && toast.tone !== 'error' ? toast.msg : ''}
      </div>
      <div className="srOnly" role="alert" aria-live="assertive" aria-atomic="true">
        {toast && toast.tone === 'error' ? toast.msg : ''}
      </div>
      {toast && (
        <div className={`toast ${toast.tone}`} aria-hidden="true">
          {toast.msg}
        </div>
      )}
    </>
  )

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
              disableCharacterShortcuts={Boolean(settings.disableCharacterShortcuts)}
              lectureOpen={Boolean(lectureReq)}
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
              onChangeTextAnswer={handleChangeTextAnswer}
              onUpdateSubjectiveGrade={handleUpdateSubjectiveGrade}
              onApplyAiGrades={handleApplyAiGrades}
              onUpdateSettledReviewNote={handleUpdateSettledReviewNote}
              onUpdateMistakeAnnotation={handleUpdateMistakeAnnotation}
              onRetestWrongFromRun={handleRetestWrongFromRun}
              onStartRun={handleStartRun}
              onOpenLecture={setLectureReq}
              onExit={() => {
                navigateRoute({ view: 'home' })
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

    const hasRun = Boolean(practiceActiveRun || practiceSettledRun)
    const missingPackMsg = packErrors[practiceSubjectCode] ?? null
    const loadingPracticePack = !hydrated || loadingManifest || Boolean(loadingSubjects[practiceSubjectCode])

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
                <button type="button" className="btn soft" onClick={() => handleRetrySubject(practiceSubjectCode)}>
                  <RefreshIcon size={15} />
                  <span>重新加载题库</span>
                </button>
              )}
              <button type="button" className="btn primary" onClick={() => navigateRoute({ view: 'home' })}>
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
          <AppUpdateBanner onApply={handleApplySwUpdate} onDismiss={() => setSwUpdateDismissed(true)} />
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
                <button type="button" className="btn soft" onClick={() => navigateRoute({ view: 'settings' })}>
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
            initialTab={route.tab}
            onTabChange={handleHomeTabChange}
            onOpenLecture={setLectureReq}
            onOpenTableDrill={(el) => setTableDrillTrigger(el ?? null)}
            starredTableCount={currentSubjectStarredTableCount}
            onResumeRun={(runId) => navigateRoute({ view: 'practice', runId, settled: false })}
            onAbandonRun={handleAbandonRun}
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
              subjects={subjects}
              packs={packs}
              progress={progress}
              statsBySubject={statsBySubject}
              onOpenSettledRun={(runId) => navigateRoute({ view: 'practice', runId, settled: true })}
              onRetestWrongFromRun={handleRetestWrongFromRun}
              onStartRun={handleStartRun}
              onOpenLecture={setLectureReq}
              onGoStudy={() => navigateRoute({ view: 'home' })}
              onDeleteRun={handleDeleteSettledRun}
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
              onRetrySw={() => void handleRetrySw()}
              onApplySwUpdate={handleApplySwUpdate}
              onUpdateSettings={commitSettings}
              onUpdateCredentials={updateSyncCreds}
              onUpdateSyncConfig={updateSyncConfigBundle}
              onSyncNow={() => void runSync(false)}
              onRotatePassphrase={rotatePassphrase}
              onUpdatePromptTemplate={handleUpdatePromptTemplate}
              onImportProgress={handleImportProgress}
              onRestoreHistoryArchive={handleRestoreHistoryArchive}
              onClearProgress={handleClearProgress}
              onArchiveSettledRuns={handleArchiveSettledRuns}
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
