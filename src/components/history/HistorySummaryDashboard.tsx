import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { HistorySummaryMetrics } from '../../lib/historyDiagnostics'
import { BookOpenIcon, FileTextIcon, TargetIcon, TrendingUpIcon } from '../Icons'

interface HistorySummaryDashboardProps {
  summary: HistorySummaryMetrics
}

const GAUGE_CX = 72
const GAUGE_CY = 68
const GAUGE_R = 52
const GAUGE_START_DEG = 160
const GAUGE_SWEEP_DEG = 220
const GAUGE_SCALE_PCTS = [0, 20, 40, 60, 80, 100] as const
const GAUGE_SWEEP_DELAY_MS = 480
const GAUGE_SWEEP_DURATION_MS = 900
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function polarPoint(cx: number, cy: number, r: number, deg: number): { x: number; y: number } {
  const rad = (deg * Math.PI) / 180
  return {
    x: Math.round((cx + r * Math.cos(rad)) * 100) / 100,
    y: Math.round((cy + r * Math.sin(rad)) * 100) / 100,
  }
}

const ARC_START = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R, GAUGE_START_DEG)
const ARC_END = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R, GAUGE_START_DEG + GAUGE_SWEEP_DEG)
const ARC_PATH = `M ${ARC_START.x} ${ARC_START.y} A ${GAUGE_R} ${GAUGE_R} 0 1 1 ${ARC_END.x} ${ARC_END.y}`

function getInitialGaugePct(targetPct: number, hasValue: boolean): number {
  if (!hasValue) return 0
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return targetPct
  return window.matchMedia(REDUCED_MOTION_QUERY).matches ? targetPct : 0
}

function useGaugeProgress(targetPct: number, hasValue: boolean): number {
  const [displayPct, setDisplayPct] = useState(() => getInitialGaugePct(targetPct, hasValue))
  const displayPctRef = useRef(displayPct)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      displayPctRef.current = targetPct
      setDisplayPct(targetPct)
      return
    }

    const reducedMotion = window.matchMedia(REDUCED_MOTION_QUERY)
    let delayId: number | undefined
    let frameId: number | undefined

    const finish = () => {
      displayPctRef.current = targetPct
      setDisplayPct(targetPct)
    }

    const start = () => {
      delayId = window.setTimeout(() => {
        delayId = undefined

        if (reducedMotion.matches || !hasValue) {
          finish()
          return
        }

        const startPct = displayPctRef.current
        let startTime: number | undefined

        const step = (now: number) => {
          startTime ??= now
          const progress = Math.min((now - startTime) / GAUGE_SWEEP_DURATION_MS, 1)
          const easedProgress = 1 - (1 - progress) ** 3
          const nextPct = progress === 1 ? targetPct : startPct + (targetPct - startPct) * easedProgress
          displayPctRef.current = nextPct
          setDisplayPct(nextPct)

          if (progress < 1) frameId = window.requestAnimationFrame(step)
          else frameId = undefined
        }

        frameId = window.requestAnimationFrame(step)
      }, GAUGE_SWEEP_DELAY_MS)
    }

    const handleMotionChange = (event: MediaQueryListEvent | MediaQueryList) => {
      if (!event.matches) return
      if (delayId !== undefined) window.clearTimeout(delayId)
      if (frameId !== undefined) window.cancelAnimationFrame(frameId)
      finish()
    }

    if (!hasValue || reducedMotion.matches || displayPctRef.current === targetPct) finish()
    else start()

    if (typeof reducedMotion.addEventListener === 'function') {
      reducedMotion.addEventListener('change', handleMotionChange)
    } else {
      reducedMotion.addListener(handleMotionChange)
    }

    return () => {
      if (delayId !== undefined) window.clearTimeout(delayId)
      if (frameId !== undefined) window.cancelAnimationFrame(frameId)
      if (typeof reducedMotion.removeEventListener === 'function') {
        reducedMotion.removeEventListener('change', handleMotionChange)
      } else {
        reducedMotion.removeListener(handleMotionChange)
      }
    }
  }, [hasValue, targetPct])

  return displayPct
}

interface RadialArcGaugeProps {
  pct: number
  hasValue: boolean
  tone: 'brand' | 'pass'
  markerPct?: number
  children: (displayPct: number) => JSX.Element | JSX.Element[]
}

