import { useEffect, useMemo, useState } from 'preact/hooks'
import { sliceReviewBatch } from '../../lib/prompt'
import type {
  CanonicalQuestionStat,
  Question,
  QuestionNoteRecord,
  RunScopeKind,
  StarredQuestionRecord,
  SubjectPack,
} from '../../types'
import { EditNoteIcon, PlayIcon, SparklesIcon, StarIcon } from '../Icons'

export type BankFilterMode =
  | 'current_wrong'
  | 'due_review'
  | 'all_wrong'
  | 'wrong_only'
  | 'omission_only'
  | 'with_notes'
  | 'starred'

type WrongSubFilterMode = Exclude<BankFilterMode, 'with_notes' | 'starred'>

function isWrongSubFilter(mode: BankFilterMode): mode is WrongSubFilterMode {
  return mode !== 'with_notes' && mode !== 'starred'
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
  starredQuestions,
  bankFilter,
  bankCounts,
  onChangeBankFilter,
  onToggleStar,
  onStartRun,
  onCopyQuestionsForReview,
}: Props) {
  const [visibleLimit, setVisibleLimit] = useState(60)
  const [lastWrongFilter, setLastWrongFilter] = useState<WrongSubFilterMode>(() =>
    isWrongSubFilter(bankFilter) ? bankFilter : 'current_wrong',
  )

  useEffect(() => {
    setVisibleLimit(60)
  }, [bankFilter, pack.subject.code])

  useEffect(() => {
    if (isWrongSubFilter(bankFilter)) {
      setLastWrongFilter(bankFilter)
    }
  }, [bankFilter])

  const isWrongCategory = isWrongSubFilter(bankFilter)

  const bankQuestions = useMemo(() => {
    return eligibleQuestions.filter((q) => {
      const st = stats.get(q.canonicalId)
      const note = questionNotes[String(q.canonicalId)]?.text?.trim()
      const starred = Boolean(starredQuestions?.[String(q.canonicalId)]?.starred)
      switch (bankFilter) {
        case 'current_wrong':
          return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
        case 'due_review':
          return Boolean(
            st &&
              (st.reviewStage === 'wrong' ||
                (st.reviewStage === 'consolidating' && st.isDueForReview)),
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

  function startBankPractice(limit?: number) {
    if (bankQuestions.length === 0) return
    const chosen = limit ? bankQuestions.slice(0, limit) : bankQuestions
    const labelMap: Record<BankFilterMode, string> = {
      current_wrong: '待修错题巩固',
      due_review: '到期二刷巩固',
      all_wrong: '历史错题回顾',
      wrong_only: '错选题专项',
      omission_only: '少选题专项',
      with_notes: '笔记题回顾',
      starred: '收藏夹专项',
    }
    onStartRun({
      subjectCode: pack.subject.code,
      title: `${labelMap[bankFilter]}${limit && bankQuestions.length > limit ? `（前 ${limit} 题）` : ''}`,
      subtitle: `${pack.subject.shortName} · 共 ${chosen.length} 题`,
      scopeKind: bankFilter === 'with_notes' ? 'notes' : 'wrong',
      questionIds: chosen.map((q) => q.id),
    })
  }

  async function handleCopyBankReview(batchIndex = 0) {
    const sliced = sliceReviewBatch(bankQuestions, batchIndex, 30)
    await onCopyQuestionsForReview(
      bankQuestions,
      '错题与笔记集',
      sliced.scopeLabel,
      { batchIndex, targetPack: pack },
    )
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
          <div className="bankSubFilterRow" role="group" aria-label="错题细分筛选">
            {(
              [
                ['current_wrong', `待修错题 (${bankCounts.currentWrong})`],
                ['due_review', `到期二刷 (${bankCounts.dueReview})`],
                ['all_wrong', `历史曾错 (${bankCounts.allWrong})`],
                ['wrong_only', `仅错选 (${bankCounts.wrongOnly})`],
                ['omission_only', `仅少选 (${bankCounts.omissionOnly})`],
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
            <button
              type="button"
              className="btn sm soft"
              onClick={() => startBankPractice(10)}
            >
              先练 10 题
            </button>
          )}
          {bankQuestions.length > 20 && (
            <button
              type="button"
              className="btn sm soft"
              onClick={() => startBankPractice(20)}
            >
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
                <button
                  key={idx}
                  type="button"
                  className="btn sm soft"
                  onClick={() => handleCopyBankReview(idx)}
                >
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
              const isStarred = Boolean(starredQuestions?.[String(q.canonicalId)]?.starred)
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
                      {st?.reviewStage === 'consolidating' && (
                        <span className="bankReviewStatusTag">
                          {st.isDueForReview ? '到期二刷' : '巩固期'}
                        </span>
                      )}
                      {st?.reviewStage === 'mastered' && (
                        <span className="bankReviewStatusTag mastered">已连对掌握</span>
                      )}
                    </div>
                    {st && (
                      <span className="bankStatText">
                        作答 {st.attemptCount} 次 · 错 {st.wrongCount}
                        {st.omissionCount > 0 ? ` · 少选 ${st.omissionCount}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="bankStem">{q.stem}</div>
                  {note && (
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
                </article>
              )
            })}
          </div>
          {bankQuestions.length > visibleLimit && (
            <div className="loadMoreWrap">
              <button
                type="button"
                className="btn sm soft"
                onClick={() => setVisibleLimit((v) => v + 60)}
              >
                加载更多（还有 {bankQuestions.length - visibleLimit} 题）
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
