import { getQuestionMaxScore, roundToHalf, scoreSubjectiveQuestion } from '../../lib/scoring'
import type { GradingStatus, Question, RubricHitState } from '../../types'
import { AlertTriangleIcon, RotateCcwIcon, SparklesIcon } from '../Icons'
import '../../styles/practice-case.css'

export interface SubjectiveGradePayload {
  rubricScores: Record<string, RubricHitState>
  manualScoreOverride?: number
  gradingStatus: 'self' | 'ai_assisted'
  aiComment?: string
}

interface SubjectiveRubricPanelProps {
  question: Question
  rubricScores?: Readonly<Record<string, RubricHitState>>
  manualScoreOverride?: number
  gradingStatus?: GradingStatus
  aiComment?: string
  onUpdateGrade: (payload: SubjectiveGradePayload) => void
  onOpenAiImport?: (triggerEl: HTMLElement | null, opts?: { autoStart?: boolean }) => void
  hasAnsweredSubjective?: boolean
  otherPendingCount?: number
  onJumpNextPending?: () => void
}

const HIT_OPTIONS: ReadonlyArray<{ value: RubricHitState; label: string; shortLabel: string; tone: string }> = [
  { value: 0, label: '未中 0', shortLabel: '0 未中', tone: 'miss' },
  { value: 0.5, label: '半对 0.5', shortLabel: '0.5 半对', tone: 'half' },
  { value: 1, label: '命中 1', shortLabel: '1 命中', tone: 'full' },
]

function formatNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

/**
 * 3-state (0 / 0.5 / 1) rubric self-grading checklist for `short_answer` questions.
 * Works in both active study mode (after reveal) and settled review mode.
 */
