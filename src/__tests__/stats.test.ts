import { describe, expect, it } from 'vitest'
import { createEmptyProgress } from '../lib/merge'
import {
  CONSOLIDATION_INTERVAL_MS,
  buildHistoryDiagnostics,
  buildMockExamQuestions,
  buildSubjectStats,
  buildYearSummaries,
  formatDurationClock,
  formatDurationHuman,
  selectSmartReviewQuestions,
} from '../lib/stats'
import type { Question, SettledRun, SubjectPack } from '../types'

function makeQuestion(id: number, year: string, type: 'single_choice' | 'multiple_choice'): Question {
  return {
    id,
    canonicalId: id,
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
    // Q3: omission at t=0, correct twice -> 'mastered'
    // Q4: unseen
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
        startedAt: baseTime + 1500,
        settledAt: baseTime + 2000,
        updatedAt: baseTime + 2000,
      }),
    }

    const beforeDueStats = buildSubjectStats(pack, progress, baseTime + 2000)
    expect(beforeDueStats.get(1)?.reviewStage).toBe('wrong')
    expect(beforeDueStats.get(2)?.reviewStage).toBe('consolidating')
    expect(beforeDueStats.get(2)?.isDueForReview).toBe(false)
    expect(beforeDueStats.get(3)?.reviewStage).toBe('mastered')

    const afterDueStats = buildSubjectStats(
      pack,
      progress,
      baseTime + 1000 + CONSOLIDATION_INTERVAL_MS,
    )
    expect(afterDueStats.get(2)?.isDueForReview).toBe(true)

    const smart = selectSmartReviewQuestions(pack.questions, afterDueStats)
    expect(smart.wrongCount).toBe(1)
    expect(smart.dueConsolidatingCount).toBe(1)
    expect(smart.questions.map((q) => q.id)).toEqual([1, 2])

    // Mock exam puts single choice before multiple choice & weak_first prioritizes Q1/Q2 before Q4/Q3
    const mockWeak = buildMockExamQuestions(pack.questions, afterDueStats, {
      strategy: 'weak_first',
      seed: 'mock-seed-1',
      singleCount: 2,
      multiCount: 2,
    })
    expect(mockWeak.slice(0, 2).map((q) => q.type)).toEqual(['single_choice', 'single_choice'])
    expect(mockWeak.slice(2, 4).map((q) => q.type)).toEqual(['multiple_choice', 'multiple_choice'])
    expect(mockWeak[0].id).toBe(1)
    expect(mockWeak[1].id).toBe(2)
    expect(mockWeak[2].id).toBe(4) // unseen before mastered Q3

    const diag = buildHistoryDiagnostics(
      Object.values(progress.settledRuns),
      { fire_technical: pack },
      'all',
    )
    expect(diag.hasFullExamTrend).toBe(true)
    expect(diag.trendPoints).toHaveLength(1)
    expect(diag.timedRunCount).toBe(2)
    expect(diag.avgElapsedMs).toBe(150_000)
    expect(diag.weakKps[0]?.kp.id).toBe(10)
    expect(formatDurationClock(3_665_000)).toBe('1:01:05')
    expect(formatDurationHuman(95_000)).toBe('1分35秒')
  })
})
