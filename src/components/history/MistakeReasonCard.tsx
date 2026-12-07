import type { MistakeReasonSummary } from '../../lib/historyDiagnostics'
import { AlertTriangleIcon } from '../Icons'

interface MistakeReasonCardProps {
  mistakeReasons: MistakeReasonSummary
  onStartMistakeReasonDrill?: (opts: {
    subjectCode: string
    subjectShortName: string
    reasonLabel: string
    questionIds: number[]
  }) => void
}

export function MistakeReasonCard({ mistakeReasons, onStartMistakeReasonDrill }: MistakeReasonCardProps) {
  return (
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
  )
}
