import { useEffect, useMemo, useState } from 'preact/hooks'
import { formatCorrectAnswer } from '../../lib/scoring'
import {
  HOT_FIRE_SEARCH_KEYWORDS,
  searchQuestions,
  splitHighlightSegments,
  tokenizeSearchQuery,
  type SearchFieldScope,
  type SearchMatchedField,
  type SearchTypeFilter,
} from '../../lib/search'
import type {
  CanonicalQuestionStat,
  Question,
  QuestionNoteRecord,
  RunScopeKind,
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
  XIcon,
} from '../Icons'

const MATCH_FIELD_LABELS: Record<SearchMatchedField, string> = {
  stem: '题干',
  options: '选项',
  explanation: '解析',
  note: '笔记',
}

interface Props {
  pack: SubjectPack
  questionNotes: Record<string, QuestionNoteRecord>
  stats: Map<number, CanonicalQuestionStat>
  onStartRun: (opts: {
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
  }) => void
  onCopyQuestionsForReview: (
    questions: Question[],
    runTitle: string,
    scopeLabel: string,
  ) => Promise<void>
}

export function FullTextSearchTab({
  pack,
  questionNotes,
  stats,
  onStartRun,
  onCopyQuestionsForReview,
}: Props) {
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('')
  const [searchScope, setSearchScope] = useState<SearchFieldScope>('all')
  const [searchType, setSearchType] = useState<SearchTypeFilter>('all')
  const [searchYear, setSearchYear] = useState<string>('all')
  const [searchExpandedIds, setSearchExpandedIds] = useState<Record<number, boolean>>({})

  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedSearchQuery('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedSearchQuery(searchQuery), 160)
    return () => window.clearTimeout(timer)
  }, [searchQuery])

  const searchTokens = useMemo(
    () => tokenizeSearchQuery(debouncedSearchQuery),
    [debouncedSearchQuery],
  )

  const searchMatches = useMemo(() => {
    if (searchTokens.length === 0) return []
    return searchQuestions({
      questions: pack.questions,
      questionNotes,
      query: debouncedSearchQuery,
      scope: searchScope,
      typeFilter: searchType,
      yearFilter: searchYear,
    })
  }, [pack.questions, questionNotes, debouncedSearchQuery, searchScope, searchType, searchYear, searchTokens.length])

  function startSearchPractice(limit?: number) {
    if (searchMatches.length === 0) return
    const chosen = limit ? searchMatches.slice(0, limit) : searchMatches
    if (!limit && chosen.length > 150) {
      const ok = window.confirm(
        `当前检索命中 ${chosen.length} 题，直接全部组卷题量较大，是否确认开始？如需轻量练习可取消后选择「刷前 20 题」。`,
      )
      if (!ok) return
    }
    const activeQuery = debouncedSearchQuery.trim() || searchQuery.trim()
    const label = activeQuery.slice(0, 18)
    onStartRun({
      title: `检索「${label}」${limit && searchMatches.length > limit ? `（前 ${limit} 题）` : ''}`,
      subtitle: `${pack.subject.shortName} · 共 ${chosen.length} 题`,
      scopeKind: 'search',
      questionIds: chosen.map((m) => m.question.id),
    })
  }

  async function handleCopySearchReview() {
    const qs = searchMatches.map((m) => m.question)
    const activeQuery = debouncedSearchQuery.trim() || searchQuery.trim()
    await onCopyQuestionsForReview(
      qs,
      `关键词检索「${activeQuery}」`,
      qs.length > 30 ? `前 30 / ${qs.length} 题` : '全部命中题',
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

        <div className="searchHotChips" aria-label="常用规范关键词">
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
          {pack.years.map((yr) => (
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
          <div className="settingsActions">
            <button
              type="button"
              className="btn sm primary"
              disabled={searchMatches.length === 0}
              onClick={() => startSearchPractice()}
            >
              <PlayIcon size={13} />
              <span>组卷刷全部（{searchMatches.length} 题）</span>
            </button>
            {searchMatches.length > 20 && (
              <button
                type="button"
                className="btn sm soft"
                onClick={() => startSearchPractice(20)}
              >
                刷前 20 题
              </button>
            )}
            <button
              type="button"
              className="btn sm ai"
              disabled={searchMatches.length === 0}
              onClick={handleCopySearchReview}
            >
              <SparklesIcon size={14} />
              <span>复制 AI 横向复盘</span>
            </button>
          </div>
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
        <div className="bankList">
          {searchMatches.slice(0, 60).map((match) => {
            const q = match.question
            const st = stats.get(q.canonicalId)
            const expanded = Boolean(searchExpandedIds[q.id])
            return (
              <article key={q.id} className="bankItem">
                <div className="bankItemHead">
                  <div className="bankHeadLeft">
                    <span
                      className={`typeBadge ${q.type === 'multiple_choice' ? 'multi' : 'single'}`}
                    >
                      {q.type === 'multiple_choice' ? '多选' : '单选'}
                    </span>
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
                      setSearchExpandedIds((prev) => ({ ...prev, [q.id]: !prev[q.id] }))
                    }
                  >
                    <span>{expanded ? '收起解析' : '查看答案与解析'}</span>
                    <ChevronDownIcon size={14} className={expanded ? 'rotated' : undefined} />
                  </button>
                  <button
                    type="button"
                    className="btn sm ghost"
                    onClick={() =>
                      onStartRun({
                        title: `检索单题 · ${q.sourceLabel}`,
                        subtitle: `${pack.subject.shortName} · 1 题`,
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
                    {q.explanation.trim() && (
                      <div className="searchExpandExp">
                        <ExplanationText
                          text={q.explanation.trim()}
                          highlightTokens={searchTokens}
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
          {searchMatches.length > 60 && (
            <div className="emptyState">
              仅预览前 60 题，点击上方「组卷刷全部」可练习全部 {searchMatches.length} 题。
            </div>
          )}
        </div>
      )}
    </section>
  )
}
