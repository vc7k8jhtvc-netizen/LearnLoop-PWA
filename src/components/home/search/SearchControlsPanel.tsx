import {
  getHotSearchKeywords,
  getSearchKeywordExample,
  type LectureSearchScope,
  type SearchFieldScope,
  type SearchTypeFilter,
} from '../../../lib/search'
import { PlayIcon, SearchIcon, XIcon } from '../../Icons'
import { getLectureSearchExamples, type CrossSubjectSearchHit, type SearchTargetMode } from './searchShared'

interface SubjectMatchGroup {
  shortName: string
  hits: CrossSubjectSearchHit[]
}

interface Props {
  subjectCode: string
  subjectShortName: string
  searchQuery: string
  searchTarget: SearchTargetMode
  searchScope: SearchFieldScope
  lectureScope: LectureSearchScope
  searchType: SearchTypeFilter
  searchYear: string
  crossSubject: boolean
  canSearchLectures: boolean
  canCrossSearch: boolean
  crossSubjectCount?: number
  crossSubjectLabel?: string
  hasCaseMaterials?: boolean
  availableQuestionTypes?: ReadonlySet<string>
  hasLoadedTargetLectures: boolean
  searchTokens: readonly string[]
  isQueryPending: boolean
  /** Cross-subject question packs are still loading/failed; don't launch partial sets. */
  isCrossLoadIncomplete?: boolean
  /** Target lecture packs are still loading; counts and actions are incomplete. */
  isLoadingTargetLectures?: boolean
  availableYears: readonly string[]
  searchMatches: readonly CrossSubjectSearchHit[]
  lectureMatchesCount: number
  matchesBySubject: ReadonlyArray<readonly [string, SubjectMatchGroup]>
  isMultiSubjectResult: boolean
  onQueryInput: (value: string) => void
  onClearQuery: () => void
  onSelectHotKeyword: (kw: string) => void
  onChangeTarget: (target: SearchTargetMode) => void
  onChangeCrossSubject: (cross: boolean) => void
  onChangeSearchScope: (scope: SearchFieldScope) => void
  onChangeSearchType: (type: SearchTypeFilter) => void
  onChangeSearchYear: (year: string) => void
  onChangeLectureScope: (scope: LectureSearchScope) => void
  onStartSearchPractice: (
    hits: readonly CrossSubjectSearchHit[],
    targetSubjectCode: string,
    targetShortName: string,
    limit?: number,
  ) => void
}

