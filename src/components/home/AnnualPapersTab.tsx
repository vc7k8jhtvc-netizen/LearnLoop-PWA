import { useMemo, useState } from 'preact/hooks'
import type { Question } from '../../types'
import type { YearSummary } from '../../lib/stats'
import { ClockIcon, PlayIcon } from '../Icons'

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
      {onStartMockExam && eligibleQuestions.length >= 20 && (
        <div className="mockExamCard">
          <div className="mockExamInfo">
            <div className="mockExamEyebrow">
              <ClockIcon size={13} />
              <span>跨年仿真模考 · 150 分钟倒计时</span>
            </div>
            <h3 className="mockExamTitle">120 分全真随机组卷</h3>
            <p className="mockExamDesc">
              严格按官方结构跨年份抽取 80 道单选 + 20 道多选（满分 120 分，及格线 72 分）
            </p>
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
              className="btn sm primary"
              onClick={() => onStartMockExam(mockStrategy)}
            >
              <PlayIcon size={13} />
              <span>开始仿真模考</span>
            </button>
          </div>
        </div>
      )}

      <div className="paperGrid">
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
          return (
            <article key={ys.year} className="paperCard">
              <div className="paperHead">
                <div className="paperTitleGroup">
                  <span className="paperYearBadge">{ys.year}</span>
                  <div>
                    <h3 className="paperTitle">{ys.year} 年真题卷</h3>
                    <div className="paperSubMeta">
                      已做 {ys.answeredCount}/{ys.eligibleCount} 题
                      {ys.isolatedCount > 0 ? ` · ${ys.isolatedCount} 题已隔离` : ''}
                    </div>
                    {subsetInfo && (
                      <div className="paperSubsetMeta">
                        最近练习：{subsetInfo.label} {subsetInfo.run.totalScore}/
                        {subsetInfo.run.maxScore}分
                      </div>
                    )}
                  </div>
                </div>

                {fullRun ? (
                  <span className={`scorePill ${passed ? 'pass' : 'warn'}`}>
                    {fullRun.totalScore}/{fullRun.maxScore}分
                  </span>
                ) : (
                  <span className="paperCountTag">{ys.eligibleCount} 题</span>
                )}
              </div>

              <div className="miniTrack paperProgressTrack" aria-hidden="true">
                <div className="miniFill" style={{ width: `${pct}%` }} />
              </div>

              <div className="paperActionBar">
                <button
                  type="button"
                  className="btn sm primary paperMainBtn"
                  onClick={() => onStartAnnualPaper(ys.year, 'all')}
                >
                  <PlayIcon size={13} />
                  <span>刷整卷</span>
                </button>

                {multiCount > 0 && (
                  <button
                    type="button"
                    className="btn sm paperSubBtn multi"
                    onClick={() => onStartAnnualPaper(ys.year, 'multi')}
                  >
                    仅多选 ({multiCount})
                  </button>
                )}

                {ys.wrongLatestCount > 0 ? (
                  <button
                    type="button"
                    className="btn sm paperSubBtn wrong"
                    onClick={() => onStartAnnualPaper(ys.year, 'wrong')}
                  >
                    错题 ({ys.wrongLatestCount})
                  </button>
                ) : (
                  ys.answeredCount > 0 &&
                  unseenCount > 0 && (
                    <button
                      type="button"
                      className="btn sm soft paperSubBtn"
                      onClick={() => onStartAnnualPaper(ys.year, 'unseen')}
                    >
                      未做 ({unseenCount})
                    </button>
                  )
                )}
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
