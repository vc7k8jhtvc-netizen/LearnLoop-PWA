import { describe, expect, it } from 'vitest'
import { hasQuestionGridNote } from '../components/practice/QuestionGridPanel'
import { buildNotesMarkdownHandbook } from '../lib/exportNotes'
import { createEmptyProgress } from '../lib/merge'
import { buildCanonicalMistakeAnnotations } from '../lib/mistakeAnnotations'
import { buildHistoryDiagnostics } from '../lib/historyDiagnostics'
import { countMaskableTableCellsInMarkdown, splitMaskableTableCell } from '../lib/tableMask'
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

  it('masks variable thresholds, full compound units, fractions, negatives, and double-unit ranges without partial corruption', () => {
    const masked = (text: string, header = '') =>
      splitMaskableTableCell(text, header)
        .filter((segment) => segment.masked)
        .map((segment) => segment.text)

    expect(masked('h＞54m')).toEqual(['＞54m'])
    expect(masked('27m＜h≤54m')).toEqual(['27m', '≤54m'])
    expect(masked('H>6.0')).toEqual(['>6.0'])
    expect(masked('B<3000')).toEqual(['<3000'])
    expect(masked('n≥30')).toEqual(['≥30'])
    expect(masked('500mA')).toEqual(['500mA'])
    expect(masked('10m/s')).toEqual(['10m/s'])
    expect(masked('≤1/4')).toEqual(['≤1/4'])
    expect(masked('15%-30%')).toEqual(['15%-30%'])
    expect(masked('-0.10MPa')).toEqual(['-0.10MPa'])
    expect(masked('10kW / 5V / 3N / 2t')).toEqual(['10kW', '5V', '3N', '2t'])
    expect(masked('1A、21B')).toEqual([])
    expect(masked('执行GB55037要求', '项目')).toEqual([])
    expect(masked('2000', '面积（㎡）')).toEqual(['2000'])
    expect(masked('2000')).toEqual([])
    expect(masked('12', '序号')).toEqual([])
  })

  it('masks compound/count units, parenthesized counts, full-width/case variants, and header-unit inheritance', () => {
    const masked = (text: string, header = '') =>
      splitMaskableTableCell(text, header)
        .filter((segment) => segment.masked)
        .map((segment) => segment.text)

    expect(masked('设备停工120d，经检查可继续投入使用')).toEqual(['120d'])
    expect(masked('总蒸发量≤4t/h')).toEqual(['≤4t/h'])
    expect(masked('加盲板（2）块')).toEqual(['（2）块'])
    expect(masked('现场配备灭火器（2）台')).toEqual(['（2）台'])
    expect(masked('管道流量20m³/h、30m²/h、5L/h、8kg/h')).toEqual(['20m³/h', '30m²/h', '5L/h', '8kg/h'])
    expect(masked('设备运行120D，风量10M³/H，压力5KG/H')).toEqual(['120D', '10M³/H', '5KG/H'])
    expect(masked('存放3个、4块、5张、6间、7路、8条、9名、10把、11瓶、12支')).toEqual([
      '3个',
      '4块',
      '5张',
      '6间',
      '7路',
      '8条',
      '9名',
      '10把',
      '11瓶',
      '12支',
    ])
    expect(masked('设备停工１２０ｄ，总蒸发量≤４ｔ／ｈ')).toEqual(['１２０ｄ', '≤４ｔ／ｈ'])

    // Explicit column-header units allow 4-digit pure numbers to be masked instead of treated as years.
    expect(masked('2020', '长度（m）')).toEqual(['2020'])
    expect(masked('2020', '流量（m³/h）')).toEqual(['2020'])
    expect(masked('2020', '数量（个）')).toEqual(['2020'])
    expect(masked('2020', '建筑高度h')).toEqual(['2020'])
    expect(masked('2020', '数量/个')).toEqual(['2020'])
    expect(masked('2020', '速度')).toEqual([])
    expect(masked('2020', 'h>30m')).toEqual([])
    // Year/serial/standard-number columns must not be mis-masked.
    expect(masked('2020', '年份')).toEqual([])
    expect(masked('2020', '年')).toEqual([])
    expect(masked('2020', '年度（年）')).toEqual([])
    expect(masked('2020', '序号')).toEqual([])
    expect(masked('2020', '标准号')).toEqual([])
    expect(masked('55037', '标准编号')).toEqual([])
  })

  it('never masks year cells or year ranges with or without 年 suffixes', () => {
    const masked = (text: string, header = '') =>
      splitMaskableTableCell(text, header)
        .filter((segment) => segment.masked)
        .map((segment) => segment.text)

    expect(masked('2025')).toEqual([])
    expect(masked('2025年')).toEqual([])
    expect(masked('2020~2025')).toEqual([])
    expect(masked('2020-2025')).toEqual([])
    expect(masked('2020~2025年')).toEqual([])
    expect(masked('2020-2025年')).toEqual([])
    expect(masked('2020年～2025年')).toEqual([])
    expect(masked('2020年-2025年', '年份')).toEqual([])
    expect(masked('2020~2025年', '长度（m）')).toEqual([])
    expect(splitMaskableTableCell('2020～2025年')).toEqual([{ text: '2020～2025年', masked: false }])
  })

  it('detects original and settled review notes independently in the question grid', () => {
    const settled = {
      questionId: 1,
      canonicalId: 1,
      selected: ['A'],
      correctOptionIds: ['A'],
      outcome: 'wrong' as const,
      earnedScore: 0,
      maxScore: 1,
      note: '首交笔记',
      noteUpdatedAt: 1000,
      reviewNote: '复盘补记',
      reviewNoteUpdatedAt: 2000,
    }
    expect(hasQuestionGridNote(settled, undefined, '', true)).toBe(true)
    expect(hasQuestionGridNote(settled, undefined, '', false)).toBe(true)
    expect(hasQuestionGridNote({ ...settled, note: '', reviewNote: '复盘补记' }, undefined, '', false)).toBe(true)
    expect(hasQuestionGridNote({ ...settled, note: '首交笔记', reviewNote: '' }, undefined, '', true)).toBe(true)
    expect(
      hasQuestionGridNote(
        {
          ...settled,
          note: '',
          reviewNote: '',
        },
        undefined,
        '当前复盘输入',
        true,
      ),
    ).toBe(true)
    expect(hasQuestionGridNote({ ...settled, note: '', reviewNote: '' }, undefined, '', false)).toBe(false)
  })

  it('compares explicit zero annotation timestamps and run IDs by code-point order', () => {
    const localPack = makePack('fire_technical', '技术实务', 0)
    const makeRun = (
      id: string,
      settledAt: number,
      reasons: ('memory_error' | 'concept_confused')[],
      updatedAt: number,
    ): SettledRun => ({
      id,
      subjectCode: 'fire_technical',
      title: id,
      subtitle: '',
      scopeKind: 'adaptive',
      mode: 'study',
      questionIds: [101],
      items: [
        {
          questionId: 101,
          canonicalId: 101,
          selected: ['A'],
          correctOptionIds: ['A'],
          outcome: 'correct',
          earnedScore: 1,
          maxScore: 1,
          note: '',
          noteUpdatedAt: 0,
          mistakeAnnotation: { reasons, note: '', updatedAt },
        },
      ],
      totalScore: 1,
      maxScore: 1,
      correctCount: 1,
      omissionCount: 0,
      wrongCount: 0,
      skippedCount: 0,
      startedAt: settledAt - 1,
      settledAt,
      updatedAt: settledAt,
    })

    const zeroOlder = makeRun('a', 1000, ['memory_error'], 0)
    const newerExplicit = makeRun('B', 2000, ['concept_confused'], 500)
    const map = buildCanonicalMistakeAnnotations(localPack, [zeroOlder, newerExplicit])
    expect(map.get(101)?.reasons).toEqual(['concept_confused'])

    const sameTime = makeRun('a', 3000, ['memory_error'], 0)
    const codePointLater = makeRun('B', 3000, ['concept_confused'], 0)
    const sameTimeMap = buildCanonicalMistakeAnnotations(localPack, [sameTime, codePointLater])
    expect(sameTimeMap.get(101)?.reasons).toEqual(['memory_error'])
  })
})

