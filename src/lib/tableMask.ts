import type { LectureBlock, LectureTableCell, LectureTableData, LectureTableRow } from '../types'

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
  headRows: ResolvedStructuredTableRow[]
  bodyRows: ResolvedStructuredTableRow[]
  columnHeaders: string[]
}

const SIGNED_NUMBER_SOURCE = '-?\\d+(?:\\.\\d+)?(?:\\s*[／/]\\s*\\d+(?:\\.\\d+)?)?'
const RANGE_SOURCE = `${SIGNED_NUMBER_SOURCE}(?:\\s*[~～\\-—]\\s*${SIGNED_NUMBER_SOURCE})?`
const PURE_NUMERIC_CELL_RE = new RegExp(`^[≤≥＜＞<>约]?\\s*${RANGE_SOURCE}(?:\\s*(?:%|％))?$`)

const FOUR_DIGIT_YEAR_RE = /^(?:19|20)\d{2}$/
const SERIAL_COLUMN_RE = /^(?:序号|编号|序)$/
const AREA_HEADER_RE = /面积|㎡|m[²2]|平方米/i

const UNIT_SOURCE =
  '(?:℃|%|％|MPa|kPa|Pa|m/s²|m／s²|m/s|m／s|L/\\(min[·.]m[²2]\\)|L/\\(min·m²\\)|L/min|L/s|kW|mW|kV|W|V|kN|N|kg|t|mA|㎡|m[²³23]|mm|cm|km|min|m|h|s|dB|小时|分钟|平方米|立方米|毫米|兆帕|万元|度|倍|层|人|具|只|台|套|座|处|次|年|月|日|天|周|秒|米|升|元)'

const PARAMETER_RE = new RegExp(
  `(?:[≤≥＜＞<>]\\s*${RANGE_SOURCE}(?:\\s*${UNIT_SOURCE})?|${SIGNED_NUMBER_SOURCE}\\s*${UNIT_SOURCE}\\s*[~～\\-—]\\s*${SIGNED_NUMBER_SOURCE}\\s*${UNIT_SOURCE}|${SIGNED_NUMBER_SOURCE}\\s*[~～\\-—]\\s*${SIGNED_NUMBER_SOURCE}\\s*${UNIT_SOURCE}|${SIGNED_NUMBER_SOURCE}\\s*${UNIT_SOURCE})(?![A-Za-z／/])`,
  'g',
)

function isAreaColumn(columnHeader?: string): boolean {
  return Boolean(columnHeader && AREA_HEADER_RE.test(columnHeader.trim()))
}

function isStandardCodePrefix(cellText: string, start: number): boolean {
  const prefix = cellText.slice(Math.max(0, start - 24), start)
  return /(?:^|[^A-Za-z])(?:GB|JGJ|CJJ|NFPA|EN|ISO|BS|IEC|GA|XF)\s*(?:\/?[A-Z]+)?\s*$/i.test(prefix)
}

/**
 * Splits a Markdown or structured table cell into plain and maskable fire-code numeric parameter segments.
 * Preserves numbered list markers, years, and standards such as GB 55037.
 */
export function splitMaskableTableCell(cellText: string, columnHeader = ''): TableMaskSegment[] {
  if (!cellText) return []
  if (SERIAL_COLUMN_RE.test(columnHeader.trim())) {
    return [{ text: cellText, masked: false }]
  }
  const trimmed = cellText.trim()
  if (!trimmed) return [{ text: cellText, masked: false }]

  const isYear = FOUR_DIGIT_YEAR_RE.test(trimmed) && !isAreaColumn(columnHeader)
  if (PURE_NUMERIC_CELL_RE.test(trimmed) && !isYear) {
    return [{ text: cellText, masked: true }]
  }

  const segments: TableMaskSegment[] = []
  let cursor = 0
  PARAMETER_RE.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = PARAMETER_RE.exec(cellText)) !== null) {
    const start = match.index
    const matchedText = match[0]
    const end = start + matchedText.length
    const prevChar = start > 0 ? cellText[start - 1] : ''
    const nextChar = end < cellText.length ? cellText[end] : ''
    if (
      isStandardCodePrefix(cellText, start) ||
      prevChar === '第' ||
      (matchedText.endsWith('年') && FOUR_DIGIT_YEAR_RE.test(matchedText.slice(0, -1))) ||
      nextChar === '号'
    ) {
      continue
    }

    if (start > cursor) {
      segments.push({ text: cellText.slice(cursor, start), masked: false })
    }
    segments.push({ text: matchedText, masked: true })
    cursor = end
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
export function resolveStructuredTable(table: LectureTableData): ResolvedStructuredTable {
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
    if (crossesHeaderBoundary || headerRowCount >= rows.length) {
      headerRowCount = 0
    }
  }

  const occupied: boolean[][] = []
  const columnHeaderParts: string[][] = []
  const resolvedRows: ResolvedStructuredTableRow[] = []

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

      for (let dr = 0; dr < rowSpan; dr += 1) {
        ensureRow(rIdx + dr)
        for (let dc = 0; dc < colSpan; dc += 1) {
          occupied[rIdx + dr][gridCol + dc] = true
        }
      }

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

      const isHeaderCell = isHeaderRow || cell.isHeader === true || (keyValue && cIdx === 0 && cell.isHeader !== false)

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
      colCursor = gridCol + colSpan
    }

    resolvedRows.push({
      rowIndex: rIdx,
      isHeaderRow,
      cells: resolvedCells,
    })
  }

  const columnHeaders = columnHeaderParts.map((parts) => (parts ? parts.join(' / ') : ''))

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

const MD_TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

/**
 * Counts how many table cells in a Markdown table block contain at least one
 * maskable fire-code numeric parameter, so UI can hide the cloze toggle on text-only tables.
 */
export function countMaskableTableCellsInMarkdown(markdown: string): number {
  if (!markdown || !markdown.includes('|')) return 0
  const lines = markdown.split(/\r?\n/)
  let maskableCount = 0
  for (let i = 0; i < lines.length; i++) {
    const headerLine = lines[i]?.trim() ?? ''
    const sepLine = lines[i + 1]?.trim() ?? ''
    if (!headerLine.includes('|') || !MD_TABLE_SEP_RE.test(sepLine)) continue
    const headers = splitMarkdownTableRow(headerLine)
    let j = i + 2
    while (j < lines.length) {
      const rowLine = lines[j]?.trim() ?? ''
      if (!rowLine || !rowLine.includes('|')) break
      const cells = splitMarkdownTableRow(rowLine)
      for (let c = 0; c < cells.length; c++) {
        const segs = splitMaskableTableCell(cells[c] ?? '', headers[c] ?? '')
        if (segs.some((s) => s.masked)) {
          maskableCount += 1
        }
      }
      j += 1
    }
    i = j - 1
  }
  return maskableCount
}

/**
 * Counts maskable numeric cells for a lecture table block, preferring its structured
 * representation when present and falling back to Markdown parsing.
 */
export function countMaskableLectureTableBlock(block: Pick<LectureBlock, 'text' | 'table'>): number {
  if (block.table && block.table.rows.length > 0) {
    return countMaskableTableCellsInStructuredTable(block.table)
  }
  return countMaskableTableCellsInMarkdown(block.text)
}
