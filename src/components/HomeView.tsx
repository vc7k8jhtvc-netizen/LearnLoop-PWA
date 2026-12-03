import { useCallback, useMemo, useRef, useState } from 'preact/hooks'
import type {
  CanonicalQuestionStat,
  KnowledgePointAdaptiveStat,
  ManifestSubject,
  MistakeAnnotation,
  PracticeMode,
  Question,
  RunScopeKind,
  SubjectPack,
  SyncableProgress,
} from '../types'
import {
  buildMockExamQuestions,
  buildYearSummaries,
} from '../lib/stats'
import {
  buildKnowledgePointAdaptiveStats,
  findNextAdaptiveRefreshAt,
  selectAdaptiveReviewQuestions,
  type AdaptiveReviewSelection,
} from '../lib/adaptive'
import { buildCanonicalMistakeAnnotations } from '../lib/mistakeAnnotations'
import { useReviewRefreshSchedule } from '../hooks/useReviewRefreshClock'
import {
  buildReviewPrompt,
  copyTextToClipboard,
  formatSingleQuestionBlock,
  sliceReviewBatch,
} from '../lib/prompt'
import { scoreQuestion } from '../lib/scoring'
import type { LectureOpenRequest } from './LectureDrawer'
import { AnnualPapersTab } from './home/AnnualPapersTab'
import { FullTextSearchTab, type CrossSubjectSearchHit } from './home/FullTextSearchTab'
import { KnowledgePointsTab } from './home/KnowledgePointsTab'
import { LearningHeroCard, ResumeRunCard } from './home/LearningHeroCard'
import { WrongBankTab, type BankFilterMode } from './home/WrongBankTab'
import {
  BookOpenIcon,
  ChevronDownIcon,
  EditNoteIcon,
  LayersIcon,
  RefreshIcon,
  SearchIcon,
} from './Icons'

type HomeTab = 'annual' | 'kp' | 'bank' | 'search'
const SCOPE_TABS: readonly HomeTab[] = ['annual', 'kp', 'bank', 'search']
const EMPTY_ADAPTIVE_REVIEW: AdaptiveReviewSelection = {
  questions: [],
  weakQuestionCount: 0,
  dueQuestionCount: 0,
  coverageQuestionCount: 0,
  maintenanceQuestionCount: 0,
  weakKpCount: 0,
  dueKpCount: 0,
  coverageKpCount: 0,
  insufficientData: true,
  shortfall: 0,
}