describe('countMaskableTableCellsInMarkdown', () => {
  it('returns 0 for text-only conceptual tables and positive count for numeric fire-code tables', () => {
    const textOnlyTable = [
      '| 燃烧类型 | 特点 |',
      '| --- | --- |',
      '| 闪燃 | 液体表面产生一闪即灭的燃烧 |',
      '| 阴燃 | 固体无可见光的缓慢燃烧 |',
    ].join('\n')
    expect(countMaskableTableCellsInMarkdown(textOnlyTable)).toBe(0)

    const numericTable = [
      '| 建筑类别 | 防火间距 |',
      '| --- | --- |',
      '| 高层民用建筑 | ≥13m |',
      '| 单多层民用建筑 | ≥6m |',
    ].join('\n')
    expect(countMaskableTableCellsInMarkdown(numericTable)).toBe(2)
  })

  it('avoids masking alphanumeric model prefixes and hyphenated standard-code years', () => {
    const dnSegs = splitMaskableTableCell('管径不小于DN100且≥13m')
    expect(dnSegs.filter((s) => s.masked).map((s) => s.text)).toEqual(['≥13m'])

    const concreteSegs = splitMaskableTableCell('混凝土强度C30或B1级')
    expect(concreteSegs.some((s) => s.masked)).toBe(false)

    const standardSegs = splitMaskableTableCell('执行GB 50016-2014耐火3.00h')
    expect(standardSegs.filter((s) => s.masked).map((s) => s.text)).toEqual(['3.00h'])

    const md = ['| 管径与材料 | 规范标准与耐火极限 |', '| --- | --- |', '| DN100、C30 | GB 50016-2014（3.00h） |'].join(
      '\n',
    )
    expect(countMaskableTableCellsInMarkdown(md)).toBe(1)
  })
})
