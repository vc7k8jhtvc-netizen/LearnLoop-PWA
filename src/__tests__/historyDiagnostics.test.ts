import { describe, expect, it } from 'vitest'
import { formatBeijingShortDate } from '../components/history/HistoryDiagnosticsPanel'
import { buildHistoryDiagnostics } from '../lib/historyDiagnostics'
import type { SubjectPack } from '../types'
import { makeSettledRun } from './helpers/testPackFixture'

describe('history diagnostics', () => {
  it('formats chart dates in Beijing time (UTC+8)', () => {
    const ts = Date.UTC(2026, 11, 2, 16, 30)
    expect(formatBeijingShortDate(ts)).toBe('12/3')
  })

  it('treats a full-score legacy annual run as a full exam using the subject examConfig', () => {
    const pack: SubjectPack = {
      schemaVersion: 1,
      exportedAt: '2026-12-07T00:00:00Z',
      baseline: 'test-pack',
      subject: { code: 'other_safety', name: '安全生产专业实务', shortName: '其他安全', exam: '中级注册安全工程师' },
      years: ['2026'],
      examConfig: { fullScore: 100, durationSec: 9000, paperSummary: '100分' },
      knowledgePoints: [],
      questions: [],
    }
    const run = makeSettledRun({
      id: 'run-100',
      subjectCode: 'other_safety',
      title: '2026年真题',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: Array.from({ length: 100 }, (_, i) => i + 1),
      totalScore: 80,
      maxScore: 100,
    })
    const diagnostics = buildHistoryDiagnostics([run], { other_safety: pack }, 'all')
    expect(diagnostics.trendPoints).toHaveLength(1)
    expect(diagnostics.trendPoints[0]?.isFullExam).toBe(true)
    expect(diagnostics.hasFullExamTrend).toBe(true)
  })

  it('preserves an estimated-score marker on cross-year trend points', () => {
    const pack: SubjectPack = {
      schemaVersion: 1,
      exportedAt: '2026-12-07T00:00:00Z',
      baseline: 'test-pack',
      subject: { code: 'fire_case', name: '消防安全案例分析', shortName: '案例分析', exam: '一级注册消防工程师' },
      years: ['2026'],
      knowledgePoints: [],
      questions: [
        {
          id: 101,
          canonicalId: 101,
          sourceKey: 'case|2026|1',
          year: '2026',
          questionNo: 1,
          sourceLabel: '2026年真题 第1题',
          type: 'short_answer',
          stem: '估算配分主观题',
          options: [],
          correctOptionIds: [],
          referenceAnswer: '参考答案',
          rubric: [{ id: 'r1', text: '完整说明估算配分对应评分要点', score: 20 }],
          maxScore: 20,
          scoreSource: 'estimated',
          explanation: '参考解析',
          kpIds: [],
        },
      ],
    }
    const run = makeSettledRun({
      id: 'estimated-run',
      subjectCode: 'fire_case',
      title: '案例分析练习',
      scopeKind: 'mock',
      mode: 'exam',
      questionIds: [101],
      items: [
        {
          questionId: 101,
          canonicalId: 101,
          questionType: 'short_answer',
          selected: [],
          correctOptionIds: [],
          outcome: 'correct',
          earnedScore: 20,
          maxScore: 20,
          note: '',
          noteUpdatedAt: 0,
        },
      ],
      totalScore: 20,
      maxScore: 20,
    })
    const diagnostics = buildHistoryDiagnostics([run], { fire_case: pack }, 'all')
    expect(diagnostics.trendPoints[0]?.hasEstimatedScore).toBe(true)
  })
})
