import type { RefObject } from 'preact'
import { formatDurationHuman } from '../../lib/stats'
import { displayScorePercent, pendingScore } from '../../lib/scoring'
import type { SettledRun } from '../../types'
import {
  AlertTriangleIcon,
  AwardIcon,
  ChevronDownIcon,
  ClockIcon,
  RotateCcwIcon,
  SparklesIcon,
  TargetIcon,
} from '../Icons'

export function formatScoreValue(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

interface Props {
  settledRun: SettledRun
  settledMixedCount: number
  wrongOrSkipCount: number
  flaggedCount: number
  pendingCount?: number
  pendingMaxScore?: number
  hasSubjectiveQuestions?: boolean
  hasAnsweredSubjective?: boolean
  onJumpToFirstPending?: () => void
  onOpenAiImport?: (triggerEl: HTMLElement | null, opts?: { autoStart?: boolean }) => void
  onRetestWrongFromRun: (run: SettledRun) => void
  titleRef?: RefObject<HTMLHeadingElement>
  collapsed?: boolean
  onToggleCollapsed?: () => void
}

export function SettledOverviewCard({
  settledRun,
  settledMixedCount,
  wrongOrSkipCount,
  flaggedCount,
  pendingCount = 0,
  pendingMaxScore,
  hasSubjectiveQuestions = false,
  hasAnsweredSubjective = true,
  onJumpToFirstPending,
  onOpenAiImport,
  onRetestWrongFromRun,
  titleRef,
  collapsed = false,
  onToggleCollapsed,
}: Props) {
  // Settled overview ring & 60% passing-line feedback (72/120 official exam vs scoped reference line)
  const settledRatio = settledRun.maxScore > 0 ? settledRun.totalScore / settledRun.maxScore : 0
  const settledPct = displayScorePercent(settledRatio * 100)
  const settledPassed = !pendingCount && settledRatio >= 0.6
  const isStandardFullExam = settledRun.maxScore === 120 && (settledRun.isFullPaper || settledRun.scopeKind === 'mock')
  const passLineScore = Math.ceil(settledRun.maxScore * 0.6 * 10) / 10
  const gapToPass = Math.max(0, Math.round((passLineScore - settledRun.totalScore) * 10) / 10)
  const passLineName = isStandardFullExam ? '整卷 60% 参考线' : '本轮 60% 参考线'
  const passLineScoreLabel = `${formatScoreValue(passLineScore)} 分`
  const resolvedPendingScore = pendingMaxScore ?? pendingScore(settledRun.items)
  const passHeadline =
    pendingCount > 0
      ? `尚有 ${pendingCount} 道主观题待自评（共 ${resolvedPendingScore} 分），评完后判定达标情况`
      : settledPct >= 80
        ? `表现出色！远超${passLineName}（${passLineScoreLabel}）`
        : settledPassed
          ? `已达${passLineName}（${passLineScoreLabel}），稳步推进`
          : `还差 ${formatScoreValue(gapToPass)} 分达到${passLineName}（${passLineScoreLabel}）`

  const sRingR = 38
  const sRingC = 2 * Math.PI * sRingR
  const sRingOffset = sRingC * (1 - Math.min(1, settledRatio))
  const hasElapsed = typeof settledRun.elapsedMs === 'number' && settledRun.elapsedMs > 0
  const avgSec =
    hasElapsed && settledRun.items.length > 0
      ? Math.round((settledRun.elapsedMs! / 1000 / settledRun.items.length) * 10) / 10
      : 0

  const pureSkippedCount = Math.max(0, settledRun.skippedCount - pendingCount)

  const overviewClass = ['settledOverview', settledPassed ? 'passed' : 'needsWork', collapsed ? 'mobileCollapsed' : '']
    .filter(Boolean)
    .join(' ')

  return (
    <section className={overviewClass} aria-label="本轮成绩报告">
      <h2 ref={titleRef} tabIndex={-1} className="srOnly">
        本轮成绩报告
      </h2>

      <div className="settledMobileHead">
        <div className="settledCompactSummary">
          <strong>{pendingCount ? '暂计' : `${settledPct}%`}</strong>
          <span>
            {formatScoreValue(settledRun.totalScore)} / {formatScoreValue(settledRun.maxScore)} 分
          </span>
          <em>{pendingCount ? `待评 ${pendingCount} 题` : `错/未答 ${wrongOrSkipCount}`}</em>
        </div>
        {onToggleCollapsed && (
          <button
            type="button"
            className="settledCollapseToggle"
            aria-expanded={!collapsed}
            aria-controls="settled-overview-body"
            onClick={onToggleCollapsed}
          >
            <span>{collapsed ? '展开成绩报告' : '收起成绩报告'}</span>
            <ChevronDownIcon size={15} className={collapsed ? undefined : 'rotated'} />
          </button>
        )}
      </div>

      <div id="settled-overview-body" className="settledOverviewBody">
        <div className="settledTopRow">
          <div className="settledRingWrap">
            <svg width="92" height="92" viewBox="0 0 92 92" className="progressRingSvg" aria-hidden="true">
              <circle cx="46" cy="46" r={sRingR} className="progressRingBg" />
              <circle
                cx="46"
                cy="46"
                r={sRingR}
                className={`settledRingFill ${settledPassed ? 'pass' : 'warn'}`}
                stroke-dasharray={sRingC}
                stroke-dashoffset={sRingOffset}
              />
            </svg>
            <div className="progressRingCenter">
              <strong>{pendingCount ? '待评' : `${settledPct}%`}</strong>
              <span>{pendingCount > 0 ? `${pendingCount} 题` : '得分率'}</span>
            </div>
          </div>

          <div className="settledSummaryMain">
            <div className={`passStatusHeadline ${pendingCount > 0 ? 'warn' : settledPassed ? 'pass' : 'warn'}`}>
              {pendingCount > 0 ? (
                <AlertTriangleIcon size={17} />
              ) : settledPassed ? (
                <AwardIcon size={17} />
              ) : (
                <TargetIcon size={17} />
              )}
              <span>{passHeadline}</span>
            </div>

            <div className="settledScoreLine">
              <strong>{formatScoreValue(settledRun.totalScore)}</strong>
              <span>/ {formatScoreValue(settledRun.maxScore)} 分</span>
            </div>

            <div className="settledMiniStats">
              <span className="chip correct">
                {hasSubjectiveQuestions ? '满分/正确' : '正确'} {settledRun.correctCount}
              </span>
              <span className="chip omission">
                {hasSubjectiveQuestions ? '部分得分' : '少选'} {settledRun.omissionCount}
              </span>
              <span className="chip wrong">
                {hasSubjectiveQuestions ? '零分/错误' : '错误'} {settledRun.wrongCount}
              </span>
              {pendingCount > 0 && <span className="chip warn">待自评 {pendingCount}</span>}
              {settledMixedCount > 0 && <span className="chip wrong">其中错漏混合 {settledMixedCount}</span>}
              {pureSkippedCount > 0 && <span className="chip">未答 {pureSkippedCount}</span>}
            </div>

            {(hasElapsed || flaggedCount > 0) && (
              <div className="settledTimeMeta">
                {hasElapsed && (
                  <>
                    <ClockIcon size={13} />
                    <span>
                      净用时 {formatDurationHuman(settledRun.elapsedMs!)} · 题均 {avgSec} 秒
                    </span>
                  </>
                )}
                {flaggedCount > 0 && (
                  <span>
                    {hasElapsed ? '· ' : ''}标疑 {flaggedCount} 题
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="settledActionRow">
          {pendingCount > 0 && onJumpToFirstPending && (
            <button type="button" className="btn sm primary" onClick={onJumpToFirstPending}>
              <AlertTriangleIcon size={13} />
              <span>去自评待评题 ({pendingCount})</span>
            </button>
          )}
          {hasSubjectiveQuestions && hasAnsweredSubjective && onOpenAiImport && (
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
          {hasSubjectiveQuestions && !hasAnsweredSubjective && onOpenAiImport && (
            <span className="settledAiHint" role="note">
              先作答主观题后再使用 AI 批改
            </span>
          )}
          {wrongOrSkipCount > pendingCount && (
            <button type="button" className="btn sm soft" onClick={() => onRetestWrongFromRun(settledRun)}>
              <RotateCcwIcon size={13} />
              <span>重练错题</span>
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
