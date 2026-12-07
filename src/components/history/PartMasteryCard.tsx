import type { PartBreakdownEntry } from '../../lib/historyDiagnostics'
import { LayersIcon } from '../Icons'

interface PartMasteryCardProps {
  partBreakdown: PartBreakdownEntry[]
  showSubjectPrefix: boolean
  onStartPartDrill?: (entry: PartBreakdownEntry) => void
}

export function PartMasteryCard({ partBreakdown, showSubjectPrefix, onStartPartDrill }: PartMasteryCardProps) {
  return (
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
  )
}
