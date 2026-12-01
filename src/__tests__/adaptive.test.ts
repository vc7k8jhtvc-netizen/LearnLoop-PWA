import { describe, expect, it } from 'vitest'
import {
  buildKnowledgePointAdaptiveStats,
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

function question(id: number, kpIds: number[]): Question {
  return {
    id,
    canonicalId: id,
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

function item(questionId: number, correct: boolean): SettledItem {
  return {
    questionId,
    canonicalId: questionId,
    selected: [correct ? 'A' : 'B'],
    correctOptionIds: ['A'],
    outcome: correct ? 'correct' : 'wrong',
    earnedScore: correct ? 1 : 0,
    maxScore: 1,
    note: '',
    noteUpdatedAt: 0,
  }
}

function run(id: string, settledAt: number, items: SettledItem[]): SettledRun {
  const correctCount = items.filter((entry) => entry.outcome === 'correct').length
  const wrongCount = items.filter((entry) => entry.outcome === 'wrong').length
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
    skippedCount: 0,
    startedAt: settledAt - 100,
    settledAt,
    updatedAt: settledAt,
  }
}

describe('knowledge-point adaptive scheduling', () => {
  it('assigns one primary KP and only advances validation with different questions on different days', () => {
    const q1 = question(1, [10, 11])
    const q2 = question(2, [11])
    const p = pack([q1, q2], [kp(10, 'section'), kp(11, 'topic')])
    expect(getPrimaryKnowledgePointId(p, q1)).toBe(11)

    const progress = {
      ...createEmptyProgress(),
      settledRuns: {
        r1: run('r1', BASE, [item(1, false), item(2, true)]),
        r2: run('r2', BASE + DAY, [item(1, true)]),
        r3: run('r3', BASE + 2 * DAY, [item(2, true)]),
        r4: run('r4', BASE + 3 * DAY, [item(1, true)]),
      },
    }

    const stats = buildKnowledgePointAdaptiveStats(p, progress, BASE + 7 * DAY)
    const stat = stats.get(11)
    expect(stat?.distinctAnswered).toBe(2)
    expect(stat?.validationSteps).toBe(2)
    expect(stat?.intervalDays).toBe(3)
    expect(stat?.nextReviewAt).toBe(BASE + 5 * DAY + 1)
    expect(stat?.isDue).toBe(true)
    expect(stat?.status).toBe('due')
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

  it('selects weak, due and unseen knowledge points before maintenance', () => {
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
  })
})
