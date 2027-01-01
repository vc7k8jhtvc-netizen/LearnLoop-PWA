import { useCallback, useMemo, useRef, useState } from 'preact/hooks'
import { useReviewRefreshSchedule } from '../../hooks/useReviewRefreshClock'
import {
  buildKnowledgePointAdaptiveStats,
  findNextAdaptiveRefreshAt,
  selectAdaptiveReviewQuestions,
  type AdaptiveReviewSelection,
} from '../../lib/adaptive'
import { buildCanonicalMistakeAnnotations } from '../../lib/mistakeAnnotations'
import { getSettledRunAvailability } from '../../lib/settledRunAvailability'
import { buildYearSummaries } from '../../lib/stats'
import type {
  CanonicalQuestionStat,
  KnowledgePointAdaptiveStat,
  MistakeAnnotation,
  PracticeMode,
  RunScopeKind,
  SubjectPack,
  SyncableProgress,
} from '../../types'

const EMPTY_ADAPTIVE_REVIEW: AdaptiveReviewSelection = {
  questions: [],
  weakQuestionCount: 0,
  dueQuestionCount: 0,
  coverageQuestionCount: 0,
  maintenanceQuestionCount: 0,
  weakKpCount: 0,
  dueKpCount: 0,
  coverageKpCount: 0,
  insufficientData: true,
  shortfall: 0,
}

export interface HomeStartRunInput {
  subjectCode?: string
  title: string
  subtitle: string
  scopeKind: RunScopeKind
  mode?: PracticeMode
  questionIds: number[]
  paperYear?: string
  isFullPaper?: boolean
  timerLimitSec?: number
}

