import { useEffect, useMemo, useState } from 'preact/hooks'
import type {
  CanonicalQuestionStat,
  KnowledgePoint,
  KnowledgePointAdaptiveStat,
  Question,
  RunScopeKind,
  SubjectPack,
} from '../../types'
import { getKnowledgePointCategory } from '../../lib/lectureLink'
import { buildKpSummaries } from '../../lib/stats'
import { ChevronRightIcon } from '../Icons'
import { KnowledgePointChapterList } from './KnowledgePointChapterList'
import { KnowledgePointControls, type KpFilterMode, type KpSortMode } from './KnowledgePointControls'
import { KnowledgePointRow } from './KnowledgePointRow'

interface Props {
  pack: SubjectPack
  eligibleQuestions: Question[]
  stats: Map<number, CanonicalQuestionStat>
  adaptiveStats: Map<number, KnowledgePointAdaptiveStat>
  onSelectionCountChange: (count: number) => void
  onStartRun: (opts: { title: string; subtitle: string; scopeKind: RunScopeKind; questionIds: number[] }) => void
  onOpenLecture?: (kp: KnowledgePoint, triggerEl?: HTMLElement | null) => void
  onOpenTableDrill?: (triggerEl?: HTMLElement | null) => void
  starredTableCount?: number
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function KnowledgePointsTab({
  pack,
  eligibleQuestions,
  stats,
  adaptiveStats,
  onSelectionCountChange,
  onStartRun,
  onOpenLecture,
  onOpenTableDrill,
  starredTableCount = 0,
  onNotify,
}: Props) {
  const [kpSearch, setKpSearch] = useState('')
  const [debouncedKpSearch, setDebouncedKpSearch] = useState('')
  const [kpGroup, setKpGroup] = useState<string>('全部')
  const [kpFilter, setKpFilter] = useState<KpFilterMode>('all')
  const [kpSort, setKpSort] = useState<KpSortMode>('order')
  const [selectedKpIds, setSelectedKpIds] = useState<number[]>([])
  const [openChapterKey, setOpenChapterKey] = useState<string | null | undefined>(undefined)
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)
  const [filteredVisibleCount, setFilteredVisibleCount] = useState(20)

  useEffect(() => {
    onSelectionCountChange(selectedKpIds.length)
  }, [selectedKpIds.length, onSelectionCountChange])

  useEffect(() => {
    return () => onSelectionCountChange(0)
  }, [onSelectionCountChange])

