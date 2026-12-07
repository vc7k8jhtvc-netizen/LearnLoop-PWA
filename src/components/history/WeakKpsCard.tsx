import { useState } from 'preact/hooks'
import type { WeakKpEntry } from '../../lib/historyDiagnostics'
import { BookOpenIcon, TargetIcon } from '../Icons'

interface WeakKpsCardProps {
  weakKps: WeakKpEntry[]
  showSubjectPrefix: boolean
  onStartWeakKpDrill?: (entry: WeakKpEntry) => void
  onOpenWeakKpLecture?: (entry: WeakKpEntry, triggerEl?: HTMLElement | null) => void
}

export function WeakKpsCard({ weakKps, showSubjectPrefix, onStartWeakKpDrill, onOpenWeakKpLecture }: WeakKpsCardProps) {
  const [showAllWeakKps, setShowAllWeakKps] = useState(false)
  const visibleWeakKps = showAllWeakKps ? weakKps : weakKps.slice(0, 6)

  return (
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
                {showSubjectPrefix && <span className="bankSubjectTag">{entry.subjectShortName}</span>} {entry.kp.title}
              </div>
              <div className="weakKpMeta">
                错 {entry.wrongCount} 题 · 已练 {entry.attemptCount}/{entry.totalCount} 题 · 掌握率 {entry.masteryPct}%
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
  )
}
