import { describe, expect, it } from 'vitest'
import { buildHistoryDiagnostics, buildHistorySummary } from '../lib/historyDiagnostics'
import type { SettledItem, SettledRun } from '../types'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

function makeItem(overrides: Partial<SettledItem> = {}): SettledItem {
  return {
    questionId: 1,
    canonicalId: 1,
    selected: ['A'],
    correctOptionIds: ['A'],
    outcome: 'correct',
    earnedScore: 1,
    maxScore: 1,
    note: '',
    noteUpdatedAt: 0,
    ...overrides,
  }
}

function makeRun(overrides: Partial<SettledRun> = {}): SettledRun {
  return {
    id: 'run-1',
    subjectCode: 'fire_technical',
    title: '练习 1',
    subtitle: '技术实务',
    scopeKind: 'annual',
    mode: 'exam',
    questionIds: [1],
    items: [makeItem()],
    totalScore: 1,
    maxScore: 1,
    correctCount: 1,
    omissionCount: 0,
    wrongCount: 0,
    skippedCount: 0,
    startedAt: 1000,
    settledAt: 2000,
    updatedAt: 2000,
    ...overrides,
  }
}

describe('buildHistorySummary', () => {
  it('returns clean empty defaults when no runs are provided', () => {
    expect(buildHistorySummary([])).toEqual({
      count: 0,
      gradedRunCount: 0,
      pendingRunCount: 0,
      passedCount: 0,
      passRatePct: null,
      totalAnswered: 0,
      correctItems: 0,
      omissionItems: 0,
      wrongItems: 0,
      pendingAnsweredItems: 0,
      correctRatePct: null,
      avgQuestionsPerRun: 0,
      hasGradedScore: false,
      avgPct: 0,
      recentRuns: [],
    })
  })

  it('aggregates mixed objective, omission, wrong, skipped, and pending subjective runs accurately', () => {
    const passedRun = makeRun({
      id: 'run-pass',
      title: '达标卷',
      settledAt: 1000,
      totalScore: 3.5,
      maxScore: 5,
      items: [
        makeItem({ questionId: 1, canonicalId: 1, outcome: 'correct', earnedScore: 1, maxScore: 1 }),
        makeItem({
          questionId: 2,
          canonicalId: 2,
          questionType: 'multiple_choice',
          selected: ['A', 'B'],
          correctOptionIds: ['A', 'B', 'C'],
          outcome: 'omission',
          earnedScore: 1,
          maxScore: 2,
        }),
        makeItem({
          questionId: 3,
          canonicalId: 3,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          gradingStatus: 'self',
          textAnswer: '已作答且部分得分',
          outcome: 'omission',
          earnedScore: 1.5,
          maxScore: 2,
        }),
      ],
    })

    const failedRun = makeRun({
      id: 'run-fail',
      title: '未达标卷',
      settledAt: 2000,
      totalScore: 1,
      maxScore: 3,
      items: [
        makeItem({ questionId: 4, canonicalId: 4, outcome: 'wrong', selected: ['B'], earnedScore: 0, maxScore: 1 }),
        makeItem({ questionId: 5, canonicalId: 5, outcome: 'skipped', selected: [], earnedScore: 0, maxScore: 1 }),
        makeItem({ questionId: 6, canonicalId: 6, outcome: 'correct', earnedScore: 1, maxScore: 1 }),
      ],
    })

    const partialPendingRun = makeRun({
      id: 'run-pending',
      title: '待自评案例卷',
      settledAt: 3000,
      totalScore: 2,
      maxScore: 12,
      items: [
        makeItem({ questionId: 7, canonicalId: 7, outcome: 'correct', earnedScore: 2, maxScore: 2 }),
        makeItem({
          questionId: 8,
          canonicalId: 8,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          gradingStatus: 'pending',
          textAnswer: '考生写出两条防火间距',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 5,
        }),
        makeItem({
          questionId: 9,
          canonicalId: 9,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          gradingStatus: 'pending',
          textAnswer: '   ',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 5,
        }),
      ],
    })

    const summary = buildHistorySummary([failedRun, partialPendingRun, passedRun])

    expect(summary.count).toBe(3)
    expect(summary.gradedRunCount).toBe(2)
    expect(summary.pendingRunCount).toBe(1)
    expect(summary.passedCount).toBe(1)
    expect(summary.passRatePct).toBe(50)

    expect(summary.correctItems).toBe(3)
    expect(summary.omissionItems).toBe(2)
    expect(summary.wrongItems).toBe(1)
    expect(summary.pendingAnsweredItems).toBe(1)
    expect(summary.totalAnswered).toBe(
      summary.correctItems + summary.omissionItems + summary.wrongItems + summary.pendingAnsweredItems,
    )
    expect(summary.totalAnswered).toBe(7)
    expect(summary.correctRatePct).toBe(50)
    expect(summary.avgQuestionsPerRun).toBe(2.3)

    // Only finished rounds contribute: (3.5 + 1) / (5 + 3).
    expect(summary.hasGradedScore).toBe(true)
    expect(summary.avgPct).toBe(56.25)

    // Chronological order preserved (1000 -> 2000 -> 3000)
    expect(summary.recentRuns).toEqual([
      { id: 'run-pass', title: '达标卷', pct: 70, passed: true, pending: false },
      { id: 'run-fail', title: '未达标卷', pct: 33.3, passed: false, pending: false },
      { id: 'run-pending', title: '待自评案例卷', pct: null, passed: false, pending: true },
    ])
  })

  it.each([
    [71.5, 59.6, false],
    [72, 60, true],
    [72.5, 60.4, true],
  ] as const)('checks %s/120 without rounding up to a pass', (totalScore, pct, passed) => {
    const summary = buildHistorySummary([makeRun({ totalScore, maxScore: 120 })])
    expect(summary.avgPct >= 60).toBe(passed)
    expect(summary.recentRuns[0]).toMatchObject({ pct, passed })
    expect(summary.passRatePct).toBe(passed ? 100 : 0)
  })

  it('does not treat 48/48 objective points as a completed 120 point case paper', () => {
    const summary = buildHistorySummary([
      makeRun({
        totalScore: 48,
        maxScore: 120,
        items: [
          makeItem({ earnedScore: 48, maxScore: 48 }),
          makeItem({
            gradingStatus: 'pending',
            questionType: 'short_answer',
            selected: [],
            correctOptionIds: [],
            earnedScore: 0,
            maxScore: 72,
            outcome: 'skipped',
          }),
        ],
      }),
    ])
    expect(summary).toMatchObject({ hasGradedScore: false, passRatePct: null, pendingRunCount: 1, gradedRunCount: 0 })
    expect(summary.recentRuns[0].pct).toBeNull()
  })

  it('includes skipped objective items in diagnostics type totals without treating them as answered', () => {
    const run = makeRun({
      id: 'skip-type-diagnostics',
      items: [
        makeItem({
          questionId: 1,
          canonicalId: 1,
          questionType: 'single_choice',
          selected: ['A'],
          outcome: 'correct',
          earnedScore: 1,
        }),
        makeItem({
          questionId: 2,
          canonicalId: 2,
          questionType: 'single_choice',
          selected: [],
          outcome: 'skipped',
          earnedScore: 0,
        }),
        makeItem({
          questionId: 3,
          canonicalId: 3,
          questionType: 'multiple_choice',
          selected: [],
          correctOptionIds: ['A', 'B'],
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 2,
        }),
        makeItem({
          questionId: 4,
          canonicalId: 4,
          questionType: 'indefinite_choice',
          selected: [],
          outcome: 'skipped',
          earnedScore: 0,
        }),
      ],
    })
    const diagnostics = buildHistoryDiagnostics([run], {}, 'all')
    expect(diagnostics.typeBreakdown).toMatchObject({
      singleTotal: 2,
      singleCorrect: 1,
      singleWrongOrSkipped: 1,
      singlePct: 50,
      singleWrongPct: 50,
      multiTotal: 1,
      multiCorrect: 0,
      multiOmission: 0,
      multiWrongOrSkipped: 1,
      multiWrongPct: 100,
      indefiniteTotal: 1,
      indefiniteCorrect: 0,
      indefiniteOmission: 0,
      indefiniteWrongOrSkipped: 1,
      indefiniteWrongPct: 100,
    })
    expect(diagnostics.avgSecPerQuestion).toBeNull()
  })

  it('caps recentRuns to the latest 8 runs in ascending chronological order', () => {
    const runs = Array.from({ length: 10 }, (_, idx) => {
      const order = idx + 1
      return makeRun({
        id: `run-${String(order).padStart(2, '0')}`,
        title: `第 ${order} 轮`,
        settledAt: order * 1000,
        totalScore: order >= 6 ? 8 : 4,
        maxScore: 10,
        items: [makeItem({ earnedScore: order >= 6 ? 8 : 4, maxScore: 10, outcome: order >= 6 ? 'correct' : 'wrong' })],
      })
    })
    // Pass in reversed order to verify sorting
    const summary = buildHistorySummary([...runs].reverse())
    expect(summary.count).toBe(10)
    expect(summary.recentRuns).toHaveLength(8)
    expect(summary.recentRuns.map((r) => r.id)).toEqual([
      'run-03',
      'run-04',
      'run-05',
      'run-06',
      'run-07',
      'run-08',
      'run-09',
      'run-10',
    ])
    expect(summary.passedCount).toBe(5)
    expect(summary.passRatePct).toBe(50)
  })

  it('handles purely pending runs cleanly with null pct and zero graded counts', () => {
    const purePending = makeRun({
      id: 'pure-pending',
      totalScore: 0,
      maxScore: 20,
      items: [
        makeItem({
          questionId: 10,
          canonicalId: 10,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          gradingStatus: 'pending',
          textAnswer: '待自评作答文本',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 20,
        }),
      ],
    })
    const summary = buildHistorySummary([purePending])
    expect(summary.count).toBe(1)
    expect(summary.gradedRunCount).toBe(0)
    expect(summary.pendingRunCount).toBe(1)
    expect(summary.passedCount).toBe(0)
    expect(summary.passRatePct).toBeNull()
    expect(summary.hasGradedScore).toBe(false)
    expect(summary.avgPct).toBe(0)
    expect(summary.totalAnswered).toBe(1)
    expect(summary.pendingAnsweredItems).toBe(1)
    expect(summary.correctRatePct).toBeNull()
    expect(summary.recentRuns).toEqual([
      { id: 'pure-pending', title: '练习 1', pct: null, passed: false, pending: true },
    ])
  })

  it('ignores pending items removed from a loaded pack and keeps stored fallback when the pack is absent', () => {
    const pack = makeSampleSubjectPack()
    const trimmedPack = {
      ...pack,
      questions: pack.questions.filter((question) => question.id !== 3),
    }
    const run = makeRun({
      id: 'run-removed-pending',
      title: '移除待评题',
      questionIds: [1, 3],
      pendingCount: 1,
      totalScore: 1,
      maxScore: 5,
      correctCount: 1,
      skippedCount: 1,
      items: [
        makeItem({ questionId: 1, canonicalId: 1, outcome: 'correct', earnedScore: 1, maxScore: 1 }),
        makeItem({
          questionId: 3,
          canonicalId: 3,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          gradingStatus: 'pending',
          textAnswer: '待自评作答',
          outcome: 'skipped',
          earnedScore: 0,
          maxScore: 4,
        }),
      ],
    })

    const fallback = buildHistorySummary([run])
    expect(fallback).toMatchObject({
      pendingRunCount: 1,
      gradedRunCount: 0,
      totalAnswered: 2,
      pendingAnsweredItems: 1,
      hasGradedScore: false,
    })
    expect(fallback.recentRuns[0]).toMatchObject({ pending: true, pct: null, passed: false })

    const stillPending = buildHistorySummary([run], { fire_technical: pack })
    expect(stillPending).toMatchObject({ pendingRunCount: 1, gradedRunCount: 0, pendingAnsweredItems: 1 })

    const resolved = buildHistorySummary([run], { fire_technical: trimmedPack })
    expect(resolved).toMatchObject({
      pendingRunCount: 0,
      gradedRunCount: 1,
      totalAnswered: 1,
      pendingAnsweredItems: 0,
      hasGradedScore: true,
      avgPct: 20,
    })
    expect(resolved.recentRuns[0]).toMatchObject({ pending: false, pct: 20, passed: false })
  })
})
