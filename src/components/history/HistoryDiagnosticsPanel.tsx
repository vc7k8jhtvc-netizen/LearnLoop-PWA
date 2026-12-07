import type { HistoryDiagnostics, PartBreakdownEntry, WeakKpEntry } from '../../lib/historyDiagnostics'
import { MistakeReasonCard } from './MistakeReasonCard'
import { PartMasteryCard } from './PartMasteryCard'
import { TrendChartCard } from './TrendChartCard'
import { TypeBreakdownCard } from './TypeBreakdownCard'
import { WeakKpsCard } from './WeakKpsCard'

export { formatBeijingShortDate } from './TrendChartCard'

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

export function HistoryDiagnosticsPanel({
  diagnostics,
  showSubjectPrefix,
  onStartPartDrill,
  onStartWeakKpDrill,
  onOpenWeakKpLecture,
  onStartMistakeReasonDrill,
}: Props) {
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

  return (
    <div className="diagGrid" role="region" aria-label="做题诊断看板">
      <TrendChartCard trendPoints={trendPoints} hasFullExamTrend={hasFullExamTrend} />

      <TypeBreakdownCard
        typeBreakdown={typeBreakdown}
        timedRunCount={timedRunCount}
        avgElapsedMs={avgElapsedMs}
        avgSecPerQuestion={avgSecPerQuestion}
      />

      {hasPartData && (
        <PartMasteryCard
          partBreakdown={partBreakdown}
          showSubjectPrefix={showSubjectPrefix}
          onStartPartDrill={onStartPartDrill}
        />
      )}

      {weakKps.length > 0 && (
        <WeakKpsCard
          weakKps={weakKps}
          showSubjectPrefix={showSubjectPrefix}
          onStartWeakKpDrill={onStartWeakKpDrill}
          onOpenWeakKpLecture={onOpenWeakKpLecture}
        />
      )}

      {mistakeReasons.entries.length > 0 && (
        <MistakeReasonCard mistakeReasons={mistakeReasons} onStartMistakeReasonDrill={onStartMistakeReasonDrill} />
      )}
    </div>
  )
}
