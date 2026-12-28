import { describe, expect, it } from 'vitest'
import { buildKnowledgePointAdaptiveStats } from '../lib/adaptive'
import { buildHistoryDiagnostics } from '../lib/historyDiagnostics'
import { createEmptyProgress } from '../lib/merge'
import { buildMockExamQuestions } from '../lib/mockExamBuilder'
import {
  CONSOLIDATION_INTERVAL_MS,
  MIN_CONSOLIDATION_GAP_MS,
  buildSubjectStats,
  buildYearSummaries,
  findNextConsolidationDueAt,
  formatDurationClock,
  formatDurationHuman,
  selectSmartReviewQuestions,
} from '../lib/stats'
import type { Question, SettledItem, SettledRun, SubjectPack } from '../types'

function makeQuestion(id: number, year: string, type: 'single_choice' | 'multiple_choice', canonicalId = id): Question {
  return {
    id,
    canonicalId,
    sourceKey: `fire-technical|${year}|Q${id}`,
    year,
    questionNo: id,
    sourceLabel: `${year}年真题 第${id}题`,
    type,
    stem: `测试题干 ${id}`,
    options: [
      { id: 'A', text: '选项A' },
      { id: 'B', text: '选项B' },
    ],
    correctOptionIds: ['A'],
    explanation: '解析',
    kpIds: [],
  }
}

