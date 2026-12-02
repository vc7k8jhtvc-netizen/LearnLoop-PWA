import { useState } from 'preact/hooks'
import type { ActiveRun, ManifestSubject, PracticeMode, SubjectPack } from '../../types'
import type { AdaptiveReviewSelection } from '../../lib/adaptive'
import type { YearSummary } from '../../lib/stats'
import {
  ChevronDownIcon,
  EyeIcon,
  FileTextIcon,
  PlayIcon,
  ShuffleIcon,
  TargetIcon,
  XIcon,
} from '../Icons'

interface ResumeRunCardProps {
  run: ActiveRun
  primary?: boolean
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
}

export function ResumeRunCard({
  run,
  primary = false,
  onResumeRun,
  onAbandonRun,
}: ResumeRunCardProps) {
  const answeredCount = Object.values(run.drafts).filter((d) => d.selected.length > 0).length
  const pct =
    run.questionIds.length > 0 ? Math.round((answeredCount / run.questionIds.length) * 100) : 0

  return (
    <div className={`resumeCard${primary ? ' primary' : ''}`}>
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
  pack: SubjectPack | null
  loadingPack: boolean
  subjectOverview: SubjectOverviewMetrics
  adaptiveReview: AdaptiveReviewSelection
  practiceMode: PracticeMode
  shuffleQuestions: boolean
  shuffleOptions: boolean
  primaryActiveRun?: ActiveRun
  latestYearSummary?: YearSummary
  onChangePracticeMode: (mode: PracticeMode) => void
  onToggleShuffleQuestions: () => void
  onToggleShuffleOptions: () => void
  onOpenWrongBank: () => void
  onStartQuickSmartPractice: () => void
  onResumeRun: (runId: string) => void
  onAbandonRun: (runId: string) => void
}

export function LearningHeroCard({
  currentSubject,
  pack,
  loadingPack,
  subjectOverview,
  adaptiveReview,
  practiceMode,
  shuffleQuestions,
  shuffleOptions,
  primaryActiveRun,
  latestYearSummary,
  onChangePracticeMode,
  onToggleShuffleQuestions,
  onToggleShuffleOptions,
  onOpenWrongBank,
  onStartQuickSmartPractice,
  onResumeRun,
  onAbandonRun,
}: LearningHeroCardProps) {
  const [prefsOpen, setPrefsOpen] = useState(false)
  const ringR = 34
  const ringC = 2 * Math.PI * ringR
  const ringOffset = ringC * (1 - subjectOverview.pct / 100)

  const shuffleParts: string[] = []
  if (shuffleQuestions) shuffleParts.push('乱序')
  if (shuffleOptions) shuffleParts.push('洗牌')
  const modeLabel = practiceMode === 'study' ? '逐题看' : '模考'
  const prefsSummary =
    shuffleParts.length > 0
      ? `出题设置：${modeLabel} · ${shuffleParts.join('+')}`
      : `出题设置：${modeLabel}`

  const hasAdaptiveReview = adaptiveReview.questions.length > 0
  let quickTitle = '开启今日刷题计划'
  let quickDesc = '随时暂停自动保存，支持整卷或专项练习'
  if (hasAdaptiveReview) {
    if (adaptiveReview.weakKpCount > 0 && adaptiveReview.dueKpCount > 0) {
      quickTitle = `有 ${adaptiveReview.weakKpCount} 个考点待修、${adaptiveReview.dueKpCount} 个到期`
    } else if (adaptiveReview.weakKpCount > 0) {
      quickTitle = `有 ${adaptiveReview.weakKpCount} 个知识点存在当前错点`
    } else if (adaptiveReview.dueKpCount > 0) {
      quickTitle = `有 ${adaptiveReview.dueKpCount} 个知识点到期需要复习`
    } else if (adaptiveReview.coverageKpCount > 0) {
      quickTitle = `先覆盖 ${adaptiveReview.coverageKpCount} 个未练/低证据考点`
    } else {
      quickTitle = '今天适合维护已学知识点'
    }
    const parts = [
      `修错 ${adaptiveReview.weakQuestionCount}`,
      `到期 ${adaptiveReview.dueQuestionCount}`,
      ...(adaptiveReview.coverageQuestionCount > 0
        ? [`覆盖 ${adaptiveReview.coverageQuestionCount}`]
        : []),
    ]
    quickDesc = `推荐 ${adaptiveReview.questions.length} 题（${parts.join(' · ')}）`
  } else if (latestYearSummary) {
    quickTitle = `从 ${latestYearSummary.year} 年真题开启今日练习`
  }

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

      {/* Smart Next Action / Primary Resume Banner */}
      {primaryActiveRun ? (
        <div className="heroEmbeddedResume">
          <ResumeRunCard
            run={primaryActiveRun}
            primary
            onResumeRun={onResumeRun}
            onAbandonRun={onAbandonRun}
          />
        </div>
      ) : (
        !loadingPack &&
        pack && (
          <div className="heroQuickStart">
            <div className="heroQuickStartText">
              <span className="quickStartIcon">
                <TargetIcon size={16} />
              </span>
              <div>
                <strong>{quickTitle}</strong>
                <span>{quickDesc}</span>
              </div>
            </div>
            <button
              type="button"
              className="btn sm primary"
              onClick={onStartQuickSmartPractice}
            >
              <PlayIcon size={13} />
              <span>{hasAdaptiveReview ? '开始自适应' : '立刻开练'}</span>
            </button>
          </div>
        )
      )}
    </section>
  )
}
