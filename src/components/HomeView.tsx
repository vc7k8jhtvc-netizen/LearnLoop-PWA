import { lazy, Suspense } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { HomeTabId } from '../hooks/useHashRoute'
import { adaptiveReviewEmptyHint } from '../lib/adaptive'
import { collectRunsOutsideSubjects } from '../lib/examFocus'
import type { CanonicalQuestionStat, ManifestSubject, PracticeMode, SubjectPack, SyncableProgress } from '../types'
import { ActionDialog } from './ActionDialog'
import {
  BookOpenIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EditNoteIcon,
  LayersIcon,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
} from './Icons'
import type { LectureOpenRequest } from './LectureDrawer'
import { KnowledgePointsTab } from './home/KnowledgePointsTab'
import { ExamCountdownBanner } from './home/ExamCountdownBanner'
import { LearningHeroCard, PracticePrefsPanel, ResumeRunCard, countActiveAnswered } from './home/LearningHeroCard'
import { useHomeDashboard, type HomeStartRunInput } from './home/useHomeDashboard'
import { useSubjectBankFilter } from './home/useSubjectBankFilter'
import { useIsDesktop } from './practice/usePracticeOverlays'

const FullTextSearchTab = lazy(() => import('./home/FullTextSearchTab').then((m) => ({ default: m.FullTextSearchTab })))
const AnnualPapersTab = lazy(() => import('./home/AnnualPapersTab').then((m) => ({ default: m.AnnualPapersTab })))
const WrongBankTab = lazy(() => import('./home/WrongBankTab').then((m) => ({ default: m.WrongBankTab })))

