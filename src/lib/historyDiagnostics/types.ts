import type { KnowledgePoint, MistakeReason } from '../../types'

export interface TrendPoint {
  runId: string
  title: string
  subjectCode: string
  settledAt: number
  score: number
  maxScore: number
  gradedMaxScore?: number
  pendingCount?: number
  pct: number
  isFullExam: boolean
  hasEstimatedScore?: boolean
}

export interface TypeBreakdown {
  singleTotal: number
  singleCorrect: number
  singleWrongOrSkipped?: number
  singlePct: number
  singleWrongPct?: number
  multiTotal: number
  multiCorrect: number
  multiOmission: number
  multiWrongOrSkipped: number
  multiCorrectPct: number
  multiOmissionPct: number
  multiWrongPct: number
  indefiniteTotal: number
  indefiniteCorrect: number
  indefiniteOmission: number
  indefiniteWrongOrSkipped: number
  indefiniteCorrectPct: number
  indefiniteOmissionPct: number
  indefiniteWrongPct: number
  subjectiveTotal: number
  subjectivePending: number
  subjectiveEarnedScore: number
  subjectiveMaxScore: number
  subjectiveScorePct: number
  subjectiveFullCount: number
  subjectivePartialCount: number
  subjectiveZeroCount: number
}

export interface WeakKpEntry {
  subjectCode: string
  subjectShortName: string
  kp: KnowledgePoint
  wrongCount: number
  attemptCount: number
  totalCount: number
  masteryPct: number
  wrongQuestionIds: number[]
}

export interface PartBreakdownEntry {
  subjectCode: string
  subjectShortName: string
  partLabel: string
  attemptedCount: number
  totalCount: number
  correctCount: number
  wrongCount: number
  masteryPct: number
  coveragePct: number
  wrongQuestionIds: number[]
}

export interface MistakeReasonSubjectBucket {
  subjectCode: string
  subjectShortName: string
  questionIds: number[]
}

export interface MistakeReasonBreakdownEntry {
  reason: MistakeReason
  label: string
  shortLabel: string
  questionCount: number
  pct: number
  subjects: MistakeReasonSubjectBucket[]
}

export interface MistakeReasonSummary {
  annotatedQuestionCount: number
  entries: MistakeReasonBreakdownEntry[]
}

export interface HistoryDiagnostics {
  trendPoints: TrendPoint[]
  hasFullExamTrend: boolean
  typeBreakdown: TypeBreakdown
  partBreakdown: PartBreakdownEntry[]
  weakKps: WeakKpEntry[]
  mistakeReasons: MistakeReasonSummary
  timedRunCount: number
  avgElapsedMs: number | null
  avgSecPerQuestion: number | null
}

export interface HistorySummaryRunPoint {
  id: string
  title: string
  pct: number | null
  passed: boolean
  pending: boolean
}

export interface HistorySummaryMetrics {
  count: number
  gradedRunCount: number
  pendingRunCount: number
  passedCount: number
  passRatePct: number | null
  totalAnswered: number
  correctItems: number
  omissionItems: number
  wrongItems: number
  pendingAnsweredItems: number
  correctRatePct: number | null
  avgQuestionsPerRun: number
  hasGradedScore: boolean
  avgPct: number
  recentRuns: HistorySummaryRunPoint[]
}
