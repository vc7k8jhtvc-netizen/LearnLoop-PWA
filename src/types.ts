export type QuestionType = 'single_choice' | 'multiple_choice' | 'indefinite_choice' | 'short_answer'

export type GradingStatus = 'auto' | 'pending' | 'self' | 'ai_assisted'

export type RubricHitState = 0 | 0.5 | 1

export interface RubricItem {
  id: string
  text: string
  score: number
  keywords?: string[]
}

export interface CaseMaterial {
  id: string
  year: string
  caseNo: number
  kind: 'objective' | 'subjective'
  title: string
  content: string
  imagePaths?: string[]
  imageAltTexts?: string[]
}

export type MockExamPolicy = 'standard_80_20' | 'case_3_3' | 'other_safety_100'

export interface ExamConfig {
  fullScore: number
  durationSec: number
  paperSummary: string
  mockPolicy?: MockExamPolicy
}

export interface QuestionOption {
  id: string
  text: string
  imagePath?: string
  imageAltText?: string
}

export interface QuestionNotice {
  level: 'substantive_issue' | 'source_pending' | 'verification_pending' | (string & {})
  label: string
  detail: string
}

export interface QuestionLectureRef {
  kpId: number
  page: number
  sectionId?: string
  sectionTitle?: string
  matchType: 'verbatim' | 'topic'
}

export interface KnowledgePoint {
  id: number
  code: string
  title: string
  kind: 'section' | 'topic' | (string & {})
  group: string
  sourceTitle: string
  pageStart: number | null
  pageEnd: number | null
  chapter?: string
  outline?: string[]
}

export interface Question {
  id: number
  canonicalId: number
  sourceKey: string
  year: string
  /** Distinguishes multiple sittings in the same calendar year (e.g. 2022-10 / 2022-11). */
  paperKey?: string
  paperLabel?: string
  questionNo: number
  sourceLabel: string
  type: QuestionType
  caseId?: string
  maxScore?: number
  scoreSource?: 'official' | 'estimated'
  stem: string
  options: QuestionOption[]
  correctOptionIds: string[]
  acceptedAnswerSets?: string[][]
  referenceAnswer?: string
  rubric?: RubricItem[]
  explanation: string
  kpIds: number[]
  lectureRef?: QuestionLectureRef
  imagePaths?: string[]
  imageAltTexts?: string[]
  explanationImagePaths?: string[]
  explanationImageAltTexts?: string[]
  isolated?: boolean
  notice?: QuestionNotice
}

export interface SubjectInfo {
  code: string
  name: string
  shortName: string
  exam: string
}

export interface SubjectPack {
  schemaVersion: number
  exportedAt: string
  baseline: string
  subject: SubjectInfo
  years: string[]
  examConfig?: ExamConfig
  caseMaterials?: CaseMaterial[]
  knowledgePoints: KnowledgePoint[]
  questions: Question[]
}

export interface LectureTableCell {
  text: string
  rowSpan?: number
  colSpan?: number
  isHeader?: boolean
}

export interface LectureTableRow {
  cells: LectureTableCell[]
  isHeader?: boolean
}

export interface LectureTableData {
  caption?: string
  keyValue?: boolean
  rows: LectureTableRow[]
}

export interface LectureBlock {
  kind: 'heading' | 'text' | 'table' | 'example' | 'note'
  page: number
  text: string
  table?: LectureTableData
  linkedQuestionId?: number
}

export interface LectureSection {
  id: string
  title: string
  pageStart: number
  pageEnd: number
  blocks: LectureBlock[]
}

export interface LectureEntry {
  kpId: number
  code: string
  lessonNo: number
  title: string
  chapter: string
  pageStart: number
  pageEnd: number
  outline: string[]
  sections: LectureSection[]
}

export interface SubjectLecturePack {
  schemaVersion: 1
  subjectCode: string
  sourceTitle: string
  lectures: LectureEntry[]
}

export interface ManifestSubject extends SubjectInfo {
  file: string
  sha: string
  lectureFile?: string
  lectureSha?: string
  examConfig?: ExamConfig
  questionCount: number
  eligibleCount: number
  kpCount: number
  years: string[]
}

export interface PackManifest {
  schemaVersion: number
  updatedAt: string
  subjects: ManifestSubject[]
}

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
export type SyncVisualState = 'disconnected' | 'syncing' | 'offline_dirty' | 'offline' | 'error' | 'pending' | 'synced'

export interface DraftItem {
  selected: string[]
  excluded: string[]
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
  flagged?: boolean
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

export interface LocalSettings {
  githubOwner: string
  githubRepo: string
  githubBranch: string
  githubPath: string
  autoSyncOnSubmit: boolean
  defaultMode: PracticeMode
  theme?: ThemeMode
  fontScale?: FontScale
  lastSyncedAt?: number
  shuffleQuestions?: boolean
  shuffleOptions?: boolean
  autoAdvanceOnCorrect?: boolean
  instantCheckSingleChoice?: boolean
  disableCharacterShortcuts?: boolean
  lastSubjectCode?: string
  /** @deprecated Legacy local-only starred table list migrated into SyncableProgress.starredTables. */
  starredTableIds?: string[]
}

export interface SyncCredentials {
  githubToken: string
  syncPassphrase: string
}

export interface SyncTargetBinding {
  owner: string
  repo: string
  branch: string
  path: string
}

export interface PendingCloudClear {
  /** Record identities and versions observed at confirmation. Absent for legacy requests. */
  clearVersions?: Record<string, number>
  target: SyncTargetBinding
  operationId?: string
  includeNotes: boolean
  includeStarred: boolean
  requestedAt: number
  notesRequestedAt?: number
  starredRequestedAt?: number
}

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
