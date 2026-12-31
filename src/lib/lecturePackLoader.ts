import type { SubjectLecturePack } from '../types'
import { isSafeDataImagePath } from './dataContract.mjs'
import { assertPackCondition, loadVerifiedJsonPack, registerPackCacheClearer } from './packCache'

const lecturePackCache = new Map<string, SubjectLecturePack>()
const inFlightLecturePacks = new Map<string, Promise<SubjectLecturePack>>()

registerPackCacheClearer((file) => {
  if (file) {
    lecturePackCache.delete(file)
    inFlightLecturePacks.delete(file)
    return
  }
  lecturePackCache.clear()
  inFlightLecturePacks.clear()
})

const VALID_LECTURE_BLOCK_KINDS = new Set(['heading', 'text', 'table', 'example', 'note'])

function isValidLectureTableData(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const tbl = raw as Record<string, unknown>
  if (tbl.caption !== undefined && typeof tbl.caption !== 'string') return false
  if (tbl.keyValue !== undefined && typeof tbl.keyValue !== 'boolean') return false
  if (!Array.isArray(tbl.rows) || tbl.rows.length === 0) return false
  for (const row of tbl.rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    const r = row as Record<string, unknown>
    if (r.isHeader !== undefined && typeof r.isHeader !== 'boolean') return false
    if (!Array.isArray(r.cells) || r.cells.length === 0) return false
    for (const cell of r.cells) {
      if (!cell || typeof cell !== 'object' || Array.isArray(cell)) return false
      const c = cell as Record<string, unknown>
      if (typeof c.text !== 'string') return false
      if (c.isHeader !== undefined && typeof c.isHeader !== 'boolean') return false
      if (c.rowSpan !== undefined && (typeof c.rowSpan !== 'number' || !Number.isInteger(c.rowSpan) || c.rowSpan < 1)) {
        return false
      }
      if (c.colSpan !== undefined && (typeof c.colSpan !== 'number' || !Number.isInteger(c.colSpan) || c.colSpan < 1)) {
        return false
      }
    }
  }
  return true
}

interface LectureTableLike {
  caption?: string
  rows: Array<{
    isHeader?: boolean
    cells: Array<{ text: string; rowSpan?: number; colSpan?: number; isHeader?: boolean }>
  }>
}

function buildLectureTableGrid(table: LectureTableLike) {
  const occupied = new Map<string, string>()
  let maxCols = 0
  for (let r = 0; r < table.rows.length; r += 1) {
    let c = 0
    for (const cell of table.rows[r].cells) {
      while (occupied.has(`${r},${c}`)) c += 1
      const rowSpan = Number.isInteger(cell.rowSpan) && cell.rowSpan! > 0 ? cell.rowSpan! : 1
      const colSpan = Number.isInteger(cell.colSpan) && cell.colSpan! > 0 ? cell.colSpan! : 1
      const text = String(cell.text ?? '')
        .replace(/\|/g, '｜')
        .replace(/\n/g, ' ')
        .trim()
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < colSpan; dc += 1) {
          occupied.set(`${r + dr},${c + dc}`, dr === 0 && dc === 0 ? text : '')
        }
      }
      c += colSpan
      if (c > maxCols) maxCols = c
    }
  }
  const grid = table.rows.map((_, r) => Array.from({ length: maxCols }, (_, c) => occupied.get(`${r},${c}`) ?? ''))
  return { grid, maxCols }
}

function renderLectureTableMarkdown(table: LectureTableLike) {
  const caption = typeof table.caption === 'string' ? table.caption.trim() : ''
  const { grid, maxCols } = buildLectureTableGrid(table)
  const lines: string[] = []
  if (caption) {
    lines.push(caption)
    lines.push('')
  }
  if (maxCols === 0) return lines.join('\n').trim()
  grid.forEach((row, rowIndex) => {
    lines.push(`| ${row.join(' | ')} |`)
    if (rowIndex === 0) {
      lines.push(`| ${Array.from({ length: maxCols }, () => '---').join(' | ')} |`)
    }
  })
  return lines.join('\n').trim()
}

function parseMarkdownTableRow(line: string): string[] {
  const source = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return source.split('|').map((cell) => cell.trim())
}

