import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { resolveQuestionLectureLink } from '../../lib/lectureLink'
import { formatMistakeReasons, getMistakeReasonLabel, MISTAKE_REASON_OPTIONS } from '../../lib/mistakeAnnotations'
import { getQuestionTypeLabel } from '../../lib/scoring'
import type {
  CanonicalQuestionStat,
  CaseMaterial,
  MistakeAnnotation,
  MistakeReason,
  Question,
  QuestionNoteRecord,
  RunScopeKind,
  StarredQuestionRecord,
  SubjectPack,
} from '../../types'
import { ImageLightbox } from '../ImageLightbox'
import type { LectureOpenRequest } from '../LectureDrawer'
import { AlertTriangleIcon, BookOpenIcon, ChevronDownIcon, EditNoteIcon, PlayIcon, StarIcon } from '../Icons'
import { QuestionNoticeBadge } from '../QuestionNoticeBadge'
import { getBankTabState, setBankTabState } from './homeTabStateCache'
import { QuestionInlineDetail } from './QuestionInlineDetail'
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
}: Props) {
  const cached = getBankTabState(pack.subject.code)
  const [visibleLimit, setVisibleLimit] = useState(cached?.visibleLimit ?? 60)
  const [reasonFilter, setReasonFilter] = useState<MistakeReason | 'all'>(cached?.reasonFilter ?? 'all')
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(cached?.advancedFiltersOpen ?? false)
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>(cached?.expandedIds ?? {})
  const [zoomImage, setZoomImage] = useState<{ src: string; alt: string; triggerEl: HTMLElement | null } | null>(null)
  const [lastWrongFilter, setLastWrongFilter] = useState<WrongSubFilterMode>(() =>
    isWrongSubFilter(bankFilter) ? bankFilter : 'current_wrong',
  )
  const hydratedRef = useRef(true)
  const prevFilterRef = useRef(bankFilter)
  const prevSubjectRef = useRef(pack.subject.code)
  const restoredFilterRef = useRef<BankFilterMode | null>(null)
  const skipCacheWriteRef = useRef(false)

  const kpById = useMemo(() => new Map(pack.knowledgePoints.map((kp) => [kp.id, kp])), [pack])
  const caseById = useMemo(
    () => new Map<string, CaseMaterial>((pack.caseMaterials ?? []).map((cm) => [cm.id, cm])),
    [pack.caseMaterials],
  )

  useEffect(() => {
    if (prevSubjectRef.current !== pack.subject.code) {
      prevSubjectRef.current = pack.subject.code
      const nextCache = getBankTabState(pack.subject.code)
      const nextFilter = nextCache?.filter ?? 'current_wrong'
      prevFilterRef.current = bankFilter
      restoredFilterRef.current = nextFilter === bankFilter ? null : nextFilter
      skipCacheWriteRef.current = true
      setVisibleLimit(nextCache?.visibleLimit ?? 60)
      setReasonFilter(nextCache?.reasonFilter ?? 'all')
      setAdvancedFiltersOpen(nextCache?.advancedFiltersOpen ?? false)
      setExpandedIds(nextCache?.expandedIds ?? {})
      setZoomImage(null)
      if (nextFilter !== bankFilter) onChangeBankFilter(nextFilter)
      return
    }
    if (prevFilterRef.current !== bankFilter) {
      prevFilterRef.current = bankFilter
      if (restoredFilterRef.current === bankFilter) {
        restoredFilterRef.current = null
        return
      }
      restoredFilterRef.current = null
      if (hydratedRef.current) {
        setVisibleLimit(60)
        setReasonFilter('all')
        setZoomImage(null)
      }
    }
  }, [bankFilter, onChangeBankFilter, pack.subject.code])

  useEffect(() => {
    if (skipCacheWriteRef.current) {
      skipCacheWriteRef.current = false
      return
    }
    setBankTabState(pack.subject.code, {
      filter: bankFilter,
      reasonFilter,
      advancedFiltersOpen,
      visibleLimit,
      expandedIds,
    })
  }, [pack.subject.code, bankFilter, reasonFilter, advancedFiltersOpen, visibleLimit, expandedIds])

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
            错题本 ({bankCounts.currentWrong})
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
          <div className="bankQuickFilterBar">
            {bankCounts.dueReview > 0 && (
              <button
                type="button"
                aria-pressed={bankFilter === 'due_review'}
                className={`bankSubChip${bankFilter === 'due_review' ? ' active' : ''}`}
                onClick={() => onChangeBankFilter(bankFilter === 'due_review' ? 'current_wrong' : 'due_review')}
              >
                到期二刷 ({bankCounts.dueReview})
              </button>
            )}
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
          </div>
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
                  onClick={() => {
                    setReasonFilter('all')
                    setVisibleLimit(60)
                  }}
                >
                  全部
                </button>
                {availableReasonCounts.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={activeReasonFilter === item.value}
                    className={`bankSubChip reason${activeReasonFilter === item.value ? ' active' : ''}`}
                    onClick={() => {
                      setReasonFilter(item.value)
                      setVisibleLimit(60)
                    }}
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
        </div>
      </div>

      {bankQuestions.length === 0 ? (
        <div className="emptyState" style={{ marginTop: 14 }}>
          {bankFilter === 'current_wrong' && bankCounts.allWrong > 0
            ? `当前待修错题已清零！如需回顾，可展开「更多细分筛选」查看历史曾错（${bankCounts.allWrong} 题）。`
            : '目前还没有符合条件的题目。去刷一组真题，你的错题、收藏与思考笔记会自动沉淀在这里！'}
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
              const expandKey = String(q.id)
              const expanded = Boolean(expandedIds[expandKey])
              const caseMaterial = q.caseId ? caseById.get(q.caseId) : undefined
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
                      {q.notice && <QuestionNoticeBadge notice={q.notice} hint="展开解析查看详细说明" />}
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
                  {annotation && (annotationReasonsLabel || annotation.note) && (
                    <div className="bankMistakePreview">
                      <AlertTriangleIcon size={13} className="bankMistakeIcon" />
                      <div className="bankMistakeBody">
                        {annotationReasonsLabel && (
                          <strong className="bankMistakeReasons">{annotationReasonsLabel}</strong>
                        )}
                        {annotation.note && <span className="bankMistakeNote">{annotation.note}</span>}
                      </div>
                    </div>
                  )}
                  {note && !expanded && (
                    <div className="bankNotePreview">
                      <EditNoteIcon size={13} className="bankNoteIcon" />
                      <span>{note}</span>
                    </div>
                  )}
                  <div className="bankCardFooter">
                    <div className="bankCardFooterLeft">
                      <button
                        type="button"
                        className="btn sm soft"
                        aria-expanded={expanded}
                        onClick={() => setExpandedIds((prev) => ({ ...prev, [expandKey]: !prev[expandKey] }))}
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
                  {expanded && (
                    <QuestionInlineDetail
                      question={q}
                      subjectCode={pack.subject.code}
                      caseMaterial={caseMaterial}
                      lectureLink={lectureLink}
                      noteText={note}
                      onZoomImage={(imgSrc, alt, triggerEl) => setZoomImage({ src: imgSrc, alt, triggerEl })}
                      onOpenLecture={onOpenLecture}
                    />
                  )}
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
          {zoomImage && (
            <ImageLightbox
              src={zoomImage.src}
              alt={zoomImage.alt}
              triggerEl={zoomImage.triggerEl}
              onClose={() => setZoomImage(null)}
            />
          )}
        </>
      )}
    </section>
  )
}
