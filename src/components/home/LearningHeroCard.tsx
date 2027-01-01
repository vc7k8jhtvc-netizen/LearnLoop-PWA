import { useRef, useState } from 'preact/hooks'
import type { ActiveRun, ManifestSubject, PracticeMode } from '../../types'
import { ActionDialog } from '../ActionDialog'
import {
  BookOpenIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  EditNoteIcon,
  EyeIcon,
  FileTextIcon,
  PlayIcon,
  SettingsIcon,
  ShuffleIcon,
} from '../Icons'
import { MockExamDialog } from './MockExamDialog'
export { ResumeRunCard } from './ResumeRunCard'

export interface SubjectOverviewMetrics {
  total: number
  answered: number
  correctLatest: number
  wrongLatest: number
  accuracy: number
  pct: number
}

export interface HeroTelemetryDerived {
  totalPool: number
  remainingCount: number
  clampedPct: number
  clampedAccuracy: number
  correctBankPct: number
  wrongBankPct: number
  wrongRatioPct: number
  allWrongCleared: boolean
}

export function computeHeroTelemetry(overview: SubjectOverviewMetrics, fallbackTotal = 0): HeroTelemetryDerived {
  const totalPool = overview.total || fallbackTotal || 0
  const remainingCount = Math.max(0, totalPool - overview.answered)
  const clampedPct = Math.max(0, Math.min(100, overview.pct))
  const clampedAccuracy = Math.max(0, Math.min(100, overview.accuracy))
  const correctBankPct = totalPool > 0 ? Math.min(100, Math.round((overview.correctLatest / totalPool) * 1000) / 10) : 0
  const wrongBankPct =
    totalPool > 0
      ? Math.min(Math.max(0, 100 - correctBankPct), Math.round((overview.wrongLatest / totalPool) * 1000) / 10)
      : 0
  const wrongRatioPct =
    overview.answered > 0 ? Math.max(0, Math.min(100, Math.round((overview.wrongLatest / overview.answered) * 100))) : 0
  const allWrongCleared = overview.answered > 0 && overview.wrongLatest === 0
  return {
    totalPool,
    remainingCount,
    clampedPct,
    clampedAccuracy,
    correctBankPct,
    wrongBankPct,
    wrongRatioPct,
    allWrongCleared,
  }
}

export function countActiveAnswered(run?: ActiveRun): number {
  if (!run) return 0
  return Object.values(run.drafts).filter(
    (d) =>
      d.selected.length > 0 ||
      Boolean(d.textAnswer?.trim()) ||
      d.gradingStatus === 'self' ||
      d.gradingStatus === 'ai_assisted',
  ).length
}

const RING_CX = 66
const RING_CY = 66
const RING_OUTER_R = 54
const RING_INNER_R = 42
const RING_TICKS = Array.from({ length: 12 }, (_, idx) => idx * 30 - 90)

function polarRingPoint(r: number, deg: number): { x: number; y: number } {
  const rad = (deg * Math.PI) / 180
  return {
    x: Math.round((RING_CX + r * Math.cos(rad)) * 100) / 100,
    y: Math.round((RING_CY + r * Math.sin(rad)) * 100) / 100,
  }
}

export interface PracticePrefsPanelProps {
  id?: string
  practiceMode: PracticeMode
  shuffleQuestions: boolean
  shuffleOptions: boolean
  instantCheckSingleChoice?: boolean
  onChangePracticeMode: (mode: PracticeMode) => void
  onToggleShuffleQuestions: () => void
  onToggleShuffleOptions: () => void
  onToggleInstantCheckSingleChoice?: () => void
}

