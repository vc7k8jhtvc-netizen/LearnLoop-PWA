import crypto from 'node:crypto'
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

const LECTURE_PACK_CODES = ['fire_technical', 'fire_comprehensive', 'fire_case', 'other_safety']

function renderLectureTableMarkdown(table: {
  caption?: string
  rows: Array<{
    isHeader?: boolean
    cells: Array<{ text: string; rowSpan?: number; colSpan?: number; isHeader?: boolean }>
  }>
}): string {
  const occupied = new Map<string, string>()
  let maxCols = 0
  table.rows.forEach((row, r) => {
    let c = 0
    for (const cell of row.cells) {
      while (occupied.has(`${r},${c}`)) c += 1
      const rowSpan = cell.rowSpan ?? 1
      const colSpan = cell.colSpan ?? 1
      const text = cell.text.replace(/\|/g, '｜').replace(/\n/g, ' ').trim()
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < colSpan; dc += 1) {
          occupied.set(`${r + dr},${c + dc}`, dr === 0 && dc === 0 ? text : '')
        }
      }
      c += colSpan
      maxCols = Math.max(maxCols, c)
    }
  })
  const caption = typeof table.caption === 'string' ? table.caption.trim() : ''
  const lines: string[] = []
  if (caption) {
    lines.push(caption)
    lines.push('')
  }
  table.rows.forEach((_, r) => {
    const row = Array.from({ length: maxCols }, (_, c) => occupied.get(`${r},${c}`) ?? '')
    lines.push(`| ${row.join(' | ')} |`)
    if (r === 0) lines.push(`| ${Array.from({ length: maxCols }, () => '---').join(' | ')} |`)
  })
  return lines.join('\n').trim()
}

