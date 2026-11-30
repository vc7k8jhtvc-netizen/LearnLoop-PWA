import { useMemo, useRef, useState } from 'preact/hooks'
import type {
  ActiveRun,
  CanonicalQuestionStat,
  ManifestSubject,
  PracticeMode,
  Question,
  RunScopeKind,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { buildKpSummaries, buildYearSummaries } from '../lib/stats'
import { buildReviewPrompt, copyTextToClipboard } from '../lib/prompt'
import { formatCorrectAnswer, scoreQuestion } from '../lib/scoring'
import {
  HOT_FIRE_SEARCH_KEYWORDS,
  searchQuestions,
  splitHighlightSegments,
  tokenizeSearchQuery,
  type SearchFieldScope,
  type SearchMatchedField,
  type SearchTypeFilter,
} from '../lib/search'
import {
  BookmarkIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EditNoteIcon,
  EyeIcon,
  FileTextIcon,
  LayersIcon,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  ShuffleIcon,
  SparklesIcon,
  TargetIcon,
  XIcon,
} from './Icons'

type HomeTab = 'annual' | 'kp' | 'bank' | 'search'
type KpFilterMode = 'all' | 'unseen' | 'wrong'
type BankFilterMode = 'current_wrong' | 'all_wrong' | 'wrong_only' | 'omission_only' | 'with_notes'
const SCOPE_TABS: readonly HomeTab[] = ['annual', 'kp', 'bank', 'search']

const MATCH_FIELD_LABELS: Record<SearchMatchedField, string> = {
  stem: '题干',
  options: '选项',
  explanation: '解析',
  note: '笔记',
}

interface Props {
  subjects: ManifestSubject[]
  currentSubjectCode: string
  onSelectSubject: (code: string) => void
  pack: SubjectPack | null
  loadingPack: boolean
  packError?: string | null
  onRetryLoadPacks?: () => void
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  practiceMode: PracticeMode
  shuffleQuestions: boolean
  shuffleOptions: boolean
  onChangePracticeMode: (mode: PracticeMode) => void
  onToggleShuffleQuestions: () => void
  onToggleShuffleOptions: () => void
  onStartRun: (opts: {
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
    paperYear?: string
    isFullPaper?: boolean
  }) => void
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function HomeView({
  subjects,
  currentSubjectCode,
  onSelectSubject,
  pack,
  loadingPack,
  packError,
  onRetryLoadPacks,
  progress,
  stats,
  practiceMode,
  shuffleQuestions,
  shuffleOptions,
  onChangePracticeMode,
  onToggleShuffleQuestions,
  onToggleShuffleOptions,
  onStartRun,
  onResumeRun,
  onAbandonRun,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<HomeTab>('annual')
  const [kpSearch, setKpSearch] = useState('')
  const [kpGroup, setKpGroup] = useState<string>('全部')
  const [kpFilter, setKpFilter] = useState<KpFilterMode>('all')
  const [selectedKpIds, setSelectedKpIds] = useState<number[]>([])
  const [bankFilter, setBankFilter] = useState<BankFilterMode>('current_wrong')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchScope, setSearchScope] = useState<SearchFieldScope>('all')
  const [searchType, setSearchType] = useState<SearchTypeFilter>('all')
  const [searchYear, setSearchYear] = useState<string>('all')
  const [searchExpandedIds, setSearchExpandedIds] = useState<Record<number, boolean>>({})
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

  const yearSummaries = useMemo(
    () => (pack ? buildYearSummaries(pack, progress, stats) : []),
    [pack, progress, stats],
  )

  const kpSummaries = useMemo(
    () => (pack ? buildKpSummaries(pack, stats) : new Map()),
    [pack, stats],
  )

  const kpGroups = useMemo(() => {
    if (!pack) return ['全部']
    const groups = new Set<string>(['全部'])
    for (const kp of pack.knowledgePoints) groups.add(kp.group)
    return Array.from(groups)
  }, [pack])

  const filteredKps = useMemo(() => {
    if (!pack) return []
    const kw = kpSearch.trim().toLowerCase()
    return pack.knowledgePoints.filter((kp) => {
      const summary = kpSummaries.get(kp.id)
      if (!summary || summary.totalCount === 0) return false
      if (kpGroup !== '全部' && kp.group !== kpGroup) return false
      if (kpFilter === 'unseen' && summary.unseenCount === 0) return false
      if (kpFilter === 'wrong' && summary.wrongCount === 0) return false
      if (kw && !kp.title.toLowerCase().includes(kw) && !kp.code.toLowerCase().includes(kw)) {
        return false
      }
      return true
    })
  }, [pack, kpSummaries, kpGroup, kpFilter, kpSearch])

  const selectedKpQuestions = useMemo(() => {
    if (!pack || selectedKpIds.length === 0) return []
    const set = new Set(selectedKpIds)
    return eligibleQuestions.filter((q) => {
      if (!q.kpIds.some((id) => set.has(id))) return false
      const st = stats.get(q.canonicalId)
      if (kpFilter === 'unseen') return !st || st.attemptCount === 0
      if (kpFilter === 'wrong')
        return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      return true
    })
  }, [pack, eligibleQuestions, selectedKpIds, kpFilter, stats])

  const multiCountByYear = useMemo(() => {
    const map = new Map<string, number>()
    for (const q of eligibleQuestions) {
      if (q.type === 'multiple_choice') {
        map.set(q.year, (map.get(q.year) ?? 0) + 1)
      }
    }
    return map
  }, [eligibleQuestions])

  const bankCounts = useMemo(() => {
    let currentWrong = 0
    let allWrong = 0
    let wrongOnly = 0
    let omissionOnly = 0
    let withNotes = 0
    for (const q of eligibleQuestions) {
      const st = stats.get(q.canonicalId)
      const note = progress.questionNotes[String(q.canonicalId)]?.text?.trim()
      if (st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission')) {
        currentWrong += 1
      }
      if (st && (st.hasWrong || st.hasOmission)) allWrong += 1
      if (st && st.hasWrong) wrongOnly += 1
      if (st && st.hasOmission) omissionOnly += 1
      if (note) withNotes += 1
    }
    return { currentWrong, allWrong, wrongOnly, omissionOnly, withNotes }
  }, [eligibleQuestions, stats, progress.questionNotes])

  const bankQuestions = useMemo(() => {
    if (!pack) return []
    return eligibleQuestions.filter((q) => {
      const st = stats.get(q.canonicalId)
      const note = progress.questionNotes[String(q.canonicalId)]?.text?.trim()
      switch (bankFilter) {
        case 'current_wrong':
          return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
        case 'all_wrong':
          return Boolean(st && (st.hasWrong || st.hasOmission))
        case 'wrong_only':
          return Boolean(st && st.hasWrong)
        case 'omission_only':
          return Boolean(st && st.hasOmission)
        case 'with_notes':
          return Boolean(note)
      }
    })
  }, [pack, eligibleQuestions, stats, progress.questionNotes, bankFilter])

  const searchTokens = useMemo(() => tokenizeSearchQuery(searchQuery), [searchQuery])

  const searchMatches = useMemo(() => {
    if (!pack || searchTokens.length === 0) return []
    return searchQuestions({
      questions: pack.questions,
      questionNotes: progress.questionNotes,
      query: searchQuery,
      scope: searchScope,
      typeFilter: searchType,
      yearFilter: searchYear,
    })
  }, [pack, progress.questionNotes, searchQuery, searchScope, searchType, searchYear, searchTokens.length])

  function handleSubjectSwitch(code: string) {
    setSelectedKpIds([])
    setKpSearch('')
    setKpGroup('全部')
    setSearchYear('all')
    setSearchExpandedIds({})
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
    setTab(nextTab)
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

  function startSingleKp(kpId: number, kpTitle: string) {
    if (!pack) return
    const qs = eligibleQuestions.filter((q) => {
      if (!q.kpIds.includes(kpId)) return false
      const st = stats.get(q.canonicalId)
      if (kpFilter === 'unseen') return !st || st.attemptCount === 0
      if (kpFilter === 'wrong')
        return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      return true
    })
    if (qs.length === 0) {
      onNotify('当前筛选条件下该知识点没有题目', 'error')
      return
    }
    const filterSuffix = kpFilter === 'unseen' ? '（未做）' : kpFilter === 'wrong' ? '（错题）' : ''
    onStartRun({
      title: `${kpTitle}${filterSuffix}`,
      subtitle: `${pack.subject.shortName} · 讲义专项 · ${qs.length} 题`,
      scopeKind: 'kp',
      questionIds: qs.map((q) => q.id),
    })
  }

  function startSelectedKps() {
    if (!pack || selectedKpQuestions.length === 0) return
    const filterSuffix = kpFilter === 'unseen' ? '（未做）' : kpFilter === 'wrong' ? '（错题）' : ''
    onStartRun({
      title: `讲义多讲专项（已选 ${selectedKpIds.length} 项）${filterSuffix}`,
      subtitle: `${pack.subject.shortName} · 共 ${selectedKpQuestions.length} 题`,
      scopeKind: 'kp',
      questionIds: selectedKpQuestions.map((q) => q.id),
    })
    setSelectedKpIds([])
  }

  function toggleKpSelection(kpId: number) {
    setSelectedKpIds((prev) =>
      prev.includes(kpId) ? prev.filter((id) => id !== kpId) : [...prev, kpId],
    )
  }

  function startBankPractice(limit?: number) {
    if (!pack || bankQuestions.length === 0) return
    const chosen = limit ? bankQuestions.slice(0, limit) : bankQuestions
    const labelMap: Record<BankFilterMode, string> = {
      current_wrong: '待修错题巩固',
      all_wrong: '历史错题回顾',
      wrong_only: '错选题专项',
      omission_only: '少选题专项',
      with_notes: '笔记题回顾',
    }
    onStartRun({
      title: `${labelMap[bankFilter]}${limit && bankQuestions.length > limit ? `（前 ${limit} 题）` : ''}`,
      subtitle: `${pack.subject.shortName} · 共 ${chosen.length} 题`,
      scopeKind: bankFilter === 'with_notes' ? 'notes' : 'wrong',
      questionIds: chosen.map((q) => q.id),
    })
  }

  function startQuickSmartPractice() {
    if (!pack) return
    if (subjectOverview.wrongLatest > 0) {
      const wrongQs = eligibleQuestions
        .filter((q) => {
          const st = stats.get(q.canonicalId)
          return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
        })
        .slice(0, 15)
      if (wrongQs.length > 0) {
        onStartRun({
          title: `智能清错（${wrongQs.length} 题）`,
          subtitle: `${pack.subject.shortName} · 优先攻克薄弱错题`,
          scopeKind: 'wrong',
          questionIds: wrongQs.map((q) => q.id),
        })
        return
      }
    }
    const firstYear = yearSummaries[0]
    if (firstYear) {
      const hasUnseen = firstYear.answeredCount > 0 && firstYear.answeredCount < firstYear.eligibleCount
      startAnnualPaper(firstYear.year, hasUnseen ? 'unseen' : 'all')
    }
  }

  async function copyQuestionsForReview(
    targetQuestions: readonly Question[],
    runTitle: string,
    scopeLabel: string,
  ) {
    if (!pack || targetQuestions.length === 0) return
    const kpById = new Map(pack.knowledgePoints.map((k) => [k.id, k]))
    const latestSelectionByCanonical = new Map<number, { selected: string[]; settledAt: number }>()
    for (const run of Object.values(progress.settledRuns)) {
      if (run.subjectCode !== pack.subject.code) continue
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

    const entries = targetQuestions.slice(0, 30).map((q: Question, idx: number) => {
      const latest = latestSelectionByCanonical.get(q.canonicalId)
      const selected = latest?.selected ?? []
      const res = scoreQuestion(q, selected)
      const note = progress.questionNotes[String(q.canonicalId)]?.text ?? ''
      return {
        index: idx,
        question: q,
        selected,
        outcome: res.outcome,
        earnedScore: res.earnedScore,
        maxScore: res.maxScore,
        note,
      }
    })

    const text = buildReviewPrompt({
      subjectName: pack.subject.name,
      runTitle,
      entries,
      kpById,
      template: progress.promptTemplate?.text,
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

  async function handleCopyBankReview() {
    await copyQuestionsForReview(
      bankQuestions,
      '错题与笔记集',
      bankQuestions.length > 30 ? `前 30 / ${bankQuestions.length} 题` : '全部筛选题',
    )
  }

  function startSearchPractice(limit?: number) {
    if (!pack || searchMatches.length === 0) return
    const chosen = limit ? searchMatches.slice(0, limit) : searchMatches
    const label = searchQuery.trim().slice(0, 18)
    onStartRun({
      title: `检索「${label}」${limit && searchMatches.length > limit ? `（前 ${limit} 题）` : ''}`,
      subtitle: `${pack.subject.shortName} · 共 ${chosen.length} 题`,
      scopeKind: 'search',
      questionIds: chosen.map((m) => m.question.id),
    })
  }

  async function handleCopySearchReview() {
    const qs = searchMatches.map((m) => m.question)
    await copyQuestionsForReview(
      qs,
      `关键词检索「${searchQuery.trim()}」`,
      qs.length > 30 ? `前 30 / ${qs.length} 题` : '全部命中题',
    )
  }

  function renderHighlighted(text: string) {
    const segments = splitHighlightSegments(text, searchTokens)
    return segments.map((seg, i) =>
      seg.hit ? (
        <mark key={i} className="searchHitMark">
          {seg.text}
        </mark>
      ) : (
        <span key={i}>{seg.text}</span>
      ),
    )
  }

  function renderResumeBanner(run: ActiveRun, primary = false) {
    const answeredCount = Object.values(run.drafts).filter((d) => d.selected.length > 0).length
    const pct =
      run.questionIds.length > 0 ? Math.round((answeredCount / run.questionIds.length) * 100) : 0
    return (
      <div key={run.id} className={`resumeCard${primary ? ' primary' : ''}`}>
        <div className="resumeInfo">
          <div className="resumeHeaderRow">
            <span className="resumePill">进行中</span>
            <span className="resumeModeTag">
              {run.mode === 'study' ? '逐题即看' : '模考交卷'}
            </span>
            {run.shuffleQuestions && <span className="resumeModeTag">乱序题</span>}
            {run.shuffleOptions && <span className="resumeModeTag">选项洗牌</span>}
          </div>
          <div className="resumeTitle">{run.title}</div>
          <div className="resumeProgressWrap">
            <div className="miniTrack">
              <div className="miniFill" style={{ width: `${pct}%` }} />
            </div>
            <span className="resumeMeta">
              已答 {answeredCount} / {run.questionIds.length} 题
            </span>
          </div>
        </div>
        <div className="resumeActions">
          <button type="button" className="btn sm primary" onClick={() => onResumeRun(run.id)}>
            <PlayIcon size={13} />
            <span>继续</span>
          </button>
          <button
            type="button"
            className="btn sm ghost"
            aria-label="放弃未完成练习"
            title="放弃本次草稿"
            onClick={() => {
              if (window.confirm(`确定放弃未完成的「${run.title}」吗？草稿将被清除。`)) {
                onAbandonRun(run.id)
              }
            }}
          >
            <XIcon size={15} />
          </button>
        </div>
      </div>
    )
  }

  // SVG Ring calculation
  const ringR = 40
  const ringC = 2 * Math.PI * ringR
  const ringOffset = ringC * (1 - subjectOverview.pct / 100)
  const currentSubject = subjects.find((s) => s.code === currentSubjectCode)
  const primaryActiveRun = activeRuns[0]
  const extraActiveRuns = activeRuns.slice(1)

  return (
    <main
      className={`pageWrap${selectedKpIds.length > 0 && tab === 'kp' ? ' withStickyBar' : ''}`}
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
        {/* Learning Dashboard Hero Card */}
        <section className="learningHeroCard" aria-label="学习进度概览">
          <div className="heroMainRow">
            <div className="progressRingWrap" aria-label={`本科目已刷 ${subjectOverview.pct}%`}>
              <svg width="98" height="98" viewBox="0 0 98 98" className="progressRingSvg">
                <defs>
                  <linearGradient id="learnloopRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stop-color="var(--brand)" />
                    <stop offset="100%" stop-color="var(--teal)" />
                  </linearGradient>
                </defs>
                <circle cx="49" cy="49" r={ringR} className="progressRingBg" />
                <circle
                  cx="49"
                  cy="49"
                  r={ringR}
                  className="progressRingFill"
                  stroke-dasharray={ringC}
                  stroke-dashoffset={ringOffset}
                />
              </svg>
              <div className="progressRingCenter">
                <strong>{subjectOverview.pct}%</strong>
                <span>已刷覆盖</span>
              </div>
            </div>

            <div className="heroInfoCol">
              <div className="heroTopLine">
                <div>
                  <div className="heroEyebrow">当前备考科目</div>
                  <h2 className="heroSubjectTitle">{currentSubject?.name ?? '一级注册消防工程师'}</h2>
                </div>

                <div className="modeSegment" role="group" aria-label="刷题反馈模式">
                  <button
                    type="button"
                    aria-pressed={practiceMode === 'exam'}
                    className={practiceMode === 'exam' ? 'active' : ''}
                    onClick={() => onChangePracticeMode('exam')}
                    title="整组做完后统一交卷判分，模拟考场节奏"
                  >
                    <FileTextIcon size={13} />
                    <span>模考</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={practiceMode === 'study'}
                    className={practiceMode === 'study' ? 'active' : ''}
                    onClick={() => onChangePracticeMode('study')}
                    title="每做完一题立刻核对答案并看解析"
                  >
                    <EyeIcon size={13} />
                    <span>逐题看</span>
                  </button>
                </div>
              </div>

              <div className="heroMetricsGrid">
                <div className="heroStatBox">
                  <span className="heroStatLabel">已刷题数</span>
                  <strong className="heroStatValue">
                    {subjectOverview.answered}
                    <small>/{subjectOverview.total}</small>
                  </strong>
                </div>
                <div className="heroStatBox correct">
                  <span className="heroStatLabel">掌握良好</span>
                  <strong className="heroStatValue">
                    {subjectOverview.correctLatest}
                    {subjectOverview.answered > 0 && <small>{subjectOverview.accuracy}%</small>}
                  </strong>
                </div>
                <button
                  type="button"
                  className="heroStatBox wrong clickable"
                  onClick={() => {
                    setBankFilter('current_wrong')
                    setTab('bank')
                  }}
                  title="点击查看待修错题"
                >
                  <span className="heroStatLabel">待修错题</span>
                  <strong className="heroStatValue">{subjectOverview.wrongLatest}</strong>
                </button>
              </div>

              <div className="heroShuffleRow" role="group" aria-label="防记忆洗牌选项">
                <button
                  type="button"
                  className={`shuffleToggleChip${shuffleQuestions ? ' active' : ''}`}
                  aria-pressed={shuffleQuestions}
                  onClick={onToggleShuffleQuestions}
                  title="开练时随机打乱题目顺序，避免记住原卷题号"
                >
                  <ShuffleIcon size={13} />
                  <span>乱序出题</span>
                </button>
                <button
                  type="button"
                  className={`shuffleToggleChip${shuffleOptions ? ' active' : ''}`}
                  aria-pressed={shuffleOptions}
                  onClick={onToggleShuffleOptions}
                  title="每题确定性打乱选项顺序，揭晓答案后自动标注原卷字母"
                >
                  <ShuffleIcon size={13} />
                  <span>选项洗牌</span>
                </button>
              </div>
            </div>
          </div>

          {/* Smart Next Action / Primary Resume Banner */}
          {primaryActiveRun ? (
            <div className="heroEmbeddedResume">{renderResumeBanner(primaryActiveRun, true)}</div>
          ) : (
            !loadingPack &&
            pack && (
              <div className="heroQuickStart">
                <div className="heroQuickStartText">
                  <span className="quickStartIcon">
                    <TargetIcon size={16} />
                  </span>
                  <div>
                    <strong>
                      {subjectOverview.wrongLatest > 0
                        ? `有 ${subjectOverview.wrongLatest} 道待修错题等待巩固`
                        : yearSummaries[0]
                          ? `从 ${yearSummaries[0].year} 年真题开启今日练习`
                          : '开启今日刷题计划'}
                    </strong>
                    <span>
                      {subjectOverview.wrongLatest > 0
                        ? '先练 15 题高效扫盲，配合 AI 复盘记忆更牢'
                        : '随时暂停自动保存进度，支持整卷或单刷多选'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={startQuickSmartPractice}
                >
                  <PlayIcon size={13} />
                  <span>{subjectOverview.wrongLatest > 0 ? '去消错' : '立刻开练'}</span>
                </button>
              </div>
            )
          )}
        </section>

        {/* Additional Unfinished Runs */}
        {extraActiveRuns.length > 0 && (
          <section className="resumeList" aria-label="其他未完成练习">
            {extraActiveRuns.map((run) => renderResumeBanner(run, false))}
          </section>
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
            onClick={() => setTab('annual')}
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
            onClick={() => setTab('kp')}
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
            onClick={() => setTab('bank')}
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
            onClick={() => setTab('search')}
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
            <section className="paperGrid">
            {yearSummaries.map((ys) => {
              const pct =
                ys.eligibleCount > 0 ? Math.round((ys.answeredCount / ys.eligibleCount) * 100) : 0
              const fullRun = ys.latestFullRun
              const scoreRatio =
                fullRun && fullRun.maxScore > 0 ? fullRun.totalScore / fullRun.maxScore : null
              const passed = scoreRatio !== null && scoreRatio >= 0.6
              const subsetInfo =
                ys.latestSubsetRun &&
                (!fullRun || ys.latestSubsetRun.run.settledAt > fullRun.settledAt)
                  ? ys.latestSubsetRun
                  : null
              const unseenCount = Math.max(0, ys.eligibleCount - ys.answeredCount)
              const multiCount = multiCountByYear.get(ys.year) ?? 0
              return (
                <article key={ys.year} className="paperCard">
                  <div className="paperHead">
                    <div className="paperTitleGroup">
                      <span className="paperYearBadge">{ys.year}</span>
                      <div>
                        <h3 className="paperTitle">{ys.year} 年真题卷</h3>
                        <div className="paperSubMeta">
                          已做 {ys.answeredCount}/{ys.eligibleCount} 题
                          {ys.isolatedCount > 0 ? ` · ${ys.isolatedCount} 题待补图` : ''}
                        </div>
                        {subsetInfo && (
                          <div className="paperSubsetMeta">
                            最近练习：{subsetInfo.label} {subsetInfo.run.totalScore}/
                            {subsetInfo.run.maxScore}分
                          </div>
                        )}
                      </div>
                    </div>

                    {fullRun ? (
                      <span className={`scorePill ${passed ? 'pass' : 'warn'}`}>
                        {fullRun.totalScore}/{fullRun.maxScore}分
                      </span>
                    ) : (
                      <span className="paperCountTag">{ys.eligibleCount} 题</span>
                    )}
                  </div>

                  <div className="miniTrack paperProgressTrack" aria-hidden="true">
                    <div className="miniFill" style={{ width: `${pct}%` }} />
                  </div>

                  <div className="paperActionBar">
                    <button
                      type="button"
                      className="btn sm primary paperMainBtn"
                      onClick={() => startAnnualPaper(ys.year, 'all')}
                    >
                      <PlayIcon size={13} />
                      <span>刷整卷</span>
                    </button>

                    {multiCount > 0 && (
                      <button
                        type="button"
                        className="btn sm paperSubBtn multi"
                        onClick={() => startAnnualPaper(ys.year, 'multi')}
                      >
                        仅多选 ({multiCount})
                      </button>
                    )}

                    {ys.wrongLatestCount > 0 ? (
                      <button
                        type="button"
                        className="btn sm paperSubBtn wrong"
                        onClick={() => startAnnualPaper(ys.year, 'wrong')}
                      >
                        错题 ({ys.wrongLatestCount})
                      </button>
                    ) : (
                      ys.answeredCount > 0 &&
                      unseenCount > 0 && (
                        <button
                          type="button"
                          className="btn sm soft paperSubBtn"
                          onClick={() => startAnnualPaper(ys.year, 'unseen')}
                        >
                          未做 ({unseenCount})
                        </button>
                      )
                    )}
                  </div>
                </article>
              )
            })}
          </section>
        ) : tab === 'kp' ? (
          <section>
            <div className="kpToolbar">
              <div className="searchField">
                <SearchIcon size={16} className="searchFieldIcon" />
                <input
                  type="search"
                  className="searchInput"
                  aria-label="搜索讲次或考点关键词"
                  value={kpSearch}
                  onInput={(e) => setKpSearch((e.target as HTMLInputElement).value)}
                  placeholder="搜索讲次或考点关键词，如：自喷、防烟、第12讲…"
                />
                {kpSearch && (
                  <button
                    type="button"
                    className="searchClearBtn"
                    aria-label="清空搜索"
                    onClick={() => setKpSearch('')}
                  >
                    <XIcon size={14} />
                  </button>
                )}
              </div>

              <div className="kpFilterRow">
                <div className="scrollPills" role="group" aria-label="考点课程分类">
                  {kpGroups.map((g) => (
                    <button
                      key={g}
                      type="button"
                      aria-pressed={kpGroup === g}
                      className={`pillTab${kpGroup === g ? ' active' : ''}`}
                      onClick={() => setKpGroup(g)}
                    >
                      {g}
                    </button>
                  ))}
                </div>
                <div className="modeSegment compact" role="group" aria-label="考点完成状态筛选">
                  {(
                    [
                      ['all', '全部'],
                      ['unseen', '仅未做'],
                      ['wrong', '仅错题'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={kpFilter === key}
                      className={kpFilter === key ? 'active' : ''}
                      onClick={() => setKpFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {filteredKps.length === 0 ? (
              <div className="emptyState">当前筛选条件下暂无匹配的讲义考点，换个关键词试试吧。</div>
            ) : (
              <div className="kpList">
                {filteredKps.map((kp) => {
                  const summary = kpSummaries.get(kp.id)!
                  const isSelected = selectedKpIds.includes(kp.id)
                  const doneCount = summary.totalCount - summary.unseenCount
                  const donePct =
                    summary.totalCount > 0 ? Math.round((doneCount / summary.totalCount) * 100) : 0
                  const pages =
                    kp.pageStart !== null
                      ? kp.pageEnd && kp.pageEnd !== kp.pageStart
                        ? `P${kp.pageStart}–P${kp.pageEnd}`
                        : `P${kp.pageStart}`
                      : ''
                  return (
                    <div key={kp.id} className={`kpRow${isSelected ? ' selected' : ''}`}>
                      <button
                        type="button"
                        className="kpSelectBtn"
                        aria-pressed={isSelected}
                        onClick={() => toggleKpSelection(kp.id)}
                      >
                        <span className="kpCheck" aria-hidden="true">
                          <CheckIcon size={13} strokeWidth={2.6} />
                        </span>
                        <span className="kpMain">
                          <span className="kpTitle">{kp.title}</span>
                          <span className="kpSub">
                            <span className="kpMetaChip">{summary.totalCount} 题</span>
                            <span className="kpMetaChip">未做 {summary.unseenCount}</span>
                            {summary.wrongCount > 0 && (
                              <span className="kpMetaChip wrong">错题 {summary.wrongCount}</span>
                            )}
                            {pages && (
                              <span className="kpMetaChip page">
                                <BookmarkIcon size={11} />
                                {pages}
                              </span>
                            )}
                          </span>
                          <span className="miniTrack kpMiniTrack" aria-hidden="true">
                            <span className="miniFill" style={{ width: `${donePct}%` }} />
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="btn sm soft kpStartBtn"
                        onClick={() => startSingleKp(kp.id, kp.title)}
                      >
                        <span>刷本讲</span>
                        <ChevronRightIcon size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            {selectedKpIds.length > 0 && (
              <div className="stickySelectionBar">
                <div className="stickySelectionInfo">
                  已选 <b>{selectedKpIds.length}</b> 讲 · 共 <b>{selectedKpQuestions.length}</b> 题
                </div>
                <div className="stickySelectionActions">
                  <button
                    type="button"
                    className="btn sm ghost"
                    onClick={() => setSelectedKpIds([])}
                  >
                    清空
                  </button>
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={selectedKpQuestions.length === 0}
                    onClick={startSelectedKps}
                  >
                    <span>合并开练</span>
                    <ChevronRightIcon size={14} />
                  </button>
                </div>
              </div>
            )}
          </section>
        ) : tab === 'bank' ? (
          <section>
            <div className="sectionCard bankHeaderCard">
              <div className="pillTabs" role="group" aria-label="错题与笔记筛选">
                {(
                  [
                    ['current_wrong', `待修错题 (${bankCounts.currentWrong})`],
                    ['all_wrong', `历史曾错 (${bankCounts.allWrong})`],
                    ['wrong_only', `错选 (${bankCounts.wrongOnly})`],
                    ['omission_only', `少选 (${bankCounts.omissionOnly})`],
                    ['with_notes', `笔记题 (${bankCounts.withNotes})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={bankFilter === key}
                    className={`pillTab${bankFilter === key ? ' active' : ''}`}
                    onClick={() => setBankFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="settingsActions">
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={bankQuestions.length === 0}
                  onClick={() => startBankPractice()}
                >
                  <PlayIcon size={13} />
                  <span>全部重练（{bankQuestions.length} 题）</span>
                </button>
                {bankQuestions.length > 10 && (
                  <button
                    type="button"
                    className="btn sm soft"
                    onClick={() => startBankPractice(10)}
                  >
                    先练 10 题
                  </button>
                )}
                {bankQuestions.length > 20 && (
                  <button
                    type="button"
                    className="btn sm soft"
                    onClick={() => startBankPractice(20)}
                  >
                    先练 20 题
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm ai"
                  disabled={bankQuestions.length === 0}
                  onClick={handleCopyBankReview}
                >
                  <SparklesIcon size={14} />
                  <span>复制 AI 复盘</span>
                </button>
              </div>
            </div>

            {bankQuestions.length === 0 ? (
              <div className="emptyState" style={{ marginTop: 14 }}>
                目前还没有符合条件的题目。去刷一组真题，你的错题与思考笔记会自动沉淀在这里！
              </div>
            ) : (
              <div className="bankList">
                {bankQuestions.slice(0, 60).map((q) => {
                  const st = stats.get(q.canonicalId)
                  const note = progress.questionNotes[String(q.canonicalId)]?.text?.trim()
                  return (
                    <article key={q.id} className="bankItem">
                      <div className="bankItemHead">
                        <div className="bankHeadLeft">
                          <span
                            className={`typeBadge ${q.type === 'multiple_choice' ? 'multi' : 'single'}`}
                          >
                            {q.type === 'multiple_choice' ? '多选' : '单选'}
                          </span>
                          <span className="bankSource">{q.sourceLabel}</span>
                        </div>
                        {st && (
                          <span className="bankStatText">
                            作答 {st.attemptCount} 次 · 错 {st.wrongCount}
                            {st.omissionCount > 0 ? ` · 少选 ${st.omissionCount}` : ''}
                          </span>
                        )}
                      </div>
                      <div className="bankStem">{q.stem}</div>
                      {note && (
                        <div className="bankNotePreview">
                          <EditNoteIcon size={13} className="bankNoteIcon" />
                          <span>{note}</span>
                        </div>
                      )}
                    </article>
                  )
                })}
                {bankQuestions.length > 60 && (
                  <div className="emptyState">
                    仅预览前 60 题，点击上方「全部重练」可练习全部 {bankQuestions.length} 题。
                  </div>
                )}
              </div>
            )}
          </section>
        ) : (
          <section>
            <div className="sectionCard bankHeaderCard">
              <div className="searchField">
                <SearchIcon size={16} className="searchFieldIcon" />
                <input
                  type="search"
                  className="searchInput"
                  aria-label="全题库关键词检索"
                  value={searchQuery}
                  onInput={(e) => {
                    setSearchQuery((e.target as HTMLInputElement).value)
                    setSearchExpandedIds({})
                  }}
                  placeholder="搜题干、选项、解析或笔记，支持空格多词如：防火间距 厂房…"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="searchClearBtn"
                    aria-label="清空检索关键词"
                    onClick={() => {
                      setSearchQuery('')
                      setSearchExpandedIds({})
                    }}
                  >
                    <XIcon size={14} />
                  </button>
                )}
              </div>

              <div className="searchHotChips" aria-label="常用规范关键词">
                <span className="searchHotLabel">高频规范：</span>
                {HOT_FIRE_SEARCH_KEYWORDS.map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    className={`pillTab${searchQuery.trim() === kw ? ' active' : ''}`}
                    onClick={() => {
                      setSearchQuery(kw)
                      setSearchExpandedIds({})
                    }}
                  >
                    {kw}
                  </button>
                ))}
              </div>

              <div className="searchFilterControls">
                <div className="scrollPills" role="group" aria-label="检索范围">
                  {(
                    [
                      ['all', '全部字段'],
                      ['stem_options', '题干与选项'],
                      ['explanation', '仅解析'],
                      ['notes', '仅笔记'],
                    ] as const
                  ).map(([scopeKey, label]) => (
                    <button
                      key={scopeKey}
                      type="button"
                      aria-pressed={searchScope === scopeKey}
                      className={`pillTab${searchScope === scopeKey ? ' active' : ''}`}
                      onClick={() => setSearchScope(scopeKey)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="modeSegment compact" role="group" aria-label="按题型筛选">
                  {(
                    [
                      ['all', '全题型'],
                      ['single_choice', '单选'],
                      ['multiple_choice', '多选'],
                    ] as const
                  ).map(([tKey, label]) => (
                    <button
                      key={tKey}
                      type="button"
                      aria-pressed={searchType === tKey}
                      className={searchType === tKey ? 'active' : ''}
                      onClick={() => setSearchType(tKey)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="scrollPills" role="group" aria-label="按年份筛选">
                <button
                  type="button"
                  aria-pressed={searchYear === 'all'}
                  className={`pillTab${searchYear === 'all' ? ' active' : ''}`}
                  onClick={() => setSearchYear('all')}
                >
                  全部年份
                </button>
                {pack.years.map((yr) => (
                  <button
                    key={yr}
                    type="button"
                    aria-pressed={searchYear === yr}
                    className={`pillTab${searchYear === yr ? ' active' : ''}`}
                    onClick={() => setSearchYear(yr)}
                  >
                    {yr}
                  </button>
                ))}
              </div>

              {searchTokens.length > 0 && (
                <div className="settingsActions">
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={searchMatches.length === 0}
                    onClick={() => startSearchPractice()}
                  >
                    <PlayIcon size={13} />
                    <span>组卷刷全部（{searchMatches.length} 题）</span>
                  </button>
                  {searchMatches.length > 20 && (
                    <button
                      type="button"
                      className="btn sm soft"
                      onClick={() => startSearchPractice(20)}
                    >
                      刷前 20 题
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn sm ai"
                    disabled={searchMatches.length === 0}
                    onClick={handleCopySearchReview}
                  >
                    <SparklesIcon size={14} />
                    <span>复制 AI 横向复盘</span>
                  </button>
                </div>
              )}
            </div>

            {searchTokens.length === 0 ? (
              <div className="emptyState" style={{ marginTop: 14 }}>
                输入规范数字或考点词（如「防火间距」「高位消防水箱」「200mm」），可跨年份离线检索全科真题并一键组卷对比。
              </div>
            ) : searchMatches.length === 0 ? (
              <div className="emptyState" style={{ marginTop: 14 }}>
                当前筛选条件下未检索到匹配题目，可尝试减少关键词或切换「全部字段」。
              </div>
            ) : (
              <div className="bankList">
                {searchMatches.slice(0, 60).map((match) => {
                  const q = match.question
                  const st = stats.get(q.canonicalId)
                  const expanded = Boolean(searchExpandedIds[q.id])
                  return (
                    <article key={q.id} className="bankItem">
                      <div className="bankItemHead">
                        <div className="bankHeadLeft">
                          <span
                            className={`typeBadge ${q.type === 'multiple_choice' ? 'multi' : 'single'}`}
                          >
                            {q.type === 'multiple_choice' ? '多选' : '单选'}
                          </span>
                          <span className="bankSource">{q.sourceLabel}</span>
                          <span className="searchMatchBadges">
                            {match.matchedFields.map((field) => (
                              <span key={field} className="searchFieldBadge">
                                命中{MATCH_FIELD_LABELS[field]}
                              </span>
                            ))}
                          </span>
                        </div>
                        {st && st.attemptCount > 0 && (
                          <span className="bankStatText">
                            作答 {st.attemptCount} 次 · 错 {st.wrongCount}
                          </span>
                        )}
                      </div>

                      <div className="bankStem">{renderHighlighted(q.stem)}</div>

                      {match.snippet && match.snippetField && (
                        <div className="searchSnippet">
                          <strong>{MATCH_FIELD_LABELS[match.snippetField]}：</strong>
                          {renderHighlighted(match.snippet)}
                        </div>
                      )}

                      <div className="searchCardActions">
                        <button
                          type="button"
                          className="btn sm soft"
                          aria-expanded={expanded}
                          onClick={() =>
                            setSearchExpandedIds((prev) => ({ ...prev, [q.id]: !prev[q.id] }))
                          }
                        >
                          <span>{expanded ? '收起解析' : '查看答案与解析'}</span>
                          <ChevronDownIcon size={14} className={expanded ? 'rotated' : undefined} />
                        </button>
                        <button
                          type="button"
                          className="btn sm ghost"
                          onClick={() =>
                            onStartRun({
                              title: `检索单题 · ${q.sourceLabel}`,
                              subtitle: `${pack.subject.shortName} · 1 题`,
                              scopeKind: 'search',
                              questionIds: [q.id],
                            })
                          }
                        >
                          <PlayIcon size={12} />
                          <span>单题开练</span>
                        </button>
                      </div>

                      {expanded && (
                        <div className="searchExpandPanel">
                          <div className="searchExpandOptions">
                            {q.options.map((opt) => (
                              <div key={opt.id} className="searchExpandOpt">
                                <b>{opt.id}.</b> {renderHighlighted(opt.text)}
                              </div>
                            ))}
                          </div>
                          <div className="searchExpandAns">
                            参考答案：
                            <b>{formatCorrectAnswer(q.correctOptionIds, q.acceptedAnswerSets)}</b>
                          </div>
                          {q.explanation.trim() && (
                            <p className="searchExpandExp">{renderHighlighted(q.explanation.trim())}</p>
                          )}
                          {match.noteText && (
                            <div className="bankNotePreview">
                              <EditNoteIcon size={13} className="bankNoteIcon" />
                              <span>{renderHighlighted(match.noteText)}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  )
                })}
                {searchMatches.length > 60 && (
                  <div className="emptyState">
                    仅预览前 60 题，点击上方「组卷刷全部」可练习全部 {searchMatches.length} 题。
                  </div>
                )}
              </div>
            )}
          </section>
        )}
        </div>
      </div>
    </main>
  )
}
