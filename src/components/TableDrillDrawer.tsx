import { createPortal } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useExitTransition } from '../hooks/useExitTransition'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { loadSubjectLecturePack } from '../lib/lecturePackLoader'
import { clearPackCache } from '../lib/packLoader'
import {
  collectTableCategories,
  extractMaskableTables,
  filterMaskableTables,
  pickRandomTableId,
} from '../lib/tableDrill'
import type { ManifestSubject, SubjectLecturePack, SubjectPack } from '../types'
import { ExplanationText } from './ExplanationText'
import {
  BookOpenIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  GridIcon,
  RefreshIcon,
  SearchIcon,
  ShuffleIcon,
  StarIcon,
  XIcon,
} from './Icons'
import type { LectureOpenRequest } from './LectureDrawer'
import '../styles/shared-content.css'
import '../styles/lecture.css'
import '../styles/table-drill.css'

export interface TableDrillSessionState {
  subjectCode: string
  category: string
  query: string
  starredOnly: boolean
  viewMode: 'drill' | 'list'
  activeId: string | null
  maskEnabled: boolean
}

interface Props {
  subject: ManifestSubject
  pack: SubjectPack
  starredTableIds: readonly string[]
  triggerEl?: HTMLElement | null
  initialState?: TableDrillSessionState | null
  onStateChange?: (state: TableDrillSessionState) => void
  onToggleStarTable: (tableId: string) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onClose: () => void
}

const LIST_PAGE_LIMIT = 40

export function getTableDrillCopy(subjectCode: string): { subtitle: string; searchPlaceholder: string } {
  if (subjectCode === 'other_safety') {
    return {
      subtitle: '点击蓝色虚线芯片逐项揭晓规范参数与限值，支持收藏高频表与随机抽背。',
      searchPlaceholder: '搜表名、讲次或关键词，如：有限空间、粉尘防爆、动火作业、特种设备…',
    }
  }
  return {
    subtitle: '点击蓝色虚线芯片逐项揭晓消防规范数值，支持收藏高频表与随机抽背。',
    searchPlaceholder: '搜表名、讲次或关键词，如：防火间距、耐火极限、喷头…',
  }
}

/**
 * Dedicated norm-table numeric cloze drill drawer aggregating all maskable
 * structured fire-code tables across the current subject's offline lecture pack.
 */
