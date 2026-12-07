import { lazy, Suspense } from 'preact/compat'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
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
import { buildMockExamQuestions, buildYearSummaries } from '../lib/stats'
import {
  buildKnowledgePointAdaptiveStats,
  findNextAdaptiveRefreshAt,
  selectAdaptiveReviewQuestions,
  type AdaptiveReviewSelection,
} from '../lib/adaptive'
import { buildCanonicalMistakeAnnotations } from '../lib/mistakeAnnotations'
import type { HomeTabId } from '../hooks/useHashRoute'
import { useReviewRefreshSchedule } from '../hooks/useReviewRefreshClock'
import { isSubjectiveSettledItem, scoreQuestion } from '../lib/scoring'
import type { LectureOpenRequest } from './LectureDrawer'
import type { CrossSubjectSearchHit } from './home/FullTextSearchTab'

const FullTextSearchTab = lazy(() => import('./home/FullTextSearchTab').then((m) => ({ default: m.FullTextSearchTab })))
const AnnualPapersTab = lazy(() => import('./home/AnnualPapersTab').then((m) => ({ default: m.AnnualPapersTab })))
const WrongBankTab = lazy(() => import('./home/WrongBankTab').then((m) => ({ default: m.WrongBankTab })))
import { KnowledgePointsTab } from './home/KnowledgePointsTab'
import { LearningHeroCard, ResumeRunCard } from './home/LearningHeroCard'
import type { BankFilterMode } from './home/WrongBankTab'
import { BookOpenIcon, ChevronDownIcon, EditNoteIcon, LayersIcon, RefreshIcon, SearchIcon } from './Icons'

