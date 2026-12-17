import { lazy, Suspense } from 'preact/compat'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { HomeTabId } from '../hooks/useHashRoute'
import { copyAsyncTextToClipboard } from '../lib/clipboard'
import { adaptiveReviewEmptyHint } from '../lib/adaptive'
import type {
  CanonicalQuestionStat,
  ManifestSubject,
  PracticeMode,
  Question,
  SubjectPack,
  SyncableProgress,
} from '../types'
import { BookOpenIcon, ChevronDownIcon, EditNoteIcon, LayersIcon, PlayIcon, RefreshIcon, SearchIcon } from './Icons'
import type { LectureOpenRequest } from './LectureDrawer'
import { KnowledgePointsTab } from './home/KnowledgePointsTab'
import { LearningHeroCard, ResumeRunCard, countActiveAnswered } from './home/LearningHeroCard'
import type { BankFilterMode } from './home/WrongBankTab'
import type { CrossSubjectSearchHit } from './home/search/searchShared'
import { useHomeDashboard, type HomeStartRunInput } from './home/useHomeDashboard'

const FullTextSearchTab = lazy(() => import('./home/FullTextSearchTab').then((m) => ({ default: m.FullTextSearchTab })))
const AnnualPapersTab = lazy(() => import('./home/AnnualPapersTab').then((m) => ({ default: m.AnnualPapersTab })))
const WrongBankTab = lazy(() => import('./home/WrongBankTab').then((m) => ({ default: m.WrongBankTab })))

const SCOPE_TABS = [
  { id: 'kp', label: '按讲义出题', Icon: LayersIcon },
  { id: 'annual', label: '历年真题', Icon: BookOpenIcon },
  { id: 'bank', label: '错题笔记', Icon: EditNoteIcon },
  { id: 'search', label: '全库检索', Icon: SearchIcon },
] as const
type HomeTab = HomeTabId