const VERBATIM_IGNORE_RE = /[\s，,。.．、；;：:（）()【】[\]“”"'‘’·\-—_/~～?？]/g
function normalizeVerbatim(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(VERBATIM_IGNORE_RE, '')
}
const STEM_NEGATION_RE =
  /(不符合|不属于|不包括|不正确|不能|不应|不得|不可|不是|错误|不满足|无需|不必|无须|禁止|严禁|不允许)/

function extractStemFromBlock(block: { kind: string; text: string }): string {
  let raw = block.text
  const answerIdx = raw.search(/(?:^|\n|\s)(?:【(?:参考)?答案】|答案[：:])/)
  if (answerIdx >= 0) raw = raw.slice(0, answerIdx)
  const lines = raw.split('\n')
  let end = lines.length
  if (block.kind === 'example') {
    const optionLine = lines.findIndex((line) => /^\s*[A-E]\s*[．.、]/.test(line))
    if (optionLine >= 0) end = optionLine
  }
  return lines
    .slice(0, Math.max(1, end))
    .join(' ')
    .trim()
    .replace(/^\s*\d+\s*[.．、]\s*/, '')
    .replace(/^【[^】]*】\s*/, '')
    .replace(/\s*[（(]20\d{2}[）)]\s*$/, '')
    .trim()
}

describe('lecture deduplication, table markdown and verbatim parity', () => {
  it('removes duplicate table blocks and keeps every table markdown synchronized with structured data', () => {
    let totalDuplicates = 0
    for (const file of LECTURE_PACK_CODES) {
      const data = readData(`${file}_lectures`) as {
        lectures: Array<{
          kpId: number
          sections: Array<{
            id: string
            blocks: Array<{
              kind: string
              text: string
              table?: {
                caption?: string
                keyValue?: boolean
                rows: Array<{
                  isHeader?: boolean
                  cells: Array<{ text: string; rowSpan?: number; colSpan?: number; isHeader?: boolean }>
                }>
              }
            }>
          }>
        }>
      }
      for (const lecture of data.lectures) {
        for (const section of lecture.sections) {
          const seenBlocks = new Set<string>()
          const seenTables = new Set<string>()
          for (const block of section.blocks) {
            const key = block.text.replace(/\s+/g, '')
            if (block.text.length >= 11) {
              if (seenBlocks.has(key)) totalDuplicates += 1
              else seenBlocks.add(key)
            }
            if (block.kind !== 'table') continue
            expect(block.table, `${file} kp${lecture.kpId}/${section.id} missing structured table`).toBeTruthy()
            if (seenTables.has(key)) {
              throw new Error(`${file} kp${lecture.kpId}/${section.id} has duplicate table block`)
            }
            seenTables.add(key)
            const table = block.table!
            expect(block.text, `${file} kp${lecture.kpId}/${section.id} table markdown drift`).toBe(
              renderLectureTableMarkdown(table),
            )
            expect(block.text).toContain('| --- |')
            const hasHeaderMarker = table.rows.some(
              (row) => row.isHeader === true || row.cells.some((cell) => cell.isHeader === true),
            )
            expect(hasHeaderMarker, `${file} kp${lecture.kpId}/${section.id} header marker`).toBe(true)
            if (!table.keyValue) {
              expect(table.rows[0]?.isHeader, `${file} kp${lecture.kpId}/${section.id} row0 header`).toBe(true)
            }
          }
        }
      }
    }
    // Remaining repeated blocks are intentional Q&A / parallel checklist repeats.
    expect(totalDuplicates).toBeLessThanOrEqual(180)
  })

  it('keeps every verbatim lecture example and linked case block aligned with the question bank', () => {
    const packs = new Map<
      string,
      { questions: Array<{ id: number; stem: string; options: Array<{ id: string; text: string }> }> }
    >()
    for (const code of LECTURE_PACK_CODES) {
      const questionCode = code
      packs.set(questionCode, readData(questionCode) as never)
    }
    const questionsById = new Map<number, { stem: string; options: Array<{ id: string; text: string }> }>()
    for (const pack of packs.values()) {
      for (const question of pack.questions) questionsById.set(question.id, question)
    }
    let linkedTotal = 0
    for (const file of LECTURE_PACK_CODES) {
      const data = readData(`${file}_lectures`) as {
        lectures: Array<{
          kpId: number
          sections: Array<{
            id: string
            blocks: Array<{
              kind: string
              text: string
              linkedQuestionId?: number
            }>
          }>
        }>
      }
      for (const lecture of data.lectures) {
        for (const section of lecture.sections) {
          for (const block of section.blocks) {
            if (block.linkedQuestionId === undefined) continue
            const question = questionsById.get(block.linkedQuestionId)
            expect(question, `${file} kp${lecture.kpId}/${section.id} missing linked question`).toBeDefined()
            linkedTotal += 1
            const lectureStem = normalizeVerbatim(extractStemFromBlock(block))
            const questionStem = normalizeVerbatim(question!.stem)
            // Polarity (e.g. 符合 vs 不符合) must never flip in verbatim lecture cards.
            expect(STEM_NEGATION_RE.test(lectureStem), `${file} Q${block.linkedQuestionId} polarity`).toBe(
              STEM_NEGATION_RE.test(questionStem),
            )
            if (block.kind === 'example') {
              expect(lectureStem, `${file} Q${block.linkedQuestionId} example stem drift`).toBe(questionStem)
              const lines = block.text.split('\n')
              const answerIndex = lines.findIndex((line) => /^\s*(?:【答案】|答案[：:])/.test(line))
              expect(answerIndex, `${file} Q${block.linkedQuestionId} missing answer`).toBeGreaterThanOrEqual(0)
              const beforeAnswer = lines.slice(0, answerIndex).join('\n')
              const optionMatches = [...beforeAnswer.matchAll(/(?:^|\n|\s)([A-E])\s*[．.、]\s*/g)]
              const lectureOptions = new Map<string, string>()
              optionMatches.forEach((match, index) => {
                const start = match.index! + match[0].length
                const end = index + 1 < optionMatches.length ? optionMatches[index + 1].index! : beforeAnswer.length
                lectureOptions.set(match[1], beforeAnswer.slice(start, end).trim())
              })
              expect([...lectureOptions.keys()].sort().join(''), `${file} Q${block.linkedQuestionId} labels`).toBe(
                question!.options
                  .map((option) => option.id)
                  .sort()
                  .join(''),
              )
              for (const option of question!.options) {
                expect(
                  normalizeVerbatim(lectureOptions.get(option.id) ?? ''),
                  `${file} Q${block.linkedQuestionId} option ${option.id}`,
                ).toBe(normalizeVerbatim(option.text))
              }
            } else {
              // Linked case sub-question text blocks may retain lecture-only historical annotations.
              expect(
                lectureStem.startsWith(questionStem) || questionStem.startsWith(lectureStem),
                `${file} Q${block.linkedQuestionId} linked text stem drift`,
              ).toBe(true)
            }
          }
        }
      }
    }
    expect(linkedTotal).toBeGreaterThan(500)
  })

  it('keeps explicit notice answer recommendations consistent and conflict hints renderable', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')) as {
      subjects: Array<{ code: string; file: string }>
    }
    const noticeAnswerRe =
      /(?:答案(?:应为|应是|应选|选|为|改为)|应选|改为)\s*[:：]?\s*([A-E](?:\s*[、,，/和与及]?\s*[A-E])*)/
    for (const subject of manifest.subjects) {
      const pack = readData(subject.file.replace(/^data\//, '').replace(/\.json$/, '')) as {
        questions: Array<{
          id: number
          correctOptionIds: string[]
          notice?: { label?: string; detail?: string }
        }>
      }
      for (const question of pack.questions) {
        if (!question.notice) continue
        expect(question.notice.label?.trim(), `Q${question.id} notice label`).toBeTruthy()
        expect(question.notice.detail?.trim(), `Q${question.id} notice detail`).toBeTruthy()
        const match = `${question.notice.label} ${question.notice.detail}`.match(noticeAnswerRe)
        if (!match) continue
        const recommended = [...new Set(match[1].match(/[A-E]/g) ?? [])].sort().join('')
        const actual = [...new Set(question.correctOptionIds.map((id) => id.toUpperCase()))].sort().join('')
        expect(recommended, `Q${question.id} notice answer recommendation`).toBe(actual)
      }
    }
  })
})

