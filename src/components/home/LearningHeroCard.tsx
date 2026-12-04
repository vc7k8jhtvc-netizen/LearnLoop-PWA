import { useState } from 'preact/hooks'
import type { ActiveRun, ManifestSubject, PracticeMode } from '../../types'
import { ActionDialog } from '../ActionDialog'
import { ChevronDownIcon, ClockIcon, EyeIcon, FileTextIcon, PlayIcon, ShuffleIcon, XIcon } from '../Icons'

interface ResumeRunCardProps {
  run: ActiveRun
  primary?: boolean
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
}

export function ResumeRunCard({ run, primary = false, onResumeRun, onAbandonRun }: ResumeRunCardProps) {
  const answeredCount = Object.values(run.drafts).filter((d) => d.selected.length > 0).length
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
  hasAdaptiveReview: boolean
  practiceMode: PracticeMode
  shuffleQuestions: boolean
  shuffleOptions: boolean
  primaryActiveRun?: ActiveRun
  onChangePracticeMode: (mode: PracticeMode) => void
  onToggleShuffleQuestions: () => void
  onToggleShuffleOptions: () => void
  onOpenWrongBank: () => void
  onStartQuickSmartPractice?: () => void
  onStartMockExam?: (strategy: 'balanced' | 'weak_first') => void
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
}

export function LearningHeroCard({
  currentSubject,
  subjectOverview,
  hasAdaptiveReview,
  practiceMode,
  shuffleQuestions,
  shuffleOptions,
  primaryActiveRun,
  onChangePracticeMode,
  onToggleShuffleQuestions,
  onToggleShuffleOptions,
  onOpenWrongBank,
  onStartQuickSmartPractice,
  onStartMockExam,
  onResumeRun,
  onAbandonRun,
}: LearningHeroCardProps) {
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [mockTrigger, setMockTrigger] = useState<HTMLButtonElement | null>(null)
  const [mockStrategy, setMockStrategy] = useState<'balanced' | 'weak_first'>('balanced')
  const ringR = 34
  const ringC = 2 * Math.PI * ringR
  const ringOffset = ringC * (1 - subjectOverview.pct / 100)

  const shuffleParts: string[] = []
  if (shuffleQuestions) shuffleParts.push('乱序')
  if (shuffleOptions) shuffleParts.push('洗牌')
  const modeLabel = practiceMode === 'study' ? '逐题看' : '模考'
  const prefsSummary =
    shuffleParts.length > 0 ? `出题设置：${modeLabel} · ${shuffleParts.join('+')}` : `出题设置：${modeLabel}`

  return (
    <section className="learningHeroCard" aria-label="学习进度概览">
      <div className="heroMainRow">
        <div className="progressRingWrap" aria-label={`本科目已刷 ${subjectOverview.pct}%`}>
          <svg width="84" height="84" viewBox="0 0 84 84" className="progressRingSvg" aria-hidden="true">
            <defs>
              <linearGradient id="learnloopRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="var(--brand)" />
                <stop offset="100%" stop-color="var(--teal)" />
              </linearGradient>
            </defs>
            <circle cx="42" cy="42" r={ringR} className="progressRingBg" />
            <circle
              cx="42"
              cy="42"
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
            <h2 className="heroSectionTag">
              {currentSubject ? `${currentSubject.shortName} · 学习进度` : '本科目进度'}
            </h2>

            <button
              type="button"
              className={`heroPrefsTrigger${prefsOpen ? ' open' : ''}`}
              aria-expanded={prefsOpen}
              aria-controls="hero-practice-prefs"
              onClick={() => setPrefsOpen((v) => !v)}
            >
              <span>{prefsSummary}</span>
              <ChevronDownIcon size={13} />
            </button>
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
              onClick={onOpenWrongBank}
              title="点击查看待修错题"
            >
              <span className="heroStatLabel">待修错题</span>
              <strong className="heroStatValue">{subjectOverview.wrongLatest}</strong>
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
        </div>
      </div>

      {(onStartQuickSmartPractice || onStartMockExam) && (
        <div className="heroPracticeActions">
          {onStartQuickSmartPractice && (
            <button type="button" className="btn sm primary" onClick={onStartQuickSmartPractice}>
              <PlayIcon size={13} />
              <span>{hasAdaptiveReview ? '开始自适应' : '立刻开练'}</span>
            </button>
          )}
          {onStartMockExam && (
            <button
              type="button"
              className="btn sm paperMainBtn"
              aria-haspopup="dialog"
              onClick={(event) => {
                setMockStrategy('balanced')
                setMockTrigger(event.currentTarget)
              }}
            >
              <ClockIcon size={14} />
              <span>跨年仿真模考</span>
            </button>
          )}
        </div>
      )}

      {primaryActiveRun && (
        <div className="heroEmbeddedResume">
          <ResumeRunCard run={primaryActiveRun} primary onResumeRun={onResumeRun} onAbandonRun={onAbandonRun} />
        </div>
      )}

      {mockTrigger && onStartMockExam && (
        <ActionDialog
          title="跨年仿真模考"
          description="120 分 · 80 道单选 + 20 道多选 · 150 分钟倒计时"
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
