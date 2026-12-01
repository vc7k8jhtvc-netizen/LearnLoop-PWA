import { describe, expect, it } from 'vitest'
import { searchQuestions, splitHighlightSegments, tokenizeSearchQuery } from '../lib/search'
import type { Question, QuestionNoteRecord } from '../types'

const QUESTIONS: Question[] = [
  {
    id: 1,
    canonicalId: 1,
    sourceKey: '2025:1',
    year: '2025',
    questionNo: 1,
    sourceLabel: '2025年 第1题',
    type: 'single_choice',
    stem: '某丙类厂房与民用建筑之间的防火间距不应小于多少米？',
    options: [
      { id: 'A', text: '10m' },
      { id: 'B', text: '12m' },
      { id: 'C', text: '15m' },
      { id: 'D', text: '20m' },
    ],
    correctOptionIds: ['B'],
    explanation: '依据建规第3.4.1条，单多层丙类厂房与民用建筑防火间距一般为12m。',
    kpIds: [1],
  },
  {
    id: 2,
    canonicalId: 2,
    sourceKey: '2026:2',
    year: '2026',
    questionNo: 2,
    sourceLabel: '2026年 第2题',
    type: 'multiple_choice',
    stem: '关于高位消防水箱设置要求的说法，正确的有（ ）。',
    options: [
      { id: 'A', text: '一类高层公共建筑不应小于36m³' },
      { id: 'B', text: '严寒地区应采取防冻措施' },
      { id: 'C', text: '与生活水箱合用' },
      { id: 'D', text: '设水位显示装置' },
    ],
    correctOptionIds: ['A', 'B', 'D'],
    explanation: '对比厂房设置时，高位消防水箱有效容积应满足规范最小值。',
    kpIds: [2],
  },
  {
    id: 3,
    canonicalId: 3,
    sourceKey: '2024:5',
    year: '2024',
    questionNo: 5,
    sourceLabel: '2024年 第5题',
    type: 'single_choice',
    stem: '这是一道带隔离标记的缺图题（防火间距）。',
    options: [
      { id: 'A', text: '10m' },
      { id: 'B', text: '12m' },
    ],
    correctOptionIds: ['A'],
    explanation: '',
    kpIds: [1],
    isolated: true,
  },
]

const NOTES: Record<string, QuestionNoteRecord> = {
  '2': {
    canonicalId: 2,
    text: '口诀：公共36，超高50，注意和防火间距区分记忆',
    updatedAt: 1000,
  },
}

describe('offline question search', () => {
  it('supports multi-token AND matching, excludes isolated questions, and filters by scope/type/year', () => {
    expect(tokenizeSearchQuery('  防火间距   厂房  防火间距 ')).toEqual(['防火间距', '厂房'])

    // Multi-token AND match across all fields matches Q1 (stem+options) and Q2 (note+explanation)
    const allMatches = searchQuestions({
      questions: QUESTIONS,
      questionNotes: NOTES,
      query: '防火间距 厂房',
      scope: 'all',
    })
    expect(allMatches.map((m) => m.question.id)).toEqual([1, 2])
    expect(allMatches[0].matchedFields).toContain('stem')
    expect(allMatches[1].matchedFields).toContain('note')

    // Restricted to stem_options -> only Q1 matches (Q3 is isolated)
    const stemOpts = searchQuestions({
      questions: QUESTIONS,
      questionNotes: NOTES,
      query: '防火间距',
      scope: 'stem_options',
    })
    expect(stemOpts.map((m) => m.question.id)).toEqual([1])

    // Restricted to notes -> only Q2 matches
    const noteMatches = searchQuestions({
      questions: QUESTIONS,
      questionNotes: NOTES,
      query: '超高50',
      scope: 'notes',
    })
    expect(noteMatches.map((m) => m.question.id)).toEqual([2])
    expect(noteMatches[0].snippetField).toBe('note')

    // Type & year filter
    const filtered = searchQuestions({
      questions: QUESTIONS,
      questionNotes: NOTES,
      query: '厂房',
      scope: 'all',
      typeFilter: 'multiple_choice',
      yearFilter: '2026',
    })
    expect(filtered.map((m) => m.question.id)).toEqual([2])
  })

  it('does not give exact-phrase boost across option boundaries (P2-8)', () => {
    const matches = searchQuestions({
      questions: QUESTIONS,
      questionNotes: {},
      query: '10m 12m',
      scope: 'stem_options',
    })
    expect(matches).toHaveLength(1)
    // Only options match (+5), no +3 cross-option phrase bonus
    expect(matches[0].score).toBe(5)
  })

  it('highlights longest-first case-insensitively without regex injection', () => {
    const segs = splitHighlightSegments('对比(防火)与防火间距设置，36M³', ['防火', '防火间距', '36m'])
    expect(segs).toEqual([
      { text: '对比(', hit: false },
      { text: '防火', hit: true },
      { text: ')与', hit: false },
      { text: '防火间距', hit: true },
      { text: '设置，', hit: false },
      { text: '36M', hit: true },
      { text: '³', hit: false },
    ])
  })
})
