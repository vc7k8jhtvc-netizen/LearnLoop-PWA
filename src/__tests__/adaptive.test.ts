import { describe, expect, it } from 'vitest'
import { MAX_REVIEW_TIMER_DELAY_MS, computeReviewTimerDelayMs } from '../hooks/useReviewRefreshClock'
import {
  buildKnowledgePointAdaptiveStats,
  findNextAdaptiveRefreshAt,
  getPrimaryKnowledgePointId,
  selectAdaptiveReviewQuestions,
} from '../lib/adaptive'
import { createEmptyProgress } from '../lib/merge'
import type { KnowledgePoint, Question, SettledItem, SettledRun, SubjectPack } from '../types'

const DAY = 24 * 60 * 60 * 1000
const BASE = new Date('2026-11-01T00:00:00+08:00').getTime()

function kp(id: number, kind: 'section' | 'topic' = 'section'): KnowledgePoint {
  return {
    id,
    code: `kp${id}`,
    title: `知识点${id}`,
    kind,
    group: '测试',
    sourceTitle: '测试讲义',
    pageStart: 1,
    pageEnd: 2,
  }
}

function question(id: number, kpIds: number[], canonicalId = id): Question {
  return {
    id,
    canonicalId,
    sourceKey: `fire-technical|2026|Q${id}`,
    year: '2026',
    questionNo: id,
    sourceLabel: `2026年真题 第${id}题`,
    type: 'single_choice',
    stem: `测试题干${id}`,
    options: [
      { id: 'A', text: '正确选项' },
      { id: 'B', text: '错误选项' },
    ],
    correctOptionIds: ['A'],
    explanation: '解析',
    kpIds,
  }
}