export function SubjectiveRubricPanel({
  question,
  rubricScores = {},
  manualScoreOverride,
  gradingStatus,
  aiComment,
  onUpdateGrade,
  onOpenAiImport,
  hasAnsweredSubjective = true,
  otherPendingCount = 0,
  onJumpNextPending,
}: SubjectiveRubricPanelProps) {
  const maxScore = getQuestionMaxScore(question)
  const rubric = question.rubric ?? []
  const isPending = gradingStatus === 'pending' || gradingStatus === undefined

  const scoreInfo = scoreSubjectiveQuestion({
    rubric,
    maxScore,
    rubricScores,
    manualScoreOverride,
    gradingStatus: isPending ? 'pending' : gradingStatus,
  })

  const buildCompleteMap = (overrideEntry?: [string, RubricHitState]): Record<string, RubricHitState> => {
    const next: Record<string, RubricHitState> = {}
    for (const item of rubric) {
      const prev = Object.prototype.hasOwnProperty.call(rubricScores, item.id) ? rubricScores[item.id] : 0
      next[item.id] = prev
    }
    if (overrideEntry) {
      next[overrideEntry[0]] = overrideEntry[1]
    }
    return next
  }

  function handleSelectHit(rubricId: string, hit: RubricHitState) {
    const nextMap = buildCompleteMap([rubricId, hit])
    onUpdateGrade({
      rubricScores: nextMap,
      manualScoreOverride: undefined,
      gradingStatus: 'self',
    })
  }

  function handleBatchHit(hit: RubricHitState) {
    const nextMap: Record<string, RubricHitState> = {}
    for (const item of rubric) {
      nextMap[item.id] = hit
    }
    onUpdateGrade({
      rubricScores: nextMap,
      manualScoreOverride: undefined,
      gradingStatus: 'self',
    })
  }

  function handleStepOverride(delta: number) {
    const base =
      manualScoreOverride !== undefined
        ? manualScoreOverride
        : isPending
          ? scoreInfo.rubricRawSum
          : scoreInfo.earnedScore
    const nextScore = Math.min(maxScore, Math.max(0, roundToHalf(base + delta)))
    onUpdateGrade({
      rubricScores: buildCompleteMap(),
      manualScoreOverride: nextScore,
      gradingStatus: 'self',
    })
  }

  function handleClearOverride() {
    onUpdateGrade({
      rubricScores: buildCompleteMap(),
      manualScoreOverride: undefined,
      gradingStatus: 'self',
    })
  }

  const displayedScore = isPending ? 0 : scoreInfo.earnedScore
  const statusTag = gradingStatus === 'ai_assisted' ? 'AI 辅助已评' : gradingStatus === 'self' ? '已自评' : '待自评'

  return (
    <section className="rubricPanel" aria-label="评分要点自评清单">
      {isPending && (
        <div className="rubricPendingBanner" role="status">
          <AlertTriangleIcon size={15} />
          <span>
            本题尚未评分（当前暂按 0 分计入待评）。点击下方要点 0 / 0.5 / 1 或一键导入 AI 评分即可实时更新总分。
          </span>
        </div>
      )}

      <div className="rubricHead">
        <div className="rubricSummaryCopy">
          <div className="rubricTitleRow">
            <h3 className="rubricHeading">评分要点自评</h3>
            <span className={`rubricStatusBadge ${isPending ? 'pending' : gradingStatus}`}>{statusTag}</span>
            {question.scoreSource === 'estimated' && (
              <span className="rubricSourceTag" title="真题原卷未公布该小问细分分值，按整道大题满分合理分配">
                估算配分
              </span>
            )}
          </div>
          <p className="rubricLiveSummary" aria-live="polite">
            参考得分 <strong>{formatNum(displayedScore)}</strong> / {formatNum(maxScore)} 分 · 命中{' '}
            <b>{scoreInfo.hitFullCount}</b> 满 <b>{scoreInfo.hitHalfCount}</b> 半 / 共 {scoreInfo.totalRubricCount} 条
            {scoreInfo.usedOverride && <span className="rubricOverrideHint">（已手动微调）</span>}
          </p>
        </div>

        <div className="rubricQuickActions">
          <button type="button" className="btn sm ghost" onClick={() => handleBatchHit(0)}>
            全不会 (0)
          </button>
          <button type="button" className="btn sm soft" onClick={() => handleBatchHit(1)}>
            全命中 (满)
          </button>
        </div>
      </div>

      <ol className="rubricList">
        {rubric.map((item, idx) => {
          const hasExplicit = Object.prototype.hasOwnProperty.call(rubricScores, item.id)
          const currentHit = hasExplicit ? rubricScores[item.id] : undefined
          return (
            <li
              key={item.id}
              className={`rubricItem${currentHit === 1 ? ' hitFull' : currentHit === 0.5 ? ' hitHalf' : currentHit === 0 ? ' hitMiss' : ''}`}
            >
              <div className="rubricItemCopy">
                <div className="rubricItemMeta">
                  <span className="rubricItemId">要点 {idx + 1}</span>
                  <span className="rubricItemPts">{formatNum(item.score)} 分</span>
                </div>
                <p className="rubricItemText">{item.text}</p>
              </div>

              <div
                className="rubricHitSegment"
                role="group"
                aria-label={`要点 ${idx + 1} 评分（${formatNum(item.score)}分）`}
              >
                {HIT_OPTIONS.map((opt) => {
                  const active = currentHit === opt.value
                  return (
                    <button
                      key={String(opt.value)}
                      type="button"
                      className={`rubricHitBtn ${opt.tone}${active ? ' active' : ''}`}
                      aria-pressed={active}
                      onClick={() => handleSelectHit(item.id, opt.value)}
                    >
                      {opt.shortLabel}
                    </button>
                  )
                })}
              </div>
            </li>
          )
        })}
      </ol>

      <div className="rubricFooterBar">
        <div className="rubricOverrideControls" role="group" aria-label="手动微调总分">
          <span className="rubricOverrideLabel">微调总分：</span>
          <button
            type="button"
            className="btn sm ghost rubricStepBtn"
            aria-label="总分减 0.5 分"
            disabled={!isPending && displayedScore <= 0}
            onClick={() => handleStepOverride(-0.5)}
          >
            -0.5
          </button>
          <span className="rubricStepVal">{formatNum(displayedScore)}</span>
          <button
            type="button"
            className="btn sm ghost rubricStepBtn"
            aria-label="总分加 0.5 分"
            disabled={!isPending && displayedScore >= maxScore}
            onClick={() => handleStepOverride(0.5)}
          >
            +0.5
          </button>
          {manualScoreOverride !== undefined && (
            <button type="button" className="btn sm ghost" onClick={handleClearOverride}>
              <RotateCcwIcon size={12} />
              <span>清除手动改分</span>
            </button>
          )}
        </div>

        <div className="rubricAiActions">
          {otherPendingCount > 0 && onJumpNextPending && (
            <button type="button" className="btn sm primary rubricNextPendingBtn" onClick={onJumpNextPending}>
              下一道待评题（剩 {otherPendingCount} 题）
            </button>
          )}
          {onOpenAiImport && !hasAnsweredSubjective && (
            <span className="rubricAiHint" role="note">
              先作答主观题后再使用 AI 批改
            </span>
          )}
          {onOpenAiImport && hasAnsweredSubjective && (
            <>
              <button
                type="button"
                className="btn sm ai"
                aria-haspopup="dialog"
                onClick={(e) => onOpenAiImport(e.currentTarget, { autoStart: true })}
              >
                <SparklesIcon size={13} />
                <span>AI 自动批改</span>
              </button>
              <button
                type="button"
                className="btn sm soft"
                aria-haspopup="dialog"
                onClick={(e) => onOpenAiImport(e.currentTarget, { autoStart: false })}
              >
                <span>AI 评分 JSON 回填</span>
              </button>
            </>
          )}
        </div>
      </div>

      {aiComment && aiComment.trim() && (
        <div className="rubricAiCommentBox" role="region" aria-label="AI 判分评语">
          <div className="rubricAiCommentHead">
            <SparklesIcon size={13} />
            <strong>AI 评语</strong>
          </div>
          <p className="rubricAiCommentText">{aiComment.trim()}</p>
        </div>
      )}
    </section>
  )
}
