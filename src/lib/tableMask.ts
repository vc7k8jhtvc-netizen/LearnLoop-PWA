import type { LectureBlock, LectureTableCell, LectureTableData, LectureTableRow } from '../types'
import { splitMarkdownTableRow } from './markdown'

export interface TableMaskSegment {
  text: string
  masked: boolean
}

export interface ResolvedStructuredTableCell {
  cell: LectureTableCell
  rowIndex: number
  cellIndex: number
  gridCol: number
  rowSpan: number
  colSpan: number
  isHeaderCell: boolean
  columnHeader: string
}

export interface ResolvedStructuredTableRow {
  rowIndex: number
  isHeaderRow: boolean
  cells: ResolvedStructuredTableCell[]
}

export interface ResolvedStructuredTable {
  caption: string
  keyValue: boolean
  columnCount: number
  headRows: ResolvedStructuredTableRow[]
  bodyRows: ResolvedStructuredTableRow[]
  columnHeaders: string[]
}

const MAX_MASK_CELL_LENGTH = 768
const MAX_TABLE_COLUMNS = 256
const MAX_TABLE_GRID_CELLS = 32_768
const MAX_MARKDOWN_LENGTH = 65_536

const SIGNED_NUMBER_SOURCE = '-?\\d+(?:\\.\\d+)?(?:\\s*[／/]\\s*\\d+(?:\\.\\d+)?)?'
const RANGE_SOURCE = `${SIGNED_NUMBER_SOURCE}(?:\\s*[~～\\-—]\\s*${SIGNED_NUMBER_SOURCE})?`
const PURE_NUMERIC_CELL_RE = new RegExp(`^[≤≥＜＞<>约]?\\s*${RANGE_SOURCE}(?:\\s*(?:%|％))?$`)

const FOUR_DIGIT_YEAR_RE = /^(?:19|20)\d{2}$/
const YEAR_RANGE_RE = /^(?:19|20)\d{2}\s*年?\s*[~～\-—]\s*(?:19|20)\d{2}\s*年?$/
const CALENDAR_DATE_RE =
  /(?:\d{4}\s*年(?:\s*\d{1,2}\s*月)?(?:\s*\d{1,2}\s*日)?(?:\s*\d{1,2}\s*[时点]\s*\d{1,2}\s*分?)?)/g
const SERIAL_COLUMN_RE = /^(?:序号|编号|序|标准号|标准编号|规范号|规范编号|图集号|条文号|条款号)$/
const YEAR_COLUMN_RE = /年份|年度|^年$/
const AREA_HEADER_RE = /面积|㎡|m[²2]|平方米/i

