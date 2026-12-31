import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { filterSectionBlocksForSearch } from '../components/LectureDrawer'
import { validateLecturePack } from '../lib/lecturePackLoader'
import { formatStructuredTableForSnippet, searchLectures } from '../lib/search'
import {
  countMaskableLectureTableBlock,
  countMaskableTableCellsInStructuredTable,
  resolveStructuredTable,
} from '../lib/tableMask'
import type { LectureEntry, LectureSection, LectureTableData, SubjectLecturePack, SubjectPack } from '../types'

const ROOT_DIR = path.resolve(__dirname, '../..')

describe('Issue #16 structured lecture table schema, masking, search, and regressions', () => {
  const mergedHeaderTable: LectureTableData = {
    caption: '表3-3-15 洒水喷头选型参数',
    rows: [
      {
        isHeader: true,
        cells: [
          { text: '序号', rowSpan: 2, isHeader: true },
          { text: '建筑净空高度', rowSpan: 2, isHeader: true },
          { text: '喷水参数', colSpan: 2, isHeader: true },
        ],
      },
      {
        isHeader: true,
        cells: [
          { text: '喷水强度', isHeader: true },
          { text: '保护面积(m²)', isHeader: true },
        ],
      },
      {
        cells: [{ text: '1' }, { text: '8＜h≤12' }, { text: '12L/(min·m²)' }, { text: '2000' }],
      },
      {
        cells: [{ text: '2' }, { text: '12＜h≤18' }, { text: '16L/(min·m²)' }, { text: '不限' }],
      },
    ],
  }

  const keyValueTable: LectureTableData = {
    keyValue: true,
    rows: [
      {
        cells: [
          { text: '定义', isHeader: true },
          { text: '在规定的试验条件下，闪燃的最低温度称为闪点（甲类液体＜28℃）。' },
        ],
      },
      {
        cells: [{ text: '意义', isHeader: true }, { text: '闪点越低，火灾危险性越大，反之则越小。' }],
      },
    ],
  }

  const textOnlyTable: LectureTableData = {
    rows: [
      {
        isHeader: true,
        cells: [
          { text: '燃烧类型', isHeader: true },
          { text: '举例', isHeader: true },
        ],
      },
      {
        cells: [{ text: '蒸发燃烧' }, { text: '硫、磷、钾、钠、蜡烛' }],
      },
    ],
  }

  it('resolves multi-row rowSpan/colSpan headers and key-value tables accurately', () => {
    const resolvedMerged = resolveStructuredTable(mergedHeaderTable)!
    expect(resolvedMerged.caption).toBe('表3-3-15 洒水喷头选型参数')
    expect(resolvedMerged.keyValue).toBe(false)
    expect(resolvedMerged.columnCount).toBe(4)
    expect(resolvedMerged.headRows).toHaveLength(2)
    expect(resolvedMerged.bodyRows).toHaveLength(2)
    expect(resolvedMerged.columnHeaders).toEqual([
      '序号',
      '建筑净空高度',
      '喷水参数 / 喷水强度',
      '喷水参数 / 保护面积(m²)',
    ])
    expect(resolvedMerged.bodyRows[0].cells.map((c) => c.columnHeader)).toEqual([
      '序号',
      '建筑净空高度',
      '喷水参数 / 喷水强度',
      '喷水参数 / 保护面积(m²)',
    ])

    const resolvedKv = resolveStructuredTable(keyValueTable)!
    expect(resolvedKv.keyValue).toBe(true)
    expect(resolvedKv.headRows).toHaveLength(0)
    expect(resolvedKv.bodyRows).toHaveLength(2)
    expect(resolvedKv.bodyRows[0].cells[0].isHeaderCell).toBe(true)
    expect(resolvedKv.bodyRows[0].cells[1].isHeaderCell).toBe(false)
  })

  it('counts maskable numeric cells accurately across merged, key-value, and text-only structured tables', () => {
    // Row 1: col0 '1' skipped (序号), col1 '8＜h≤12' masked, col2 '12L/(min·m²)' masked, col3 '2000' masked (面积列)
    // Row 2: col0 '2' skipped (序号), col1 '12＜h≤18' masked, col2 '16L/(min·m²)' masked, col3 '不限' not masked
    expect(countMaskableTableCellsInStructuredTable(mergedHeaderTable)).toBe(5)
    // Key-value table: only '＜28℃' in row 1 value cell is maskable
    expect(countMaskableTableCellsInStructuredTable(keyValueTable)).toBe(1)
    // Text-only table: 0 maskable cells so cloze toggle stays hidden
    expect(countMaskableTableCellsInStructuredTable(textOnlyTable)).toBe(0)
    expect(
      countMaskableLectureTableBlock({
        text: '| 燃烧类型 | 举例 |\n| --- | --- |\n| 蒸发燃烧 | 硫、磷 |',
        table: textOnlyTable,
      }),
    ).toBe(0)
    // Falls back to Markdown when block.table is absent
    expect(
      countMaskableLectureTableBlock({
        text: '| 构件 | 耐火极限 |\n| --- | --- |\n| 防火墙 | 3.00h |',
      }),
    ).toBe(1)
    expect(
      countMaskableLectureTableBlock({
        text: '| 耐火极限 |\n| -- |\n| 3.00h |',
        table: { rows: [{ cells: [{ text: '3.00h', colSpan: 1_000_000 }] }] },
      }),
    ).toBe(1)
  })

  it('keeps values eligible for cloze when a key-value label spans into their row', () => {
    const table: LectureTableData = {
      keyValue: true,
      rows: [
        { cells: [{ text: '设置要求', rowSpan: 3 }, { text: '防火隔墙' }] },
        { cells: [{ text: '耐火极限不低于2.00h' }] },
        { cells: [{ text: '例外', isHeader: true }] },
      ],
    }
    const resolved = resolveStructuredTable(table)!
    expect(resolved.bodyRows[0].cells[0]).toMatchObject({ gridCol: 0, isHeaderCell: true })
    expect(resolved.bodyRows[1].cells[0]).toMatchObject({ gridCol: 1, isHeaderCell: false })
    expect(resolved.bodyRows[2].cells[0]).toMatchObject({ gridCol: 1, isHeaderCell: true })
    expect(countMaskableTableCellsInStructuredTable(table)).toBe(1)
  })

  it('keeps header-only tables entirely out of maskable body cells', () => {
    const table: LectureTableData = {
      rows: [
        {
          isHeader: true,
          cells: [
            { text: '3层', isHeader: true },
            { text: '1.5h', isHeader: true },
          ],
        },
      ],
    }
    const resolved = resolveStructuredTable(table)!
    expect(resolved.headRows).toHaveLength(1)
    expect(resolved.bodyRows).toHaveLength(0)
    expect(countMaskableTableCellsInStructuredTable(table)).toBe(0)
  })

  it('uses the Markdown fallback when two merged cells overlap', () => {
    const table: LectureTableData = {
      rows: [
        { cells: [{ text: '前置数据' }, { text: '纵向合并', rowSpan: 2 }] },
        { cells: [{ text: '横向合并', colSpan: 2 }] },
      ],
    }
    expect(resolveStructuredTable(table)).toBeNull()
    expect(
      countMaskableLectureTableBlock({
        table,
        text: '| 规范参数 |\n| --- |\n| 2.00h |',
      }),
    ).toBe(1)
  })

  it('formats structured table captions and cells for full-text search and LectureDrawer filtering', () => {
    const snippetSource = formatStructuredTableForSnippet(mergedHeaderTable)
    expect(snippetSource).toContain('表3-3-15 洒水喷头选型参数')
    expect(snippetSource).toContain('8＜h≤12')
    expect(snippetSource).not.toContain('---')

    const sec: LectureSection = {
      id: 's1',
      title: '一、喷头选型',
      pageStart: 272,
      pageEnd: 272,
      blocks: [
        {
          kind: 'table',
          page: 272,
          text: '| 占位 | 占位 |\n| --- | --- |\n| a | b |',
          table: mergedHeaderTable,
        },
      ],
    }
    const lecture: LectureEntry = {
      kpId: 74,
      code: 'L74',
      lessonNo: 74,
      title: '第74讲 自动喷水灭火系统',
      chapter: '第三篇 建筑消防设施',
      pageStart: 270,
      pageEnd: 275,
      outline: ['喷头选型'],
      sections: [sec],
    }

    const matches = searchLectures({ lectures: [lecture], query: '表3-3-15 16L/(min·m²)', scope: 'tables' })
    expect(matches).toHaveLength(1)
    expect(matches[0].snippet).toContain('表3-3-15')

    const filtered = filterSectionBlocksForSearch(sec, ['表3-3-15', '2000'], '', 'tables')
    expect(filtered.hitCount).toBe(1)
    expect(filtered.visibleBlocks).toHaveLength(1)
  })

  it('validates structured table schema in validateLecturePack and sync-manifest', () => {
    const basePack: SubjectLecturePack = {
      schemaVersion: 1,
      subjectCode: 'fire_technical',
      sourceTitle: '2026精讲',
      lectures: [
        {
          kpId: 1,
          code: 'L01',
          lessonNo: 1,
          title: '第01讲 测试',
          chapter: '第一篇',
          pageStart: 1,
          pageEnd: 2,
          outline: ['测试'],
          sections: [
            {
              id: 's1',
              title: '一、测试',
              pageStart: 1,
              pageEnd: 2,
              blocks: [
                {
                  kind: 'table',
                  page: 1,
                  text: '| 定义 | 在规定的试验条件下，闪燃的最低温度称为闪点（甲类液体＜28℃）。 |\n| --- | --- |\n| 意义 | 闪点越低，火灾危险性越大，反之则越小。 |',
                  table: keyValueTable,
                },
              ],
            },
          ],
        },
      ],
    }

    expect(() => validateLecturePack(basePack, 'fire_technical')).not.toThrow()

    const badRowSpan = structuredClone(basePack)
    badRowSpan.lectures[0].sections[0].blocks[0].table!.rows[0].cells[0].rowSpan = 0
    expect(() => validateLecturePack(badRowSpan, 'fire_technical')).toThrow()

    const emptyRows = structuredClone(basePack)
    emptyRows.lectures[0].sections[0].blocks[0].table!.rows = []
    expect(() => validateLecturePack(emptyRows, 'fire_technical')).toThrow()

    // Verify sync-manifest rejects invalid block.table as well
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'll-table-schema-'))
    try {
      const pubDir = path.join(tmpDir, 'public')
      const dataDir = path.join(pubDir, 'data')
      fs.mkdirSync(dataDir, { recursive: true })
      const miniSubjectPack: SubjectPack = {
        schemaVersion: 1,
        exportedAt: '2026-12-03',
        baseline: 'test',
        subject: { code: 'fire_technical', name: '技术实务', shortName: '技术实务', exam: '一消' },
        years: ['2026'],
        knowledgePoints: [
          {
            id: 1,
            code: 'L01',
            title: '第01讲 测试',
            kind: 'section',
            group: '2026精讲',
            sourceTitle: '2026精讲',
            pageStart: 1,
            pageEnd: 2,
          },
        ],
        questions: [
          {
            id: 101,
            canonicalId: 101,
            sourceKey: 't:2026:1',
            year: '2026',
            questionNo: 1,
            sourceLabel: '2026 #1',
            type: 'single_choice',
            stem: '测试题干',
            options: [
              { id: 'A', text: '选项A' },
              { id: 'B', text: '选项B' },
            ],
            correctOptionIds: ['A'],
            explanation: '解析内容',
            kpIds: [1],
          },
        ],
      }
      fs.writeFileSync(path.join(dataDir, 'fire_technical.json'), JSON.stringify(miniSubjectPack) + '\n')
      fs.writeFileSync(path.join(dataDir, 'fire_technical_lectures.json'), JSON.stringify(badRowSpan) + '\n')
      fs.writeFileSync(
        path.join(dataDir, 'manifest.json'),
        JSON.stringify({
          schemaVersion: 1,
          updatedAt: '2026-12-03',
          subjects: [
            {
              code: 'fire_technical',
              name: '技术实务',
              shortName: '技术实务',
              exam: '一消',
              file: 'data/fire_technical.json',
              sha: '000000000000',
              lectureFile: 'data/fire_technical_lectures.json',
              lectureSha: '000000000000',
              questionCount: 1,
              eligibleCount: 1,
              kpCount: 1,
              years: ['2026'],
            },
          ],
        }) + '\n',
      )
      expect(() =>
        execFileSync(
          process.execPath,
          [
            path.join(ROOT_DIR, 'scripts/sync-manifest.mjs'),
            '--check',
            '--skip-layout',
            '--data-dir',
            dataDir,
            '--public-dir',
            pubDir,
          ],
          { stdio: 'pipe' },
        ),
      ).toThrow(/结构化表格/)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('verifies the 3 exam explanation table fixes in public/data/fire_technical.json', () => {
    const pack = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'public/data/fire_technical.json'), 'utf-8'),
    ) as SubjectPack
    const byId = new Map(pack.questions.map((q) => [q.id, q]))

    const q902830 = byId.get(902830)
    expect(q902830?.explanation).toContain('| 敷设项目 | 电气火灾隐患情形 |')
    expect(q902830?.explanation).not.toContain('|  |  | 式 |  |')

    const q902915 = byId.get(902915)
    expect(q902915?.explanation).toContain('| θ≤15° |')
    expect(q902915?.explanation).toContain('| θ>30° |')
    expect(q902915?.explanation).not.toContain('| 0≤15° |')
    expect(q902915?.explanation).not.toContain('| 0>30° |')

    const q903052 = byId.get(903052)
    expect(q903052?.explanation).toContain('| 防护冷却 |')
    expect(q903052?.explanation).not.toContain('| 防护却 |')
  })

  it('enforces 100% structured table coverage and quality invariants across all 872 lecture tables', () => {
    const expectedCounts: Record<string, number> = {
      'fire_technical_lectures.json': 350,
      'fire_comprehensive_lectures.json': 221,
      'fire_case_lectures.json': 279,
      'other_safety_lectures.json': 22,
    }
    let totalTables = 0

    for (const [file, expected] of Object.entries(expectedCounts)) {
      const pack = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/data', file), 'utf-8')) as SubjectLecturePack
      let count = 0
      for (const lec of pack.lectures) {
        for (const sec of lec.sections) {
          for (const blk of sec.blocks) {
            if (blk.kind !== 'table') continue
            count += 1
            totalTables += 1
            expect(blk.table).toBeDefined()
            expect(blk.text.startsWith('【表】')).toBe(false)
            const tbl = blk.table!
            expect(tbl.rows.length).toBeGreaterThan(0)
            let hCount = 0
            while (hCount < tbl.rows.length && tbl.rows[hCount].isHeader) {
              hCount += 1
            }
            expect(hCount).toBeLessThan(tbl.rows.length)
            // Verify exact rectangular grid geometry (zero overlap, zero rowSpan overflow, zero ragged rows)
            const grid = new Set<string>()
            let maxCol = 0
            for (let ri = 0; ri < tbl.rows.length; ri += 1) {
              let ci = 0
              for (const cell of tbl.rows[ri].cells) {
                while (grid.has(`${ri},${ci}`)) ci += 1
                const rs = cell.rowSpan ?? 1
                const cs = cell.colSpan ?? 1
                expect(ri + rs).toBeLessThanOrEqual(tbl.rows.length)
                for (let dr = 0; dr < rs; dr += 1) {
                  for (let dc = 0; dc < cs; dc += 1) {
                    const key = `${ri + dr},${ci + dc}`
                    expect(grid.has(key)).toBe(false)
                    grid.add(key)
                  }
                }
                ci += cs
                if (ci > maxCol) maxCol = ci
              }
            }
            const resolved = resolveStructuredTable(tbl)
            expect(resolved?.columnCount).toBe(maxCol)
            if (tbl.keyValue) {
              for (const row of resolved!.bodyRows) {
                for (const cell of row.cells) {
                  expect(cell.isHeaderCell).toBe(cell.cell.isHeader ?? cell.gridCol === 0)
                }
              }
            }
            for (let ri = 0; ri < tbl.rows.length; ri += 1) {
              for (let ci = 0; ci < maxCol; ci += 1) {
                expect(grid.has(`${ri},${ci}`)).toBe(true)
              }
            }
            if (!tbl.keyValue && hCount > 0) {
              const r0Texts = tbl.rows[0].cells.map((c) => c.text)
              for (const t of r0Texts) {
                expect(t).not.toMatch(/^(\d+[.．、）)]|（\d+）)/)
              }
              if (r0Texts.length === 2 && r0Texts[1].length >= 28) {
                expect(r0Texts[1]).not.toMatch(/[。；，]/)
              }
            }
            for (let ri = 0; ri < hCount; ri += 1) {
              for (const cell of tbl.rows[ri].cells) {
                expect(ri + (cell.rowSpan ?? 1)).toBeLessThanOrEqual(hCount)
              }
            }
            for (const row of tbl.rows) {
              for (const cell of row.cells) {
                expect(cell.text).not.toMatch(/^[、，。；：！？）》】]/)
                expect(cell.text).not.toMatch(/[；;]{2,}/)
                expect(cell.text).not.toMatch(/\d\s+\d/)
                expect(cell.text).not.toMatch(/[％／]/)
              }
            }
          }
        }
      }
      expect(count).toBe(expected)
    }
    expect(totalTables).toBe(872)

    // Regression: re-imported other-safety tables must preserve semantic header cells and spans.
    const otherSafety = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'public/data/other_safety_lectures.json'), 'utf-8'),
    ) as SubjectLecturePack
    const lecture58 = otherSafety.lectures.find((lec) => lec.title.includes('第58讲'))
    const mergedOtherSafetyTable = lecture58?.sections
      .flatMap((sec) => sec.blocks)
      .find((blk) => blk.kind === 'table' && blk.table?.rows[0]?.cells[0]?.text === '有限空间名称：澄清池1#~5#')?.table
    expect(mergedOtherSafetyTable).toBeDefined()
    expect(mergedOtherSafetyTable!.keyValue).not.toBe(true)
    expect(mergedOtherSafetyTable!.rows[0].isHeader).toBe(true)
    expect(mergedOtherSafetyTable!.rows[0].cells.every((cell) => cell.isHeader === true)).toBe(true)
    const resolvedOtherSafetyTable = resolveStructuredTable(mergedOtherSafetyTable!)!
    expect(resolvedOtherSafetyTable.headRows).toHaveLength(1)
    expect(resolvedOtherSafetyTable.headRows[0].cells[0]).toMatchObject({ isHeaderCell: true, colSpan: 2 })

    // Spot-check Issue #16 benchmark tables (L3 keyValue table & L74 表3-3-15)
    const tech = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'public/data/fire_technical_lectures.json'), 'utf-8'),
    ) as SubjectLecturePack
    const l3Lec = tech.lectures.find((l) => l.kpId === 683)
    expect(l3Lec).toBeDefined()
    const l3Tables = l3Lec!.sections.flatMap((s) => s.blocks).filter((b) => b.kind === 'table')
    const kvTable = l3Tables.find((b) => b.table?.rows.some((r) => r.cells.some((c) => c.text === '定义')))
    expect(kvTable?.table?.keyValue).toBe(true)
    expect(kvTable?.table?.rows.some((r) => r.cells.some((c) => c.text === '意义'))).toBe(true)

    const t3315Lec = tech.lectures.find((l) => l.kpId === 579)
    expect(t3315Lec).toBeDefined()
    const t3315Tables = t3315Lec!.sections.flatMap((s) => s.blocks).filter((b) => b.kind === 'table')
    const t3315 = t3315Tables.find((b) => b.table?.caption?.includes('3-3-15'))
    expect(t3315).toBeDefined()
    expect(t3315!.text).toContain('8＜h≤12')
  })
})
