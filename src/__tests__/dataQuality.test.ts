import fs from 'node:fs'
import path from 'node:path'
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExplanationText } from '../components/ExplanationText'
import { type MiniDomHandle, flushMicrotasks, installMiniDom, renderComponent } from './helpers/miniDom'
import { readCssBundle } from './helpers/readCssBundle'

const DATA_DIR = path.resolve(__dirname, '../../public/data')
const DATA_FILES = [
  'fire_technical',
  'fire_comprehensive',
  'fire_case',
  'other_safety',
  'fire_technical_lectures',
  'fire_comprehensive_lectures',
  'fire_case_lectures',
  'other_safety_lectures',
]
const SKIP_KEYS = new Set([
  'id',
  'canonicalId',
  'sourceKey',
  'kpId',
  'kpIds',
  'linkedQuestionId',
  'correctOptionIds',
  'code',
  'file',
  'sha',
  'lectureSha',
  'lectureFile',
  'exportedAt',
  'imagePaths',
  'explanationImagePaths',
  'paperKey',
  'paperLabel',
  'sourceLabel',
  'keywords',
])

function collectStrings(value: unknown, out: string[], key = ''): void {
  if (typeof value === 'string') {
    if (!SKIP_KEYS.has(key)) out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, key)
    return
  }
  if (value && typeof value === 'object') {
    for (const [childKey, child] of Object.entries(value)) collectStrings(child, out, childKey)
  }
}

function readData(file: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, `${file}.json`), 'utf-8'))
}

