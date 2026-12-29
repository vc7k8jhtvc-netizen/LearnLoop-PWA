import { describe, expect, it } from 'vitest'
import type { ActiveRun, CanonicalQuestionStat, Question, SettledRun, SubjectPack, SyncableProgress } from '../types'
import { createEmptyProgress, mergeProgress, restoreProgressFromBackup } from '../lib/merge'
import { preserveNewerLocalRunsAgainstTombstones } from '../lib/githubSync/postClearPromote'
import { buildYearSummaries } from '../lib/stats'
import { AI_GRADING_PROMPT_BUDGET_CHARS } from '../lib/aiBudget'
import { buildReviewPrompt } from '../lib/prompt'
import { isAiConfigReady, sanitizeAiConfig } from '../lib/aiConfig'
import { splitMaskableTableCell } from '../lib/tableMask'
import { scoreAnswer } from '../lib/scoring'
import { validateSettledRun } from '../lib/sanitize/validateRuns'

function makeQuestion(overrides: Partial<Question> & Pick<Question, 'id'>): Question {
  const { id, ...rest } = overrides
  return {
    id,
    canonicalId: id,
    sourceKey: `test|2026|Q${id}`,
    year: '2026',
    questionNo: id,
    sourceLabel: `2026年真题 第${id}题`,
    type: 'single_choice',
    stem: `测试题干 ${overrides.id}`,
    options: [
      { id: 'A', text: '选项 A' },
      { id: 'B', text: '选项 B' },
    ],
    correctOptionIds: ['A'],
    explanation: '测试解析',
    kpIds: [],
    ...rest,
  }
}

function makeSettled(id: string, questionIds: number[]): SettledRun {
  return {
    id,
    subjectCode: 'test_subject',
    title: '测试卷',
    subtitle: '共 1 题',
    scopeKind: 'annual',
    paperYear: '2026',
    isFullPaper: true,
    mode: 'exam',
    questionIds,
    items: questionIds.map((questionId) => ({
      questionId,
      canonicalId: questionId,
      questionType: 'single_choice',
      selected: ['A'],
      correctOptionIds: ['A'],
      outcome: 'correct',
      earnedScore: 1,
      maxScore: 1,
      note: '',
      noteUpdatedAt: 0,
    })),
    totalScore: questionIds.length,
    maxScore: questionIds.length,
    correctCount: questionIds.length,
    omissionCount: 0,
    wrongCount: 0,
    skippedCount: 0,
    startedAt: 100,
    settledAt: 200,
    updatedAt: 200,
  }
}

