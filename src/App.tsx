import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type {
  ActiveRun,
  DraftItem,
  LocalSettings,
  ManifestSubject,
  PackManifest,
  PracticeMode,
  RunScopeKind,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncCredentials,
  SyncVisualState,
  SyncableProgress,
  ThemeMode,
} from './types'
import { isValidSyncPassphrase, normalizeSyncPassphrase } from './lib/crypto'
import { canonicalProgressFingerprint, createEmptyProgress, mergeProgress } from './lib/merge'
import {
  DEFAULT_LOCAL_SETTINGS,
  loadProgress,
  loadSettings,
  loadSyncCredentials,
  requestPersistentStorage,
  saveProgress,
  saveSettings,
  saveSyncCredentials,
  subscribeProgressChanges,
} from './lib/storage'
import { clearPackCache, loadManifest, loadSubjectPack } from './lib/packLoader'
import { buildSubjectStats } from './lib/stats'
import { normalizeOptionIds, scoreQuestion } from './lib/scoring'
import { shuffleWithSeed } from './lib/shuffle'
import { AutoSyncScheduler, getSyncVisualMeta } from './lib/autoSync'
import {
  RemotePlaintextError,
  clearGitHubSyncCache,
  isRetryableSyncError,
  syncWithGitHub,
} from './lib/githubSync'
import {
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

function generateRunId(): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `run_${Date.now().toString(36)}_${rand}`
}

function hasValidSyncCredentials(creds: SyncCredentials): boolean {
  return creds.githubToken.trim().length > 0 && isValidSyncPassphrase(creds.syncPassphrase)
}