interface UseHomeDashboardOptions {
  currentSubjectCode: string
  pack: SubjectPack | null
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  onStartRun: (opts: HomeStartRunInput) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function useHomeDashboard({
  currentSubjectCode,
  pack,
  progress,
  stats,
  onStartRun,
  onNotify,
}: UseHomeDashboardOptions) {
  const [adaptiveRefreshTick, setAdaptiveRefreshTick] = useState(0)
  const refreshAdaptiveNow = useCallback(() => setAdaptiveRefreshTick((t) => t + 1), [])

  const activeRuns = useMemo(() => {
    return Object.values(progress.activeRuns)
      .filter((r) => r.subjectCode === currentSubjectCode)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [progress.activeRuns, currentSubjectCode])

  const pendingSettledRunEntries = useMemo(() => {
    return Object.values(progress.settledRuns)
      .filter((run) => run.subjectCode === currentSubjectCode)
      .map((run) => ({ run, pendingCount: getSettledRunAvailability(run, pack).pendingCount }))
      .filter((entry) => entry.pendingCount > 0)
      .sort((a, b) => b.run.settledAt - a.run.settledAt)
  }, [progress.settledRuns, currentSubjectCode, pack])

  const pendingSettledRuns = useMemo(
    () => pendingSettledRunEntries.map((entry) => entry.run),
    [pendingSettledRunEntries],
  )

  const pendingSubjectiveTotal = useMemo(
    () => pendingSettledRunEntries.reduce((sum, entry) => sum + entry.pendingCount, 0),
    [pendingSettledRunEntries],
  )

  const eligibleQuestions = useMemo(() => (pack ? pack.questions.filter((q) => !q.isolated) : []), [pack])

  const subjectOverview = useMemo(() => {
    let answered = 0
    let correctLatest = 0
    let wrongLatest = 0
    for (const q of eligibleQuestions) {
      const st = stats.get(q.canonicalId)
      if (st && st.attemptCount > 0) {
        answered += 1
        if (st.latestOutcome === 'correct') correctLatest += 1
        else if (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission') wrongLatest += 1
      }
    }
    const accuracy = answered > 0 ? Math.round((correctLatest / answered) * 100) : 0
    return {
      total: eligibleQuestions.length,
      answered,
      correctLatest,
      wrongLatest,
      accuracy,
      pct: eligibleQuestions.length > 0 ? Math.round((answered / eligibleQuestions.length) * 100) : 0,
    }
  }, [eligibleQuestions, stats])

  const { settledRuns } = progress
  const adaptiveNowRef = useRef<{ settledRuns: typeof settledRuns; tick: number; nowMs: number }>({
    settledRuns,
    tick: adaptiveRefreshTick,
    nowMs: Date.now(),
  })
  if (adaptiveNowRef.current.settledRuns !== settledRuns || adaptiveNowRef.current.tick !== adaptiveRefreshTick) {
    adaptiveNowRef.current = {
      settledRuns,
      tick: adaptiveRefreshTick,
      nowMs: Date.now(),
    }
  }
  const adaptiveNowMs = adaptiveNowRef.current.nowMs

  const adaptiveStats = useMemo(
    () =>
      pack
        ? buildKnowledgePointAdaptiveStats(pack, { settledRuns }, adaptiveNowMs)
        : new Map<number, KnowledgePointAdaptiveStat>(),
    [pack, settledRuns, adaptiveNowMs],
  )

  const adaptiveReview = useMemo(
    () =>
      pack
        ? selectAdaptiveReviewQuestions(pack, { settledRuns }, eligibleQuestions, {
            limit: 15,
            nowMs: adaptiveNowMs,
            stats: adaptiveStats,
          })
        : EMPTY_ADAPTIVE_REVIEW,
    [pack, settledRuns, eligibleQuestions, adaptiveStats, adaptiveNowMs],
  )

  const nextAdaptiveRefreshAt = useMemo(
    () => findNextAdaptiveRefreshAt(adaptiveStats, adaptiveNowMs),
    [adaptiveStats, adaptiveNowMs],
  )
  useReviewRefreshSchedule(nextAdaptiveRefreshAt, adaptiveNowMs, refreshAdaptiveNow)

  const yearSummaries = useMemo(
    () => (pack ? buildYearSummaries(pack, { settledRuns }, stats) : []),
    [pack, settledRuns, stats],
  )

  const bankCounts = useMemo(() => {
    let currentWrong = 0
    let dueReview = 0
    let allWrong = 0
    let wrongOnly = 0
    let omissionOnly = 0
    let withNotes = 0
    let starred = 0
    for (const q of eligibleQuestions) {
      const st = stats.get(q.canonicalId)
      const note = progress.questionNotes[String(q.canonicalId)]?.text?.trim()
      const isStarred = Boolean(progress.starredQuestions?.[String(q.canonicalId)]?.starred)
      if (st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission')) {
        currentWrong += 1
      }
      if (st && (st.reviewStage === 'wrong' || (st.reviewStage === 'consolidating' && st.isDueForReview))) {
        dueReview += 1
      }
      if (st && (st.hasWrong || st.hasOmission)) allWrong += 1
      if (st && st.hasWrong) wrongOnly += 1
      if (st && st.hasOmission) omissionOnly += 1
      if (note) withNotes += 1
      if (isStarred) starred += 1
    }
    return { currentWrong, dueReview, allWrong, wrongOnly, omissionOnly, withNotes, starred }
  }, [eligibleQuestions, stats, progress.questionNotes, progress.starredQuestions])

  const currentMistakeAnnotations = useMemo(
    () =>
      pack
        ? buildCanonicalMistakeAnnotations(pack, Object.values(progress.settledRuns))
        : new Map<number, MistakeAnnotation>(),
    [pack, progress.settledRuns],
  )

  function startAnnualPaper(
    paperKey: string,
    mode: 'all' | 'multi' | 'objective_cases' | 'subjective_cases' | 'unseen' | 'wrong' = 'all',
  ) {
    if (!pack) return
    const qs = eligibleQuestions.filter((q) => {
      if ((q.paperKey ?? q.year) !== paperKey) return false
      if (mode === 'multi') return q.type === 'multiple_choice'
      if (mode === 'objective_cases') return q.type === 'indefinite_choice'
      if (mode === 'subjective_cases') return q.type === 'short_answer'
      if (mode === 'unseen') {
        const st = stats.get(q.canonicalId)
        return !st || st.attemptCount === 0
      }
      if (mode === 'wrong') {
        const st = stats.get(q.canonicalId)
        return Boolean(st && (st.latestOutcome === 'wrong' || st.latestOutcome === 'omission'))
      }
      return true
    })
    if (qs.length === 0) {
      onNotify('该范围暂无可练习题目', 'error')
      return
    }
    const displayLabel = qs.find((q) => q.paperLabel?.trim())?.paperLabel?.trim() || paperKey
    const titlePrefix = displayLabel.endsWith('年') || /月$/.test(displayLabel) ? displayLabel : `${displayLabel}年`
    const titleMap = {
      all: `${titlePrefix}真题整卷`,
      multi: `${titlePrefix}真题 · 多选题`,
      objective_cases: `${titlePrefix}真题 · 客观案例`,
      subjective_cases: `${titlePrefix}真题 · 主观案例`,
      unseen: `${titlePrefix}真题 · 未做题`,
      wrong: `${titlePrefix}真题 · 错题`,
    }
    onStartRun({
      title: titleMap[mode],
      subtitle: `${pack.subject.shortName} · 共 ${qs.length} 题`,
      scopeKind: mode === 'wrong' ? 'wrong' : 'annual',
      paperYear: paperKey,
      isFullPaper: mode === 'all',
      questionIds: qs.map((q) => q.id),
    })
  }

  async function startMockExam(strategy: 'balanced' | 'weak_first') {
    if (!pack) return
    let buildMockExamQuestions: typeof import('../../lib/mockExamBuilder').buildMockExamQuestions
    try {
      ;({ buildMockExamQuestions } = await import('../../lib/mockExamBuilder'))
    } catch {
      onNotify('仿真模考模块加载失败，请联网重试或刷新页面', 'error')
      return
    }
    const policy = pack.examConfig?.mockPolicy
    const picked = buildMockExamQuestions(eligibleQuestions, stats, {
      strategy,
      policy,
      ...(pack.examConfig?.fullScore ? { fullScore: pack.examConfig.fullScore } : {}),
      seed: `${pack.subject.code}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
    })
    if (picked.length === 0) {
      onNotify('暂无足够题目组成仿真模考', 'error')
      return
    }
    const isCaseExam =
      policy === 'case_3_3' ||
      policy === 'other_safety_100' ||
      picked.some((q) => q.type === 'short_answer' || q.type === 'indefinite_choice')
    const strategyLabel = strategy === 'weak_first' ? '薄弱优先' : '均衡随机'
    let subtitle: string
    if (policy === 'other_safety_100') {
      const singleCount = picked.filter((q) => q.type === 'single_choice').length
      const objCaseIds = new Set(picked.filter((q) => q.type !== 'short_answer' && q.caseId).map((q) => q.caseId))
      const subjCaseIds = new Set(picked.filter((q) => q.type === 'short_answer' && q.caseId).map((q) => q.caseId))
      subtitle = `${pack.subject.shortName} · ${singleCount}单选+${objCaseIds.size}客观+${subjCaseIds.size}主观案例（${picked.length}小题）`
    } else if (isCaseExam) {
      const objCaseIds = new Set(picked.filter((q) => q.type !== 'short_answer' && q.caseId).map((q) => q.caseId))
      const subjCaseIds = new Set(picked.filter((q) => q.type === 'short_answer' && q.caseId).map((q) => q.caseId))
      subtitle = `${pack.subject.shortName} · ${objCaseIds.size}客观+${subjCaseIds.size}主观案例（${picked.length}小题）`
    } else {
      const singleCount = picked.filter((q) => q.type === 'single_choice').length
      const multiCount = picked.filter((q) => q.type === 'multiple_choice').length
      subtitle = `${pack.subject.shortName} · ${singleCount}单+${multiCount}多`
    }
    onStartRun({
      subjectCode: pack.subject.code,
      title: `跨年仿真模考 · ${strategyLabel}`,
      subtitle,
      scopeKind: 'mock',
      mode: 'exam',
      timerLimitSec: pack.examConfig?.durationSec ?? 9000,
      questionIds: picked.map((q) => q.id),
    })
  }

  function startAdaptiveReview() {
    const { questions, weakQuestionCount, dueQuestionCount } = adaptiveReview
    if (!pack || questions.length === 0) return
    onStartRun({
      title: `今日温故（${questions.length} 题）`,
      subtitle: `${pack.subject.shortName} · 待修复 ${weakQuestionCount} / 到期 ${dueQuestionCount}`,
      scopeKind: 'adaptive',
      questionIds: questions.map((q) => q.id),
    })
  }

  return {
    activeRuns,
    pendingSettledRuns,
    pendingSubjectiveTotal,
    eligibleQuestions,
    subjectOverview,
    adaptiveStats,
    adaptiveReview,
    yearSummaries,
    bankCounts,
    currentMistakeAnnotations,
    startAnnualPaper,
    startMockExam,
    startAdaptiveReview,
  }
}
