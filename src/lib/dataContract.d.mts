import type { QuestionType } from '../types'

export declare function isSafeRelativeDataPath(file: unknown): file is string
export declare function isSafePackDataPath(file: unknown): file is string
export declare function isSafeDataImagePath(file: unknown): file is string
export declare const VALID_QUESTION_TYPES: ReadonlySet<QuestionType>
export declare function isValidQuestionType(type: unknown): type is QuestionType
export declare function isAnswerSetSizeValid(type: QuestionType, size: number): boolean
export declare function isValidHalfStepScore(value: unknown): value is number