const CHINESE_UNITS = [
  '小时',
  '分钟',
  '平方米',
  '立方米',
  '毫米',
  '兆帕',
  '万元',
  '个',
  '块',
  '张',
  '间',
  '路',
  '条',
  '名',
  '把',
  '瓶',
  '支',
  '辆',
  '艘',
  '架',
  '组',
  '批',
  '页',
  '卷',
  '栋',
  '室',
  '层',
  '人',
  '具',
  '只',
  '台',
  '套',
  '座',
  '处',
  '次',
  '项',
  '度',
  '倍',
  '年',
  '月',
  '日',
  '天',
  '周',
  '秒',
  '米',
  '升',
  '元',
] as const
const CHINESE_UNIT_SET: ReadonlySet<string> = new Set(CHINESE_UNITS)
const CHINESE_UNIT_SOURCE = `(?:${CHINESE_UNITS.join('|')})`
const MUL_SEP_SOURCE = '\\s*[·.]+\\s*'
// Longest / most specific unit atoms first so compound units are consumed whole:
// e.g. m³/(m²·h), m²/人, t/m³, m/min, MPa/s, MV·A, 次/h.
const ASCII_UNIT_ATOMS = [
  'MV·A',
  'kV·A',
  'kW·h',
  'MV·Ah',
  'MWh',
  'GWh',
  'kWh',
  'm[²³23]',
  's[²³23]',
  '㎡',
  'MPa',
  'kPa',
  'GPa',
  'kHz',
  'MHz',
  'μg',
  'min',
  'mm',
  'cm',
  'km',
  'dm',
  'nm',
  'μm',
  'um',
  'kW',
  'mW',
  'MW',
  'GW',
  'kV',
  'mV',
  'MV',
  'mA',
  'kA',
  'kN',
  'MN',
  'kg',
  'mg',
  'ug',
  'mL',
  'ml',
  'kJ',
  'MJ',
  'dB',
  'lx',
  'Hz',
  '℃',
  '°C',
  'Pa',
  'J',
  'W',
  'V',
  'N',
  'L',
  't',
  'g',
  'h',
  'd',
  's',
  'm',
  '%',
] as const
const ASCII_ATOM_SOURCE = `(?:${ASCII_UNIT_ATOMS.join('|')})`
const ASCII_PRODUCT_SOURCE = `${ASCII_ATOM_SOURCE}(?:${MUL_SEP_SOURCE}${ASCII_ATOM_SOURCE})*`
const ASCII_UNIT_SOURCE = `${ASCII_PRODUCT_SOURCE}(?:\\s*\\/\\s*(?:\\(\\s*${ASCII_PRODUCT_SOURCE}\\s*\\)|${ASCII_PRODUCT_SOURCE}))?`
const UNIT_ATOM_SOURCE = `(?:${ASCII_ATOM_SOURCE}|${CHINESE_UNIT_SOURCE})`
const PRODUCT_SOURCE = `${UNIT_ATOM_SOURCE}(?:${MUL_SEP_SOURCE}${UNIT_ATOM_SOURCE})*`
const DENOM_SOURCE = `(?:\\(\\s*${PRODUCT_SOURCE}\\s*\\)|${PRODUCT_SOURCE})`
const UNIT_SOURCE = `${PRODUCT_SOURCE}(?:\\s*\\/\\s*${DENOM_SOURCE})?`
const PAREN_COUNT_SOURCE = `\\(\\s*${RANGE_SOURCE}\\s*\\)\\s*${UNIT_SOURCE}`

const HEADER_ASCII_UNIT_TOKEN_RE = new RegExp(`(?:^|[^A-Za-z0-9])${ASCII_UNIT_SOURCE}(?=$|[^A-Za-z0-9])`, 'i')
const TRAILING_ASCII_UNIT_RE = new RegExp(`(?:^|[^A-Za-z0-9])${ASCII_UNIT_SOURCE}$`, 'i')
const TRAILING_SLASH_CHINESE_UNIT_RE = new RegExp(`/\\s*${CHINESE_UNIT_SOURCE}$`)
const BRACKET_TRAILING_CHINESE_UNIT_RE = new RegExp(`(?:^|[:/,、\\s])${CHINESE_UNIT_SOURCE}$`)
const BRACKET_CONTENT_RE = /[[(]([^[\]()]*)[\])]/g

const PARAMETER_RE = new RegExp(
  `(?:${PAREN_COUNT_SOURCE}|[≤≥＜＞<>]\\s*${RANGE_SOURCE}(?:\\s*${UNIT_SOURCE})?|${SIGNED_NUMBER_SOURCE}\\s*${UNIT_SOURCE}\\s*[~～\\-—]\\s*${SIGNED_NUMBER_SOURCE}\\s*${UNIT_SOURCE}|${SIGNED_NUMBER_SOURCE}\\s*[~～\\-—]\\s*${SIGNED_NUMBER_SOURCE}\\s*${UNIT_SOURCE}|${SIGNED_NUMBER_SOURCE}\\s*${UNIT_SOURCE})(?![A-Za-z/²³])`,
  'gi',
)

/** Normalizes full-width ASCII variants to ASCII while preserving UTF-16 length/index alignment. */
function normalizeForMatch(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    out += code >= 0xff01 && code <= 0xff5e ? String.fromCharCode(code - 0xfee0) : text[i]
  }
  return out
}

function isAreaColumn(columnHeader?: string): boolean {
  return Boolean(columnHeader && AREA_HEADER_RE.test(normalizeForMatch(columnHeader).trim()))
}

