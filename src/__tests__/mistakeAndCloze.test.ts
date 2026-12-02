import { describe, expect, it } from 'vitest'
import { buildNotesMarkdownHandbook } from '../lib/exportNotes'
import { createEmptyProgress } from '../lib/merge'
import { buildCanonicalMistakeAnnotations } from '../lib/mistakeAnnotations'
import { buildHistoryDiagnostics } from '../lib/stats'
import { splitMaskableTableCell } from '../lib/tableMask'
import type { ManifestSubject, SettledRun, SubjectPack } from '../types'

function makePack(code: string, shortName: string, idOffset: number): SubjectPack {
  return {
    schemaVersion: 1,
    exportedAt: '2026-12-02',
    baseline: 'test',
    subject: {
      code,
      name: `测试科目-${shortName}`,
      shortName,
      exam: '一级注册消防工程师',
    },
    years: ['2026'],
    knowledgePoints: [
      {
        id: 1 + idOffset,
        code: `L${1 + idOffset}`,
        title: `第01讲 ${shortName}基础`,
        kind: 'section',
        group: '2026教材精讲班',
        sourceTitle: '2026精讲',
        pageStart: 1,
        pageEnd: 5,
      },
    ],
    questions: [
      {
        id: 101 + idOffset,
        canonicalId: 101 + idOffset,
        sourceKey: `${code}:2026:1`,
        year: '2026',
        questionNo: 1,
        sourceLabel: '2026年 第1题',
        type: 'single_choice',
        stem: `${shortName}测试题 1`,
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
        ],
        correctOptionIds: ['A'],
        explanation: '解析1',
        kpIds: [1 + idOffset],
      },
      {
        id: 102 + idOffset,
        canonicalId: 102 + idOffset,
        sourceKey: `${code}:2026:2`,
        year: '2026',
        questionNo: 2,
        sourceLabel: '2026年 第2题',
        type: 'multiple_choice',
        stem: `${shortName}测试题 2`,
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
          { id: 'C', text: '选项C' },
        ],
        correctOptionIds: ['A', 'B'],
        explanation: '解析2',
        kpIds: [1 + idOffset],
      },
    ],
  }
}