function RadialArcGauge({ pct, hasValue, tone, markerPct, children }: RadialArcGaugeProps) {
  const clampedPct = hasValue ? Math.max(0, Math.min(100, pct)) : 0
  const tipAngle = GAUGE_START_DEG + (clampedPct / 100) * GAUGE_SWEEP_DEG
  const tip = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_R, tipAngle)

  const markerLine =
    typeof markerPct === 'number'
      ? {
          inner: polarPoint(GAUGE_CX, GAUGE_CY, 43.5, GAUGE_START_DEG + (markerPct / 100) * GAUGE_SWEEP_DEG),
          outer: polarPoint(GAUGE_CX, GAUGE_CY, 60.5, GAUGE_START_DEG + (markerPct / 100) * GAUGE_SWEEP_DEG),
          passed: hasValue && clampedPct >= markerPct,
        }
      : null

  return (
    <div className="summaryGaugeBox">
      <svg className="summaryGaugeSvg" viewBox="0 0 144 96" aria-hidden="true" focusable="false">
        {GAUGE_SCALE_PCTS.map((step) => {
          const angle = GAUGE_START_DEG + (step / 100) * GAUGE_SWEEP_DEG
          const p1 = polarPoint(GAUGE_CX, GAUGE_CY, 41.5, angle)
          const p2 = polarPoint(GAUGE_CX, GAUGE_CY, 44, angle)
          return <line key={step} x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} className="summaryGaugeTick" />
        })}

        <path d={ARC_PATH} className="summaryGaugeTrack" />

        {hasValue && clampedPct > 0 && (
          <>
            <path
              d={ARC_PATH}
              pathLength="100"
              strokeDasharray={`${clampedPct} 100`}
              className={`summaryGaugeGlow ${tone}`}
            />
            <path
              d={ARC_PATH}
              pathLength="100"
              strokeDasharray={`${clampedPct} 100`}
              className={`summaryGaugeFill ${tone}`}
            />
          </>
        )}

        {hasValue && markerLine && (
          <line
            x1={markerLine.inner.x}
            y1={markerLine.inner.y}
            x2={markerLine.outer.x}
            y2={markerLine.outer.y}
            className={`summaryGaugeMarker${markerLine.passed ? ' passed' : ''}`}
          />
        )}

        {hasValue && <circle cx={tip.x} cy={tip.y} r="3.4" className={`summaryGaugeTip ${tone}`} />}
      </svg>

      <div className="summaryGaugeReadout">{children(clampedPct)}</div>
    </div>
  )
}

