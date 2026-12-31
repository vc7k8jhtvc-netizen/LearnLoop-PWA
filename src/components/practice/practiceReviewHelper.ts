import { buildReviewPrompt, buildSettledReviewEntry, type ReviewEntry } from '../../lib/prompt'
import { AI_DEEPSEEK_GRADING_USER_TEMPLATE } from '../../lib/aiPrompts'
import { getQuestionMaxScore, scoreQuestion, scoreSubjectiveQuestion } from '../../lib/scoring'
import type { DisplayedOption } from '../../lib/shuffle'
import { selectPracticeAiGradingQuestions } from './practiceAiScope'
import type {
  CanonicalQuestionStat,
  CaseMaterial,
  DraftItem,
  KnowledgePoint,
  Question,
  QuestionOutcome,
  SettledItem,
  SettledRun,
} from '../../types'

export type PracticeReviewScope = 'single' | 'subjective_grading'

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
 * Collects formatted review entries and scope labels for direct AI prompt building.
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
          ...(currentDraft?.mistakeAnnotation ? { mistakeAnnotation: currentDraft.mistakeAnnotation } : {}),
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
      const answerTextByQid = new Map(settledRun.items.map((item) => [item.questionId, item.textAnswer ?? '']))
      const targetIds = new Set(
        selectPracticeAiGradingQuestions({
          isSettled,
          questions: questions ?? Array.from(qById.values()),
          settledRun,
          answerTextByQid,
        }).map((question) => question.id),
      )
      const chosen = settledRun.items
        .map((item, idx) => ({ item, idx, q: qById.get(item.questionId) }))
        .filter((x): x is { item: SettledItem; idx: number; q: Question } =>
          Boolean(x.q && x.q.type === 'short_answer' && targetIds.has(x.item.questionId)),
        )
      entries = chosen.map(({ item, idx, q }) =>
        buildSettledReviewEntry({
          index: idx,
          question: q,
          item,
          ...(item.questionId === currentQuestion.id ? { liveReviewNote: noteDraft } : {}),
          historyStat: stats.get(q.canonicalId),
        }),
      )
      const hasPendingTarget = chosen.some(({ item }) => item.gradingStatus === 'pending')
      scopeLabel = hasPendingTarget ? '待自评主观题（JSON判分）' : '本轮全部主观题（JSON判分）'
    } else if (questions && activeDrafts) {
      const draftFor = (q: Question): DraftItem | undefined => {
        const stored = activeDrafts[q.id]
        if (q.id !== currentQuestion.id) return stored
        if (!currentDraft) return stored
        return { ...(stored ?? {}), ...currentDraft }
      }
      const answerTextByQid = new Map<number, string>()
      for (const q of questions) {
        const effective = draftFor(q)
        answerTextByQid.set(q.id, effective?.textAnswer ?? '')
      }
      entries = questions
        .map((q, idx): ReviewEntry | null => {
          if (q.type !== 'short_answer') return null
          const textAnswer = answerTextByQid.get(q.id) ?? ''
          if (!textAnswer.trim()) return null
          const d = draftFor(q)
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
            textAnswer,
            gradingStatus: subScore.gradingStatus,
            ...(d?.rubricScores ? { rubricScores: d.rubricScores } : {}),
            ...(d?.manualScoreOverride !== undefined ? { manualScoreOverride: d.manualScoreOverride } : {}),
            ...(d?.aiComment ? { aiComment: d.aiComment } : {}),
            ...(d?.mistakeAnnotation ? { mistakeAnnotation: d.mistakeAnnotation } : {}),
            note: q.id === currentQuestion.id ? noteDraft : (d?.note ?? ''),
            flagged: Boolean(d?.flagged),
            historyStat: stats.get(q.canonicalId),
          }
        })
        .filter((x): x is ReviewEntry => Boolean(x))
      scopeLabel = '主观题判分（JSON）'
    }
  }

  return { entries, scopeLabel }
}

export interface BuildSubjectiveGradingPromptParams extends Omit<CollectPracticeReviewParams, 'scope'> {
  subjectName: string
  runTitle: string
  kpById: Map<number, KnowledgePoint>
  caseMaterials?: readonly CaseMaterial[]
  runId: string
}

/** Builds the direct AI subjective-grading prompt with runId/answerDigest binding. */
export function buildSubjectiveGradingPromptText({
  subjectName,
  runTitle,
  kpById,
  caseMaterials,
  runId,
  ...params
}: BuildSubjectiveGradingPromptParams): {
  prompt: string
  entryCount: number
  expectedQuestionIds: number[]
} | null {
  const { entries, scopeLabel } = collectPracticeReviewEntries({
    ...params,
    scope: 'subjective_grading',
  })
  if (entries.length === 0) return null
  const template = AI_DEEPSEEK_GRADING_USER_TEMPLATE
  return {
    prompt: buildReviewPrompt({
      subjectName,
      runTitle,
      entries,
      kpById,
      caseMaterials,
      template,
      scopeLabel,
      gradingRunId: runId,
    }),
    entryCount: entries.length,
    expectedQuestionIds: entries.map((entry) => entry.question.id),
  }
}
