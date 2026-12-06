import type { RefObject } from 'preact'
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
  XIcon,
} from '../Icons'

interface ResumeRunCardProps {
  run: ActiveRun
  primary?: boolean
  fallbackRestoreRef?: RefObject<HTMLElement>
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
}

export function ResumeRunCard({
  run,
  primary = false,
  fallbackRestoreRef,
  onResumeRun,
  onAbandonRun,
}: ResumeRunCardProps) {
  const [abandonTrigger, setAbandonTrigger] = useState<HTMLButtonElement | null>(null)
  const answeredCount = Object.values(run.drafts).filter(
    (d) =>
      d.selected.length > 0 ||
      Boolean(d.textAnswer?.trim()) ||
      d.gradingStatus === 'self' ||
      d.gradingStatus === 'ai_assisted',
  ).length
  const pct = run.questionIds.length > 0 ? Math.round((answeredCount / run.questionIds.length) * 100) : 0

  return (
    <div className={`resumeCard${primary ? ' primary' : ''}`}>
      <div className="resumeInfo">
        <div className="resumeHeaderRow">
          <span className="resumePill">进行中</span>
          <span className="resumeModeTag">{run.mode === 'study' ? '逐题即看' : '模考交卷'}</span>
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
          aria-haspopup="dialog"
          onClick={(event) => setAbandonTrigger(event.currentTarget)}
        >
          <XIcon size={15} />
        </button>
      </div>
      {abandonTrigger && (
        <ActionDialog
          title="放弃未完成练习"
          description={`确定放弃未完成的「${run.title}」吗？当前作答草稿将被清除且无法恢复。`}
          triggerEl={abandonTrigger}
          fallbackRestoreRef={fallbackRestoreRef}
          onClose={() => setAbandonTrigger(null)}
        >
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setAbandonTrigger(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                setAbandonTrigger(null)
                onAbandonRun(run.id)
              }}
            >
              确认放弃
            </button>
          </div>
        </ActionDialog>
      )}
    </div>
  )
}

export interface SubjectOverviewMetrics {
  total: number
  answered: number
  correctLatest: number
  wrongLatest: number
  accuracy: number
  pct: number
}

interface LearningHeroCardProps {
  currentSubject?: ManifestSubject
  subjectOverview: SubjectOverviewMetrics
  adaptiveReviewCount: number
  practiceMode: PracticeMode
  shuffleQuestions: boolean
  shuffleOptions: boolean
  primaryActiveRun?: ActiveRun
  onChangePracticeMode: (mode: PracticeMode) => void
  onToggleShuffleQuestions: () => void
  onToggleShuffleOptions: () => void
  onOpenWrongBank: () => void
  onOpenCatalog: () => void
  onStartAdaptiveReview?: () => void
  onStartMockExam?: (strategy: 'balanced' | 'weak_first') => void
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
}

