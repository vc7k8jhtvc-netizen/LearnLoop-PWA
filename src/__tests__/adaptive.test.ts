import { describe, expect, it } from 'vitest'
import { MAX_REVIEW_TIMER_DELAY_MS, computeReviewTimerDelayMs } from '../hooks/useReviewRefreshClock'
import {
  adaptiveReviewEmptyHint,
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

function multiQuestion(id: number, kpIds: number[], canonicalId = id): Question {
  return {
    id,
    canonicalId,
    sourceKey: `fire-technical|2026|MQ${id}`,
    year: '2026',
    questionNo: id,
    sourceLabel: `2026年真题 第${id}题`,
    type: 'multiple_choice',
    stem: `多选题干${id}`,
    options: [
      { id: 'A', text: '正确A' },
      { id: 'B', text: '正确B' },
      { id: 'C', text: '正确C' },
      { id: 'D', text: '错误D' },
    ],
    correctOptionIds: ['A', 'B', 'C'],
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

function multiItem(questionId: number, selected: string[], canonicalId = questionId): SettledItem {
  const isCorrect = selected.length === 3 && selected.every((opt) => ['A', 'B', 'C'].includes(opt))
  const isOmission = !isCorrect && selected.length > 0 && selected.every((opt) => ['A', 'B', 'C'].includes(opt))
  return {
    questionId,
    canonicalId,
    selected,
    correctOptionIds: ['A', 'B', 'C'],
    outcome: isCorrect ? 'correct' : isOmission ? 'omission' : 'wrong',
    earnedScore: isCorrect ? 2 : isOmission ? selected.length * 0.5 : 0,
    maxScore: 2,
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
  const omissionCount = items.filter((entry) => entry.outcome === 'omission').length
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
    totalScore: items.reduce((sum, entry) => sum + entry.earnedScore, 0),
    maxScore: items.reduce((sum, entry) => sum + entry.maxScore, 0),
    correctCount,
    omissionCount,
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
    expect(stats.get(10)?.memoryStage).toBe('relearning')
    expect(stats.get(10)?.coverageRatio).toBe(0.5)
    expect(findNextAdaptiveRefreshAt(stats, now)).toBe(BASE + DAY)
  })

  it('assigns one primary KP, enforces due-gating, and graduates small KPs beyond 3 days', () => {
    const q1 = question(1, [10, 11])
    const q2 = question(2, [11])
    const p = pack([q1, q2], [kp(10, 'section'), kp(11, 'topic')])
    expect(getPrimaryKnowledgePointId(p, q1)).toBe(11)

    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(1, false), item(2, true)]),
        // Day 1 (after nextReviewAt): retrying exact wrong question q1 does NOT advance validation; defers to Day 2
        r2: run('r2', BASE + DAY + 10, [item(1, true)]),
        // Day 2 (after nextReviewAt): different question q2 advances validation step 1 (3 days) -> nextReviewAt = Day 5
        r3: run('r3', BASE + 2 * DAY + 20, [item(2, true)]),
        // Day 5 (after nextReviewAt): all 2 available questions validated; rotates pool and climbs to step 2 (7 days)
        r4: run('r4', BASE + 5 * DAY + 30, [item(1, true)]),
      },
    }

    const midStats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 10 * DAY)
    const midStat = midStats.get(11)
    expect(midStat?.distinctAnswered).toBe(2)
    expect(midStat?.coverageRatio).toBe(1)
    expect(midStat?.validationSteps).toBe(2)
    expect(midStat?.intervalDays).toBe(7)
    expect(midStat?.validationQuestionIds).toEqual([1])
    expect(midStat?.nextReviewAt).toBe(BASE + 12 * DAY + 31)
    expect(midStat?.isDue).toBe(false)
    expect(midStat?.status).toBe('stable')
    expect(midStat?.memoryStage).toBe('review')

    const dueStats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 13 * DAY)
    expect(dueStats.get(11)?.isDue).toBe(true)
    expect(dueStats.get(11)?.status).toBe('due')
  })

  it('prevents early reviews before nextReviewAt from inflating long intervals (due-gating)', () => {
    const questions = [1, 2, 3, 4, 5].map((id) => question(id, [11]))
    const p = pack(questions, [kp(11, 'topic')])
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        // Day 0: step 1 -> 1d (due at Day 1 + 1)
        r1: run('r1', BASE, [item(1, true)]),
        // Day 1 (due): step 2 -> 3d (due at Day 4 + 11)
        r2: run('r2', BASE + DAY + 10, [item(2, true)]),
        // Day 2 & Day 3 (EARLY, before Day 4): record coverage only, must NOT advance interval!
        r3: run('r3', BASE + 2 * DAY + 20, [item(3, true)]),
        r4: run('r4', BASE + 3 * DAY + 30, [item(4, true)]),
        // Day 4 (due): step 3 -> 7d (NOT 30d!)
        r5: run('r5', BASE + 4 * DAY + 40, [item(5, true)]),
      },
    }

    const stats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 5 * DAY)
    const stat = stats.get(11)
    expect(stat?.distinctAnswered).toBe(5)
    expect(stat?.coverageRatio).toBe(1)
    expect(stat?.validationSteps).toBe(3)
    expect(stat?.intervalDays).toBe(7)
    expect(stat?.memoryStage).toBe('review')
  })

  it.each([true, false])(
    'advances from the actual interval once question coverage is sufficient (initially correct: %s)',
    (initiallyCorrect) => {
      const questions = [1, 2, 3, 4, 5].map((id) => question(id, [11]))
      const p = pack(questions, [kp(11, 'topic')])
      const progress = createEmptyProgress()
      progress.settledRuns.r0 = run('r0', BASE, [item(1, initiallyCorrect)])
      let reviewAt = BASE + DAY + Number(initiallyCorrect)
      // A weak point first rechecks the missed question before validating on a variant.
      const expectedIntervals = initiallyCorrect ? [3, 3, 3, 7, 14, 30] : [1, 3, 3, 3, 7, 14, 30]

      for (const [index, intervalDays] of expectedIntervals.entries()) {
        const { questions: selected } = selectAdaptiveReviewQuestions(p, progress, questions, {
          limit: 1,
          nowMs: reviewAt,
        })
        expect(selected).toHaveLength(1)
        const id = `r${index + 1}`
        progress.settledRuns[id] = run(id, reviewAt, [item(selected[0].id, true)])
        const stat = buildKnowledgePointAdaptiveStats(p, progress, reviewAt).get(11)!
        expect(stat.nextReviewAt).toBe(reviewAt + intervalDays * DAY + 1)
        expect(stat.intervalDays).toBe(intervalDays)
        reviewAt = stat.nextReviewAt!
      }
    },
  )

  it('blocks same-day retry after wrong answer from advancing validation and schedules cross-day check for tomorrow (P1-06)', () => {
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

    const sameDayStats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 3000)
    const sameDayStat = sameDayStats.get(11)
    expect(sameDayStat?.validationSteps).toBe(0)
    expect(sameDayStat?.validationQuestionIds).toEqual([1])
    expect(sameDayStat?.isDue).toBe(false)
    expect(sameDayStat?.nextReviewAt).toBe(BASE + 2000 + DAY + 1)

    // Becomes due the next day for genuine cross-day memory verification
    const nextDayStats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 2000 + DAY + 1)
    expect(nextDayStats.get(11)?.isDue).toBe(true)
    expect(nextDayStats.get(11)?.status).toBe('due')
  })

  it('strictly enforces same-question cooldown instead of re-serving a wrong question 1 minute later', () => {
    const q1 = question(1, [11])
    const p = pack([q1], [kp(11, 'topic')])
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(1, false)]),
      },
    }

    // 1 minute after getting q1 wrong: still within 1-day cooldown -> must NOT appear in Today's Review
    const oneMinuteLater = selectAdaptiveReviewQuestions(p, progress, [q1], {
      limit: 15,
      nowMs: BASE + 60_000,
    })
    expect(oneMinuteLater.questions).toHaveLength(0)
    expect(oneMinuteLater.weakKpCount).toBe(1)
    expect(oneMinuteLater.shortfall).toBe(0)

    // After 1-day cooldown expires: q1 becomes eligible
    const nextDay = selectAdaptiveReviewQuestions(p, progress, [q1], {
      limit: 15,
      nowMs: BASE + DAY,
    })
    expect(nextDay.questions.map((q) => q.id)).toEqual([1])
    expect(nextDay.weakQuestionCount).toBe(1)
  })

  it('does not replace cooling wrong questions with unseen or already-correct questions in the same weak KP (P2-6)', () => {
    const q1 = question(1, [11])
    const q2 = question(2, [11])
    const q3 = question(3, [11])
    const p = pack([q1, q2, q3], [kp(11, 'topic')])
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(1, false), item(2, true)]),
      },
    }

    // 当前错题全部处于冷却期：同考点未做过的新题与已答对题都不能占用名额。
    const cooling = selectAdaptiveReviewQuestions(p, progress, p.questions, {
      limit: 15,
      nowMs: BASE + 60_000,
    })
    expect(cooling.questions).toHaveLength(0)
    expect(cooling.weakKpCount).toBe(1)
    expect(cooling.shortfall).toBe(0)
    expect(cooling.cooldownRemainingMs).toBe(DAY - 60_000)
    expect(adaptiveReviewEmptyHint(cooling)).toContain('冷却结束后可再次巩固')

    const afterCooldown = selectAdaptiveReviewQuestions(p, progress, p.questions, {
      limit: 15,
      nowMs: BASE + DAY,
    })
    expect(afterCooldown.questions.map((q) => q.id)).toEqual([1])
    expect(afterCooldown.weakQuestionCount).toBe(1)
  })

  it('keeps multi-question weak KPs empty during cooldown instead of dispatching ten fresh questions (P2-6)', () => {
    const questions = [1, 2, 3, 4, 5].map((id) => question(id, [11]))
    const p = pack(questions, [kp(11, 'topic')])
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(1, false), item(2, false), item(3, false)]),
      },
    }

    const cooling = selectAdaptiveReviewQuestions(p, progress, p.questions, {
      limit: 15,
      nowMs: BASE + 60_000,
    })
    expect(cooling.questions).toHaveLength(0)
    expect(cooling.weakKpCount).toBe(1)
    expect(cooling.shortfall).toBe(0)
    expect(cooling.cooldownRemainingMs).toBe(DAY - 60_000)
    expect(adaptiveReviewEmptyHint(cooling)).toContain('冷却结束后可再次巩固')

    // 冷却结束后只派发 3 道错题，未做过的 q4/q5 不会被补入。
    const ready = selectAdaptiveReviewQuestions(p, progress, p.questions, {
      limit: 15,
      nowMs: BASE + DAY,
    })
    expect(ready.questions.map((q) => q.id)).toEqual([1, 2, 3])
    expect(ready.weakQuestionCount).toBe(3)
  })

  it('unlocks weak wrong questions gradually as each cooldown expires (P2-6)', () => {
    const questions = [1, 2, 3].map((id) => question(id, [11]))
    const p = pack(questions, [kp(11, 'topic')])
    const laterWrongAt = BASE + 12 * 60 * 60 * 1000
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(1, false)]),
        r2: run('r2', laterWrongAt, [item(2, false)]),
      },
    }

    const partial = selectAdaptiveReviewQuestions(p, progress, p.questions, {
      limit: 15,
      nowMs: BASE + DAY + 1,
    })
    expect(partial.questions.map((q) => q.id)).toEqual([1])

    const allReady = selectAdaptiveReviewQuestions(p, progress, p.questions, {
      limit: 15,
      nowMs: laterWrongAt + DAY,
    })
    expect(allReady.questions.map((q) => q.id)).toEqual([1, 2])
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

  it('returns zero review questions for a brand-new learner instead of pulling unlearned chapters', () => {
    const questions = [1, 2, 3, 4, 5].map((id) => question(id, [id * 10]))
    const points = [10, 20, 30, 40, 50].map((id) => kp(id))
    const p = pack(questions, points)
    const progress = createEmptyProgress()

    const selection = selectAdaptiveReviewQuestions(p, progress, questions, {
      limit: 15,
      nowMs: BASE,
    })

    expect(selection.questions).toHaveLength(0)
    expect(selection.weakQuestionCount).toBe(0)
    expect(selection.dueQuestionCount).toBe(0)
    expect(selection.coverageQuestionCount).toBe(0)
    expect(selection.maintenanceQuestionCount).toBe(0)
    expect(selection.coverageKpCount).toBe(5)
    expect(selection.shortfall).toBe(0)
  })

  it('selects strictly weak and due learned KPs on demand without padding from unseen or fresh KPs (P2-2)', () => {
    const q1 = question(1, [10])
    const q2 = question(2, [20])
    const q3 = question(3, [30])
    const q4 = question(4, [40])
    const p = pack([q1, q2, q3, q4], [kp(10), kp(20), kp(30), kp(40)])
    const now = BASE + 10 * DAY
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        weak: run('weak', now - DAY, [item(1, false)]),
        // The first scheduled review and the same-question cooldown have both elapsed.
        due: run('due', now - DAY - 1, [item(2, true)]),
        fresh: run('fresh', now - 1000, [item(4, true)]),
      },
    }

    const stats = buildKnowledgePointAdaptiveStats(p, progress, now)
    const selection = selectAdaptiveReviewQuestions(p, progress, [q1, q2, q3, q4], {
      limit: 15,
      nowMs: now,
      stats,
    })

    // Only weak (q1) and due (q2) are returned; unseen (q3) and fresh non-due (q4) are excluded
    expect(selection.questions.map((entry) => entry.id)).toEqual([1, 2])
    expect(selection.weakQuestionCount).toBe(1)
    expect(selection.dueQuestionCount).toBe(1)
    expect(selection.coverageQuestionCount).toBe(0)
    expect(selection.maintenanceQuestionCount).toBe(0)
    expect(selection.weakKpCount).toBe(1)
    expect(selection.dueKpCount).toBe(1)
    expect(selection.coverageKpCount).toBe(1)
    expect(selection.insufficientData).toBe(true)
    expect(selection.shortfall).toBe(0)

    const singleSelection = selectAdaptiveReviewQuestions(p, progress, [q1, q2, q3, q4], {
      limit: 1,
      nowMs: now,
      stats,
    })
    expect(singleSelection.questions.map((entry) => entry.id)).toEqual([1])
    expect(singleSelection.weakQuestionCount).toBe(1)
    expect(singleSelection.dueQuestionCount).toBe(0)
  })

  it('steps back one interval tier on multiple-choice omission instead of resetting to 1 day', () => {
    const q1 = multiQuestion(1, [11])
    const q2 = multiQuestion(2, [11])
    const p = pack([q1, q2], [kp(11, 'topic')])
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        // Build up to maintenance validationSteps = 4 (14-day interval):
        // Day 0: step 1 (1d), Day 1+: step 2 (3d), Day 4+: step 3 (7d), Day 11+: step 4 (14d)
        r1: run('r1', BASE, [multiItem(1, ['A', 'B', 'C'])]),
        r2: run('r2', BASE + DAY + 10, [multiItem(2, ['A', 'B', 'C'])]),
        r3: run('r3', BASE + 4 * DAY + 20, [multiItem(1, ['A', 'B', 'C'])]),
        r4: run('r4', BASE + 11 * DAY + 30, [multiItem(2, ['A', 'B', 'C'])]),
        // Day 25+: partial-credit omission on q1 normalizes maintenance step 4 -> 3, then -2 -> 1 (3d base)
        r5: run('r5', BASE + 25 * DAY + 40, [multiItem(1, ['A', 'B'])]),
      },
    }

    const afterOmission = buildKnowledgePointAdaptiveStats(p, progress, BASE + 26 * DAY + 50)
    expect(afterOmission.get(11)?.status).toBe('weak')
    expect(afterOmission.get(11)?.memoryStage).toBe('relearning')
    expect(afterOmission.get(11)?.validationSteps).toBe(1)

    // Day 26+: answering q1 & q2 correctly steps to validationSteps = 2 -> 7 days (one tier below 14 days)
    const recovered = {
      ...progress,
      settledRuns: {
        ...progress.settledRuns,
        r6: run('r6', BASE + 26 * DAY + 50, [multiItem(1, ['A', 'B', 'C']), multiItem(2, ['A', 'B', 'C'])]),
      },
    }
    const afterRecovery = buildKnowledgePointAdaptiveStats(p, recovered, BASE + 27 * DAY)
    expect(afterRecovery.get(11)?.validationSteps).toBe(2)
    expect(afterRecovery.get(11)?.intervalDays).toBe(7)
    expect(afterRecovery.get(11)?.status).toBe('stable')
    expect(afterRecovery.get(11)?.memoryStage).toBe('review')

    // Advancing to 30d (step 4 in VALIDATION_INTERVALS) then hitting another omission drops 4 -> 2, recovering to 14d (step 3)
    const at30d = {
      ...recovered,
      settledRuns: {
        ...recovered.settledRuns,
        r7: run('r7', BASE + 33 * DAY + 60, [multiItem(1, ['A', 'B', 'C'])]),
        r8: run('r8', BASE + 47 * DAY + 70, [multiItem(2, ['A', 'B', 'C'])]),
      },
    }
    expect(buildKnowledgePointAdaptiveStats(p, at30d, BASE + 48 * DAY).get(11)?.intervalDays).toBe(30)
    const after30dOmission = {
      ...at30d,
      settledRuns: {
        ...at30d.settledRuns,
        r9: run('r9', BASE + 77 * DAY + 80, [multiItem(1, ['A', 'B'])]),
        r10: run('r10', BASE + 78 * DAY + 90, [multiItem(1, ['A', 'B', 'C']), multiItem(2, ['A', 'B', 'C'])]),
      },
    }
    const recoveredFrom30d = buildKnowledgePointAdaptiveStats(p, after30dOmission, BASE + 79 * DAY)
    expect(recoveredFrom30d.get(11)?.validationSteps).toBe(3)
    expect(recoveredFrom30d.get(11)?.intervalDays).toBe(14)
    expect(recoveredFrom30d.get(11)?.memoryStage).toBe('maintenance')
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

    // The point's due date activates the review even when the question cooldown ends earlier.
    const nextRefresh = findNextAdaptiveRefreshAt(beforeStats, beforeDueMs)
    expect(nextRefresh).toBe(statBefore.nextReviewAt)
    expect(computeReviewTimerDelayMs(nextRefresh, beforeDueMs)).toBe(10_051)

    // Long 30-day intervals are clamped below 32-bit setTimeout overflow
    const thirtyDaysLater = t0 + 30 * DAY
    const clampedDelay = computeReviewTimerDelayMs(thirtyDaysLater, t0)
    expect(clampedDelay).toBe(MAX_REVIEW_TIMER_DELAY_MS)
    expect(clampedDelay!).toBeLessThan(2_147_483_647)
    expect(computeReviewTimerDelayMs(null, t0)).toBeNull()

    // Crossing nextReviewAt promotes KP to due and prefers unseen q2.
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
    expect(afterSelection.questions.map((q) => q.id)).toEqual([2])
  })

  it('refreshes an already-due single-question point when an early attempt leaves its question on cooldown', () => {
    const q1 = question(1, [11])
    const p = pack([q1], [kp(11, 'topic')])
    const earlyAttemptAt = BASE + DAY / 2
    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(1, true)]),
        r2: run('r2', earlyAttemptAt, [item(1, true)]),
      },
    }
    const dueAt = BASE + DAY + 1
    const readyAt = earlyAttemptAt + DAY
    const stats = buildKnowledgePointAdaptiveStats(p, progress, dueAt)
    expect(stats.get(11)?.isDue).toBe(true)
    expect(findNextAdaptiveRefreshAt(stats, dueAt)).toBe(readyAt)
    expect(selectAdaptiveReviewQuestions(p, progress, p.questions, { nowMs: readyAt - 1 }).questions).toEqual([])
    expect(selectAdaptiveReviewQuestions(p, progress, p.questions, { nowMs: readyAt }).questions).toEqual([q1])
  })

  it('prefers a question outside the current validation cycle even when both were already seen', () => {
    const q1 = question(1, [11])
    const q2 = question(2, [11])
    const p = pack([q1, q2], [kp(11, 'topic')])
    const progress = {
      ...createEmptyProgress(),
      settledRuns: { r1: run('r1', BASE, [item(1, true), item(2, true)]) },
    }
    const dueAt = BASE + DAY + 1
    expect(selectAdaptiveReviewQuestions(p, progress, p.questions, { nowMs: dueAt }).questions).toEqual([q2])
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
    expect(stats.get(11)?.memoryStage).toBe('unseen')
    expect(stats.get(11)?.coverageRatio).toBe(0)
  })

  it.each([true, false])(
    'serves a single-question KP at each scheduled interval (initially correct: %s)',
    (initiallyCorrect) => {
      const q1 = question(1, [11])
      const p = pack([q1], [kp(11, 'topic')])
      const progress = createEmptyProgress()
      progress.settledRuns.r0 = run('r0', BASE, [item(1, initiallyCorrect)])
      let reviewAt = BASE + DAY + Number(initiallyCorrect)

      for (const [index, intervalDays] of [3, 7, 14, 30, 30].entries()) {
        expect(selectAdaptiveReviewQuestions(p, progress, p.questions, { nowMs: reviewAt - 1 }).questions).toEqual([])
        const { questions } = selectAdaptiveReviewQuestions(p, progress, p.questions, { nowMs: reviewAt })
        expect(questions).toEqual([q1])
        const id = `r${index + 1}`
        progress.settledRuns[id] = run(id, reviewAt, [item(questions[0].id, true)])
        const stat = buildKnowledgePointAdaptiveStats(p, progress, reviewAt).get(11)!
        expect(stat.intervalDays).toBe(intervalDays)
        expect(stat.nextReviewAt).toBe(reviewAt + intervalDays * DAY + 1)
        reviewAt = stat.nextReviewAt!
      }
    },
  )

  it('aggregates same-run same-KP outcomes deterministically regardless of item order', () => {
    const q1 = multiQuestion(1, [11])
    const q2 = multiQuestion(2, [11])
    const p = pack([q1, q2], [kp(11, 'topic')])

    // Wrong answer dominates correct answers in the same run: one reset, no order dependence.
    const wrongRunItems = [multiItem(1, ['A', 'B', 'C']), multiItem(2, ['D'])]
    const wrongForward = buildKnowledgePointAdaptiveStats(
      p,
      { settledRuns: { r1: run('r1', BASE, wrongRunItems) } },
      BASE + 1,
    ).get(11)!
    const wrongReversed = buildKnowledgePointAdaptiveStats(
      p,
      { settledRuns: { r1: run('r1', BASE, [...wrongRunItems].reverse()) } },
      BASE + 1,
    ).get(11)!
    expect(wrongReversed).toEqual(wrongForward)
    expect(wrongForward.validationSteps).toBe(0)
    expect(wrongForward.intervalDays).toBe(1)
    expect(wrongForward.validationQuestionIds).toEqual([2])
    expect(wrongForward.latestOutcome).toBe('wrong')
    expect(wrongForward.wrongCount).toBe(1)
    expect(wrongForward.attemptCount).toBe(2)

    // Omission dominates a correct answer in the same run: one downgrade, no advancement.
    const r1Time = BASE
    const r2Time = BASE + DAY + 10
    const r3Time = BASE + 4 * DAY + 20
    const r4Time = BASE + 11 * DAY + 30
    const r5Time = BASE + 25 * DAY + 40
    const baseRuns = {
      r1: run('r1', r1Time, [multiItem(1, ['A', 'B', 'C'])]),
      r2: run('r2', r2Time, [multiItem(2, ['A', 'B', 'C'])]),
      r3: run('r3', r3Time, [multiItem(1, ['A', 'B', 'C'])]),
      r4: run('r4', r4Time, [multiItem(2, ['A', 'B', 'C'])]),
    }
    const mixedItems = [multiItem(1, ['A', 'B', 'C']), multiItem(2, ['A', 'B'])]
    const forward = buildKnowledgePointAdaptiveStats(
      p,
      { settledRuns: { ...baseRuns, r5: run('r5', r5Time, mixedItems) } },
      r5Time + 1,
    ).get(11)!
    const reversed = buildKnowledgePointAdaptiveStats(
      p,
      { settledRuns: { ...baseRuns, r5: run('r5', r5Time, [...mixedItems].reverse()) } },
      r5Time + 1,
    ).get(11)!
    expect(reversed).toEqual(forward)
    expect(forward.validationSteps).toBe(1)
    expect(forward.intervalDays).toBe(3)
    expect(forward.validationQuestionIds).toEqual([2])
    expect(forward.status).toBe('weak')
  })

  it('explains an empty adaptive review queue instead of showing nothing (new learner / cooldown / calm)', () => {
    const questions = [1, 2, 3, 4, 5].map((id) => question(id, [id * 10]))
    const p = pack(
      questions,
      [10, 20, 30, 40, 50].map((id) => kp(id)),
    )
    const empty = selectAdaptiveReviewQuestions(p, createEmptyProgress(), questions, { nowMs: BASE })
    expect(empty.questions).toHaveLength(0)
    expect(adaptiveReviewEmptyHint(empty)).toBe('今日温故暂无任务：先完成一组练习，薄弱和到期考点会在这里安排复习')

    const wrong = { ...createEmptyProgress(), settledRuns: { r1: run('r1', BASE, [item(1, false)]) } }
    const cooling = selectAdaptiveReviewQuestions(p, wrong, questions, { nowMs: BASE + 60_000 })
    expect(cooling.questions).toHaveLength(0)
    expect(adaptiveReviewEmptyHint(cooling)).toContain('冷却结束后可再次巩固')

    // Practiced at 23:00 Beijing time, checked next morning at 09:00 Beijing time (still inside 24h cooldown)
    const lateNight = Date.UTC(2026, 2, 1, 15, 0, 0) // 2026-03-01 23:00 UTC+8
    const nextMorning = Date.UTC(2026, 2, 2, 1, 0, 0) // 2026-03-02 09:00 UTC+8
    const lateWrong = { ...createEmptyProgress(), settledRuns: { r1: run('r1', lateNight, [item(1, false)]) } }
    const crossDayCooling = selectAdaptiveReviewQuestions(p, lateWrong, questions, { nowMs: nextMorning })
    expect(crossDayCooling.questions).toHaveLength(0)
    expect(crossDayCooling.cooldownSameBeijingDay).toBe(false)
    expect(adaptiveReviewEmptyHint(crossDayCooling)).toBe(
      '今日温故暂无任务：待修复/到期考点仍在 24 小时冷却期内，约 14 小时后可再次巩固',
    )

    expect(adaptiveReviewEmptyHint({ ...empty, insufficientData: false, weakKpCount: 0, dueKpCount: 0 })).toBe(
      '今日温故暂无任务：目前没有待修复或到期的考点',
    )
    expect(adaptiveReviewEmptyHint({ ...empty, questions: [questions[0]] })).toBeUndefined()
  })
})
