import type { ComponentChild } from 'preact'
import type { KnowledgePoint } from '../../types'
import { ChevronDownIcon } from '../Icons'

export interface KnowledgePointChapterGroup {
  key: string
  label: string
  items: KnowledgePoint[]
}

export interface KnowledgePointPartGroup {
  key: string
  label: string
  chapters: KnowledgePointChapterGroup[]
}

export interface KnowledgePointChapterSummary {
  totalCount: number
  unseenCount: number
  wrongCount: number
}

interface Props {
  parts: KnowledgePointPartGroup[]
  summaries: Map<string, KnowledgePointChapterSummary>
  selectedIds: number[]
  openChapterKey: string | null
  onToggleChapter: (key: string | null) => void
  renderRow: (kp: KnowledgePoint) => ComponentChild
}

export function KnowledgePointChapterList({
  parts,
  summaries,
  selectedIds,
  openChapterKey,
  onToggleChapter,
  renderRow,
}: Props) {
  return (
    <div className="kpList kpChapterList">
      {parts.map((part, partIndex) => (
        <section className="kpPartSection" key={part.key} aria-labelledby={'kp-part-heading-' + partIndex}>
          <h3 className="kpPartHeading" id={'kp-part-heading-' + partIndex}>
            {part.label}
          </h3>
          {part.chapters.map((group, chapterIndex) => {
            const isOpen = openChapterKey === group.key
            const summary = summaries.get(group.key)
            const questionCount = summary?.totalCount ?? 0
            const unseenCount = summary?.unseenCount ?? 0
            const wrongCount = summary?.wrongCount ?? 0
            const selectedCount = group.items.reduce((total, kp) => total + (selectedIds.includes(kp.id) ? 1 : 0), 0)
            const donePct = questionCount > 0 ? Math.round(((questionCount - unseenCount) / questionCount) * 100) : 0
            const panelId = 'kp-chapter-' + partIndex + '-' + chapterIndex

            return (
              <section className="kpChapterSection" key={group.key}>
                <button
                  type="button"
                  className={'kpChapterToggle' + (isOpen ? ' open' : '')}
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => onToggleChapter(isOpen ? null : group.key)}
                >
                  <span className="kpChapterHeading">
                    <span className="kpChapterTitleRow">
                      <span className="kpChapterName">{group.label}</span>
                      {selectedCount > 0 && <span className="kpChapterSelectedBadge">已选 {selectedCount}</span>}
                    </span>
                    <span className="kpChapterStats">
                      {group.items.length} 讲 · {questionCount} 题
                      {questionCount > 0 ? ' · ' + unseenCount + ' 未做' : ' · 纯讲义'}
                      {wrongCount > 0 && <span className="kpChapterWrongText"> · 错题 {wrongCount}</span>}
                    </span>
                    {questionCount > 0 && (
                      <span className="miniTrack kpChapterTrack" aria-hidden="true">
                        <span className="miniFill" style={{ width: donePct + '%' }} />
                      </span>
                    )}
                  </span>
                  <ChevronDownIcon size={18} className="kpChapterChevron" />
                </button>
                {isOpen && (
                  <div id={panelId} className="kpChapterRows">
                    {group.items.map(renderRow)}
                  </div>
                )}
              </section>
            )
          })}
        </section>
      ))}
    </div>
  )
}