export function HistorySummaryDashboard({ summary }: HistorySummaryDashboardProps) {
  const sparkSlots = [0, 1, 2, 3, 4, 5, 6, 7] as const
  const scoreGaugePct = useGaugeProgress(summary.avgPct, summary.hasGradedScore)
  const passGaugePct = useGaugeProgress(summary.passRatePct ?? 0, summary.gradedRunCount > 0)
  const displayedPassedCount =
    summary.passRatePct !== null && summary.passRatePct > 0
      ? Math.round((summary.passedCount * passGaugePct) / summary.passRatePct)
      : summary.passedCount

  const outcomeSegments = [
    { key: 'correct', count: summary.correctItems, label: '对' },
    { key: 'omission', count: summary.omissionItems, label: '部分' },
    { key: 'wrong', count: summary.wrongItems, label: '错' },
    { key: 'pending', count: summary.pendingAnsweredItems, label: '待评' },
  ].filter((seg) => seg.count > 0)

  return (
    <section className="historySummaryGrid" aria-label="学习档案汇总">
      {/* 1. Completed Practice Runs + 8-Run Rhythm Sparkline */}
      <div className="summaryTile">
        <div className="summaryTileHead">
          <span className="summaryTileLabel">
            <FileTextIcon size={16} /> 完成练习
          </span>
          <span className="summaryTileBadge">
            {summary.count > 0 ? `均 ${summary.avgQuestionsPerRun} 题/轮` : '暂无'}
          </span>
        </div>

        <div className="summaryTileVisual meter">
          <strong className="summaryTileValue">
            {summary.count}
            <small> 轮</small>
          </strong>
          <div className="summarySparkWrap">
            <svg className="summarySparkSvg" viewBox="0 0 160 44" aria-hidden="true" focusable="false">
              {sparkSlots.map((slot) => (
                <rect key={slot} x={6 + slot * 20} y="4" width="12" height="34" rx="4" className="summarySparkSlot" />
              ))}
              <line x1="2" x2="158" y1="17.6" y2="17.6" className="summarySparkGuide" />
              {summary.recentRuns.map((run, idx) => {
                const barH = Math.max(7, Math.round(((run.pct ?? 35) / 100) * 34))
                const barY = 38 - barH
                const tone = run.passed ? 'pass' : run.pending && run.pct === null ? 'pending' : 'brand'
                const isLatest = idx === summary.recentRuns.length - 1
                return (
                  <g key={run.id}>
                    <rect
                      x={6 + idx * 20}
                      y={barY}
                      width="12"
                      height={barH}
                      rx="4"
                      className={`summarySparkBar ${tone}`}
                    />
                    {isLatest && <circle cx={12 + idx * 20} cy="41.8" r="1.8" className="summarySparkLatestDot" />}
                  </g>
                )
              })}
            </svg>
          </div>
        </div>

        <div className="summaryTileFoot">
          {summary.count === 0
            ? '交卷后记录练习节奏'
            : summary.pendingRunCount > 0
              ? `近 ${summary.recentRuns.length} 轮节奏 · ${summary.pendingRunCount} 轮待自评`
              : `近 ${summary.recentRuns.length} 轮得分节奏 · 虚线 60%`}
        </div>
      </div>

      {/* 2. Total Answered + Stacked Outcome Meter */}
      <div className="summaryTile">
        <div className="summaryTileHead">
          <span className="summaryTileLabel">
            <BookOpenIcon size={16} /> 累计作答
          </span>
          <span
            className={`summaryTileBadge${summary.correctRatePct !== null && summary.correctRatePct >= 60 ? ' pass' : ''}`}
          >
            {summary.correctRatePct !== null
              ? `全对 ${summary.correctRatePct}%`
              : summary.pendingAnsweredItems > 0
                ? `待评 ${summary.pendingAnsweredItems}`
                : '未作答'}
          </span>
        </div>

        <div className="summaryTileVisual meter">
          <strong className="summaryTileValue">
            {summary.totalAnswered}
            <small> 题</small>
          </strong>
          <div className="summaryOutcomeWrap">
            <div className="summaryOutcomeBar" aria-hidden="true">
              {outcomeSegments.map((seg) => (
                <span key={seg.key} className={`summaryOutcomeSeg ${seg.key}`} style={{ flexGrow: seg.count }} />
              ))}
            </div>
          </div>
        </div>

        <div className="summaryTileFoot">
          {summary.totalAnswered === 0 ? (
            '完成作答后展示正误构成'
          ) : (
            <div className="summaryOutcomeLegend">
              {outcomeSegments.map((seg) => (
                <span key={seg.key} className="summaryOutcomeLegendItem">
                  <i className={`summaryOutcomeDot ${seg.key}`} aria-hidden="true" />
                  {seg.label} {seg.count}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 3. Composite Score Rate Radial Arc Gauge */}
      <div className="summaryTile accent">
        <div className="summaryTileHead">
          <span className="summaryTileLabel">
            <TrendingUpIcon size={16} /> 综合得分率
          </span>
          {!summary.hasGradedScore ? (
            <span className="summaryTileBadge">待评分</span>
          ) : scoreGaugePct >= 60 ? (
            <span className="summaryTileBadge pass">已达标</span>
          ) : (
            <span className="summaryTileBadge warn">冲刺中</span>
          )}
        </div>

        <div className="summaryTileVisual gauge">
          <RadialArcGauge pct={scoreGaugePct} hasValue={summary.hasGradedScore} tone="brand" markerPct={60}>
            {(displayPct) => (
              <>
                <strong className="summaryTileValue">
                  {summary.hasGradedScore ? `${Math.round(displayPct)}%` : '—'}
                </strong>
                <span className="summaryGaugeSub">60% 达标线</span>
              </>
            )}
          </RadialArcGauge>
        </div>

        <div className="summaryTileFoot">
          {!summary.hasGradedScore
            ? '完成评分后生成得分仪表'
            : scoreGaugePct >= 60
              ? `高于及格线 +${Math.round(scoreGaugePct - 60)}%`
              : `距 60% 及格线差 ${Math.ceil(60 - scoreGaugePct)}%`}
        </div>
      </div>

      {/* 4. 60%+ Pass Rate Radial Arc Gauge */}
      <div className={`summaryTile${summary.passedCount > 0 ? ' pass' : ''}`}>
        <div className="summaryTileHead">
          <span className="summaryTileLabel">
            <TargetIcon size={16} /> 得分率达到 60%
          </span>
          <span
            className={`summaryTileBadge${
              summary.passRatePct !== null ? (passGaugePct >= 60 ? ' pass' : ' brand') : ''
            }`}
          >
            {summary.passRatePct !== null ? `达标 ${Math.round(passGaugePct)}%` : '0 轮'}
          </span>
        </div>

        <div className="summaryTileVisual gauge">
          <RadialArcGauge pct={passGaugePct} hasValue={summary.gradedRunCount > 0} tone="pass">
            {() => (
              <>
                <strong className="summaryTileValue">
                  {displayedPassedCount}
                  <small> 次</small>
                </strong>
                <span className="summaryGaugeSub">
                  {summary.gradedRunCount > 0 ? `共 ${summary.gradedRunCount} 轮已评` : '待评分'}
                </span>
              </>
            )}
          </RadialArcGauge>
        </div>

        <div className="summaryTileFoot">
          {summary.gradedRunCount === 0
            ? '完成评分后统计达标率'
            : `达标率 ${Math.round(passGaugePct)}%（${displayedPassedCount}/${summary.gradedRunCount} 轮）`}
        </div>
      </div>
    </section>
  )
}
