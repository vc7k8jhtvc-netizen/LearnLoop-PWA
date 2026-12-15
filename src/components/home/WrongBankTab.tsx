import { useEffect, useMemo, useState } from 'preact/hooks'
import { resolveQuestionLectureLink } from '../../lib/lectureLink'
import { formatMistakeReasons, getMistakeReasonLabel, MISTAKE_REASON_OPTIONS } from '../../lib/mistakeAnnotations'
import { sliceReviewBatch } from '../../lib/prompt'
import { getQuestionTypeLabel } from '../../lib/scoring'
import type {
  CanonicalQuestionStat,
  MistakeAnnotation,
  MistakeReason,
  Question,
  QuestionNoteRecord,
  RunScopeKind,
  StarredQuestionRecord,
  SubjectPack,
} from '../../types'
import type { LectureOpenRequest } from '../LectureDrawer'
import {
  AlertTriangleIcon,
  BookOpenIcon,
  ChevronDownIcon,
  EditNoteIcon,
  PlayIcon,
  SparklesIcon,
  StarIcon,
} from '../Icons'
import '../../styles/shared-content.css'
import '../../styles/home-bank.css'

export type BankFilterMode =
  'current_wrong' | 'due_review' | 'all_wrong' | 'wrong_only' | 'omission_only' | 'with_notes' | 'starred'

type WrongSubFilterMode = Exclude<BankFilterMode, 'with_notes' | 'starred'>

function isWrongSubFilter(mode: BankFilterMode): mode is WrongSubFilterMode {
  return mode !== 'with_notes' && mode !== 'starred'
}

const WRONG_SUB_FILTER_LABELS: Record<WrongSubFilterMode, string> = {
  current_wrong: '待修错题',
  due_review: '到期二刷',
  all_wrong: '历史曾错',
  wrong_only: '仅答错',
  omission_only: '部分得分',
}

export interface BankFilterCounts {
  currentWrong: number
  dueReview: number
  allWrong: number
  wrongOnly: number
  omissionOnly: number
  withNotes: number
  starred: number
}

interface Props {
  pack: SubjectPack
  eligibleQuestions: Question[]
  stats: Map<number, CanonicalQuestionStat>
  questionNotes: Record<string, QuestionNoteRecord>
  mistakeAnnotations?: Map<number, MistakeAnnotation>
  starredQuestions?: Record<string, StarredQuestionRecord>
  bankFilter: BankFilterMode
  bankCounts: BankFilterCounts
  onChangeBankFilter: (filter: BankFilterMode) => void
  onToggleStar?: (canonicalId: number) => void
  onStartRun: (opts: {
    subjectCode?: string
    title: string
    subtitle: string
    scopeKind: RunScopeKind
    questionIds: number[]
  }) => void
  onOpenLecture?: (req: LectureOpenRequest) => void
  onCopyQuestionsForReview: (
    questions: readonly Question[],
    runTitle: string,
    scopeLabel: string,
    opts?: { batchIndex?: number; targetPack?: SubjectPack },
  ) => Promise<void>
}