function headerDeclaresExplicitUnit(columnHeader?: string): boolean {
  if (!columnHeader) return false
  const header = normalizeForMatch(columnHeader).trim()
  if (!header || YEAR_COLUMN_RE.test(header) || SERIAL_COLUMN_RE.test(header)) return false
  BRACKET_CONTENT_RE.lastIndex = 0
  let bracketMatch: RegExpExecArray | null
  while ((bracketMatch = BRACKET_CONTENT_RE.exec(header)) !== null) {
    const content = bracketMatch[1].trim()
    if (!content) continue
    if (
      CHINESE_UNIT_SET.has(content) ||
      BRACKET_TRAILING_CHINESE_UNIT_RE.test(content) ||
      HEADER_ASCII_UNIT_TOKEN_RE.test(content)
    ) {
      return true
    }
  }
  if (TRAILING_ASCII_UNIT_RE.test(header)) return true
  return TRAILING_SLASH_CHINESE_UNIT_RE.test(header)
}

function isStandardCodePrefix(cellText: string, start: number): boolean {
  const prefix = cellText.slice(Math.max(0, start - 24), start)
  return /(?:^|[^A-Za-z])(?:GB|JGJ|CJJ|NFPA|EN|ISO|BS|IEC|GA|XF)\s*(?:\/?[A-Z]+)?(?:\s*\d+(?:\.\d+)*\s*[-—])?\s*$/i.test(
    prefix,
  )
}

/**
 * Splits a Markdown or structured table cell into plain and maskable fire-code numeric parameter segments.
 * Preserves numbered list markers, years, and standards such as GB 55037.
 */
export function splitMaskableTableCell(cellText: string, columnHeader = ''): TableMaskSegment[] {
  if (!cellText) return []
  const headerForMatch = normalizeForMatch(columnHeader).trim()
  if (cellText.length > MAX_MASK_CELL_LENGTH || SERIAL_COLUMN_RE.test(headerForMatch)) {
    return [{ text: cellText, masked: false }]
  }
  const normalized = normalizeForMatch(cellText)
  const trimmed = normalized.trim()
  if (!trimmed) return [{ text: cellText, masked: false }]
  if (YEAR_RANGE_RE.test(trimmed)) return [{ text: cellText, masked: false }]

  const headerHasUnit = headerDeclaresExplicitUnit(columnHeader)
  const isYear = FOUR_DIGIT_YEAR_RE.test(trimmed) && !isAreaColumn(columnHeader) && !headerHasUnit
  if (PURE_NUMERIC_CELL_RE.test(trimmed) && !isYear) {
    return [{ text: cellText, masked: true }]
  }

  CALENDAR_DATE_RE.lastIndex = 0
  const dateSpans: Array<[number, number]> = []
  let dateMatch: RegExpExecArray | null
  while ((dateMatch = CALENDAR_DATE_RE.exec(normalized)) !== null) {
    dateSpans.push([dateMatch.index, dateMatch.index + dateMatch[0].length])
  }

  const segments: TableMaskSegment[] = []
  let cursor = 0
  let previousMatchEnd = -1
  PARAMETER_RE.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = PARAMETER_RE.exec(normalized)) !== null) {
    const start = match.index
    const matchedNormalized = match[0]
    const end = start + matchedNormalized.length
    const prevChar = start > 0 ? normalized[start - 1] : ''
    const nextChar = end < normalized.length ? normalized[end] : ''
    const continuesPreviousParameter = start === previousMatchEnd
    if (
      dateSpans.some(([from, to]) => start < to && end > from) ||
      isStandardCodePrefix(normalized, start) ||
      (/[A-Za-z]/.test(prevChar) && !continuesPreviousParameter && !/^[≤≥＜＞<>]/.test(matchedNormalized)) ||
      prevChar === '第' ||
      (matchedNormalized.endsWith('年') && FOUR_DIGIT_YEAR_RE.test(matchedNormalized.slice(0, -1).trim())) ||
      YEAR_RANGE_RE.test(matchedNormalized.trim()) ||
      nextChar === '号'
    ) {
      continue
    }

    if (start > cursor) {
      segments.push({ text: cellText.slice(cursor, start), masked: false })
    }
    segments.push({ text: cellText.slice(start, end), masked: true })
    cursor = end
    previousMatchEnd = end
  }

  if (segments.length === 0) {
    return [{ text: cellText, masked: false }]
  }
  if (cursor < cellText.length) {
    segments.push({ text: cellText.slice(cursor), masked: false })
  }
  return segments
}

