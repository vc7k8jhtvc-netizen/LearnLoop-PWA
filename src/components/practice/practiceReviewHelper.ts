import { buildSettledReviewEntry, type ReviewEntry } from '../../lib/prompt'
import { getQuestionMaxScore, scoreQuestion, scoreSubjectiveQuestion } from '../../lib/scoring'
import { buildDisplayedOptions, type DisplayedOption } from '../../lib/shuffle'
import type { CanonicalQuestionStat, DraftItem, Question, QuestionOutcome, SettledItem, SettledRun } from '../../types'

export type PracticeReviewScope = 'single' | 'wrong' | 'wrong_or_flagged' | 'all' | 'subjective_grading'

export interface CollectPracticeReviewParams {
  scope: PracticeReviewScope
  currentQuestion: Question
  currentIndex: number
  isSettled: boolean
  currentDraft?: DraftItem
  currentSettledItem?: SettledItem
  settledRun?: SettledRun
  activeDrafts?: Readonly<Record<number, DraftItem>>
  questions?: readonly Question[]
  shuffleOptions: boolean
  displayedOptions: DisplayedOption[]
  currentSelected: string[]
  currentScore: {
    outcome: QuestionOutcome
    earnedScore: number
    maxScore: number
  } | null
  currentFlagged: boolean
  noteDraft: string
  stats: Map<number, CanonicalQuestionStat>
  qById: Map<number, Question>
}

/**
 * Collects formatted AI review entries and scope label for single-question,
 * subjective grading, or batch settled-run clipboard export.
 */
export function collectPracticeReviewEntries({
  scope,
  currentQuestion,
  currentIndex,
  isSettled,
  currentDraft,
  currentSettledItem,
  settledRun,
  activeDrafts,
  questions,
  shuffleOptions,
  displayedOptions,
  currentSelected,
  currentScore,
  currentFlagged,
  noteDraft,
  stats,
  qById,
}: CollectPracticeReviewParams): { entries: ReviewEntry[]; scopeLabel: string } {
  let entries: ReviewEntry[] = []
  let scopeLabel = ''

  if (scope === 'single') {
    if (isSettled && currentSettledItem) {
      entries = [
        buildSettledReviewEntry({
          index: currentIndex,
          question: currentQuestion,
          item: currentSettledItem,
          liveReviewNote: noteDraft,
          historyStat: stats.get(currentQuestion.canonicalId),
          ...(shuffleOptions && currentQuestion.type !== 'short_answer' ? { displayedOptions } : {}),
        }),
      ]
    } else {
      const score = currentScore ?? scoreQuestion(currentQuestion, currentSelected)
      entries = [
        {
          index: currentIndex,
          question: currentQuestion,
          selected: currentSelected,
          outcome: score.outcome,
          earnedScore: score.earnedScore,
          maxScore: score.maxScore,
          ...(currentDraft?.textAnswer !== undefined ? { textAnswer: currentDraft.textAnswer } : {}),
          ...(currentDraft?.gradingStatus !== undefined ? { gradingStatus: currentDraft.gradingStatus } : {}),
          ...(currentDraft?.rubricScores ? { rubricScores: currentDraft.rubricScores } : {}),
          ...(currentDraft?.manualScoreOverride !== undefined
            ? { manualScoreOverride: currentDraft.manualScoreOverride }
            : {}),
          ...(currentDraft?.aiComment ? { aiComment: currentDraft.aiComment } : {}),
          note: noteDraft,
          flagged: currentFlagged,
          historyStat: stats.get(currentQuestion.canonicalId),
          ...(shuffleOptions && currentQuestion.type !== 'short_answer' ? { displayedOptions } : {}),
        },
      ]
    }
    scopeLabel = `第 ${currentIndex + 1} 题单题复盘`
  } else if (scope === 'subjective_grading') {
    if (settledRun) {
      const pendingFirst = settledRun.items
        .map((item, idx) => ({ item, idx, q: qById.get(item.questionId) }))
        .filter((x): x is { item: SettledItem; idx: number; q: Question } =>
          Boolean(x.q && x.q.type === 'short_answer'),
        )
      const pendingOnly = pendingFirst.filter((x) => x.item.gradingStatus === 'pending')
      const chosen = pendingOnly.length > 0 ? pendingOnly : pendingFirst
      entries = chosen.map(({ item, idx, q }) =>
        buildSettledReviewEntry({
          index: idx,
          question: q,
          item,
          ...(item.questionId === currentQuestion.id ? { liveReviewNote: noteDraft } : {}),
          historyStat: stats.get(q.canonicalId),
        }),
      )
      scopeLabel = pendingOnly.length > 0 ? '待自评主观题（JSON判分）' : '本轮全部主观题（JSON判分）'
    } else if (questions && activeDrafts) {
      entries = questions
        .map((q, idx): ReviewEntry | null => {
          if (q.type !== 'short_answer') return null
          const d = activeDrafts[q.id]
          const subScore = scoreSubjectiveQuestion({
            rubric: q.rubric,
            maxScore: getQuestionMaxScore(q),
            rubricScores: d?.rubricScores,
            manualScoreOverride: d?.manualScoreOverride,
            gradingStatus: d?.gradingStatus ?? 'pending',
          })
          return {
            index: idx,
            question: q,
            selected: [],
            outcome: subScore.outcome,
            earnedScore: subScore.earnedScore,
            maxScore: subScore.maxScore,
            textAnswer: d?.textAnswer ?? '',
            gradingStatus: subScore.gradingStatus,
            ...(d?.rubricScores ? { rubricScores: d.rubricScores } : {}),
            ...(d?.manualScoreOverride !== undefined ? { manualScoreOverride: d.manualScoreOverride } : {}),
            note: q.id === currentQuestion.id ? noteDraft : (d?.note ?? ''),
            flagged: Boolean(d?.flagged),
            historyStat: stats.get(q.canonicalId),
          }
        })
        .filter((x): x is ReviewEntry => Boolean(x))
      scopeLabel = '主观题判分（JSON）'
    }
  } else if (settledRun) {
    const raw = settledRun.items
      .map((item, idx): ReviewEntry | null => {
        const q = qById.get(item.questionId)
        if (!q) return null
        return buildSettledReviewEntry({
          index: idx,
          question: q,
          item,
          ...(item.questionId === currentQuestion.id ? { liveReviewNote: noteDraft } : {}),
          historyStat: stats.get(q.canonicalId),
          ...(settledRun.shuffleOptions && q.type !== 'short_answer'
            ? { displayedOptions: buildDisplayedOptions(q.options, `${settledRun.id}:${q.id}`) }
            : {}),
        })
      })
      .filter((x): x is ReviewEntry => Boolean(x))

    if (scope === 'wrong') {
      entries = raw.filter((e) => e.outcome !== 'correct')
      scopeLabel = '错题与未全对题'
    } else if (scope === 'wrong_or_flagged') {
      entries = raw.filter((e) => e.outcome !== 'correct' || Boolean(e.flagged))
      scopeLabel = '错题与存疑题'
    } else {
      entries = raw
      scopeLabel = '本轮全部题目'
    }
  }

  return { entries, scopeLabel }
}
