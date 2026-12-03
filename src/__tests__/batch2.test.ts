import { describe, expect, it } from 'vitest'
import { filterSectionBlocksForSearch } from '../components/LectureDrawer'
import { resolveReviewTimerDelayMs } from '../hooks/useReviewRefreshClock'
import { createEmptyProgress } from '../lib/merge'
import { buildSettledRunFromActive } from '../lib/runBuilder'
import type { ActiveRun, LectureSection, SubjectPack } from '../types'

describe('Issue #15 Batch 2 input and persistence guards', () => {
  it('uses live wall-clock time when a stale stats timestamp is passed to the review timer', () => {
    const next = Date.now() + 1000
    const delay = resolveReviewTimerDelayMs(next, 0)
    expect(delay).not.toBeNull()
    expect(delay!).toBeGreaterThan(0)
    expect(delay!).toBeLessThanOrEqual(1050)
  })

  it('deduplicates repeated question IDs before settling an active run', () => {
    const questions = [
      {
        id: 1,
        canonicalId: 1,
        sourceKey: 'ft|2026|1',
        year: '2026',
        questionNo: 1,
        sourceLabel: '2026年真题 第1题',
        type: 'single_choice' as const,
        stem: '题干1',
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
        ],
        correctOptionIds: ['A'],
        explanation: '解析',
        kpIds: [],
      },
      {
        id: 2,
        canonicalId: 2,
        sourceKey: 'ft|2026|2',
        year: '2026',
        questionNo: 2,
        sourceLabel: '2026年真题 第2题',
        type: 'single_choice' as const,
        stem: '题干2',
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
        ],
        correctOptionIds: ['A'],
        explanation: '解析',
        kpIds: [],
      },
    ]
    const pack: SubjectPack = {
      schemaVersion: 1,
      exportedAt: '2026-12-03',
      baseline: 'test',
      subject: { code: 'fire_technical', name: '技术实务', shortName: '实务', exam: '一消' },
      years: ['2026'],
      knowledgePoints: [],
      questions,
    }
    const active: ActiveRun = {
      id: 'run1',
      subjectCode: 'fire_technical',
      title: '重复题测试',
      subtitle: '',
      scopeKind: 'adaptive',
      mode: 'study',
      questionIds: [1, 1, 2, 2],
      currentIndex: 0,
      drafts: {},
      createdAt: 1000,
      updatedAt: 1000,
    }
    const result = buildSettledRunFromActive(active, pack, createEmptyProgress().questionNotes, { now: 2000 })
    expect(result.missingQuestionIds).toEqual([])
    expect(result.settled?.items.map((entry) => entry.questionId)).toEqual([1, 2])
  })

  it('keeps matching table blocks visible when table search scope is restored', () => {
    const section: LectureSection = {
      id: 'sec1',
      title: '规范表',
      pageStart: 10,
      pageEnd: 10,
      blocks: [
        { kind: 'heading', page: 10, text: '参数表' },
        { kind: 'table', page: 10, text: '| 项目 | 数值 |\n| 关键词 | 54m |' },
        { kind: 'text', page: 10, text: '普通段落' },
      ],
    }
    const filtered = filterSectionBlocksForSearch(section, ['关键词'], '', 'tables')
    expect(filtered.visibleBlocks.map((entry) => entry.blk.kind)).toEqual(['heading', 'table'])
    expect(filtered.visibleBlocks.some((entry) => entry.blk.text === '普通段落')).toBe(false)
  })
})
