import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { Question } from '../../types'
import type { YearSummary } from '../../lib/stats'
import { ChevronDownIcon, PlayIcon } from '../Icons'
import { getAnnualTabState, setAnnualTabState } from './homeTabStateCache'
import '../../styles/home-annual.css'

interface Props {
  subjectCode?: string
  yearSummaries: YearSummary[]
  eligibleQuestions: Question[]
  onStartAnnualPaper: (
    year: string,
    mode?: 'all' | 'multi' | 'objective_cases' | 'subjective_cases' | 'unseen' | 'wrong',
  ) => void
}

export function AnnualPapersTab({
  subjectCode = 'default',
  yearSummaries,
  eligibleQuestions,
  onStartAnnualPaper,
}: Props) {
  const [expandedYear, setExpandedYear] = useState<string | null>(
    () => getAnnualTabState(subjectCode)?.expandedYear ?? null,
  )
  const previousSubjectCodeRef = useRef(subjectCode)

  useEffect(() => {
    if (previousSubjectCodeRef.current === subjectCode) return
    previousSubjectCodeRef.current = subjectCode
    setExpandedYear(getAnnualTabState(subjectCode)?.expandedYear ?? null)
  }, [subjectCode])

  function toggleYear(year: string) {
    setExpandedYear((prev) => {
      const next = prev === year ? null : year
      setAnnualTabState(subjectCode, { expandedYear: next })
      return next
    })
  }

  const countsByYear = useMemo(() => {
    const map = new Map<string, { multi: number; objCase: number; subjCase: number }>()
    for (const q of eligibleQuestions) {
      const cur = map.get(q.year) ?? { multi: 0, objCase: 0, subjCase: 0 }
      if (q.type === 'multiple_choice') cur.multi += 1
      else if (q.type === 'indefinite_choice') cur.objCase += 1
      else if (q.type === 'short_answer') cur.subjCase += 1
      map.set(q.year, cur)
    }
    return map
  }, [eligibleQuestions])

  return (
    <section>
      <div className="paperListCard">
        {yearSummaries.map((ys) => {
          const pct = ys.eligibleCount > 0 ? Math.round((ys.answeredCount / ys.eligibleCount) * 100) : 0
          const fullRun = ys.latestFullRun
          const scoreRatio = fullRun && fullRun.maxScore > 0 ? fullRun.totalScore / fullRun.maxScore : null
          const passed = !fullRun?.pendingCount && scoreRatio !== null && scoreRatio >= 0.6
          const subsetInfo =
            ys.latestSubsetRun && (!fullRun || ys.latestSubsetRun.run.settledAt > fullRun.settledAt)
              ? ys.latestSubsetRun
              : null
          const unseenCount = Math.max(0, ys.eligibleCount - ys.answeredCount)
          const yearTypeCounts = countsByYear.get(ys.year) ?? { multi: 0, objCase: 0, subjCase: 0 }
          const multiCount = yearTypeCounts.multi
          const objCaseCount = yearTypeCounts.objCase
          const subjCaseCount = yearTypeCounts.subjCase
          const hasSubActions =
            multiCount > 0 ||
            objCaseCount > 0 ||
            subjCaseCount > 0 ||
            ys.wrongLatestCount > 0 ||
            (ys.answeredCount > 0 && unseenCount > 0)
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
                          {fullRun.pendingCount ? '暂计 ' : ''}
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
                      aria-label={`${isExpanded ? '收起' : '展开'} ${ys.year} 年专项入口`}
                      onClick={() => toggleYear(ys.year)}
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
                  {objCaseCount > 0 && (
                    <button
                      type="button"
                      className="btn sm paperSubBtn multi"
                      onClick={() => onStartAnnualPaper(ys.year, 'objective_cases')}
                    >
                      客观案例 ({objCaseCount})
                    </button>
                  )}
                  {subjCaseCount > 0 && (
                    <button
                      type="button"
                      className="btn sm paperSubBtn subjective"
                      onClick={() => onStartAnnualPaper(ys.year, 'subjective_cases')}
                    >
                      主观案例 ({subjCaseCount})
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
    </section>
  )
}