function isRowMarkedAsColumnHeader(row: LectureTableRow): boolean {
  if (row.isHeader === true) return true
  if (row.isHeader === false) return false
  return row.cells.length > 0 && row.cells.every((cell) => cell.isHeader === true)
}

/**
 * Resolves rowSpan/colSpan grid coordinates, thead/tbody split, and per-column
 * header labels for a structured lecture table.
 */
export function resolveStructuredTable(table: LectureTableData): ResolvedStructuredTable | null {
  const keyValue = Boolean(table.keyValue)
  const caption = table.caption?.trim() ?? ''
  const rows = table.rows ?? []

  let headerRowCount = 0
  if (!keyValue) {
    while (headerRowCount < rows.length && isRowMarkedAsColumnHeader(rows[headerRowCount])) {
      headerRowCount += 1
    }
    const crossesHeaderBoundary = rows.slice(0, headerRowCount).some((r, rIdx) =>
      r.cells.some((c) => {
        const rs = typeof c.rowSpan === 'number' && Number.isInteger(c.rowSpan) && c.rowSpan > 1 ? c.rowSpan : 1
        return rIdx + rs > headerRowCount
      }),
    )
    if (crossesHeaderBoundary) {
      headerRowCount = 0
    }
  }

  const occupied: boolean[][] = []
  const columnHeaderParts: string[][] = []
  const resolvedRows: ResolvedStructuredTableRow[] = []
  let columnCount = 0
  let gridCells = 0
  if (rows.length === 0 || rows.length > MAX_TABLE_GRID_CELLS) return null

  const ensureRow = (r: number) => {
    while (occupied.length <= r) occupied.push([])
  }

  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    const row = rows[rIdx]
    const isHeaderRow = rIdx < headerRowCount
    ensureRow(rIdx)
    let colCursor = 0
    const resolvedCells: ResolvedStructuredTableCell[] = []

    for (let cIdx = 0; cIdx < row.cells.length; cIdx += 1) {
      const cell = row.cells[cIdx]
      while (occupied[rIdx][colCursor]) {
        colCursor += 1
      }
      const gridCol = colCursor
      const rowSpan =
        typeof cell.rowSpan === 'number' && Number.isInteger(cell.rowSpan) && cell.rowSpan > 1 ? cell.rowSpan : 1
      const colSpan =
        typeof cell.colSpan === 'number' && Number.isInteger(cell.colSpan) && cell.colSpan > 1 ? cell.colSpan : 1
      const endCol = gridCol + colSpan

      gridCells += rowSpan * colSpan
      if (rIdx + rowSpan > rows.length || endCol > MAX_TABLE_COLUMNS || gridCells > MAX_TABLE_GRID_CELLS) {
        return null
      }
      for (let dr = 0; dr < rowSpan; dr += 1) {
        ensureRow(rIdx + dr)
        const gridRow = occupied[rIdx + dr]
        for (let col = gridCol; col < endCol; col += 1) {
          if (gridRow[col]) return null
          gridRow[col] = true
        }
      }
      columnCount = Math.max(columnCount, endCol)

      if (isHeaderRow) {
        const label = cell.text.trim()
        if (label) {
          for (let dc = 0; dc < colSpan; dc += 1) {
            const targetCol = gridCol + dc
            if (!columnHeaderParts[targetCol]) columnHeaderParts[targetCol] = []
            const existing = columnHeaderParts[targetCol]
            if (existing[existing.length - 1] !== label) {
              existing.push(label)
            }
          }
        }
      }

      const isHeaderCell =
        isHeaderRow || cell.isHeader === true || (keyValue && gridCol === 0 && cell.isHeader !== false)

      resolvedCells.push({
        cell,
        rowIndex: rIdx,
        cellIndex: cIdx,
        gridCol,
        rowSpan,
        colSpan,
        isHeaderCell,
        columnHeader: '',
      })
      colCursor = endCol
    }

    resolvedRows.push({
      rowIndex: rIdx,
      isHeaderRow,
      cells: resolvedCells,
    })
  }

  const columnHeaders = Array.from({ length: columnCount }, (_, col) =>
    columnHeaderParts[col] ? columnHeaderParts[col].join(' / ') : '',
  )

  for (const r of resolvedRows) {
    if (r.isHeaderRow) continue
    for (const c of r.cells) {
      const parts: string[] = []
      for (let dc = 0; dc < c.colSpan; dc += 1) {
        const h = columnHeaders[c.gridCol + dc]
        if (h && !parts.includes(h)) parts.push(h)
      }
      c.columnHeader = parts.join(' / ')
    }
  }

  return {
    caption,
    keyValue,
    columnCount,
    headRows: resolvedRows.slice(0, headerRowCount),
    bodyRows: resolvedRows.slice(headerRowCount),
    columnHeaders,
  }
}

