export interface TableMaskSegment {
  text: string
  masked: boolean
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
 * Splits a Markdown table cell into plain and maskable fire-code numeric parameter segments.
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
