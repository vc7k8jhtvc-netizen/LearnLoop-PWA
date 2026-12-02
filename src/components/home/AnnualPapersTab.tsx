import { useMemo, useState } from 'preact/hooks'
import type { Question } from '../../types'
import type { YearSummary } from '../../lib/stats'
import { ChevronDownIcon, ClockIcon, PlayIcon } from '../Icons'

interface Props {
  yearSummaries: YearSummary[]
  eligibleQuestions: Question[]
  onStartAnnualPaper: (year: string, mode?: 'all' | 'multi' | 'unseen' | 'wrong') => void
  onStartMockExam?: (strategy: 'balanced' | 'weak_first') => void
}

export function AnnualPapersTab({
  yearSummaries,
  eligibleQuestions,
  onStartAnnualPaper,
  onStartMockExam,
}: Props) {
  const [mockStrategy, setMockStrategy] = useState<'balanced' | 'weak_first'>('balanced')
  const [expandedYear, setExpandedYear] = useState<string | null>(null)

  const multiCountByYear = useMemo(() => {
    const map = new Map<string, number>()
    for (const q of eligibleQuestions) {
      if (q.type === 'multiple_choice') {
        map.set(q.year, (map.get(q.year) ?? 0) + 1)
      }
    }
    return map
  }, [eligibleQuestions])

  return (
    <section>
      <div className="paperListCard">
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
          const hasSubActions =
            multiCount > 0 || ys.wrongLatestCount > 0 || (ys.answeredCount > 0 && unseenCount > 0)
          const isExpanded = expandedYear === ys.year

          return (
            <article key={ys.year} className="paperCard paperRow">
              <div className="paperRowMain">
                <div className="paperRowInfo">
                  <span className="paperYearPill">{ys.year}</span>
                  <div className="paperRowBody">
                    <div className="paperRowHeadLine">
                      <h3 className="paperTitle">{ys.year} 年真题卷</h3>
                      {fullRun ? (
                        <span className={`scorePill ${passed ? 'pass' : 'warn'}`}>
                          {fullRun.totalScore}/{fullRun.maxScore}分
                        </span>
                      ) : (
                        <span className="paperCountTag">{ys.eligibleCount} 题</span>
                      )}
                    </div>
                    <div className="paperRowMetaLine">
                      <span>
                        已做 {ys.answeredCount}/{ys.eligibleCount}
                        {ys.isolatedCount > 0 ? ` · ${ys.isolatedCount} 隔离` : ''}
                        {ys.wrongLatestCount > 0 ? ` · 错 ${ys.wrongLatestCount}` : ''}
                      </span>
                      {subsetInfo && (
                        <span className="paperSubsetMeta">
                          最近 {subsetInfo.label} {subsetInfo.run.totalScore}/{subsetInfo.run.maxScore}分
                        </span>
                      )}
                    </div>
                    <div className="miniTrack paperInlineTrack" aria-hidden="true">
                      <div className="miniFill" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                </div>

                <div className="paperRowActions">
                  <button
                    type="button"
                    className="btn sm paperMainBtn"
                    onClick={() => onStartAnnualPaper(ys.year, 'all')}
                  >
                    <PlayIcon size={13} />
                    <span>刷整卷</span>
                  </button>
                  {hasSubActions && (
                    <button
                      type="button"
                      className={`btn sm ghost paperMoreBtn${isExpanded ? ' open' : ''}`}
                      aria-expanded={isExpanded}
                      aria-label={`展开 ${ys.year} 年专项入口`}
                      onClick={() => setExpandedYear((prev) => (prev === ys.year ? null : ys.year))}
                    >
                      <span>专项</span>
                      <ChevronDownIcon size={13} />
                    </button>
                  )}
                </div>
              </div>

              {isExpanded && hasSubActions && (
                <div className="paperSubActionsRow">
                  {multiCount > 0 && (
                    <button
                      type="button"
                      className="btn sm paperSubBtn multi"
                      onClick={() => onStartAnnualPaper(ys.year, 'multi')}
                    >
                      仅多选 ({multiCount})
                    </button>
                  )}
                  {ys.wrongLatestCount > 0 && (
                    <button
                      type="button"
                      className="btn sm paperSubBtn wrong"
                      onClick={() => onStartAnnualPaper(ys.year, 'wrong')}
                    >
                      重练错题 ({ys.wrongLatestCount})
                    </button>
                  )}
                  {ys.answeredCount > 0 && unseenCount > 0 && (
                    <button
                      type="button"
                      className="btn sm soft paperSubBtn"
                      onClick={() => onStartAnnualPaper(ys.year, 'unseen')}
                    >
                      只刷未做 ({unseenCount})
                    </button>
                  )}
                </div>
              )}
            </article>
          )
        })}
      </div>

      {onStartMockExam && eligibleQuestions.length >= 20 && (
        <div className="mockExamCard">
          <div className="mockExamInfo">
            <div className="mockExamTitleLine">
              <ClockIcon size={14} />
              <h3 className="mockExamTitle">120 分跨年仿真模考</h3>
            </div>
            <p className="mockExamDesc">80 单选 + 20 多选 · 150 分钟倒计时</p>
          </div>
          <div className="mockExamControls">
            <div className="modeSegment compact" role="group" aria-label="仿真模考组卷策略">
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
            <button
              type="button"
              className="btn sm paperMainBtn"
              onClick={() => onStartMockExam(mockStrategy)}
            >
              <PlayIcon size={13} />
              <span>开始仿真模考</span>
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