describe('audit batch 5 regressions', () => {
  it('preserves explicit backup restores and newer local drafts across remote tombstones', () => {
    const draft: ActiveRun = {
      id: 'draft-1',
      subjectCode: 'test_subject',
      title: '草稿',
      subtitle: '',
      scopeKind: 'annual',
      mode: 'study',
      questionIds: [1],
      currentIndex: 0,
      drafts: {},
      createdAt: 100,
      updatedAt: 200,
    }
    const backup: SyncableProgress = {
      ...createEmptyProgress(),
      activeRuns: { 'draft-1': { ...draft, updatedAt: 400 } },
      settledRuns: { 'settled-1': { ...makeSettled('settled-1', [1]), updatedAt: 400 } },
    }
    const restored = restoreProgressFromBackup(createEmptyProgress(), backup, 500).progress
    const remote: SyncableProgress = {
      ...createEmptyProgress(),
      deletedRunIds: { 'draft-1': 300, 'settled-1': 300 },
    }
    // Backup restores keep original timestamps: only runs newer than the tombstone survive protection.
    const preserved = preserveNewerLocalRunsAgainstTombstones(restored, remote)
    expect(preserved.restoredRunIds?.['settled-1']).toBe(301)
    const merged = mergeProgress(preserved, remote)
    expect(merged.settledRuns['settled-1']).toBeDefined()
    expect(Object.values(merged.activeRuns)).toHaveLength(1)
    expect(Object.values(merged.activeRuns)[0]?.id).not.toBe('draft-1')

    const olderBackup: SyncableProgress = {
      ...createEmptyProgress(),
      activeRuns: { 'draft-1': draft },
      settledRuns: { 'settled-1': makeSettled('settled-1', [1]) },
    }
    const restoredOlder = restoreProgressFromBackup(createEmptyProgress(), olderBackup, 500).progress
    expect(mergeProgress(restoredOlder, remote).settledRuns['settled-1']).toBeUndefined()
  })

  it('splits multiple 2022 sittings and never counts a partial run as a full paper', () => {
    const pack: SubjectPack = {
      schemaVersion: 1,
      exportedAt: '2026-12-26',
      baseline: 'test',
      subject: { code: 'test_subject', name: '测试科目', shortName: '测试', exam: '测试考试' },
      years: ['2022'],
      knowledgePoints: [],
      questions: [
        makeQuestion({ id: 1, year: '2022', paperKey: '2022-10', paperLabel: '2022年10月' }),
        makeQuestion({ id: 2, year: '2022', paperKey: '2022-10', paperLabel: '2022年10月' }),
        makeQuestion({ id: 3, year: '2022', paperKey: '2022-11', paperLabel: '2022年11月' }),
        makeQuestion({ id: 4, year: '2022', paperKey: '2022-11', paperLabel: '2022年11月' }),
      ],
    }
    const emptyStats = new Map<number, CanonicalQuestionStat>()
    const summaries = buildYearSummaries(pack, createEmptyProgress(), emptyStats)
    expect(summaries.map((item) => [item.key, item.eligibleCount, item.title])).toEqual([
      ['2022-10', 2, '2022年10月真题卷'],
      ['2022-11', 2, '2022年11月真题卷'],
    ])
    const partial = makeSettled('partial', [1])
    partial.subjectCode = 'test_subject'
    partial.paperYear = '2022-10'
    partial.isFullPaper = true
    const withPartial = { ...createEmptyProgress(), settledRuns: { partial } }
    const partialSummary = buildYearSummaries(pack, withPartial, emptyStats)[0]
    expect(partialSummary.latestFullRun).toBeUndefined()
    expect(partialSummary.latestSubsetRun?.run.id).toBe('partial')
  })

  it('includes question, option, and explanation image context in AI prompts', () => {
    const q = makeQuestion({
      id: 99,
      stem: '如图所示，选择正确接线方式。',
      options: [
        {
          id: 'A',
          text: '选项 A 接线图',
          imagePath: 'data/images/test_a.webp',
          imageAltText: 'TN-S 五线制接线图',
        },
        { id: 'B', text: '选项 B 接线图' },
      ],
      imagePaths: ['data/images/stem.webp'],
      imageAltTexts: ['题干系统示意图'],
      explanationImagePaths: ['data/images/explanation.webp'],
      explanationImageAltTexts: ['解析对照表'],
    })
    const prompt = buildReviewPrompt({
      subjectName: '测试科目',
      runTitle: '测试卷',
      entries: [
        {
          index: 0,
          question: q,
          selected: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          reviewNote: '',
        },
      ],
      kpById: new Map(),
    })
    expect(prompt).toContain('题干系统示意图')
    expect(prompt).toContain('TN-S 五线制接线图')
    expect(prompt).toContain('解析对照表')
    expect(prompt).toContain('题干图示说明')
    expect(prompt).toContain('解析图示说明')
  })

  it('uses one pooled budget for grading prompts instead of rejecting a valid skewed batch', () => {
    const base = makeQuestion({ id: 500, type: 'short_answer', options: [], correctOptionIds: [], maxScore: 4 })
    const entries = [15000, 100, 100].map((length, index) => ({
      index,
      question: { ...base, id: 500 + index, canonicalId: 500 + index },
      selected: [] as string[],
      outcome: 'wrong' as const,
      earnedScore: 0,
      maxScore: 4,
      gradingStatus: 'pending' as const,
      textAnswer: '甲'.repeat(length),
      note: '',
      reviewNote: '',
    }))
    const prompt = buildReviewPrompt({
      subjectName: '测试科目',
      runTitle: '测试卷',
      entries,
      kpById: new Map(),
      gradingRunId: 'audit-run',
    })
    expect(prompt.length).toBeLessThanOrEqual(AI_GRADING_PROMPT_BUDGET_CHARS)
    expect(prompt).toContain('甲'.repeat(15000))
  })

  it('drops keys when a removed AI provider is loaded', () => {
    for (const provider of ['unknown-vendor', 'opencode', 'openai']) {
      const config = sanitizeAiConfig({
        provider,
        baseUrl: 'https://api.example.com/v1',
        model: 'model-x',
        apiKey: 'secret-key',
      })
      expect(config).toEqual({
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        apiKey: '',
        reasoningEffort: 'high',
        temperature: 0.3,
        showCitations: true,
      })
      expect(isAiConfigReady(config)).toBe(false)
    }
  })

  it('never masks calendar dates or year ranges and includes canonical answers in scoring', () => {
    expect(splitMaskableTableCell('2010年1月').some((segment) => segment.masked)).toBe(false)
    expect(splitMaskableTableCell('2022年12月15日17时10分').some((segment) => segment.masked)).toBe(false)
    expect(splitMaskableTableCell('2024—2025').some((segment) => segment.masked)).toBe(false)
    expect(splitMaskableTableCell('12MPa').some((segment) => segment.masked)).toBe(true)
    expect(scoreAnswer('multiple_choice', ['A'], ['A'], [['B']], 2)).toMatchObject({
      outcome: 'correct',
      earnedScore: 2,
    })
  })

  it('normalizes settled item order and rejects snapshots whose displayed score contradicts the answer key', () => {
    const run = makeSettled('ordered', [1, 2])
    const reversed = { ...run, items: [...run.items].reverse() }
    expect(validateSettledRun('ordered', reversed)?.items.map((item) => item.questionId)).toEqual([1, 2])
    const badItem = { ...run.items[0], outcome: 'wrong' as const, earnedScore: 0 }
    const bad = { ...run, items: [badItem, run.items[1]], totalScore: 1, correctCount: 1, wrongCount: 1 }
    expect(validateSettledRun('ordered', bad)).toBeNull()
  })
})
