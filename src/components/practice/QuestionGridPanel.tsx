import type { JSX } from 'preact'
import { memo } from 'preact/compat'
import {
  getQuestionMaxScore,
  isDraftAnswered,
  isSettledItemPending,
  isSubjectiveQuestion,
  scoreQuestion,
  scoreSubjectiveQuestion,
} from '../../lib/scoring'
import type { ActiveRun, CaseMaterial, DraftItem, Question, SettledItem } from '../../types'

export type GridFilter = 'all' | 'unanswered' | 'pending' | 'wrong' | 'flagged' | 'notes'

/** Only genuinely wrong or under-selected answers count as "错题"; blank/pending items stay separate. */
export function isWrongGridOutcome(outcome: string | undefined): boolean {
  return outcome === 'wrong' || outcome === 'omission'
}

export function hasQuestionGridNote(
  settledItem: SettledItem | undefined,
  draft: DraftItem | undefined,
  noteDraft: string,
  isCurrent: boolean,
): boolean {
  const originalNote = settledItem?.note ?? (isCurrent ? noteDraft : (draft?.note ?? ''))
  const reviewNote = settledItem ? (isCurrent ? noteDraft : (settledItem.reviewNote ?? '')) : ''
  return Boolean(originalNote.trim() || reviewNote.trim())
}

interface Props {
  questions: Question[]
  caseMaterialsById?: ReadonlyMap<string, CaseMaterial>
  currentIndex: number
  currentQuestionId?: number
  noteDraft: string
  gridFilter: GridFilter
  activeRun?: ActiveRun
  settledByQid: Map<number, SettledItem>
  onSelectIndex: (idx: number) => void
}

function resolveGridItemState(
  q: Question,
  settledItem: SettledItem | undefined,
  draft: DraftItem | undefined,
  activeRun: ActiveRun | undefined,
): { stateClass: string; outcome?: string; pending: boolean; answered: boolean } {
  if (settledItem) {
    if (isSettledItemPending(settledItem)) {
      return { stateClass: 'pending', outcome: 'skipped', pending: true, answered: true }
    }
    return {
      stateClass: settledItem.outcome === 'skipped' ? '' : settledItem.outcome,
      outcome: settledItem.outcome,
      pending: false,
      answered: settledItem.outcome !== 'skipped',
    }
  }
  if (draft?.revealed && activeRun?.mode === 'study') {
    if (isSubjectiveQuestion(q)) {
      if (draft.gradingStatus === 'self' || draft.gradingStatus === 'ai_assisted') {
        const res = scoreSubjectiveQuestion({
          rubric: q.rubric,
          maxScore: getQuestionMaxScore(q),
          rubricScores: draft.rubricScores,
          manualScoreOverride: draft.manualScoreOverride,
          gradingStatus: draft.gradingStatus,
        })
        return { stateClass: res.outcome, outcome: res.outcome, pending: false, answered: true }
      }
      return { stateClass: 'pending', outcome: 'skipped', pending: true, answered: isDraftAnswered(q, draft) }
    }
    const res = scoreQuestion(q, draft.selected)
    return {
      stateClass: res.outcome === 'skipped' ? '' : res.outcome,
      outcome: res.outcome,
      pending: false,
      answered: isDraftAnswered(q, draft),
    }
  }
  if (isDraftAnswered(q, draft)) {
    return { stateClass: 'answered', pending: false, answered: true }
  }
  return { stateClass: '', pending: false, answered: false }
}

export interface QuestionGridCounts {
  all: number
  wrong: number
  flagged: number
  notes: number
}

export interface ExtendedGridCounts extends QuestionGridCounts {
  unanswered: number
  pending: number
}

