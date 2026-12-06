import { useState } from 'preact/hooks'
import type { HistoryDiagnostics, PartBreakdownEntry, WeakKpEntry } from '../../lib/historyDiagnostics'
import { formatDurationHuman } from '../../lib/stats'
import { AlertTriangleIcon, BookOpenIcon, ClockIcon, LayersIcon, TargetIcon, TrendingUpIcon } from '../Icons'

interface Props {
  diagnostics: HistoryDiagnostics
  showSubjectPrefix: boolean
  onStartPartDrill?: (entry: PartBreakdownEntry) => void
  onStartWeakKpDrill?: (entry: WeakKpEntry) => void
  onOpenWeakKpLecture?: (entry: WeakKpEntry, triggerEl?: HTMLElement | null) => void
  onStartMistakeReasonDrill?: (opts: {
    subjectCode: string
    subjectShortName: string
    reasonLabel: string
    questionIds: number[]
  }) => void
}

export function formatBeijingShortDate(ts: number): string {
  const d = new Date(ts + 8 * 3600 * 1000)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`
}

export function HistoryDiagnosticsPanel({
  diagnostics,
  showSubjectPrefix,
  onStartPartDrill,
  onStartWeakKpDrill,
  onOpenWeakKpLecture,
  onStartMistakeReasonDrill,
}: Props) {
  const [showAllWeakKps, setShowAllWeakKps] = useState(false)
  const {
    trendPoints,
    hasFullExamTrend,
    typeBreakdown,
    partBreakdown,
    weakKps,
    mistakeReasons,
    timedRunCount,
    avgElapsedMs,
    avgSecPerQuestion,
  } = diagnostics

  const hasSingleOrMulti = typeBreakdown.singleTotal + typeBreakdown.multiTotal > 0
  const hasIndefinite = typeBreakdown.indefiniteTotal > 0
  const hasSubjective = typeBreakdown.subjectiveTotal + typeBreakdown.subjectivePending > 0
  const hasTypeData = hasSingleOrMulti || hasIndefinite || hasSubjective
  const hasPartData = partBreakdown.some((p) => p.attemptedCount > 0)
  if (
    trendPoints.length === 0 &&
    !hasTypeData &&
    !hasPartData &&
    weakKps.length === 0 &&
    mistakeReasons.entries.length === 0
  ) {
    return null
  }

  // SVG chart geometry
  const svgW = 360
  const svgH = 156
  const padL = 34
  const padR = 16
  const padT = 34
  const padB = 26
  const plotW = svgW - padL - padR
  const plotH = svgH - padT - padB
  const yAtPct = (pct: number) => padT + ((100 - Math.max(0, Math.min(100, pct))) / 100) * plotH
  const passY = yAtPct(60)

  const coords = trendPoints.map((pt, idx) => {
    const x = trendPoints.length === 1 ? padL + plotW / 2 : padL + (idx / (trendPoints.length - 1)) * plotW
    const y = yAtPct(pt.pct)
    return { pt, x, y }
  })

  const pathD = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ')
  const baseY = yAtPct(0)
  const areaD =
    coords.length >= 2
      ? `${pathD} L ${coords[coords.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L ${coords[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`
      : ''

  const singleWrongPct = Math.max(0, 100 - typeBreakdown.singlePct)
  const visibleWeakKps = showAllWeakKps ? weakKps : weakKps.slice(0, 6)

  const trendAria =
    trendPoints.length > 0
      ? `得分率走势图，共${trendPoints.length}次记录，最新${trendPoints[trendPoints.length - 1].pct}%`
      : '暂无走势数据'

  return (
    <div className="diagGrid" role="region" aria-label="做题诊断看板">
      <section className="diagCard">
        <div className="diagCardHead">
          <h3 className="diagCardTitle">
            <TrendingUpIcon size={16} />
            {hasFullExamTrend ? '整卷得分率走势' : '近期练习得分率走势'}
          </h3>
          <span className="diagCardSub">
            {trendPoints.length > 0
              ? `近 ${trendPoints.length} 次 · 虚线为 60%`
              : '完成 ≥20 分练习或整卷模考后生成走势'}
          </span>
        </div>

        {trendPoints.length === 0 ? (
          <p className="diagCardSub">暂未满足走势统计条件，完成整卷真题或随机模考即可查看趋势。</p>
        ) : (
          <div className="trendChartWrap" role="group" aria-label="得分率走势图" tabIndex={0}>
            <svg className="trendChartSvg" viewBox={`0 0 ${svgW} ${svgH}`} role="img" aria-label={trendAria}>
              <defs>
                <linearGradient id="history-trend-area-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.2" />
                  <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
                </linearGradient>
              </defs>
              <line x1={padL} y1={yAtPct(100)} x2={svgW - padR} y2={yAtPct(100)} stroke="var(--line)" strokeWidth="1" />
              <line x1={padL} y1={passY} x2={svgW - padR} y2={passY} className="trendPassLine" />
              <line x1={padL} y1={yAtPct(0)} x2={svgW - padR} y2={yAtPct(0)} stroke="var(--line)" strokeWidth="1" />

              <text x={padL - 5} y={yAtPct(100) + 3} textAnchor="end" className="trendAxisText">
                100%
              </text>
              <text x={padL - 5} y={passY + 3} textAnchor="end" className="trendAxisText">
                60%
              </text>
              <text x={padL - 5} y={yAtPct(0) + 3} textAnchor="end" className="trendAxisText">
                0%
              </text>

              {coords.length >= 2 && <path d={areaD} className="trendAreaFill" />}
              {coords.length >= 2 && <path d={pathD} className="trendPathLine" />}

              {coords.map(({ pt, x, y }, idx) => {
                const showLabel =
                  coords.length <= 6 || idx === 0 || idx === coords.length - 1 || idx === Math.floor(coords.length / 2)
                return (
                  <g key={pt.runId}>
                    <circle
                      cx={x}
                      cy={y}
                      r={coords.length === 1 ? 5.5 : 4}
                      className={`trendPointDot${pt.pct >= 60 ? ' pass' : ''}`}
                    >
                      <title>
                        {pt.title}：{pt.score}/{pt.gradedMaxScore ?? pt.maxScore} 分 ({pt.pct}%)
                        {pt.pendingCount ? ` · 含 ${pt.pendingCount} 题待批` : ''}
                      </title>
                    </circle>
                    {showLabel && (
                      <text x={x} y={Math.max(padT + 8, y - 7)} textAnchor="middle" className="trendAxisText">
                        {pt.pct}%
                      </text>
                    )}
                    {showLabel && (
                      <text x={x} y={svgH - 6} textAnchor="middle" className="trendAxisText">
                        {formatBeijingShortDate(pt.settledAt)}
                      </text>
                    )}
                  </g>
                )
              })}
            </svg>
            <p className="srOnly">得分率走势图可用键盘聚焦，以下为各次练习的得分明细。</p>
            <ol className="srOnly">
              {coords.map(({ pt }) => (
                <li key={`sr-${pt.runId}`}>
                  {formatBeijingShortDate(pt.settledAt)} {pt.title}：{pt.pct}%
                  {pt.pendingCount ? `（含 ${pt.pendingCount} 题待批）` : ''}
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>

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
                    {singleWrongPct > 0 && (
                      <span className="stackedSeg wrong" style={{ width: `${singleWrongPct}%` }} />
                    )}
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
                    <span
                      className="stackedSeg omission"
                      style={{ width: `${typeBreakdown.indefiniteOmissionPct}%` }}
                    />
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

      {hasPartData && (
        <section className="diagCard fullSpan" aria-label="教材分篇掌握度">
          <div className="diagCardHead">
            <h3 className="diagCardTitle">
              <LayersIcon size={16} />
              教材分篇掌握度
            </h3>
            <span className="diagCardSub">按每题主考点归属统计 · 实时反映最新作答结果</span>
          </div>

          <div className="partBreakdownList">
            {partBreakdown.map((entry) => {
              const tone =
                entry.attemptedCount === 0
                  ? 'unseen'
                  : entry.masteryPct >= 75
                    ? 'good'
                    : entry.masteryPct >= 60
                      ? 'mid'
                      : 'low'
              return (
                <div key={`${entry.subjectCode}:${entry.partLabel}`} className="partBreakdownRow">
                  <div className="partBreakdownInfo">
                    <div className="partBreakdownHead">
                      <strong className="partBreakdownTitle">
                        {showSubjectPrefix && <span className="bankSubjectTag">{entry.subjectShortName}</span>}{' '}
                        {entry.partLabel}
                      </strong>
                      <span className={`partBreakdownStat ${tone}`}>
                        {entry.attemptedCount > 0
                          ? `掌握率 ${entry.masteryPct}% · 已练 ${entry.attemptedCount}/${entry.totalCount} 题（${entry.coveragePct}%）`
                          : `未开始 · 共 ${entry.totalCount} 题`}
                      </span>
                    </div>
                    <div
                      className="miniTrack partBreakdownTrack"
                      role="img"
                      aria-label={
                        entry.attemptedCount > 0
                          ? `${entry.partLabel} 掌握率 ${entry.masteryPct}%，已练 ${entry.attemptedCount} 题，共 ${entry.totalCount} 题`
                          : `${entry.partLabel} 尚未作答，共 ${entry.totalCount} 题`
                      }
                    >
                      {entry.attemptedCount > 0 && (
                        <div
                          className={`miniFill partBreakdownFill ${tone}`}
                          style={{ width: `${Math.max(4, Math.min(100, entry.masteryPct))}%` }}
                        />
                      )}
                    </div>
                  </div>
                  {entry.wrongQuestionIds.length > 0 && onStartPartDrill && (
                    <div className="weakKpActions">
                      <button type="button" className="btn soft sm" onClick={() => onStartPartDrill(entry)}>
                        重练错题 ({entry.wrongQuestionIds.length})
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}

      {weakKps.length > 0 && (
        <section className="diagCard fullSpan">
          <div className="diagCardHead">
            <h3 className="diagCardTitle">
              <TargetIcon size={16} />
              高频薄弱考点（当前剩余错题 TOP {Math.min(weakKps.length, showAllWeakKps ? 10 : 6)}）
            </h3>
            {weakKps.length > 6 && (
              <button type="button" className="btn ghost sm" onClick={() => setShowAllWeakKps((v) => !v)}>
                {showAllWeakKps ? '收起到前 6 项' : `展开全部 ${weakKps.length} 项`}
              </button>
            )}
          </div>

          <div className="weakKpList">
            {visibleWeakKps.map((entry) => (
              <div key={`${entry.subjectCode}:${entry.kp.id}`} className="weakKpRow">
                <div className="weakKpInfo">
                  <div className="weakKpTitle">
                    {showSubjectPrefix && <span className="bankSubjectTag">{entry.subjectShortName}</span>}{' '}
                    {entry.kp.title}
                  </div>
                  <div className="weakKpMeta">
                    错 {entry.wrongCount} 题 · 已练 {entry.attemptCount}/{entry.totalCount} 题 · 掌握率{' '}
                    {entry.masteryPct}%
                  </div>
                </div>
                <div className="weakKpActions">
                  {entry.kp.pageStart !== null && onOpenWeakKpLecture && (
                    <button
                      type="button"
                      className="btn ghost sm kpLectureInlineBtn"
                      aria-label={`看讲义：${entry.kp.title}`}
                      onClick={(e) => onOpenWeakKpLecture(entry, e.currentTarget)}
                    >
                      <BookOpenIcon size={12} />
                      <span>看讲义</span>
                    </button>
                  )}
                  {onStartWeakKpDrill && (
                    <button type="button" className="btn soft sm" onClick={() => onStartWeakKpDrill(entry)}>
                      1键重练错题 ({entry.wrongQuestionIds.length})
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {mistakeReasons.entries.length > 0 && (
        <section className="diagCard fullSpan" aria-label="错因画像统计">
          <div className="diagCardHead">
            <h3 className="diagCardTitle">
              <AlertTriangleIcon size={16} />
              错因画像（已标注 {mistakeReasons.annotatedQuestionCount} 题）
            </h3>
            <span className="diagCardSub">按最新有效错因去重统计 · 单题可标多因</span>
          </div>

          <div className="mistakeReasonDiagList">
            {mistakeReasons.entries.map((entry) => (
              <div key={entry.reason} className="mistakeReasonDiagRow">
                <div className="mistakeReasonDiagInfo">
                  <div className="mistakeReasonDiagHead">
                    <strong>{entry.label}</strong>
                    <span>
                      {entry.questionCount} 题 · {entry.pct}%
                    </span>
                  </div>
                  <div className="miniTrack mistakeReasonTrack" aria-hidden="true">
                    <div
                      className="miniFill mistakeReasonFill"
                      style={{ width: `${Math.max(4, Math.min(100, entry.pct))}%` }}
                    />
                  </div>
                </div>
                {onStartMistakeReasonDrill && entry.subjects.length > 0 && (
                  <div className="weakKpActions">
                    {entry.subjects.length === 1 ? (
                      <button
                        type="button"
                        className="btn soft sm"
                        onClick={() =>
                          onStartMistakeReasonDrill({
                            subjectCode: entry.subjects[0].subjectCode,
                            subjectShortName: entry.subjects[0].subjectShortName,
                            reasonLabel: entry.label,
                            questionIds: entry.subjects[0].questionIds,
                          })
                        }
                      >
                        重练 ({entry.subjects[0].questionIds.length})
                      </button>
                    ) : (
                      entry.subjects.map((bucket) => (
                        <button
                          key={bucket.subjectCode}
                          type="button"
                          className="btn soft sm"
                          onClick={() =>
                            onStartMistakeReasonDrill({
                              subjectCode: bucket.subjectCode,
                              subjectShortName: bucket.subjectShortName,
                              reasonLabel: entry.label,
                              questionIds: bucket.questionIds,
                            })
                          }
                        >
                          重练{bucket.subjectShortName} ({bucket.questionIds.length})
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