export function LearningHeroCard({
  currentSubject,
  subjectOverview,
  adaptiveReviewCount,
  practiceMode,
  shuffleQuestions,
  shuffleOptions,
  primaryActiveRun,
  onChangePracticeMode,
  onToggleShuffleQuestions,
  onToggleShuffleOptions,
  onOpenWrongBank,
  onOpenCatalog,
  onStartAdaptiveReview,
  onStartMockExam,
  onResumeRun,
  onAbandonRun,
}: LearningHeroCardProps) {
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [mockTrigger, setMockTrigger] = useState<HTMLButtonElement | null>(null)
  const [abandonPrimaryTrigger, setAbandonPrimaryTrigger] = useState<HTMLButtonElement | null>(null)
  const [mockStrategy, setMockStrategy] = useState<'balanced' | 'weak_first'>('balanced')

  const modeLabel = practiceMode === 'study' ? '逐题看' : '模考'
  const prefsSummary = [modeLabel, shuffleQuestions && '乱序', shuffleOptions && '洗牌'].filter(Boolean).join(' · ')

  const activeAnswered = primaryActiveRun
    ? Object.values(primaryActiveRun.drafts).filter(
        (d) =>
          d.selected.length > 0 ||
          Boolean(d.textAnswer?.trim()) ||
          d.gradingStatus === 'self' ||
          d.gradingStatus === 'ai_assisted',
      ).length
    : 0

  const heroHeadlineRef = useRef<HTMLHeadingElement | null>(null)

  return (
    <section className="learningHeroCard" aria-label="学习进度概览">
      <div className="heroFocus">
        <div className="heroFocusCopy">
          <div className="heroFocusEyebrow">{primaryActiveRun ? '未完成练习' : '科目学习进度'}</div>
          <h2 ref={heroHeadlineRef} className="heroFocusHeadline" tabIndex={-1}>
            {primaryActiveRun?.title ?? currentSubject?.name ?? '学习进度'}
          </h2>
          {primaryActiveRun && (
            <p className="heroFocusSub">
              已答 {activeAnswered} / {primaryActiveRun.questionIds.length} 题 ·{' '}
              {primaryActiveRun.mode === 'study' ? '逐题看解析' : '模考交卷'}
            </p>
          )}
        </div>
        <div className="heroCoverage">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r="54" />
            <circle
              className="heroCoverageFill"
              cx="60"
              cy="60"
              r="54"
              pathLength="100"
              strokeDasharray={`${subjectOverview.pct} 100`}
              transform="rotate(-90 60 60)"
            />
          </svg>
          <strong>{subjectOverview.total > 0 ? `${subjectOverview.pct}%` : '—'}</strong>
          <span>题库覆盖</span>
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
              onClick={(event) => {
                setMockStrategy('balanced')
                setMockTrigger(event.currentTarget)
              }}
            >
              <ClockIcon size={16} />
              仿真模考
            </button>
          )}
          {primaryActiveRun && (
            <button
              type="button"
              className="btn ghost"
              aria-haspopup="dialog"
              onClick={(event) => setAbandonPrimaryTrigger(event.currentTarget)}
            >
              放弃草稿
            </button>
          )}
        </div>
      </div>

      <div className="heroOverview">
        <div className="heroMetricsGrid">
          <div className="heroStatBox">
            <span className="heroStatIcon">
              <BookOpenIcon size={17} />
            </span>
            <span className="heroStatLabel">已刷题数</span>
            <strong className="heroStatValue">
              {subjectOverview.answered}
              <small> / {subjectOverview.total || currentSubject?.eligibleCount || 0}</small>
            </strong>
          </div>
          <div className="heroStatBox correct">
            <span className="heroStatIcon">
              <CheckCircleIcon size={17} />
            </span>
            <span className="heroStatLabel">最近答对</span>
            <strong className="heroStatValue">
              {subjectOverview.correctLatest}
              {subjectOverview.answered > 0 && <small> · {subjectOverview.accuracy}%</small>}
            </strong>
          </div>
          <button type="button" className="heroStatBox wrong clickable" onClick={onOpenWrongBank} title="查看待修错题">
            <span className="heroStatIcon">
              <EditNoteIcon size={17} />
            </span>
            <span className="heroStatLabel">待修错题</span>
            <strong className="heroStatValue">{subjectOverview.wrongLatest}</strong>
            <ChevronRightIcon size={15} className="heroStatArrow" />
          </button>
        </div>
        <button
          type="button"
          className={`heroPrefsTrigger${prefsOpen ? ' open' : ''}`}
          aria-expanded={prefsOpen}
          aria-controls="hero-practice-prefs"
          onClick={() => setPrefsOpen((v) => !v)}
        >
          <SettingsIcon size={16} />
          <span>出题设置</span>
          <span className="heroPrefsSummary">{prefsSummary}</span>
          <ChevronDownIcon size={14} className="heroPrefsChevron" />
        </button>
      </div>

      {prefsOpen && (
        <div id="hero-practice-prefs" className="heroPrefsPanel">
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
          </div>
        </div>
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
        <ActionDialog
          title="跨年仿真模考"
          description={
            currentSubject?.examConfig
              ? (() => {
                  const cfg = currentSubject.examConfig
                  const mins = Math.round(cfg.durationSec / 60)
                  const summary = cfg.paperSummary
                  const parts: string[] = []
                  if (!new RegExp(`\\b${cfg.fullScore}\\s*分`).test(summary)) {
                    parts.push(`${cfg.fullScore} 分`)
                  }
                  parts.push(summary)
                  if (!new RegExp(`\\b${mins}\\s*分钟`).test(summary)) {
                    parts.push(`${mins} 分钟倒计时`)
                  }
                  return parts.join(' · ')
                })()
              : '120 分 · 80 道单选 + 20 道多选 · 150 分钟倒计时'
          }
          triggerEl={mockTrigger}
          onClose={() => setMockTrigger(null)}
        >
          <div className="modeSegment mockStrategyOptions" role="group" aria-label="仿真模考组卷策略">
            <button
              type="button"
              aria-pressed={mockStrategy === 'balanced'}
              className={mockStrategy === 'balanced' ? 'active' : ''}
              onClick={() => setMockStrategy('balanced')}
            >
              均衡随机
            </button>
            <button
              type="button"
              aria-pressed={mockStrategy === 'weak_first'}
              className={mockStrategy === 'weak_first' ? 'active' : ''}
              onClick={() => setMockStrategy('weak_first')}
            >
              薄弱/未做优先
            </button>
          </div>
          <div className="actionDialogActions">
            <button type="button" className="btn ghost" onClick={() => setMockTrigger(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setMockTrigger(null)
                onStartMockExam(mockStrategy)
              }}
            >
              <PlayIcon size={13} />
              <span>开始仿真模考</span>
            </button>
          </div>
        </ActionDialog>
      )}
    </section>
  )
}
