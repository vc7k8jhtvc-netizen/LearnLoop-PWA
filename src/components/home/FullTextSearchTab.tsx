import { useEffect, useMemo, useState } from 'preact/hooks'
import { PROMPT_PRESETS, sliceReviewBatch } from '../../lib/prompt'
import { formatCorrectAnswer } from '../../lib/scoring'
import {
  HOT_FIRE_SEARCH_KEYWORDS,
  searchQuestions,
  splitHighlightSegments,
  tokenizeSearchQuery,
  type QuestionSearchMatch,
  type SearchFieldScope,
  type SearchMatchedField,
  type SearchTypeFilter,
} from '../../lib/search'
import type {
  CanonicalQuestionStat,
  ManifestSubject,
  Question,
  QuestionNoteRecord,
  RunScopeKind,
  StarredQuestionRecord,
  SubjectPack,
} from '../../types'
import { ExplanationText } from '../ExplanationText'
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  EditNoteIcon,
  PlayIcon,
  SearchIcon,
  SparklesIcon,
  StarIcon,
  XIcon,
} from '../Icons'

const MATCH_FIELD_LABELS: Record<SearchMatchedField, string> = {
  stem: '题干',
  options: '选项',
  explanation: '解析',
  note: '笔记',
}

export interface CrossSubjectSearchHit extends QuestionSearchMatch {
  subjectCode: string
  subjectShortName: string
  pack: SubjectPack
}

interface Props {
  pack: SubjectPack
  packs?: Record<string, SubjectPack>
  subjects?: ManifestSubject[]
  questionNotes: Record<string, QuestionNoteRecord>
  starredQuestions?: Record<string, StarredQuestionRecord>
  stats: Map<number, CanonicalQuestionStat>
  statsBySubject?: Record<string, Map<number, CanonicalQuestionStat>>
  onToggleStar?: (canonicalId: number) => void
  onStartRun: (opts: {
    subjectCode?: string
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
  }) => void
  onCopyQuestionsForReview: (
    questions: readonly Question[],
    runTitle: string,
    scopeLabel: string,
    opts?: { batchIndex?: number; targetPack?: SubjectPack; template?: string },
  ) => Promise<void>
  onCopyCrossSubjectReview?: (
    hits: readonly CrossSubjectSearchHit[],
    runTitle: string,
    scopeLabel: string,
    opts?: { batchIndex?: number; template?: string },
  ) => Promise<void>
}