function validateLectureTableBlock(table: LectureTableLike, blockText: string, location: string): void {
  const hasHeaderMarker = table.rows.some(
    (row) => row.isHeader === true || row.cells.some((cell) => cell.isHeader === true),
  )
  assertPackCondition(hasHeaderMarker, `${location}缺少 isHeader 表头标记`)
  if (!(table as { keyValue?: boolean }).keyValue) {
    let seenBodyRow = false
    table.rows.forEach((row, rowIndex) => {
      const isHeaderRow = row.isHeader === true || row.cells.every((cell) => cell.isHeader === true)
      assertPackCondition(!(isHeaderRow && seenBodyRow), `${location}表头行必须连续位于表格顶部`)
      assertPackCondition(rowIndex > 0 || isHeaderRow, `${location}首行未标记为表头 isHeader`)
      if (!isHeaderRow) seenBodyRow = true
    })
  }
  const text = blockText.trim()
  // Production builds strip redundant Markdown from structured tables to keep data packs small.
  // Source/data:check still validates the full Markdown before minification; at runtime an empty
  // text field is therefore valid as long as the structured table itself passed validation above.
  if (!text) return
  const { grid, maxCols } = buildLectureTableGrid(table)
  const lines = text.split('\n')
  const firstPipeIndex = lines.findIndex((line) => line.trim().startsWith('|'))
  assertPackCondition(firstPipeIndex >= 0, `${location} markdown 缺少表格内容`)
  const caption = typeof table.caption === 'string' ? table.caption.trim() : ''
  if (caption) {
    assertPackCondition(
      lines.slice(0, firstPipeIndex).some((line) => line.trim() === caption),
      `${location} markdown 缺少表题 caption`,
    )
  }
  const pipeLines = lines.slice(firstPipeIndex).filter((line) => line.trim().startsWith('|'))
  assertPackCondition(pipeLines.length === grid.length + 1, `${location} markdown 行数与结构化表格不一致`)
  const headerCells = parseMarkdownTableRow(pipeLines[0])
  assertPackCondition(headerCells.length === maxCols, `${location} markdown 列数与结构化表格不一致`)
  const separatorCells = parseMarkdownTableRow(pipeLines[1])
  assertPackCondition(
    separatorCells.length === maxCols && separatorCells.every((cell) => /^:?-{3,}:?$/.test(cell)),
    `${location} markdown 分隔行缺失或列数不一致`,
  )
  for (let rowIndex = 0; rowIndex < grid.length; rowIndex += 1) {
    const cells = parseMarkdownTableRow(rowIndex === 0 ? pipeLines[0] : pipeLines[rowIndex + 1])
    assertPackCondition(cells.length === maxCols, `${location} markdown 第 ${rowIndex + 1} 行列数与结构化表格不一致`)
    for (let colIndex = 0; colIndex < maxCols; colIndex += 1) {
      assertPackCondition(
        cells[colIndex] === grid[rowIndex][colIndex],
        `${location} markdown 第 ${rowIndex + 1} 行第 ${colIndex + 1} 列与结构化表格不一致`,
      )
    }
  }
  assertPackCondition(text === renderLectureTableMarkdown(table), `${location} markdown 与结构化 table 不一致`)
}