interface Props {
  subjects: ManifestSubject[]
  currentSubjectCode: string
  onSelectSubject: (code: string) => void
  pack: SubjectPack | null
  packs?: Record<string, SubjectPack>
  loadingPack: boolean
  packError?: string | null
  onRetryLoadPacks?: () => void
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  statsBySubject?: Record<string, Map<number, CanonicalQuestionStat>>
  practiceMode: PracticeMode
  shuffleQuestions: boolean
  shuffleOptions: boolean
  onChangePracticeMode: (mode: PracticeMode) => void
  onToggleShuffleQuestions: () => void
  onToggleShuffleOptions: () => void
  onToggleStar?: (canonicalId: number) => void
  onStartRun: (opts: {
    subjectCode?: string
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
    paperYear?: string
    isFullPaper?: boolean
    timerLimitSec?: number
  }) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function HomeView({
  subjects,
  currentSubjectCode,
  onSelectSubject,
  pack,
  packs,
  loadingPack,
  packError,
  onRetryLoadPacks,
  progress,
  stats,
  statsBySubject,
  practiceMode,
  shuffleQuestions,
  shuffleOptions,
  onChangePracticeMode,
  onToggleShuffleQuestions,
  onToggleShuffleOptions,
  onToggleStar,
  onStartRun,
  onOpenLecture,
  onResumeRun,
  onAbandonRun,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<HomeTab>('annual')
  const [kpSelectionCount, setKpSelectionCount] = useState(0)
  const [bankFilter, setBankFilter] = useState<BankFilterMode>('current_wrong')
  const [extraRunsOpen, setExtraRunsOpen] = useState(false)
  const [adaptiveNowMs, setAdaptiveNowMs] = useState(() => Date.now())
  const refreshAdaptiveNow = useCallback(() => setAdaptiveNowMs(Date.now()), [])
  const subjectTabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const scopeTabRefs = useRef<Partial<Record<HomeTab, HTMLButtonElement | null>>>({})

  const activeRuns = useMemo(() => {
    return Object.values(progress.activeRuns)
      .filter((r) => r.subjectCode === currentSubjectCode)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [progress.activeRuns, currentSubjectCode])

  const eligibleQuestions = useMemo(
    () => (pack ? pack.questions.filter((q) => !q.isolated) : []),
    [pack],
  )

  const subjectOverview = useMemo(() => {
    let answered = 0
    let correctLatest = 0
    let wrongLatest = 0
    for (const q of eligibleQuestions) {
      const st = stats.get(q.canonicalId)
      if (st && st.attemptCount > 0) {
        answered += 1
        if (st.latestOutcome === 'correct') correctLatest += 1
        else if (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission') wrongLatest += 1
      }
    }
    const accuracy = answered > 0 ? Math.round((correctLatest / answered) * 100) : 0
    return {
      total: eligibleQuestions.length,
      answered,
      correctLatest,
      wrongLatest,
      accuracy,
      pct: eligibleQuestions.length > 0 ? Math.round((answered / eligibleQuestions.length) * 100) : 0,
    }
  }, [eligibleQuestions, stats])

  const adaptiveStats = useMemo(
    () =>
      pack
        ? buildKnowledgePointAdaptiveStats(pack, progress, adaptiveNowMs)
        : new Map<number, KnowledgePointAdaptiveStat>(),
    [pack, progress, adaptiveNowMs],
  )

  const adaptiveReview = useMemo(
    () =>
      pack
        ? selectAdaptiveReviewQuestions(pack, progress, eligibleQuestions, {
            limit: 15,
            nowMs: adaptiveNowMs,
            stats: adaptiveStats,
          })
        : EMPTY_ADAPTIVE_REVIEW,
    [pack, progress, eligibleQuestions, adaptiveStats, adaptiveNowMs],
  )

  const nextAdaptiveRefreshAt = useMemo(
    () => findNextAdaptiveRefreshAt(adaptiveStats, adaptiveNowMs),
    [adaptiveStats, adaptiveNowMs],
  )
  useReviewRefreshSchedule(nextAdaptiveRefreshAt, adaptiveNowMs, refreshAdaptiveNow)

  const yearSummaries = useMemo(
    () => (pack ? buildYearSummaries(pack, progress, stats) : []),
    [pack, progress, stats],
  )

  const bankCounts = useMemo(() => {
    let currentWrong = 0
    let dueReview = 0
    let allWrong = 0
    let wrongOnly = 0
    let omissionOnly = 0
    let withNotes = 0
    let starred = 0
    for (const q of eligibleQuestions) {
      const st = stats.get(q.canonicalId)
      const note = progress.questionNotes[String(q.canonicalId)]?.text?.trim()
      const isStarred = Boolean(progress.starredQuestions?.[String(q.canonicalId)]?.starred)
      if (st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission')) {
        currentWrong += 1
      }
      if (
        st &&
        (st.reviewStage === 'wrong' ||
          (st.reviewStage === 'consolidating' && st.isDueForReview))
      ) {
        dueReview += 1
      }
      if (st && (st.hasWrong || st.hasOmission)) allWrong += 1
      if (st && st.hasWrong) wrongOnly += 1
      if (st && st.hasOmission) omissionOnly += 1
      if (note) withNotes += 1
      if (isStarred) starred += 1
    }
    return { currentWrong, dueReview, allWrong, wrongOnly, omissionOnly, withNotes, starred }
  }, [eligibleQuestions, stats, progress.questionNotes, progress.starredQuestions])

  function handleSelectTab(nextTab: HomeTab) {
    if (nextTab !== 'kp') setKpSelectionCount(0)
    setTab(nextTab)
  }

  function handleSubjectSwitch(code: string) {
    setKpSelectionCount(0)
    setExtraRunsOpen(false)
    onSelectSubject(code)
  }

  function handleSubjectTabKeyDown(e: KeyboardEvent, idx: number) {
    if (subjects.length <= 1) return
    let nextIdx: number | null = null
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % subjects.length
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + subjects.length) % subjects.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = subjects.length - 1
    if (nextIdx === null) return
    e.preventDefault()
    const nextCode = subjects[nextIdx].code
    handleSubjectSwitch(nextCode)
    subjectTabRefs.current[nextCode]?.focus()
  }

  function handleScopeTabKeyDown(e: KeyboardEvent, idx: number) {
    let nextIdx: number | null = null
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % SCOPE_TABS.length
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + SCOPE_TABS.length) % SCOPE_TABS.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = SCOPE_TABS.length - 1
    if (nextIdx === null) return
    e.preventDefault()
    const nextTab = SCOPE_TABS[nextIdx]
    handleSelectTab(nextTab)
    scopeTabRefs.current[nextTab]?.focus()
  }

  function startAnnualPaper(year: string, mode: 'all' | 'multi' | 'unseen' | 'wrong' = 'all') {
    if (!pack) return
    const qs = eligibleQuestions.filter((q) => {
      if (q.year !== year) return false
      if (mode === 'multi') return q.type === 'multiple_choice'
      if (mode === 'unseen') {
        const st = stats.get(q.canonicalId)
        return !st || st.attemptCount === 0
      }
      if (mode === 'wrong') {
        const st = stats.get(q.canonicalId)
        return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      }
      return true
    })
    if (qs.length === 0) {
      onNotify('该范围暂无可练习题目', 'error')
      return
    }
    const titleMap = {
      all: `${year}年真题整卷`,
      multi: `${year}年真题 · 多选题`,
      unseen: `${year}年真题 · 未做题`,
      wrong: `${year}年真题 · 错题`,
    }
    onStartRun({
      title: titleMap[mode],
      subtitle: `${pack.subject.shortName} · 共 ${qs.length} 题`,
      scopeKind: mode === 'wrong' ? 'wrong' : 'annual',
      paperYear: year,
      isFullPaper: mode === 'all',
      questionIds: qs.map((q) => q.id),
    })
  }

  function startMockExam(strategy: 'balanced' | 'weak_first') {
    if (!pack) return
    const picked = buildMockExamQuestions(eligibleQuestions, stats, {
      strategy,
      seed: `${pack.subject.code}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
    })
    if (picked.length === 0) {
      onNotify('暂无足够题目组成仿真模考', 'error')
      return
    }
    const singleCount = picked.filter((q) => q.type === 'single_choice').length
    const multiCount = picked.filter((q) => q.type === 'multiple_choice').length
    const strategyLabel = strategy === 'weak_first' ? '薄弱优先' : '均衡随机'
    onStartRun({
      subjectCode: pack.subject.code,
      title: `跨年仿真模考 · ${strategyLabel}`,
      subtitle: `${pack.subject.shortName} · ${singleCount}单+${multiCount}多`,
      scopeKind: 'mock',
      timerLimitSec: 9000,
      questionIds: picked.map((q) => q.id),
    })
  }

  function startQuickSmartPractice() {
    if (!pack) return
    if (adaptiveReview.questions.length > 0) {
      onStartRun({
        title: `知识点自适应复习（${adaptiveReview.questions.length} 题）`,
        subtitle: `${pack.subject.shortName} · 薄弱 / 到期 / 交错知识点`,
        scopeKind: 'adaptive',
        questionIds: adaptiveReview.questions.map((q) => q.id),
      })
      return
    }
    const firstYear = yearSummaries[0]
    if (firstYear) {
      const hasUnseen = firstYear.answeredCount > 0 && firstYear.answeredCount < firstYear.eligibleCount
      startAnnualPaper(firstYear.year, hasUnseen ? 'unseen' : 'all')
    }
  }

  function collectLatestSelectionMap(subjectCode: string) {
    const latestSelectionByCanonical = new Map<number, { selected: string[]; settledAt: number }>()
    for (const run of Object.values(progress.settledRuns)) {
      if (run.subjectCode !== subjectCode) continue
      for (const item of run.items) {
        if (item.selected.length === 0) continue
        const prev = latestSelectionByCanonical.get(item.canonicalId)
        if (!prev || run.settledAt >= prev.settledAt) {
          latestSelectionByCanonical.set(item.canonicalId, {
            selected: item.selected,
            settledAt: run.settledAt,
          })
        }
      }
    }
    return latestSelectionByCanonical
  }

  const currentMistakeAnnotations = useMemo(
    () =>
      pack
        ? buildCanonicalMistakeAnnotations(pack, Object.values(progress.settledRuns))
        : new Map<number, MistakeAnnotation>(),
    [pack, progress.settledRuns],
  )

  async function copyQuestionsForReview(
    targetQuestions: readonly Question[],
    runTitle: string,
    scopeLabel: string,
    opts?: { batchIndex?: number; targetPack?: SubjectPack; template?: string },
  ) {
    const resolvedPack = opts?.targetPack ?? pack
    if (!resolvedPack || targetQuestions.length === 0) return
    const kpById = new Map(resolvedPack.knowledgePoints.map((k) => [k.id, k]))
    const subjectStats = statsBySubject?.[resolvedPack.subject.code] ?? stats
    const latestSelectionByCanonical = collectLatestSelectionMap(resolvedPack.subject.code)
    const subjectAnnotations =
      resolvedPack === pack
        ? currentMistakeAnnotations
        : buildCanonicalMistakeAnnotations(resolvedPack, Object.values(progress.settledRuns))
    const { batch } = sliceReviewBatch(targetQuestions, opts?.batchIndex ?? 0, 30)

    const entries = batch.map((q: Question, idx: number) => {
      const latest = latestSelectionByCanonical.get(q.canonicalId)
      const selected = latest?.selected ?? []
      const res = scoreQuestion(q, selected)
      const note = progress.questionNotes[String(q.canonicalId)]?.text ?? ''
      const mistakeAnnotation = subjectAnnotations.get(q.canonicalId)
      return {
        index: (opts?.batchIndex ?? 0) * 30 + idx,
        question: q,
        selected,
        outcome: res.outcome,
        earnedScore: res.earnedScore,
        maxScore: res.maxScore,
        note,
        ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
        historyStat: subjectStats.get(q.canonicalId),
      }
    })

    const text = buildReviewPrompt({
      subjectName: resolvedPack.subject.name,
      runTitle,
      entries,
      kpById,
      template: opts?.template ?? progress.promptTemplate?.text,
      scopeLabel,
    })
    const ok = await copyTextToClipboard(text)
    onNotify(
      ok
        ? `已复制 ${entries.length} 题 AI 复盘内容，粘贴给任意 AI 即可`
        : '复制失败，请检查浏览器剪贴板权限',
      ok ? 'success' : 'error',
    )
  }

  async function copyCrossSubjectSearchReview(
    hits: readonly CrossSubjectSearchHit[],
    runTitle: string,
    scopeLabel: string,
    opts?: { batchIndex?: number; template?: string },
  ) {
    if (hits.length === 0) return
    const { batch } = sliceReviewBatch(hits, opts?.batchIndex ?? 0, 30)
    const kpCache = new Map<string, Map<number, (typeof hits)[number]['pack']['knowledgePoints'][number]>>()
    const selectionCache = new Map<string, Map<number, { selected: string[]; settledAt: number }>>()
    const annotationCache = new Map<string, Map<number, MistakeAnnotation>>()
    const allSettledRuns = Object.values(progress.settledRuns)

    const blocks = batch.map((hit, idx) => {
      const code = hit.subjectCode
      let kpById = kpCache.get(code)
      if (!kpById) {
        kpById = new Map(hit.pack.knowledgePoints.map((k) => [k.id, k]))
        kpCache.set(code, kpById)
      }
      let latestMap = selectionCache.get(code)
      if (!latestMap) {
        latestMap = collectLatestSelectionMap(code)
        selectionCache.set(code, latestMap)
      }
      let annMap = annotationCache.get(code)
      if (!annMap) {
        annMap = buildCanonicalMistakeAnnotations(hit.pack, allSettledRuns)
        annotationCache.set(code, annMap)
      }
      const subjectStats = statsBySubject?.[code] ?? stats
      const latest = latestMap.get(hit.question.canonicalId)
      const selected = latest?.selected ?? []
      const res = scoreQuestion(hit.question, selected)
      const note = progress.questionNotes[String(hit.question.canonicalId)]?.text ?? ''
      const mistakeAnnotation = annMap.get(hit.question.canonicalId)
      return formatSingleQuestionBlock(
        {
          index: (opts?.batchIndex ?? 0) * 30 + idx,
          question: hit.question,
          selected,
          outcome: res.outcome,
          earnedScore: res.earnedScore,
          maxScore: res.maxScore,
          note,
          ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
          historyStat: subjectStats.get(hit.question.canonicalId),
        },
        kpById,
      )
    })

    const header = (opts?.template ?? progress.promptTemplate?.text ?? '').trim()
    const basePrompt = buildReviewPrompt({
      subjectName: '技术实务 + 综合能力联查',
      runTitle,
      entries: [],
      kpById: new Map(),
      template: header,
      scopeLabel: `${scopeLabel}，实际复制 ${batch.length} 题`,
      entryCount: batch.length,
    }).trimEnd()

    const text = `${basePrompt}\n\n${blocks.join('\n\n---\n\n')}\n`
    const ok = await copyTextToClipboard(text)
    onNotify(
      ok
        ? `已复制 ${batch.length} 题跨科 AI 复盘内容，粘贴给任意 AI 即可`
        : '复制失败，请检查浏览器剪贴板权限',
      ok ? 'success' : 'error',
    )
  }

  const currentSubject = subjects.find((s) => s.code === currentSubjectCode)
  const primaryActiveRun = activeRuns[0]
  const extraActiveRuns = activeRuns.slice(1)

  return (
    <main
      className={`pageWrap${kpSelectionCount > 0 && tab === 'kp' ? ' withStickyBar' : ''}`}
    >
      <h1 className="srOnly">LearnLoop 一消学习空间</h1>

      {/* Subject Segmented Switcher */}
      {subjects.length > 0 && (
        <div className="subjectSegment" role="tablist" aria-label="选择科目">
          {subjects.map((sub, idx) => {
            const active = sub.code === currentSubjectCode
            return (
              <button
                key={sub.code}
                ref={(el) => {
                  subjectTabRefs.current[sub.code] = el
                }}
                id={`subject-tab-${sub.code}`}
                type="button"
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                aria-controls="subject-dashboard-panel"
                className={`subjectSegBtn${active ? ' active' : ''}`}
                onClick={() => handleSubjectSwitch(sub.code)}
                onKeyDown={(e) => handleSubjectTabKeyDown(e, idx)}
              >
                <span className="subjectSegTitle">{sub.name}</span>
                <span className="subjectSegMeta">
                  {sub.eligibleCount} 题 · {sub.kpCount} 考点
                </span>
              </button>
            )
          })}
        </div>
      )}

      <div
        id="subject-dashboard-panel"
        role={subjects.length > 0 ? 'tabpanel' : undefined}
        aria-labelledby={currentSubject ? `subject-tab-${currentSubject.code}` : undefined}
      >
        <LearningHeroCard
          currentSubject={currentSubject}
          pack={pack}
          loadingPack={loadingPack}
          subjectOverview={subjectOverview}
          adaptiveReview={adaptiveReview}
          practiceMode={practiceMode}
          shuffleQuestions={shuffleQuestions}
          shuffleOptions={shuffleOptions}
          primaryActiveRun={primaryActiveRun}
          latestYearSummary={yearSummaries[0]}
          onChangePracticeMode={onChangePracticeMode}
          onToggleShuffleQuestions={onToggleShuffleQuestions}
          onToggleShuffleOptions={onToggleShuffleOptions}
          onOpenWrongBank={() => {
            setBankFilter('current_wrong')
            handleSelectTab('bank')
          }}
          onStartQuickSmartPractice={startQuickSmartPractice}
          onResumeRun={onResumeRun}
          onAbandonRun={onAbandonRun}
        />

        {/* Additional Unfinished Runs (collapsed by default) */}
        {extraActiveRuns.length > 0 && (
          <div className="extraResumeBox">
            <button
              type="button"
              className={`extraResumeToggle${extraRunsOpen ? ' open' : ''}`}
              aria-expanded={extraRunsOpen}
              onClick={() => setExtraRunsOpen((v) => !v)}
            >
              <span>另有 {extraActiveRuns.length} 份未完成练习草稿</span>
              <span className="extraResumeAction">
                {extraRunsOpen ? '收起' : '展开'}
                <ChevronDownIcon size={14} />
              </span>
            </button>
            {extraRunsOpen && (
              <section className="resumeList" aria-label="其他未完成练习">
                {extraActiveRuns.map((run) => (
                  <ResumeRunCard
                    key={run.id}
                    run={run}
                    onResumeRun={onResumeRun}
                    onAbandonRun={onAbandonRun}
                  />
                ))}
              </section>
            )}
          </div>
        )}

        {/* Study Scope Tabs */}
        <div className="scopeSegmentBar" role="tablist" aria-label="学习方式">
          <button
            ref={(el) => {
              scopeTabRefs.current.annual = el
            }}
            id="home-scope-tab-annual"
            type="button"
            role="tab"
            tabIndex={tab === 'annual' ? 0 : -1}
            aria-selected={tab === 'annual'}
            aria-controls="home-scope-panel"
            className={`scopeSegBtn${tab === 'annual' ? ' active' : ''}`}
            onClick={() => handleSelectTab('annual')}
            onKeyDown={(e) => handleScopeTabKeyDown(e, 0)}
          >
            <BookOpenIcon size={16} />
            <span>历年真题</span>
          </button>
          <button
            ref={(el) => {
              scopeTabRefs.current.kp = el
            }}
            id="home-scope-tab-kp"
            type="button"
            role="tab"
            tabIndex={tab === 'kp' ? 0 : -1}
            aria-selected={tab === 'kp'}
            aria-controls="home-scope-panel"
            className={`scopeSegBtn${tab === 'kp' ? ' active' : ''}`}
            onClick={() => handleSelectTab('kp')}
            onKeyDown={(e) => handleScopeTabKeyDown(e, 1)}
          >
            <LayersIcon size={16} />
            <span>讲义章节</span>
          </button>
          <button
            ref={(el) => {
              scopeTabRefs.current.bank = el
            }}
            id="home-scope-tab-bank"
            type="button"
            role="tab"
            tabIndex={tab === 'bank' ? 0 : -1}
            aria-selected={tab === 'bank'}
            aria-controls="home-scope-panel"
            className={`scopeSegBtn${tab === 'bank' ? ' active' : ''}`}
            onClick={() => handleSelectTab('bank')}
            onKeyDown={(e) => handleScopeTabKeyDown(e, 2)}
          >
            <EditNoteIcon size={16} />
            <span>错题笔记</span>
            {bankCounts.currentWrong > 0 && <em className="tabCountBadge">{bankCounts.currentWrong}</em>}
          </button>
          <button
            ref={(el) => {
              scopeTabRefs.current.search = el
            }}
            id="home-scope-tab-search"
            type="button"
            role="tab"
            tabIndex={tab === 'search' ? 0 : -1}
            aria-selected={tab === 'search'}
            aria-controls="home-scope-panel"
            className={`scopeSegBtn${tab === 'search' ? ' active' : ''}`}
            onClick={() => handleSelectTab('search')}
            onKeyDown={(e) => handleScopeTabKeyDown(e, 3)}
          >
            <SearchIcon size={16} />
            <span>全库检索</span>
          </button>
        </div>

        <div id="home-scope-panel" role="tabpanel" aria-labelledby={`home-scope-tab-${tab}`}>
          {!pack && packError ? (
            <div className="emptyState errorStateCard" role="alert">
              <p className="errorStateTitle">本地离线题库加载失败</p>
              <p className="errorStateDetail">{packError}</p>
              {onRetryLoadPacks && (
                <div className="errorStateActions">
                  <button type="button" className="btn primary" onClick={onRetryLoadPacks}>
                    <RefreshIcon size={15} />
                    <span>重新加载题库</span>
                  </button>
                </div>
              )}
            </div>
          ) : loadingPack || !pack ? (
            <div className="emptyState" role="status" aria-live="polite">
              正在加载本地离线题库…
            </div>
          ) : tab === 'annual' ? (
            <AnnualPapersTab
              yearSummaries={yearSummaries}
              eligibleQuestions={eligibleQuestions}
              onStartAnnualPaper={startAnnualPaper}
              onStartMockExam={startMockExam}
            />
          ) : tab === 'kp' ? (
            <KnowledgePointsTab
              key={currentSubjectCode}
              pack={pack}
              eligibleQuestions={eligibleQuestions}
              stats={stats}
              adaptiveStats={adaptiveStats}
              onSelectionCountChange={setKpSelectionCount}
              onStartRun={onStartRun}
              onOpenLecture={
                onOpenLecture
                  ? (kp, triggerEl) =>
                      onOpenLecture({
                        subjectCode: pack.subject.code,
                        kpId: kp.id,
                        targetPage: kp.pageStart ?? undefined,
                        triggerEl,
                      })
                  : undefined
              }
              onNotify={onNotify}
            />
          ) : tab === 'bank' ? (
            <WrongBankTab
              pack={pack}
              eligibleQuestions={eligibleQuestions}
              stats={stats}
              questionNotes={progress.questionNotes}
              mistakeAnnotations={currentMistakeAnnotations}
              starredQuestions={progress.starredQuestions}
              bankFilter={bankFilter}
              bankCounts={bankCounts}
              onChangeBankFilter={setBankFilter}
              onToggleStar={onToggleStar}
              onStartRun={onStartRun}
              onOpenLecture={onOpenLecture}
              onCopyQuestionsForReview={copyQuestionsForReview}
            />
          ) : (
            <FullTextSearchTab
              key={currentSubjectCode}
              pack={pack}
              packs={packs}
              subjects={subjects}
              questionNotes={progress.questionNotes}
              starredQuestions={progress.starredQuestions}
              stats={stats}
              statsBySubject={statsBySubject}
              onToggleStar={onToggleStar}
              onStartRun={onStartRun}
              onOpenLecture={onOpenLecture}
              onCopyQuestionsForReview={copyQuestionsForReview}
              onCopyCrossSubjectReview={copyCrossSubjectSearchReview}
            />
          )}
        </div>
      </div>
    </main>
  )
}