function makePack(): SubjectPack {
  return {
    schemaVersion: 1,
    exportedAt: '2026-11-29',
    baseline: 'test',
    subject: {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2026'],
    knowledgePoints: [],
    questions: [
      makeQuestion(1, '2026', 'single_choice'),
      makeQuestion(2, '2026', 'single_choice'),
      makeQuestion(3, '2026', 'multiple_choice'),
      makeQuestion(4, '2026', 'multiple_choice'),
    ],
  }
}

function makeSettledRun(partial: Partial<SettledRun> & { id: string }): SettledRun {
  return {
    subjectCode: 'fire_technical',
    title: '2026年真题整卷',
    subtitle: '技术实务',
    scopeKind: 'annual',
    mode: 'exam',
    questionIds: [1, 2, 3, 4],
    items: [],
    totalScore: 4,
    maxScore: 6,
    correctCount: 4,
    omissionCount: 0,
    wrongCount: 0,
    skippedCount: 0,
    startedAt: 100,
    settledAt: 200,
    updatedAt: 200,
    ...partial,
  }
}

describe('buildYearSummaries', () => {
  it('keeps subset runs like 仅多选 separate from full annual paper scores', () => {
    const pack = makePack()
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        multiOnly: makeSettledRun({
          id: 'multiOnly',
          title: '2026年真题 · 多选题',
          questionIds: [3, 4],
          totalScore: 4,
          maxScore: 4,
          settledAt: 500,
          updatedAt: 500,
        }),
      },
    }

    const stats = buildSubjectStats(pack, progress)
    const [summary] = buildYearSummaries(pack, progress, stats)

    expect(summary.latestFullRun).toBeUndefined()
    expect(summary.latestRun).toBeUndefined()
    expect(summary.latestSubsetRun).toBeDefined()
    expect(summary.latestSubsetRun?.label).toBe('多选')
    expect(summary.latestSubsetRun?.run.totalScore).toBe(4)
    expect(summary.latestSubsetRun?.run.maxScore).toBe(4)
  })

  it('tracks both latestFullRun and newer subset practice independently', () => {
    const pack = makePack()
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        fullPaper: makeSettledRun({
          id: 'fullPaper',
          title: '2026年真题整卷',
          questionIds: [1, 2, 3, 4],
          totalScore: 5,
          maxScore: 6,
          settledAt: 300,
          updatedAt: 300,
        }),
        wrongSubset: makeSettledRun({
          id: 'wrongSubset',
          title: '2026年真题 · 错题',
          scopeKind: 'wrong',
          questionIds: [1],
          totalScore: 1,
          maxScore: 1,
          settledAt: 600,
          updatedAt: 600,
        }),
      },
    }

    const stats = buildSubjectStats(pack, progress)
    const [summary] = buildYearSummaries(pack, progress, stats)

    expect(summary.latestFullRun?.id).toBe('fullPaper')
    expect(summary.latestFullRun?.totalScore).toBe(5)
    expect(summary.latestFullRun?.maxScore).toBe(6)
    expect(summary.latestSubsetRun?.label).toBe('错题')
    expect(summary.latestSubsetRun?.run.id).toBe('wrongSubset')
  })

  it('tracks 2-streak spaced consolidation, smart review ordering, 120-pt mock builder, and diagnostics', () => {
    const baseTime = 1_700_000_000_000
    const pack: SubjectPack = {
      ...makePack(),
      knowledgePoints: [
        {
          id: 10,
          code: 'kp10',
          title: '防火分区',
          kind: 'section',
          group: '第二篇',
          sourceTitle: '精讲',
          pageStart: 10,
          pageEnd: 15,
        },
        {
          id: 20,
          code: 'kp20',
          title: '防烟排烟',
          kind: 'section',
          group: '第三篇',
          sourceTitle: '精讲',
          pageStart: 80,
          pageEnd: 90,
        },
      ],
      questions: [
        { ...makeQuestion(1, '2026', 'single_choice'), kpIds: [10] },
        { ...makeQuestion(2, '2026', 'single_choice'), kpIds: [10] },
        { ...makeQuestion(3, '2026', 'multiple_choice'), kpIds: [20], correctOptionIds: ['A', 'B'] },
        { ...makeQuestion(4, '2026', 'multiple_choice'), kpIds: [20], correctOptionIds: ['A', 'B'] },
      ],
    }

    const progress = createEmptyProgress()
    // Q1: wrong twice -> remains 'wrong'
    // Q2: wrong at t=0, then correct once at t=1000 -> 'consolidating', due after 3 days
    // Q3: omission at t=0, correct at t=1000, then 2nd correct >= 1 day later -> 'mastered'
    // Q4: unseen
    const secondConfirmAt = baseTime + 1000 + MIN_CONSOLIDATION_GAP_MS
    progress.settledRuns = {
      r1: makeSettledRun({
        id: 'r1',
        elapsedMs: 120_000,
        questionIds: [1, 2, 3],
        items: [
          {
            questionId: 1,
            canonicalId: 1,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
          {
            questionId: 2,
            canonicalId: 2,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
          {
            questionId: 3,
            canonicalId: 3,
            selected: ['A'],
            correctOptionIds: ['A', 'B'],
            outcome: 'omission',
            earnedScore: 0.5,
            maxScore: 2,
            note: '',
            noteUpdatedAt: 0,
          },
        ],
        totalScore: 0.5,
        maxScore: 4,
        correctCount: 0,
        omissionCount: 1,
        wrongCount: 2,
        skippedCount: 0,
        startedAt: baseTime - 200_000,
        settledAt: baseTime,
        updatedAt: baseTime,
      }),
      r2: makeSettledRun({
        id: 'r2',
        scopeKind: 'mock',
        elapsedMs: 180_000,
        questionIds: [1, 2, 3],
        items: [
          {
            questionId: 1,
            canonicalId: 1,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
          {
            questionId: 2,
            canonicalId: 2,
            selected: ['A'],
            correctOptionIds: ['A'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
          {
            questionId: 3,
            canonicalId: 3,
            selected: ['A', 'B'],
            correctOptionIds: ['A', 'B'],
            outcome: 'correct',
            earnedScore: 2,
            maxScore: 2,
            note: '',
            noteUpdatedAt: 0,
          },
        ],
        totalScore: 3,
        maxScore: 4,
        correctCount: 2,
        omissionCount: 0,
        wrongCount: 1,
        skippedCount: 0,
        startedAt: baseTime + 500,
        settledAt: baseTime + 1000,
        updatedAt: baseTime + 1000,
      }),
      r3: makeSettledRun({
        id: 'r3',
        questionIds: [3],
        items: [
          {
            questionId: 3,
            canonicalId: 3,
            selected: ['A', 'B'],
            correctOptionIds: ['A', 'B'],
            outcome: 'correct',
            earnedScore: 2,
            maxScore: 2,
            note: '',
            noteUpdatedAt: 0,
          },
        ],
        totalScore: 2,
        maxScore: 2,
        correctCount: 1,
        omissionCount: 0,
        wrongCount: 0,
        skippedCount: 0,
        startedAt: secondConfirmAt - 500,
        settledAt: secondConfirmAt,
        updatedAt: secondConfirmAt,
      }),
    }

    const beforeDueStats = buildSubjectStats(pack, progress, secondConfirmAt)
    expect(beforeDueStats.get(1)?.reviewStage).toBe('wrong')
    expect(beforeDueStats.get(2)?.reviewStage).toBe('consolidating')
    expect(beforeDueStats.get(2)?.isDueForReview).toBe(false)
    expect(beforeDueStats.get(3)?.reviewStage).toBe('mastered')

    const afterDueStats = buildSubjectStats(pack, progress, baseTime + 1000 + CONSOLIDATION_INTERVAL_MS)
    expect(afterDueStats.get(2)?.isDueForReview).toBe(true)

    const smart = selectSmartReviewQuestions(pack.questions, afterDueStats)
    expect(smart.wrongCount).toBe(1)
    expect(smart.dueConsolidatingCount).toBe(1)
    expect(smart.questions.map((q) => q.id)).toEqual([1, 2])

    // Mock exam puts single choice before multiple choice & weak_first prioritizes Q1 over Q2 and unseen Q4 over mastered Q3
    const mockPriority = buildMockExamQuestions(pack.questions, afterDueStats, {
      strategy: 'weak_first',
      seed: 'mock-seed-1',
      singleCount: 1,
      multiCount: 1,
    })
    expect(mockPriority.map((q) => q.id)).toEqual([1, 4])

    const mockWeak = buildMockExamQuestions(pack.questions, afterDueStats, {
      strategy: 'weak_first',
      seed: 'mock-seed-1',
      singleCount: 2,
      multiCount: 2,
    })
    expect(mockWeak.slice(0, 2).map((q) => q.type)).toEqual(['single_choice', 'single_choice'])
    expect(mockWeak.slice(2, 4).map((q) => q.type)).toEqual(['multiple_choice', 'multiple_choice'])
    expect(new Set(mockWeak.slice(0, 2).map((q) => q.id))).toEqual(new Set([1, 2]))
    expect(new Set(mockWeak.slice(2, 4).map((q) => q.id))).toEqual(new Set([3, 4]))

    const diag = buildHistoryDiagnostics(Object.values(progress.settledRuns), { fire_technical: pack }, 'all')
    // A 3-question, 4-point mock run is a partial mock and must not enter full-paper trends.
    expect(diag.hasFullExamTrend).toBe(false)
    expect(diag.trendPoints).toHaveLength(0)
    expect(diag.timedRunCount).toBe(2)
    expect(diag.avgElapsedMs).toBe(150_000)
    expect(diag.weakKps[0]?.kp.id).toBe(10)
    expect(formatDurationClock(3_665_000)).toBe('1:01:05')
    expect(formatDurationHuman(95_000)).toBe('1分35秒')
    // Human duration now floors like the practice timer instead of rounding seconds up.
    expect(formatDurationHuman(95_999)).toBe('1分35秒')
    expect(formatDurationHuman(59_999)).toBe('59秒')
    expect(formatDurationClock(3_665_999)).toBe('1:01:05')
  })

  it('requires >= 1 day gap for 2nd consolidation confirmation (P1-09)', () => {
    const baseTime = 1_700_000_000_000
    const pack = makePack()
    const progress = createEmptyProgress()
    progress.settledRuns = {
      r1: makeSettledRun({
        id: 'r1',
        questionIds: [1],
        items: [
          {
            questionId: 1,
            canonicalId: 1,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
        ],
        settledAt: baseTime,
        updatedAt: baseTime,
      }),
      r2: makeSettledRun({
        id: 'r2',
        questionIds: [1],
        items: [
          {
            questionId: 1,
            canonicalId: 1,
            selected: ['A'],
            correctOptionIds: ['A'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
        ],
        settledAt: baseTime + 60_000,
        updatedAt: baseTime + 60_000,
      }),
      // 2 minutes later: must NOT advance consecutiveCorrect to 2
      r3: makeSettledRun({
        id: 'r3',
        questionIds: [1],
        items: [
          {
            questionId: 1,
            canonicalId: 1,
            selected: ['A'],
            correctOptionIds: ['A'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
        ],
        settledAt: baseTime + 180_000,
        updatedAt: baseTime + 180_000,
      }),
    }

    const sameDayStats = buildSubjectStats(pack, progress, baseTime + 200_000)
    const neverWrong = buildSubjectStats(
      pack,
      { ...progress, settledRuns: { r2: progress.settledRuns.r2, r3: progress.settledRuns.r3 } },
      baseTime + 200_000,
    )
    expect(neverWrong.get(1)).toMatchObject({ consecutiveCorrect: 1, reviewStage: 'consolidating' })
    expect(sameDayStats.get(1)?.consecutiveCorrect).toBe(1)
    expect(sameDayStats.get(1)?.reviewStage).toBe('consolidating')

    // >= 1 day after first correct confirmation -> mastered
    progress.settledRuns.r4 = makeSettledRun({
      id: 'r4',
      questionIds: [1],
      items: [
        {
          questionId: 1,
          canonicalId: 1,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      settledAt: baseTime + 60_000 + MIN_CONSOLIDATION_GAP_MS,
      updatedAt: baseTime + 60_000 + MIN_CONSOLIDATION_GAP_MS,
    })

    const nextDayStats = buildSubjectStats(pack, progress, baseTime + 60_000 + MIN_CONSOLIDATION_GAP_MS)
    expect(nextDayStats.get(1)?.consecutiveCorrect).toBe(2)
    expect(nextDayStats.get(1)?.reviewStage).toBe('mastered')
  })

  it('deduplicates mock exam questions by canonicalId (P1-10)', () => {
    const dupPool: Question[] = [
      makeQuestion(1, '2025', 'single_choice', 100),
      makeQuestion(2, '2026', 'single_choice', 100),
      makeQuestion(3, '2026', 'single_choice', 101),
    ]
    const picked = buildMockExamQuestions(dupPool, new Map(), {
      strategy: 'balanced',
      seed: 'dedup-seed',
      singleCount: 5,
      multiCount: 0,
    })
    expect(picked).toHaveLength(2)
    expect(new Set(picked.map((q) => q.canonicalId)).size).toBe(2)
  })

  it('counts only answered items in avgSecPerQuestion and caps multiCorrectPct + multiOmissionPct at 100 (P2-5, P3)', () => {
    const pack = makePack()
    const multiItems: SettledItem[] = []
    // 101 correct + 99 omission out of 200 -> 50.5% (51) + 49.5% (50) would round to 101% without cap
    for (let i = 0; i < 101; i++) {
      multiItems.push({
        questionId: 3,
        canonicalId: 3,
        selected: ['A', 'B'],
        correctOptionIds: ['A', 'B'],
        outcome: 'correct',
        earnedScore: 2,
        maxScore: 2,
        note: '',
        noteUpdatedAt: 0,
      })
    }
    for (let i = 0; i < 99; i++) {
      multiItems.push({
        questionId: 4,
        canonicalId: 4,
        selected: ['A'],
        correctOptionIds: ['A', 'B'],
        outcome: 'omission',
        earnedScore: 0.5,
        maxScore: 2,
        note: '',
        noteUpdatedAt: 0,
      })
    }
    // Plus 200 skipped items that must NOT dilute avgSecPerQuestion
    for (let i = 0; i < 200; i++) {
      multiItems.push({
        questionId: 1,
        canonicalId: 1,
        selected: [],
        correctOptionIds: ['A'],
        outcome: 'skipped',
        earnedScore: 0,
        maxScore: 1,
        note: '',
        noteUpdatedAt: 0,
      })
    }

    const r = makeSettledRun({
      id: 'diag-run',
      elapsedMs: 400_000, // 400s across 200 answered items = 2.0s/q (NOT 1.0s/q across 400 total items)
      items: multiItems,
      settledAt: 1000,
    })

    const diag = buildHistoryDiagnostics([r], { fire_technical: pack }, 'all')
    expect(diag.avgSecPerQuestion).toBe(2)
    expect(diag.typeBreakdown.multiCorrectPct + diag.typeBreakdown.multiOmissionPct).toBeLessThanOrEqual(100)
    expect(
      diag.typeBreakdown.multiCorrectPct + diag.typeBreakdown.multiOmissionPct + diag.typeBreakdown.multiWrongPct,
    ).toBe(100)
    // Skipped single-choice items still count toward the type total and wrong/skipped bucket.
    expect(diag.typeBreakdown).toMatchObject({
      singleTotal: 200,
      singleCorrect: 0,
      singleWrongOrSkipped: 200,
      singlePct: 0,
      singleWrongPct: 100,
      multiTotal: 200,
      multiCorrect: 101,
      multiOmission: 99,
      multiWrongOrSkipped: 0,
    })
  })

  it('includes skipped objective items in type totals while excluding them from timing averages', () => {
    const pack = makePack()
    const skipped = (questionId: number, type?: 'multiple_choice' | 'indefinite_choice'): SettledItem => ({
      questionId,
      canonicalId: questionId,
      ...(type === 'indefinite_choice'
        ? { questionType: 'indefinite_choice' as const }
        : type === 'multiple_choice'
          ? { questionType: 'multiple_choice' as const }
          : {}),
      selected: [],
      correctOptionIds: questionId === 3 ? ['A', 'B'] : ['A'],
      outcome: 'skipped',
      earnedScore: 0,
      maxScore: questionId === 3 ? 2 : 1,
      note: '',
      noteUpdatedAt: 0,
    })
    const answeredWrongMulti: SettledItem = {
      questionId: 3,
      canonicalId: 3,
      questionType: 'multiple_choice',
      selected: ['B'],
      correctOptionIds: ['A', 'B'],
      outcome: 'wrong',
      earnedScore: 0,
      maxScore: 2,
      note: '',
      noteUpdatedAt: 0,
    }
    const run = makeSettledRun({
      id: 'skipped-run',
      elapsedMs: 60_000,
      // One answered multi-choice item + skipped single/multi/indefinite items.
      items: [answeredWrongMulti, skipped(1), skipped(2, 'multiple_choice'), skipped(4, 'indefinite_choice')],
      settledAt: 1000,
    })
    const diag = buildHistoryDiagnostics([run], { fire_technical: pack }, 'all')
    expect(diag.typeBreakdown).toMatchObject({
      singleTotal: 1,
      singleCorrect: 0,
      singleWrongOrSkipped: 1,
      singlePct: 0,
      singleWrongPct: 100,
      multiTotal: 2,
      multiCorrect: 0,
      multiOmission: 0,
      multiWrongOrSkipped: 2,
      multiCorrectPct: 0,
      multiOmissionPct: 0,
      multiWrongPct: 100,
      indefiniteTotal: 1,
      indefiniteCorrect: 0,
      indefiniteOmission: 0,
      indefiniteWrongOrSkipped: 1,
      indefiniteCorrectPct: 0,
      indefiniteOmissionPct: 0,
      indefiniteWrongPct: 100,
    })
    // Only the one selected item counts as answered: 60s / 1 = 60.0s per question.
    expect(diag.avgSecPerQuestion).toBe(60)
  })

  it('keeps all type breakdown counters and percentages at zero when no objective items exist', () => {
    const pack = makePack()
    const pendingSubjective: SettledItem = {
      questionId: 3,
      canonicalId: 3,
      questionType: 'short_answer',
      selected: [],
      correctOptionIds: [],
      gradingStatus: 'pending',
      textAnswer: '',
      outcome: 'skipped',
      earnedScore: 0,
      maxScore: 4,
      note: '',
      noteUpdatedAt: 0,
    }
    const run = makeSettledRun({
      id: 'zero-objective',
      elapsedMs: 30_000,
      items: [pendingSubjective],
      settledAt: 1000,
    })
    const diag = buildHistoryDiagnostics([run], { fire_technical: pack }, 'all')
    expect(diag.typeBreakdown).toMatchObject({
      singleTotal: 0,
      singleCorrect: 0,
      singleWrongOrSkipped: 0,
      singlePct: 0,
      singleWrongPct: 0,
      multiTotal: 0,
      multiCorrect: 0,
      multiOmission: 0,
      multiWrongOrSkipped: 0,
      multiCorrectPct: 0,
      multiOmissionPct: 0,
      multiWrongPct: 0,
      indefiniteTotal: 0,
      indefiniteCorrect: 0,
      indefiniteOmission: 0,
      indefiniteWrongOrSkipped: 0,
      indefiniteCorrectPct: 0,
      indefiniteOmissionPct: 0,
      indefiniteWrongPct: 0,
    })
    expect(diag.avgSecPerQuestion).toBeNull()
  })

  it('only treats full mock exams as full-paper trend points', () => {
    const pack = makePack()
    const fullQuestionIds = Array.from({ length: 100 }, (_, idx) => idx + 1)
    const fullMock = makeSettledRun({
      id: 'full-mock',
      scopeKind: 'mock',
      mode: 'exam',
      title: '跨年仿真模考 · 均衡随机',
      questionIds: fullQuestionIds,
      items: [],
      totalScore: 60,
      maxScore: 120,
      settledAt: 1000,
    })
    const partialMock = makeSettledRun({
      id: 'partial-mock',
      scopeKind: 'mock',
      mode: 'exam',
      title: '跨年仿真模考 · 均衡随机',
      questionIds: Array.from({ length: 20 }, (_, idx) => idx + 1),
      items: [],
      totalScore: 10,
      maxScore: 20,
      settledAt: 2000,
    })
    const partial120Mock = makeSettledRun({
      id: 'partial-120-mock',
      scopeKind: 'mock',
      mode: 'exam',
      title: '跨年仿真模考 · 均衡随机',
      questionIds: Array.from({ length: 60 }, (_, idx) => idx + 1),
      items: [],
      totalScore: 60,
      maxScore: 120,
      settledAt: 3000,
    })
    const diag = buildHistoryDiagnostics([fullMock, partialMock, partial120Mock], { fire_technical: pack }, 'all')
    expect(diag.hasFullExamTrend).toBe(true)
    expect(diag.trendPoints.map((point) => point.runId)).toEqual(['full-mock'])
    expect(diag.trendPoints[0]?.isFullExam).toBe(true)

    const partialOnly = buildHistoryDiagnostics([partialMock, partial120Mock], { fire_technical: pack }, 'all')
    expect(partialOnly.hasFullExamTrend).toBe(false)

    // Packs with an explicit examConfig compare against its fullScore instead of assuming 120 points.
    const safetyPack: SubjectPack = {
      ...makePack(),
      examConfig: {
        fullScore: 100,
        durationSec: 9000,
        paperSummary: '100 分 · 20 单选 + 案例',
        mockPolicy: 'other_safety_100',
      },
    }
    const safetyFullMock = makeSettledRun({
      id: 'safety-full-mock',
      scopeKind: 'mock',
      mode: 'exam',
      title: '跨年仿真模考 · 均衡随机',
      questionIds: Array.from({ length: 38 }, (_, idx) => idx + 1),
      items: [],
      totalScore: 50,
      maxScore: 100,
      settledAt: 4000,
    })
    const safetyPartialMock = makeSettledRun({
      id: 'safety-partial-mock',
      scopeKind: 'mock',
      mode: 'exam',
      title: '跨年仿真模考 · 均衡随机',
      questionIds: Array.from({ length: 20 }, (_, idx) => idx + 1),
      items: [],
      totalScore: 10,
      maxScore: 20,
      settledAt: 5000,
    })
    const safetyDiag = buildHistoryDiagnostics(
      [safetyFullMock, safetyPartialMock],
      { [safetyPack.subject.code]: safetyPack },
      'all',
    )
    expect(safetyDiag.hasFullExamTrend).toBe(true)
    expect(safetyDiag.trendPoints.map((point) => point.runId)).toEqual(['safety-full-mock'])
  })

  it('finds earliest consolidation due boundary via findNextConsolidationDueAt (Issue #11 P2-9)', () => {
    const baseTime = 1_700_000_000_000
    const pack = makePack()
    const progress = createEmptyProgress()
    progress.settledRuns = {
      r1: makeSettledRun({
        id: 'r1',
        questionIds: [2],
        items: [
          {
            questionId: 2,
            canonicalId: 2,
            selected: ['B'],
            correctOptionIds: ['A'],
            outcome: 'wrong',
            earnedScore: 0,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
        ],
        settledAt: baseTime,
        updatedAt: baseTime,
      }),
      r2: makeSettledRun({
        id: 'r2',
        questionIds: [2],
        items: [
          {
            questionId: 2,
            canonicalId: 2,
            selected: ['A'],
            correctOptionIds: ['A'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '',
            noteUpdatedAt: 0,
          },
        ],
        settledAt: baseTime + 1000,
        updatedAt: baseTime + 1000,
      }),
    }

    const beforeDue = buildSubjectStats(pack, progress, baseTime + 2000)
    expect(findNextConsolidationDueAt(beforeDue, baseTime + 2000)).toBe(baseTime + 1000 + CONSOLIDATION_INTERVAL_MS)

    const atDue = buildSubjectStats(pack, progress, baseTime + 1000 + CONSOLIDATION_INTERVAL_MS)
    expect(atDue.get(2)?.isDueForReview).toBe(true)
    expect(findNextConsolidationDueAt(atDue, baseTime + 1000 + CONSOLIDATION_INTERVAL_MS)).toBeNull()
  })

  describe('Issue #15 Batch 2 statistics correctness', () => {
    const item = (questionId: number, correct: boolean): SettledItem => ({
      questionId,
      canonicalId: questionId,
      selected: [correct ? 'A' : 'B'],
      correctOptionIds: ['A'],
      outcome: correct ? 'correct' : 'wrong',
      earnedScore: correct ? 1 : 0,
      maxScore: 1,
      note: '',
      noteUpdatedAt: 0,
    })

    it('does not push a consolidation deadline forward for same-day repeat confirmations', () => {
      const pack = makePack()
      const base = Date.UTC(2026, 11, 1)
      const firstCorrectAt = base + 60 * 60 * 1000
      const secondCorrectAt = base + 2 * 60 * 60 * 1000
      const progress = {
        ...createEmptyProgress(),
        settledRuns: {
          wrong: makeSettledRun({
            id: 'wrong',
            questionIds: [1],
            items: [item(1, false)],
            settledAt: base,
            updatedAt: base,
          }),
          first: makeSettledRun({
            id: 'first',
            questionIds: [1],
            items: [item(1, true)],
            settledAt: firstCorrectAt,
            updatedAt: firstCorrectAt,
          }),
          second: makeSettledRun({
            id: 'second',
            questionIds: [1],
            items: [item(1, true)],
            settledAt: secondCorrectAt,
            updatedAt: secondCorrectAt,
          }),
        },
      }

      const stats = buildSubjectStats(pack, progress, secondCorrectAt)
      expect(stats.get(1)?.nextReviewAt).toBe(firstCorrectAt + CONSOLIDATION_INTERVAL_MS)
    })

    it('deduplicates canonical questions in smart review selection', () => {
      const pack = makePack()
      const progress = {
        ...createEmptyProgress(),
        settledRuns: {
          wrong: makeSettledRun({
            id: 'wrong',
            questionIds: [1],
            items: [item(1, false)],
            settledAt: 1000,
            updatedAt: 1000,
          }),
        },
      }
      const stats = buildSubjectStats(pack, progress, 2000)
      const duplicateQuestions = [...pack.questions, makeQuestion(9, '2026', 'single_choice', 1)]
      const selected = selectSmartReviewQuestions(duplicateQuestions, stats, {
        limit: 2,
      })
      expect(selected.questions.map((q) => q.id)).toEqual([1])
    })

    it('does not treat 60 multiple-choice questions worth 120 points as a full exam', () => {
      const questions = Array.from({ length: 60 }, (_, idx) => makeQuestion(idx + 1, '2026', 'multiple_choice'))
      const pack: SubjectPack = { ...makePack(), questions }
      const run = makeSettledRun({
        id: 'multi60',
        mode: 'exam',
        title: '2026年真题 · 多选专项',
        questionIds: questions.map((q) => q.id),
        items: [],
        maxScore: 120,
        totalScore: 80,
      })
      const diagnostics = buildHistoryDiagnostics([run], { fire_technical: pack }, 'all')
      expect(diagnostics.hasFullExamTrend).toBe(false)
      expect(diagnostics.trendPoints[0]?.isFullExam).toBe(false)
    })

    it('computes textbook partBreakdown preserving curriculum order with mastery, coverage, and wrong IDs', () => {
      const base = makePack()
      const pack: SubjectPack = {
        ...base,
        knowledgePoints: [
          {
            id: 101,
            code: 'L01',
            title: '第01讲 燃烧基础',
            kind: 'section',
            group: '第一篇 消防基础知识',
            chapter: '第一篇 消防基础知识 · 第一章',
            sourceTitle: 'test',
            pageStart: 1,
            pageEnd: 5,
          },
          {
            id: 102,
            code: 'L02',
            title: '第02讲 防火间距',
            kind: 'section',
            group: '第二篇 建筑防火',
            chapter: '第二篇 建筑防火 · 第三章',
            sourceTitle: 'test',
            pageStart: 10,
            pageEnd: 15,
          },
        ],
        questions: [
          { ...makeQuestion(1, '2026', 'single_choice'), kpIds: [101, 102] },
          { ...makeQuestion(2, '2026', 'single_choice'), kpIds: [101] },
          { ...makeQuestion(3, '2026', 'single_choice'), kpIds: [102] },
          { ...makeQuestion(4, '2026', 'single_choice'), kpIds: [102], isolated: true },
          { ...makeQuestion(5, '2026', 'single_choice'), kpIds: [] },
        ],
      }
      const run = makeSettledRun({
        id: 'part-run',
        questionIds: [1, 3],
        items: [item(1, true), item(3, false)],
        settledAt: 1000,
        updatedAt: 1000,
      })
      const diagnostics = buildHistoryDiagnostics([run], { fire_technical: pack }, 'fire_technical')
      expect(diagnostics.partBreakdown).toHaveLength(3)
      // Q1 has primary KP 101 -> attributed only to part 1 (not double-counted in part 2)
      expect(diagnostics.partBreakdown[0]).toMatchObject({
        subjectCode: 'fire_technical',
        attemptedCount: 1,
        totalCount: 2,
        correctCount: 1,
        wrongCount: 0,
        masteryPct: 100,
        coveragePct: 50,
        wrongQuestionIds: [],
      })
      // Q4 is isolated -> excluded from part 2 totalCount
      expect(diagnostics.partBreakdown[1]).toMatchObject({
        attemptedCount: 1,
        totalCount: 1,
        correctCount: 0,
        wrongCount: 1,
        masteryPct: 0,
        coveragePct: 100,
        wrongQuestionIds: [3],
      })
      // Q5 has no KP -> attributed to '其他'
      expect(diagnostics.partBreakdown[2]).toMatchObject({
        partLabel: '其他',
        attemptedCount: 0,
        totalCount: 1,
        masteryPct: 0,
        coveragePct: 0,
      })
    })
  })

  it('keeps a first subjective pass in consolidation while tracking <50% as wrong', () => {
    const base = makePack()
    const mkSubj = (id: number, kpId: number): Question => ({
      ...makeQuestion(id, '2026', 'single_choice'),
      type: 'short_answer',
      options: [],
      correctOptionIds: [],
      maxScore: 20,
      kpIds: [kpId],
    })
    const pack: SubjectPack = {
      ...base,
      knowledgePoints: [101, 102, 103].map((id) => ({
        id,
        code: `L${id}`,
        title: `考点${id}`,
        kind: 'section' as const,
        group: '第一篇',
        sourceTitle: 'test',
        pageStart: 1,
        pageEnd: 5,
      })),
      questions: [mkSubj(11, 101), mkSubj(12, 102), mkSubj(13, 103)],
    }
    const ts = new Date('2026-12-01T10:00:00+08:00').getTime()
    const progress = createEmptyProgress()
    progress.settledRuns.subj = makeSettledRun({
      id: 'subj',
      questionIds: [11, 12, 13],
      settledAt: ts,
      updatedAt: ts,
      items: [
        {
          questionId: 11,
          canonicalId: 11,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          note: '',
          noteUpdatedAt: ts,
          outcome: 'omission',
          earnedScore: 12,
          maxScore: 20,
          gradingStatus: 'self',
        },
        {
          questionId: 12,
          canonicalId: 12,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          note: '',
          noteUpdatedAt: ts,
          outcome: 'omission',
          earnedScore: 10,
          maxScore: 20,
          gradingStatus: 'self',
        },
        {
          questionId: 13,
          canonicalId: 13,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          note: '',
          noteUpdatedAt: ts,
          outcome: 'omission',
          earnedScore: 8,
          maxScore: 20,
          gradingStatus: 'self',
        },
      ],
    })

    const subjectStats = buildSubjectStats(pack, progress, ts + 1000)
    expect(subjectStats.get(11)?.reviewStage).toBe('consolidating')
    expect(subjectStats.get(11)?.wrongCount).toBe(0)
    expect(subjectStats.get(12)?.reviewStage).toBe('wrong')
    expect(subjectStats.get(12)?.omissionCount).toBe(1)
    expect(subjectStats.get(13)?.reviewStage).toBe('wrong')
    expect(subjectStats.get(13)?.wrongCount).toBe(1)

    const kpStats = buildKnowledgePointAdaptiveStats(pack, progress, ts + 1000)
    expect(kpStats.get(101)?.status).toBe('stable')
    expect(kpStats.get(101)?.currentWrongCount).toBe(0)
    expect(kpStats.get(102)?.status).toBe('weak')
    expect(kpStats.get(102)?.currentOmissionCount).toBe(1)
    expect(kpStats.get(103)?.status).toBe('weak')
    expect(kpStats.get(103)?.currentWrongCount).toBe(1)
  })
})
