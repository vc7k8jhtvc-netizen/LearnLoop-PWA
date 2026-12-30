import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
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
import { getKpTabState, setKpTabState } from './homeTabStateCache'
import { KnowledgePointChapterList } from './KnowledgePointChapterList'
import { KnowledgePointControls, type KpFilterMode, type KpSortMode } from './KnowledgePointControls'
import { KnowledgePointRow } from './KnowledgePointRow'

/**
 * Keeps only cached selections that still exist in this pack and have at least one eligible question,
 * so stale IDs from older packs/subjects never inflate the selection bar.
 */
export function sanitizeSelectedKpIds(
  cachedIds: readonly number[] | undefined,
  pack: SubjectPack,
  eligibleQuestions: readonly Question[],
): number[] {
  if (!cachedIds || cachedIds.length === 0) return []
  const knownIds = new Set(pack.knowledgePoints.map((kp) => kp.id))
  const playableIds = new Set<number>()
  for (const question of eligibleQuestions) {
    if (question.isolated) continue
    for (const kpId of question.kpIds) playableIds.add(kpId)
  }
  const seen = new Set<number>()
  const next: number[] = []
  for (const rawId of cachedIds) {
    if (typeof rawId !== 'number' || !Number.isFinite(rawId)) continue
    const id = Math.floor(rawId)
    if (seen.has(id) || !knownIds.has(id) || !playableIds.has(id)) continue
    seen.add(id)
    next.push(id)
  }
  return next
}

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
  const initialCache = getKpTabState(pack.subject.code)
  const [kpSearch, setKpSearch] = useState(initialCache?.search ?? '')
  const debouncedKpSearch = useDebouncedValue(kpSearch, 130)
  const [kpGroup, setKpGroup] = useState<string>(initialCache?.group ?? '全部')
  const [kpFilter, setKpFilter] = useState<KpFilterMode>(initialCache?.filter ?? 'all')
  const [kpSort, setKpSort] = useState<KpSortMode>(initialCache?.sort ?? 'order')
  const [selectedKpIds, setSelectedKpIds] = useState<number[]>(() =>
    sanitizeSelectedKpIds(initialCache?.selectedKpIds, pack, eligibleQuestions),
  )
  const [openChapterKeys, setOpenChapterKeys] = useState<string[] | undefined>(initialCache?.openChapterKeys)
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)
  const [filteredVisibleCount, setFilteredVisibleCount] = useState(initialCache?.filteredVisibleCount ?? 20)
  const skipInitialResetRef = useRef(true)

  useEffect(() => {
    onSelectionCountChange(selectedKpIds.length)
  }, [selectedKpIds.length, onSelectionCountChange])

  useEffect(() => {
    return () => onSelectionCountChange(0)
  }, [onSelectionCountChange])

  useEffect(() => {
    if (skipInitialResetRef.current) {
      skipInitialResetRef.current = false
      return
    }
    setOpenChapterKeys(undefined)
    setFilteredVisibleCount(20)
  }, [debouncedKpSearch, kpFilter, kpGroup, kpSort])

  useEffect(() => {
    setKpTabState(pack.subject.code, {
      search: kpSearch,
      group: kpGroup,
      filter: kpFilter,
      sort: kpSort,
      openChapterKeys,
      filteredVisibleCount,
      selectedKpIds,
    })
  }, [pack.subject.code, kpSearch, kpGroup, kpFilter, kpSort, openChapterKeys, filteredVisibleCount, selectedKpIds])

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
  const useChapterView = !debouncedKpSearch.trim() && kpSort === 'order'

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
    const map = new Map<
      string,
      { totalCount: number; unseenCount: number; wrongCount: number; selectableCount: number }
    >()
    for (const group of chapterGroups) {
      const groupKpIds = new Set(group.items.map((kp) => kp.id))
      const selectableCount = group.items.reduce(
        (sum, kp) => sum + ((kpSummaries.get(kp.id)?.totalCount ?? 0) > 0 ? 1 : 0),
        0,
      )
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
      map.set(group.key, { totalCount, unseenCount, wrongCount, selectableCount })
    }
    return map
  }, [chapterGroups, eligibleQuestions, kpSummaries, stats])

  const allChapterKeys = useMemo(() => chapterGroups.map((g) => g.key), [chapterGroups])
  const effectiveOpenChapterKeys = useMemo(() => {
    if (openChapterKeys !== undefined) return openChapterKeys
    if (!isBrowseMode) return allChapterKeys
    return chapterGroups[0] ? [chapterGroups[0].key] : []
  }, [openChapterKeys, isBrowseMode, allChapterKeys, chapterGroups])
  const allChaptersOpen = allChapterKeys.length > 0 && effectiveOpenChapterKeys.length >= allChapterKeys.length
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

  function matchesKpFilter(q: Question): boolean {
    const st = stats.get(q.canonicalId)
    if (kpFilter === 'unseen') return !st || st.attemptCount === 0
    if (kpFilter === 'wrong') return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
    return true
  }

  function startSingleKp(kpId: number, kpTitle: string) {
    const qs = eligibleQuestions.filter((q) => q.kpIds.includes(kpId) && matchesKpFilter(q))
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

  function startChapterPractice(chapterLabel: string, kpIds: number[]) {
    const set = new Set(kpIds)
    const qs = eligibleQuestions.filter((q) => q.kpIds.some((id) => set.has(id)) && matchesKpFilter(q))
    if (qs.length === 0) {
      onNotify('当前筛选条件下该章节没有题目', 'error')
      return
    }
    const filterSuffix = kpFilter === 'unseen' ? '（未做）' : kpFilter === 'wrong' ? '（错题）' : ''
    onStartRun({
      title: `${chapterLabel}${filterSuffix}`,
      subtitle: `${pack.subject.shortName} · 章节专项 · ${qs.length} 题`,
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
    // Clear selection (live state and cached snapshot) before navigating away so a
    // remounted homepage tab cannot restore stale selections.
    setSelectedKpIds([])
    setKpTabState(pack.subject.code, {
      search: kpSearch,
      group: kpGroup,
      filter: kpFilter,
      sort: kpSort,
      openChapterKeys,
      filteredVisibleCount,
      selectedKpIds: [],
    })
    onStartRun({
      title: `讲义多讲专项（已选 ${selectedKpIds.length} 项）${filterSuffix}${capSuffix}`,
      subtitle: `${pack.subject.shortName} · 共 ${chosen.length} 题`,
      scopeKind: 'kp',
      questionIds: chosen.map((q) => q.id),
    })
  }

  function toggleKpSelection(kpId: number) {
    setSelectedKpIds((prev) => (prev.includes(kpId) ? prev.filter((id) => id !== kpId) : [...prev, kpId]))
  }

  function toggleChapterSelection(kpIds: number[]) {
    const selectable = kpIds.filter((id) => (kpSummaries.get(id)?.totalCount ?? 0) > 0)
    if (selectable.length === 0) return
    setSelectedKpIds((prev) => {
      const prevSet = new Set(prev)
      const allIn = selectable.every((id) => prevSet.has(id))
      if (allIn) {
        const dropSet = new Set(selectable)
        return prev.filter((id) => !dropSet.has(id))
      }
      const next = [...prev]
      for (const id of selectable) {
        if (!prevSet.has(id)) next.push(id)
      }
      return next
    })
  }

  function toggleChapterKey(key: string) {
    setOpenChapterKeys((prev) => {
      const base = prev ?? (isBrowseMode ? (chapterGroups[0] ? [chapterGroups[0].key] : []) : allChapterKeys)
      return base.includes(key) ? base.filter((k) => k !== key) : [...base, key]
    })
  }

  function toggleAllChapters() {
    setOpenChapterKeys(allChaptersOpen ? [] : allChapterKeys)
  }

  const renderKpRow = (kp: KnowledgePoint) => (
    <KnowledgePointRow
      key={kp.id}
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
        }}
        onClearSearch={() => {
          setKpSearch('')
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
      ) : useChapterView ? (
        <>
          {chapterGroups.length > 1 && (
            <div className="kpChapterToolbar">
              <span className="kpChapterToolbarMeta">
                共 {chapterGroups.length} 章 · {filteredKps.length} 个考点
              </span>
              <button type="button" className="btn sm ghost" onClick={toggleAllChapters}>
                {allChaptersOpen ? '收起全部' : '展开全部'}
              </button>
            </div>
          )}
          <KnowledgePointChapterList
            parts={partGroups}
            summaries={chapterSummaries}
            selectedIds={selectedKpIds}
            openChapterKeys={effectiveOpenChapterKeys}
            onToggleChapter={toggleChapterKey}
            onToggleChapterSelect={toggleChapterSelection}
            onStartChapter={startChapterPractice}
            renderRow={renderKpRow}
          />
        </>
      ) : (
        <div className="kpList">
          {visibleFilteredKps.map(renderKpRow)}
          {visibleFilteredKps.length < filteredKps.length && (
            <div className="kpLoadMoreRow">
              <span>剩余 {filteredKps.length - visibleFilteredKps.length} 个考点</span>
              <div className="kpLoadMoreActions">
                <button
                  type="button"
                  className="btn sm soft kpLoadMoreBtn"
                  onClick={() => setFilteredVisibleCount((count) => count + 20)}
                >
                  再显示 20 个考点
                </button>
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() => setFilteredVisibleCount(filteredKps.length)}
                >
                  显示全部
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {selectedKpIds.length > 0 && (
        <div className="stickySelectionBar" role="region" aria-label="已选考点批量开练">
          <div className="stickySelectionInfo" aria-live="polite">
            已选 <b>{selectedKpIds.length}</b> 个考点 · 共 <b>{selectedKpQuestions.length}</b> 题
          </div>
          <div className="stickySelectionActions" role="group" aria-label="已选考点操作">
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