describe('question bank and lecture text quality gates', () => {
  it('keeps all pack and lecture text free of mojibake, mixed-width symbols and OCR artifacts', () => {
    const forbidden: Array<[string, RegExp]> = [
      ['ASCII double quote', /"/],
      ['square-metre ligature', /㎡/],
      ['Celsius degree letter C', /°C/],
      ['plain m2/m3 unit', /(?<![A-Za-z])m[23](?![0-9])/],
      ['fullwidth alphanumeric', /[Ａ-Ｚａ-ｚ０-９]/],
      ['non-standard punctuation', /[〜﹔︰﹣–﹒]/],
      ['zero-width character', /[\u200b-\u200f\u2060\ufeff\u00ad]/],
      ['malformed unit dot', /min\.m/],
      ['malformed multiplication', /\d\s*[xX]\s*\d/],
      ['broken number spacing', /\d\.\s+\d/],
    ]
    for (const file of DATA_FILES) {
      const strings: string[] = []
      collectStrings(readData(file), strings)
      expect(strings.length, `${file} should contain text`).toBeGreaterThan(0)
      for (const text of strings) {
        for (const [label, re] of forbidden) {
          expect(text, `${file}: ${label} in "${text.slice(0, 80)}"`).not.toMatch(re)
        }
        expect((text.match(/“/g) ?? []).length, `${file}: unbalanced quotes in "${text.slice(0, 80)}"`).toBe(
          (text.match(/”/g) ?? []).length,
        )
      }
    }
  })

  it('retains verified OCR, unit and content corrections', () => {
    const technical = readData('fire_technical') as {
      questions: Array<{
        sourceKey: string
        stem: string
        options: Array<{ id: string; text: string }>
        explanation: string
      }>
    }
    const technicalByKey = new Map(technical.questions.map((q) => [q.sourceKey, q]))
    const q2025_21 = technicalByKey.get('fire-technical|2025|Q21')!
    expect(q2025_21.explanation).toContain('耐火极限不低于1.00h')
    expect(q2025_21.explanation).not.toContain('酣火')
    const q2022_92 = technicalByKey.get('fire-technical|2022|Q92')!
    expect(q2022_92.options.find((o) => o.id === 'E')?.text).toBe(
      '变压器的保护面积应按扣除底面面积以外的变压器油箱外表面面积确定',
    )
    const q2022_32 = technicalByKey.get('fire-technical|2022|Q32')!
    expect(q2022_32.options.every((o) => o.text.includes('水流指示器动作'))).toBe(true)
    const technicalQ2023_97 = technicalByKey.get('fire-technical|2023|Q97')!
    expect(technicalQ2023_97.options.find((o) => o.id === 'D')?.text).toBe('自动开启外窗自然进风')

    const comprehensive = readData('fire_comprehensive') as {
      questions: Array<{
        sourceKey: string
        stem: string
        options: Array<{ id: string; text: string }>
        explanation: string
      }>
    }
    const comprehensiveByKey = new Map(comprehensive.questions.map((q) => [q.sourceKey, q]))
    const q2024_16 = comprehensiveByKey.get('fire-comprehensive|2024|Q16')!
    expect(q2024_16.options.find((o) => o.id === 'B')?.text).toContain('超市净空高度为6.5m')
    expect(q2024_16.options.find((o) => o.id === 'C')?.text).toContain('汽车库净空高度为3.5m')
    const q2025_89 = comprehensiveByKey.get('fire-comprehensive|2025|Q89')!
    expect(q2025_89.options.find((o) => o.id === 'C')?.text).toContain('50m³')
    expect(q2025_89.options.find((o) => o.id === 'D')?.text).toContain('5℃')
    expect(q2025_89.options.find((o) => o.id === 'D')?.text).not.toContain('资器')
    const comprehensiveQ2023_97 = comprehensiveByKey.get('fire-comprehensive|2023|Q97')!
    expect(comprehensiveQ2023_97.options.find((o) => o.id === 'B')?.text).toContain(
      '1.50h的防火隔墙与建筑的其他部位分隔',
    )
    expect(comprehensiveQ2023_97.options.find((o) => o.id === 'E')?.text).toContain('柴油发电机房开向储油间')
    const q2024_83 = comprehensiveByKey.get('fire-comprehensive|2024|Q83')!
    expect(q2024_83.explanation).toContain(
      '200mm金属岩棉夹芯板（容重100kg/m³），耐火极限为2.00h，应采用不低于3.00h隔墙，故D不符合要求。',
    )
    expect(q2024_83.explanation).not.toContain('3)，')

    const casePack = readData('fire_case') as {
      caseMaterials: Array<{ id: string; content: string }>
      questions: Array<{ sourceKey: string; options: Array<{ id: string; text: string }> }>
    }
    expect(casePack.caseMaterials.find((c) => c.id === '2025-C2')?.content).toContain('固定窗扇')
    expect(casePack.caseMaterials.find((c) => c.id === '2025-C2')?.content).not.toContain('窗琨')
    const caseQ2023_20 = casePack.questions.find((q) => q.sourceKey === 'fire-case|2023|C3-Q20')!
    expect(caseQ2023_20.options.find((o) => o.id === 'A')?.text).toContain('直接控制消火栓泵启动')

    const otherSafety = readData('other_safety') as {
      questions: Array<{
        sourceKey: string
        options: Array<{ id: string; text: string }>
        notice?: { detail?: string }
      }>
    }
    expect(otherSafety.questions.find((q) => q.sourceKey === 'other-safety|2022-10|Q1')?.options[0]?.text).toBe(
      '临近洞口防护护栏——红色',
    )
    expect(otherSafety.questions.find((q) => q.sourceKey === 'other-safety|2024|Q21')?.notice?.detail).toContain(
      '沿用已废止的 GB/T 3608-2008',
    )

    const technicalLectures = readData('fire_technical_lectures') as {
      lectures: Array<{
        kpId: number
        sections: Array<{
          id: string
          blocks: Array<{ kind: string; text: string; table?: { rows: Array<{ cells: Array<{ text: string }> }> } }>
        }>
      }>
    }
    const lectureBlocks = technicalLectures.lectures.flatMap((l) => l.sections.flatMap((s) => s.blocks))
    const allLectureText = lectureBlocks.map((b) => b.text).join('\n')
    expect(allLectureText).not.toMatch(/啧头|嘹望|釆用|粱|正方形布置的边长）（m）|12m×12mm/)
    expect(allLectureText).toContain('瞭望塔')
    expect(allLectureText).toContain('水雾喷头')
    // 以下“疑似错字”经 GB 50974-2014 / GB/T 51410-2020 原文核对属于规范原词，不得改写
    expect(allLectureText).toContain('市政桥桥头')
    expect(allLectureText).toContain('对话界面应有汉语语言')
    const comprehensiveLectures = readData('fire_comprehensive_lectures') as {
      lectures: Array<{ sections: Array<{ blocks: Array<{ text: string }> }> }>
    }
    expect(
      comprehensiveLectures.lectures.some((l) =>
        l.sections.some((s) => s.blocks.some((b) => b.text.includes('管道井、管沟、管窿'))),
      ),
    ).toBe(true)
    const lecture692 = technicalLectures.lectures.find((l) => l.kpId === 692)!
    const beamCell = lecture692.sections
      .flatMap((s) => s.blocks)
      .flatMap((b) => b.table?.rows ?? [])
      .flatMap((r) => r.cells)
      .find((c) => c.text === '梁')
    expect(beamCell).toBeTruthy()

    const caseLectures = readData('fire_case_lectures') as {
      lectures: Array<{ kpId: number; sections: Array<{ blocks: Array<{ kind: string; text: string }> }> }>
    }
    const caseLectureText = caseLectures.lectures
      .find((l) => l.kpId === 941)!
      .sections.flatMap((s) => s.blocks)
      .map((b) => b.text)
      .join('\n')
    expect(caseLectureText).toContain('“编号（1#-17#）”')
    expect(caseLectureText).toContain('1#驱动气瓶驱动一区选择阀')
    expect(caseLectureText).not.toContain('1"驱动气瓶')
  })

  it('splits prose merged into lecture table headers into full-width note rows', () => {
    for (const [file, kpId] of [
      ['fire_technical_lectures', 740],
      ['fire_comprehensive_lectures', 627],
    ] as const) {
      const data = readData(file) as {
        lectures: Array<{
          kpId: number
          sections: Array<{
            blocks: Array<{
              kind: string
              text: string
              table?: { rows: Array<{ cells: Array<{ text: string; colSpan?: number }> }> }
            }>
          }>
        }>
      }
      const blocks = data.lectures.find((l) => l.kpId === kpId)!.sections.flatMap((s) => s.blocks)
      const tableBlock = blocks.find(
        (b) =>
          b.kind === 'table' &&
          b.table &&
          b.text.includes('长边最大允许长度/m') &&
          b.text.includes('工业建筑自然排烟时'),
      )
      expect(tableBlock, `${file}:${kpId} table`).toBeTruthy()
      const headerTexts = tableBlock!.table!.rows[0].cells.map((c) => c.text)
      expect(headerTexts).toContain('长边最大允许长度/m')
      expect(headerTexts.join('|')).not.toContain('工业建筑自然排烟时')
      const noteRow = tableBlock!.table!.rows.find((r) =>
        r.cells.some((c) => c.text === '工业建筑自然排烟时，尚不应大于建筑内空间净高的8倍。'),
      )
      expect(noteRow?.cells[0]?.colSpan).toBe(3)
      expect(tableBlock!.text).not.toContain('长边最大允许长度/m工业建筑自然排烟时')
      expect(tableBlock!.text).toContain('| 工业建筑自然排烟时，尚不应大于建筑内空间净高的8倍。 |  |  |')
    }
  })
})

describe('lecture table layout guards', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    dom.teardown()
  })

  it('reserves the wide first-column width only for narrow two-column tables', async () => {
    renderComponent(
      h(ExplanationText, {
        text: '',
        structuredTable: {
          rows: [
            {
              isHeader: true,
              cells: [{ text: '序号' }, { text: '名称' }, { text: '别名' }, { text: 'CAS号' }, { text: '临界量/t' }],
            },
            { cells: [{ text: '1' }, { text: '氨' }, { text: '液氨、氨气' }, { text: '7664-41-7' }, { text: '10' }] },
          ],
        },
      }),
      dom.container,
    )
    await flushMicrotasks()
    const wideTable = dom.container.querySelector('table.explanationTable')
    expect(wideTable).toBeTruthy()
    expect(wideTable!.className).not.toContain('explanationTableNarrow')

    renderComponent(
      h(ExplanationText, {
        text: '',
        structuredTable: {
          rows: [
            { isHeader: true, cells: [{ text: '环境温度' }, { text: '最低值' }] },
            { cells: [{ text: '防护区' }, { text: '不低于-10℃' }] },
          ],
        },
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(dom.container.querySelector('table.explanationTable')!.className).toContain('explanationTableNarrow')

    renderComponent(
      h(ExplanationText, {
        text: '| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n| 1 | 2 | 3 |',
      }),
      dom.container,
    )
    await flushMicrotasks()
    expect(dom.container.querySelector('table.explanationTable')!.className).not.toContain('explanationTableNarrow')
  })

  it('scopes the first-column min-width to narrow tables and allows word wrapping in dense tables', () => {
    const css = readCssBundle('src/styles/base-controls.css')
    expect(css).toMatch(/\.explanationTableNarrow\s+\.explanationTableFirstColumn\s*\{[^}]*min-width:\s*128px/)
    expect(css).not.toMatch(/\.explanationTable\s+\.explanationTableFirstColumn\s*\{[^}]*min-width/)
    expect(css).toMatch(/\.explanationTable th,\s*\.explanationTable td\s*\{[^}]*overflow-wrap:\s*break-word/)
  })
})

describe('question bank explanation image alt text', () => {
  it('provides alt text for every explanation image in the fire question banks', () => {
    for (const file of ['fire_technical.json', 'fire_comprehensive.json']) {
      const json = JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')) as {
        questions: Array<{
          sourceLabel: string
          explanationImagePaths?: string[]
          explanationImageAltTexts?: string[]
        }>
      }
      for (const q of json.questions) {
        const paths = q.explanationImagePaths ?? []
        if (paths.length === 0) continue
        expect(q.explanationImageAltTexts?.length, q.sourceLabel).toBe(paths.length)
        expect(q.explanationImageAltTexts?.every((alt) => alt.trim().length > 0)).toBe(true)
      }
    }
  })
})