const SCOPE_TABS = [
  { id: 'kp', label: '按讲义出题', Icon: LayersIcon },
  { id: 'annual', label: '历年真题', Icon: BookOpenIcon },
  { id: 'bank', label: '错题笔记', Icon: EditNoteIcon },
  { id: 'search', label: '全库检索', Icon: SearchIcon },
] as const
type HomeTab = HomeTabId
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
  initialTab?: HomeTabId
  onTabChange?: (tab: HomeTabId) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onOpenTableDrill?: (triggerEl?: HTMLElement | null) => void
  starredTableCount?: number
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
  initialTab,
  onTabChange,
  onOpenLecture,
  onOpenTableDrill,
  starredTableCount = 0,
  onResumeRun,
  onAbandonRun,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<HomeTab>(initialTab ?? 'kp')
  const prevInitialTabRef = useRef<HomeTabId | undefined>(initialTab)
  useEffect(() => {
    if (prevInitialTabRef.current !== initialTab) {
      prevInitialTabRef.current = initialTab
      const next = initialTab ?? 'kp'
      if (next !== 'kp') setKpSelectionCount(0)
      setTab(next)
    }
  }, [initialTab])
  const [kpSelectionCount, setKpSelectionCount] = useState(0)
  const [bankFilter, setBankFilter] = useState<BankFilterMode>('current_wrong')
  const [extraRunsOpen, setExtraRunsOpen] = useState(false)
  const [adaptiveNowMs, setAdaptiveNowMs] = useState(() => Date.now())
  const refreshAdaptiveNow = useCallback(() => setAdaptiveNowMs(Date.now()), [])
  const subjectTabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const scopeTabRefs = useRef<Partial<Record<HomeTab, HTMLButtonElement | null>>>({})
  const pageMainRef = useRef<HTMLElement | null>(null)
  const scopeBarRef = useRef<HTMLDivElement>(null)

  const activeRuns = useMemo(() => {
    return Object.values(progress.activeRuns)
      .filter((r) => r.subjectCode === currentSubjectCode)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [progress.activeRuns, currentSubjectCode])

  const eligibleQuestions = useMemo(() => (pack ? pack.questions.filter((q) => !q.isolated) : []), [pack])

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

  const { settledRuns } = progress
  const adaptiveStats = useMemo(
    () =>
      pack
        ? buildKnowledgePointAdaptiveStats(pack, { settledRuns }, adaptiveNowMs)
        : new Map<number, KnowledgePointAdaptiveStat>(),
    [pack, settledRuns, adaptiveNowMs],
  )

  const adaptiveReview = useMemo(
    () =>
      pack
        ? selectAdaptiveReviewQuestions(pack, { settledRuns }, eligibleQuestions, {
            limit: 15,
            nowMs: adaptiveNowMs,
            stats: adaptiveStats,
          })
        : EMPTY_ADAPTIVE_REVIEW,
    [pack, settledRuns, eligibleQuestions, adaptiveStats, adaptiveNowMs],
  )

  const nextAdaptiveRefreshAt = useMemo(
    () => findNextAdaptiveRefreshAt(adaptiveStats, adaptiveNowMs),
    [adaptiveStats, adaptiveNowMs],
  )
  useReviewRefreshSchedule(nextAdaptiveRefreshAt, adaptiveNowMs, refreshAdaptiveNow)

  const yearSummaries = useMemo(() => (pack ? buildYearSummaries(pack, progress, stats) : []), [pack, progress, stats])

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
      if (st && (st.reviewStage === 'wrong' || (st.reviewStage === 'consolidating' && st.isDueForReview))) {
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
    onTabChange?.(nextTab)
  }

  function openLearningTab(nextTab: HomeTab) {
    handleSelectTab(nextTab)
    scopeTabRefs.current[nextTab]?.focus({ preventScroll: true })
    scopeBarRef.current?.scrollIntoView({ block: 'start' })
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
    const nextTab = SCOPE_TABS[nextIdx].id
    handleSelectTab(nextTab)
    scopeTabRefs.current[nextTab]?.focus()
  }

  function startAnnualPaper(
    year: string,
    mode: 'all' | 'multi' | 'objective_cases' | 'subjective_cases' | 'unseen' | 'wrong' = 'all',
  ) {
    if (!pack) return
    const qs = eligibleQuestions.filter((q) => {
      if (q.year !== year) return false
      if (mode === 'multi') return q.type === 'multiple_choice'
      if (mode === 'objective_cases') return q.type === 'indefinite_choice'
      if (mode === 'subjective_cases') return q.type === 'short_answer'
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
      objective_cases: `${year}年真题 · 客观案例`,
      subjective_cases: `${year}年真题 · 主观案例`,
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
    const policy = pack.examConfig?.mockPolicy
    const picked = buildMockExamQuestions(eligibleQuestions, stats, {
      strategy,
      policy,
      ...(pack.examConfig?.fullScore ? { fullScore: pack.examConfig.fullScore } : {}),
      seed: `${pack.subject.code}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
    })
    if (picked.length === 0) {
      onNotify('暂无足够题目组成仿真模考', 'error')
      return
    }
    const isCaseExam =
      policy === 'case_3_3' || picked.some((q) => q.type === 'short_answer' || q.type === 'indefinite_choice')
    const strategyLabel = strategy === 'weak_first' ? '薄弱优先' : '均衡随机'
    let subtitle: string
    if (isCaseExam) {
      const objCaseIds = new Set(picked.filter((q) => q.type !== 'short_answer' && q.caseId).map((q) => q.caseId))
      const subjCaseIds = new Set(picked.filter((q) => q.type === 'short_answer' && q.caseId).map((q) => q.caseId))
      subtitle = `${pack.subject.shortName} · ${objCaseIds.size}客观+${subjCaseIds.size}主观案例（${picked.length}小题）`
    } else {
      const singleCount = picked.filter((q) => q.type === 'single_choice').length
      const multiCount = picked.filter((q) => q.type === 'multiple_choice').length
      subtitle = `${pack.subject.shortName} · ${singleCount}单+${multiCount}多`
    }
    onStartRun({
      subjectCode: pack.subject.code,
      title: `跨年仿真模考 · ${strategyLabel}`,
      subtitle,
      scopeKind: 'mock',
      timerLimitSec: pack.examConfig?.durationSec ?? 9000,
      questionIds: picked.map((q) => q.id),
    })
  }

  function startAdaptiveReview() {
    const { questions, weakQuestionCount, dueQuestionCount } = adaptiveReview
    if (!pack || questions.length === 0) return
    onStartRun({
      title: `今日温故（${questions.length} 题）`,
      subtitle: `${pack.subject.shortName} · 待修复 ${weakQuestionCount} / 到期 ${dueQuestionCount}`,
      scopeKind: 'adaptive',
      questionIds: questions.map((q) => q.id),
    })
  }

  function collectLatestAttemptMap(subjectCode: string) {
    const latestByCanonical = new Map<
      number,
      {
        selected: string[]
        settledAt: number
        isSubjective: boolean
        item: SyncableProgress['settledRuns'][string]['items'][number]
      }
    >()
    for (const run of Object.values(progress.settledRuns)) {
      if (run.subjectCode !== subjectCode) continue
      for (const item of run.items) {
        const isSubj = isSubjectiveSettledItem(item)
        if (isSubj) {
          const hasSubjAttempt =
            Boolean(item.textAnswer?.trim()) || item.gradingStatus === 'self' || item.gradingStatus === 'ai_assisted'
          if (!hasSubjAttempt) continue
        } else if (item.selected.length === 0) {
          continue
        }
        const prev = latestByCanonical.get(item.canonicalId)
        if (!prev || run.settledAt >= prev.settledAt) {
          latestByCanonical.set(item.canonicalId, {
            selected: item.selected,
            settledAt: run.settledAt,
            isSubjective: isSubj,
            item,
          })
        }
      }
    }
    return latestByCanonical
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
    const { buildReviewPrompt, copyTextToClipboard, sliceReviewBatch } = await import('../lib/prompt')
    const kpById = new Map(resolvedPack.knowledgePoints.map((k) => [k.id, k]))
    const subjectStats = statsBySubject?.[resolvedPack.subject.code] ?? stats
    const latestAttemptByCanonical = collectLatestAttemptMap(resolvedPack.subject.code)
    const subjectAnnotations =
      resolvedPack === pack
        ? currentMistakeAnnotations
        : buildCanonicalMistakeAnnotations(resolvedPack, Object.values(progress.settledRuns))
    const { batch } = sliceReviewBatch(targetQuestions, opts?.batchIndex ?? 0, 30)

    const entries = batch.map((q: Question, idx: number) => {
      const latest = latestAttemptByCanonical.get(q.canonicalId)
      const note = progress.questionNotes[String(q.canonicalId)]?.text ?? ''
      const mistakeAnnotation = subjectAnnotations.get(q.canonicalId)
      if (q.type === 'short_answer' && latest?.isSubjective) {
        const it = latest.item
        return {
          index: (opts?.batchIndex ?? 0) * 30 + idx,
          question: q,
          selected: [],
          outcome: it.outcome,
          earnedScore: it.earnedScore,
          maxScore: it.maxScore,
          textAnswer: it.textAnswer ?? '',
          gradingStatus: it.gradingStatus ?? 'pending',
          ...(it.rubricScores ? { rubricScores: it.rubricScores } : {}),
          ...(it.manualScoreOverride !== undefined ? { manualScoreOverride: it.manualScoreOverride } : {}),
          ...(it.aiComment ? { aiComment: it.aiComment } : {}),
          note,
          ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
          historyStat: subjectStats.get(q.canonicalId),
        }
      }
      const selected = latest?.selected ?? []
      const res = scoreQuestion(q, selected)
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
      caseMaterials: resolvedPack.caseMaterials,
      template: opts?.template ?? progress.promptTemplate?.text,
      scopeLabel,
    })
    const ok = await copyTextToClipboard(text)
    onNotify(
      ok ? `已复制 ${entries.length} 题 AI 复盘内容，粘贴给任意 AI 即可` : '复制失败，请检查浏览器剪贴板权限',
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
    const { buildReviewPrompt, copyTextToClipboard, formatSingleQuestionBlock, sliceReviewBatch } =
      await import('../lib/prompt')
    const { batch } = sliceReviewBatch(hits, opts?.batchIndex ?? 0, 30)
    const kpCache = new Map<string, Map<number, (typeof hits)[number]['pack']['knowledgePoints'][number]>>()
    const selectionCache = new Map<string, ReturnType<typeof collectLatestAttemptMap>>()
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
        latestMap = collectLatestAttemptMap(code)
        selectionCache.set(code, latestMap)
      }
      let annMap = annotationCache.get(code)
      if (!annMap) {
        annMap = buildCanonicalMistakeAnnotations(hit.pack, allSettledRuns)
        annotationCache.set(code, annMap)
      }
      const subjectStats = statsBySubject?.[code] ?? stats
      const latest = latestMap.get(hit.question.canonicalId)
      const note = progress.questionNotes[String(hit.question.canonicalId)]?.text ?? ''
      const mistakeAnnotation = annMap.get(hit.question.canonicalId)
      if (hit.question.type === 'short_answer' && latest?.isSubjective) {
        const it = latest.item
        return formatSingleQuestionBlock(
          {
            index: (opts?.batchIndex ?? 0) * 30 + idx,
            question: hit.question,
            selected: [],
            outcome: it.outcome,
            earnedScore: it.earnedScore,
            maxScore: it.maxScore,
            textAnswer: it.textAnswer ?? '',
            gradingStatus: it.gradingStatus ?? 'pending',
            ...(it.rubricScores ? { rubricScores: it.rubricScores } : {}),
            ...(it.manualScoreOverride !== undefined ? { manualScoreOverride: it.manualScoreOverride } : {}),
            ...(it.aiComment ? { aiComment: it.aiComment } : {}),
            note,
            ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
            historyStat: subjectStats.get(hit.question.canonicalId),
          },
          kpById,
        )
      }
      const selected = latest?.selected ?? []
      const res = scoreQuestion(hit.question, selected)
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
      subjectName: Array.from(new Set(batch.map((h) => h.subjectShortName))).join(' + ') + '联查',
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
      ok ? `已复制 ${batch.length} 题跨科 AI 复盘内容，粘贴给任意 AI 即可` : '复制失败，请检查浏览器剪贴板权限',
      ok ? 'success' : 'error',
    )
  }

  const currentSubject = subjects.find((s) => s.code === currentSubjectCode)
  const activeSubjectIdx = Math.max(
    0,
    subjects.findIndex((s) => s.code === currentSubjectCode),
  )
  const activeScopeIdx = Math.max(
    0,
    SCOPE_TABS.findIndex((item) => item.id === tab),
  )
  const primaryActiveRun = activeRuns[0]
  const extraActiveRuns = activeRuns.slice(1)

  return (
    <main
      ref={pageMainRef}
      tabIndex={-1}
      className={`pageWrap homePage${kpSelectionCount > 0 && tab === 'kp' ? ' withStickyBar' : ''}`}
    >
      <header className="pageHeader homePageHeader">
        <h1 className="pageTitle">学习工作台</h1>
        {subjects.length > 0 && (
          <div
            className="subjectSegment"
            role="tablist"
            aria-label="选择科目"
            style={{
              '--subject-cols': Math.max(1, Math.min(subjects.length, 3)),
              '--subject-active': activeSubjectIdx,
            }}
          >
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
                  title={sub.name}
                  onClick={() => handleSubjectSwitch(sub.code)}
                  onKeyDown={(e) => handleSubjectTabKeyDown(e, idx)}
                >
                  <span className="subjectSegTitle">{sub.shortName}</span>
                  <span className="subjectSegMeta">
                    {sub.eligibleCount} 题 · {sub.kpCount} 考点
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </header>

      <div
        id="subject-dashboard-panel"
        role={subjects.length > 0 ? 'tabpanel' : undefined}
        aria-labelledby={currentSubject ? `subject-tab-${currentSubject.code}` : undefined}
      >
        <LearningHeroCard
          currentSubject={currentSubject}
          subjectOverview={subjectOverview}
          adaptiveReviewCount={adaptiveReview.questions.length}
          practiceMode={practiceMode}
          shuffleQuestions={shuffleQuestions}
          shuffleOptions={shuffleOptions}
          primaryActiveRun={primaryActiveRun}
          onChangePracticeMode={onChangePracticeMode}
          onToggleShuffleQuestions={onToggleShuffleQuestions}
          onToggleShuffleOptions={onToggleShuffleOptions}
          onOpenWrongBank={() => {
            setBankFilter('current_wrong')
            openLearningTab('bank')
          }}
          onOpenCatalog={() => openLearningTab('kp')}
          onStartAdaptiveReview={!loadingPack && adaptiveReview.questions.length > 0 ? startAdaptiveReview : undefined}
          onStartMockExam={!loadingPack && eligibleQuestions.length >= 20 ? startMockExam : undefined}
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
                    fallbackRestoreRef={pageMainRef}
                    onResumeRun={onResumeRun}
                    onAbandonRun={onAbandonRun}
                  />
                ))}
              </section>
            )}
          </div>
        )}

        {/* Study Scope Tabs */}
        <div
          ref={scopeBarRef}
          className="scopeSegmentBar"
          role="tablist"
          aria-label="学习方式"
          style={{ '--scope-active': activeScopeIdx }}
        >
          {SCOPE_TABS.map(({ id, label, Icon }, index) => (
            <button
              key={id}
              ref={(el) => {
                scopeTabRefs.current[id] = el
              }}
              id={`home-scope-tab-${id}`}
              type="button"
              role="tab"
              tabIndex={tab === id ? 0 : -1}
              aria-selected={tab === id}
              aria-controls="home-scope-panel"
              className={`scopeSegBtn${tab === id ? ' active' : ''}`}
              onClick={() => handleSelectTab(id)}
              onKeyDown={(e) => handleScopeTabKeyDown(e, index)}
            >
              <span className="scopeSegIcon">
                <Icon size={18} />
              </span>
              <span>{label}</span>
              {id === 'bank' && bankCounts.currentWrong > 0 && (
                <em className="tabCountBadge">{bankCounts.currentWrong}</em>
              )}
            </button>
          ))}
        </div>

        <div id="home-scope-panel" role="tabpanel" aria-labelledby={`home-scope-tab-${tab}`}>
          <Suspense
            fallback={
              <div className="emptyState" role="status" aria-live="polite">
                正在加载当前功能…
              </div>
            }
          >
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
                onOpenTableDrill={currentSubject?.lectureFile ? onOpenTableDrill : undefined}
                starredTableCount={starredTableCount}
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
              <Suspense
                fallback={
                  <div className="emptyState" role="status" aria-live="polite">
                    正在加载全库检索…
                  </div>
                }
              >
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
              </Suspense>
            )}
          </Suspense>
        </div>
      </div>
    </main>
  )
}