describe('audit cleanup and image alt verification', () => {
  it('removes meaningless fragments, merges split sentences, and verifies reused/duplicate image alt texts', () => {
    const techLectures = readData('fire_technical_lectures') as {
      lectures: Array<{
        kpId: number
        sections: Array<{ id: string; blocks: Array<{ text: string }> }>
      }>
    }
    const compLectures = readData('fire_comprehensive_lectures') as typeof techLectures
    const caseLectures = readData('fire_case_lectures') as typeof techLectures

    expect(techLectures.lectures.find((lecture) => lecture.kpId === 742)!.sections.some((s) => s.id === 's1')).toBe(
      false,
    )
    expect(compLectures.lectures.find((lecture) => lecture.kpId === 591)!.sections.some((s) => s.id === 's1')).toBe(
      false,
    )
    const kp684Blocks = techLectures.lectures
      .find((lecture) => lecture.kpId === 684)!
      .sections.find((s) => s.id === 's2')!.blocks
    expect(kp684Blocks.some((block) => block.text === '故。')).toBe(false)
    expect(kp684Blocks.some((block) => block.text.includes('直接经济损失的事故。'))).toBe(true)
    const kp903Block = caseLectures.lectures
      .find((lecture) => lecture.kpId === 903)!
      .sections.find((s) => s.id === 's2')!.blocks[0]
    expect(kp903Block.text.endsWith('：')).toBe(false)

    const findAlt = (file: string, kpId: number, imagePath: string) => {
      const pack = readData(file) as {
        lectures: Array<{
          kpId: number
          sections: Array<{ blocks: Array<{ imagePaths?: string[]; imageAltTexts?: string[] }> }>
        }>
      }
      const alts: string[] = []
      for (const lecture of pack.lectures.filter((item) => item.kpId === kpId)) {
        for (const section of lecture.sections) {
          for (const block of section.blocks) {
            const index = block.imagePaths?.indexOf(imagePath) ?? -1
            if (index >= 0 && block.imageAltTexts?.[index]) alts.push(block.imageAltTexts[index])
          }
        }
      }
      return alts
    }

    for (const alt of findAlt('fire_technical_lectures', 574, './data/images/fire_technical/lecture_p308_1.webp')) {
      expect(alt).toContain('称重报警仪')
    }
    for (const alt of findAlt('fire_technical_lectures', 734, './data/images/fire_technical/lecture_p308_1.webp')) {
      expect(alt).toContain('称重报警仪')
    }
    for (const alt of findAlt('fire_technical_lectures', 589, './data/images/fire_technical/lecture_p369_2.webp')) {
      expect(alt).toContain('防火分区二')
    }
    for (const alt of findAlt('fire_technical_lectures', 745, './data/images/fire_technical/lecture_p369_2.webp')) {
      expect(alt).toContain('防火分区二')
    }
    for (const alt of findAlt('fire_technical_lectures', 744, './data/images/fire_technical/lecture_p379_1.webp')) {
      expect(alt).toContain('防爆型')
    }
    for (const alt of findAlt('fire_technical_lectures', 748, './data/images/fire_technical/lecture_p397_1.webp')) {
      expect(alt).toContain('汉字火灾显示盘')
    }
    for (const alt of findAlt('fire_technical_lectures', 749, './data/images/fire_technical/lecture_p397_1.webp')) {
      expect(alt).toContain('汉字火灾显示盘')
    }
    for (const alt of findAlt('fire_case_lectures', 908, './data/images/fire_case/lecture_p051_1.webp')) {
      expect(alt).toContain('66～68m²')
      expect(alt).toContain('19～32m²')
    }
    for (const alt of findAlt('fire_case_lectures', 912, './data/images/fire_case/lecture_p051_1.webp')) {
      expect(alt).toContain('66～68m²')
      expect(alt).toContain('19～32m²')
    }
    for (const alt of findAlt('fire_case_lectures', 902, './data/images/fire_case/lecture_p010_1.webp')) {
      expect(alt).toContain('66～68m²')
      expect(alt).toContain('19～32m²')
    }
    for (const alt of findAlt('other_safety_lectures', 2019, './data/images/other_safety/lecture_p062_1.webp')) {
      expect(alt).toContain('可重复启闭')
    }

    const hashOf = (rel: string) =>
      crypto
        .createHash('sha256')
        .update(fs.readFileSync(path.resolve(__dirname, '../../public', rel)))
        .digest('hex')
    expect(hashOf('data/images/fire_case/lecture_p192_1.webp')).toBe(
      hashOf('data/images/fire_technical/lecture_p323_1.webp'),
    )
    expect(hashOf('data/images/fire_comprehensive/lecture_p057_2.webp')).toBe(
      hashOf('data/images/fire_technical/lecture_p159_1.webp'),
    )
  })
})