export function FullTextSearchTab({
  pack,
  packs,
  subjects = [],
  questionNotes,
  starredQuestions,
  stats,
  statsBySubject,
  onToggleStar,
  onStartRun,
  onCopyQuestionsForReview,
  onCopyCrossSubjectReview,
}: Props) {
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('')
  const [searchScope, setSearchScope] = useState<SearchFieldScope>('all')
  const [searchType, setSearchType] = useState<SearchTypeFilter>('all')
  const [searchYear, setSearchYear] = useState<string>('all')
  const [crossSubject, setCrossSubject] = useState(false)
  const [visibleLimit, setVisibleLimit] = useState(60)
  const [searchExpandedIds, setSearchExpandedIds] = useState<Record<string, boolean>>({})

  const loadedCrossPacks = useMemo(() => {
    if (!packs) return [pack]
    const list: SubjectPack[] = []
    for (const sub of subjects) {
      if (packs[sub.code]) list.push(packs[sub.code])
    }
    if (!list.some((p) => p.subject.code === pack.subject.code)) {
      list.unshift(pack)
    }
    return list
  }, [packs, subjects, pack])

  const canCrossSearch = loadedCrossPacks.length > 1

  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedSearchQuery('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedSearchQuery(searchQuery), 160)
    return () => window.clearTimeout(timer)
  }, [searchQuery])

  useEffect(() => {
    setVisibleLimit(60)
  }, [debouncedSearchQuery, searchScope, searchType, searchYear, crossSubject])

  const availableYears = useMemo(() => {
    if (!crossSubject || !canCrossSearch) return pack.years
    const set = new Set<string>()
    for (const p of loadedCrossPacks) {
      for (const y of p.years) set.add(y)
    }
    return Array.from(set).sort((a, b) => (Number(b) || 0) - (Number(a) || 0))
  }, [crossSubject, canCrossSearch, pack.years, loadedCrossPacks])

  const searchTokens = useMemo(
    () => tokenizeSearchQuery(debouncedSearchQuery),
    [debouncedSearchQuery],
  )

  const searchMatches: CrossSubjectSearchHit[] = useMemo(() => {
    if (searchTokens.length === 0) return []
    const targetPacks = crossSubject && canCrossSearch ? loadedCrossPacks : [pack]
    const combined: CrossSubjectSearchHit[] = []

    for (const targetPack of targetPacks) {
      const hits = searchQuestions({
        questions: targetPack.questions,
        questionNotes,
        query: debouncedSearchQuery,
        scope: searchScope,
        typeFilter: searchType,
        yearFilter: searchYear,
      })
      for (const hit of hits) {
        combined.push({
          ...hit,
          subjectCode: targetPack.subject.code,
          subjectShortName: targetPack.subject.shortName,
          pack: targetPack,
        })
      }
    }

    if (targetPacks.length > 1) {
      combined.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        const yDiff = (Number(b.question.year) || 0) - (Number(a.question.year) || 0)
        if (yDiff !== 0) return yDiff
        return a.question.questionNo - b.question.questionNo
      })
    }

    return combined
  }, [
    crossSubject,
    canCrossSearch,
    loadedCrossPacks,
    pack,
    questionNotes,
    debouncedSearchQuery,
    searchScope,
    searchType,
    searchYear,
    searchTokens.length,
  ])

  const matchesBySubject = useMemo(() => {
    const map = new Map<string, { shortName: string; hits: CrossSubjectSearchHit[] }>()
    for (const hit of searchMatches) {
      let bucket = map.get(hit.subjectCode)
      if (!bucket) {
        bucket = { shortName: hit.subjectShortName, hits: [] }
        map.set(hit.subjectCode, bucket)
      }
      bucket.hits.push(hit)
    }
    return Array.from(map.entries())
  }, [searchMatches])

  function startSearchPracticeForHits(
    targetHits: readonly CrossSubjectSearchHit[],
    subjectCode: string,
    subjectShortName: string,
    limit?: number,
  ) {
    if (targetHits.length === 0) return
    const chosen = limit ? targetHits.slice(0, limit) : targetHits
    if (!limit && chosen.length > 150) {
      const ok = window.confirm(
        `当前检索命中 ${chosen.length} 题，直接全部组卷题量较大，是否确认开始？如需轻量练习可取消后选择「刷前 20 题」。`,
      )
      if (!ok) return
    }
    const activeQuery = debouncedSearchQuery.trim() || searchQuery.trim()
    const label = activeQuery.slice(0, 18)
    onStartRun({
      subjectCode,
      title: `检索「${label}」${limit && targetHits.length > limit ? `（前 ${limit} 题）` : ''}`,
      subtitle: `${subjectShortName} · 共 ${chosen.length} 题`,
      scopeKind: 'search',
      questionIds: chosen.map((m) => m.question.id),
    })
  }

  async function handleCopySearchReview(batchIndex = 0, useCompareTemplate = false) {
    const activeQuery = debouncedSearchQuery.trim() || searchQuery.trim()
    const sliced = sliceReviewBatch(searchMatches, batchIndex, 30)
    const template = useCompareTemplate
      ? PROMPT_PRESETS.find((p) => p.id === 'compare_table')?.text
      : undefined
    if (crossSubject && canCrossSearch && onCopyCrossSubjectReview) {
      await onCopyCrossSubjectReview(
        searchMatches,
        `跨科检索「${activeQuery}」`,
        sliced.scopeLabel,
        { batchIndex, template },
      )
      return
    }
    const qs = searchMatches.map((m) => m.question)
    await onCopyQuestionsForReview(
      qs,
      `关键词检索「${activeQuery}」`,
      sliced.scopeLabel,
      { batchIndex, targetPack: pack, template },
    )
  }

  function renderHighlighted(text: string) {
    const segments = splitHighlightSegments(text, searchTokens)
    return segments.map((seg, i) =>
      seg.hit ? (
        <mark key={i} className="searchHitMark">
          {seg.text}
        </mark>
      ) : (
        <span key={i}>{seg.text}</span>
      ),
    )
  }

  const isMultiSubjectResult = crossSubject && canCrossSearch && matchesBySubject.length > 1
  const totalBatches = Math.max(1, Math.ceil(searchMatches.length / 30))

  return (
    <section>
      <div className="sectionCard bankHeaderCard">
        <div className="searchField">
          <SearchIcon size={16} className="searchFieldIcon" />
          <input
            type="search"
            className="searchInput"
            aria-label="全题库关键词检索"
            value={searchQuery}
            onInput={(e) => {
              setSearchQuery((e.target as HTMLInputElement).value)
              setSearchExpandedIds({})
            }}
            placeholder="搜题干、选项、解析或笔记，支持空格多词如：防火间距 厂房…"
          />
          {searchQuery && (
            <button
              type="button"
              className="searchClearBtn"
              aria-label="清空检索关键词"
              onClick={() => {
                setSearchQuery('')
                setDebouncedSearchQuery('')
                setSearchExpandedIds({})
              }}
            >
              <XIcon size={14} />
            </button>
          )}
        </div>

        <div className="searchHotChips" role="group" aria-label="常用规范关键词">
          <span className="searchHotLabel">高频规范：</span>
          {HOT_FIRE_SEARCH_KEYWORDS.map((kw) => (
            <button
              key={kw}
              type="button"
              aria-pressed={searchQuery.trim() === kw}
              className={`pillTab${searchQuery.trim() === kw ? ' active' : ''}`}
              onClick={() => {
                setSearchQuery(kw)
                setDebouncedSearchQuery(kw)
                setSearchExpandedIds({})
              }}
            >
              {kw}
            </button>
          ))}
        </div>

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
                onClick={() => {
                  setSearchScope(scopeKey)
                  setSearchExpandedIds({})
                }}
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
              ] as const
            ).map(([tKey, label]) => (
              <button
                key={tKey}
                type="button"
                aria-pressed={searchType === tKey}
                className={searchType === tKey ? 'active' : ''}
                onClick={() => {
                  setSearchType(tKey)
                  setSearchExpandedIds({})
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {canCrossSearch && (
          <div className="searchFilterControls">
            <div className="modeSegment compact" role="group" aria-label="检索科目范围">
              <button
                type="button"
                aria-pressed={!crossSubject}
                className={!crossSubject ? 'active' : ''}
                onClick={() => {
                  setCrossSubject(false)
                  setSearchExpandedIds({})
                }}
              >
                仅当前科（{pack.subject.shortName}）
              </button>
              <button
                type="button"
                aria-pressed={crossSubject}
                className={crossSubject ? 'active' : ''}
                onClick={() => {
                  setCrossSubject(true)
                  setSearchExpandedIds({})
                }}
              >
                两科联查（实务+综合）
              </button>
            </div>
          </div>
        )}

        <div className="scrollPills" role="group" aria-label="按年份筛选">
          <button
            type="button"
            aria-pressed={searchYear === 'all'}
            className={`pillTab${searchYear === 'all' ? ' active' : ''}`}
            onClick={() => {
              setSearchYear('all')
              setSearchExpandedIds({})
            }}
          >
            全部年份
          </button>
          {availableYears.map((yr) => (
            <button
              key={yr}
              type="button"
              aria-pressed={searchYear === yr}
              className={`pillTab${searchYear === yr ? ' active' : ''}`}
              onClick={() => {
                setSearchYear(yr)
                setSearchExpandedIds({})
              }}
            >
              {yr}
            </button>
          ))}
        </div>

        {searchTokens.length > 0 && (
          <>
            <div className="settingsActions">
              {!isMultiSubjectResult ? (
                <>
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={searchMatches.length === 0}
                    onClick={() => {
                      const targetCode = searchMatches[0]?.subjectCode ?? pack.subject.code
                      const targetShort = searchMatches[0]?.subjectShortName ?? pack.subject.shortName
                      startSearchPracticeForHits(searchMatches, targetCode, targetShort)
                    }}
                  >
                    <PlayIcon size={13} />
                    <span>组卷刷全部（{searchMatches.length} 题）</span>
                  </button>
                  {searchMatches.length > 20 && (
                    <button
                      type="button"
                      className="btn sm soft"
                      onClick={() => {
                        const targetCode = searchMatches[0]?.subjectCode ?? pack.subject.code
                        const targetShort = searchMatches[0]?.subjectShortName ?? pack.subject.shortName
                        startSearchPracticeForHits(searchMatches, targetCode, targetShort, 20)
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
                    onClick={() =>
                      startSearchPracticeForHits(group.hits, subCode, group.shortName)
                    }
                  >
                    <PlayIcon size={13} />
                    <span>
                      刷{group.shortName}（{group.hits.length} 题）
                    </span>
                  </button>
                ))
              )}

              <button
                type="button"
                className="btn sm ai"
                disabled={searchMatches.length === 0}
                onClick={() => handleCopySearchReview(0, false)}
              >
                <SparklesIcon size={14} />
                <span>复制 AI 横向复盘</span>
              </button>

              {searchMatches.length >= 2 && (
                <button
                  type="button"
                  className="btn sm soft"
                  onClick={() => handleCopySearchReview(0, true)}
                >
                  生成规范对比表
                </button>
              )}
            </div>

            {totalBatches > 1 && (
              <div className="batchCopyRow" role="group" aria-label="分批复制检索结果">
                {Array.from({ length: totalBatches }, (_, idx) => {
                  const info = sliceReviewBatch(searchMatches, idx, 30)
                  return (
                    <button
                      key={idx}
                      type="button"
                      className="btn sm soft"
                      onClick={() => handleCopySearchReview(idx, false)}
                    >
                      第 {idx + 1} 批（{info.start}–{info.end}）
                    </button>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>

      {searchTokens.length === 0 ? (
        <div className="emptyState" style={{ marginTop: 14 }}>
          输入规范数字或考点词（如「防火间距」「高位消防水箱」「200mm」），可跨年份离线检索全科真题并一键组卷对比。
        </div>
      ) : searchMatches.length === 0 ? (
        <div className="emptyState" style={{ marginTop: 14 }}>
          当前筛选条件下未检索到匹配题目，可尝试减少关键词或切换「全部字段」。
        </div>
      ) : (
        <>
          <div className="bankList">
            {searchMatches.slice(0, visibleLimit).map((match) => {
              const q = match.question
              const expandKey = `${match.subjectCode}:${q.id}`
              const subjectStats = statsBySubject?.[match.subjectCode] ?? stats
              const st = subjectStats.get(q.canonicalId)
              const expanded = Boolean(searchExpandedIds[expandKey])
              const isStarred = Boolean(starredQuestions?.[String(q.canonicalId)]?.starred)
              return (
                <article key={expandKey} className="bankItem">
                  <div className="bankItemHead">
                    <div className="bankHeadLeft">
                      <span
                        className={`typeBadge ${q.type === 'multiple_choice' ? 'multi' : 'single'}`}
                      >
                        {q.type === 'multiple_choice' ? '多选' : '单选'}
                      </span>
                      {crossSubject && canCrossSearch && (
                        <span className="bankSubjectTag">{match.subjectShortName}</span>
                      )}
                      <span className="bankSource">{q.sourceLabel}</span>
                      <span className="searchMatchBadges">
                        {match.matchedFields.map((field) => (
                          <span key={field} className="searchFieldBadge">
                            命中{MATCH_FIELD_LABELS[field]}
                          </span>
                        ))}
                      </span>
                    </div>
                    {st && st.attemptCount > 0 && (
                      <span className="bankStatText">
                        作答 {st.attemptCount} 次 · 错 {st.wrongCount}
                      </span>
                    )}
                  </div>

                  <div className="bankStem">{renderHighlighted(q.stem)}</div>

                  {match.snippet && match.snippetField && (
                    <div className="searchSnippet">
                      <strong>{MATCH_FIELD_LABELS[match.snippetField]}：</strong>
                      {renderHighlighted(match.snippet)}
                    </div>
                  )}

                  <div className="searchCardActions">
                    <button
                      type="button"
                      className="btn sm soft"
                      aria-expanded={expanded}
                      onClick={() =>
                        setSearchExpandedIds((prev) => ({ ...prev, [expandKey]: !prev[expandKey] }))
                      }
                    >
                      <span>{expanded ? '收起解析' : '查看答案与解析'}</span>
                      <ChevronDownIcon size={14} className={expanded ? 'rotated' : undefined} />
                    </button>
                    {onToggleStar && (
                      <button
                        type="button"
                        className={`qActionBtn${isStarred ? ' starred' : ''}`}
                        aria-pressed={isStarred}
                        onClick={() => onToggleStar(q.canonicalId)}
                      >
                        <StarIcon size={12} filled={isStarred} />
                        <span>{isStarred ? '已收藏' : '收藏'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn sm ghost"
                      onClick={() =>
                        onStartRun({
                          subjectCode: match.subjectCode,
                          title: `检索单题 · ${q.sourceLabel}`,
                          subtitle: `${match.subjectShortName} · 1 题`,
                          scopeKind: 'search',
                          questionIds: [q.id],
                        })
                      }
                    >
                      <PlayIcon size={12} />
                      <span>单题开练</span>
                    </button>
                  </div>

                  {expanded && (
                    <div className="searchExpandPanel">
                      {q.notice && (
                        <div className="noticePanel searchNoticePanel">
                          <AlertTriangleIcon size={13} />
                          <span>
                            <strong>{q.notice.label}：</strong>
                            {q.notice.detail}
                          </span>
                        </div>
                      )}
                      {q.imagePaths && q.imagePaths.length > 0 && (
                        <div className="stemImages">
                          {q.imagePaths.map((src, idx) => (
                            <img
                              key={idx}
                              src={src}
                              alt={`题图 ${idx + 1}`}
                              className="stemImage"
                              loading="lazy"
                            />
                          ))}
                        </div>
                      )}
                      <div className="searchExpandOptions">
                        {q.options.map((opt) => (
                          <div key={opt.id} className="searchExpandOpt">
                            <div>
                              <b>{opt.id}.</b> {renderHighlighted(opt.text)}
                            </div>
                            {opt.imagePath && (
                              <img
                                src={opt.imagePath}
                                alt={`选项 ${opt.id} 配图`}
                                className="optImage"
                                loading="lazy"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                      <div className="searchExpandAns">
                        参考答案：
                        <b>{formatCorrectAnswer(q.correctOptionIds, q.acceptedAnswerSets)}</b>
                      </div>
                      {(q.explanation.trim() || (q.explanationImagePaths && q.explanationImagePaths.length > 0)) && (
                        <div className="searchExpandExp">
                          <ExplanationText
                            text={q.explanation.trim()}
                            highlightTokens={searchTokens}
                            imagePaths={q.explanationImagePaths}
                            imageAltTexts={q.explanationImageAltTexts}
                          />
                        </div>
                      )}
                      {match.noteText && (
                        <div className="bankNotePreview">
                          <EditNoteIcon size={13} className="bankNoteIcon" />
                          <span>{renderHighlighted(match.noteText)}</span>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              )
            })}
          </div>
          {searchMatches.length > visibleLimit && (
            <div className="loadMoreWrap">
              <button
                type="button"
                className="btn sm soft"
                onClick={() => setVisibleLimit((v) => v + 60)}
              >
                加载更多（还有 {searchMatches.length - visibleLimit} 题）
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
