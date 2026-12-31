// Markdown pipe-table row splitting and alignment parsing shared by parser, explanation blocks, and search.

export type MarkdownTableAlignment = 'left' | 'center' | 'right' | null

function countTrailingBackslashes(text: string, endExclusive: number): number {
  let count = 0
  for (let i = endExclusive - 1; i >= 0 && text[i] === '\\'; i -= 1) count += 1
  return count
}

/** Splits a Markdown pipe-table row, honoring `\|` escapes (by backslash parity) and optional outer pipes. */
export function splitMarkdownTableRow(line: string): string[] {
  let source = line.trim()
  if (source.startsWith('|')) source = source.slice(1)
  if (source.endsWith('|') && countTrailingBackslashes(source, source.length - 1) % 2 === 0) {
    source = source.slice(0, -1)
  }
  const cells: string[] = []
  let cell = ''
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '\\') {
      let runEnd = i
      while (source[runEnd] === '\\') runEnd += 1
      const runLength = runEnd - i
      if (source[runEnd] === '|') {
        if (runLength % 2 === 1) {
          // Odd backslashes: the pipe is escaped; drop only the escaping backslash.
          cell += `${'\\'.repeat(runLength - 1)}|`
        } else {
          // Even backslashes: the pipe is a real cell delimiter.
          cell += '\\'.repeat(runLength)
          cells.push(cell.trim())
          cell = ''
        }
        i = runEnd
        continue
      }
      cell += '\\'.repeat(runLength)
      i = runEnd - 1
      continue
    }
    if (ch === '|') {
      cells.push(cell.trim())
      cell = ''
      continue
    }
    cell += ch
  }
  cells.push(cell.trim())
  return cells
}

export function parseMarkdownTableAlignments(separatorCells: readonly string[]): MarkdownTableAlignment[] {
  return separatorCells.map((cell) => {
    const trimmed = cell.trim()
    const startsColon = trimmed.startsWith(':')
    const endsColon = trimmed.endsWith(':')
    if (startsColon && endsColon) return 'center'
    if (startsColon) return 'left'
    if (endsColon) return 'right'
    return null
  })
}

export function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false
  const header = lines[index]
  const separator = lines[index + 1]
  if (!header.includes('|') || !separator.includes('|')) return false
  const headers = splitMarkdownTableRow(header)
  const separators = splitMarkdownTableRow(separator)
  return (
    headers.length > 0 &&
    separators.length === headers.length &&
    separators.every((cell) => /^:?-{2,}:?$/.test(cell.trim()))
  )
}

/** Extracts alignment arrays for every Markdown table found in a text block, in source order. */
export function parseMarkdownTableAlignmentsFromText(text: string): MarkdownTableAlignment[][] {
  const lines = text.split(/\r?\n/)
  const alignments: MarkdownTableAlignment[][] = []
  for (let i = 0; i + 1 < lines.length; i += 1) {
    if (!lines[i].includes('|') || !lines[i + 1].includes('|')) continue
    const headers = splitMarkdownTableRow(lines[i])
    const separatorCells = splitMarkdownTableRow(lines[i + 1])
    if (separatorCells.length !== headers.length) continue
    if (!separatorCells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue
    alignments.push(parseMarkdownTableAlignments(separatorCells))
    let end = i + 2
    while (end < lines.length && lines[end].includes('|')) end += 1
    i = end - 1
  }
  return alignments
}
