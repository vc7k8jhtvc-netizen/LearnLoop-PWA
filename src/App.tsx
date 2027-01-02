import { lazy, Suspense } from 'preact/compat'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { KnowledgePoint, PracticeMode, ResolvedTheme, SyncableProgress } from './types'
import type { ClearProgressOptions } from './lib/merge/clearRecords'
import { buildSyncTargetBinding, isSameSyncTarget } from './lib/storage'
import { createEmptyProgress, getOwn } from './lib/progressSanitize'
import { FOCUS_SUBJECT_CODE } from './lib/examFocus'
import { MIN_SYNC_PASSPHRASE_LENGTH } from './lib/syncCredentials'
import { type AppRoute, type HomeTabId, useHashRoute } from './hooks/useHashRoute'
import { useThemeMode } from './hooks/useThemeMode'
import { useCloudSync } from './hooks/useCloudSync'
import { useHomeRunActions } from './hooks/progress/useHomeRunActions'
import { useStarActions } from './hooks/progress/useStarActions'
import { useProgressPersistence } from './hooks/useProgressPersistence'
import { AppBottomTabBar, AppTopBar, AppUpdateBanner } from './components/AppShellChrome'
import { HomeView } from './components/HomeView'
import type { LectureOpenRequest } from './components/LectureDrawer'
import type { TableDrillSessionState } from './components/TableDrillDrawer'
import { AppToast, PlaintextMigrationDialog, usePlaintextMigrationDialog, useToast } from './components/app/AppOverlays'
import { useAppHydration } from './components/app/useAppHydration'
import { useAppNavigation } from './components/app/useAppNavigation'
import { useAppPracticeData } from './components/app/useAppPracticeData'
import { useAppSubjectStats } from './components/app/useAppSubjectStats'
import { useSubjectPacks } from './hooks/useSubjectPacks'
import { useAppSubjectFocus } from './components/app/useAppSubjectFocus'
import { useSettingsSyncConfig } from './components/app/useSettingsSyncConfig'
import { useSwLifecycle } from './components/app/useSwLifecycle'
import { RefreshIcon } from './components/Icons'

export { resetWindowScrollToTop } from './components/app/useAppNavigation'

const PracticeView = lazy(() => import('./components/PracticeView').then((m) => ({ default: m.PracticeView })))
const LectureDrawer = lazy(() => import('./components/LectureDrawer').then((m) => ({ default: m.LectureDrawer })))
const TableDrillDrawer = lazy(() =>
  import('./components/TableDrillDrawer').then((m) => ({ default: m.TableDrillDrawer })),
)
const HistoryView = lazy(() => import('./components/HistoryView').then((m) => ({ default: m.HistoryView })))
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })))

export function App() {
  const [currentSubjectCode, setCurrentSubjectCode] = useState<string>(FOCUS_SUBJECT_CODE)
  const [lectureReq, setLectureReq] = useState<LectureOpenRequest | null>(null)
  const [lectureReturnToDrill, setLectureReturnToDrill] = useState(false)
  const [tableDrillTrigger, setTableDrillTrigger] = useState<HTMLElement | null | undefined>(undefined)
  const [jumpToPendingRunId, setJumpToPendingRunId] = useState<string | null>(null)
  const [progress, setProgress] = useState<SyncableProgress>(createEmptyProgress)
  const [hydrated, setHydrated] = useState(false)

  const { route, routeRef, navigateRoute, canGoBackTo } = useHashRoute()
  const { toast, notify } = useToast()
  const {
    dialog: plaintextMigrationDialog,
    confirmPlaintextMigration,
    resolveDialog: resolvePlaintextMigration,
  } = usePlaintextMigrationDialog()

  const hydratedRef = useRef(hydrated)
  hydratedRef.current = hydrated
  const tableDrillSessionRef = useRef<TableDrillSessionState | null>(null)
  const abandonPristineRunsRef = useRef<(runId: string) => void>(() => {})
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
    notify(`请在设置中填入 GitHub Token 与至少 ${MIN_SYNC_PASSPHRASE_LENGTH} 位强加密口令以开启加密云同步`, 'info')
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
    persistRecoveredCredentials: updateSyncCreds,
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

  const {
    practiceRestoreSnapshot,
    handleConsumePracticeRestore,
    handleNavigateToPractice,
    handleReturnToPractice,
    handleOpenSettingsFromPractice,
    handleExitPractice,
    markPristineRunHandled,
    settingsReturnRoute,
  } = useAppNavigation({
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
  })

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
    hydrationReady: hydrated,
  })
  const { visibleSubjects, focusedSubjectCode, handleSelectSubject } = useAppSubjectFocus({
    subjects,
    hiddenSubjectCodes,
    currentSubjectCode,
    currentSubjectCodeRef,
    setCurrentSubjectCode,
    hydrated,
    lastSubjectCode: settings.lastSubjectCode,
    commitSettings,
  })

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
    markPristineRunHandled(runId)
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

  const {
    currentSubject,
    currentPack,
    currentStats,
    practiceActiveRun,
    practiceSettledRun,
    practiceSubjectCode,
    practicePack,
    practiceStats,
  } = useAppPracticeData({
    subjects,
    packs,
    statsBySubject,
    visibleSubjects,
    focusedSubjectCode,
    route,
    progress,
    hiddenSubjectCodes,
    loadingManifest,
    initError,
    loadingSubjects,
    packErrors,
    loadSingleSubject,
  })

  useEffect(() => {
    setTableDrillTrigger(undefined)
  }, [route.view, focusedSubjectCode])

  // Normalize a stale active-URL history entry (for example browser Forward after
  // settling beneath an overlay sentinel) to the canonical settled report URL.
  useEffect(() => {
    if (route.view === 'practice' && !route.settled && practiceSettledRun) {
      navigateRoute({ view: 'practice', runId: route.runId, settled: true }, { replace: true })
    }
  }, [navigateRoute, practiceSettledRun, route])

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

  function handleStartLectureKpPractice(subjectCode: string, kp: KnowledgePoint) {
    const targetPack = getOwn(packsRef.current, subjectCode)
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
    const targetPack = getOwn(packsRef.current, subjectCode)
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
        pack={getOwn(packs, lectureReq.subjectCode) ?? null}
        stats={getOwn(statsBySubject, lectureReq.subjectCode)}
        inPractice={route.view === 'practice'}
        returnLabel={lectureReturnToDrill ? '返回规范表抽查' : undefined}
        onReturnToPrevious={
          lectureReturnToDrill
            ? () => {
                setLectureReq(null)
                setLectureReturnToDrill(false)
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

  const missingPackMsg = packErrors[practiceSubjectCode] ?? null
  const practiceSubjectKnown = subjects.some((subject) => subject.code === practiceSubjectCode)
  const loadingPracticePack =
    !hydrated ||
    loadingManifest ||
    Boolean(loadingSubjects[practiceSubjectCode]) ||
    (hasRun && !practicePack && !missingPackMsg && practiceSubjectKnown)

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
                markPristineRunHandled(runId)
                void handleAbandonRuns([runId], { silent: true })
              }}
              onOpenLecture={(req) => {
                setLectureReturnToDrill(false)
                setLectureReq(req)
              }}
              onOpenSettings={handleOpenSettingsFromPractice}
              onExit={handleExitPractice}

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