const SCOPE_TABS = [
  { id: 'kp', label: '跟随讲义', Icon: LayersIcon },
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
  instantCheckSingleChoice?: boolean
  onChangePracticeMode: (mode: PracticeMode) => void
  onToggleShuffleQuestions: () => void
  onToggleShuffleOptions: () => void
  onToggleInstantCheckSingleChoice?: () => void
  onToggleStar?: (canonicalId: number) => void
  onStartRun: (opts: HomeStartRunInput) => void
  onOpenSettledRun?: (runId: string, jumpToPending?: boolean) => void
  initialTab?: HomeTabId
  onTabChange?: (tab: HomeTabId) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onOpenTableDrill?: (triggerEl?: HTMLElement | null) => void
  starredTableCount?: number
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
  onAbandonRuns?: (runIds: string[]) => void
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
  instantCheckSingleChoice = false,
  onChangePracticeMode,
  onToggleShuffleQuestions,
  onToggleShuffleOptions,
  onToggleInstantCheckSingleChoice,
  onToggleStar,
  onStartRun,
  onOpenSettledRun,
  initialTab,
  onTabChange,
  onOpenLecture,
  onOpenTableDrill,
  starredTableCount = 0,
  onResumeRun,
  onAbandonRun,
  onAbandonRuns,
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
  const [bankFilter, setBankFilter] = useSubjectBankFilter(currentSubjectCode)
  const [extraRunsOpen, setExtraRunsOpen] = useState(false)
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [batchAbandonTrigger, setBatchAbandonTrigger] = useState<HTMLButtonElement | null>(null)
  const isTabletOrDesktop = useIsDesktop('(min-width: 768px)')
  const isCompactMobileHero = !isTabletOrDesktop && tab !== 'kp'
  const subjectTabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const scopeTabRefs = useRef<Partial<Record<HomeTab, HTMLButtonElement | null>>>({})
  const pageMainRef = useRef<HTMLElement | null>(null)
  const scopeBarRef = useRef<HTMLDivElement>(null)

  const {
    activeRuns,
    pendingSettledRuns,
    pendingSubjectiveTotal,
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

  const prefsSummary = [
    practiceMode === 'study' ? '逐题看' : '模考',
    practiceMode === 'study' && instantCheckSingleChoice && '即核',
    shuffleQuestions && '乱序',
    shuffleOptions && '洗牌',
  ]
    .filter(Boolean)
    .join(' · ')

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

  const hasSubjectSwitcher = subjects.length > 1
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
  const hiddenActiveRuns = useMemo(
    () =>
      collectRunsOutsideSubjects(progress.activeRuns, subjects).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    [progress.activeRuns, subjects],
  )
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
        {hasSubjectSwitcher && (
          <div
            className="subjectSegment"
            role="tablist"
            aria-label="选择科目"
            style={{
              '--subject-cols': Math.max(1, Math.min(subjects.length, 4)),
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

      {currentSubject?.exam === '中级注册安全工程师' && <ExamCountdownBanner examName={currentSubject.exam} />}

      {hiddenActiveRuns.length > 0 && (
        <section className="hiddenDraftBanner" aria-label="已隐藏科目的进行中练习">
          <div className="hiddenDraftBannerHead">
            <strong>已隐藏科目还有 {hiddenActiveRuns.length} 份未完成练习</strong>
            <span>继续练习不会自动恢复显示该科目</span>
          </div>
          <div className="hiddenDraftBannerList">
            {hiddenActiveRuns.map((run) => (
              <div key={run.id} className="hiddenDraftBannerItem">
                <div className="hiddenDraftBannerText">
                  <span className="hiddenDraftBannerTitle">{run.title}</span>
                  <span className="hiddenDraftBannerMeta">
                    {packs?.[run.subjectCode ?? '']?.subject.shortName ?? run.subjectCode ?? '已隐藏科目'} · 已答{' '}
                    {countActiveAnswered(run)} / {run.questionIds.length} 题
                  </span>
                </div>
                <button type="button" className="btn sm primary" onClick={() => onResumeRun(run.id)}>
                  继续练习
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <div
        id="subject-dashboard-panel"
        role={hasSubjectSwitcher ? 'tabpanel' : undefined}
        aria-labelledby={hasSubjectSwitcher && currentSubject ? `subject-tab-${currentSubject.code}` : undefined}
      >
        <LearningHeroCard
          currentSubject={currentSubject}
          subjectOverview={subjectOverview}
          adaptiveReviewCount={adaptiveReview.questions.length}
          adaptiveReviewHint={adaptiveReviewHint}
          practiceMode={practiceMode}
          shuffleQuestions={shuffleQuestions}
          shuffleOptions={shuffleOptions}
          instantCheckSingleChoice={instantCheckSingleChoice}
          prefsOpen={prefsOpen}
          onTogglePrefs={() => setPrefsOpen((v) => !v)}
          hidePrefs={isCompactMobileHero}
          compactMobile={!isTabletOrDesktop}
          primaryActiveRun={primaryActiveRun}
          onChangePracticeMode={onChangePracticeMode}
          onToggleShuffleQuestions={onToggleShuffleQuestions}
          onToggleShuffleOptions={onToggleShuffleOptions}
          onToggleInstantCheckSingleChoice={onToggleInstantCheckSingleChoice}
          onOpenWrongBank={() => {
            setBankFilter('current_wrong')
            openLearningTab('bank')
          }}
          onOpenCatalog={() => openLearningTab('kp')}
          onStartAdaptiveReview={!loadingPack && adaptiveReview.questions.length > 0 ? startAdaptiveReview : undefined}
          onStartMockExam={
            !loadingPack && eligibleQuestions.length >= 20 ? (strategy) => startMockExam(strategy) : undefined
          }
          onResumeRun={onResumeRun}
          onAbandonRun={onAbandonRun}
        />

        {/* 移动端非「跟随讲义」页签：Hero 收成一行进度条，把首屏让给页签内容 */}
        {tab !== 'kp' && (
          <>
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
                {isCompactMobileHero && (
                  <button
                    type="button"
                    className={`heroPrefsTrigger compact${prefsOpen ? ' open' : ''}`}
                    aria-expanded={prefsOpen}
                    aria-controls="hero-practice-prefs"
                    onClick={() => setPrefsOpen((v) => !v)}
                  >
                    <SettingsIcon size={15} />
                    <span>{prefsSummary}</span>
                    <ChevronDownIcon size={13} className="heroPrefsChevron" />
                  </button>
                )}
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
            {isCompactMobileHero && prefsOpen && (
              <PracticePrefsPanel
                practiceMode={practiceMode}
                shuffleQuestions={shuffleQuestions}
                shuffleOptions={shuffleOptions}
                instantCheckSingleChoice={instantCheckSingleChoice}
                onChangePracticeMode={onChangePracticeMode}
                onToggleShuffleQuestions={onToggleShuffleQuestions}
                onToggleShuffleOptions={onToggleShuffleOptions}
                onToggleInstantCheckSingleChoice={onToggleInstantCheckSingleChoice}
              />
            )}
          </>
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
                <div className="extraResumeBatchBar">
                  <span className="extraResumeBatchHint">保留当前首选草稿，可一键清理以下其余草稿</span>
                  <button
                    type="button"
                    className="btn sm ghost dangerText"
                    onClick={(e) => setBatchAbandonTrigger(e.currentTarget)}
                  >
                    清空这 {extraActiveRuns.length} 份草稿
                  </button>
                </div>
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

        {pendingSettledRuns.length > 0 && onOpenSettledRun && (
          <button
            type="button"
            className="pendingReviewBanner"
            onClick={() => onOpenSettledRun(pendingSettledRuns[0].id, true)}
          >
            <span className="pendingReviewBannerText">
              <strong>有 {pendingSubjectiveTotal} 道主观题待自评</strong>
              <span>
                最近：「{pendingSettledRuns[0].title}」
                {pendingSettledRuns.length > 1 ? ` 等 ${pendingSettledRuns.length} 份答卷` : ''}
              </span>
            </span>
            <span className="pendingReviewBannerAction">
              <span>去批改</span>
              <ChevronRightIcon size={15} />
            </span>
          </button>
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
                subjectCode={currentSubjectCode}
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
                />
              </Suspense>
            )}
          </Suspense>
        </div>
      </div>

      {batchAbandonTrigger && extraActiveRuns.length > 0 && (
        <ActionDialog
          title="清空其余未完成草稿"
          description={`确定清空这 ${extraActiveRuns.length} 份未完成练习草稿吗？当前首选草稿会保留，已清空草稿无法恢复。`}
          triggerEl={batchAbandonTrigger}
          fallbackRestoreRef={pageMainRef}
          onClose={() => setBatchAbandonTrigger(null)}
        >
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setBatchAbandonTrigger(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                const ids = extraActiveRuns.map((r) => r.id)
                setBatchAbandonTrigger(null)
                setExtraRunsOpen(false)
                if (onAbandonRuns) {
                  onAbandonRuns(ids)
                } else {
                  for (const id of ids) onAbandonRun(id)
                }
              }}
            >
              确认清空
            </button>
          </div>
        </ActionDialog>
      )}
    </main>
  )
}
