import type { GradingStatus, QuestionType, RubricHitState } from './pack'

// Practice runs, drafts, settled items, and persisted progress records.
export type PracticeMode = 'exam' | 'study'
export type ResolvedTheme = 'light' | 'dark'
export type ThemeMode = ResolvedTheme | 'system'
export type FontScale = 'normal' | 'large' | 'xlarge'
export type ReviewStage = 'unseen' | 'wrong' | 'consolidating' | 'mastered'
export type RunScopeKind = 'annual' | 'kp' | 'wrong' | 'notes' | 'retest' | 'search' | 'mock' | 'adaptive' | 'all'
export type QuestionOutcome = 'correct' | 'omission' | 'wrong' | 'skipped'
export type MistakeReason =
  | 'concept_unclear'
  | 'concept_confused'
  | 'memory_error'
  | 'reasoning_error'
  | 'careless_reading'
  | 'source_unverified'
  | 'other'
export interface MistakeAnnotation {
  reasons: MistakeReason[]
  note: string
  updatedAt: number
}

export interface DraftItem {
  selected: string[]
  excluded: string[]
  /** Dedicated LWW version for selected/excluded; independent from note/text/flag edits. */
  selectionUpdatedAt?: number
  textAnswer?: string
  textAnswerUpdatedAt?: number
  rubricScores?: Record<string, RubricHitState>
  manualScoreOverride?: number
  gradingStatus?: GradingStatus
  selfGradedAt?: number
  aiComment?: string
  note: string
  noteUpdatedAt?: number
  mistakeAnnotation?: MistakeAnnotation
  revealed?: boolean
  revealedAt?: number
  flagged?: boolean
  /** Dedicated LWW version for flagged; independent from answer/note edits. */
  flaggedUpdatedAt?: number
  updatedAt: number
}

export interface ActiveRun {
  id: string
  /** Fresh identity reserved by explicit import in case an old abandonment arrives later. */
  backupRestoreAt?: number
  subjectCode: string
  title: string
  subtitle: string
  scopeKind: RunScopeKind
  paperYear?: string
  isFullPaper?: boolean
  shuffleQuestions?: boolean
  shuffleOptions?: boolean
  elapsedMs?: number
  timerLimitSec?: number
  mode: PracticeMode
  /** Timestamp of the latest mode switch; stale reveal/grade state older than this is discarded on merge. */
  modeChangedAt?: number
  questionIds: number[]
  currentIndex: number
  currentIndexUpdatedAt?: number
  drafts: Record<number, DraftItem>
  createdAt: number
  updatedAt: number
}

export interface SettledItem {
  questionId: number
  canonicalId: number
  questionType?: QuestionType
  selected: string[]
  correctOptionIds: string[]
  acceptedAnswerSets?: string[][]
  textAnswer?: string
  /** Other submissions for this question, kept out of grading and review prompts. */
  otherAnswers?: string[]
  gradingStatus?: GradingStatus
  rubricScores?: Record<string, RubricHitState>
  manualScoreOverride?: number
  selfGradedAt?: number
  aiComment?: string
  outcome: QuestionOutcome
  earnedScore: number
  maxScore: number
  note: string
  noteUpdatedAt: number
  reviewNote?: string
  reviewNoteUpdatedAt?: number
  mistakeAnnotation?: MistakeAnnotation
  flagged?: boolean
}

export interface SettledRun {
  id: string
  subjectCode: string
  title: string
  subtitle: string
  scopeKind: RunScopeKind
  paperYear?: string
  isFullPaper?: boolean
  shuffleQuestions?: boolean
  shuffleOptions?: boolean
  elapsedMs?: number
  timerLimitSec?: number
  mode: PracticeMode
  questionIds: number[]
  items: SettledItem[]
  totalScore: number
  maxScore: number
  correctCount: number
  omissionCount: number
  wrongCount: number
  skippedCount: number
  pendingCount?: number
  startedAt: number
  settledAt: number
  updatedAt: number
}

export interface QuestionNoteRecord {
  canonicalId: number
  text: string
  updatedAt: number
}

export interface StarredQuestionRecord {
  canonicalId: number
  starred: boolean
  updatedAt: number
}

export interface StarredTableRecord {
  tableId: string
  starred: boolean
  updatedAt: number
}

export interface SyncableProgress {
  schemaVersion: 1 | 2
  updatedAt: number
  activeRuns: Record<string, ActiveRun>
  settledRuns: Record<string, SettledRun>
  deletedRunIds: Record<string, number>
  /** Explicit archive-restoration timestamps used to outrank older deletion tombstones. */
  restoredRunIds?: Record<string, number>
  appliedCloudClears?: Record<string, true>
  questionNotes: Record<string, QuestionNoteRecord>
  starredQuestions?: Record<string, StarredQuestionRecord>
  starredTables?: Record<string, StarredTableRecord>
  promptTemplate?: {
    text: string
    updatedAt: number
  }
}
