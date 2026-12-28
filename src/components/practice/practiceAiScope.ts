import type { Question, SettledRun } from '../../types'

/**
 * The direct AI grading prompt and JSON import share this exact target scope.
 * Mixed settled runs only expose pending subjective questions; once none remain,
 * the whole subjective set may be explicitly regraded.
 */
export function selectPracticeAiGradingQuestions(params: {
  isSettled: boolean
  questions: readonly Question[]
  settledRun?: SettledRun
  answerTextByQid?: ReadonlyMap<number, string>
}): Question[] {
  const questionIdsWithAnswer = params.answerTextByQid
  const subjective = params.questions.filter(
    (question) =>
      question.type === 'short_answer' &&
      (!questionIdsWithAnswer || (questionIdsWithAnswer.get(question.id) ?? '').trim().length > 0),
  )
  if (!params.isSettled || !params.settledRun) return subjective
  const statusByQid = new Map(params.settledRun.items.map((item) => [item.questionId, item.gradingStatus]))
  const pending = subjective.filter((question) => statusByQid.get(question.id) === 'pending')
  return pending.length > 0 ? pending : subjective
}
