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
  selectableCount?: number
}

interface Props {
  parts: KnowledgePointPartGroup[]
  summaries: Map<string, KnowledgePointChapterSummary>
  selectedIds: number[]
  openChapterKeys: readonly string[]
  onToggleChapter: (key: string) => void
  onToggleChapterSelect?: (kpIds: number[]) => void
  onStartChapter?: (chapterLabel: string, kpIds: number[]) => void
  renderRow: (kp: KnowledgePoint) => ComponentChild
}

export function KnowledgePointChapterList({
  parts,
  summaries,
  selectedIds,
  openChapterKeys,
  onToggleChapter,
  onToggleChapterSelect,
  onStartChapter,
  renderRow,
}: Props) {
  const openSet = new Set(openChapterKeys)
  return (
    <div className="kpList kpChapterList">
      {parts.map((part, partIndex) => (
        <section className="kpPartSection" key={part.key} aria-labelledby={'kp-part-heading-' + partIndex}>
          <h3 className="kpPartHeading" id={'kp-part-heading-' + partIndex}>
            {part.label}
          </h3>
          {part.chapters.map((group, chapterIndex) => {
            const isOpen = openSet.has(group.key)
            const summary = summaries.get(group.key)
            const questionCount = summary?.totalCount ?? 0
            const unseenCount = summary?.unseenCount ?? 0
            const wrongCount = summary?.wrongCount ?? 0
            const selectableCount = summary?.selectableCount ?? group.items.length
            const kpIds = group.items.map((kp) => kp.id)
            const selectedCount = group.items.reduce((total, kp) => total + (selectedIds.includes(kp.id) ? 1 : 0), 0)
            const allSelected = selectableCount > 0 && selectedCount >= selectableCount
            const donePct = questionCount > 0 ? Math.round(((questionCount - unseenCount) / questionCount) * 100) : 0
            const panelId = 'kp-chapter-' + partIndex + '-' + chapterIndex

            return (
              <section className="kpChapterSection" key={group.key}>
                <div className="kpChapterHeadRow">
                  <button
                    type="button"
                    className={'kpChapterToggle' + (isOpen ? ' open' : '')}
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => onToggleChapter(group.key)}
                  >
                    <span className="kpChapterHeading">
                      <span className="kpChapterTitleRow">
                        <span className="kpChapterName">{group.label}</span>
                        {selectedCount > 0 && <span className="kpChapterSelectedBadge">已选 {selectedCount}</span>}
                      </span>
                      <span className="kpChapterStats">
                        {group.items.length} 个考点 · {questionCount} 题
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
                  {questionCount > 0 && (onToggleChapterSelect || onStartChapter) && (
                    <div className="kpChapterQuickActions">
                      {onToggleChapterSelect && (
                        <button
                          type="button"
                          className={`btn sm ghost kpChapterActionBtn${allSelected ? ' active' : ''}`}
                          aria-pressed={allSelected}
                          aria-label={allSelected ? `取消全选 ${group.label}` : `全选 ${group.label}`}
                          onClick={() => onToggleChapterSelect(kpIds)}
                        >
                          {allSelected ? '已全选' : '全选'}
                        </button>
                      )}
                      {onStartChapter && (
                        <button
                          type="button"
                          className="btn sm soft kpChapterActionBtn"
                          aria-label={`刷本章：${group.label}`}
                          onClick={() => onStartChapter(group.label, kpIds)}
                        >
                          刷本章
                        </button>
                      )}
                    </div>
                  )}
                </div>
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
