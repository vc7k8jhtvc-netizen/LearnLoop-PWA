import type { TrendPoint } from '../../lib/historyDiagnostics'
import { TrendingUpIcon } from '../Icons'

export function formatBeijingShortDate(ts: number): string {
  const d = new Date(ts + 8 * 3600 * 1000)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`
}

interface TrendChartCardProps {
  trendPoints: TrendPoint[]
  hasFullExamTrend: boolean
}

export function TrendChartCard({ trendPoints, hasFullExamTrend }: TrendChartCardProps) {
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

  const trendAria =
    trendPoints.length > 0
      ? `得分率走势图，共${trendPoints.length}次记录，最新${trendPoints[trendPoints.length - 1].pct}%${
          trendPoints.some((pt) => pt.hasEstimatedScore) ? '，部分记录含估算配分' : ''
        }`
      : '暂无走势数据'

  return (
    <section className="diagCard">
      <div className="diagCardHead">
        <h2 className="diagCardTitle">
          <TrendingUpIcon size={16} />
          {hasFullExamTrend ? '整卷得分率走势' : '近期练习得分率走势'}
        </h2>
        <span className="diagCardSub">
          {trendPoints.length > 1
            ? `近 ${trendPoints.length} 次已评完 · 虚线为 60%`
            : trendPoints.length === 1
              ? '再完成 1 次已评练习即可生成走势'
              : '完成 ≥20 分练习或整卷模考并评完后生成走势'}
        </span>
      </div>

      {trendPoints.length === 0 ? (
        <p className="diagCardSub">暂未满足走势统计条件，完成整卷真题或随机模考即可查看趋势。</p>
      ) : trendPoints.length === 1 ? (
        (() => {
          const pt = trendPoints[0]
          const passed = pt.pct >= 60
          return (
            <div className="trendSingleSummary" role="group" aria-label={`最近一次得分率 ${pt.pct}%：${pt.title}`}>
              <div className="trendSingleTop">
                <strong className="trendSinglePct">{pt.pct}%</strong>
                <span className={`trendSingleBadge ${passed ? 'pass' : 'warn'}`}>
                  {passed ? '已达 60% 线' : '低于 60% 线'}
                </span>
              </div>
              <div className="trendSingleMeta">
                <span className="trendSingleTitle">{pt.title}</span>
                <span>
                  {formatBeijingShortDate(pt.settledAt)} · {pt.score}/{pt.gradedMaxScore ?? pt.maxScore} 分
                </span>
                {pt.hasEstimatedScore && <span className="chip">估算配分</span>}
              </div>
              <div className="trendSingleTrack" aria-hidden="true">
                <i className={passed ? 'pass' : 'warn'} style={{ width: `${Math.max(4, Math.min(100, pt.pct))}%` }} />
              </div>
            </div>
          )
        })()
      ) : (
        <div className="trendChartWrap" role="group" aria-label="得分率走势图" tabIndex={0}>
          <svg className="trendChartSvg" viewBox={`0 0 ${svgW} ${svgH}`} role="img" aria-label={trendAria}>
            <defs>
              <linearGradient id="history-trend-area-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="var(--brand)" stop-opacity="0.2" />
                <stop offset="100%" stop-color="var(--brand)" stop-opacity="0" />
              </linearGradient>
            </defs>
            <line x1={padL} y1={yAtPct(100)} x2={svgW - padR} y2={yAtPct(100)} stroke="var(--line)" stroke-width="1" />
            <line x1={padL} y1={passY} x2={svgW - padR} y2={passY} className="trendPassLine" />
            <line x1={padL} y1={yAtPct(0)} x2={svgW - padR} y2={yAtPct(0)} stroke="var(--line)" stroke-width="1" />

            <text x={padL - 5} y={yAtPct(100) + 3} text-anchor="end" className="trendAxisText">
              100%
            </text>
            <text x={padL - 5} y={passY + 3} text-anchor="end" className="trendAxisText">
              60%
            </text>
            <text x={padL - 5} y={yAtPct(0) + 3} text-anchor="end" className="trendAxisText">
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
                    className={`trendPointDot${pt.maxScore > 0 && pt.score / pt.maxScore >= 0.6 ? ' pass' : ''}`}
                  >
                    <title>
                      {pt.title}：{pt.score}/{pt.gradedMaxScore ?? pt.maxScore} 分 ({pt.pct}%)
                      {pt.pendingCount ? ` · 含 ${pt.pendingCount} 题待批` : ''}
                      {pt.hasEstimatedScore ? ' · 含估算配分' : ''}
                    </title>
                  </circle>
                  {showLabel && (
                    <text x={x} y={Math.max(padT + 8, y - 7)} text-anchor="middle" className="trendAxisText">
                      {pt.pct}%
                    </text>
                  )}
                  {showLabel && (
                    <text x={x} y={svgH - 6} text-anchor="middle" className="trendAxisText">
                      {formatBeijingShortDate(pt.settledAt)}
                      {pt.hasEstimatedScore ? '·估' : ''}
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
                {pt.hasEstimatedScore ? '（含估算配分）' : ''}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  )
}