function pack(questions: Question[], knowledgePoints: KnowledgePoint[]): SubjectPack {
  return {
    schemaVersion: 1,
    exportedAt: '2026-11-01',
    baseline: 'test',
    subject: {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2026'],
    knowledgePoints,
    questions,
  }
}

function item(questionId: number, correct: boolean, canonicalId = questionId): SettledItem {
  return {
    questionId,
    canonicalId,
    selected: [correct ? 'A' : 'B'],
    correctOptionIds: ['A'],
    outcome: correct ? 'correct' : 'wrong',
    earnedScore: correct ? 1 : 0,
    maxScore: 1,
    note: '',
    noteUpdatedAt: 0,
  }
}

function skippedItem(questionId: number, canonicalId = questionId): SettledItem {
  return {
    questionId,
    canonicalId,
    selected: [],
    correctOptionIds: ['A'],
    outcome: 'skipped',
    earnedScore: 0,
    maxScore: 1,
    note: '',
    noteUpdatedAt: 0,
  }
}

function run(id: string, settledAt: number, items: SettledItem[]): SettledRun {
  const correctCount = items.filter((entry) => entry.outcome === 'correct').length
  const wrongCount = items.filter((entry) => entry.outcome === 'wrong').length
  const skippedCount = items.filter((entry) => entry.outcome === 'skipped').length
  return {
    id,
    subjectCode: 'fire_technical',
    title: id,
    subtitle: '测试',
    scopeKind: 'adaptive',
    mode: 'study',
    questionIds: items.map((entry) => entry.questionId),
    items,
    totalScore: correctCount,
    maxScore: items.length,
    correctCount,
    omissionCount: 0,
    wrongCount,
    skippedCount,
    startedAt: settledAt - 100,
    settledAt,
    updatedAt: settledAt,
  }
}

describe('knowledge-point adaptive scheduling', () => {
  it('ignores a date outside the Beijing calendar and refreshes weak items after a day', () => {
    const p = pack([question(1, [10]), question(2, [10])], [kp(10)])
    const now = BASE + 1
    const settledRuns = {
      wrong: run('wrong', BASE, [item(1, false)]),
      invalid: run('invalid', 8_640_000_000_000_000, [item(2, true)]),
    }
    const stats = buildKnowledgePointAdaptiveStats(p, { settledRuns }, now)
    expect(stats.get(10)?.attemptCount).toBe(1)
    expect(stats.get(10)?.status).toBe('weak')
    expect(findNextAdaptiveRefreshAt(stats, now)).toBe(BASE + DAY)
  })

  it('assigns one primary KP, prevents same-wrong-question bypass, and rotates small KPs on cross-day review', () => {
    const q1 = question(1, [10, 11])
    const q2 = question(2, [11])
    const p = pack([q1, q2], [kp(10, 'section'), kp(11, 'topic')])
    expect(getPrimaryKnowledgePointId(p, q1)).toBe(11)

    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(1, false), item(2, true)]),
        // Day 1: retrying the exact wrong question q1 must NOT advance validation
        r2: run('r2', BASE + DAY, [item(1, true)]),
        // Day 2: different question q2 advances validation step 1 -> validationQuestionIds = [1, 2]
        r3: run('r3', BASE + 2 * DAY, [item(2, true)]),
        // Day 3: all 2 available questions are validated; cross-day correct rotates pool and pushes nextReviewAt
        r4: run('r4', BASE + 3 * DAY, [item(1, true)]),
      },
    }

    const stats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 7 * DAY)
    const stat = stats.get(11)
    expect(stat?.distinctAnswered).toBe(2)
    expect(stat?.validationSteps).toBe(1)
    expect(stat?.intervalDays).toBe(3)
    expect(stat?.validationQuestionIds).toEqual([1])
    expect(stat?.nextReviewAt).toBe(BASE + 6 * DAY)
    expect(stat?.isDue).toBe(true)
    expect(stat?.status).toBe('due')

    // Before BASE + 6 * DAY, the rotated small KP must not be stuck as due
    const midStats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 5 * DAY)
    expect(midStats.get(11)?.isDue).toBe(false)
    expect(midStats.get(11)?.status).toBe('insufficient')
  })

  it('blocks same-day retry after wrong answer from advancing validation (P1-06)', () => {
    const q1 = question(1, [11])
    const q2 = question(2, [11])
    const p = pack([q1, q2], [kp(11, 'topic')])
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE + 1000, [item(1, false)]),
        // Same day, later timestamp: neither q1 nor q2 may advance validation
        r2: run('r2', BASE + 2000, [item(1, true), item(2, true)]),
      },
    }

    const stats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 3000)
    const stat = stats.get(11)
    expect(stat?.validationSteps).toBe(0)
    expect(stat?.validationQuestionIds).toEqual([1])
    expect(stat?.isDue).toBe(true)
  })

  it('ignores skipped items for lastSeenAtByQuestion, keys by canonicalId, and falls back to qByCanonical (P1-08)', () => {
    // Question id changed from 100 -> 200 after bank merge, keeping canonicalId = 55
    const mergedQ = question(200, [11], 55)
    const otherQ = question(201, [11], 56)
    const p = pack([mergedQ, otherQ], [kp(11, 'topic')])

    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(100, true, 55), skippedItem(201, 56)]),
      },
    }

    const stats = buildKnowledgePointAdaptiveStats(p, progress, BASE + DAY)
    const stat = stats.get(11)
    expect(stat?.attemptCount).toBe(1)
    expect(stat?.lastSeenAtByQuestion[55]).toBe(BASE)
    expect(stat?.lastSeenAtByQuestion[56]).toBeUndefined()
    expect(stat?.lastSeenAtByQuestion[100]).toBeUndefined()
  })

  it('fills with coverage questions and reports exact selected counts for a new learner', () => {
    const questions = [1, 2, 3, 4, 5].map((id) => question(id, [id * 10]))
    const points = [10, 20, 30, 40, 50].map((id) => kp(id))
    const p = pack(questions, points)
    const progress = createEmptyProgress()

    const selection = selectAdaptiveReviewQuestions(p, progress, questions, {
      limit: 3,
      nowMs: BASE,
    })

    expect(selection.questions).toHaveLength(3)
    expect(selection.coverageQuestionCount).toBe(3)
    expect(selection.weakQuestionCount).toBe(0)
    expect(selection.dueQuestionCount).toBe(0)
    expect(selection.coverageKpCount).toBe(5)
    expect(selection.shortfall).toBe(0)
  })

  it('selects weak, due and unseen knowledge points before maintenance and handles limit=1 (P2-2)', () => {
    const q1 = question(1, [10])
    const q2 = question(2, [20])
    const q3 = question(3, [30])
    const p = pack([q1, q2, q3], [kp(10), kp(20), kp(30)])
    const now = BASE + 5 * DAY
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        weak: run('weak', now - DAY, [item(1, false)]),
        due: run('due', now - 2 * DAY, [item(2, true)]),
      },
    }

    const stats = buildKnowledgePointAdaptiveStats(p, progress, now)
    const selection = selectAdaptiveReviewQuestions(p, progress, [q1, q2, q3], {
      limit: 3,
      nowMs: now,
      stats,
    })

    expect(selection.questions.map((entry) => entry.id)).toEqual([1, 2, 3])
    expect(selection.weakQuestionCount).toBe(1)
    expect(selection.dueQuestionCount).toBe(1)
    expect(selection.coverageQuestionCount).toBe(1)
    expect(selection.weakKpCount).toBe(1)
    expect(selection.dueKpCount).toBe(1)
    expect(selection.coverageKpCount).toBe(1)
    expect(selection.insufficientData).toBe(true)
    expect(selection.shortfall).toBe(0)

    const singleSelection = selectAdaptiveReviewQuestions(p, progress, [q1, q2, q3], {
      limit: 1,
      nowMs: now,
      stats,
    })
    expect(singleSelection.questions.map((entry) => entry.id)).toEqual([1])
    expect(singleSelection.weakQuestionCount).toBe(1)
    expect(singleSelection.maintenanceQuestionCount).toBe(0)
  })

  it('finds next adaptive refresh boundary, clamps 30-day timer delays safely, and updates due status after crossing nextReviewAt (Issue #11 P2-9)', () => {
    const q1 = question(1, [10])
    const q2 = question(2, [10])
    const p = pack([q1, q2], [kp(10)])
    const t0 = BASE
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', t0, [item(1, true)]),
      },
    }

    const beforeDueMs = t0 + DAY - 10_000
    const beforeStats = buildKnowledgePointAdaptiveStats(p, progress, beforeDueMs)
    const statBefore = beforeStats.get(10)!
    expect(statBefore.isDue).toBe(false)
    expect(statBefore.status).toBe('insufficient')

    // Earliest refresh boundary is nextReviewAt (t0 + DAY + 1), before 7-day cooldown (t0 + 7 * DAY)
    const nextRefresh = findNextAdaptiveRefreshAt(beforeStats, beforeDueMs)
    expect(nextRefresh).toBe(statBefore.nextReviewAt)
    expect(computeReviewTimerDelayMs(nextRefresh, beforeDueMs)).toBe(10_051)

    // Long 30-day intervals are clamped below 32-bit setTimeout overflow
    const thirtyDaysLater = t0 + 30 * DAY
    const clampedDelay = computeReviewTimerDelayMs(thirtyDaysLater, t0)
    expect(clampedDelay).toBe(MAX_REVIEW_TIMER_DELAY_MS)
    expect(clampedDelay!).toBeLessThan(2_147_483_647)
    expect(computeReviewTimerDelayMs(null, t0)).toBeNull()

    // Crossing nextReviewAt promotes KP to due and updates recommendation
    const afterDueMs = statBefore.nextReviewAt!
    const afterStats = buildKnowledgePointAdaptiveStats(p, progress, afterDueMs)
    expect(afterStats.get(10)?.isDue).toBe(true)
    expect(afterStats.get(10)?.status).toBe('due')
    const afterSelection = selectAdaptiveReviewQuestions(p, progress, [q1, q2], {
      limit: 1,
      nowMs: afterDueMs,
      stats: afterStats,
    })
    expect(afterSelection.dueKpCount).toBe(1)
    expect(afterSelection.dueQuestionCount).toBe(1)
  })

  it('prioritizes the current wrong question inside a large weak KP and exits weak after its next-day recheck', () => {
    const q1 = question(1, [11])
    const q2 = question(2, [11])
    const q3 = question(3, [11])
    const p = pack([q1, q2, q3], [kp(11, 'topic')])
    const wrongOnly = {
      ...createEmptyProgress(),
      settledRuns: { r1: run('r1', BASE, [item(1, false)]) },
    }
    const before = buildKnowledgePointAdaptiveStats(p, wrongOnly, BASE + DAY)
    expect(before.get(11)?.status).toBe('weak')
    const selection = selectAdaptiveReviewQuestions(p, wrongOnly, p.questions, { limit: 1, nowMs: BASE + DAY })
    expect(selection.questions.map((q) => q.id)).toEqual([1])

    const corrected = {
      ...wrongOnly,
      settledRuns: {
        ...wrongOnly.settledRuns,
        r2: run('r2', BASE + DAY, [item(1, true)]),
      },
    }
    const after = buildKnowledgePointAdaptiveStats(p, corrected, BASE + DAY + 1)
    expect(after.get(11)?.status).not.toBe('weak')
  })

  it('ignores replay history for questions isolated after an earlier wrong attempt', () => {
    const q1 = { ...question(1, [11]), isolated: true }
    const q2 = question(2, [11])
    const p = pack([q1, q2], [kp(11, 'topic')])
    const progress = {
      ...createEmptyProgress(),
      settledRuns: { r1: run('r1', BASE, [item(1, false)]) },
    }
    const stats = buildKnowledgePointAdaptiveStats(p, progress, BASE + DAY)
    expect(stats.get(11)?.attemptCount).toBe(0)
    expect(stats.get(11)?.status).toBe('unseen')
  })

  it('advances a single-question KP from a 1-day loop to the 3-day validation interval', () => {
    const q1 = question(1, [11])
    const p = pack([q1], [kp(11, 'topic')])
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(1, false)]),
        r2: run('r2', BASE + DAY, [item(1, true)]),
        r3: run('r3', BASE + 4 * DAY, [item(1, true)]),
      },
    }
    const stats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 4 * DAY)
    const stat = stats.get(11)
    expect(stat?.intervalDays).toBe(3)
    expect(stat?.nextReviewAt).toBe(BASE + 7 * DAY)
    expect(stat?.validationSteps).toBeGreaterThanOrEqual(2)
  })
})