export function computeQuestionGridCounts({
  questions,
  currentQuestionId,
  noteDraft,
  activeRun,
  settledByQid,
}: {
  questions: readonly Question[]
  currentQuestionId?: number
  noteDraft: string
  activeRun?: ActiveRun
  settledByQid: ReadonlyMap<number, SettledItem>
}): QuestionGridCounts {
  let wrong = 0
  let flagged = 0
  let notes = 0
  for (const q of questions) {
    const settledItem = settledByQid.get(q.id)
    const draft = activeRun?.drafts[q.id]
    if (hasQuestionGridNote(settledItem, draft, noteDraft, q.id === currentQuestionId)) notes += 1
    if (settledItem?.flagged || draft?.flagged) flagged += 1
    const { outcome } = resolveGridItemState(q, settledItem, draft, activeRun)
    if (isWrongGridOutcome(outcome)) wrong += 1
  }
  return { all: questions.length, wrong, flagged, notes }
}

export function computeExtendedGridCounts(args: {
  questions: readonly Question[]
  currentQuestionId?: number
  noteDraft: string
  activeRun?: ActiveRun
  settledByQid: ReadonlyMap<number, SettledItem>
}): ExtendedGridCounts {
  let unanswered = 0
  let pending = 0
  let wrong = 0
  let flagged = 0
  let notes = 0
  for (const q of args.questions) {
    const settledItem = args.settledByQid.get(q.id)
    const draft = args.activeRun?.drafts[q.id]
    if (hasQuestionGridNote(settledItem, draft, args.noteDraft, q.id === args.currentQuestionId)) notes += 1
    if (settledItem?.flagged || draft?.flagged) flagged += 1
    const state = resolveGridItemState(q, settledItem, draft, args.activeRun)
    if (!state.answered) unanswered += 1
    if (state.pending) pending += 1
    if (isWrongGridOutcome(state.outcome)) wrong += 1
  }
  return { all: args.questions.length, unanswered, pending, wrong, flagged, notes }
}

export function computeFilteredQuestionIndices(args: {
  questions: readonly Question[]
  currentQuestionId?: number
  noteDraft: string
  gridFilter: GridFilter
  activeRun?: ActiveRun
  settledByQid: ReadonlyMap<number, SettledItem>
}): number[] {
  const result: number[] = []
  for (let idx = 0; idx < args.questions.length; idx += 1) {
    const q = args.questions[idx]
    if (args.gridFilter === 'all') {
      result.push(idx)
      continue
    }
    const settledItem = args.settledByQid.get(q.id)
    const draft = args.activeRun?.drafts[q.id]
    const hasNote = hasQuestionGridNote(settledItem, draft, args.noteDraft, q.id === args.currentQuestionId)
    const isFlagged = Boolean(settledItem?.flagged || draft?.flagged)
    const state = resolveGridItemState(q, settledItem, draft, args.activeRun)
    if (args.gridFilter === 'unanswered' && !state.answered) result.push(idx)
    else if (args.gridFilter === 'pending' && state.pending) result.push(idx)
    else if (args.gridFilter === 'wrong' && isWrongGridOutcome(state.outcome)) result.push(idx)
    else if (args.gridFilter === 'flagged' && isFlagged) result.push(idx)
    else if (args.gridFilter === 'notes' && hasNote) result.push(idx)
  }
  return result
}

export function resolveSteppedQuestionIndex(
  filteredIndices: readonly number[],
  currentIndex: number,
  direction: 'prev' | 'next',
): number | null {
  if (filteredIndices.length === 0) return null
  const pos = filteredIndices.indexOf(currentIndex)
  if (pos >= 0) {
    const nextPos = direction === 'next' ? pos + 1 : pos - 1
    return nextPos >= 0 && nextPos < filteredIndices.length ? filteredIndices[nextPos] : null
  }
  if (direction === 'next') {
    const found = filteredIndices.find((idx) => idx > currentIndex)
    return found ?? null
  }
  for (let i = filteredIndices.length - 1; i >= 0; i -= 1) {
    if (filteredIndices[i] < currentIndex) return filteredIndices[i]
  }
  return null
}

