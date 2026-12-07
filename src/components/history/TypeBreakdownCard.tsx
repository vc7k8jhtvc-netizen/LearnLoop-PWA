import type { TypeBreakdown } from '../../lib/historyDiagnostics'
import { formatDurationHuman } from '../../lib/stats'
import { ClockIcon } from '../Icons'

interface TypeBreakdownCardProps {
  typeBreakdown: TypeBreakdown
  timedRunCount: number
  avgElapsedMs: number | null
  avgSecPerQuestion: number | null
}

export function TypeBreakdownCard({
  typeBreakdown,
  timedRunCount,
  avgElapsedMs,
  avgSecPerQuestion,
}: TypeBreakdownCardProps) {
  const hasSingleOrMulti = typeBreakdown.singleTotal + typeBreakdown.multiTotal > 0
  const hasIndefinite = typeBreakdown.indefiniteTotal > 0
  const hasSubjective = typeBreakdown.subjectiveTotal + typeBreakdown.subjectivePending > 0
  const hasTypeData = hasSingleOrMulti || hasIndefinite || hasSubjective
  const singleWrongPct = Math.max(0, 100 - typeBreakdown.singlePct)

  return (
    <section className="diagCard">
      <div className="diagCardHead">
        <h3 className="diagCardTitle">题型正确率与用时</h3>
        {timedRunCount > 0 && avgElapsedMs !== null && (
          <span className="diagCardSub">
            <ClockIcon size={12} /> 平均用时 {formatDurationHuman(avgElapsedMs)}
            {avgSecPerQuestion !== null ? ` · ${avgSecPerQuestion}s/题` : ''}
          </span>
        )}
      </div>

      {!hasTypeData ? (
        <p className="diagCardSub">暂无题型答题明细。</p>
      ) : (
        <div className="breakdownStackList">
          {(hasSingleOrMulti || (!hasIndefinite && !hasSubjective)) && (
            <>
              <div>
                <div className="breakdownRowHead">
                  <span>单选题（共 {typeBreakdown.singleTotal} 题）</span>
                  <strong>正确率 {typeBreakdown.singlePct}%</strong>
                </div>
                <div className="stackedBar" role="img" aria-label={`单选题正确率 ${typeBreakdown.singlePct}%`}>
                  {typeBreakdown.singlePct > 0 && (
                    <span className="stackedSeg correct" style={{ width: `${typeBreakdown.singlePct}%` }} />
                  )}
                  {singleWrongPct > 0 && <span className="stackedSeg wrong" style={{ width: `${singleWrongPct}%` }} />}
                </div>
                <div className="breakdownLegend">
                  <span>
                    <i className="legendDot correct" />
                    正确 {typeBreakdown.singleCorrect}
                  </span>
                  <span>
                    <i className="legendDot wrong" />
                    错选/跳过 {Math.max(0, typeBreakdown.singleTotal - typeBreakdown.singleCorrect)}
                  </span>
                </div>
              </div>

              <div>
                <div className="breakdownRowHead">
                  <span>多选题（共 {typeBreakdown.multiTotal} 题）</span>
                  <strong>
                    全对 {typeBreakdown.multiCorrectPct}% · 少选 {typeBreakdown.multiOmissionPct}%
                  </strong>
                </div>
                <div
                  className="stackedBar"
                  role="img"
                  aria-label={`多选题全对 ${typeBreakdown.multiCorrectPct}%，少选 ${typeBreakdown.multiOmissionPct}%`}
                >
                  {typeBreakdown.multiCorrectPct > 0 && (
                    <span className="stackedSeg correct" style={{ width: `${typeBreakdown.multiCorrectPct}%` }} />
                  )}
                  {typeBreakdown.multiOmissionPct > 0 && (
                    <span className="stackedSeg omission" style={{ width: `${typeBreakdown.multiOmissionPct}%` }} />
                  )}
                  {typeBreakdown.multiWrongPct > 0 && (
                    <span className="stackedSeg wrong" style={{ width: `${typeBreakdown.multiWrongPct}%` }} />
                  )}
                </div>
                <div className="breakdownLegend">
                  <span>
                    <i className="legendDot correct" />
                    全对 {typeBreakdown.multiCorrect}
                  </span>
                  <span>
                    <i className="legendDot omission" />
                    少选 {typeBreakdown.multiOmission}
                  </span>
                  <span>
                    <i className="legendDot wrong" />
                    错选/跳过 {typeBreakdown.multiWrongOrSkipped}
                  </span>
                </div>
              </div>
            </>
          )}

          {hasIndefinite && (
            <div>
              <div className="breakdownRowHead">
                <span>不定项选择题（共 {typeBreakdown.indefiniteTotal} 题）</span>
                <strong>
                  全对 {typeBreakdown.indefiniteCorrectPct}% · 少选 {typeBreakdown.indefiniteOmissionPct}%
                </strong>
              </div>
              <div
                className="stackedBar"
                role="img"
                aria-label={`不定项选择题全对 ${typeBreakdown.indefiniteCorrectPct}%，少选 ${typeBreakdown.indefiniteOmissionPct}%`}
              >
                {typeBreakdown.indefiniteCorrectPct > 0 && (
                  <span className="stackedSeg correct" style={{ width: `${typeBreakdown.indefiniteCorrectPct}%` }} />
                )}
                {typeBreakdown.indefiniteOmissionPct > 0 && (
                  <span className="stackedSeg omission" style={{ width: `${typeBreakdown.indefiniteOmissionPct}%` }} />
                )}
                {typeBreakdown.indefiniteWrongPct > 0 && (
                  <span className="stackedSeg wrong" style={{ width: `${typeBreakdown.indefiniteWrongPct}%` }} />
                )}
              </div>
              <div className="breakdownLegend">
                <span>
                  <i className="legendDot correct" />
                  全对 {typeBreakdown.indefiniteCorrect}
                </span>
                <span>
                  <i className="legendDot omission" />
                  少选 {typeBreakdown.indefiniteOmission}
                </span>
                <span>
                  <i className="legendDot wrong" />
                  错选/跳过 {typeBreakdown.indefiniteWrongOrSkipped}
                </span>
              </div>
            </div>
          )}

          {hasSubjective && (
            <div>
              <div className="breakdownRowHead">
                <span>
                  主观简答题（已评 {typeBreakdown.subjectiveTotal} 题
                  {typeBreakdown.subjectivePending > 0 ? ` · 待评 ${typeBreakdown.subjectivePending} 题` : ''}）
                </span>
                <strong>
                  {typeBreakdown.subjectiveMaxScore > 0
                    ? `得分率 ${typeBreakdown.subjectiveScorePct}%（${typeBreakdown.subjectiveEarnedScore}/${typeBreakdown.subjectiveMaxScore}分）`
                    : '待自评'}
                </strong>
              </div>
              {typeBreakdown.subjectiveTotal > 0 && (
                <div
                  className="stackedBar"
                  role="img"
                  aria-label={`主观简答题得分率 ${typeBreakdown.subjectiveScorePct}%`}
                >
                  {typeBreakdown.subjectiveScorePct > 0 && (
                    <span
                      className={`stackedSeg ${typeBreakdown.subjectiveScorePct >= 60 ? 'correct' : 'omission'}`}
                      style={{ width: `${typeBreakdown.subjectiveScorePct}%` }}
                    />
                  )}
                  {typeBreakdown.subjectiveScorePct < 100 && (
                    <span
                      className="stackedSeg wrong"
                      style={{ width: `${100 - typeBreakdown.subjectiveScorePct}%` }}
                    />
                  )}
                </div>
              )}
              <div className="breakdownLegend">
                <span>
                  <i className="legendDot correct" />
                  满分 {typeBreakdown.subjectiveFullCount}
                </span>
                <span>
                  <i className="legendDot omission" />
                  部分得分 {typeBreakdown.subjectivePartialCount}
                </span>
                <span>
                  <i className="legendDot wrong" />
                  零分 {typeBreakdown.subjectiveZeroCount}
                </span>
                {typeBreakdown.subjectivePending > 0 && (
                  <span>
                    <i className="legendDot pending" />
                    待自评 {typeBreakdown.subjectivePending}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
