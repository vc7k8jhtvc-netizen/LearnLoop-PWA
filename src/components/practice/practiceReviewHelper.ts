import { buildSettledReviewEntry, type ReviewEntry } from '../../lib/prompt'
import { scoreQuestion } from '../../lib/scoring'
import { buildDisplayedOptions, type DisplayedOption } from '../../lib/shuffle'
import type {
  CanonicalQuestionStat,
  Question,
  QuestionOutcome,
  SettledItem,
  SettledRun,
} from '../../types'

export type PracticeReviewScope = 'single' | 'wrong' | 'wrong_or_flagged' | 'all'

export interface CollectPracticeReviewParams {
  scope: PracticeReviewScope
  currentQuestion: Question
  currentIndex: number
  isSettled: boolean
  currentSettledItem?: SettledItem
  settledRun?: SettledRun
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
 * Collects formatted AI review entries and scope label for single-question
 * or batch settled-run clipboard export.
 */
export function collectPracticeReviewEntries({
  scope,
  currentQuestion,
  currentIndex,
  isSettled,
  currentSettledItem,
  settledRun,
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
          ...(shuffleOptions ? { displayedOptions } : {}),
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
          note: noteDraft,
          flagged: currentFlagged,
          historyStat: stats.get(currentQuestion.canonicalId),
          ...(shuffleOptions ? { displayedOptions } : {}),
        },
      ]
    }
    scopeLabel = `第 ${currentIndex + 1} 题单题复盘`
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
          ...(settledRun.shuffleOptions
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