export const QuestionGridPanel = memo(function QuestionGridPanel({
  questions,
  caseMaterialsById,
  currentIndex,
  currentQuestionId,
  noteDraft,
  gridFilter,
  activeRun,
  settledByQid,
  onSelectIndex,
}: Props) {
  const hasCaseGroups = Boolean(
    caseMaterialsById && caseMaterialsById.size > 0 && questions.some((q) => Boolean(q.caseId)),
  )

  const entries = questions
    .map((q, idx) => {
      const settledItem = settledByQid.get(q.id)
      const draft = activeRun?.drafts[q.id]
      const hasNote = hasQuestionGridNote(settledItem, draft, noteDraft, q.id === currentQuestionId)
      const isFlagged = Boolean(settledItem?.flagged || draft?.flagged)
      const { stateClass, outcome, pending, answered } = resolveGridItemState(q, settledItem, draft, activeRun)

      if (gridFilter === 'unanswered' && answered) return null
      if (gridFilter === 'pending' && !pending) return null
      if (gridFilter === 'wrong') {
        if (!isWrongGridOutcome(outcome)) return null
      }
      if (gridFilter === 'flagged' && !isFlagged) return null
      if (gridFilter === 'notes' && !hasNote) return null

      const stateLabels: string[] = []
      if (pending) stateLabels.push('待自评')
      else stateLabels.push(answered ? '已答' : '未答')
      if (outcome === 'correct') stateLabels.push('正确')
      else if (outcome === 'wrong') stateLabels.push('错误')
      else if (outcome === 'omission') stateLabels.push('少选')
      if (isFlagged) stateLabels.push('存疑')
      if (hasNote) stateLabels.push('有笔记')
      const btn = (
        <button
          key={q.id}
          type="button"
          className={`qGridBtn ${stateClass}${idx === currentIndex ? ' current' : ''}${hasNote ? ' hasNote' : ''}${isFlagged ? ' flagged' : ''}`}
          aria-current={idx === currentIndex ? 'step' : undefined}
          aria-label={`第 ${idx + 1} 题，${stateLabels.join('，')}，点击跳转`}
          onClick={() => onSelectIndex(idx)}
        >
          {idx + 1}
        </button>
      )
      return { q, btn }
    })
    .filter((item): item is { q: Question; btn: JSX.Element } => Boolean(item))

  if (entries.length === 0) {
    return <div className="emptyState">当前筛选条件下暂无题目</div>
  }

  if (!hasCaseGroups) {
    return <div className="qGrid">{entries.map((e) => e.btn)}</div>
  }

  // Group contiguous runs sharing the same caseId for clean visual case dividers
  const groups: Array<{ key: string; caseId: string; title: string; kind?: string; buttons: JSX.Element[] }> = []
  for (const entry of entries) {
    const cid = entry.q.caseId ?? '__none__'
    const mat = entry.q.caseId ? caseMaterialsById?.get(entry.q.caseId) : undefined
    const label = mat ? `${mat.year} · ${mat.title}` : '独立题目'
    const kind = mat ? (mat.kind === 'subjective' ? '主观' : '客观') : undefined
    const last = groups[groups.length - 1]
    if (last && last.caseId === cid) {
      last.buttons.push(entry.btn)
    } else {
      groups.push({ key: `${cid}:${groups.length}`, caseId: cid, title: label, kind, buttons: [entry.btn] })
    }
  }

  return (
    <div className="qGridCaseGroups">
      {groups.map((grp) => (
        <div key={grp.key} className="qGridCaseGroup">
          <div className="qGridCaseHeader">
            {grp.kind && <span className={`qGridCaseKind ${grp.kind === '主观' ? 'subj' : 'obj'}`}>{grp.kind}</span>}
            <span className="qGridCaseTitle">{grp.title}</span>
          </div>
          <div className="qGrid">{grp.buttons}</div>
        </div>
      ))}
    </div>
  )
})
