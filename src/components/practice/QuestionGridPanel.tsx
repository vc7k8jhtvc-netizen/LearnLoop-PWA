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

export type GridFilter = 'all' | 'wrong' | 'flagged' | 'notes'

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
): { stateClass: string; outcome?: string; pending: boolean } {
  if (settledItem) {
    if (isSettledItemPending(settledItem)) {
      return { stateClass: 'pending', outcome: 'skipped', pending: true }
    }
    return {
      stateClass: settledItem.outcome === 'skipped' ? '' : settledItem.outcome,
      outcome: settledItem.outcome,
      pending: false,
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
        return { stateClass: res.outcome, outcome: res.outcome, pending: false }
      }
      return { stateClass: 'pending', outcome: 'skipped', pending: true }
    }
    const res = scoreQuestion(q, draft.selected)
    return {
      stateClass: res.outcome === 'skipped' ? '' : res.outcome,
      outcome: res.outcome,
      pending: false,
    }
  }
  if (isDraftAnswered(q, draft)) {
    return { stateClass: 'answered', pending: false }
  }
  return { stateClass: '', pending: false }
}

export interface QuestionGridCounts {
  all: number
  wrong: number
  flagged: number
  notes: number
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
    if (outcome && outcome !== 'correct') wrong += 1
  }
  return { all: questions.length, wrong, flagged, notes }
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
      const { stateClass, outcome, pending } = resolveGridItemState(q, settledItem, draft, activeRun)

      if (gridFilter === 'wrong') {
        if (!outcome || outcome === 'correct') return null
      }
      if (gridFilter === 'flagged' && !isFlagged) return null
      if (gridFilter === 'notes' && !hasNote) return null

      const btn = (
        <button
          key={q.id}
          type="button"
          className={`qGridBtn ${stateClass}${idx === currentIndex ? ' current' : ''}${hasNote ? ' hasNote' : ''}${isFlagged ? ' flagged' : ''}`}
          aria-current={idx === currentIndex ? 'step' : undefined}
          aria-label={`跳到第 ${idx + 1} 题${pending ? '（待自评）' : ''}`}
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