export function SearchControlsPanel({
  subjectCode,
  subjectShortName,
  searchQuery,
  searchTarget,
  searchScope,
  lectureScope,
  searchType,
  searchYear,
  crossSubject,
  canSearchLectures,
  canCrossSearch,
  crossSubjectCount = 2,
  crossSubjectLabel,
  hasCaseMaterials = false,
  availableQuestionTypes,
  hasLoadedTargetLectures,
  searchTokens,
  isQueryPending,
  isCrossLoadIncomplete = false,
  isLoadingTargetLectures = false,
  availableYears,
  searchMatches,
  lectureMatchesCount,
  matchesBySubject,
  isMultiSubjectResult,
  onQueryInput,
  onClearQuery,
  onSelectHotKeyword,
  onChangeTarget,
  onChangeCrossSubject,
  onChangeSearchScope,
  onChangeSearchType,
  onChangeSearchYear,
  onChangeLectureScope,
  onStartSearchPractice,
}: Props) {
  const lectureExamples = getLectureSearchExamples(subjectCode)
  const lectureExampleText =
    subjectCode === 'other_safety' ? lectureExamples.slice(0, 2).join('、') : lectureExamples[0]
  return (
    <div className="sectionCard bankHeaderCard">
      <div className="searchField">
        <SearchIcon size={16} className="searchFieldIcon" />
        <input
          type="search"
          className="searchInput"
          aria-label="全题库关键词检索"
          value={searchQuery}
          onInput={(e) => onQueryInput((e.target as HTMLInputElement).value)}
          placeholder={
            searchTarget === 'lectures'
              ? `搜 2026 精讲正文、规范表格或随堂例题，如：${lectureExampleText}…`
              : hasCaseMaterials
                ? `搜案例背景、题干、选项、参考答案、解析或笔记，如：${getSearchKeywordExample(subjectCode)}…`
                : `搜题干、选项、解析或笔记，支持空格多词如：${getSearchKeywordExample(subjectCode)}…`
          }
        />
        {searchQuery && (
          <button type="button" className="searchClearBtn" aria-label="清空检索关键词" onClick={onClearQuery}>
            <XIcon size={14} />
          </button>
        )}
      </div>

      {!searchQuery.trim() && (
        <div className="searchHotChips" role="group" aria-label="常用考点关键词">
          <span className="searchHotLabel">高频考点：</span>
          {getHotSearchKeywords(subjectCode).map((kw) => (
            <button
              key={kw}
              type="button"
              aria-pressed={searchQuery.trim() === kw}
              className={`pillTab${searchQuery.trim() === kw ? ' active' : ''}`}
              onClick={() => onSelectHotKeyword(kw)}
            >
              {kw}
            </button>
          ))}
        </div>
      )}

      {(canSearchLectures || canCrossSearch) && (
        <div className="searchFilterControls searchTargetRow">
          {canSearchLectures && (
            <div className="modeSegment compact" role="group" aria-label="检索目标">
              <button
                type="button"
                aria-pressed={searchTarget === 'questions'}
                className={searchTarget === 'questions' ? 'active' : ''}
                onClick={() => onChangeTarget('questions')}
              >
                真题题库
                {searchTarget === 'questions' && searchTokens.length > 0 && !isCrossLoadIncomplete
                  ? ` (${searchMatches.length})`
                  : ''}
              </button>
              <button
                type="button"
                aria-pressed={searchTarget === 'lectures'}
                className={searchTarget === 'lectures' ? 'active' : ''}
                onClick={() => onChangeTarget('lectures')}
              >
                2026 讲义
                {searchTarget === 'lectures' &&
                hasLoadedTargetLectures &&
                !isLoadingTargetLectures &&
                searchTokens.length > 0
                  ? ` (${lectureMatchesCount})`
                  : ''}
              </button>
            </div>
          )}

          {canCrossSearch && (
            <div className="modeSegment compact" role="group" aria-label="检索科目范围">
              <button
                type="button"
                aria-pressed={!crossSubject}
                className={!crossSubject ? 'active' : ''}
                onClick={() => onChangeCrossSubject(false)}
              >
                仅当前科（{subjectShortName}）
              </button>
              <button
                type="button"
                aria-pressed={crossSubject}
                className={crossSubject ? 'active' : ''}
                onClick={() => onChangeCrossSubject(true)}
              >
                {crossSubjectLabel ||
                  (crossSubjectCount >= 3 ? `全科联查（${crossSubjectCount}科）` : '两科联查（实务+综合）')}
              </button>
            </div>
          )}
        </div>
      )}

      {searchTarget === 'questions' ? (
        <>
          <div className="searchFilterControls">
            <div className="scrollPills" role="group" aria-label="检索范围">
              {(
                [
                  ['all', '全部字段'],
                  ['stem_options', '题干与选项'],
                  ['explanation', '仅解析'],
                  ['notes', '仅笔记'],
                ] as const
              ).map(([scopeKey, label]) => (
                <button
                  key={scopeKey}
                  type="button"
                  aria-pressed={searchScope === scopeKey}
                  className={`pillTab${searchScope === scopeKey ? ' active' : ''}`}
                  onClick={() => onChangeSearchScope(scopeKey)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="modeSegment compact" role="group" aria-label="按题型筛选">
              {(
                [
                  ['all', '全题型'],
                  ['single_choice', '单选'],
                  ['multiple_choice', '多选'],
                  ['indefinite_choice', '不定项'],
                  ['short_answer', '主观题'],
                ] as const
              )
                .filter(([tKey]) => {
                  if (tKey === 'all') return true
                  if (!availableQuestionTypes) return tKey === 'single_choice' || tKey === 'multiple_choice'
                  return availableQuestionTypes.has(tKey)
                })
                .map(([tKey, label]) => (
                  <button
                    key={tKey}
                    type="button"
                    aria-pressed={searchType === tKey}
                    className={searchType === tKey ? 'active' : ''}
                    onClick={() => onChangeSearchType(tKey)}
                  >
                    {label}
                  </button>
                ))}
            </div>
          </div>

          <div className="scrollPills" role="group" aria-label="按年份筛选">
            <button
              type="button"
              aria-pressed={searchYear === 'all'}
              className={`pillTab${searchYear === 'all' ? ' active' : ''}`}
              onClick={() => onChangeSearchYear('all')}
            >
              全部年份
            </button>
            {availableYears.map((yr) => (
              <button
                key={yr}
                type="button"
                aria-pressed={searchYear === yr}
                className={`pillTab${searchYear === yr ? ' active' : ''}`}
                onClick={() => onChangeSearchYear(yr)}
              >
                {yr}
              </button>
            ))}
          </div>

          {searchTokens.length > 0 && !isQueryPending && (
            <div className="settingsActions">
              {!isMultiSubjectResult ? (
                <>
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={searchMatches.length === 0 || isCrossLoadIncomplete}
                    onClick={() => {
                      const targetCode = searchMatches[0]?.subjectCode ?? subjectCode
                      const targetShort = searchMatches[0]?.subjectShortName ?? subjectShortName
                      onStartSearchPractice(searchMatches, targetCode, targetShort)
                    }}
                  >
                    <PlayIcon size={13} />
                    <span>组卷刷全部（{searchMatches.length} 题）</span>
                  </button>
                  {searchMatches.length > 20 && (
                    <button
                      type="button"
                      className="btn sm soft"
                      disabled={isCrossLoadIncomplete}
                      onClick={() => {
                        const targetCode = searchMatches[0]?.subjectCode ?? subjectCode
                        const targetShort = searchMatches[0]?.subjectShortName ?? subjectShortName
                        onStartSearchPractice(searchMatches, targetCode, targetShort, 20)
                      }}
                    >
                      刷前 20 题
                    </button>
                  )}
                </>
              ) : (
                matchesBySubject.map(([subCode, group]) => (
                  <button
                    key={subCode}
                    type="button"
                    className="btn sm primary"
                    disabled={isCrossLoadIncomplete}
                    onClick={() => onStartSearchPractice(group.hits, subCode, group.shortName)}
                  >
                    <PlayIcon size={13} />
                    <span>
                      刷{group.shortName}（{group.hits.length} 题）
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </>
      ) : (
        <div className="searchFilterControls">
          <div className="scrollPills" role="group" aria-label="讲义检索范围">
            {(
              [
                ['all', '全部内容'],
                ['tables', '仅规范表格'],
                ['content', '正文与要点'],
                ['examples', '随堂例题'],
              ] as const
            ).map(([scopeKey, label]) => (
              <button
                key={scopeKey}
                type="button"
                aria-pressed={lectureScope === scopeKey}
                className={`pillTab${lectureScope === scopeKey ? ' active' : ''}`}
                onClick={() => onChangeLectureScope(scopeKey)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