export function TableDrillDrawer({
  subject,
  pack,
  starredTableIds,
  triggerEl,
  initialState,
  onStateChange,
  onToggleStarTable,
  onOpenLecture,
  onClose,
}: Props) {
  const matchedInit = initialState && initialState.subjectCode === subject.code ? initialState : null
  const drillCopy = getTableDrillCopy(subject.code)
  const sheetRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [lecturePack, setLecturePack] = useState<SubjectLecturePack | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)

  const [category, setCategory] = useState(matchedInit?.category ?? '全部')
  const [query, setQuery] = useState(matchedInit?.query ?? '')
  const [debouncedQuery, setDebouncedQuery] = useState(matchedInit?.query ?? '')
  const [starredOnly, setStarredOnly] = useState(matchedInit?.starredOnly ?? false)
  const [viewMode, setViewMode] = useState<'drill' | 'list'>(matchedInit?.viewMode ?? 'drill')
  const [activeId, setActiveId] = useState<string | null>(matchedInit?.activeId ?? null)
  const [maskEnabled, setMaskEnabled] = useState(matchedInit?.maskEnabled ?? true)
  const [maskResetKey, setMaskResetKey] = useState(0)
  const [visibleListLimit, setVisibleListLimit] = useState(LIST_PAGE_LIMIT)

  useEffect(() => {
    onStateChange?.({
      subjectCode: subject.code,
      category,
      query,
      starredOnly,
      viewMode,
      activeId,
      maskEnabled,
    })
  }, [subject.code, category, query, starredOnly, viewMode, activeId, maskEnabled, onStateChange])

  const { closing, requestClose } = useExitTransition(onClose)

  useFocusTrap({
    active: true,
    containerRef: sheetRef,
    onEscape: requestClose,
    triggerEl: triggerEl ?? null,
  })

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    const file = subject.lectureFile
    if (!file) {
      setError('当前科目暂无配套离线讲义包')
      setLoading(false)
      return
    }
    loadSubjectLecturePack(file, {
      sha: subject.lectureSha,
      subjectCode: subject.code,
      shortName: subject.shortName,
    })
      .then((loaded) => {
        if (cancelled) return
        setLecturePack(loaded)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '离线讲义包加载失败')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [subject, reloadNonce])

  const starredSet = useMemo(() => new Set(starredTableIds), [starredTableIds])

  const allEntries = useMemo(() => {
    if (!lecturePack) return []
    return extractMaskableTables(pack, lecturePack)
  }, [pack, lecturePack])

  const subjectStarredCount = useMemo(
    () => allEntries.reduce((acc, entry) => acc + (starredSet.has(entry.id) ? 1 : 0), 0),
    [allEntries, starredSet],
  )

  const categories = useMemo(() => collectTableCategories(allEntries), [allEntries])

  useEffect(() => {
    if (!query.trim()) {
      setDebouncedQuery('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedQuery(query), 130)
    return () => window.clearTimeout(timer)
  }, [query])

  const filteredEntries = useMemo(
    () => filterMaskableTables(allEntries, { category, starredOnly, starredSet, query: debouncedQuery }),
    [allEntries, category, starredOnly, starredSet, debouncedQuery],
  )

  useEffect(() => {
    setVisibleListLimit(LIST_PAGE_LIMIT)
  }, [category, starredOnly, debouncedQuery])

  const activeIndex = useMemo(() => {
    if (filteredEntries.length === 0) return -1
    if (!activeId) return 0
    const idx = filteredEntries.findIndex((e) => e.id === activeId)
    return idx >= 0 ? idx : 0
  }, [filteredEntries, activeId])

  const activeEntry = activeIndex >= 0 ? filteredEntries[activeIndex] : null

  useEffect(() => {
    if (activeEntry && activeEntry.id !== activeId) {
      setActiveId(activeEntry.id)
    }
  }, [activeEntry, activeId])

  function scrollBodyTop() {
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }

  function handleRandomPick() {
    const nextId = pickRandomTableId(filteredEntries, activeEntry?.id ?? null)
    if (!nextId) return
    setActiveId(nextId)
    setViewMode('drill')
    setMaskEnabled(true)
    setMaskResetKey((k) => k + 1)
    scrollBodyTop()
  }

  function handleStep(delta: -1 | 1) {
    if (filteredEntries.length === 0 || activeIndex < 0) return
    const nextIndex = (activeIndex + delta + filteredEntries.length) % filteredEntries.length
    setActiveId(filteredEntries[nextIndex].id)
    setMaskResetKey((k) => k + 1)
    scrollBodyTop()
  }

  function handleRetry() {
    if (subject.lectureFile) {
      clearPackCache(subject.lectureFile)
    }
    setReloadNonce((n) => n + 1)
  }

  return createPortal(
    <div
      className={`lectureOverlay${closing ? ' closing' : ''}`}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <div
        ref={sheetRef}
        className={`lectureSheet tableDrillSheet${closing ? ' closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="table-drill-title"
        tabIndex={-1}
      >
        <div className="lectureSheetHeader">
          <div className="lectureSheetHeaderMain">
            <div className="lectureBreadcrumbRow">
              <span className="lectureSourceBadge">
                <GridIcon size={12} />
                {subject.shortName} · 规范表抽背
              </span>
              {!loading && !error && (
                <span className="lecturePageBadge">
                  可挖空 {allEntries.length} 表 · 已藏 {subjectStarredCount}
                </span>
              )}
            </div>
            <h2 id="table-drill-title" className="lectureSheetTitle">
              高频规范表格 · 数字挖空自测
            </h2>
            <div className="lectureChapterSub">{drillCopy.subtitle}</div>
          </div>
          <button
            type="button"
            className="iconToolBtn sm lectureCloseBtn"
            aria-label="关闭规范表抽背"
            title="关闭 (Esc)"
            onClick={requestClose}
          >
            <XIcon size={18} />
          </button>
        </div>

        <div className="tableDrillTools">
          <div className="tableDrillSearchRow">
            <div className="lectureSearchWrap">
              <SearchIcon size={14} className="lectureSearchIcon" />
              <input
                type="search"
                className="lectureSearchInput"
                aria-label="搜索规范表名称或参数关键词"
                value={query}
                onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
                placeholder={drillCopy.searchPlaceholder}
              />
              {query && (
                <button
                  type="button"
                  className="lectureSearchClear"
                  aria-label="清空规范表搜索"
                  onClick={() => {
                    setQuery('')
                    setDebouncedQuery('')
                  }}
                >
                  <XIcon size={12} />
                </button>
              )}
            </div>
            <div className="tableDrillFilterActions">
              <button
                type="button"
                className={`btn sm ghost tableDrillStarToggle${starredOnly ? ' active' : ''}`}
                aria-pressed={starredOnly}
                onClick={() => setStarredOnly((v) => !v)}
              >
                <StarIcon size={13} filled={starredOnly} />
                <span>仅收藏 ({subjectStarredCount})</span>
              </button>
              <button
                type="button"
                className="btn sm ghost"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode((m) => (m === 'drill' ? 'list' : 'drill'))}
              >
                <GridIcon size={13} />
                <span>{viewMode === 'list' ? '返回单表' : `目录 (${filteredEntries.length})`}</span>
              </button>
              <button
                type="button"
                className="btn sm soft"
                disabled={filteredEntries.length === 0}
                onClick={handleRandomPick}
              >
                <ShuffleIcon size={13} />
                <span>随机抽一表</span>
              </button>
            </div>
          </div>

          {categories.length > 2 && (
            <div className="tableDrillCats" role="group" aria-label="按教材篇目筛选规范表">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`lectureSecPill${category === cat ? ' active' : ''}`}
                  aria-pressed={category === cat}
                  onClick={() => setCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}
        </div>

        <div ref={bodyRef} className="tableDrillBody">
          {loading ? (
            <div className="skeletonCard" role="status" aria-live="polite">
              <span className="srOnly">正在加载 {subject.shortName} 离线讲义规范表…</span>
              <span className="skeletonLine title" aria-hidden="true" />
              <span className="skeletonLine wide" aria-hidden="true" />
              <span className="skeletonLine mid" aria-hidden="true" />
            </div>
          ) : error ? (
            <div className="lectureEmptyState error" role="alert">
              <div>{error}</div>
              <button type="button" className="btn sm soft" onClick={handleRetry}>
                <RefreshIcon size={13} />
                <span>重新加载</span>
              </button>
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="lectureEmptyState">
              <div>
                {starredOnly
                  ? '暂无已收藏的规范表，先在抽背卡片右上角点击「收藏」标记高频重点表。'
                  : '当前筛选条件下没有匹配的规范表格，试试切换篇目或关键词。'}
              </div>
              {(starredOnly || query || category !== '全部') && (
                <button
                  type="button"
                  className="btn sm soft"
                  onClick={() => {
                    setStarredOnly(false)
                    setQuery('')
                    setDebouncedQuery('')
                    setCategory('全部')
                  }}
                >
                  重置筛选
                </button>
              )}
            </div>
          ) : viewMode === 'list' ? (
            <>
              <div className="tableDrillList">
                {filteredEntries.slice(0, visibleListLimit).map((entry) => {
                  const isStarred = starredSet.has(entry.id)
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className="tableDrillListItem"
                      onClick={() => {
                        setActiveId(entry.id)
                        setViewMode('drill')
                        setMaskResetKey((k) => k + 1)
                        scrollBodyTop()
                      }}
                    >
                      <span className="tableDrillListItemMain">
                        <span className="tableDrillListItemTitle">
                          {isStarred ? '★ ' : ''}
                          {entry.caption}
                        </span>
                        <span className="tableDrillListItemMeta">
                          {entry.kpTitle} · P{entry.page} · {entry.sectionTitle}
                        </span>
                      </span>
                      <span className="tableDrillListItemBadge">{entry.maskableCount} 处数值</span>
                    </button>
                  )
                })}
              </div>
              {filteredEntries.length > visibleListLimit && (
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() => setVisibleListLimit((n) => n + LIST_PAGE_LIMIT)}
                >
                  展开更多（已显示 {visibleListLimit} / {filteredEntries.length}）
                </button>
              )}
            </>
          ) : (
            activeEntry && (
              <article className="tableDrillCard">
                <div className="tableDrillCardHead">
                  <div className="tableDrillCardMeta">
                    <div className="tableDrillTagRow">
                      <span className="kpMetaChip page">
                        <BookmarkIcon size={11} />P{activeEntry.page}
                      </span>
                      <span className="kpMetaChip">{activeEntry.maskableCount} 处可挖空</span>
                      <span className="kpMetaChip">{activeEntry.category}</span>
                    </div>
                    <h3 className="tableDrillTitle">{activeEntry.caption}</h3>
                    <div className="tableDrillSub">
                      {activeEntry.kpTitle} · {activeEntry.sectionTitle}
                    </div>
                  </div>
                  <div className="tableDrillCardActions">
                    <button
                      type="button"
                      className={`btn sm ghost lectureExToggleBtn${maskEnabled ? ' active' : ''}`}
                      aria-pressed={maskEnabled}
                      onClick={() => {
                        setMaskEnabled((v) => !v)
                        setMaskResetKey((k) => k + 1)
                      }}
                    >
                      <EyeIcon size={13} />
                      <span>{maskEnabled ? '显示全部数值' : '开启数字挖空'}</span>
                    </button>
                    {maskEnabled && (
                      <button
                        type="button"
                        className="btn sm ghost"
                        title="重新遮盖本表已揭晓的数值"
                        onClick={() => setMaskResetKey((k) => k + 1)}
                      >
                        <RefreshIcon size={13} />
                        <span>重盖</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={`btn sm ghost tableDrillStarBtn${starredSet.has(activeEntry.id) ? ' starred' : ''}`}
                      aria-pressed={starredSet.has(activeEntry.id)}
                      onClick={() => onToggleStarTable(activeEntry.id)}
                    >
                      <StarIcon size={13} filled={starredSet.has(activeEntry.id)} />
                      <span>{starredSet.has(activeEntry.id) ? '已收藏' : '收藏'}</span>
                    </button>
                  </div>
                </div>

                <ExplanationText
                  key={`${activeEntry.id}:${maskResetKey}`}
                  text={activeEntry.block.text}
                  structuredTable={activeEntry.block.table}
                  maskTableNumbers={maskEnabled}
                />
              </article>
            )
          )}
        </div>

        <footer className="lectureSheetFooter">
          <div className="lectureNavBtns">
            <button
              type="button"
              className="btn sm ghost"
              disabled={filteredEntries.length <= 1 || viewMode === 'list'}
              onClick={() => handleStep(-1)}
            >
              <ChevronLeftIcon size={14} />
              <span>上一表</span>
            </button>
            <span className="tableDrillPagerCount">
              {filteredEntries.length > 0 ? `${activeIndex + 1} / ${filteredEntries.length}` : '0 / 0'}
            </span>
            <button
              type="button"
              className="btn sm ghost"
              disabled={filteredEntries.length <= 1 || viewMode === 'list'}
              onClick={() => handleStep(1)}
            >
              <span>下一表</span>
              <ChevronRightIcon size={14} />
            </button>
          </div>
          {activeEntry && onOpenLecture && (
            <button
              type="button"
              className="btn sm primary"
              onClick={() => {
                const req: LectureOpenRequest = {
                  subjectCode: activeEntry.subjectCode,
                  kpId: activeEntry.kpId,
                  targetPage: activeEntry.page,
                  targetSectionId: activeEntry.sectionId,
                  triggerEl: triggerEl ?? null,
                }
                onStateChange?.({
                  subjectCode: subject.code,
                  category,
                  query,
                  starredOnly,
                  viewMode,
                  activeId: activeEntry.id,
                  maskEnabled,
                })
                onClose()
                onOpenLecture(req)
              }}
            >
              <BookOpenIcon size={13} />
              <span>查看原讲义 (P{activeEntry.page})</span>
            </button>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  )
}
