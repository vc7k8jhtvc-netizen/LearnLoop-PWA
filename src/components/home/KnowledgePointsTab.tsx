import { useEffect, useMemo, useState } from 'preact/hooks'
import type {
  CanonicalQuestionStat,
  KnowledgePoint,
  KnowledgePointAdaptiveStat,
  Question,
  RunScopeKind,
  SubjectPack,
} from '../../types'
import { adaptiveStatLabel } from '../../lib/adaptive'
import { getKnowledgePointCategory } from '../../lib/lectureLink'
import { buildKpSummaries } from '../../lib/stats'
import {
  ArrowUpDownIcon,
  BookOpenIcon,
  BookmarkIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GridIcon,
  SearchIcon,
  XIcon,
} from '../Icons'

type KpFilterMode = 'all' | 'unseen' | 'wrong' | 'lecture_only'
type KpSortMode = 'adaptive' | 'order' | 'wrong_desc' | 'count_desc' | 'mastery_asc'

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

  function renderKpRow(kp: KnowledgePoint) {
    const summary = kpSummaries.get(kp.id)
    const totalCount = summary?.totalCount ?? 0
    const unseenCount = summary?.unseenCount ?? 0
    const wrongCount = summary?.wrongCount ?? 0
    const hasQuestions = totalCount > 0
    const adaptive = adaptiveStats.get(kp.id)
    const isSelected = hasQuestions && selectedKpIds.includes(kp.id)
    const doneCount = totalCount - unseenCount
    const donePct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0
    const pages =
      kp.pageStart !== null
        ? kp.pageEnd && kp.pageEnd !== kp.pageStart
          ? `P${kp.pageStart}–P${kp.pageEnd}`
          : `P${kp.pageStart}`
        : ''
    const chapterShort = kp.chapter
      ? kp.chapter.includes('·')
        ? kp.chapter.split('·').slice(-1)[0].trim()
        : kp.chapter
      : ''
    const outlinePreview = kp.outline && kp.outline.length > 0 ? kp.outline.slice(0, 3).join(' · ') : ''

    const kpMainContent = (
      <span className="kpMain">
        {chapterShort && <span className="kpChapterLabel">{chapterShort}</span>}
        <span className="kpTitle">{kp.title}</span>
        {outlinePreview && <span className="kpOutlineHint">{outlinePreview}</span>}
        <span className="kpSub">
          {hasQuestions ? (
            <>
              <span className="kpMetaChip">{totalCount} 题</span>
              <span className="kpMetaChip">未做 {unseenCount}</span>
              {wrongCount > 0 && <span className="kpMetaChip wrong">错题 {wrongCount}</span>}
              {adaptive && adaptive.attemptCount > 0 && (
                <span className={`kpMetaChip adaptive ${adaptive.status}`}>{adaptiveStatLabel(adaptive)}</span>
              )}
            </>
          ) : (
            <span className="kpMetaChip lectureOnly">纯讲义 · 暂无近6年真题</span>
          )}
          {pages && (
            <span className="kpMetaChip page">
              <BookmarkIcon size={11} />
              {pages}
            </span>
          )}
        </span>
        {hasQuestions && (
          <span className="miniTrack kpMiniTrack" aria-hidden="true">
            <span className="miniFill" style={{ width: `${donePct}%` }} />
          </span>
        )}
      </span>
    )

    return (
      <div key={kp.id} className={`kpRow${isSelected ? ' selected' : ''}${!hasQuestions ? ' lectureOnlyRow' : ''}`}>
        {hasQuestions ? (
          <button
            type="button"
            className="kpSelectBtn"
            aria-pressed={isSelected}
            title={isSelected ? '取消选择本讲' : '选择本讲，加入合并开练'}
            onClick={() => toggleKpSelection(kp.id)}
          >
            <span className="srOnly">选择本讲：</span>
            <span className="kpCheck" aria-hidden="true">
              <CheckIcon size={13} strokeWidth={2.6} />
            </span>
            {kpMainContent}
          </button>
        ) : (
          <button
            type="button"
            className="kpSelectBtn lectureOnly"
            title={`阅读 ${kp.title} 离线讲义`}
            onClick={(e) => onOpenLecture?.(kp, e.currentTarget)}
          >
            <span className="kpCheck lectureOnlyIcon" aria-hidden="true">
              <BookOpenIcon size={13} />
            </span>
            {kpMainContent}
          </button>
        )}
        <div className="kpRowActions">
          {kp.pageStart !== null && onOpenLecture && (
            <button
              type="button"
              className={`btn sm ${hasQuestions ? 'ghost' : 'soft'} kpLectureBtn`}
              aria-label={hasQuestions ? `查看 ${kp.title} 讲义` : `阅读讲义：${kp.title}`}
              onClick={(e) => onOpenLecture(kp, e.currentTarget)}
            >
              <BookOpenIcon size={13} />
              <span>{hasQuestions ? '讲义' : '阅读讲义'}</span>
            </button>
          )}
          {hasQuestions && (
            <button type="button" className="btn sm soft kpStartBtn" onClick={() => startSingleKp(kp.id, kp.title)}>
              <span>刷本讲</span>
              <ChevronRightIcon size={14} />
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <section>
      <div className="kpToolbar">
        <div className="kpSearchRow">
          <div className="searchField">
            <SearchIcon size={16} className="searchFieldIcon" />
            <input
              type="search"
              className="searchInput"
              aria-label="搜索讲次或考点关键词"
              value={kpSearch}
              onInput={(e) => setKpSearch((e.target as HTMLInputElement).value)}
              placeholder="搜索讲次或考点"
            />
            {kpSearch && (
              <button
                type="button"
                className="searchClearBtn"
                aria-label="清空搜索"
                onClick={() => {
                  setKpSearch('')
                  setDebouncedKpSearch('')
                }}
              >
                <XIcon size={14} />
              </button>
            )}
          </div>
          {onOpenTableDrill && (
            <button
              type="button"
              className="btn sm soft kpTableDrillBtn"
              onClick={(e) => onOpenTableDrill(e.currentTarget)}
            >
              <GridIcon size={13} />
              <span>规范表抽背</span>
              {starredTableCount > 0 && <em className="kpTableStarBadge">★{starredTableCount}</em>}
            </button>
          )}
          <button
            type="button"
            className={`kpMobileFilterToggle${
              mobileFiltersOpen || kpFilter !== 'all' || kpSort !== 'order' || kpGroup !== '全部' ? ' active' : ''
            }`}
            aria-expanded={mobileFiltersOpen}
            aria-controls="kp-advanced-controls"
            onClick={() => setMobileFiltersOpen((prev) => !prev)}
          >
            <ArrowUpDownIcon size={15} />
            <span>筛选</span>
          </button>
        </div>

        <p className="kpMultiHint">勾选每行左侧方框可多选讲义，底部会汇总「合并开练」。</p>

        <div id="kp-advanced-controls" className={`kpAdvancedControls${mobileFiltersOpen ? ' mobileOpen' : ''}`}>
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

          <div className="kpControlRow">
            <div className="modeSegment compact kpFilterSeg" role="group" aria-label="考点完成状态筛选">
              {(
                [
                  ['all', '全部'],
                  ['unseen', '仅未做'],
                  ['wrong', '仅错题'],
                  ...(lectureOnlyCount > 0 ? ([['lecture_only', `纯讲义 (${lectureOnlyCount})`]] as const) : []),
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

            <div className="kpControlActions">
              <label className="kpSortSelectWrap">
                <ArrowUpDownIcon size={13} />
                <select
                  className="kpSortSelect"
                  aria-label="讲义考点排序方式"
                  value={kpSort}
                  onChange={(e) => setKpSort((e.target as HTMLSelectElement).value as KpSortMode)}
                >
                  <option value="adaptive">排序：智能优先</option>
                  <option value="order">排序：讲义顺序</option>
                  <option value="wrong_desc">排序：错题最多</option>
                  <option value="count_desc">排序：考频最高</option>
                  <option value="mastery_asc">排序：掌握率最低</option>
                </select>
              </label>
            </div>
          </div>
        </div>
      </div>

      {filteredKps.length === 0 ? (
        <div className="emptyState">当前筛选条件下暂无匹配的讲义考点，换个关键词试试吧。</div>
      ) : isBrowseMode ? (
        <div className="kpList kpChapterList">
          {partGroups.map((part, partIndex) => (
            <section className="kpPartSection" key={part.key} aria-labelledby={`kp-part-heading-${partIndex}`}>
              <h3 className="kpPartHeading" id={`kp-part-heading-${partIndex}`}>
                {part.label}
              </h3>
              {part.chapters.map((group, chapterIndex) => {
                const isOpen = effectiveOpenChapterKey === group.key
                const chSummary = chapterSummaries.get(group.key)
                const groupQuestionCount = chSummary?.totalCount ?? 0
                const groupUnseenCount = chSummary?.unseenCount ?? 0
                const groupWrongCount = chSummary?.wrongCount ?? 0
                const groupSelectedCount = group.items.reduce(
                  (total, kp) => total + (selectedKpIds.includes(kp.id) ? 1 : 0),
                  0,
                )
                const groupDonePct =
                  groupQuestionCount > 0
                    ? Math.round(((groupQuestionCount - groupUnseenCount) / groupQuestionCount) * 100)
                    : 0
                const panelId = `kp-chapter-${partIndex}-${chapterIndex}`
                return (
                  <section className="kpChapterSection" key={group.key}>
                    <button
                      type="button"
                      className={`kpChapterToggle${isOpen ? ' open' : ''}`}
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      onClick={() => setOpenChapterKey(isOpen ? null : group.key)}
                    >
                      <span className="kpChapterHeading">
                        <span className="kpChapterTitleRow">
                          <span className="kpChapterName">{group.label}</span>
                          {groupSelectedCount > 0 && (
                            <span className="kpChapterSelectedBadge">已选 {groupSelectedCount}</span>
                          )}
                        </span>
                        <span className="kpChapterStats">
                          {group.items.length} 讲 · {groupQuestionCount} 题
                          {groupQuestionCount > 0 ? ` · ${groupUnseenCount} 未做` : ' · 纯讲义'}
                          {groupWrongCount > 0 && <span className="kpChapterWrongText"> · 错题 {groupWrongCount}</span>}
                        </span>
                        {groupQuestionCount > 0 && (
                          <span className="miniTrack kpChapterTrack" aria-hidden="true">
                            <span className="miniFill" style={{ width: `${groupDonePct}%` }} />
                          </span>
                        )}
                      </span>
                      <ChevronDownIcon size={18} className="kpChapterChevron" />
                    </button>
                    {isOpen && (
                      <div id={panelId} className="kpChapterRows">
                        {group.items.map(renderKpRow)}
                      </div>
                    )}
                  </section>
                )
              })}
            </section>
          ))}
        </div>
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
