import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type {
  ActiveRun,
  DraftItem,
  LocalSettings,
  ManifestSubject,
  PracticeMode,
  RunScopeKind,
  SettledItem,
  SettledRun,
  SubjectPack,
  SyncableProgress,
} from './types'
import { createEmptyProgress, mergeProgress } from './lib/merge'
import {
  DEFAULT_LOCAL_SETTINGS,
  loadProgress,
  loadSettings,
  requestPersistentStorage,
  saveProgress,
  saveSettings,
} from './lib/storage'
import { loadManifest, loadSubjectPack } from './lib/packLoader'
import { buildSubjectStats } from './lib/stats'
import { normalizeOptionIds, scoreQuestion } from './lib/scoring'
import { syncWithGitHub } from './lib/githubSync'
import { HomeView } from './components/HomeView'
import { PracticeView } from './components/PracticeView'
import { HistoryView } from './components/HistoryView'
import { SettingsView } from './components/SettingsView'

type AppRoute =
  | { view: 'home' }
  | { view: 'history' }
  | { view: 'settings' }
  | { view: 'practice'; runId: string; settled: boolean }

function generateRunId(): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `run_${Date.now().toString(36)}_${rand}`
}

export function App() {
  const [subjects, setSubjects] = useState<ManifestSubject[]>([])
  const [currentSubjectCode, setCurrentSubjectCode] = useState<string>('fire_technical')
  const [packs, setPacks] = useState<Record<string, SubjectPack>>({})
  const [loadingPack, setLoadingPack] = useState<boolean>(true)

  const [progress, setProgress] = useState<SyncableProgress>(createEmptyProgress)
  const [settings, setSettings] = useState<LocalSettings>(DEFAULT_LOCAL_SETTINGS)
  const [hydrated, setHydrated] = useState(false)

  const [route, setRoute] = useState<AppRoute>({ view: 'home' })
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState(false)
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'success' | 'error' } | null>(
    null,
  )

  const toastTimerRef = useRef<number | null>(null)
  const progressRef = useRef(progress)
  progressRef.current = progress
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  const notify = useCallback((msg: string, tone: 'info' | 'success' | 'error' = 'info') => {
    setToast({ msg, tone })
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200)
  }, [])

  // Initial bootstrap: load manifest, IndexedDB progress, local settings, and all fire packs
  useEffect(() => {
    requestPersistentStorage()
    let cancelled = false
    async function init() {
      try {
        const [manifest, storedProgress, storedSettings] = await Promise.all([
          loadManifest(),
          loadProgress(),
          loadSettings(),
        ])
        if (cancelled) return
        setSubjects(manifest.subjects)
        setProgress(storedProgress)
        setSettings(storedSettings)
        setHydrated(true)

        const firstCode = manifest.subjects[0]?.code ?? 'fire_technical'
        setCurrentSubjectCode(firstCode)

        // Preload both subject packs (~320KB + ~360KB) so switching and history review work instantly offline
        setLoadingPack(true)
        const loadedEntries = await Promise.all(
          manifest.subjects.map(async (s) => [s.code, await loadSubjectPack(s.file)] as const),
        )
        if (cancelled) return
        const nextPacks: Record<string, SubjectPack> = {}
        for (const [code, pack] of loadedEntries) nextPacks[code] = pack
        setPacks(nextPacks)
        setLoadingPack(false)
      } catch (err) {
        if (!cancelled) {
          setLoadingPack(false)
          notify(err instanceof Error ? err.message : '初始化加载失败', 'error')
        }
      }
    }
    void init()
    return () => {
      cancelled = true
    }
  }, [notify])

  const commitProgress = useCallback((updater: (prev: SyncableProgress) => SyncableProgress) => {
    setProgress((prev) => {
      const next = updater(prev)
      progressRef.current = next
      void saveProgress(next)
      return next
    })
  }, [])

  const commitSettings = useCallback((next: LocalSettings) => {
    setSettings(next)
    settingsRef.current = next
    void saveSettings(next)
  }, [])

  const runSync = useCallback(
    async (silent = false) => {
      const currentSettings = settingsRef.current
      if (!currentSettings.githubToken.trim()) {
        if (!silent) {
          setRoute({ view: 'settings' })
          notify('请先在设置中粘贴 GitHub Token 开启同步', 'info')
        }
        return
      }
      if (syncing) return
      setSyncing(true)
      setSyncError(false)
      try {
        const result = await syncWithGitHub(progressRef.current, currentSettings)
        setProgress(result.progress)
        progressRef.current = result.progress
        await saveProgress(result.progress)

        const nextSettings: LocalSettings = {
          ...settingsRef.current,
          lastSyncedAt: result.syncedAt,
        }
        setSettings(nextSettings)
        settingsRef.current = nextSettings
        await saveSettings(nextSettings)

        if (!silent) notify(result.summary, 'success')
      } catch (err) {
        setSyncError(true)
        const msg = err instanceof Error ? err.message : '同步失败'
        notify(silent ? `自动同步未完成（本地已保存）：${msg}` : msg, 'error')
      } finally {
        setSyncing(false)
      }
    },
    [syncing, notify],
  )

  const currentPack = packs[currentSubjectCode] ?? null

  const currentStats = useMemo(
    () => (currentPack ? buildSubjectStats(currentPack, progress) : new Map()),
    [currentPack, progress],
  )

  function handleStartRun(opts: {
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
    subjectCode?: string
  }) {
    const subjectCode = opts.subjectCode ?? currentSubjectCode
    const now = Date.now()
    const runId = generateRunId()
    const newRun: ActiveRun = {
      id: runId,
      subjectCode,
      title: opts.title,
      subtitle: opts.subtitle,
      scopeKind: opts.scopeKind,
      mode: settings.defaultMode,
      questionIds: opts.questionIds,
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

  function handleToggleExclude(runId: string, questionId: number, optionId: string) {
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
      const alreadyExcluded = oldDraft.excluded.includes(optionId)
      const nextExcluded = alreadyExcluded
        ? oldDraft.excluded.filter((id) => id !== optionId)
        : [...oldDraft.excluded, optionId]
      const nextSelected = alreadyExcluded
        ? oldDraft.selected
        : oldDraft.selected.filter((id) => id !== optionId)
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
        noteUpdatedAt: draft?.note ? draft.updatedAt || now : 0,
      })
    }

    const settled: SettledRun = {
      id: active.id,
      subjectCode: active.subjectCode,
      title: active.title,
      subtitle: active.subtitle,
      scopeKind: active.scopeKind,
      mode: active.mode,
      questionIds: [...active.questionIds],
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

    commitProgress((prev) => {
      const nextActive = { ...prev.activeRuns }
      delete nextActive[runId]
      return {
        ...prev,
        updatedAt: now,
        activeRuns: nextActive,
        settledRuns: { ...prev.settledRuns, [runId]: settled },
      }
    })

    setRoute({ view: 'practice', runId, settled: true })
    notify(`交卷完成：${totalScore} / ${maxScore} 分`, 'success')

    if (settingsRef.current.autoSyncOnSubmit && settingsRef.current.githubToken.trim()) {
      window.setTimeout(() => {
        void runSync(true)
      }, 150)
    }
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
    notify('已放弃该未完成练习', 'info')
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
    handleStartRun({
      subjectCode: run.subjectCode,
      title: `错题重练 · ${run.title}`,
      subtitle: `${pack?.subject.shortName ?? ''} · 共 ${wrongIds.length} 题`,
      scopeKind: 'retest',
      questionIds: wrongIds,
    })
  }

  function handleChangePracticeMode(mode: PracticeMode) {
    commitSettings({ ...settings, defaultMode: mode })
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

  // Practice View renders full-screen without the global topbar
  if (route.view === 'practice') {
    const activeRun = route.settled ? undefined : progress.activeRuns[route.runId]
    const settledRun = route.settled ? progress.settledRuns[route.runId] : undefined
    const targetSubjectCode = activeRun?.subjectCode ?? settledRun?.subjectCode ?? currentSubjectCode
    const targetPack = packs[targetSubjectCode]

    if ((activeRun || settledRun) && targetPack) {
      const targetStats = buildSubjectStats(targetPack, progress)
      return (
        <>
          <PracticeView
            pack={targetPack}
            activeRun={activeRun}
            settledRun={settledRun}
            progress={progress}
            stats={targetStats}
            onUpdateDraft={handleUpdateDraft}
            onToggleOption={handleToggleOption}
            onToggleExclude={handleToggleExclude}
            onChangeIndex={handleChangeIndex}
            onSubmitRun={handleSubmitRun}
            onUpdateSettledNote={handleUpdateSettledNote}
            onRetestWrongFromRun={handleRetestWrongFromRun}
            onExit={() => setRoute({ view: 'home' })}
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
  }

  const syncConnected = Boolean(settings.githubToken.trim())

  return (
    <>
      <header className="topbar">
        <div className="topbarInner">
          <button
            type="button"
            className="brandBtn"
            onClick={() => setRoute({ view: 'home' })}
          >
            <span className="brandMark" aria-hidden="true">
              L
            </span>
            <span className="brandText">
              <span className="brandName">LearnLoop</span>
              <span className="brandSub">一消离线题库</span>
            </span>
          </button>

          <nav className="navTabs" aria-label="主导航">
            <button
              type="button"
              className={`navTab${route.view === 'home' ? ' active' : ''}`}
              onClick={() => setRoute({ view: 'home' })}
            >
              题库
            </button>
            <button
              type="button"
              className={`navTab${route.view === 'history' ? ' active' : ''}`}
              onClick={() => setRoute({ view: 'history' })}
            >
              记录
            </button>
            <button
              type="button"
              className={`navTab${route.view === 'settings' ? ' active' : ''}`}
              onClick={() => setRoute({ view: 'settings' })}
            >
              设置
            </button>
          </nav>

          <button
            type="button"
            className="syncPill"
            disabled={syncing}
            onClick={() => void runSync(false)}
            title={syncConnected ? '点击立即与 GitHub 同步' : '配置 GitHub Token 开启双端同步'}
          >
            <span
              className={`syncDot${syncing ? ' syncing' : syncError ? ' error' : syncConnected ? ' connected' : ''}`}
            />
            <span>{syncing ? '同步中' : syncConnected ? '同步' : '未配同步'}</span>
          </button>
        </div>
      </header>

      {!hydrated ? (
        <main className="pageWrap">
          <div className="emptyState">正在读取本地学习数据…</div>
        </main>
      ) : route.view === 'home' ? (
        <HomeView
          subjects={subjects}
          currentSubjectCode={currentSubjectCode}
          onSelectSubject={setCurrentSubjectCode}
          pack={currentPack}
          loadingPack={loadingPack}
          progress={progress}
          stats={currentStats}
          practiceMode={settings.defaultMode}
          onChangePracticeMode={handleChangePracticeMode}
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
          progress={progress}
          syncing={syncing}
          onSaveSettings={commitSettings}
          onSyncNow={() => void runSync(false)}
          onUpdatePromptTemplate={handleUpdatePromptTemplate}
          onImportProgress={handleImportProgress}
          onNotify={notify}
        />
      )}

      {toast && (
        <div className={`toast ${toast.tone}`} role="status">
          {toast.msg}
        </div>
      )}
    </>
  )
}