/**
 * Counts how many non-header body cells in a structured table contain at least one
 * maskable fire-code numeric parameter.
 */
export function countMaskableTableCellsInStructuredTable(table: LectureTableData): number {
  const resolved = resolveStructuredTable(table)
  return resolved ? countMaskableResolvedCells(resolved) : 0
}

function countMaskableResolvedCells(resolved: ResolvedStructuredTable): number {
  let maskableCount = 0
  for (const row of resolved.bodyRows) {
    for (const cell of row.cells) {
      if (cell.isHeaderCell) continue
      const segs = splitMaskableTableCell(cell.cell.text, cell.columnHeader)
      if (segs.some((s) => s.masked)) {
        maskableCount += 1
      }
    }
  }
  return maskableCount
}

type ExplanationBlock = { kind: 'text'; text: string } | { kind: 'table'; headers: string[]; rows: string[][] }

export function parseExplanationBlocks(text: string): ExplanationBlock[] {
  const plain: ExplanationBlock[] = [{ kind: 'text', text }]
  if (text.length > MAX_MARKDOWN_LENGTH || !text.includes('|')) return plain
  const lines = text.split(/\r?\n/)
  const blocks: ExplanationBlock[] = []
  let textStart = 0
  let cellCount = 0
  const appendText = (end: number) => {
    const body = lines.slice(textStart, end).join('\n').trim()
    if (body) blocks.push({ kind: 'text', text: body })
  }
  for (let i = 0; i + 1 < lines.length; i++) {
    const separator = lines[i + 1]
    if (!lines[i].includes('|') || !separator.includes('|')) continue
    const separatorCells = splitMarkdownTableRow(separator)
    const headers = splitMarkdownTableRow(lines[i])
    if (separatorCells.length !== headers.length) continue
    if (!separatorCells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue
    appendText(i)
    if (headers.length > MAX_TABLE_COLUMNS) return plain
    const rows: string[][] = []
    let end = i + 2
    while (end < lines.length && lines[end].includes('|')) {
      const row = splitMarkdownTableRow(lines[end++]).slice(0, headers.length)
      while (row.length < headers.length) row.push('')
      cellCount += row.length
      if (cellCount > MAX_TABLE_GRID_CELLS) return plain
      rows.push(row)
    }
    blocks.push({ kind: 'table', headers, rows })
    textStart = end
    i = end - 1
  }
  appendText(lines.length)
  return blocks.length ? blocks : plain
}

/**
 * Counts how many table cells in a Markdown table block contain at least one
 * maskable fire-code numeric parameter, so UI can hide the cloze toggle on text-only tables.
 */
export function countMaskableTableCellsInMarkdown(markdown: string): number {
  let maskableCount = 0
  for (const block of parseExplanationBlocks(markdown)) {
    if (block.kind !== 'table') continue
    for (const row of block.rows) {
      for (let c = 0; c < row.length; c++) {
        if (splitMaskableTableCell(row[c], block.headers[c]).some((segment) => segment.masked)) maskableCount += 1
      }
    }
  }
  return maskableCount
}

/**
 * Counts maskable numeric cells for a lecture table block, preferring its structured
 * representation when present and falling back to Markdown parsing.
 */
export function countMaskableLectureTableBlock(block: Pick<LectureBlock, 'text' | 'table'>): number {
  if (block.table && block.table.rows.length > 0) {
    const resolved = resolveStructuredTable(block.table)
    if (resolved) return countMaskableResolvedCells(resolved)
  }
  return countMaskableTableCellsInMarkdown(block.text)
}