export function validateLecturePack(raw: unknown, expectedSubjectCode?: string): SubjectLecturePack {
  assertPackCondition(raw && typeof raw === 'object', '讲义包格式无效：不是 JSON 对象')
  const pack = raw as Partial<SubjectLecturePack>
  assertPackCondition(pack.schemaVersion === 1, `讲义包版本不受支持：${String(pack.schemaVersion)}`)
  assertPackCondition(typeof pack.subjectCode === 'string' && pack.subjectCode.trim().length > 0, '讲义包缺少科目编码')
  if (expectedSubjectCode) {
    assertPackCondition(
      pack.subjectCode === expectedSubjectCode,
      `讲义包科目不匹配：期望 ${expectedSubjectCode}，实际 ${pack.subjectCode}`,
    )
  }
  assertPackCondition(typeof pack.sourceTitle === 'string', '讲义包缺少来源标题')
  assertPackCondition(Array.isArray(pack.lectures) && pack.lectures.length > 0, '讲义包内容为空')

  const seenLectureKpIds = new Set<number>()
  const seenPositiveLessonNos = new Set<number>()
  let seenPositiveLesson = false
  let previousLessonNo = -1
  let previousIntroSuffix = -1
  for (const lec of pack.lectures) {
    assertPackCondition(
      lec &&
        Number.isInteger(lec.kpId) &&
        lec.kpId > 0 &&
        !seenLectureKpIds.has(lec.kpId) &&
        typeof lec.code === 'string' &&
        Number.isInteger(lec.lessonNo) &&
        lec.lessonNo >= 0 &&
        typeof lec.title === 'string' &&
        typeof lec.chapter === 'string' &&
        typeof lec.pageStart === 'number' &&
        Number.isFinite(lec.pageStart) &&
        typeof lec.pageEnd === 'number' &&
        Number.isFinite(lec.pageEnd) &&
        lec.pageStart <= lec.pageEnd &&
        Array.isArray(lec.outline) &&
        lec.outline.every((item) => typeof item === 'string') &&
        Array.isArray(lec.sections) &&
        lec.sections.length > 0,
      `讲义包存在无效讲次（kpId=${String((lec as { kpId?: unknown } | undefined)?.kpId ?? '未知')}）`,
    )
    seenLectureKpIds.add(lec.kpId)
    assertPackCondition(lec.lessonNo >= previousLessonNo, `讲义包讲次顺序必须按 lessonNo 递增（kpId=${lec.kpId}）`)
    previousLessonNo = lec.lessonNo
    if (lec.lessonNo > 0) {
      assertPackCondition(
        !seenPositiveLessonNos.has(lec.lessonNo),
        `讲义包存在重复 lessonNo：${lec.lessonNo}（kpId=${lec.kpId}）`,
      )
      seenPositiveLessonNos.add(lec.lessonNo)
      seenPositiveLesson = true
    } else {
      assertPackCondition(!seenPositiveLesson, `导学讲次 lessonNo=0 必须排在正课之前（kpId=${lec.kpId}）`)
      assertPackCondition(
        lec.title.includes('导学') || lec.chapter.includes('导学'),
        `lessonNo=0 仅允许用于导学讲次（kpId=${lec.kpId}）`,
      )
      const suffixMatch = lec.title.match(/第0-(\d+)讲/)
      if (suffixMatch) {
        const suffix = Number(suffixMatch[1])
        assertPackCondition(
          suffix >= previousIntroSuffix,
          `导学讲次必须按第0-2、0-3、0-4讲顺序排列（kpId=${lec.kpId}）`,
        )
        previousIntroSuffix = suffix
      }
    }
    const seenSectionIds = new Set<string>()
    for (const sec of lec.sections) {
      assertPackCondition(
        sec &&
          typeof sec.id === 'string' &&
          sec.id.trim().length > 0 &&
          !seenSectionIds.has(sec.id) &&
          typeof sec.title === 'string' &&
          typeof sec.pageStart === 'number' &&
          Number.isFinite(sec.pageStart) &&
          typeof sec.pageEnd === 'number' &&
          Number.isFinite(sec.pageEnd) &&
          sec.pageStart <= sec.pageEnd &&
          Array.isArray(sec.blocks) &&
          sec.blocks.every(
            (b) =>
              b &&
              VALID_LECTURE_BLOCK_KINDS.has(b.kind) &&
              typeof b.page === 'number' &&
              Number.isFinite(b.page) &&
              typeof b.text === 'string' &&
              (b.table === undefined || isValidLectureTableData(b.table)) &&
              (b.linkedQuestionId === undefined ||
                (typeof b.linkedQuestionId === 'number' &&
                  Number.isInteger(b.linkedQuestionId) &&
                  b.linkedQuestionId > 0)) &&
              (b.imagePaths === undefined ||
                (Array.isArray(b.imagePaths) &&
                  b.imagePaths.every((p) => typeof p === 'string' && isSafeDataImagePath(p)) &&
                  (b.imagePaths.length === 0 ||
                    (Array.isArray(b.imageAltTexts) &&
                      b.imageAltTexts.length === b.imagePaths.length &&
                      b.imageAltTexts.every((alt) => typeof alt === 'string' && alt.trim().length > 0))))),
          ),
        `讲义包存在无效小节（kpId=${lec.kpId}）`,
      )
      for (const block of sec.blocks) {
        if (block.kind !== 'table') continue
        assertPackCondition(Boolean(block.table), `讲义包存在无效小节（kpId=${lec.kpId}）`)
        validateLectureTableBlock(
          block.table as LectureTableLike,
          block.text,
          `讲义包存在无效表格（kpId=${lec.kpId}/${sec.id}）：`,
        )
      }
      seenSectionIds.add(sec.id)
    }
  }

  return pack as SubjectLecturePack
}

export async function loadSubjectLecturePack(
  file: string,
  expected?: { sha?: string; subjectCode?: string; shortName?: string },
): Promise<SubjectLecturePack> {
  return loadVerifiedJsonPack({
    file,
    invalidPathMessage: `讲义路径非法：${file}`,
    expectedSha: expected?.sha,
    integrityLabel: expected?.shortName ?? expected?.subjectCode ?? file,
    packLabel: '讲义',
    cache: lecturePackCache,
    inFlight: inFlightLecturePacks,
    validate: (parsed) => validateLecturePack(parsed, expected?.subjectCode),
  })
}