  useEffect(() => {
    if (!kpSearch.trim()) {
      setDebouncedKpSearch('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedKpSearch(kpSearch), 130)
    return () => window.clearTimeout(timer)
  }, [kpSearch])

  useEffect(() => {
    setOpenChapterKey(undefined)
    setFilteredVisibleCount(20)
  }, [debouncedKpSearch, kpFilter, kpGroup, kpSort])

  const kpSummaries = useMemo(() => buildKpSummaries(pack, stats), [pack, stats])

  const lectureOnlyCount = useMemo(() => {
    let count = 0
    for (const kp of pack.knowledgePoints) {
      const summary = kpSummaries.get(kp.id)
      const hasQuestions = Boolean(summary && summary.totalCount > 0)
      if (!hasQuestions && kp.pageStart !== null) count += 1
    }
    return count
  }, [pack, kpSummaries])

  const kpGroups = useMemo(() => {
    const groups = new Set<string>(['全部'])
    for (const kp of pack.knowledgePoints) {
      const summary = kpSummaries.get(kp.id)
      const hasQuestions = Boolean(summary && summary.totalCount > 0)
      const hasLecture = kp.pageStart !== null
      if (!hasQuestions && !hasLecture) continue
      groups.add(getKnowledgePointCategory(kp))
    }
    return Array.from(groups)
  }, [pack, kpSummaries])

  const filteredKps = useMemo(() => {
    const kw = debouncedKpSearch.trim().toLowerCase()
    const base = pack.knowledgePoints.filter((kp) => {
      const summary = kpSummaries.get(kp.id)
      const hasQuestions = Boolean(summary && summary.totalCount > 0)
      const hasLecture = kp.pageStart !== null
      if (!hasQuestions && !hasLecture) return false
      if (kpGroup !== '全部' && getKnowledgePointCategory(kp) !== kpGroup) return false
      if (kpFilter === 'unseen' && (!hasQuestions || summary!.unseenCount === 0)) return false
      if (kpFilter === 'wrong' && (!hasQuestions || summary!.wrongCount === 0)) return false
      if (kpFilter === 'lecture_only' && (hasQuestions || !hasLecture)) return false
      if (kw) {
        const matchTitle = kp.title.toLowerCase().includes(kw)
        const matchCode = kp.code.toLowerCase().includes(kw)
        const matchChapter = Boolean(kp.chapter?.toLowerCase().includes(kw))
        const matchOutline = Boolean(kp.outline?.some((o) => o.toLowerCase().includes(kw)))
        if (!matchTitle && !matchCode && !matchChapter && !matchOutline) {
          return false
        }
      }
      return true
    })

    if (kpSort === 'order') return base

    if (kpSort === 'adaptive') {
      const priority = (status: string | undefined) =>
        status === 'weak' ? 0 : status === 'due' ? 1 : status === 'unseen' || status === 'insufficient' ? 2 : 3
      return [...base].sort((a, b) => {
        const sa = kpSummaries.get(a.id)
        const sb = kpSummaries.get(b.id)
        const aEmpty = !sa || sa.totalCount === 0 ? 1 : 0
        const bEmpty = !sb || sb.totalCount === 0 ? 1 : 0
        if (aEmpty !== bEmpty) return aEmpty - bEmpty
        const aa = adaptiveStats.get(a.id)
        const bb = adaptiveStats.get(b.id)
        return (
          priority(aa?.status) - priority(bb?.status) ||
          (aa?.nextReviewAt ?? Number.MAX_SAFE_INTEGER) - (bb?.nextReviewAt ?? Number.MAX_SAFE_INTEGER) ||
          (bb?.wrongCount ?? 0) + (bb?.omissionCount ?? 0) - ((aa?.wrongCount ?? 0) + (aa?.omissionCount ?? 0)) ||
          a.id - b.id
        )
      })
    }

    return [...base].sort((a, b) => {
      const sa = kpSummaries.get(a.id)
      const sb = kpSummaries.get(b.id)
      const aTotal = sa?.totalCount ?? 0
      const bTotal = sb?.totalCount ?? 0
      const aEmpty = aTotal === 0 ? 1 : 0
      const bEmpty = bTotal === 0 ? 1 : 0
      if (aEmpty !== bEmpty) return aEmpty - bEmpty
      const aWrong = sa?.wrongCount ?? 0
      const bWrong = sb?.wrongCount ?? 0
      if (kpSort === 'wrong_desc') {
        return bWrong - aWrong || bTotal - aTotal || a.id - b.id
      }
      if (kpSort === 'count_desc') {
        return bTotal - aTotal || bWrong - aWrong || a.id - b.id
      }
      // mastery_asc
      const ma = aTotal > 0 ? (sa?.correctLatestCount ?? 0) / aTotal : 1
      const mb = bTotal > 0 ? (sb?.correctLatestCount ?? 0) / bTotal : 1
      return ma - mb || bWrong - aWrong || bTotal - aTotal
    })
  }, [pack, kpSummaries, adaptiveStats, kpGroup, kpFilter, debouncedKpSearch, kpSort])

  const isBrowseMode = !debouncedKpSearch.trim() && kpGroup === '全部' && kpFilter === 'all' && kpSort === 'order'

  const chapterGroups = useMemo(() => {
    const groups = new Map<string, KnowledgePoint[]>()
    for (const kp of filteredKps) {
      const key = kp.chapter?.trim() || getKnowledgePointCategory(kp) || '未分类讲次'
      const current = groups.get(key)
      if (current) current.push(kp)
      else groups.set(key, [kp])
    }
    return Array.from(groups, ([key, items]) => {
      const parts = key
        .split('·')
        .map((part) => part.trim())
        .filter(Boolean)
      return {
        key,
        category: parts.length > 1 ? parts[0] : '',
        label: parts.length > 1 ? parts[parts.length - 1] : key,
        items,
      }
    })
  }, [filteredKps])

  const partGroups = useMemo(() => {
    const groups = new Map<string, typeof chapterGroups>()
    for (const chapter of chapterGroups) {
      const partKey = chapter.category || '未分篇'
      const current = groups.get(partKey)
      if (current) current.push(chapter)
      else groups.set(partKey, [chapter])
    }
    return Array.from(groups, ([key, chapters]) => ({ key, label: key, chapters }))
  }, [chapterGroups])

  const chapterSummaries = useMemo(() => {
    const map = new Map<string, { totalCount: number; unseenCount: number; wrongCount: number }>()
    for (const group of chapterGroups) {
      const groupKpIds = new Set(group.items.map((kp) => kp.id))
      const seenCanonicals = new Set<number>()
      let totalCount = 0
      let unseenCount = 0
      let wrongCount = 0
      for (const q of eligibleQuestions) {
        if (seenCanonicals.has(q.canonicalId) || !q.kpIds.some((id) => groupKpIds.has(id))) continue
        seenCanonicals.add(q.canonicalId)
        totalCount += 1
        const st = stats.get(q.canonicalId)
        if (!st || st.attemptCount === 0) {
          unseenCount += 1
        } else if (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission') {
          wrongCount += 1
        }
      }
      map.set(group.key, { totalCount, unseenCount, wrongCount })
    }
    return map
  }, [chapterGroups, eligibleQuestions, stats])

  const effectiveOpenChapterKey = openChapterKey === undefined ? (chapterGroups[0]?.key ?? null) : openChapterKey
  const visibleFilteredKps = filteredKps.slice(0, filteredVisibleCount)

  const selectedKpQuestions = useMemo(() => {
    if (selectedKpIds.length === 0) return []
    const set = new Set(selectedKpIds)
    return eligibleQuestions.filter((q) => {
      if (!q.kpIds.some((id) => set.has(id))) return false
      const st = stats.get(q.canonicalId)
      if (kpFilter === 'unseen') return !st || st.attemptCount === 0
      if (kpFilter === 'wrong') return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      return true
    })
  }, [eligibleQuestions, selectedKpIds, kpFilter, stats])

  function startSingleKp(kpId: number, kpTitle: string) {
    const qs = eligibleQuestions.filter((q) => {
      if (!q.kpIds.includes(kpId)) return false
      const st = stats.get(q.canonicalId)
      if (kpFilter === 'unseen') return !st || st.attemptCount === 0
      if (kpFilter === 'wrong') return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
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

  function startSelectedKps(maxCount?: number) {
    if (selectedKpQuestions.length === 0) return
    let chosen = selectedKpQuestions
    if (typeof maxCount === 'number' && maxCount > 0 && selectedKpQuestions.length > maxCount) {
      chosen = [...selectedKpQuestions]
        .sort((a, b) => {
          const sa = stats.get(a.canonicalId)
          const sb = stats.get(b.canonicalId)
          const pa =
            sa?.latestOutcome === 'wrong' || sa?.latestOutcome === 'omission' ? 0 : !sa || sa.attemptCount === 0 ? 1 : 2
          const pb =
            sb?.latestOutcome === 'wrong' || sb?.latestOutcome === 'omission' ? 0 : !sb || sb.attemptCount === 0 ? 1 : 2
          return pa - pb || a.id - b.id
        })
        .slice(0, maxCount)
    }
    const filterSuffix = kpFilter === 'unseen' ? '（未做）' : kpFilter === 'wrong' ? '（错题）' : ''
    const capSuffix = chosen.length < selectedKpQuestions.length ? ` · 精练 ${chosen.length} 题` : ''
    onStartRun({
      title: `讲义多讲专项（已选 ${selectedKpIds.length} 项）${filterSuffix}${capSuffix}`,
      subtitle: `${pack.subject.shortName} · 共 ${chosen.length} 题`,
      scopeKind: 'kp',
      questionIds: chosen.map((q) => q.id),
    })
    setSelectedKpIds([])
  }

  function toggleKpSelection(kpId: number) {
    setSelectedKpIds((prev) => (prev.includes(kpId) ? prev.filter((id) => id !== kpId) : [...prev, kpId]))
  }

  const renderKpRow = (kp: KnowledgePoint) => (
    <KnowledgePointRow
      kp={kp}
      summary={kpSummaries.get(kp.id)}
      adaptive={adaptiveStats.get(kp.id)}
      isSelected={Boolean(kpSummaries.get(kp.id)?.totalCount && selectedKpIds.includes(kp.id))}
      onToggleSelection={toggleKpSelection}
      onOpenLecture={onOpenLecture}
      onStartKp={startSingleKp}
    />
  )

  return (
    <section>
      <KnowledgePointControls
        search={kpSearch}
        onSearchChange={(value) => {
          setKpSearch(value)
          if (!value.trim()) setDebouncedKpSearch('')
        }}
        onClearSearch={() => {
          setKpSearch('')
          setDebouncedKpSearch('')
        }}
        onOpenTableDrill={onOpenTableDrill}
        starredTableCount={starredTableCount}
        mobileFiltersOpen={mobileFiltersOpen}
        onToggleMobileFilters={() => setMobileFiltersOpen((prev) => !prev)}
        filter={kpFilter}
        onFilterChange={setKpFilter}
        sort={kpSort}
        onSortChange={setKpSort}
        groups={kpGroups}
        group={kpGroup}
        onGroupChange={setKpGroup}
        lectureOnlyCount={lectureOnlyCount}
      />

      {filteredKps.length === 0 ? (
        <div className="emptyState">当前筛选条件下暂无匹配的讲义考点，换个关键词试试吧。</div>
      ) : isBrowseMode ? (
        <KnowledgePointChapterList
          parts={partGroups}
          summaries={chapterSummaries}
          selectedIds={selectedKpIds}
          openChapterKey={effectiveOpenChapterKey}
          onToggleChapter={setOpenChapterKey}
          renderRow={renderKpRow}
        />
      ) : (
        <div className="kpList">
          {visibleFilteredKps.map(renderKpRow)}
          {visibleFilteredKps.length < filteredKps.length && (
            <div className="kpLoadMoreRow">
              <span>剩余 {filteredKps.length - visibleFilteredKps.length} 讲</span>
              <button
                type="button"
                className="btn sm soft kpLoadMoreBtn"
                onClick={() => setFilteredVisibleCount((count) => count + 20)}
              >
                再显示 20 讲
              </button>
            </div>
          )}
        </div>
      )}

      {selectedKpIds.length > 0 && (
        <div className="stickySelectionBar">
          <div className="stickySelectionInfo">
            已选 <b>{selectedKpIds.length}</b> 讲 · 共 <b>{selectedKpQuestions.length}</b> 题
          </div>
          <div className="stickySelectionActions">
            <button type="button" className="btn sm ghost" onClick={() => setSelectedKpIds([])}>
              清空
            </button>
            {selectedKpQuestions.length > 15 && (
              <button type="button" className="btn sm soft" onClick={() => startSelectedKps(15)}>
                精练 15 题
              </button>
            )}
            {selectedKpQuestions.length > 30 && (
              <button type="button" className="btn sm soft" onClick={() => startSelectedKps(30)}>
                精练 30 题
              </button>
            )}
            <button
              type="button"
              className="btn sm primary"
              disabled={selectedKpQuestions.length === 0}
              onClick={() => startSelectedKps()}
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
