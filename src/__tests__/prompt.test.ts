import { describe, expect, it } from 'vitest'
import { buildReviewPrompt } from '../lib/prompt'
import type { KnowledgePoint, Question } from '../types'

describe('buildReviewPrompt', () => {
  it('formats question, user reasoning, official explanation, notice, and lecture KPs cleanly', () => {
    const q: Question = {
      id: 903353,
      canonicalId: 903353,
      sourceKey: 'fire-comprehensive|2023|Q92',
      year: '2023',
      questionNo: 92,
      sourceLabel: '2023年真题 第92题',
      type: 'multiple_choice',
      stem: '关于应急预案编制工作组的说法，正确的有（）。',
      options: [
        { id: 'A', text: '明确组员职责分工' },
        { id: 'B', text: '以保卫科科长为组长' },
        { id: 'C', text: '全面分析火灾危险性' },
        { id: 'D', text: '由保卫科科长组织评审' },
        { id: 'E', text: '明确应急处置程序' },
      ],
      correctOptionIds: ['A', 'C', 'E'],
      explanation: '按 GB/T 38315-2019 5.1 选 ACE。',
      kpIds: [10],
      notice: { level: 'verification_pending', label: '待核实', detail: '示例提示' },
    }
    const kpById = new Map<number, KnowledgePoint>([
      [
        10,
        {
          id: 10,
          code: 'lesson080',
          title: '第80讲 应急预案编制与演练',
          kind: 'section',
          group: '2026教材精讲班',
          sourceTitle: '2026 综合能力',
          pageStart: 320,
          pageEnd: 325,
        },
      ],
    ])

    const prompt = buildReviewPrompt({
      subjectName: '消防安全技术综合能力',
      runTitle: '2023年真题 · 81–100 多选',
      entries: [
        {
          index: 11,
          question: q,
          selected: ['A', 'C'],
          outcome: 'omission',
          earnedScore: 1,
          maxScore: 2,
          note: '不确定 E 是否属于强制条款，所以没敢选。',
        },
      ],
      kpById,
      scopeLabel: '错题与未全对题',
    })

    expect(prompt).toContain('消防安全技术综合能力')
    expect(prompt).toContain('2023年真题 第92题')
    expect(prompt).toContain('少选（1/2分）')
    expect(prompt).toContain('参考答案**：ACE')
    expect(prompt).toContain('不确定 E 是否属于强制条款')
    expect(prompt).toContain('第80讲 应急预案编制与演练（P320–P325）')
    expect(prompt).toContain('待核实')
  })
})
