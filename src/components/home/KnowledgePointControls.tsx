import { ArrowUpDownIcon, GridIcon, SearchIcon, XIcon } from '../Icons'

export type KpFilterMode = 'all' | 'unseen' | 'wrong' | 'lecture_only'
export type KpSortMode = 'adaptive' | 'order' | 'wrong_desc' | 'count_desc' | 'mastery_asc'

interface Props {
  search: string
  onSearchChange: (value: string) => void
  onClearSearch: () => void
  onOpenTableDrill?: (triggerEl?: HTMLElement | null) => void
  starredTableCount: number
  mobileFiltersOpen: boolean
  onToggleMobileFilters: () => void
  filter: KpFilterMode
  onFilterChange: (filter: KpFilterMode) => void
  sort: KpSortMode
  onSortChange: (sort: KpSortMode) => void
  groups: string[]
  group: string
  onGroupChange: (group: string) => void
  lectureOnlyCount: number
}

export function KnowledgePointControls({
  search,
  onSearchChange,
  onClearSearch,
  onOpenTableDrill,
  starredTableCount,
  mobileFiltersOpen,
  onToggleMobileFilters,
  filter,
  onFilterChange,
  sort,
  onSortChange,
  groups,
  group,
  onGroupChange,
  lectureOnlyCount,
}: Props) {
  const hasActiveFilters = mobileFiltersOpen || filter !== 'all' || sort !== 'order' || group !== '全部'

  return (
    <div className="kpToolbar">
      <div className="kpSearchRow">
        <div className="searchField">
          <SearchIcon size={16} className="searchFieldIcon" />
          <input
            type="search"
            className="searchInput"
            aria-label="搜索讲次或考点关键词"
            value={search}
            onInput={(e) => onSearchChange((e.target as HTMLInputElement).value)}
            placeholder="搜索讲次或考点"
          />
          {search && (
            <button type="button" className="searchClearBtn" aria-label="清空搜索" onClick={onClearSearch}>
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
          className={'kpMobileFilterToggle' + (hasActiveFilters ? ' active' : '')}
          aria-expanded={mobileFiltersOpen}
          aria-controls="kp-advanced-controls"
          onClick={onToggleMobileFilters}
        >
          <ArrowUpDownIcon size={15} />
          <span>筛选</span>
        </button>
      </div>

      <p className="kpMultiHint">勾选每行左侧方框可多选讲义，底部会汇总「合并开练」。</p>

      <div id="kp-advanced-controls" className={'kpAdvancedControls' + (mobileFiltersOpen ? ' mobileOpen' : '')}>
        <div className="scrollPills" role="group" aria-label="考点课程分类">
          {groups.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={group === value}
              className={'pillTab' + (group === value ? ' active' : '')}
              onClick={() => onGroupChange(value)}
            >
              {value}
            </button>
          ))}
        </div>

        <div className="kpControlRow">
          <div className="modeSegment compact kpFilterSeg" role="group" aria-label="考点完成状态筛选">
            {[
              ['all', '全部'],
              ['unseen', '仅未做'],
              ['wrong', '仅错题'],
              ...(lectureOnlyCount > 0 ? ([['lecture_only', '纯讲义 (' + lectureOnlyCount + ')']] as const) : []),
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                className={filter === key ? 'active' : ''}
                onClick={() => onFilterChange(key as KpFilterMode)}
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
                value={sort}
                onChange={(e) => onSortChange((e.target as HTMLSelectElement).value as KpSortMode)}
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
  )
}
