import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { RefObject } from 'preact'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { buildDisplayedOptions, formatDisplayedAnswerIds } from '../../lib/shuffle'
import type { ActiveRun, Question } from '../../types'
import { FlagIcon, XIcon } from '../Icons'

type SummaryFilter = 'all' | 'unanswered' | 'flagged'

interface Props {
  open: boolean
  activeRun?: ActiveRun
  isSettled: boolean
  questions: Question[]
  missingQuestionCount?: number
  currentQuestionId?: number
  noteDraft: string
  answeredCount: number
  unansweredCount: number
  flaggedCount: number
  noteCount: number
  triggerEl: HTMLElement | null
  fallbackRestoreRef: RefObject<HTMLElement>
  onClose: () => void
  onEditQuestion: (index: number) => void
  onConfirmSubmit: () => void
}

export function SubmitSummaryModal({
  open,
  activeRun,
  isSettled,
  questions,
  missingQuestionCount = 0,
  currentQuestionId,
  noteDraft,
  answeredCount,
  unansweredCount,
  flaggedCount,
  noteCount,
  triggerEl,
  fallbackRestoreRef,
  onClose,
  onEditQuestion,
  onConfirmSubmit,
}: Props) {
  const summarySheetRef = useRef<HTMLDivElement | null>(null)
  const summaryCloseBtnRef = useRef<HTMLButtonElement | null>(null)
  const [summaryFilter, setSummaryFilter] = useState<SummaryFilter>('all')
  const isModalActive = open && Boolean(activeRun) && !isSettled

  useEffect(() => {
    if (!isModalActive) setSummaryFilter('all')
  }, [isModalActive])

  useFocusTrap({
    active: isModalActive,
    containerRef: summarySheetRef,
    initialFocusRef: summaryCloseBtnRef,
    triggerEl,
    fallbackRestoreRef,
    onEscape: onClose,
  })

  const summaryEntries = useMemo(() => {
    if (!isModalActive || !activeRun) return []
    return questions.map((question, index) => {
      const draft = activeRun.drafts[question.id]
      const selected = draft?.selected ?? []
      const note = question.id === currentQuestionId ? noteDraft : draft?.note ?? ''
      const displayed = buildDisplayedOptions(
        question.options,
        activeRun.shuffleOptions ? `${activeRun.id}:${question.id}` : undefined,
      )
      return {
        index,
        question,
        selected,
        note,
        flagged: Boolean(draft?.flagged),
        answerLabel: selected.length > 0 ? formatDisplayedAnswerIds(selected, displayed) : '',
      }
    })
  }, [isModalActive, activeRun, questions, currentQuestionId, noteDraft])

  const filteredEntries = useMemo(() => {
    if (summaryFilter === 'unanswered') return summaryEntries.filter((e) => !e.answerLabel)
    if (summaryFilter === 'flagged') return summaryEntries.filter((e) => e.flagged)
    return summaryEntries
  }, [summaryEntries, summaryFilter])

  if (!isModalActive) return null

  return (
    <div
      className="summaryBackdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        ref={summarySheetRef}
        className="summarySheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="practice-summary-title"
        aria-describedby="practice-summary-description"
      >
        <header className="summaryHead">
          <div className="summaryHeadTop">
            <div>
              <span className="summaryEyebrow">交卷前核对</span>
              <h2 id="practice-summary-title">确认本轮作答</h2>
            </div>
            <button
              ref={summaryCloseBtnRef}
              type="button"
              className="iconToolBtn sm"
              aria-label="关闭交卷摘要"
              onClick={onClose}
            >
              <XIcon size={16} />
            </button>
          </div>

          <p id="practice-summary-description" className="summaryIntro">
            {unansweredCount > 0
              ? `还有 ${unansweredCount} 题留空，交卷后将按跳过计分。请先核对题号、存疑题和笔记。`
              : '全部题目均已作答。交卷后将固定本轮成绩与作答（交卷后仍可继续补充笔记）。'}
          </p>

          {missingQuestionCount > 0 && (
            <div className="summaryMissingWarn" role="status">
              检测到当前题库缺少本轮中的 {missingQuestionCount}{' '}
              道历史题号，交卷时将自动排除缺失题目，实计总题数（{questions.length}{' '}
              题）与满分均以实际存在题目为准。
            </div>
          )}

          <div className="summaryStats" role="group" aria-label="本轮作答统计">
            <div className="summaryStat">
              <strong>{answeredCount}</strong>
              <span>已答 / {questions.length}</span>
            </div>
            <div className={`summaryStat${unansweredCount > 0 ? ' warn' : ''}`}>
              <strong>{unansweredCount}</strong>
              <span>留空</span>
            </div>
            <div className={`summaryStat${flaggedCount > 0 ? ' warn' : ''}`}>
              <strong>{flaggedCount}</strong>
              <span>存疑</span>
            </div>
            <div className="summaryStat notes">
              <strong>{noteCount}</strong>
              <span>有笔记</span>
            </div>
          </div>

          <div className="summaryFilterRow" role="group" aria-label="筛选核对题目">
            <div className="pillTabs">
              <button
                type="button"
                aria-pressed={summaryFilter === 'all'}
                className={`pillTab${summaryFilter === 'all' ? ' active' : ''}`}
                onClick={() => setSummaryFilter('all')}
              >
                全部 ({questions.length})
              </button>
              <button
                type="button"
                aria-pressed={summaryFilter === 'unanswered'}
                className={`pillTab${summaryFilter === 'unanswered' ? ' active' : ''}`}
                onClick={() => setSummaryFilter('unanswered')}
              >
                仅留空 ({unansweredCount})
              </button>
              <button
                type="button"
                aria-pressed={summaryFilter === 'flagged'}
                className={`pillTab${summaryFilter === 'flagged' ? ' active' : ''}`}
                onClick={() => setSummaryFilter('flagged')}
              >
                仅存疑 ({flaggedCount})
              </button>
            </div>
          </div>
        </header>

        <div className="summaryBody">
          {filteredEntries.length === 0 ? (
            <div className="emptyState">当前筛选条件下暂无题目</div>
          ) : (
            filteredEntries.map((entry) => {
              const compactStem = entry.question.stem.replace(/\s+/g, ' ').trim()
              return (
                <button
                  key={entry.question.id}
                  type="button"
                  className={`summaryItem${entry.answerLabel ? '' : ' unanswered'}`}
                  onClick={() => onEditQuestion(entry.index)}
                >
                  <span className="summaryItemNo">{entry.index + 1}</span>
                  <span className="summaryItemMain">
                    <span className="summaryItemTop">
                      <span className="summaryType">
                        {entry.question.type === 'multiple_choice' ? '多选' : '单选'}
                      </span>
                      <span className={`summaryStatus${entry.answerLabel ? ' answered' : ''}`}>
                        {entry.answerLabel ? '已答' : '留空'}
                      </span>
                      {entry.flagged && (
                        <span className="summaryFlagBadge">
                          <FlagIcon size={10} filled />
                          <span>存疑</span>
                        </span>
                      )}
                    </span>
                    <span className="summaryStem">
                      {compactStem.slice(0, 120)}
                      {compactStem.length > 120 ? '…' : ''}
                    </span>
                    <span className="summaryAnswer">
                      作答 <b>{entry.answerLabel || '未作答'}</b>
                    </span>
                    {entry.note.trim() && (
                      <span className="summaryNote">笔记：{entry.note}</span>
                    )}
                  </span>
                  <span className="summaryEditText">修改</span>
                </button>
              )
            })
          )}
        </div>

        <footer className="summaryFooter">
          <button
            type="button"
            className="btn soft summaryBackEdit"
            onClick={onClose}
          >
            返回修改
          </button>
          <button
            type="button"
            className="btn primary summarySubmit"
            disabled={questions.length === 0}
            onClick={onConfirmSubmit}
          >
            确认交卷
          </button>
        </footer>
      </section>
    </div>
  )
}
