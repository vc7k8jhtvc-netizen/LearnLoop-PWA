export interface TableMaskSegment {
  text: string
  masked: boolean
}

const PURE_NUMERIC_CELL_RE =
  /^[≤≥＜＞<>约]?\s*\d+(?:\.\d+)?(?:\s*[~～\-—/]\s*\d+(?:\.\d+)?)?\s*(?:%|％)?$/

const FOUR_DIGIT_YEAR_RE = /^(?:19|20)\d{2}$/

const UNIT_OR_COMPARE_RE =
  /(?:[≤≥＜＞<>]\s*)?\d+(?:\.\d+)?(?:\s*[~～\-—]\s*\d+(?:\.\d+)?)?\s*(?:℃|%|％|MPa|kPa|Pa|L\/\(min[·.]m[²2]\)|L\/min|L\/s|㎡|m[²³23]|mm|cm|km|min|m|h|s|kg|kV|dB|小时|分钟|平方米|立方米|毫米|兆帕|万元|度|倍|层|人|具|只|台|套|座|处|次|年|月|日|天|周|秒|米|升|元)|[≤≥＜＞<>]\s*\d+(?:\.\d+)?/g

/**
 * Splits a Markdown table cell into plain and maskable fire-code numeric parameter segments.
 * Preserves numbered list markers (e.g. `1．`), years (e.g. `2025`), and standard codes (e.g. `GB55037`).
 */
export function splitMaskableTableCell(cellText: string): TableMaskSegment[] {
  if (!cellText) return []
  const trimmed = cellText.trim()
  if (!trimmed) return [{ text: cellText, masked: false }]

  // Pure numeric spec cells (e.g. fire resistance `3.00`, spacing `13`, `9`, `≥1.50`), excluding years.
  if (PURE_NUMERIC_CELL_RE.test(trimmed) && !FOUR_DIGIT_YEAR_RE.test(trimmed)) {
    return [{ text: cellText, masked: true }]
  }

  const segments: TableMaskSegment[] = []
  let cursor = 0
  UNIT_OR_COMPARE_RE.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = UNIT_OR_COMPARE_RE.exec(cellText)) !== null) {
    const start = match.index
    const matchedText = match[0]
    const end = start + matchedText.length

    // Skip standard/clause prefixes like `GB55037`, `第3层`, or list items followed immediately by `．`/`、`
    const prevChar = start > 0 ? cellText[start - 1] : ''
    const nextChar = end < cellText.length ? cellText[end] : ''
    if (
      /[A-Za-z第]/.test(prevChar) ||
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