export function PracticePrefsPanel({
  id = 'hero-practice-prefs',
  practiceMode,
  shuffleQuestions,
  shuffleOptions,
  instantCheckSingleChoice = false,
  onChangePracticeMode,
  onToggleShuffleQuestions,
  onToggleShuffleOptions,
  onToggleInstantCheckSingleChoice,
}: PracticePrefsPanelProps) {
  return (
    <div id={id} className="heroPrefsPanel">
      <div className="modeSegment compact" role="group" aria-label="刷题反馈模式">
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
        {practiceMode === 'study' && onToggleInstantCheckSingleChoice && (
          <button
            type="button"
            className={`shuffleToggleChip${instantCheckSingleChoice ? ' active' : ''}`}
            aria-pressed={instantCheckSingleChoice}
            onClick={onToggleInstantCheckSingleChoice}
            title="逐题看模式下点击单选题选项立即核对答案"
          >
            <CheckCircleIcon size={13} />
            <span>单选即核</span>
          </button>
        )}
      </div>
    </div>
  )
}

interface LearningHeroCardProps {
  currentSubject?: ManifestSubject
  subjectOverview: SubjectOverviewMetrics
  adaptiveReviewCount: number
  adaptiveReviewHint?: string
  practiceMode: PracticeMode
  shuffleQuestions: boolean
  shuffleOptions: boolean
  instantCheckSingleChoice?: boolean
  prefsOpen?: boolean
  onTogglePrefs?: () => void
  hidePrefs?: boolean
  compactMobile?: boolean
  primaryActiveRun?: ActiveRun
  onChangePracticeMode: (mode: PracticeMode) => void
  onToggleShuffleQuestions: () => void
  onToggleShuffleOptions: () => void
  onToggleInstantCheckSingleChoice?: () => void
  onOpenWrongBank: () => void
  onOpenCatalog: () => void
  onStartAdaptiveReview?: () => void
  onStartMockExam?: (strategy: 'balanced' | 'weak_first') => void | Promise<void>
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
}