describe('canonical mistake annotation aggregation & diagnostics', () => {
  const techPack = makePack('fire_technical', '技术实务', 0)
  const compPack = makePack('fire_comprehensive', '综合能力', 1000)

  it('keeps latest non-empty annotation across runs, ignores unannotated runs, and respects explicit clears', () => {
    const run1: SettledRun = {
      id: 'run_1',
      subjectCode: 'fire_technical',
      title: '首轮练习',
      subtitle: '技术实务',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [101, 102],
      items: [
        {
          questionId: 101,
          canonicalId: 101,
          selected: ['B'],
          correctOptionIds: ['A'],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
          mistakeAnnotation: {
            reasons: ['memory_error'],
            note: '记错防火间距数值',
            updatedAt: 1000,
          },
        },
        {
          questionId: 102,
          canonicalId: 102,
          selected: ['C'],
          correctOptionIds: ['A', 'B'],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 2,
          note: '',
          noteUpdatedAt: 0,
          mistakeAnnotation: {
            reasons: ['concept_confused'],
            note: '初版错因',
            updatedAt: 1100,
          },
        },
      ],
      totalScore: 0,
      maxScore: 3,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 2,
      skippedCount: 0,
      startedAt: 900,
      settledAt: 1000,
      updatedAt: 1100,
    }

    const run2: SettledRun = {
      ...run1,
      id: 'run_2',
      title: '二刷练习',
      settledAt: 2000,
      updatedAt: 2500,
      items: [
        {
          ...run1.items[0],
          // Unannotated in run2 -> must preserve run1's annotation!
          mistakeAnnotation: undefined,
        },
        {
          ...run1.items[1],
          // Explicitly cleared in run2 -> must remove run1's annotation!
          mistakeAnnotation: {
            reasons: [],
            note: '',
            updatedAt: 2500,
          },
        },
      ],
    }

    const map = buildCanonicalMistakeAnnotations(techPack, [run2, run1])
    expect(map.size).toBe(1)
    expect(map.get(101)).toEqual({
      reasons: ['memory_error'],
      note: '记错防火间距数值',
      updatedAt: 1000,
    })
    expect(map.has(102)).toBe(false)

    // Verify exportNotes handbook also respects the explicit clear
    const progress = createEmptyProgress()
    progress.settledRuns = { run_1: run1, run_2: run2 }
    const subjects: ManifestSubject[] = [
      {
        code: 'fire_technical',
        name: techPack.subject.name,
        shortName: '技术实务',
        exam: '一级注册消防工程师',
        file: 'data/fire_technical.json',
        sha: 'abc',
        questionCount: 2,
        eligibleCount: 2,
        kpCount: 1,
        years: ['2026'],
      },
    ]
    const handbook = buildNotesMarkdownHandbook({
      subjects,
      packs: { fire_technical: techPack },
      progress,
      scope: 'notes',
    })
    expect(handbook.questionCount).toBe(1)
    expect(handbook.markdown).toContain('记错防火间距数值')
    expect(handbook.markdown).not.toContain('初版错因')
  })

  it('builds deduplicated cross-subject mistake reason breakdown with subject buckets in buildHistoryDiagnostics', () => {
    const techRun: SettledRun = {
      id: 'r_tech',
      subjectCode: 'fire_technical',
      title: '实务一轮',
      subtitle: '技术实务',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [101, 102],
      items: [
        {
          questionId: 101,
          canonicalId: 101,
          selected: ['B'],
          correctOptionIds: ['A'],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
          mistakeAnnotation: {
            reasons: ['concept_confused', 'memory_error'],
            note: '',
            updatedAt: 1000,
          },
        },
        {
          questionId: 102,
          canonicalId: 102,
          selected: ['C'],
          correctOptionIds: ['A', 'B'],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 2,
          note: '',
          noteUpdatedAt: 0,
          mistakeAnnotation: {
            reasons: ['memory_error'],
            note: '',
            updatedAt: 1050,
          },
        },
      ],
      totalScore: 0,
      maxScore: 3,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 2,
      skippedCount: 0,
      startedAt: 900,
      settledAt: 1000,
      updatedAt: 1050,
    }

    const compRun: SettledRun = {
      id: 'r_comp',
      subjectCode: 'fire_comprehensive',
      title: '综合一轮',
      subtitle: '综合能力',
      scopeKind: 'annual',
      mode: 'exam',
      questionIds: [1101],
      items: [
        {
          questionId: 1101,
          canonicalId: 1101,
          selected: ['B'],
          correctOptionIds: ['A'],
          outcome: 'wrong',
          earnedScore: 0,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
          mistakeAnnotation: {
            reasons: ['concept_confused'],
            note: '',
            updatedAt: 2000,
          },
        },
      ],
      totalScore: 0,
      maxScore: 1,
      correctCount: 0,
      omissionCount: 0,
      wrongCount: 1,
      skippedCount: 0,
      startedAt: 1900,
      settledAt: 2000,
      updatedAt: 2000,
    }

    const packs = { fire_technical: techPack, fire_comprehensive: compPack }
    const allDiag = buildHistoryDiagnostics([techRun, compRun], packs, 'all')
    expect(allDiag.mistakeReasons.annotatedQuestionCount).toBe(3)
    expect(allDiag.mistakeReasons.entries.map((e) => [e.reason, e.questionCount, e.pct])).toEqual([
      ['concept_confused', 2, 67],
      ['memory_error', 2, 67],
    ])
    expect(allDiag.mistakeReasons.entries[0].subjects).toEqual([
      { subjectCode: 'fire_technical', subjectShortName: '技术实务', questionIds: [101] },
      { subjectCode: 'fire_comprehensive', subjectShortName: '综合能力', questionIds: [1101] },
    ])

    const techOnly = buildHistoryDiagnostics([techRun, compRun], packs, 'fire_technical')
    expect(techOnly.mistakeReasons.annotatedQuestionCount).toBe(2)
    expect(techOnly.mistakeReasons.entries[0].reason).toBe('memory_error')
    expect(techOnly.mistakeReasons.entries[0].questionCount).toBe(2)
    expect(techOnly.mistakeReasons.entries[0].pct).toBe(100)
  })
})

describe('lecture table numeric cloze masker', () => {
  it('masks standalone fire-code numeric cells while preserving 4-digit years', () => {
    expect(splitMaskableTableCell('3.00')).toEqual([{ text: '3.00', masked: true }])
    expect(splitMaskableTableCell('13')).toEqual([{ text: '13', masked: true }])
    expect(splitMaskableTableCell('≥1.50')).toEqual([{ text: '≥1.50', masked: true }])
    expect(splitMaskableTableCell('10~15')).toEqual([{ text: '10~15', masked: true }])
    expect(splitMaskableTableCell('2025')).toEqual([{ text: '2025', masked: false }])
    expect(splitMaskableTableCell('防火墙')).toEqual([{ text: '防火墙', masked: false }])
  })

  it('masks numeric parameters with units/operators while skipping list markers and standard codes', () => {
    const cell = '1．闪点＜28℃的液体；2．爆炸下限≥10％的气体，依据GB55037第3层不小于36m³'
    const segs = splitMaskableTableCell(cell)
    const maskedValues = segs.filter((s) => s.masked).map((s) => s.text)
    expect(maskedValues).toEqual(['＜28℃', '≥10％', '36m³'])
    expect(segs.map((s) => s.text).join('')).toBe(cell)
  })
})
