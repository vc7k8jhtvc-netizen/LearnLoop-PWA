import { describe, expect, it } from 'vitest'
import { createEmptyProgress } from '../lib/merge'
import { buildSubjectStats, buildYearSummaries } from '../lib/stats'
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
})
