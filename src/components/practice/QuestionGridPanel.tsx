import { memo } from 'preact/compat'
import { scoreQuestion } from '../../lib/scoring'
import type { ActiveRun, DraftItem, Question, SettledItem } from '../../types'

export type GridFilter = 'all' | 'wrong' | 'flagged' | 'notes'

export function hasQuestionGridNote(
  settledItem: SettledItem | undefined,
  draft: DraftItem | undefined,
  noteDraft: string,
  isCurrent: boolean,
) : boolean {
  const originalNote = settledItem?.note ?? (isCurrent ? noteDraft : draft?.note ?? '')
  const reviewNote = settledItem
    ? isCurrent
      ? noteDraft
      : settledItem.reviewNote ?? ''
    : ''
  return Boolean(originalNote.trim() || reviewNote.trim())
}
interface Props {
  questions: Question[]
  currentIndex: number
  currentQuestionId?: number
  noteDraft: string
  gridFilter: GridFilter
  activeRun?: ActiveRun
  settledByQid: Map<number, SettledItem>
  onSelectIndex: (idx: number) => void
}

export const QuestionGridPanel = memo(function QuestionGridPanel({
  questions,
  currentIndex,
  currentQuestionId,
  noteDraft,
  gridFilter,
  activeRun,
  settledByQid,
  onSelectIndex,
}: Props) {
  const buttons = questions
    .map((q, idx) => {
      const settledItem = settledByQid.get(q.id)
      const draft = activeRun?.drafts[q.id]
      const hasNote = hasQuestionGridNote(
        settledItem,
        draft,
        noteDraft,
        q.id === currentQuestionId,
      )
      const isFlagged = Boolean(settledItem?.flagged || draft?.flagged)

      if (gridFilter === 'wrong') {
        const out =
          settledItem?.outcome ??
          (draft?.revealed ? scoreQuestion(q, draft.selected).outcome : undefined)
        if (!out || out === 'correct') return null
      }
      if (gridFilter === 'flagged' && !isFlagged) return null
      if (gridFilter === 'notes' && !hasNote) return null

      let stateClass = ''
      if (settledItem) {
        stateClass = settledItem.outcome === 'skipped' ? '' : settledItem.outcome
      } else if (draft?.revealed && activeRun?.mode === 'study') {
        const res = scoreQuestion(q, draft.selected)
        stateClass = res.outcome === 'skipped' ? '' : res.outcome
      } else if (draft && draft.selected.length > 0) {
        stateClass = 'answered'
      }

      return (
        <button
          key={q.id}
          type="button"
          className={`qGridBtn ${stateClass}${idx === currentIndex ? ' current' : ''}${hasNote ? ' hasNote' : ''}${isFlagged ? ' flagged' : ''}`}
          aria-current={idx === currentIndex ? 'step' : undefined}
          aria-label={`跳到第 ${idx + 1} 题`}
          onClick={() => onSelectIndex(idx)}
        >
          {idx + 1}
        </button>
      )
    })
    .filter(Boolean)

  if (buttons.length === 0) {
    return <div className="emptyState">当前筛选条件下暂无题目</div>
  }
  return <div className="qGrid">{buttons}</div>
})