export function App() {
  const [subjects, setSubjects] = useState<ManifestSubject[]>([])
  const [currentSubjectCode, setCurrentSubjectCode] = useState<string>('fire_technical')
  const [packs, setPacks] = useState<Record<string, SubjectPack>>({})
  const [loadingManifest, setLoadingManifest] = useState<boolean>(true)
  const [loadingSubjects, setLoadingSubjects] = useState<Record<string, boolean>>({})
  const [initError, setInitError] = useState<string | null>(null)
  const [packErrors, setPackErrors] = useState<Record<string, string>>({})
  const [retryNonce, setRetryNonce] = useState(0)
  const [swStatus, setSwStatus] = useState<SwStatus>(() => getSwStatus())

  const [progress, setProgress] = useState<SyncableProgress>(createEmptyProgress)
  const [settings, setSettings] = useState<LocalSettings>(DEFAULT_LOCAL_SETTINGS)
  // Credentials are persisted solely inside IndexedDB (never written to localStorage)
  const [syncCreds, setSyncCreds] = useState<SyncCredentials>({
    githubToken: '',
    syncPassphrase: '',
  })
  const [hydrated, setHydrated] = useState(false)

  const [route, setRoute] = useState<AppRoute>({ view: 'home' })
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  )
  const [syncing, setSyncing] = useState(false)
  const [syncPending, setSyncPending] = useState(false)
  const [syncError, setSyncError] = useState(false)
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'success' | 'error' } | null>(
    null,
  )

  const toastTimerRef = useRef<number | null>(null)
  const syncingRef = useRef(false)
  const pendingResyncRef = useRef<{ silent: boolean } | null>(null)
  const swTriggeredRef = useRef(false)
  const notifiedSwFailureRef = useRef<string | null>(null)
  const lastSyncedFingerprintRef = useRef<string | null>(null)
  const lastSilentErrorMsgRef = useRef<string | null>(null)
  const startupSyncDoneRef = useRef(false)
  const autoSyncRef = useRef<AutoSyncScheduler | null>(null)
  const routeRef = useRef(route)
  routeRef.current = route
  const currentSubjectCodeRef = useRef(currentSubjectCode)
  currentSubjectCodeRef.current = currentSubjectCode
  const packsRef = useRef(packs)
  packsRef.current = packs
  const loadingSubjectsRef = useRef(loadingSubjects)
  loadingSubjectsRef.current = loadingSubjects
  const progressRef = useRef(progress)
  progressRef.current = progress
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const syncCredsRef = useRef(syncCreds)
  syncCredsRef.current = syncCreds

  const theme: ThemeMode = settings.theme === 'dark' ? 'dark' : 'light'

  // Apply theme to document & PWA status bar
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const metaTheme = document.querySelector('meta[name="theme-color"]')
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0F141F' : '#F6F7FB')
    }
    const appleStatus = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
    if (appleStatus) {
      appleStatus.setAttribute('content', theme === 'dark' ? 'black-translucent' : 'default')
    }
  }, [theme])

  // Sync external progress updates or resets saved by other tabs in the same browser
  useEffect(() => {
    return subscribeProgressChanges((kind) => {
      if (kind === 'reset') {
        const empty = createEmptyProgress()
        progressRef.current = empty
        setProgress(empty)
        lastSyncedFingerprintRef.current = null
        setSyncPending(false)
        setRoute((prev) => (prev.view === 'practice' ? { view: 'home' } : prev))
        return
      }
      void loadProgress()
        .then((external) => {
          const merged = mergeProgress(progressRef.current, external)
          progressRef.current = merged
          setProgress(merged)
        })
        .catch(() => {})
    })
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
    return subscribeSwStatus((next) => {
      setSwStatus(next)
      if (next.state === 'failed' && notifiedSwFailureRef.current !== next.reason) {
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

  const loadSingleSubject = useCallback(
    async (
      subject: ManifestSubject,
      opts?: { silentError?: boolean; isMounted?: () => boolean },
    ): Promise<SubjectPack | null> => {
      const existing = packsRef.current[subject.code]
      if (existing) return existing
      if (loadingSubjectsRef.current[subject.code]) return null

      loadingSubjectsRef.current = { ...loadingSubjectsRef.current, [subject.code]: true }
      setLoadingSubjects(loadingSubjectsRef.current)
      setPackErrors((prev) => {
        if (!(subject.code in prev)) return prev
        const next = { ...prev }
        delete next[subject.code]
        return next
      })

      try {
        const pack = await loadSubjectPack(subject.file, subject)
        if (opts?.isMounted && !opts.isMounted()) return null
        packsRef.current = { ...packsRef.current, [subject.code]: pack }
        setPacks((prev) => ({ ...prev, [subject.code]: pack }))
        return pack
      } catch (err) {
        if (opts?.isMounted && !opts.isMounted()) return null
        const msg =
          err instanceof Error ? err.message : `离线题库（${subject.shortName}）加载失败`
        setPackErrors((prev) => ({ ...prev, [subject.code]: msg }))
        if (!opts?.silentError && currentSubjectCodeRef.current === subject.code) {
          notify(msg, 'error')
        }
        return null
      } finally {
        if (!opts?.isMounted || opts.isMounted()) {
          const next = { ...loadingSubjectsRef.current }
          delete next[subject.code]
          loadingSubjectsRef.current = next
          setLoadingSubjects(next)
        }
      }
    },
    [notify],
  )

  // Step 2: Load manifest & active subject first, coordinate SW precache, then idle-load remaining packs
  useEffect(() => {
    let cancelled = false
    let idleKind: 'idle' | 'timeout' | null = null
    let idleId: number | null = null

    const waitForSwReadyOrFail = async (): Promise<void> => {
      if (!import.meta.env.PROD) return
      if (!swTriggeredRef.current) {
        swTriggeredRef.current = true
        await registerAppServiceWorker()
      }
      const status = getSwStatus()
      if (status.state !== 'registered') return
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
      if (navigator.serviceWorker.controller) return
      await new Promise<void>((resolve) => {
        let done = false
        const sw = navigator.serviceWorker
        const finish = () => {
          if (done) return
          done = true
          window.clearTimeout(timer)
          sw.removeEventListener('controllerchange', onControllerChange)
          unsub()
          resolve()
        }
        const onControllerChange = () => {
          if (sw.controller) finish()
        }
        const timer = window.setTimeout(finish, 4000)
        const unsub = subscribeSwStatus((s) => {
          if (s.state === 'failed' || s.state === 'unsupported') finish()
        })
        sw.addEventListener('controllerchange', onControllerChange)
        sw.ready.then(() => {
          if (sw.controller) finish()
        }, finish)
      })
    }

    const scheduleIdle = (task: () => void) => {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      }
      if (typeof win.requestIdleCallback === 'function') {
        idleKind = 'idle'
        idleId = win.requestIdleCallback(task, { timeout: 2500 })
      } else {
        idleKind = 'timeout'
        idleId = window.setTimeout(task, 1200)
      }
    }

    async function loadPacks() {
      let manifest: PackManifest | null = null
      let primarySubject: ManifestSubject | undefined

      try {
        setInitError(null)
        setPackErrors({})
        setLoadingManifest(true)
        manifest = await loadManifest()
        if (cancelled) return
        setSubjects(manifest.subjects)
        const activeCode = currentSubjectCodeRef.current
        const firstCode = manifest.subjects[0]?.code ?? 'fire_technical'
        const resolvedCode = manifest.subjects.some((s) => s.code === activeCode)
          ? activeCode
          : firstCode
        currentSubjectCodeRef.current = resolvedCode
        setCurrentSubjectCode(resolvedCode)
        primarySubject =
          manifest.subjects.find((s) => s.code === resolvedCode) ?? manifest.subjects[0]
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '题库索引加载失败'
          setInitError(msg)
          setLoadingManifest(false)
          notify(msg, 'error')
        }
        await waitForSwReadyOrFail()
        return
      }

      if (primarySubject) {
        const primaryPromise = loadSingleSubject(primarySubject, { isMounted: () => !cancelled })
        setLoadingManifest(false)
        await primaryPromise
      } else {
        setLoadingManifest(false)
      }

      if (cancelled) return

      // Wait until SW finishes precaching remaining subjects before idle page fetch avoids duplicate download
      await waitForSwReadyOrFail()
      if (cancelled || !manifest) return

      const remaining = manifest.subjects.filter((s) => s.code !== primarySubject?.code)
      if (remaining.length === 0) return

      scheduleIdle(() => {
        if (cancelled) return
        void Promise.all(
          remaining.map((s) =>
            loadSingleSubject(s, { silentError: true, isMounted: () => !cancelled }),
          ),
        )
      })
    }

    void loadPacks()
    return () => {
      cancelled = true
      if (idleId !== null) {
        const win = window as Window & { cancelIdleCallback?: (id: number) => void }
        if (idleKind === 'idle' && typeof win.cancelIdleCallback === 'function') {
          win.cancelIdleCallback(idleId)
        } else {
          window.clearTimeout(idleId)
        }
      }
    }
  }, [retryNonce, notify, loadSingleSubject])

  const handleRetryBootstrap = useCallback(() => {
    clearPackCache()
    packsRef.current = {}
    setPacks({})
    setInitError(null)
    setPackErrors({})
    setLoadingManifest(true)
    setRetryNonce((n) => n + 1)
  }, [])

  const handleRetrySubject = useCallback(
    (subjectCode: string) => {
      const sub = subjects.find((s) => s.code === subjectCode)
      if (!sub) {
        handleRetryBootstrap()
        return
      }
      clearPackCache(sub.file)
      void loadSingleSubject(sub)
    },
    [subjects, handleRetryBootstrap, loadSingleSubject],
  )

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

  const commitProgress = useCallback(
    (
      updater: (prev: SyncableProgress) => SyncableProgress,
      opts?: { urgentSync?: boolean; reason?: 'submit' | 'exit_practice' },
    ) => {
      const next = updater(progressRef.current)
      if (next === progressRef.current) return
      progressRef.current = next
      setProgress(next)
      void saveProgress(next).catch((err) => {
        notify(err instanceof Error ? err.message : '本地进度保存失败，请检查存储空间', 'error')
      })

      const fp = canonicalProgressFingerprint(next)
      if (lastSyncedFingerprintRef.current === null || fp !== lastSyncedFingerprintRef.current) {
        setSyncPending(true)
        autoSyncRef.current?.onLocalProgressChanged(
          opts?.urgentSync ? { urgent: true, reason: opts.reason } : undefined,
        )
      }
    },
    [notify],
  )

  const commitSettings = useCallback(
    async (updater: LocalSettings | ((prev: LocalSettings) => LocalSettings)): Promise<boolean> => {
      const prev = settingsRef.current
      const next = typeof updater === 'function' ? updater(prev) : updater
      settingsRef.current = next
      setSettings(next)
      try {
        await saveSettings(next)
        const targetChanged =
          prev.githubOwner.trim() !== next.githubOwner.trim() ||
          prev.githubRepo.trim() !== next.githubRepo.trim() ||
          prev.githubBranch.trim() !== next.githubBranch.trim() ||
          prev.githubPath.trim() !== next.githubPath.trim()
        if (targetChanged) {
          clearGitHubSyncCache()
          lastSyncedFingerprintRef.current = null
          lastSilentErrorMsgRef.current = null
        }
        if (targetChanged || prev.autoSyncOnSubmit !== next.autoSyncOnSubmit) {
          autoSyncRef.current?.onConfigChanged()
        }
        return true
      } catch (err) {
        settingsRef.current = prev
        setSettings(prev)
        notify(err instanceof Error ? err.message : '本地设置保存失败', 'error')
        return false
      }
    },
    [notify],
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
        clearGitHubSyncCache()
        lastSyncedFingerprintRef.current = null
        lastSilentErrorMsgRef.current = null
        autoSyncRef.current?.onConfigChanged()
        return true
      } catch (err) {
        notify(err instanceof Error ? err.message : '同步密钥保存失败', 'error')
        return false
      }
    },
    [notify],
  )

  const handleToggleTheme = useCallback(() => {
    void commitSettings((prev) => ({
      ...prev,
      theme: prev.theme === 'dark' ? 'light' : 'dark',
    }))
  }, [commitSettings])

  const runSync = useCallback(
    async (silent = false, allowPlaintextMigration = false, chainDepth = 0): Promise<void> => {
      const creds = syncCredsRef.current
      if (!hasValidSyncCredentials(creds)) {
        if (!silent) {
          setRoute({ view: 'settings' })
          notify('请在设置中填入 GitHub Token 与至少 8 位加密口令以开启加密云同步', 'info')
        }
        return
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (!silent) {
          notify('当前处于离线状态，学习进度已安全暂存在本机，恢复联网后将自动加密同步', 'info')
        }
        return
      }
      if (syncingRef.current) {
        pendingResyncRef.current = {
          silent: pendingResyncRef.current ? pendingResyncRef.current.silent && silent : silent,
        }
        return
      }
      if (!silent) {
        lastSilentErrorMsgRef.current = null
      }
      autoSyncRef.current?.onSyncStarted()
      syncingRef.current = true
      setSyncing(true)
      setSyncError(false)
      let shouldRetryWithPlaintext = false
      let syncSucceeded = false
      try {
        const result = await syncWithGitHub(progressRef.current, settingsRef.current, creds, {
          allowPlaintextMigration,
        })
        // Re-merge with latest progressRef to preserve any local edits made while sync was in flight
        const mergedLatest = mergeProgress(progressRef.current, result.progress)
        progressRef.current = mergedLatest
        setProgress(mergedLatest)
        await saveProgress(mergedLatest)
        syncSucceeded = true

        // If an active practice run was settled on another device, transition cleanly to its report
        const currentRoute = routeRef.current
        if (
          currentRoute.view === 'practice' &&
          !currentRoute.settled &&
          !mergedLatest.activeRuns[currentRoute.runId] &&
          mergedLatest.settledRuns[currentRoute.runId]
        ) {
          setRoute((prev) =>
            prev.view === 'practice' &&
            !prev.settled &&
            !mergedLatest.activeRuns[prev.runId] &&
            mergedLatest.settledRuns[prev.runId]
              ? { view: 'practice', runId: prev.runId, settled: true }
              : prev,
          )
          notify('该练习已在其他设备交卷，已自动切换为成绩报告', 'info')
        }

        const remoteFp = canonicalProgressFingerprint(result.progress)
        const latestFp = canonicalProgressFingerprint(mergedLatest)
        lastSyncedFingerprintRef.current = remoteFp
        lastSilentErrorMsgRef.current = null

        const stillDirty = latestFp !== remoteFp
        // If local edits happened while sync was in flight and aren't on remote yet, queue a follow-up push
        if (stillDirty && chainDepth === 0) {
          pendingResyncRef.current = pendingResyncRef.current ?? { silent: true }
        }
        const willChainResync = Boolean(pendingResyncRef.current) && syncSucceeded && chainDepth < 1
        autoSyncRef.current?.onSyncSucceeded({
          pushed: result.pushed,
          stillDirty,
          hasPendingResync: willChainResync,
        })
        setSyncPending(autoSyncRef.current?.isDirty() ?? stillDirty)

        const syncedAt = result.syncedAt
        void commitSettings((prev) => ({ ...prev, lastSyncedAt: syncedAt }))

        if (!silent || result.upgradedFromPlaintext) {
          notify(result.summary, result.upgradedFromPlaintext ? 'info' : 'success')
        }
      } catch (err) {
        if (err instanceof RemotePlaintextError && !silent && !allowPlaintextMigration) {
          shouldRetryWithPlaintext = window.confirm(
            '检测到远端进度文件为未加密明文（可能为历史旧版或外部写入）。是否确认将其合并到本地并立即加密覆写远端？如不确定请取消并检查同步仓库。',
          )
        }
        if (!shouldRetryWithPlaintext) {
          pendingResyncRef.current = null
          autoSyncRef.current?.onSyncFailed({ retryable: isRetryableSyncError(err) })
          setSyncPending(autoSyncRef.current?.isDirty() ?? false)
          setSyncError(true)
          const msg = err instanceof Error ? err.message : '同步失败'
          if (silent) {
            if (lastSilentErrorMsgRef.current !== msg) {
              lastSilentErrorMsgRef.current = msg
              notify(`自动同步未完成（本地已保存）：${msg}`, 'error')
            }
          } else {
            lastSilentErrorMsgRef.current = null
            notify(msg, 'error')
          }
        }
      } finally {
        syncingRef.current = false
        setSyncing(false)
      }
      if (shouldRetryWithPlaintext) {
        await runSync(false, true, chainDepth)
        return
      }
      const queued = pendingResyncRef.current
      if (queued && syncSucceeded && chainDepth < 1) {
        pendingResyncRef.current = null
        await runSync(queued.silent, false, chainDepth + 1)
      } else {
        pendingResyncRef.current = null
      }
    },
    [commitSettings, notify],
  )

  const runSyncRef = useRef<(silent?: boolean) => Promise<void>>(async () => {})
  runSyncRef.current = runSync

  // Full background auto-sync lifecycle: startup pull/push, foreground resume, background flush & online recovery
  useEffect(() => {
    const scheduler = new AutoSyncScheduler({
      isEnabled: () =>
        settingsRef.current.autoSyncOnSubmit && hasValidSyncCredentials(syncCredsRef.current),
      isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
      onTrigger: () => {
        void runSyncRef.current(true)
      },
    })
    autoSyncRef.current = scheduler

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        scheduler.onVisibilityHidden()
      } else if (document.visibilityState === 'visible') {
        scheduler.onVisibilityVisible()
      }
    }
    const onPageHide = () => {
      scheduler.onVisibilityHidden()
    }
    const onOnline = () => {
      setIsOnline(true)
      scheduler.onOnline()
    }
    const onOffline = () => {
      setIsOnline(false)
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      scheduler.dispose()
      if (autoSyncRef.current === scheduler) {
        autoSyncRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (hydrated && !startupSyncDoneRef.current) {
      startupSyncDoneRef.current = true
      autoSyncRef.current?.onStartup()
    }
  }, [hydrated])

  const currentPack = packs[currentSubjectCode] ?? null

  const currentStats = useMemo(
    () => (currentPack ? buildSubjectStats(currentPack, progress) : new Map()),
    [currentPack, progress],
  )

  const practiceActiveRun =
    route.view === 'practice' && !route.settled ? progress.activeRuns[route.runId] : undefined
  const practiceSettledRun =
    route.view === 'practice' && route.settled ? progress.settledRuns[route.runId] : undefined
  const practiceSubjectCode =
    practiceActiveRun?.subjectCode ?? practiceSettledRun?.subjectCode ?? currentSubjectCode
  const practicePack = packs[practiceSubjectCode] ?? null
  const practiceStats = useMemo(
    () => (practicePack ? buildSubjectStats(practicePack, progress) : new Map()),
    [practicePack, progress],
  )

  // On-demand load when user switches subject or enters Practice/History before idle preload finishes
  useEffect(() => {
    if (loadingManifest || initError || subjects.length === 0) return
    const neededCodes = new Set<string>([currentSubjectCode])
    if (route.view === 'practice') {
      neededCodes.add(practiceSubjectCode)
    } else if (route.view === 'history') {
      for (const run of Object.values(progress.settledRuns)) {
        neededCodes.add(run.subjectCode)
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
    progress.settledRuns,
    packs,
    loadingSubjects,
    packErrors,
    loadSingleSubject,
  ])

  function handleStartRun(opts: {
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
    subjectCode?: string
    paperYear?: string
    isFullPaper?: boolean
    shuffleQuestions?: boolean
    shuffleOptions?: boolean
  }) {
    const subjectCode = opts.subjectCode ?? currentSubjectCode
    const now = Date.now()
    const runId = generateRunId()
    const useShuffleQuestions =
      opts.shuffleQuestions ?? Boolean(settingsRef.current.shuffleQuestions)
    const useShuffleOptions = opts.shuffleOptions ?? Boolean(settingsRef.current.shuffleOptions)
    const questionIds =
      useShuffleQuestions && opts.questionIds.length > 1
        ? shuffleWithSeed(opts.questionIds, `q:${runId}`)
        : [...opts.questionIds]

    const newRun: ActiveRun = {
      id: runId,
      subjectCode,
      title: opts.title,
      subtitle: opts.subtitle,
      scopeKind: opts.scopeKind,
      ...(opts.paperYear ? { paperYear: opts.paperYear } : {}),
      ...(opts.isFullPaper !== undefined ? { isFullPaper: opts.isFullPaper } : {}),
      ...(useShuffleQuestions ? { shuffleQuestions: true } : {}),
      ...(useShuffleOptions ? { shuffleOptions: true } : {}),
      mode: settingsRef.current.defaultMode,
      questionIds,
      currentIndex: 0,
      drafts: {},
      createdAt: now,
      updatedAt: now,
    }
    commitProgress((prev) => ({
      ...prev,
      updatedAt: now,
      activeRuns: { ...prev.activeRuns, [runId]: newRun },
    }))
    setCurrentSubjectCode(subjectCode)
    setRoute({ view: 'practice', runId, settled: false })
  }

  function handleUpdateDraft(runId: string, questionId: number, patch: Partial<DraftItem>) {
    const now = Date.now()
    commitProgress((prev) => {
      const existingRun = prev.activeRuns[runId]
      if (!existingRun) return prev
      const oldDraft = existingRun.drafts[questionId] ?? {
        selected: [],
        excluded: [],
        note: '',
        updatedAt: 0,
      }
      const nextDraft: DraftItem = {
        ...oldDraft,
        ...patch,
        noteUpdatedAt: patch.note !== undefined ? now : oldDraft.noteUpdatedAt,
        updatedAt: now,
      }
      const nextNotes = { ...prev.questionNotes }
      if (patch.note !== undefined) {
        const pack = packs[existingRun.subjectCode]
        const q = pack?.questions.find((item) => item.id === questionId)
        const cid = q?.canonicalId ?? questionId
        nextNotes[String(cid)] = { canonicalId: cid, text: patch.note, updatedAt: now }
      }
      return {
        ...prev,
        updatedAt: now,
        questionNotes: nextNotes,
        activeRuns: {
          ...prev.activeRuns,
          [runId]: {
            ...existingRun,
            updatedAt: now,
            drafts: {
              ...existingRun.drafts,
              [questionId]: nextDraft,
            },
          },
        },
      }
    })
  }

  function handleToggleOption(
    runId: string,
    questionId: number,
    questionType: 'single_choice' | 'multiple_choice',
    optionId: string,
  ) {
    const now = Date.now()
    commitProgress((prev) => {
      const existingRun = prev.activeRuns[runId]
      if (!existingRun) return prev
      const oldDraft = existingRun.drafts[questionId] ?? {
        selected: [],
        excluded: [],
        note: '',
        updatedAt: 0,
      }
      if (existingRun.mode === 'study' && oldDraft.revealed) return prev
      const nextExcluded = oldDraft.excluded.filter((id) => id !== optionId)
      const nextSelected =
        questionType === 'single_choice'
          ? oldDraft.selected.includes(optionId)
            ? []
            : [optionId]
          : oldDraft.selected.includes(optionId)
            ? oldDraft.selected.filter((id) => id !== optionId)
            : normalizeOptionIds([...oldDraft.selected, optionId])
      return {
        ...prev,
        updatedAt: now,
        activeRuns: {
          ...prev.activeRuns,
          [runId]: {
            ...existingRun,
            updatedAt: now,
            drafts: {
              ...existingRun.drafts,
              [questionId]: {
                ...oldDraft,
                selected: nextSelected,
                excluded: nextExcluded,
                updatedAt: now,
              },
            },
          },
        },
      }
    })
  }

  function handleToggleExclude(
    runId: string,
    questionId: number,
    optionId: string,
    override?: { restoreSelected: string[]; targetExcluded: boolean },
  ) {
    const now = Date.now()
    commitProgress((prev) => {
      const existingRun = prev.activeRuns[runId]
      if (!existingRun) return prev
      const oldDraft = existingRun.drafts[questionId] ?? {
        selected: [],
        excluded: [],
        note: '',
        updatedAt: 0,
      }
      if (existingRun.mode === 'study' && oldDraft.revealed) return prev

      let nextExcluded: string[]
      let nextSelected: string[]
      if (override) {
        nextExcluded = override.targetExcluded
          ? oldDraft.excluded.includes(optionId)
            ? oldDraft.excluded
            : [...oldDraft.excluded, optionId]
          : oldDraft.excluded.filter((id) => id !== optionId)
        nextSelected = override.targetExcluded
          ? override.restoreSelected.filter((id) => id !== optionId)
          : [...override.restoreSelected]
      } else {
        const alreadyExcluded = oldDraft.excluded.includes(optionId)
        nextExcluded = alreadyExcluded
          ? oldDraft.excluded.filter((id) => id !== optionId)
          : [...oldDraft.excluded, optionId]
        nextSelected = alreadyExcluded
          ? oldDraft.selected
          : oldDraft.selected.filter((id) => id !== optionId)
      }

      return {
        ...prev,
        updatedAt: now,
        activeRuns: {
          ...prev.activeRuns,
          [runId]: {
            ...existingRun,
            updatedAt: now,
            drafts: {
              ...existingRun.drafts,
              [questionId]: {
                ...oldDraft,
                selected: nextSelected,
                excluded: nextExcluded,
                updatedAt: now,
              },
            },
          },
        },
      }
    })
  }

  function handleChangeIndex(runId: string, index: number) {
    const now = Date.now()
    commitProgress((prev) => {
      const existingRun = prev.activeRuns[runId]
      if (!existingRun || existingRun.currentIndex === index) return prev
      return {
        ...prev,
        updatedAt: now,
        activeRuns: {
          ...prev.activeRuns,
          [runId]: { ...existingRun, currentIndex: index, updatedAt: now },
        },
      }
    })
  }

  function handleSubmitRun(runId: string) {
    const active = progressRef.current.activeRuns[runId]
    if (!active) return
    const pack = packs[active.subjectCode]
    if (!pack) return
    const qById = new Map(pack.questions.map((q) => [q.id, q]))
    const now = Date.now()

    let totalScore = 0
    let maxScore = 0
    let correctCount = 0
    let omissionCount = 0
    let wrongCount = 0
    let skippedCount = 0

    const items: SettledItem[] = []
    for (const qid of active.questionIds) {
      const q = qById.get(qid)
      if (!q) continue
      const draft = active.drafts[qid]
      const selected = draft?.selected ?? []
      const res = scoreQuestion(q, selected)
      totalScore += res.earnedScore
      maxScore += res.maxScore
      if (res.outcome === 'correct') correctCount += 1
      else if (res.outcome === 'omission') omissionCount += 1
      else if (res.outcome === 'wrong') wrongCount += 1
      else skippedCount += 1

      const canonicalNoteTs = progressRef.current.questionNotes[String(q.canonicalId)]?.updatedAt
      items.push({
        questionId: q.id,
        canonicalId: q.canonicalId,
        selected: [...selected],
        correctOptionIds: [...q.correctOptionIds],
        ...(q.acceptedAnswerSets ? { acceptedAnswerSets: q.acceptedAnswerSets } : {}),
        outcome: res.outcome,
        earnedScore: res.earnedScore,
        maxScore: res.maxScore,
        note: draft?.note ?? '',
        noteUpdatedAt: draft?.note
          ? (draft.noteUpdatedAt ?? canonicalNoteTs ?? draft.updatedAt ?? now)
          : (draft?.noteUpdatedAt ?? 0),
      })
    }

    if (items.length === 0) {
      notify('未找到有效题目数据，无法交卷', 'error')
      return
    }

    const settled: SettledRun = {
      id: active.id,
      subjectCode: active.subjectCode,
      title: active.title,
      subtitle: active.subtitle,
      scopeKind: active.scopeKind,
      ...(active.paperYear ? { paperYear: active.paperYear } : {}),
      ...(active.isFullPaper !== undefined ? { isFullPaper: active.isFullPaper } : {}),
      ...(active.shuffleQuestions ? { shuffleQuestions: true } : {}),
      ...(active.shuffleOptions ? { shuffleOptions: true } : {}),
      mode: active.mode,
      questionIds: items.map((it) => it.questionId),
      items,
      totalScore,
      maxScore,
      correctCount,
      omissionCount,
      wrongCount,
      skippedCount,
      startedAt: active.createdAt,
      settledAt: now,
      updatedAt: now,
    }

    commitProgress(
      (prev) => {
        const nextActive = { ...prev.activeRuns }
        delete nextActive[runId]
        return {
          ...prev,
          updatedAt: now,
          activeRuns: nextActive,
          settledRuns: { ...prev.settledRuns, [runId]: settled },
        }
      },
      { urgentSync: true, reason: 'submit' },
    )

    setRoute({ view: 'practice', runId, settled: true })
    notify(`交卷完成：${totalScore} / ${maxScore} 分`, 'success')
  }

  function handleUpdateSettledNote(
    runId: string,
    questionId: number,
    canonicalId: number,
    note: string,
  ) {
    const now = Date.now()
    commitProgress((prev) => {
      const existing = prev.settledRuns[runId]
      if (!existing) return prev
      return {
        ...prev,
        updatedAt: now,
        questionNotes: {
          ...prev.questionNotes,
          [String(canonicalId)]: { canonicalId, text: note, updatedAt: now },
        },
        settledRuns: {
          ...prev.settledRuns,
          [runId]: {
            ...existing,
            updatedAt: now,
            items: existing.items.map((it) =>
              it.questionId === questionId ? { ...it, note, noteUpdatedAt: now } : it,
            ),
          },
        },
      }
    })
  }

  function handleAbandonRun(runId: string) {
    const now = Date.now()
    commitProgress((prev) => {
      const nextActive = { ...prev.activeRuns }
      delete nextActive[runId]
      return {
        ...prev,
        updatedAt: now,
        activeRuns: nextActive,
        deletedRunIds: { ...prev.deletedRunIds, [runId]: now },
      }
    })
    notify('已清除该未完成练习', 'info')
  }

  function handleDeleteSettledRun(runId: string) {
    const now = Date.now()
    commitProgress((prev) => {
      const nextSettled = { ...prev.settledRuns }
      delete nextSettled[runId]
      return {
        ...prev,
        updatedAt: now,
        settledRuns: nextSettled,
        deletedRunIds: { ...prev.deletedRunIds, [runId]: now },
      }
    })
    notify('已删除该条练习记录', 'info')
  }

  function handleRetestWrongFromRun(run: SettledRun) {
    const wrongIds = run.items.filter((it) => it.outcome !== 'correct').map((it) => it.questionId)
    if (wrongIds.length === 0) {
      notify('本轮已全部答对', 'info')
      return
    }
    const pack = packs[run.subjectCode]
    if (!pack) {
      notify('该科目题库尚未加载，请先返回学习页重试加载后再重练', 'error')
      return
    }
    handleStartRun({
      subjectCode: run.subjectCode,
      title: `错题重练 · ${run.title}`,
      subtitle: `${pack.subject.shortName} · 共 ${wrongIds.length} 题`,
      scopeKind: 'retest',
      questionIds: wrongIds,
    })
  }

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

  function handleUpdatePromptTemplate(text: string) {
    const now = Date.now()
    commitProgress((prev) => ({
      ...prev,
      updatedAt: now,
      promptTemplate: { text, updatedAt: now },
    }))
  }

  function handleImportProgress(imported: SyncableProgress) {
    commitProgress((prev) => {
      const merged = mergeProgress(prev, imported)
      return { ...merged, updatedAt: Math.max(merged.updatedAt, Date.now()) }
    })
    notify('已合并导入本地进度备份', 'success')
  }

  const syncConnected = hasValidSyncCredentials(syncCreds)
  const syncVisualState: SyncVisualState = !syncConnected
    ? 'disconnected'
    : syncing
      ? 'syncing'
      : !isOnline && syncPending
        ? 'offline_dirty'
        : !isOnline
          ? 'offline'
          : syncError
            ? 'error'
            : syncPending
              ? 'pending'
              : 'synced'
  const syncMeta = getSyncVisualMeta(syncVisualState)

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
            onChangeIndex={handleChangeIndex}
            onSubmitRun={handleSubmitRun}
            onUpdateSettledNote={handleUpdateSettledNote}
            onRetestWrongFromRun={handleRetestWrongFromRun}
            onExit={() => {
              setRoute({ view: 'home' })
              autoSyncRef.current?.onExitPractice()
            }}
            onNotify={notify}
          />
          {toast && (
            <div className={`toast ${toast.tone}`} role="status">
              {toast.msg}
            </div>
          )}
        </>
      )
    }

    const hasRun = Boolean(practiceActiveRun || practiceSettledRun)
    const missingPackMsg = packErrors[practiceSubjectCode] ?? null
    const loadingPracticePack = loadingManifest || Boolean(loadingSubjects[practiceSubjectCode])

    return (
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
              onClick={() => setRoute({ view: 'home' })}
            >
              返回学习主页
            </button>
          </div>
        </div>
      </main>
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
            onClick={() => setRoute({ view: 'home' })}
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
              onClick={() => setRoute({ view: 'home' })}
            >
              <BookOpenIcon size={16} />
              <span>学习</span>
            </button>
            <button
              type="button"
              className={`desktopNavItem${route.view === 'history' ? ' active' : ''}`}
              aria-current={route.view === 'history' ? 'page' : undefined}
              onClick={() => setRoute({ view: 'history' })}
            >
              <ChartBarIcon size={16} />
              <span>记录</span>
            </button>
            <button
              type="button"
              className={`desktopNavItem${route.view === 'settings' ? ' active' : ''}`}
              aria-current={route.view === 'settings' ? 'page' : undefined}
              onClick={() => setRoute({ view: 'settings' })}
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
              onClick={handleToggleTheme}
              title={theme === 'dark' ? '切换为清爽日间模式' : '切换为护眼暗夜模式'}
              aria-label={theme === 'dark' ? '切换为清爽日间模式' : '切换为护眼暗夜模式'}
            >
              {theme === 'dark' ? <SunIcon size={18} /> : <MoonIcon size={18} />}
            </button>

            <button
              type="button"
              className={`iconToolBtn syncIconBtn${syncConnected ? ' connected' : ''}${syncMeta.modifierClass}`}
              disabled={syncing}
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
                onClick={() => setRoute({ view: 'settings' })}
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
          loadingPack={loadingManifest || Boolean(loadingSubjects[currentSubjectCode])}
          packError={packErrors[currentSubjectCode] ?? null}
          onRetryLoadPacks={() => handleRetrySubject(currentSubjectCode)}
          progress={progress}
          stats={currentStats}
          practiceMode={settings.defaultMode}
          shuffleQuestions={Boolean(settings.shuffleQuestions)}
          shuffleOptions={Boolean(settings.shuffleOptions)}
          onChangePracticeMode={handleChangePracticeMode}
          onToggleShuffleQuestions={handleToggleShuffleQuestions}
          onToggleShuffleOptions={handleToggleShuffleOptions}
          onStartRun={handleStartRun}
          onResumeRun={(runId) => setRoute({ view: 'practice', runId, settled: false })}
          onAbandonRun={handleAbandonRun}
          onNotify={notify}
        />
      ) : route.view === 'history' ? (
        <HistoryView
          subjects={subjects}
          packs={packs}
          progress={progress}
          onOpenSettledRun={(runId) => setRoute({ view: 'practice', runId, settled: true })}
          onRetestWrongFromRun={handleRetestWrongFromRun}
          onDeleteRun={handleDeleteSettledRun}
          onNotify={notify}
        />
      ) : (
        <SettingsView
          settings={settings}
          syncCredentials={syncCreds}
          progress={progress}
          syncing={syncing}
          syncVisualState={syncVisualState}
          swStatus={swStatus}
          onRetrySw={() => void handleRetrySw()}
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
          onClick={() => setRoute({ view: 'home' })}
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
          onClick={() => setRoute({ view: 'history' })}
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
          onClick={() => setRoute({ view: 'settings' })}
        >
          <span className="bottomTabIcon">
            <SettingsIcon size={20} />
          </span>
          <span className="bottomTabLabel">设置</span>
        </button>
      </nav>

      {toast && (
        <div className={`toast ${toast.tone}`} role="status">
          {toast.msg}
        </div>
      )}
    </div>
  )
}
