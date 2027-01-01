import type { Question, SettledRun, SubjectPack } from '../types'

export function isEstimatedScoreQuestion(question: Pick<Question, 'scoreSource'> | undefined): boolean {
  return question?.scoreSource === 'estimated'
}

/** Detects whether any settled item in a run was graded against an estimated rubric allocation. */
export function runUsesEstimatedScore(
  run: Pick<SettledRun, 'items'>,
  pack: Pick<SubjectPack, 'questions'> | undefined,
): boolean {
  if (!pack) return false
  const byId = new Map(pack.questions.map((question) => [question.id, question]))
  const byCanonical = new Map(pack.questions.map((question) => [question.canonicalId, question]))
  return run.items.some((item) => {
    const question = byId.get(item.questionId) ?? byCanonical.get(item.canonicalId)
    return isEstimatedScoreQuestion(question)
  })
}
