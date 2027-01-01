// Question bank, lecture pack, and manifest data contracts.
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

export type QuestionNoticeLevel =
  | 'resolved_update'
  | 'historical_only'
  | 'source_pending'
  | 'verification_pending'
  | 'answer_disputed'
  | 'substantive_issue'

export interface QuestionNotice {
  level: QuestionNoticeLevel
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
  imagePaths?: string[]
  imageAltTexts?: string[]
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