export function LearningHeroCard({
  currentSubject,
  subjectOverview,
  adaptiveReviewCount,
  adaptiveReviewHint,
  practiceMode,
  shuffleQuestions,
  shuffleOptions,
  instantCheckSingleChoice = false,
  prefsOpen: controlledPrefsOpen,
  onTogglePrefs,
  hidePrefs = false,
  compactMobile = false,
  primaryActiveRun,
  onChangePracticeMode,
  onToggleShuffleQuestions,
  onToggleShuffleOptions,
  onToggleInstantCheckSingleChoice,
  onOpenWrongBank,
  onOpenCatalog,
  onStartAdaptiveReview,
  onStartMockExam,
  onResumeRun,
  onAbandonRun,
}: LearningHeroCardProps) {
  const [internalPrefsOpen, setInternalPrefsOpen] = useState(false)
  const prefsOpen = controlledPrefsOpen ?? internalPrefsOpen
  const togglePrefs = onTogglePrefs ?? (() => setInternalPrefsOpen((v) => !v))
  const [mobileOverviewOpen, setMobileOverviewOpen] = useState(false)
  const [mockTrigger, setMockTrigger] = useState<HTMLButtonElement | null>(null)
  const [abandonPrimaryTrigger, setAbandonPrimaryTrigger] = useState<HTMLButtonElement | null>(null)

  const modeLabel = practiceMode === 'study' ? '逐题看' : '模考'
  const prefsSummary = [
    modeLabel,
    practiceMode === 'study' && instantCheckSingleChoice && '即核',
    shuffleQuestions && '乱序',
    shuffleOptions && '洗牌',
  ]
    .filter(Boolean)
    .join(' · ')

  const activeAnswered = countActiveAnswered(primaryActiveRun)

  const telemetry = computeHeroTelemetry(subjectOverview, currentSubject?.eligibleCount ?? 0)
  const accTone = telemetry.clampedAccuracy >= 60 ? 'pass' : 'warn'
  const draftPct =
    primaryActiveRun && primaryActiveRun.questionIds.length > 0
      ? Math.min(100, Math.round((activeAnswered / primaryActiveRun.questionIds.length) * 100))
      : 0
  const outerTip = polarRingPoint(RING_OUTER_R, -90 + (telemetry.clampedPct / 100) * 360)
  const innerTip = polarRingPoint(RING_INNER_R, -90 + (telemetry.clampedAccuracy / 100) * 360)

  const heroHeadlineRef = useRef<HTMLHeadingElement | null>(null)

  return (
    <section className="learningHeroCard" aria-label="学习进度概览">
      <div className="heroFocus">
        <div className="heroFocusCopy">
          {!compactMobile && <div className="heroFocusEyebrow">{primaryActiveRun ? '未完成练习' : '科目学习进度'}</div>}
          <h2 ref={heroHeadlineRef} className="heroFocusHeadline" tabIndex={-1}>
            {primaryActiveRun?.title ?? currentSubject?.name ?? '学习进度'}
          </h2>
          {primaryActiveRun ? (
            <div className="heroDraftBox">
              <p className="heroFocusSub heroDraftMeta">
                <span>
                  已答 {activeAnswered} / {primaryActiveRun.questionIds.length} 题
                </span>
                <span>{primaryActiveRun.mode === 'study' ? '逐题看解析' : '模考交卷'}</span>
              </p>
              <div className="heroDraftTrack" aria-hidden="true">
                <div className="heroDraftFill" style={{ width: `${draftPct}%` }} />
              </div>
            </div>
          ) : (
            !compactMobile &&
            telemetry.totalPool > 0 && (
              <p className="heroFocusSub">
                {subjectOverview.answered === 0
                  ? `共 ${telemetry.totalPool} 道可练真题 · 尚未开始`
                  : `共 ${telemetry.totalPool} 道可练真题 · 尚余 ${telemetry.remainingCount} 题未练`}
              </p>
            )
          )}
        </div>
        <div className="heroRingCol">
          <div className="heroCoverage">
            <svg className="heroDualRingSvg" viewBox="0 0 132 132" aria-hidden="true" focusable="false">
              {RING_TICKS.map((deg) => {
                const p1 = polarRingPoint(31, deg)
                const p2 = polarRingPoint(34, deg)
                return <line key={deg} x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} className="heroRingTick" />
              })}
              <circle cx={RING_CX} cy={RING_CY} r={RING_OUTER_R} className="heroCoverageTrack" />
              {telemetry.clampedPct > 0 && (
                <>
                  <circle
                    className="heroCoverageGlow"
                    cx={RING_CX}
                    cy={RING_CY}
                    r={RING_OUTER_R}
                    pathLength="100"
                    stroke-dasharray={`${telemetry.clampedPct} 100`}
                    transform={`rotate(-90 ${RING_CX} ${RING_CY})`}
                  />
                  <circle
                    className="heroCoverageFill"
                    cx={RING_CX}
                    cy={RING_CY}
                    r={RING_OUTER_R}
                    pathLength="100"
                    stroke-dasharray={`${telemetry.clampedPct} 100`}
                    transform={`rotate(-90 ${RING_CX} ${RING_CY})`}
                  />
                  <circle cx={outerTip.x} cy={outerTip.y} r="3.4" className="heroCoverageTip" />
                </>
              )}
              <circle cx={RING_CX} cy={RING_CY} r={RING_INNER_R} className="heroAccuracyTrack" />
              {subjectOverview.answered > 0 && telemetry.clampedAccuracy > 0 && (
                <>
                  <circle
                    className={`heroAccuracyGlow ${accTone}`}
                    cx={RING_CX}
                    cy={RING_CY}
                    r={RING_INNER_R}
                    pathLength="100"
                    stroke-dasharray={`${telemetry.clampedAccuracy} 100`}
                    transform={`rotate(-90 ${RING_CX} ${RING_CY})`}
                  />
                  <circle
                    className={`heroAccuracyFill ${accTone}`}
                    cx={RING_CX}
                    cy={RING_CY}
                    r={RING_INNER_R}
                    pathLength="100"
                    stroke-dasharray={`${telemetry.clampedAccuracy} 100`}
                    transform={`rotate(-90 ${RING_CX} ${RING_CY})`}
                  />
                  <circle cx={innerTip.x} cy={innerTip.y} r="2.8" className={`heroAccuracyTip ${accTone}`} />
                </>
              )}
            </svg>
            <strong>{telemetry.totalPool > 0 ? `${telemetry.clampedPct}%` : '—'}</strong>
            <span>题库覆盖</span>
          </div>
          <div className="heroRingPill">
            <span>
              <i className={`heroRingDot ${subjectOverview.answered > 0 ? accTone : 'muted'}`} aria-hidden="true" />
              {subjectOverview.answered > 0 ? `正确率 ${telemetry.clampedAccuracy}%` : '尚未作答'}
            </span>
          </div>
        </div>
        <div className="heroPracticeActions">
          {primaryActiveRun && (
            <button type="button" className="btn primary" onClick={() => onResumeRun(primaryActiveRun.id)}>
              <PlayIcon size={16} />
              继续刷题
            </button>
          )}
          {onStartAdaptiveReview && (
            <button
              type="button"
              className={`btn ${primaryActiveRun ? 'soft' : 'primary'}`}
              onClick={onStartAdaptiveReview}
            >
              <PlayIcon size={16} />
              今日温故（{adaptiveReviewCount} 题）
            </button>
          )}
          {!primaryActiveRun && !onStartAdaptiveReview && (
            <button type="button" className="btn primary" onClick={onOpenCatalog}>
              <BookOpenIcon size={16} />
              查看讲义目录
            </button>
          )}
          {onStartMockExam && (
            <button
              type="button"
              className="btn soft"
              aria-haspopup="dialog"
              onClick={(event) => setMockTrigger(event.currentTarget)}
            >
              <ClockIcon size={16} />
              仿真模考
            </button>
          )}
          {primaryActiveRun && (
            <button
              type="button"
              className="btn ghost sm heroAbandonBtn"
              aria-haspopup="dialog"
              onClick={(event) => setAbandonPrimaryTrigger(event.currentTarget)}
            >
              放弃草稿
            </button>
          )}
          {adaptiveReviewHint && !onStartAdaptiveReview && !compactMobile && (
            <p className="heroAdaptiveHint" role="status">
              {adaptiveReviewHint}
            </p>
          )}
        </div>
      </div>

      <div className={`heroOverview${mobileOverviewOpen ? ' mobileOpen' : ''}`}>
        <button
          type="button"
          className={`heroOverviewToggle${mobileOverviewOpen ? ' open' : ''}`}
          aria-expanded={mobileOverviewOpen}
          aria-controls="hero-overview-details"
          onClick={() => setMobileOverviewOpen((prev) => !prev)}
        >
          <span className="heroOverviewToggleLabel">
            <BookOpenIcon size={15} />
            学习数据
          </span>
          <span className="heroOverviewToggleSummary">
            {subjectOverview.answered}/{telemetry.totalPool} ·{' '}
            {subjectOverview.answered > 0 ? `正确率 ${telemetry.clampedAccuracy}%` : '尚未作答'} · 错题{' '}
            {subjectOverview.wrongLatest}
          </span>
          <ChevronDownIcon size={15} className="heroOverviewChevron" />
        </button>
        <div id="hero-overview-details" className="heroOverviewBody">
          <div className="heroMetricsGrid">
            <div className="heroStatBox">
              <div className="heroStatTop">
                <span className="heroStatMeta">
                  <span className="heroStatIcon">
                    <BookOpenIcon size={16} />
                  </span>
                  <span className="heroStatLabel">已刷题数</span>
                </span>
                <span className="heroStatReadout">
                  <strong className="heroStatValue">
                    {subjectOverview.answered}
                    <small> / {telemetry.totalPool}</small>
                  </strong>
                  <span className="heroStatBadge brand">{telemetry.clampedPct}%</span>
                </span>
              </div>
              <div className="heroMeterTrack" aria-hidden="true">
                <div className="heroMeterStack">
                  {telemetry.correctBankPct > 0 && (
                    <span className="heroMeterFill correct" style={{ width: `${telemetry.correctBankPct}%` }} />
                  )}
                  {telemetry.wrongBankPct > 0 && (
                    <span className="heroMeterFill wrong" style={{ width: `${telemetry.wrongBankPct}%` }} />
                  )}
                </div>
              </div>
            </div>

            <div className="heroStatBox correct">
              <div className="heroStatTop">
                <span className="heroStatMeta">
                  <span className="heroStatIcon">
                    <CheckCircleIcon size={16} />
                  </span>
                  <span className="heroStatLabel">最近答对</span>
                </span>
                <span className="heroStatReadout">
                  <strong className="heroStatValue">
                    {subjectOverview.correctLatest}
                    <small> 题</small>
                  </strong>
                  {subjectOverview.answered > 0 ? (
                    <span className={`heroStatBadge ${accTone}`}>{telemetry.clampedAccuracy}%</span>
                  ) : (
                    <span className="heroStatBadge">—</span>
                  )}
                </span>
              </div>
              <div className="heroMeterTrack" aria-hidden="true">
                {subjectOverview.answered > 0 && telemetry.clampedAccuracy > 0 && (
                  <div className={`heroMeterFill ${accTone}`} style={{ width: `${telemetry.clampedAccuracy}%` }} />
                )}
                <span
                  className={`heroMeterPassTick${subjectOverview.answered > 0 && telemetry.clampedAccuracy >= 60 ? ' passed' : ''}`}
                />
              </div>
            </div>

            <button
              type="button"
              className="heroStatBox wrong clickable"
              onClick={onOpenWrongBank}
              title="查看待修错题"
            >
              <div className="heroStatTop">
                <span className="heroStatMeta">
                  <span className={`heroStatIcon${telemetry.allWrongCleared ? ' cleared' : ''}`}>
                    <EditNoteIcon size={16} />
                  </span>
                  <span className="heroStatLabel">待修错题</span>
                </span>
                <span className="heroStatReadout">
                  <strong className={`heroStatValue${telemetry.allWrongCleared ? ' cleared' : ''}`}>
                    {subjectOverview.wrongLatest}
                    <small> 题</small>
                  </strong>
                  {telemetry.allWrongCleared ? (
                    <span className="heroStatBadge pass">已清零</span>
                  ) : (
                    subjectOverview.wrongLatest > 0 && (
                      <span className="heroStatBadge wrong">{telemetry.wrongRatioPct}%</span>
                    )
                  )}
                  <ChevronRightIcon size={15} className="heroStatArrow" />
                </span>
              </div>
              <div className="heroMeterTrack" aria-hidden="true">
                {subjectOverview.wrongLatest > 0 ? (
                  <div className="heroMeterFill wrong" style={{ width: `${Math.max(4, telemetry.wrongRatioPct)}%` }} />
                ) : (
                  telemetry.allWrongCleared && <div className="heroMeterFill correct" style={{ width: '100%' }} />
                )}
              </div>
            </button>
          </div>
        </div>
        {!hidePrefs && (
          <button
            type="button"
            className={`heroPrefsTrigger${prefsOpen ? ' open' : ''}`}
            aria-expanded={prefsOpen}
            aria-controls="hero-practice-prefs"
            onClick={togglePrefs}
          >
            <SettingsIcon size={16} />
            <span>出题设置</span>
            <span className="heroPrefsSummary">{prefsSummary}</span>
            <ChevronDownIcon size={14} className="heroPrefsChevron" />
          </button>
        )}
      </div>

      {!hidePrefs && prefsOpen && (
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

      {abandonPrimaryTrigger && primaryActiveRun && (
        <ActionDialog
          title="放弃未完成练习"
          description={`确定放弃未完成的「${primaryActiveRun.title}」吗？当前作答草稿将被清除且无法恢复。`}
          triggerEl={abandonPrimaryTrigger}
          fallbackRestoreRef={heroHeadlineRef}
          onClose={() => setAbandonPrimaryTrigger(null)}
        >
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setAbandonPrimaryTrigger(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                setAbandonPrimaryTrigger(null)
                onAbandonRun(primaryActiveRun.id)
              }}
            >
              确认放弃
            </button>
          </div>
        </ActionDialog>
      )}

      {mockTrigger && onStartMockExam && (
        <MockExamDialog
          currentSubject={currentSubject}
          triggerEl={mockTrigger}
          onClose={() => setMockTrigger(null)}
          onStartMockExam={onStartMockExam}
        />
      )}
    </section>
  )
}
