import type { QuestionOutcome, ReviewStage } from './progress'

// Study statistics and adaptive review state.
export interface CanonicalQuestionStat {
  canonicalId: number
  attemptCount: number
  correctCount: number
  omissionCount: number
  wrongCount: number
  consecutiveCorrect: number
  reviewStage: ReviewStage
  nextReviewAt?: number
  isDueForReview: boolean
  latestOutcome?: QuestionOutcome
  latestSettledAt?: number
  hasWrong: boolean
  hasOmission: boolean
}

export type KnowledgePointAdaptiveStage = 'unseen' | 'weak' | 'due' | 'insufficient' | 'stable'
export type KnowledgePointMemoryStage = 'unseen' | 'relearning' | 'learning' | 'review' | 'maintenance'

export interface KnowledgePointAdaptiveStat {
  kpId: number
  questionCount: number
  attemptCount: number
  distinctAnswered: number
  wrongCount: number
  omissionCount: number
  currentWrongCount: number
  currentOmissionCount: number
  latestOutcome?: QuestionOutcome
  latestOutcomeByQuestion: Record<number, QuestionOutcome>
  latestAt?: number
  lastWrongAt?: number
  intervalDays: number
  nextReviewAt?: number
  isDue: boolean
  validationSteps: number
  status: KnowledgePointAdaptiveStage
  memoryStage: KnowledgePointMemoryStage
  coverageRatio: number
  answeredCanonicalIds: number[]
  validationQuestionIds: number[]
  lastValidationDay?: string
  lastSeenAtByQuestion: Record<number, number>
}