interface Props {
  subjects: ManifestSubject[]
  currentSubjectCode: string
  onSelectSubject: (code: string) => void
  pack: SubjectPack | null
  packs?: Record<string, SubjectPack>
  loadingPack: boolean
  packError?: string | null
  onRetryLoadPacks?: () => void
  onEnsureAllSubjectsLoaded?: () => void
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
  onStartRun: (opts: HomeStartRunInput) => void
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
  onEnsureAllSubjectsLoaded,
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

  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    const warm = () => {
      void import('./home/homeReviewExport').catch(() => {})
    }
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(warm, { timeout: 2500 })
      return () => win.cancelIdleCallback?.(id)
    }
    const timer = window.setTimeout(warm, 800)
    return () => window.clearTimeout(timer)
  }, [])

  const [kpSelectionCount, setKpSelectionCount] = useState(0)
  const [bankFilter, setBankFilter] = useState<BankFilterMode>('current_wrong')
  const [extraRunsOpen, setExtraRunsOpen] = useState(false)
  const subjectTabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const scopeTabRefs = useRef<Partial<Record<HomeTab, HTMLButtonElement | null>>>({})
  const pageMainRef = useRef<HTMLElement | null>(null)
  const scopeBarRef = useRef<HTMLDivElement>(null)

  const {
    activeRuns,
    eligibleQuestions,
    subjectOverview,
    adaptiveStats,
    adaptiveReview,
    yearSummaries,
    bankCounts,
    currentMistakeAnnotations,
    startAnnualPaper,
    startMockExam,
    startAdaptiveReview,
  } = useHomeDashboard({
    currentSubjectCode,
    pack,
    progress,
    stats,
    onStartRun,
    onNotify,
  })

  const adaptiveReviewHint = !loadingPack && pack ? adaptiveReviewEmptyHint(adaptiveReview) : undefined

  function handleSelectTab(nextTab: HomeTab) {
    if (nextTab !== 'kp') setKpSelectionCount(0)
    setTab(nextTab)
    onTabChange?.(nextTab)
    requestAnimationFrame(() => {
      const bar = scopeBarRef.current
      if (!bar) return
      const rect = bar.getBoundingClientRect()
      // 页签条已吸顶或滚出视口时，切页签后把它带回视野，避免落点停在半截列表
      if (rect.top < 0 || rect.top > window.innerHeight - 80) {
        bar.scrollIntoView({ block: 'start' })
      }
    })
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

  async function copyQuestionsForReview(
    targetQuestions: readonly Question[],
    runTitle: string,
    scopeLabel: string,
    opts?: { batchIndex?: number; targetPack?: SubjectPack; template?: string },
  ) {
    if (!(opts?.targetPack ?? pack) || targetQuestions.length === 0) return
    let loadFailed = false
    let noEntries = false
    let resultCount = 0
    const textPromise = import('./home/homeReviewExport')
      .catch(() => {
        loadFailed = true
        throw new Error('CHUNK_LOAD_FAILED')
      })
      .then(({ buildHomeQuestionsReviewText }) => {
        const built = buildHomeQuestionsReviewText(
          { pack, progress, stats, statsBySubject, currentMistakeAnnotations },
          targetQuestions,
          runTitle,
          scopeLabel,
          opts,
        )
        if (!built || built.count === 0) {
          noEntries = true
          throw new Error('NO_REVIEW_QUESTIONS')
        }
        resultCount = built.count
        return built.text
      })
    const ok = await copyAsyncTextToClipboard(textPromise)
    if (loadFailed) {
      onNotify('复盘导出模块加载失败，请联网重试或刷新页面', 'error')
      return
    }
    if (noEntries) {
      onNotify('没有符合条件的题目可复制', 'info')
      return
    }
    onNotify(
      ok ? `已复制 ${resultCount} 题 AI 复盘内容，粘贴给任意 AI 即可` : '复制失败，请检查浏览器剪贴板权限',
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
    let loadFailed = false
    let noEntries = false
    let resultCount = 0
    const textPromise = import('./home/homeReviewExport')
      .catch(() => {
        loadFailed = true
        throw new Error('CHUNK_LOAD_FAILED')
      })
      .then(({ buildHomeCrossSubjectSearchReviewText }) => {
        const built = buildHomeCrossSubjectSearchReviewText(
          { progress, stats, statsBySubject },
          hits,
          runTitle,
          scopeLabel,
          opts,
        )
        if (!built || built.count === 0) {
          noEntries = true
          throw new Error('NO_REVIEW_QUESTIONS')
        }
        resultCount = built.count
        return built.text
      })
    const ok = await copyAsyncTextToClipboard(textPromise)
    if (loadFailed) {
      onNotify('复盘导出模块加载失败，请联网重试或刷新页面', 'error')
      return
    }
    if (noEntries) {
      onNotify('没有符合条件的题目可复制', 'info')
      return
    }
    onNotify(
      ok ? `已复制 ${resultCount} 题跨科 AI 复盘内容，粘贴给任意 AI 即可` : '复制失败，请检查浏览器剪贴板权限',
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
  const activeAnswered = countActiveAnswered(primaryActiveRun)
  const heroTotalPool = subjectOverview.total || currentSubject?.eligibleCount || 0

  return (
    <main
      ref={pageMainRef}
      tabIndex={-1}
      className={`pageWrap homePage homeTab-${tab}${kpSelectionCount > 0 && tab === 'kp' ? ' withStickyBar' : ''}`}
    >
      <header className="pageHeader homePageHeader">
        <h1 className="pageTitle homePageTitle">学习工作台</h1>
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
                    <span>{sub.eligibleCount} 题</span>
                    <span className="subjectSegMetaKp"> · {sub.kpCount} 考点</span>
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
          adaptiveReviewHint={adaptiveReviewHint}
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
          onStartMockExam={
            !loadingPack && eligibleQuestions.length >= 20 ? (strategy) => void startMockExam(strategy) : undefined
          }
          onResumeRun={onResumeRun}
          onAbandonRun={onAbandonRun}
        />

        {/* 移动端非「按讲义出题」页签：Hero 收成一行进度条，把首屏让给页签内容 */}
        {tab !== 'kp' && (
          <div className="heroCompactStrip">
            <div className="heroCompactMain">
              <span className="heroCompactTitle">
                {primaryActiveRun ? primaryActiveRun.title : (currentSubject?.name ?? '学习进度')}
              </span>
              <span className="heroCompactMeta">
                {primaryActiveRun
                  ? `未完成练习 · 已答 ${activeAnswered} / ${primaryActiveRun.questionIds.length} 题`
                  : `科目进度 · 已刷 ${subjectOverview.answered} / ${heroTotalPool} 题 · ${
                      subjectOverview.answered > 0 ? `正确率 ${Math.round(subjectOverview.accuracy)}%` : '尚未作答'
                    }`}
              </span>
            </div>
            <div className="heroCompactActions">
              {primaryActiveRun ? (
                <button type="button" className="btn primary sm" onClick={() => onResumeRun(primaryActiveRun.id)}>
                  <PlayIcon size={14} />
                  <span>继续刷题</span>
                </button>
              ) : !loadingPack && adaptiveReview.questions.length > 0 ? (
                <button type="button" className="btn primary sm" onClick={startAdaptiveReview}>
                  <PlayIcon size={14} />
                  <span>今日温故 {adaptiveReview.questions.length}</span>
                </button>
              ) : null}
            </div>
          </div>
        )}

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
            </button>
          ))}
        </div>

        <div id="home-scope-panel" role="tabpanel" aria-labelledby={`home-scope-tab-${tab}`}>
          <Suspense
            fallback={
              <div className="skeletonCard" role="status" aria-live="polite">
                <span className="srOnly">正在加载当前功能…</span>
                <span className="skeletonLine title" aria-hidden="true" />
                <span className="skeletonLine wide" aria-hidden="true" />
                <span className="skeletonLine mid" aria-hidden="true" />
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
              <div className="skeletonCard" role="status" aria-live="polite">
                <span className="srOnly">正在加载本地离线题库…</span>
                <span className="skeletonLine title" aria-hidden="true" />
                <span className="skeletonLine wide" aria-hidden="true" />
                <span className="skeletonLine mid" aria-hidden="true" />
                <span className="skeletonLine short" aria-hidden="true" />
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
                  <div className="skeletonCard" role="status" aria-live="polite">
                    <span className="srOnly">正在加载全库检索…</span>
                    <span className="skeletonLine title" aria-hidden="true" />
                    <span className="skeletonLine wide" aria-hidden="true" />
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
                  onEnsureAllSubjectsLoaded={onEnsureAllSubjectsLoaded}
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
