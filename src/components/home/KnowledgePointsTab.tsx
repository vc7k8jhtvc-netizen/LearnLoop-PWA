import { useEffect, useMemo, useState } from 'preact/hooks'
import type {
  CanonicalQuestionStat,
  KnowledgePointAdaptiveStat,
  Question,
  RunScopeKind,
  SubjectPack,
} from '../../types'
import { adaptiveStatLabel } from '../../lib/adaptive'
import { buildKpSummaries } from '../../lib/stats'
import {
  ArrowUpDownIcon,
  BookmarkIcon,
  CheckIcon,
  ChevronRightIcon,
  SearchIcon,
  XIcon,
} from '../Icons'

type KpFilterMode = 'all' | 'unseen' | 'wrong'
type KpSortMode = 'adaptive' | 'order' | 'wrong_desc' | 'count_desc' | 'mastery_asc'

interface Props {
  pack: SubjectPack
  eligibleQuestions: Question[]
  stats: Map<number, CanonicalQuestionStat>
  adaptiveStats: Map<number, KnowledgePointAdaptiveStat>
  onSelectionCountChange: (count: number) => void
  onStartRun: (opts: {
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
  }) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function KnowledgePointsTab({
  pack,
  eligibleQuestions,
  stats,
  adaptiveStats,
  onSelectionCountChange,
  onStartRun,
  onNotify,
}: Props) {
  const [kpSearch, setKpSearch] = useState('')
  const [kpGroup, setKpGroup] = useState<string>('全部')
  const [kpFilter, setKpFilter] = useState<KpFilterMode>('all')
  const [kpSort, setKpSort] = useState<KpSortMode>('adaptive')
  const [selectedKpIds, setSelectedKpIds] = useState<number[]>([])

  useEffect(() => {
    onSelectionCountChange(selectedKpIds.length)
  }, [selectedKpIds.length, onSelectionCountChange])

  useEffect(() => {
    return () => onSelectionCountChange(0)
  }, [onSelectionCountChange])

  const kpSummaries = useMemo(() => buildKpSummaries(pack, stats), [pack, stats])

  const kpGroups = useMemo(() => {
    const groups = new Set<string>(['全部'])
    for (const kp of pack.knowledgePoints) groups.add(kp.group)
    return Array.from(groups)
  }, [pack])

  const filteredKps = useMemo(() => {
    const kw = kpSearch.trim().toLowerCase()
    const base = pack.knowledgePoints.filter((kp) => {
      const summary = kpSummaries.get(kp.id)
      if (!summary || summary.totalCount === 0) return false
      if (kpGroup !== '全部' && kp.group !== kpGroup) return false
      if (kpFilter === 'unseen' && summary.unseenCount === 0) return false
      if (kpFilter === 'wrong' && summary.wrongCount === 0) return false
      if (kw && !kp.title.toLowerCase().includes(kw) && !kp.code.toLowerCase().includes(kw)) {
        return false
      }
      return true
    })

    if (kpSort === 'order') return base

    if (kpSort === 'adaptive') {
      const priority = (status: string | undefined) =>
        status === 'weak' ? 0 : status === 'due' ? 1 : status === 'unseen' || status === 'insufficient' ? 2 : 3
      return [...base].sort((a, b) => {
        const aa = adaptiveStats.get(a.id)
        const bb = adaptiveStats.get(b.id)
        return (
          priority(aa?.status) - priority(bb?.status) ||
          (aa?.nextReviewAt ?? Number.MAX_SAFE_INTEGER) -
            (bb?.nextReviewAt ?? Number.MAX_SAFE_INTEGER) ||
          (bb?.wrongCount ?? 0) + (bb?.omissionCount ?? 0) -
            ((aa?.wrongCount ?? 0) + (aa?.omissionCount ?? 0)) ||
          a.id - b.id
        )
      })
    }

    return [...base].sort((a, b) => {
      const sa = kpSummaries.get(a.id)!
      const sb = kpSummaries.get(b.id)!
      if (kpSort === 'wrong_desc') {
        return sb.wrongCount - sa.wrongCount || sb.totalCount - sa.totalCount || a.id - b.id
      }
      if (kpSort === 'count_desc') {
        return sb.totalCount - sa.totalCount || sb.wrongCount - sa.wrongCount || a.id - b.id
      }
      // mastery_asc
      const ma = sa.totalCount > 0 ? sa.correctLatestCount / sa.totalCount : 1
      const mb = sb.totalCount > 0 ? sb.correctLatestCount / sb.totalCount : 1
      return ma - mb || sb.wrongCount - sa.wrongCount || sb.totalCount - sa.totalCount
    })
  }, [pack, kpSummaries, adaptiveStats, kpGroup, kpFilter, kpSearch, kpSort])

  const selectedKpQuestions = useMemo(() => {
    if (selectedKpIds.length === 0) return []
    const set = new Set(selectedKpIds)
    return eligibleQuestions.filter((q) => {
      if (!q.kpIds.some((id) => set.has(id))) return false
      const st = stats.get(q.canonicalId)
      if (kpFilter === 'unseen') return !st || st.attemptCount === 0
      if (kpFilter === 'wrong')
        return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      return true
    })
  }, [eligibleQuestions, selectedKpIds, kpFilter, stats])

  function startSingleKp(kpId: number, kpTitle: string) {
    const qs = eligibleQuestions.filter((q) => {
      if (!q.kpIds.includes(kpId)) return false
      const st = stats.get(q.canonicalId)
      if (kpFilter === 'unseen') return !st || st.attemptCount === 0
      if (kpFilter === 'wrong')
        return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      return true
    })
    if (qs.length === 0) {
      onNotify('当前筛选条件下该知识点没有题目', 'error')
      return
    }
    const filterSuffix = kpFilter === 'unseen' ? '（未做）' : kpFilter === 'wrong' ? '（错题）' : ''
    onStartRun({
      title: `${kpTitle}${filterSuffix}`,
      subtitle: `${pack.subject.shortName} · 讲义专项 · ${qs.length} 题`,
      scopeKind: 'kp',
      questionIds: qs.map((q) => q.id),
    })
  }

  function startSelectedKps() {
    if (selectedKpQuestions.length === 0) return
    const filterSuffix = kpFilter === 'unseen' ? '（未做）' : kpFilter === 'wrong' ? '（错题）' : ''
    onStartRun({
      title: `讲义多讲专项（已选 ${selectedKpIds.length} 项）${filterSuffix}`,
      subtitle: `${pack.subject.shortName} · 共 ${selectedKpQuestions.length} 题`,
      scopeKind: 'kp',
      questionIds: selectedKpQuestions.map((q) => q.id),
    })
    setSelectedKpIds([])
  }

  function toggleKpSelection(kpId: number) {
    setSelectedKpIds((prev) =>
      prev.includes(kpId) ? prev.filter((id) => id !== kpId) : [...prev, kpId],
    )
  }

  return (
    <section>
      <div className="kpToolbar">
        <div className="searchField">
          <SearchIcon size={16} className="searchFieldIcon" />
          <input
            type="search"
            className="searchInput"
            aria-label="搜索讲次或考点关键词"
            value={kpSearch}
            onInput={(e) => setKpSearch((e.target as HTMLInputElement).value)}
            placeholder="搜索讲次或考点关键词，如：自喷、防烟、第12讲…"
          />
          {kpSearch && (
            <button
              type="button"
              className="searchClearBtn"
              aria-label="清空搜索"
              onClick={() => setKpSearch('')}
            >
              <XIcon size={14} />
            </button>
          )}
        </div>

        <div className="kpFilterRow">
          <div className="scrollPills" role="group" aria-label="考点课程分类">
            {kpGroups.map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={kpGroup === g}
                className={`pillTab${kpGroup === g ? ' active' : ''}`}
                onClick={() => setKpGroup(g)}
              >
                {g}
              </button>
            ))}
          </div>
          <div className="modeSegment compact" role="group" aria-label="考点完成状态筛选">
            {(
              [
                ['all', '全部'],
                ['unseen', '仅未做'],
                ['wrong', '仅错题'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={kpFilter === key}
                className={kpFilter === key ? 'active' : ''}
                onClick={() => setKpFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="kpSortRow">
          <span className="kpSortLabel">
            <ArrowUpDownIcon size={13} />
            <span>考点排序</span>
          </span>
          <div className="modeSegment compact" role="group" aria-label="讲义考点排序方式">
            {(
              [
                ['adaptive', '智能优先'],
                ['order', '讲义顺序'],
                ['wrong_desc', '错题最多'],
                ['count_desc', '考频最高'],
                ['mastery_asc', '掌握率最低'],
              ] as const
            ).map(([sortKey, label]) => (
              <button
                key={sortKey}
                type="button"
                aria-pressed={kpSort === sortKey}
                className={kpSort === sortKey ? 'active' : ''}
                onClick={() => setKpSort(sortKey)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {filteredKps.length === 0 ? (
        <div className="emptyState">当前筛选条件下暂无匹配的讲义考点，换个关键词试试吧。</div>
      ) : (
        <div className="kpList">
          {filteredKps.map((kp) => {
            const summary = kpSummaries.get(kp.id)!
            const adaptive = adaptiveStats.get(kp.id)
            const isSelected = selectedKpIds.includes(kp.id)
            const doneCount = summary.totalCount - summary.unseenCount
            const donePct =
              summary.totalCount > 0 ? Math.round((doneCount / summary.totalCount) * 100) : 0
            const pages =
              kp.pageStart !== null
                ? kp.pageEnd && kp.pageEnd !== kp.pageStart
                  ? `P${kp.pageStart}–P${kp.pageEnd}`
                  : `P${kp.pageStart}`
                : ''
            return (
              <div key={kp.id} className={`kpRow${isSelected ? ' selected' : ''}`}>
                <button
                  type="button"
                  className="kpSelectBtn"
                  aria-pressed={isSelected}
                  onClick={() => toggleKpSelection(kp.id)}
                >
                  <span className="kpCheck" aria-hidden="true">
                    <CheckIcon size={13} strokeWidth={2.6} />
                  </span>
                  <span className="kpMain">
                    <span className="kpTitle">{kp.title}</span>
                    <span className="kpSub">
                      <span className="kpMetaChip">{summary.totalCount} 题</span>
                      <span className="kpMetaChip">未做 {summary.unseenCount}</span>
                      {summary.wrongCount > 0 && (
                        <span className="kpMetaChip wrong">错题 {summary.wrongCount}</span>
                      )}
                      {adaptive && adaptive.attemptCount > 0 && (
                        <span className={`kpMetaChip adaptive ${adaptive.status}`}>
                          {adaptiveStatLabel(adaptive)}
                        </span>
                      )}
                      {pages && (
                        <span className="kpMetaChip page">
                          <BookmarkIcon size={11} />
                          {pages}
                        </span>
                      )}
                    </span>
                    <span className="miniTrack kpMiniTrack" aria-hidden="true">
                      <span className="miniFill" style={{ width: `${donePct}%` }} />
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  className="btn sm soft kpStartBtn"
                  onClick={() => startSingleKp(kp.id, kp.title)}
                >
                  <span>刷本讲</span>
                  <ChevronRightIcon size={14} />
                </button>
              </div>
            )
          })}
        </div>
      )}

      {selectedKpIds.length > 0 && (
        <div className="stickySelectionBar">
          <div className="stickySelectionInfo">
            已选 <b>{selectedKpIds.length}</b> 讲 · 共 <b>{selectedKpQuestions.length}</b> 题
          </div>
          <div className="stickySelectionActions">
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => setSelectedKpIds([])}
            >
              清空
            </button>
            <button
              type="button"
              className="btn sm primary"
              disabled={selectedKpQuestions.length === 0}
              onClick={startSelectedKps}
            >
              <span>合并开练</span>
              <ChevronRightIcon size={14} />
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
