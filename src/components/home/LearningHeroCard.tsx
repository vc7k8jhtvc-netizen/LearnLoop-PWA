import type { ActiveRun, ManifestSubject, PracticeMode, SubjectPack } from '../../types'
import type { AdaptiveReviewSelection } from '../../lib/adaptive'
import type { YearSummary } from '../../lib/stats'
import {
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
  const ringR = 40
  const ringC = 2 * Math.PI * ringR
  const ringOffset = ringC * (1 - subjectOverview.pct / 100)

  const hasAdaptiveReview = adaptiveReview.questions.length > 0
  let quickTitle = '开启今日刷题计划'
  let quickDesc = '随时暂停自动保存进度，支持整卷或单刷多选'
  if (hasAdaptiveReview) {
    if (adaptiveReview.weakKpCount > 0 && adaptiveReview.dueKpCount > 0) {
      quickTitle = `有 ${adaptiveReview.weakKpCount} 个知识点待修复、${adaptiveReview.dueKpCount} 个知识点到期`
    } else if (adaptiveReview.weakKpCount > 0) {
      quickTitle = `有 ${adaptiveReview.weakKpCount} 个知识点存在当前错点`
    } else if (adaptiveReview.dueKpCount > 0) {
      quickTitle = `有 ${adaptiveReview.dueKpCount} 个知识点到期需要复习`
    } else if (adaptiveReview.coverageKpCount > 0) {
      quickTitle = `先覆盖 ${adaptiveReview.coverageKpCount} 个未练 / 证据不足知识点`
    } else {
      quickTitle = '今天适合维护已学知识点'
    }
    const coverageText = adaptiveReview.coverageQuestionCount > 0
      ? ` + ${adaptiveReview.coverageQuestionCount} 题交错覆盖`
      : ''
    const evidenceNote = adaptiveReview.insufficientData ? '；当前样本不足，先以覆盖为主' : ''
    quickDesc = `知识点自适应先练 ${adaptiveReview.questions.length} 题（${adaptiveReview.weakQuestionCount} 题修错 / ${adaptiveReview.dueQuestionCount} 题到期${coverageText}），优先不同题验证${evidenceNote}`
  } else if (latestYearSummary) {
    quickTitle = `从 ${latestYearSummary.year} 年真题开启今日练习`
  }

  return (
    <section className="learningHeroCard" aria-label="学习进度概览">
      <div className="heroMainRow">
        <div className="progressRingWrap" aria-label={`本科目已刷 ${subjectOverview.pct}%`}>
          <svg width="98" height="98" viewBox="0 0 98 98" className="progressRingSvg" aria-hidden="true">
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
              onClick={onOpenWrongBank}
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
