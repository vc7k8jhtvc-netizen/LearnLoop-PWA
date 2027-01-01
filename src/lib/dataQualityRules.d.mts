import type { QuestionNoticeLevel } from '../types'

export declare const QUESTION_NOTICE_LEVELS: readonly QuestionNoticeLevel[]
export declare function isValidQuestionNoticeLevel(level: unknown): level is QuestionNoticeLevel
export declare function isBlockingQuestionNoticeLevel(level: unknown): boolean
export declare function getQuestionNoticeSemanticViolation(input: {
  level: unknown
  text: string
  hasAcceptedAnswerSets?: boolean
  isolated?: boolean
}): string | null
export declare const RUBRIC_MIN_TEXT_LENGTH: number
export declare function isValidRubricText(text: unknown): text is string
export declare function hasConsistentRubricKeywords(text: unknown, keywords: unknown): boolean