export function WrongBankTab({
  pack,
  eligibleQuestions,
  stats,
  questionNotes,
  mistakeAnnotations,
  starredQuestions,
  bankFilter,
  bankCounts,
  onChangeBankFilter,
  onToggleStar,
  onStartRun,
  onOpenLecture,
  onCopyQuestionsForReview,
}: Props) {
  const [visibleLimit, setVisibleLimit] = useState(60)
  const [reasonFilter, setReasonFilter] = useState<MistakeReason | 'all'>('all')
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(false)
  const [lastWrongFilter, setLastWrongFilter] = useState<WrongSubFilterMode>(() =>
    isWrongSubFilter(bankFilter) ? bankFilter : 'current_wrong',
  )

  const kpById = useMemo(() => new Map(pack.knowledgePoints.map((kp) => [kp.id, kp])), [pack])

  useEffect(() => {
    setVisibleLimit(60)
    setReasonFilter('all')
  }, [bankFilter, pack.subject.code])

  useEffect(() => {
    setAdvancedFiltersOpen(false)
  }, [pack.subject.code])

  useEffect(() => {
    setVisibleLimit(60)
  }, [reasonFilter])

  useEffect(() => {
    if (isWrongSubFilter(bankFilter)) {
      setLastWrongFilter(bankFilter)
    }
  }, [bankFilter])

  const isWrongCategory = isWrongSubFilter(bankFilter)

  const baseBankQuestions = useMemo(() => {
    return eligibleQuestions.filter((q) => {
      const st = stats.get(q.canonicalId)
      const note = questionNotes[String(q.canonicalId)]?.text?.trim()
      const starred = Boolean(starredQuestions?.[String(q.canonicalId)]?.starred)
      switch (bankFilter) {
        case 'current_wrong':
          return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
        case 'due_review':
          return Boolean(
            st && (st.reviewStage === 'wrong' || (st.reviewStage === 'consolidating' && st.isDueForReview)),
          )
        case 'all_wrong':
          return Boolean(st && (st.hasWrong || st.hasOmission))
        case 'wrong_only':
          return Boolean(st && st.hasWrong)
        case 'omission_only':
          return Boolean(st && st.hasOmission)
        case 'with_notes':
          return Boolean(note)
        case 'starred':
          return starred
      }
    })
  }, [eligibleQuestions, stats, questionNotes, starredQuestions, bankFilter])

  const availableReasonCounts = useMemo(() => {
    if (!mistakeAnnotations || mistakeAnnotations.size === 0) return []
    const counts = new Map<MistakeReason, number>()
    for (const q of baseBankQuestions) {
      const ann = mistakeAnnotations.get(q.canonicalId)
      if (!ann || ann.reasons.length === 0) continue
      for (const r of ann.reasons) {
        counts.set(r, (counts.get(r) ?? 0) + 1)
      }
    }
    return MISTAKE_REASON_OPTIONS.map((opt) => ({
      ...opt,
      count: counts.get(opt.value) ?? 0,
    })).filter((item) => item.count > 0)
  }, [baseBankQuestions, mistakeAnnotations])

  const activeReasonFilter: MistakeReason | 'all' =
    reasonFilter !== 'all' && availableReasonCounts.some((item) => item.value === reasonFilter) ? reasonFilter : 'all'

  const hasAdvancedFilter = isWrongCategory && (bankFilter !== 'current_wrong' || activeReasonFilter !== 'all')
  const activeWrongSubFilterLabel = isWrongSubFilter(bankFilter) ? WRONG_SUB_FILTER_LABELS[bankFilter] : ''
  const advancedToggleLabel = advancedFiltersOpen
    ? '收起细分筛选'
    : hasAdvancedFilter
      ? `细分：${activeWrongSubFilterLabel}${activeReasonFilter !== 'all' ? ` · ${getMistakeReasonLabel(activeReasonFilter)}` : ''}`
      : '更多细分筛选'
  const bankQuestions = useMemo(() => {
    if (activeReasonFilter === 'all' || !mistakeAnnotations) return baseBankQuestions
    return baseBankQuestions.filter((q) => {
      const ann = mistakeAnnotations.get(q.canonicalId)
      return Boolean(ann && ann.reasons.includes(activeReasonFilter))
    })
  }, [baseBankQuestions, activeReasonFilter, mistakeAnnotations])

  function startBankPractice(limit?: number) {
    if (bankQuestions.length === 0) return
    const chosen = limit ? bankQuestions.slice(0, limit) : bankQuestions
    const labelMap: Record<BankFilterMode, string> = {
      current_wrong: '待修错题巩固',
      due_review: '到期二刷巩固',
      all_wrong: '历史错题回顾',
      wrong_only: '答错题专项',
      omission_only: '部分得分专项',
      with_notes: '笔记题回顾',
      starred: '收藏夹专项',
    }
    const reasonSuffix = activeReasonFilter !== 'all' ? ` · ${getMistakeReasonLabel(activeReasonFilter)}` : ''
    onStartRun({
      subjectCode: pack.subject.code,
      title: `${labelMap[bankFilter]}${reasonSuffix}${limit && bankQuestions.length > limit ? `（前 ${limit} 题）` : ''}`,
      subtitle: `${pack.subject.shortName} · 共 ${chosen.length} 题`,
      scopeKind: bankFilter === 'with_notes' ? 'notes' : 'wrong',
      questionIds: chosen.map((q) => q.id),
    })
  }

  async function handleCopyBankReview(batchIndex = 0) {
    const sliced = sliceReviewBatch(bankQuestions, batchIndex, 30)
    const runTitle =
      activeReasonFilter !== 'all' ? `错题与笔记集 · ${getMistakeReasonLabel(activeReasonFilter)}` : '错题与笔记集'
    await onCopyQuestionsForReview(bankQuestions, runTitle, sliced.scopeLabel, {
      batchIndex,
      targetPack: pack,
    })
  }

  const totalBatches = Math.max(1, Math.ceil(bankQuestions.length / 30))

  return (
    <section>
      <div className="sectionCard bankHeaderCard">
        <div className="pillTabs" role="group" aria-label="错题与笔记筛选">
          <button
            type="button"
            aria-pressed={isWrongCategory}
            className={`pillTab${isWrongCategory ? ' active' : ''}`}
            onClick={() => onChangeBankFilter(lastWrongFilter)}
          >
            错题本 ({bankCounts.allWrong})
          </button>
          <button
            type="button"
            aria-pressed={bankFilter === 'starred'}
            className={`pillTab${bankFilter === 'starred' ? ' active' : ''}`}
            onClick={() => onChangeBankFilter('starred')}
          >
            收藏夹 ({bankCounts.starred})
          </button>
          <button
            type="button"
            aria-pressed={bankFilter === 'with_notes'}
            className={`pillTab${bankFilter === 'with_notes' ? ' active' : ''}`}
            onClick={() => onChangeBankFilter('with_notes')}
          >
            笔记题 ({bankCounts.withNotes})
          </button>
        </div>

        {isWrongCategory && (
          <button
            type="button"
            className={`bankAdvancedToggle${advancedFiltersOpen ? ' open' : ''}${hasAdvancedFilter ? ' active' : ''}`}
            aria-expanded={advancedFiltersOpen}
            aria-controls="bank-advanced-filters"
            onClick={() => setAdvancedFiltersOpen((open) => !open)}
          >
            <span>{advancedToggleLabel}</span>
            <ChevronDownIcon size={14} className={advancedFiltersOpen ? 'rotated' : undefined} />
          </button>
        )}

        {isWrongCategory && (
          <div id="bank-advanced-filters" className="bankAdvancedFilters" hidden={!advancedFiltersOpen}>
            <div className="bankSubFilterRow" role="group" aria-label="错题细分筛选">
              {(
                [
                  ['current_wrong', `待修错题 (${bankCounts.currentWrong})`],
                  ['due_review', `到期二刷 (${bankCounts.dueReview})`],
                  ['all_wrong', `历史曾错 (${bankCounts.allWrong})`],
                  ['wrong_only', `仅答错 (${bankCounts.wrongOnly})`],
                  ['omission_only', `部分得分 (${bankCounts.omissionOnly})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={bankFilter === key}
                  className={`bankSubChip${bankFilter === key ? ' active' : ''}`}
                  onClick={() => onChangeBankFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {availableReasonCounts.length > 0 && (
              <div className="bankReasonFilterRow" role="group" aria-label="按错因筛选">
                <span className="bankReasonLabel">错因：</span>
                <button
                  type="button"
                  aria-pressed={activeReasonFilter === 'all'}
                  className={`bankSubChip${activeReasonFilter === 'all' ? ' active' : ''}`}
                  onClick={() => setReasonFilter('all')}
                >
                  全部
                </button>
                {availableReasonCounts.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={activeReasonFilter === item.value}
                    className={`bankSubChip reason${activeReasonFilter === item.value ? ' active' : ''}`}
                    onClick={() => setReasonFilter(item.value)}
                  >
                    {item.label} ({item.count})
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="settingsActions">
          <button
            type="button"
            className="btn sm primary"
            disabled={bankQuestions.length === 0}
            onClick={() => startBankPractice()}
          >
            <PlayIcon size={13} />
            <span>全部重练（{bankQuestions.length} 题）</span>
          </button>
          {bankQuestions.length > 10 && (
            <button type="button" className="btn sm soft" onClick={() => startBankPractice(10)}>
              先练 10 题
            </button>
          )}
          {bankQuestions.length > 20 && (
            <button type="button" className="btn sm soft" onClick={() => startBankPractice(20)}>
              先练 20 题
            </button>
          )}
          <button
            type="button"
            className="btn sm ai"
            disabled={bankQuestions.length === 0}
            onClick={() => handleCopyBankReview(0)}
          >
            <SparklesIcon size={14} />
            <span>{totalBatches > 1 ? '复制 AI 复盘（1–30）' : '复制 AI 复盘'}</span>
          </button>
        </div>

        {totalBatches > 1 && (
          <div className="batchCopyRow" role="group" aria-label="分批复制 AI 复盘">
            {Array.from({ length: totalBatches }, (_, idx) => {
              const info = sliceReviewBatch(bankQuestions, idx, 30)
              return (
                <button key={idx} type="button" className="btn sm soft" onClick={() => handleCopyBankReview(idx)}>
                  第 {idx + 1} 批（{info.start}–{info.end}）
                </button>
              )
            })}
          </div>
        )}
      </div>

      {bankQuestions.length === 0 ? (
        <div className="emptyState" style={{ marginTop: 14 }}>
          目前还没有符合条件的题目。去刷一组真题，你的错题、收藏与思考笔记会自动沉淀在这里！
        </div>
      ) : (
        <>
          <div className="bankList">
            {bankQuestions.slice(0, visibleLimit).map((q) => {
              const st = stats.get(q.canonicalId)
              const note = questionNotes[String(q.canonicalId)]?.text?.trim()
              const annotation = mistakeAnnotations?.get(q.canonicalId)
              const annotationReasonsLabel = annotation ? formatMistakeReasons(annotation.reasons) : ''
              const isStarred = Boolean(starredQuestions?.[String(q.canonicalId)]?.starred)
              const lectureLink = onOpenLecture ? resolveQuestionLectureLink(q, kpById) : null
              return (
                <article key={q.id} className="bankItem">
                  <div className="bankItemHead">
                    <div className="bankHeadLeft">
                      <span
                        className={`typeBadge ${
                          q.type === 'short_answer'
                            ? 'subjective'
                            : q.type === 'indefinite_choice'
                              ? 'indefinite'
                              : q.type === 'multiple_choice'
                                ? 'multi'
                                : 'single'
                        }`}
                      >
                        {getQuestionTypeLabel(q.type, true)}
                      </span>
                      <span className="bankSource">{q.sourceLabel}</span>
                      {st?.reviewStage === 'consolidating' && (
                        <span className="bankReviewStatusTag">{st.isDueForReview ? '到期二刷' : '巩固期'}</span>
                      )}
                      {st?.reviewStage === 'mastered' && (
                        <span className="bankReviewStatusTag mastered">
                          {q.type === 'short_answer' ? '连续达标' : '已连对掌握'}
                        </span>
                      )}
                    </div>
                    {st && (
                      <span className="bankStatText">
                        作答 {st.attemptCount} 次 · 错 {st.wrongCount}
                        {st.omissionCount > 0
                          ? ` · ${q.type === 'short_answer' ? '待提分' : '少选'} ${st.omissionCount}`
                          : ''}
                      </span>
                    )}
                  </div>
                  <div className="bankStem">{q.stem}</div>
                  {annotation && (annotationReasonsLabel || (bankFilter === 'with_notes' && annotation.note)) && (
                    <div className="bankMistakePreview">
                      <AlertTriangleIcon size={13} className="bankMistakeIcon" />
                      <div className="bankMistakeBody">
                        {annotationReasonsLabel && (
                          <strong className="bankMistakeReasons">{annotationReasonsLabel}</strong>
                        )}
                        {bankFilter === 'with_notes' && annotation.note && (
                          <span className="bankMistakeNote">{annotation.note}</span>
                        )}
                      </div>
                    </div>
                  )}
                  {note && bankFilter === 'with_notes' && (
                    <div className="bankNotePreview">
                      <EditNoteIcon size={13} className="bankNoteIcon" />
                      <span>{note}</span>
                    </div>
                  )}
                  <div className="bankCardFooter">
                    <div>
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
                    </div>
                    <div className="bankCardFooterActions">
                      {lectureLink && onOpenLecture && (
                        <button
                          type="button"
                          className="btn sm ghost kpLectureInlineBtn"
                          title={`查看关联讲义：${lectureLink.kp.title}`}
                          onClick={(e) =>
                            onOpenLecture({
                              subjectCode: pack.subject.code,
                              kpId: lectureLink.kp.id,
                              targetPage: lectureLink.page,
                              targetSectionId: lectureLink.sectionId,
                              highlightQuestionId: lectureLink.highlightQuestionId,
                              matchType: lectureLink.matchType,
                              triggerEl: e.currentTarget,
                            })
                          }
                        >
                          <BookOpenIcon size={12} />
                          <span>讲义 {lectureLink.pageLabel}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn sm ghost"
                        onClick={() =>
                          onStartRun({
                            subjectCode: pack.subject.code,
                            title: `单题重练 · ${q.sourceLabel}`,
                            subtitle: `${pack.subject.shortName} · 1 题`,
                            scopeKind: 'wrong',
                            questionIds: [q.id],
                          })
                        }
                      >
                        <PlayIcon size={12} />
                        <span>单题开练</span>
                      </button>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
          {bankQuestions.length > visibleLimit && (
            <div className="loadMoreWrap">
              <button type="button" className="btn sm soft" onClick={() => setVisibleLimit((v) => v + 60)}>
                加载更多（还有 {bankQuestions.length - visibleLimit} 题）
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
